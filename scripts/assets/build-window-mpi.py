#!/usr/bin/env python3
"""Offline Multi-Plane Image (MPI) + 3D normal + night + river vessel generator using Nano Banana 3.

Uses `gemini-api image` (`gemini-nano-banana-3`) to produce 1:1 pixel-aligned:
  1. Open-ended semantic depth-layer masks (sky, water, foreground, midground, distant)
  2. Occlusion-removed & inpainted midground/far building plates
  3. Camera-space 3D surface normals (ignoring glass reflections)
  4. 1:1 pixel-aligned night illumination plates
  5. Photo-realistic city-specific river vessels (day albedo, night emissive, 3D normal)

Run via `uv`:
  uv run --with pillow --with numpy --with scipy scripts/assets/build-window-mpi.py --city shanghai
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

REPO_ROOT = Path(__file__).resolve().parents[2]
PANORAMA_DIR = REPO_ROOT / "public" / "media" / "panoramas"
WORK_ROOT = REPO_ROOT / ".cache" / "window-mpi"

# Target flat hex palette for segmentation decoding
SEG_PALETTE = {
    "sky": np.array([0, 0, 255], dtype=np.float32),       # #0000FF
    "water": np.array([0, 255, 0], dtype=np.float32),     # #00FF00
    "fg": np.array([255, 0, 0], dtype=np.float32),        # #FF0000 (Layer 3: foreground waterfront)
    "mid": np.array([255, 255, 0], dtype=np.float32),     # #FFFF00 (Layer 2: midground supertalls)
    "far": np.array([255, 0, 255], dtype=np.float32),     # #FF00FF (Layer 1: distant skyline)
}
SEG_NAMES = list(SEG_PALETTE.keys())
SEG_RGB = np.stack([SEG_PALETTE[k] for k in SEG_NAMES], axis=0)  # (5, 3)

CITY_CONFIG = {
    "shanghai": {
        "source": PANORAMA_DIR / "shanghai-day.webp",
        "width": 4096,
        "height": 1824,
        "needs_upscale": False,
        "seg_prompt": (
            "Generate a strict 1:1 pixel-aligned flat-color semantic depth-layer segmentation map of this Shanghai Lujiazui skyline photograph. "
            "Use ONLY these 5 exact solid flat hex colors with zero gradients, zero outlines, zero borders, zero anti-aliasing halos, and zero original texture:\n"
            "- #0000FF (pure blue): entire sky and clouds.\n"
            "- #00FF00 (pure green): entire Huangpu River water surface at the bottom.\n"
            "- #FF0000 (pure red): FOREGROUND waterfront structures closest to the river — the Oriental Pearl Tower (entire spire, upper/lower spheres, legs, base), "
            "the Shanghai International Convention Center with its two glass globe domes, the waterfront embankment wall, trees along the river promenade, docked boats on the left, "
            "the white/beige low-rise waterfront buildings directly along the shore, and the front-row golden Aurora Plaza building.\n"
            "- #FFFF00 (pure yellow): MIDGROUND supertall skyscrapers rising behind the front row — Shanghai Tower (tall twisting skyscraper), "
            "Shanghai World Financial Center (trapezoid opening), Jin Mao Tower, HSBC / Bank of China / Mirae Asset towers, and mid-row glass skyscrapers behind the foreground row.\n"
            "- #FF00FF (pure magenta): FAR DISTANT background skyline — the far-left and far-right distant residential/office clusters and any distant towers further back.\n"
            "Keep every building spire, antenna, and tree silhouette crisp and pixel-accurate."
        ),
        "inpaint_mid_prompt": (
            "Edit ONLY the white-masked foreground area while keeping every black-masked unmasked pixel 1:1 identical. "
            "Completely remove the foreground waterfront structures inside the white mask (the Oriental Pearl Tower, the Convention Center glass domes, "
            "front-row waterfront low-rise buildings, docked boats, and promenade trees). "
            "Seamlessly reconstruct the hidden lower portions of the midground skyscrapers behind them (Jin Mao, SWFC, Shanghai Tower, and mid-row Lujiazui glass towers) "
            "and extend the overcast neutral gray sky and clean waterfront embankment horizon behind where the removed foreground structures stood. "
            "Match the exact diffuse overcast daylight, lens perspective, and architectural realism of the original photograph."
        ),
        "night_prompt": (
            "Transform this exact Shanghai Lujiazui skyline photograph into an ultra-sharp, photorealistic night photograph while preserving STRICT 1:1 pixel-for-pixel alignment "
            "of every building edge, spire, window grid, tree line, and riverbank. Do not move, resize, or alter any geometry. "
            "Illuminate the skyline naturally as seen from The Bund at night: warm-white and cool-white illuminated office window grids across Shanghai Tower, SWFC, Jin Mao, and glass towers; "
            "iconic soft magenta-pink and warm gold architectural lighting on the Oriental Pearl Tower spheres and spire; warm golden glow on Aurora Plaza and waterfront streetlamps along the embankment. "
            "Keep the sky a clean, uniform deep twilight-navy with no clouds, and keep the river dark."
        ),
        "vessel_day_prompt": (
            "Generate a crisp, photorealistic pure side-elevation profile photograph of a modern Shanghai Huangpu River luxury sightseeing cruise ship facing right, "
            "shot from a distant riverfront perspective with a long telephoto lens (minimal perspective distortion, flat orthogonal side view). "
            "Sleek white three-deck hull with dark wrap-around panoramic glass windows on deck 1 and deck 2, open top viewing deck with fine white railings and a compact forward bridge. "
            "Lit by soft, even diffuse overcast daylight with no harsh cast shadows, no water, no reflection, isolated cleanly on a transparent background. "
            "Center the vessel horizontally occupying 88% of image width."
        ),
        "vessel_night_prompt": (
            "Transform this exact cruise ship image into a night-time illuminated version while maintaining STRICT 1:1 pixel-for-pixel alignment and transparent background. "
            "Keep the hull silhouette identical. Light up the panoramic cabin windows with warm golden interior light and visible ceiling light fixtures, "
            "add crisp warm-white architectural LED strip accents along the deck rooflines, subtle white masthead light, and a small glowing green starboard navigation light near the bridge. "
            "Darken the unlit white hull surfaces naturally into cool night shadow. Keep the background completely transparent."
        ),
    },
    "new-york": {
        "source": PANORAMA_DIR / "new-york-day.webp",
        "width": 4096,
        "height": 1296,
        "needs_upscale": True,
        "seg_prompt": (
            "Generate a strict 1:1 pixel-aligned flat-color semantic depth-layer segmentation map of this Manhattan / Hudson River skyline photograph. "
            "Use ONLY these 5 exact solid flat hex colors with zero gradients, zero outlines, zero borders, zero anti-aliasing halos, and zero original texture:\n"
            "- #0000FF (pure blue): entire sky and clouds.\n"
            "- #00FF00 (pure green): entire Hudson River water surface at the bottom.\n"
            "- #FF0000 (pure red): FOREGROUND waterfront structures closest to the Hudson River — piers, docks, Intrepid aircraft carrier and museum structures, "
            "riverside trees, low-rise West Side waterfront buildings, and the immediate front-row towers along the avenue.\n"
            "- #FFFF00 (pure yellow): MIDGROUND major skyscrapers — the tall Hudson Yards glass towers on the right, prominent Midtown West high-rises, and central skyscrapers rising behind the front waterfront row.\n"
            "- #FF00FF (pure magenta): FAR DISTANT background skyline — the farthest Midtown towers, slender supertall spires in the back left, and distant background buildings.\n"
            "Keep every building spire, crane, and roofline crisp and pixel-accurate."
        ),
        "inpaint_mid_prompt": (
            "Edit ONLY the white-masked foreground area while keeping every black-masked unmasked pixel 1:1 identical. "
            "Completely remove the foreground waterfront piers, ships, trees, and immediate riverside buildings inside the white mask. "
            "Seamlessly reconstruct the hidden lower bases of the midground Midtown and Hudson Yards skyscrapers behind them and extend the clean waterfront shoreline and neutral overcast sky. "
            "Match the exact diffuse daylight, lens perspective, and architectural realism of the original photograph."
        ),
        "night_prompt": (
            "Transform this exact Manhattan skyline photograph into an ultra-sharp, photorealistic night photograph while preserving STRICT 1:1 pixel-for-pixel alignment "
            "of every building edge, spire, window grid, and pier. Do not move, resize, or alter any geometry. "
            "Illuminate the skyscrapers with realistic warm-white and cool-white office and residential window grids across Hudson Yards and Midtown, "
            "subtle crown lights on the tallest towers, and warm waterfront pier lights. Keep the sky a clean uniform deep night navy with no clouds, and keep the river dark."
        ),
        "vessel_day_prompt": (
            "Generate a crisp, photorealistic pure side-elevation profile photograph of a modern NYC Ferry commuter catamaran vessel facing right, "
            "shot from a distant Hudson River waterfront perspective with a long telephoto lens (flat orthogonal side view). "
            "Sleek white and teal-blue double-deck commuter ferry with dark panoramic passenger windows, upper open sun deck with safety railings, and forward pilothouse. "
            "Lit by soft, even diffuse overcast daylight with no harsh cast shadows, no water, no reflection, isolated cleanly on a transparent background. "
            "Center the vessel horizontally occupying 88% of image width."
        ),
        "vessel_night_prompt": (
            "Transform this exact NYC Ferry image into a night-time illuminated version while maintaining STRICT 1:1 pixel-for-pixel alignment and transparent background. "
            "Keep the silhouette identical. Light up the interior passenger cabins warmly through the windows, add subtle deck lights, white masthead light, "
            "and a small glowing green starboard navigation light near the pilothouse. Darken the unlit exterior surfaces naturally into cool night shadow. Keep the background completely transparent."
        ),
    },
}

NORMAL_PROMPT = (
    "Generate a camera-space 3D surface normal map aligned 1:1 with every pixel "
    "(+x right, +y up, +z toward viewer; R=(1-nx)/2*255, G=(1+ny)/2*255, B=(1+nz)/2*255): "
    "camera-facing (+Z) is light blue (128,128,255), left-facing (-X) is pinkish red (255,128,128), "
    "right-facing (+X) is teal (0,128,128), up-facing (+Y) is light green (128,255,128), "
    "down-facing (-Y) is purple (128,0,128). "
    "For reflective glass skyscraper facades and windows, predict the flat architectural facade surface normals ignoring any reflections inside the glass. "
    "Strip away all lighting, shadows, and surface textures so only clean 3D architectural geometry normals remain."
)

VESSEL_NORMAL_PROMPT = (
    "Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this vessel "
    "(+x right, +y up, +z toward viewer; R=(1-nx)/2*255, G=(1+ny)/2*255, B=(1+nz)/2*255): "
    "camera-facing (+Z) is light blue (128,128,255), left (-X) is pinkish red (255,128,128), "
    "right (+X) is teal (0,128,128), up (+Y) is light green (128,255,128), down (-Y) is purple (128,0,128). "
    "Predict smooth physical hull curvature and flat glass deck normals, ignoring reflections and stripping away all textures and shadows. "
    "Render the background outside the ship in flat camera-facing neutral normal color (128,128,255)."
)


def locate_gemini_cli() -> str:
    found = shutil.which("gemini-api")
    if found:
        return found
    win_default = Path.home() / "AppData" / "Local" / "Programs" / "gemini-api" / "gemini-api.exe"
    if win_default.exists():
        return str(win_default)
    raise FileNotFoundError("Could not locate `gemini-api` binary in PATH or AppData.")


def run_gemini_image(
    cli: str,
    prompt: str | None,
    out_path: Path,
    *,
    inputs: list[Path] | None = None,
    mask: Path | None = None,
    image_size: str = "4K",
    aspect_ratio: str | None = None,
    background: str | None = None,
    task: str | None = None,
    thinking_level: str = "high",
    force: bool = False,
) -> Path:
    if out_path.exists() and not force:
        print(f"  [cache] {out_path.name}")
        return out_path

    out_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        cli,
        "image",
        "-m",
        "gemini-nano-banana-3",
        "--image-size",
        image_size,
        "--output-mime-type",
        "image/png",
        "--thinking-level",
        thinking_level,
        "--out",
        str(out_path),
    ]
    if inputs:
        cmd += ["--input-resolution", "ultra_high"]
        for inp in inputs:
            send_path = inp
            if inp.stat().st_size > 12 * 1024 * 1024:
                compact = inp.with_suffix(".upload.webp")
                if not compact.exists() or compact.stat().st_mtime < inp.stat().st_mtime:
                    Image.open(inp).convert("RGB").save(compact, "WEBP", quality=96, method=4)
                send_path = compact
            cmd += ["-i", str(send_path)]
    if mask:
        cmd += ["--mask", str(mask)]
    if aspect_ratio:
        cmd += ["--aspect-ratio", aspect_ratio]
    if background:
        cmd += ["--background", background]
    if task:
        cmd += ["--task", task]
    if prompt is not None:
        cmd.append(prompt)

    print(f"  [nb3] -> {out_path.name} ({image_size})")
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        print("STDOUT:", result.stdout, file=sys.stderr)
        print("STDERR:", result.stderr, file=sys.stderr)
        raise RuntimeError(f"gemini-api failed for {out_path.name} (exit {result.returncode})")
    return out_path


def decode_segmentation(seg_path: Path, target_size: tuple[int, int]) -> dict[str, np.ndarray]:
    """Quantize flat-color segmentation map to clean per-class binary masks."""
    img = Image.open(seg_path).convert("RGB").resize(target_size, Image.Resampling.NEAREST)
    arr = np.asarray(img, dtype=np.float32)  # (H, W, 3)

    # Nearest Euclidean color in SEG_RGB
    diff = arr[:, :, None, :] - SEG_RGB[None, None, :, :]
    dist2 = np.sum(diff * diff, axis=-1)
    labels = np.argmin(dist2, axis=-1)  # (H, W) in 0..4

    # Light median filter to remove isolated 1-2px quantization specks without eroding spires
    labels = ndimage.median_filter(labels, size=3)

    masks: dict[str, np.ndarray] = {}
    for idx, name in enumerate(SEG_NAMES):
        masks[name] = (labels == idx).astype(np.float32)
    return masks


def save_normalized_normal(src_path: Path, dst_path: Path, target_size: tuple[int, int]) -> None:
    """Decode, unit-normalize, and save a clean 8-bit camera-space normal PNG."""
    img = Image.open(src_path).convert("RGB").resize(target_size, Image.Resampling.BILINEAR)
    rgb = np.asarray(img, dtype=np.float32)
    v = (rgb / 255.0) * 2.0 - 1.0
    norm = np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-6)
    v = v / norm
    out = np.clip(np.round((v * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(out, mode="RGB").save(dst_path, optimize=True)


def soft_alpha(mask: np.ndarray, feather_px: float = 0.8) -> np.ndarray:
    if feather_px <= 0:
        return np.clip(mask, 0.0, 1.0)
    pil = Image.fromarray(np.uint8(np.clip(mask * 255.0, 0, 255)), mode="L")
    pil = pil.filter(ImageFilter.GaussianBlur(radius=feather_px))
    return np.asarray(pil, dtype=np.float32) / 255.0


def build_rgba_layer(rgb_img: Image.Image, alpha_float: np.ndarray) -> Image.Image:
    rgb = np.asarray(rgb_img.convert("RGB"), dtype=np.uint8)
    a = np.uint8(np.clip(np.round(alpha_float * 255.0), 0, 255))
    rgba = np.dstack([rgb, a])
    return Image.fromarray(rgba, mode="RGBA")


def extract_emissive_and_glass(
    day_img: Image.Image,
    night_img: Image.Image,
    building_mask: np.ndarray,
) -> tuple[Image.Image, np.ndarray]:
    """Compute a clean night illumination RGB plate (sky/water zeroed) aligned 1:1 with day."""
    night_rgb = np.asarray(night_img.convert("RGB"), dtype=np.float32)
    day_rgb = np.asarray(day_img.convert("RGB"), dtype=np.float32)

    # Preserve rich night facade color + lit windows strictly inside building mask
    alpha = soft_alpha(building_mask, feather_px=0.6)
    lit_rgb = np.clip(night_rgb, 0, 255).astype(np.uint8)

    # Estimate specular glass response where daytime facade is cool/blue-tinted and darker than sky
    b_minus_r = np.clip((day_rgb[..., 2] - day_rgb[..., 0]) / 80.0, 0.0, 1.0)
    luma = (0.2126 * day_rgb[..., 0] + 0.7152 * day_rgb[..., 1] + 0.0722 * day_rgb[..., 2]) / 255.0
    glass = np.clip((0.35 + 0.65 * b_minus_r) * (1.0 - np.abs(luma - 0.42) * 1.4), 0.15, 1.0)
    glass *= building_mask

    rgba = np.dstack([lit_rgb, np.uint8(np.clip(np.round(alpha * 255.0), 0, 255))])
    return Image.fromarray(rgba, mode="RGBA"), glass


def process_city(cli: str, city: str, *, force: bool = False, skip_vessel: bool = False) -> None:
    cfg = CITY_CONFIG[city]
    work_dir = WORK_ROOT / city
    work_dir.mkdir(parents=True, exist_ok=True)
    target_size = (cfg["width"], cfg["height"])
    print(f"\n=== Processing {city} ({target_size[0]}x{target_size[1]}) ===")

    # Step 0: Prepare 4K diffuse master
    master_png = work_dir / f"{city}-master.png"
    if not master_png.exists() or force:
        src = Image.open(cfg["source"]).convert("RGB")
        if cfg["needs_upscale"]:
            raw_in = work_dir / f"{city}-src.png"
            src.save(raw_in)
            upscaled = run_gemini_image(
                cli,
                (
                    "Upscale and enhance architectural crispness of this Manhattan skyline photograph to ultra-sharp 4K resolution "
                    "with even, soft overcast daylight (remove harsh clouds/shadows while keeping every building, window grid, and shoreline 1:1 pixel-aligned)."
                ),
                work_dir / f"{city}-upscaled-raw.png",
                inputs=[raw_in],
                image_size="4K",
                force=force,
            )
            src = Image.open(upscaled).convert("RGB")
        src = src.resize(target_size, Image.Resampling.LANCZOS)
        src.save(master_png, optimize=True)
        print(f"  [master] {master_png.name} ({target_size[0]}x{target_size[1]})")

    master_img = Image.open(master_png).convert("RGB")

    # Step 1: Open-ended semantic depth-layer segmentation
    seg_raw = run_gemini_image(
        cli,
        cfg["seg_prompt"],
        work_dir / f"{city}-seg-raw.png",
        inputs=[master_png],
        image_size="4K",
        force=force,
    )
    masks = decode_segmentation(seg_raw, target_size)

    # Save diagnostic preview of decoded segmentation
    vis = np.zeros((target_size[1], target_size[0], 3), dtype=np.uint8)
    for name in SEG_NAMES:
        vis[masks[name] > 0.5] = SEG_PALETTE[name].astype(np.uint8)
    Image.fromarray(vis, mode="RGB").save(work_dir / f"{city}-seg-decoded.png", optimize=True)

    # Compute pixel coverage sanity report
    total_px = float(target_size[0] * target_size[1])
    coverage = {k: round(100.0 * float(masks[k].sum()) / total_px, 1) for k in SEG_NAMES}
    print(f"  [seg coverage %] {coverage}")

    # Step 2: Build dilated foreground inpaint mask & reconstruct midground behind foreground
    fg_bool = masks["fg"] > 0.5
    fg_dilated = ndimage.binary_dilation(fg_bool, iterations=10)
    inpaint_mask_png = work_dir / f"{city}-fg-inpaint-mask.png"
    mask_u8 = np.uint8(fg_dilated) * 255
    Image.fromarray(np.dstack([mask_u8, mask_u8, mask_u8]), mode="RGB").save(inpaint_mask_png)

    mid_inpainted_raw = run_gemini_image(
        cli,
        (
            "Image 1 is the original skyline photograph. Image 2 is a binary mask aligned 1:1 with Image 1 "
            "where WHITE marks the foreground waterfront structures to erase and BLACK marks the midground/background pixels to preserve 1:1 unchanged. "
            + cfg["inpaint_mid_prompt"]
        ),
        work_dir / f"{city}-mid-inpainted-raw.png",
        inputs=[master_png, inpaint_mask_png],
        image_size="4K",
        force=force,
    )
    mid_inpainted_img = (
        Image.open(mid_inpainted_raw).convert("RGB").resize(target_size, Image.Resampling.LANCZOS)
    )

    # Segment the inpainted midground plate so its own sky/water are cleanly transparent
    mid_seg_raw = run_gemini_image(
        cli,
        (
            "Generate a strict 1:1 pixel-aligned 3-color flat segmentation map of this skyline photograph with ZERO gradients and ZERO borders:\n"
            "- #0000FF (pure blue): sky\n"
            "- #00FF00 (pure green): water\n"
            "- #FFFF00 (pure yellow): all buildings, towers, and land embankment."
        ),
        work_dir / f"{city}-mid-seg-raw.png",
        inputs=[mid_inpainted_raw],
        image_size="4K",
        force=force,
    )
    mid_masks = decode_segmentation(mid_seg_raw, target_size)

    # Step 3: Camera-space 3D surface normals (full skyline + midground inpainted)
    normal_fg_raw = run_gemini_image(
        cli,
        NORMAL_PROMPT,
        work_dir / f"{city}-normal-fg-raw.png",
        inputs=[master_png],
        image_size="4K",
        force=force,
    )
    normal_fg_png = work_dir / f"{city}-normal-fg.png"
    save_normalized_normal(normal_fg_raw, normal_fg_png, target_size)

    normal_mid_raw = run_gemini_image(
        cli,
        NORMAL_PROMPT,
        work_dir / f"{city}-normal-mid-raw.png",
        inputs=[mid_inpainted_raw],
        image_size="4K",
        force=force,
    )
    normal_mid_png = work_dir / f"{city}-normal-mid.png"
    save_normalized_normal(normal_mid_raw, normal_mid_png, target_size)

    # Step 4: 1:1 pixel-aligned night illumination plates (foreground & midground)
    night_fg_raw = run_gemini_image(
        cli,
        cfg["night_prompt"],
        work_dir / f"{city}-night-fg-raw.png",
        inputs=[master_png],
        image_size="4K",
        force=force,
    )
    night_fg_img = (
        Image.open(night_fg_raw).convert("RGB").resize(target_size, Image.Resampling.LANCZOS)
    )

    night_mid_raw = run_gemini_image(
        cli,
        cfg["night_prompt"],
        work_dir / f"{city}-night-mid-raw.png",
        inputs=[mid_inpainted_raw],
        image_size="4K",
        force=force,
    )
    night_mid_img = (
        Image.open(night_mid_raw).convert("RGB").resize(target_size, Image.Resampling.LANCZOS)
    )

    # Step 5: Assemble clean RGBA MPI layers with strict pixel-level de-duplication
    # Only keep pixels in Layer 3 (fg) where mid_inpainted actually removed/reconstructed the
    # foreground structure, so no building ever exists identically in both fg and mid.
    master_f = np.asarray(master_img, dtype=np.float32)
    mid_f = np.asarray(mid_inpainted_img, dtype=np.float32)
    change_map = np.mean(np.abs(master_f - mid_f), axis=-1)
    change_smooth = ndimage.gaussian_filter(change_map, sigma=14.0)

    fg_erased = (masks["fg"] > 0.5) & (change_smooth > 14.0)
    # Dilate erased region inside original fg mask so spires and thin borders stay intact
    fg_erased = ndimage.binary_dilation(fg_erased, iterations=12) & (masks["fg"] > 0.5)
    # Remove tiny noise speckles (< 800px)
    fg_lbl, fg_n = ndimage.label(fg_erased)
    fg_final = np.zeros_like(masks["fg"])
    for lbl in range(1, fg_n + 1):
        comp = fg_lbl == lbl
        if int(comp.sum()) >= 800:
            fg_final[comp] = 1.0

    fg_alpha = soft_alpha(fg_final, feather_px=0.6)
    fg_day_rgba = build_rgba_layer(master_img, fg_alpha)
    fg_night_rgba, _ = extract_emissive_and_glass(master_img, night_fg_img, fg_final)

    # Layer 2: Midground supertalls (complete buildings reconstructed behind fg, excluding far/sky/water)
    mid_building = (1.0 - mid_masks["sky"] - mid_masks["water"]) > 0.5
    far_dilated = ndimage.binary_dilation(masks["far"] > 0.5, iterations=10) & (~fg_dilated)
    mid_clean = mid_building & (~far_dilated)
    # Remove tiny disconnected coastal fragments on far edges (< 2500px)
    mid_lbl, mid_n = ndimage.label(mid_clean)
    mid_only = np.zeros_like(masks["mid"])
    for lbl in range(1, mid_n + 1):
        comp = mid_lbl == lbl
        if int(comp.sum()) >= 2500:
            mid_only[comp] = 1.0
    mid_alpha = soft_alpha(mid_only, feather_px=0.6)
    mid_day_rgba = build_rgba_layer(mid_inpainted_img, mid_alpha)
    mid_night_rgba, _ = extract_emissive_and_glass(mid_inpainted_img, night_mid_img, mid_only)

    # Layer 1: Distant skyline (magenta mask, cleanly isolated on left & right wings)
    far_mask = masks["far"]
    far_alpha = soft_alpha(far_mask, feather_px=0.7)
    far_day_rgba = build_rgba_layer(master_img, far_alpha)
    far_night_rgba, _ = extract_emissive_and_glass(master_img, night_fg_img, far_mask)

    out_dir = work_dir / "layers"
    out_dir.mkdir(parents=True, exist_ok=True)
    fg_day_rgba.save(out_dir / f"{city}-layer-fg-day.png", optimize=True)
    fg_night_rgba.save(out_dir / f"{city}-layer-fg-night.png", optimize=True)
    shutil.copy2(normal_fg_png, out_dir / f"{city}-layer-fg-normal.png")

    mid_day_rgba.save(out_dir / f"{city}-layer-mid-day.png", optimize=True)
    mid_night_rgba.save(out_dir / f"{city}-layer-mid-night.png", optimize=True)
    shutil.copy2(normal_mid_png, out_dir / f"{city}-layer-mid-normal.png")

    far_day_rgba.save(out_dir / f"{city}-layer-far-day.png", optimize=True)
    far_night_rgba.save(out_dir / f"{city}-layer-far-night.png", optimize=True)

    print(f"  [layers ready] {out_dir}")

    # Step 6: Photo-realistic city vessel (day RGBA, night RGBA, 3D normal)
    if not skip_vessel:
        v_dir = work_dir / "vessel"
        v_dir.mkdir(parents=True, exist_ok=True)
        v_day = run_gemini_image(
            cli,
            cfg["vessel_day_prompt"],
            v_dir / f"{city}-vessel-day.png",
            image_size="2K",
            aspect_ratio="21:9",
            background="transparent",
            force=force,
        )
        run_gemini_image(
            cli,
            cfg["vessel_night_prompt"],
            v_dir / f"{city}-vessel-night.png",
            inputs=[v_day],
            image_size="2K",
            aspect_ratio="21:9",
            background="transparent",
            force=force,
        )
        v_norm_raw = run_gemini_image(
            cli,
            VESSEL_NORMAL_PROMPT,
            v_dir / f"{city}-vessel-normal-raw.png",
            inputs=[v_day],
            image_size="2K",
            aspect_ratio="21:9",
            force=force,
        )
        v_size = Image.open(v_day).size
        save_normalized_normal(v_norm_raw, v_dir / f"{city}-vessel-normal.png", v_size)
        print(f"  [vessel ready] {v_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--city", choices=["shanghai", "new-york", "all"], default="shanghai")
    parser.add_argument("--force", action="store_true", help="Regenerate cached Nano Banana 3 outputs")
    parser.add_argument("--skip-vessel", action="store_true", help="Skip river vessel generation")
    args = parser.parse_args()

    cli = locate_gemini_cli()
    cities = ["shanghai", "new-york"] if args.city == "all" else [args.city]
    for city in cities:
        process_city(cli, city, force=args.force, skip_vessel=args.skip_vessel)


if __name__ == "__main__":
    main()
