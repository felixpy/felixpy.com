#!/usr/bin/env python3
"""Assemble clean, de-duplicated, tightly cropped MPI layers + river vessel into public/media/panoramas/mpi/.

Outputs compact WebP sources and writes exact UV vertical bounds to src/content/window-mpi-bounds.json,
then invokes scripts/assets/encode-ktx2.mjs to generate UASTC+Zstd KTX2 GPU textures.

Run:
  uv run --with pillow --with numpy --with scipy scripts/assets/install-window-mpi.py --city shanghai
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

REPO_ROOT = Path(__file__).resolve().parents[2]
WORK_ROOT = REPO_ROOT / ".cache" / "window-mpi"
OUT_DIR = REPO_ROOT / "public" / "media" / "panoramas" / "mpi"
BOUNDS_JSON = REPO_ROOT / "src" / "content" / "window-mpi-bounds.json"

SEG_RGB = np.array(
    [
        [0, 0, 255],      # 0: sky
        [0, 255, 0],      # 1: water
        [255, 0, 0],      # 2: fg
        [255, 255, 0],    # 3: mid
        [255, 0, 255],    # 4: far
    ],
    dtype=np.float32,
)


def decode_labels(seg_path: Path, size: tuple[int, int]) -> np.ndarray:
    img = Image.open(seg_path).convert("RGB").resize(size, Image.Resampling.NEAREST)
    arr = np.asarray(img, dtype=np.float32)
    dist2 = np.sum((arr[:, :, None, :] - SEG_RGB[None, None, :, :]) ** 2, axis=-1)
    return ndimage.median_filter(np.argmin(dist2, axis=-1), size=3)


def feather(mask_bool: np.ndarray, radius: float = 0.65) -> np.ndarray:
    pil = Image.fromarray(np.uint8(mask_bool) * 255, mode="L")
    if radius > 0:
        pil = pil.filter(ImageFilter.GaussianBlur(radius=radius))
    return np.asarray(pil, dtype=np.uint8)


def vertical_bounds(mask_bool: np.ndarray, pad: int = 8) -> tuple[int, int]:
    """Return inclusive-exclusive [y0, y1) pixel rows containing mask_bool, padded and aligned."""
    H = mask_bool.shape[0]
    rows = np.where(mask_bool.any(axis=1))[0]
    if rows.size == 0:
        return 0, H
    y0 = max(0, int(rows[0]) - pad)
    y1 = min(H, int(rows[-1]) + 1 + pad)
    return y0, y1


def round4(n: int) -> int:
    return max(4, ((n + 2) // 4) * 4)


def edge_bleed_rgb(rgb_u8: np.ndarray, opaque_mask: np.ndarray) -> np.ndarray:
    """Fill transparent pixels (outside opaque_mask) with nearest opaque RGB color.

    Eliminates dark/light silhouette halos during WebGL bilinear filtering, mipmapping,
    and 4x4 BC7/UASTC block compression.
    """
    if opaque_mask.all() or not opaque_mask.any():
        return rgb_u8
    _, indices = ndimage.distance_transform_edt(~opaque_mask, return_indices=True)
    return rgb_u8[indices[0], indices[1]]


def enhance_albedo_clarity(
    rgb_u8: np.ndarray,
    building_mask: np.ndarray,
    city: str,
) -> np.ndarray:
    """Physically de-haze overcast smog and restore crisp architectural clarity & contrast.

    Uses statistics measured solely on building_mask so both master and mid-inpainted plates
    receive the exact same deterministic tone curve (preserving 1:1 color parity).
    """
    arr = rgb_u8.astype(np.float32) / 255.0
    if not building_mask.any():
        return rgb_u8

    # Measure dark-veil & highlight range on building pixels
    bldg = arr[building_mask]
    luma_b = bldg[:, 0] * 0.2126 + bldg[:, 1] * 0.7152 + bldg[:, 2] * 0.0722
    p2 = float(np.percentile(luma_b, 2))
    p96 = float(np.percentile(luma_b, 96))

    # Strip baked-in atmospheric grey veil (stronger on foggy Shanghai overcast capture)
    if city == "shanghai":
        black_floor = max(0.0, p2 - 0.045)
        white_ceil = min(1.0, max(p96 + 0.06, 0.56))
        gamma = 0.86
        sat_boost = 1.24
        clarity_amt = 0.24
        # Slight cool-clean white balance to remove dull yellowish-grey smog cast
        wb = np.array([1.01, 1.005, 1.035], dtype=np.float32)
    else:
        # Native 15K New York daylight photograph is already crystal clear — keep gentle natural finish
        black_floor = max(0.0, p2 - 0.04)
        white_ceil = min(1.0, max(p96 + 0.03, 0.92))
        gamma = 0.98
        sat_boost = 1.04
        clarity_amt = 0.04
        wb = np.array([1.0, 1.0, 1.0], dtype=np.float32)

    out = np.clip((arr - black_floor) / max(white_ceil - black_floor, 0.25), 0.0, 1.0)
    out = np.power(out, gamma) * wb

    # Natural architectural saturation lift (vibrance-weighted so already-vivid areas don't clip)
    luma = out[..., 0:1] * 0.2126 + out[..., 1:2] * 0.7152 + out[..., 2:3] * 0.0722
    out = luma + (out - luma) * sat_boost

    # Subtle high-pass micro-contrast (clarity) for crisp window mullions & glass detail
    blur_low = np.stack([ndimage.gaussian_filter(out[..., c], sigma=2.2) for c in range(3)], axis=-1)
    out = out + (out - blur_low) * clarity_amt

    return np.clip(out * 255.0 + 0.5, 0, 255).astype(np.uint8)


def save_cropped_rgba(
    rgb_img: Image.Image,
    alpha_u8: np.ndarray,
    y0: int,
    y1: int,
    out_w: int,
    dst: Path,
    quality: int = 90,
) -> tuple[int, int]:
    W, _H = rgb_img.size
    rgb_crop = np.asarray(rgb_img.convert("RGB"), dtype=np.uint8)[y0:y1, :, :]
    a_crop = alpha_u8[y0:y1, :]
    # Bleed solid building colors outward into alpha==0 so resize/WebGL/UASTC never halo!
    rgb_bled = edge_bleed_rgb(rgb_crop, a_crop >= 190)
    out_h = round4(int(round((y1 - y0) * (out_w / W))))
    # Resize RGB and Alpha independently so LANCZOS never mixes premultiplied dark edges
    rgb_resized = Image.fromarray(rgb_bled, mode="RGB").resize((out_w, out_h), Image.Resampling.LANCZOS)
    a_resized = Image.fromarray(a_crop, mode="L").resize((out_w, out_h), Image.Resampling.LANCZOS)
    rgba = np.dstack([np.asarray(rgb_resized, dtype=np.uint8), np.asarray(a_resized, dtype=np.uint8)])
    Image.fromarray(rgba, mode="RGBA").save(dst, "WEBP", quality=quality, method=6)
    return out_w, out_h


def save_cropped_rgb(
    rgb_img: Image.Image,
    y0: int,
    y1: int,
    out_w: int,
    dst: Path,
    quality: int = 92,
) -> tuple[int, int]:
    W, _H = rgb_img.size
    cropped = rgb_img.convert("RGB").crop((0, y0, W, y1))
    out_h = round4(int(round((y1 - y0) * (out_w / W))))
    resized = cropped.resize((out_w, out_h), Image.Resampling.LANCZOS)
    resized.save(dst, "WEBP", quality=quality, method=6)
    return out_w, out_h


def install_city(city: str) -> dict:
    work_dir = WORK_ROOT / city
    master_img = Image.open(work_dir / f"{city}-master.png").convert("RGB")
    W, H = master_img.size

    mid_img = (
        Image.open(work_dir / f"{city}-mid-inpainted-raw.png")
        .convert("RGB")
        .resize((W, H), Image.Resampling.LANCZOS)
    )
    night_fg_img = (
        Image.open(work_dir / f"{city}-night-fg-raw.png")
        .convert("RGB")
        .resize((W, H), Image.Resampling.LANCZOS)
    )
    night_mid_img = (
        Image.open(work_dir / f"{city}-night-mid-raw.png")
        .convert("RGB")
        .resize((W, H), Image.Resampling.LANCZOS)
    )
    normal_fg_img = (
        Image.open(work_dir / f"{city}-normal-fg.png")
        .convert("RGB")
        .resize((W, H), Image.Resampling.BILINEAR)
    )
    normal_mid_img = (
        Image.open(work_dir / f"{city}-normal-mid.png")
        .convert("RGB")
        .resize((W, H), Image.Resampling.BILINEAR)
    )

    labels = decode_labels(work_dir / f"{city}-seg-raw.png", (W, H))
    mid_labels = decode_labels(work_dir / f"{city}-mid-seg-raw.png", (W, H))

    water_mask = labels == 1
    fg_raw = labels == 2
    mid_raw = labels == 3
    far_raw = labels == 4
    orig_buildings = fg_raw | mid_raw | far_raw

    # Compute pixel difference BEFORE tone-curve enhancement so foreground detection stays exact
    master_arr = np.asarray(master_img, dtype=np.uint8)
    mid_arr = np.asarray(mid_img, dtype=np.uint8)
    diff = np.mean(np.abs(master_arr.astype(np.float32) - mid_arr.astype(np.float32)), axis=-1)
    diff_smooth = ndimage.gaussian_filter(diff, sigma=16.0)

    # Apply identical de-haze & clarity calibration to both day plates so Shanghai & NY are crystal clear
    master_clean = enhance_albedo_clarity(master_arr, orig_buildings, city)
    mid_clean = enhance_albedo_clarity(mid_arr, (mid_labels != 0) & (mid_labels != 1), city)

    # Grow changed foreground regions cleanly and fill every pixel vertically down to the shoreline
    # so foreground buildings never have floating tops or dark notches above the embankment.
    erased_seed = fg_raw & (diff_smooth > 14.0)
    s_lbl, s_n = ndimage.label(erased_seed)
    clean_seed = np.zeros((H, W), dtype=bool)
    for idx in range(1, s_n + 1):
        comp = s_lbl == idx
        if int(comp.sum()) >= 1500:
            clean_seed |= comp

    fg_col_fill = np.maximum.accumulate(clean_seed, axis=0) & fg_raw
    fg_closed = ndimage.binary_closing(fg_col_fill, iterations=12)
    fg_filled = ndimage.binary_fill_holes(fg_closed) & fg_raw

    shore_band = ndimage.binary_dilation(water_mask, iterations=int(H * 0.05))
    fg_lbl, fg_n = ndimage.label(fg_filled)
    fg_mask = np.zeros((H, W), dtype=bool)
    for idx in range(1, fg_n + 1):
        comp = fg_lbl == idx
        if int(comp.sum()) >= 6000 and (comp & shore_band).any():
            fg_mask |= comp

    # Midground: strictly EXCLUDE all of far_raw (NO erosion!) and open away any 1-4px wireframe
    # boundary slivers so New York far towers NEVER get dark mid-layer outlines wrapped around them.
    mid_building = (mid_labels != 0) & (mid_labels != 1)
    mid_no_far = mid_building & (~far_raw)
    mid_opened = ndimage.binary_opening(mid_no_far, iterations=3)

    # Restore any original foreground/midground embankment pixels (e.g. Shanghai's right-side
    # waterfront trees & piers) that were dropped from fg_mask or mistakenly segmented as water
    # in mid_labels — guarantees ZERO floating buildings above the river!
    dropped_embankment = (fg_raw | mid_raw) & (~fg_mask) & (~far_raw)
    mid_candidate = mid_opened | dropped_embankment
    mid_lbl, mid_n = ndimage.label(mid_candidate)
    mid_mask = np.zeros((H, W), dtype=bool)
    for idx in range(1, mid_n + 1):
        comp = mid_lbl == idx
        if int(comp.sum()) >= 3500:
            mid_mask |= comp

    # Where mid_mask is NOT occluded behind fg_mask (or restored embankment pixels), prefer the
    # native ultra-sharp master photograph pixels directly so un-occluded skyscrapers retain
    # 100% native lens sharpness without AI inpainting softness!
    inpaint_zone = ndimage.binary_dilation(fg_mask, iterations=18)
    use_master_on_mid = (~inpaint_zone) | (dropped_embankment & (~mid_building))
    if use_master_on_mid.any():
        mid_clean = mid_clean.copy()
        mid_clean[use_master_on_mid] = master_clean[use_master_on_mid]
        night_mid_arr = np.asarray(night_mid_img, dtype=np.uint8).copy()
        night_mid_arr[use_master_on_mid] = np.asarray(night_fg_img, dtype=np.uint8)[use_master_on_mid]
        night_mid_img = Image.fromarray(night_mid_arr, mode="RGB")
        norm_mid_arr = np.asarray(normal_mid_img, dtype=np.uint8).copy()
        norm_mid_arr[use_master_on_mid] = np.asarray(normal_fg_img, dtype=np.uint8)[use_master_on_mid]
        normal_mid_img = Image.fromarray(norm_mid_arr, mode="RGB")

    # Far layer: sits BEHIND mid & fg. Keep clean far towers, extend 14px behind mid/fg, AND extend
    # vertically downward all the way to the river waterline behind the embankment so parallax
    # NEVER exposes a sky gap underneath distant buildings!
    sky_mask = labels == 0
    far_clean = ndimage.binary_opening(far_raw, iterations=1)
    far_sky_border = far_clean & ndimage.binary_dilation(sky_mask, iterations=1)
    far_clean = far_clean & (~far_sky_border)
    far_down_fill = np.maximum.accumulate(far_clean, axis=0) & (~water_mask)
    far_overlap = ndimage.binary_dilation(far_clean, iterations=14) & (mid_mask | fg_mask)
    far_mask = far_clean | far_overlap | (far_down_fill & (mid_mask | fg_mask | dropped_embankment))

    # If a Nano Banana 3 restored 4K crop exists (Shanghai's formerly foggy far-right Riviera
    # towers), composite it at exact 1:1 coordinates so the distant skyline is razor-sharp!
    far_base = master_arr.copy()
    restored_far_crop = work_dir / f"{city}-far-crop-restored.png"
    if city == "shanghai" and restored_far_crop.exists():
        rx0, ry0, rx1, ry1 = int(W * 0.72), int(H * 0.58), W, int(H * 0.94)
        crop_img = (
            Image.open(restored_far_crop)
            .convert("RGB")
            .resize((rx1 - rx0, ry1 - ry0), Image.Resampling.LANCZOS)
        )
        far_base[ry0:ry1, rx0:rx1] = np.asarray(crop_img, dtype=np.uint8)

    far_day_source = enhance_albedo_clarity(far_base, orig_buildings, city)
    far_day_rgb = edge_bleed_rgb(far_day_source, far_clean)
    far_night_rgb = edge_bleed_rgb(np.asarray(night_fg_img, dtype=np.uint8), far_clean)

    master_img = Image.fromarray(master_clean, mode="RGB")
    mid_img = Image.fromarray(mid_clean, mode="RGB")
    far_day_img = Image.fromarray(far_day_rgb, mode="RGB")
    far_night_img = Image.fromarray(far_night_rgb, mode="RGB")

    # Tight vertical crops in image pixel rows (top=0 .. bottom=H), converted to OpenGL v (bottom=0 .. top=1)
    fg_y0, fg_y1 = vertical_bounds(fg_mask, pad=10)
    mid_y0, mid_y1 = vertical_bounds(mid_mask, pad=10)
    far_y0, far_y1 = vertical_bounds(far_mask, pad=10)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    main_w = 3840
    aux_w = 1920

    # Trim 1px sky fringe on fg & mid sky edges too, then apply crisp 0.5px anti-alias feather
    fg_trimmed = fg_mask & (~(fg_mask & ndimage.binary_dilation(sky_mask, iterations=1)))
    mid_trimmed = mid_mask & (~(mid_mask & ndimage.binary_dilation(sky_mask, iterations=1)))

    fg_a = feather(fg_trimmed, 0.5)
    mid_a = feather(mid_trimmed, 0.5)
    far_a = feather(far_mask, 0.5)

    save_cropped_rgba(master_img, fg_a, fg_y0, fg_y1, main_w, OUT_DIR / f"{city}-fg-day.webp", 91)
    save_cropped_rgba(night_fg_img, fg_a, fg_y0, fg_y1, main_w, OUT_DIR / f"{city}-fg-night.webp", 91)
    save_cropped_rgb(normal_fg_img, fg_y0, fg_y1, aux_w, OUT_DIR / f"{city}-fg-normal.webp", 94)

    save_cropped_rgba(mid_img, mid_a, mid_y0, mid_y1, main_w, OUT_DIR / f"{city}-mid-day.webp", 91)
    save_cropped_rgba(night_mid_img, mid_a, mid_y0, mid_y1, main_w, OUT_DIR / f"{city}-mid-night.webp", 91)
    save_cropped_rgb(normal_mid_img, mid_y0, mid_y1, aux_w, OUT_DIR / f"{city}-mid-normal.webp", 94)

    # Full 4K width for active far layers; tiny 4x4 transparent sheet when far layer is removed
    if far_mask.any():
        save_cropped_rgba(far_day_img, far_a, far_y0, far_y1, main_w, OUT_DIR / f"{city}-far-day.webp", 91)
        save_cropped_rgba(far_night_img, far_a, far_y0, far_y1, main_w, OUT_DIR / f"{city}-far-night.webp", 91)
    else:
        empty = Image.new("RGBA", (4, 4), (0, 0, 0, 0))
        for suffix in ("far-day", "far-night"):
            empty.save(OUT_DIR / f"{city}-{suffix}.webp", "WEBP", lossless=True)
            stale_ktx2 = OUT_DIR / f"{city}-{suffix}.ktx2"
            if stale_ktx2.exists():
                stale_ktx2.unlink()
        far_y0, far_y1 = H - 1, H

    # Install vessel (cropped tightly around hull, 1024px wide)
    v_dir = work_dir / "vessel"
    v_day = Image.open(v_dir / f"{city}-vessel-day.png").convert("RGBA")
    v_night = Image.open(v_dir / f"{city}-vessel-night.png").convert("RGBA").resize(v_day.size, Image.Resampling.LANCZOS)
    v_norm = Image.open(v_dir / f"{city}-vessel-normal.png").convert("RGB").resize(v_day.size, Image.Resampling.BILINEAR)

    alpha_np = np.asarray(v_day, dtype=np.uint8)[..., 3]
    ys = np.where((alpha_np > 16).any(axis=1))[0]
    xs = np.where((alpha_np > 16).any(axis=0))[0]
    pad_v = 12
    vx0 = max(0, int(xs[0]) - pad_v)
    vx1 = min(v_day.width, int(xs[-1]) + 1 + pad_v)
    vy0 = max(0, int(ys[0]) - pad_v)
    vy1 = min(v_day.height, int(ys[-1]) + 1 + pad_v)
    vw_out = 1024
    vh_out = round4(int(round((vy1 - vy0) * (vw_out / (vx1 - vx0)))))

    v_day_crop_raw = np.asarray(v_day.crop((vx0, vy0, vx1, vy1)), dtype=np.uint8)
    v_night_crop_raw = np.asarray(v_night.crop((vx0, vy0, vx1, vy1)), dtype=np.uint8)
    v_alpha_crop = v_day_crop_raw[..., 3]
    v_day_bled = edge_bleed_rgb(v_day_crop_raw[..., :3], v_alpha_crop >= 190)
    v_night_bled = edge_bleed_rgb(v_night_crop_raw[..., :3], v_alpha_crop >= 190)

    v_a_res = np.asarray(
        Image.fromarray(v_alpha_crop, mode="L").resize((vw_out, vh_out), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )
    v_day_res = np.asarray(
        Image.fromarray(v_day_bled, mode="RGB").resize((vw_out, vh_out), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )
    v_night_res = np.asarray(
        Image.fromarray(v_night_bled, mode="RGB").resize((vw_out, vh_out), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )
    v_day_crop = Image.fromarray(np.dstack([v_day_res, v_a_res]), mode="RGBA")
    v_night_crop = Image.fromarray(np.dstack([v_night_res, v_a_res]), mode="RGBA")
    v_norm_crop = v_norm.crop((vx0, vy0, vx1, vy1)).resize((vw_out, vh_out), Image.Resampling.LANCZOS)

    v_day_crop.save(OUT_DIR / f"{city}-vessel-day.webp", "WEBP", quality=92, method=6)
    v_night_crop.save(OUT_DIR / f"{city}-vessel-night.webp", "WEBP", quality=92, method=6)
    v_norm_crop.save(OUT_DIR / f"{city}-vessel-normal.webp", "WEBP", quality=94, method=6)

    # Convert pixel y0..y1 (top-down) into WebGL UV vMin..vMax (bottom-up: v = 1 - y / H)
    def to_v_range(y0: int, y1: int) -> list[float]:
        return [round(1.0 - y1 / H, 6), round(1.0 - y0 / H, 6)]

    # Measure water top line (shoreline v) directly from exact Nano Banana 3 water mask!
    water_rows = np.where(water_mask.any(axis=1))[0]
    water_v_max = round(1.0 - int(water_rows[0]) / H, 5) if water_rows.size else 0.105

    return {
        "fg": to_v_range(fg_y0, fg_y1),
        "mid": to_v_range(mid_y0, mid_y1),
        "far": to_v_range(far_y0, far_y1),
        "waterV": water_v_max,
        "vesselAspect": round(vw_out / vh_out, 4),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--city", choices=["shanghai", "new-york", "all"], default="shanghai")
    parser.add_argument("--no-ktx2", action="store_true", help="Skip KTX2 encoding")
    args = parser.parse_args()

    bounds: dict = {}
    if BOUNDS_JSON.exists():
        bounds = json.loads(BOUNDS_JSON.read_text(encoding="utf-8"))

    cities = ["shanghai", "new-york"] if args.city == "all" else [args.city]
    for city in cities:
        bounds[city] = install_city(city)
        print(f"Installed {city}: {bounds[city]}")

    BOUNDS_JSON.write_text(json.dumps(bounds, indent=2) + "\n", encoding="utf-8")

    if not args.no_ktx2:
        for city in cities:
            subprocess.run(
                ["node", str(REPO_ROOT / "scripts/assets/encode-ktx2.mjs"), "--filter", f"panoramas/mpi/{city}"],
                cwd=str(REPO_ROOT),
                check=True,
            )


if __name__ == "__main__":
    main()
