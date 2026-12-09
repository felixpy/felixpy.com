# Window Exterior Overhaul: Multi-Plane Depth Layers, Real-Time Sky/Clouds/Water, 4-Phase Time of Day, and Photo-Realistic River Vessels

- **Date:** 2026-12-09
- **Status:** In Progress
- **Applicable Standards:** [Studio performance standards](../performance-standards.md), [Media](../media.md)

## 1. Problem Statement

The current single-plate panorama system (`src/scene/window-depth.ts`, `src/scene/exterior.ts`) has four structural visual limitations:

1. **Low effective resolution and ETC1S mush:** `shanghai-clear.webp` (`1880×836`), `shanghai-night.webp` (`1880×836`), and `new-york-day.webp` (`2172×688`) span 167° horizontally and suffer from heavy oversampling and ETC1S block artifacts at 4K.
2. **Flat skyline feel on camera motion:** In `shanghai-depth.png` (`768×342`, blurred `radius=3.5`), near water consumes the depth dynamic range while single-layer UV warping cannot reveal occluded background pixels without rubber-sheet stretching.
3. **Static sky and coarse water mask:** Clouds are frozen into the background plate, water is clipped by a 9-point polyline (`shoreline[9]`), and water specular highlight direction is hardcoded rather than driven by sun azimuth/elevation.
4. **2-state time of day & unintegrated ferry:** `Environment` only toggles `night: boolean`; `river-ferry.glb` uses constant emissive lighting with no exterior sunlight, aerial perspective haze, bow wave, or crisp dynamic night reflection.

## 2. Target Architecture (Scheme A — Hybrid MPI + Real-Time 3D Sky & Water)

Replace the single-photo depth warp with a 5-layer real-time exterior stack (`<= 7` draw calls total):

| Layer                              | Representation                                                              | Depth / Radius | Rendering                                                                                                                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer 0: Sky & Clouds**          | Procedural 3D hemispherical sky dome                                        | `R = 2600m`    | Physical Rayleigh/Mie atmospheric scattering + dual-layer wind-advected volumetric clouds with sun forward-scattering rim lighting and night urban horizon glow                   |
| **Layer 1: Distant Skyline**       | Curved transparent MPI cylinder arc (4K UASTC)                              | `R = 1650m`    | Distant background skyline, strong aerial perspective haze, night lights                                                                                                          |
| **Layer 2: Midground Supertalls**  | Curved transparent MPI cylinder arc (4K UASTC) + 3D normal + emissive/glass | `R = 920m`     | Occlusion-removed & inpainted via Nano Banana 3 so foreground towers glide cleanly in front with zero holes or stretching                                                         |
| **Layer 3: Foreground Waterfront** | Curved transparent MPI cylinder arc (4K UASTC) + 3D normal + emissive/glass | `R = 470m`     | Sub-pixel segmented front-row landmarks (Oriental Pearl, waterfront trees, piers), sharpest contrast, live normal relighting & glass sun glint                                    |
| **Layer 4: 3D River & Vessel**     | Horizontal 3D water plane mesh + photo-realistic city-specific vessel       | `80m – 480m`   | Dual-frequency wave normal map, real-time GGX sun glitter path, Fresnel sky + moving cloud + skyline + vessel reflections, bow wave foam, stern wake, contact waterline occlusion |

### Artistic Parallax Calibration

Real room camera translation is `~1.8–2.4m`. To deliver natural, immediately perceptible multi-building parallax without distorting building proportions, camera translation offsets are amplified smoothly (`parallaxScale = 3.2`) on the MPI building layers while preserving exact window framing and rain-glass optical refraction.

## 3. Offline Nano Banana 3 Perception Pipeline

Script: `scripts/assets/build-window-mpi.py` (invokes `gemini-api image` with `gemini-nano-banana-3`, `--thinking-level high`, `--input-resolution ultra_high`, `--output-mime-type image/png`).

Per city (Shanghai from 5K `shanghai-day.webp`, New York from upscaled 4K `new-york-day.webp`):

1. **Open-ended flat-color segmentation mask** (`4K` PNG): sky (`#0000FF`), water (`#00FF00`), Layer 3 foreground waterfront (`#FF0000`), Layer 2 midground supertalls (`#FFFF00`), Layer 1 distant skyline (`#FF00FF`). Quantized via nearest-hex decoding + morphological cleanup.
2. **Occlusion removal & background inpainting**: Nano Banana 3 removes Layer 3 foreground landmarks using masked/natural-language editing to produce complete, 1:1 aligned Layer 2 midground buildings behind them.
3. **Camera-space 3D surface normals** (ignoring glass reflections, flat architectural facade normals) decoded via `v = (rgb / 255) * 2 - 1` and normalized.
4. **1:1 pixel-aligned night emissive + glass specular map** extracted from unified geometry so all 4 time phases align to the exact pixel.
5. **City-specific photo-realistic river vessels** (Shanghai Huangpu sightseeing cruise; New York NYC Ferry) with transparent alpha, 3D surface normal, and night cabin emissive texture.
6. **GPU texture encoding**: `scripts/assets/encode-ktx2.mjs` encodes MPI layers as `srgb-uastc`, normals as `normal` UASTC, and masks/emissive as `linear`/`srgb-uastc`.

## 4. 4-Phase Time of Day (`dawn` · `day` · `dusk` · `night`)

- Extend `Environment` with `timeOfDay: 'dawn' | 'day' | 'dusk' | 'night'` while maintaining `night: boolean` (`timeOfDay === 'night'`) for full `felix-studio-v1` storage and test compatibility.
- **Dawn (`~05:30–07:30`)**: Low elevation (~12°) cool-warm pale rose-gold sun (`#ffd4ab`), crisp blue sky fill (`#7ea8d8`), long soft Venetian blind light bands across the desk, practical lamps off.
- **Day (`~07:30–17:00`)**: High elevation (~46°) neutral daylight (`#fff4e4`), bright sky aperture, practical lamps off.
- **Dusk (`~17:00–19:30`)**: Low grazing elevation (~9°) rich golden-amber sun (`#ff9242`), deep twilight violet-blue shadow fill (`#4c5c8f`), dramatic long sunset stripes through blinds, partial warm practicals (desk lamp + floor lamp) enabled for warm-vs-cool cinema contrast.
- **Night (`~19:30–05:30`)**: Zero direct sun, cool lunar/city aperture glow (`#7caae0`), urban horizon skyglow + drifting dark clouds, glowing city windows & shimmering river reflections, full indoor warm lighting.

## 5. Verification & Performance Gates

- Active `RectAreaLight` count remains `0`; exterior stack adds `<= 7` draw calls (well inside `<= 550` desk budget).
- No synchronous `PMREMGenerator` calls on startup or phase switches; reuse existing offline `.pmrem.gz` probes with smooth intensity/tint blending for dawn/dusk.
- `npm run build`, unit tests, and Playwright E2E + visual screenshot inspection across Dawn, Day, Dusk, Night, angled parallax viewpoints, and vessel closeups.
