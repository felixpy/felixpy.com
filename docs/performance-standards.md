# Studio performance standards

Product hardware targets and judgment principles for changes affecting `src/scene/` or `public/media/`. Machine-readable thresholds live in [budgets.json](../scripts/performance/budgets.json); static and runtime guardrails are enforced by [performance-guardrails.spec.ts](../tests/performance-guardrails.spec.ts) and [ktx2-textures.spec.ts](../tests/ktx2-textures.spec.ts).

## Product targets

| Hardware and quality tier                 | Native 3D drawing buffer | Nominal target | Minimum average (-5%) | Stretch target |
| ----------------------------------------- | ------------------------ | -------------: | --------------------: | -------------- |
| RTX 4090, all settings at highest quality | 3840 × 2160              |        144 FPS |             136.8 FPS | —              |
| Intel UHD 770, low quality                | 1920 × 1080              |         30 FPS |              28.5 FPS | 60 FPS         |

| Target cadence | Frame budget | CPU / GPU P95 work budgets | Presented-frame P95 / P99 limits |
| -------------- | ------------ | -------------------------- | -------------------------------- |
| 144 FPS        | 6.94 ms      | 4.5 / 5.8 ms               | 7.2 / 7.5 ms                     |
| 60 FPS         | 16.67 ms     | 10 / 14 ms                 | 17.0 / 17.5 ms                   |
| 30 FPS         | 33.33 ms     | 20 / 28 ms                 | 34.0 / 35.0 ms                   |

## Loading and runtime experience

- **P0 desk-first entry:** Provide visible loader feedback at least once per second without main-thread freezes, dismiss the loader once the initial desk view (front shell, desk zone, active exterior/PMREM, visible P0 shaders and textures) is ready, and stream off-screen P1/P2 zones and alternate environments via an interaction-yielding background scheduler (pausing background GPU/mount work during pointer/touch drags, boosting requested zones immediately on early interaction).
- **Zero post-prewarm stalls:** Once background prewarm settles (or under `?studio-prewarm=full`), 360° camera turns and window city/weather/time-of-day switches incur `0` new shader compilations and `0` frames `> 50 ms`.

## Engineering judgment guardrails

Mechanically checked rules (no `RectAreaLight`, `customProgramCacheKey` pairing, offline PMREM, no duplicate `*-room.glb` / 2D lightmaps, `defines.PHYSICAL` hygiene, demand-driven shadows, CSS-pixel scissor coordinates, mandatory KTX2 encoding, and regression budget ratchets) live in `tests/performance-guardrails.spec.ts`, `tests/ktx2-textures.spec.ts`, and `scripts/performance/budgets.json`. Keep these design principles alongside them:

- **Preserve art provenance:** Never modify `.blend` source masters in `felix-studio-art` for web workarounds; reserve lazy splits for genuinely concealed interiors.
- **Scope specialized shader patches:** Gate localized hooks (cabinet spots, case emitters) behind explicit `material.userData` opt-in flags so unrelated room materials avoid extra register pressure and compile cost.
- **Keep rendering lean:** Prefer `InstancedMesh` for `>= 4` repeated same-material parts, route rigid static subtrees through `batchRoomStaticGeometry()`, prefer zero-copy CSS grading over fullscreen offscreen copies, and sleep off-screen/hidden animations (`zoneCuller.isZoneVisible()`, paused when hidden or inside full-screen UI).

## Reproducible measurements

- **Delivery & cache audit:** `node scripts/performance/studio-delivery-audit.mjs` (verifies cold wire transfer and `0` warm immutable `HTTP 304` revalidations).
- **Hardware frame & GPU timing:** `node scripts/performance/studio-benchmark.mjs 4k 1 --seconds=10 --gpu-timing --draw-calls --check-shaders` (use `uhd-native` for 1080p iGPU; avoid Playwright route interception on warm cache runs so HTTP disk cache remains active).
- Record tested commit, hardware/driver, viewport/DPR, and before/after visual checks in the pull request description when landing performance changes.
