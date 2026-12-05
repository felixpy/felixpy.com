# Progressive P0 Desk-First Loading and Asset Worker Pipeline

This plan cuts initial loading duration and eliminates loader progress-bar freezes across both desktop and mobile by entering the **P0 Desk View** first, moving heavy binary decompression and asset decoding into a Transferable Web Worker pipeline, and streaming/prewarming off-screen 360° zones and alternate window/lighting environments through a strict interaction-yielding background scheduler. All runtime rendering, shader, draw-call, mobile memory, and warm-cache guardrails in [Studio performance standards](../performance-standards.md) remain intact.

## Goals

1. **P0 desk-first entry (PC & mobile):** Gate Loading Screen dismissal (`studio-room-shaded` / `onReady`) strictly on assets, shaders, and GPU texture uploads visible in the initial desk view: front room shell, `zone-desk`, `room-parts.bpk`, desk `room-lod.gz` / `surfaceFinish` normals, only the active city + active day/night window panorama and depth map, and only the active day/night PMREM probe. Keep `?studio-prewarm=full` as an explicit opt-in for full-room blocking comparisons.
2. **Smooth loader cadence (zero main-thread freezes):** Re-enable time-sliced `buildStudioSteps` (`<= 12 ms` loader-phase slice budget to preserve 60 FPS without wasting loader frames, dropping to `<= 4 ms` for post-load background idle work) on the default progressive startup path and move CPU-heavy decompression/unpacking off the main thread so the phosphor loader and progress bar animate smoothly without 750+ ms long-task freezes.
3. **Off-main-thread Asset Worker pipeline:** Offload `.bpk` / packed-buffer gzip decompression and binary unpacking, PMR2 `.pmrem.gz` inflate + HalfFloat cubemap decoding, and `.glb.gz` / `.glb` inflate + Meshopt decoding to a Vite-bundled module Web Worker pool (`src/scene/asset-decode.worker.ts` + `src/scene/asset-worker-client.ts`) using zero-copy Transferable `ArrayBuffer` handoffs, with automatic main-thread fallback when `typeof Worker === 'undefined'` and mobile concurrency capping (`1` worker on mobile, up to `2` on desktop).
4. **Zero-stutter P1/P2 background prewarm:** Immediately after P0 dismissal, download and decode **P1** (east-workshop, south-rear, `workshop-tools.bpk`, fixture reflection probes) and **P2** (active city alternate weather exposure, alternate city panoramas when `platform.rendering.preloadAllWindowCities === true`, opposite day/night PMREM — gated until all P1 zones unlock) in strict priority order while pausing all background main-thread GPU/mount work whenever `interacting.current === true`, within `80 ms` of interaction release, or while `paused === true`. Bypass `idleFpsCap: 30` throttling on mobile until background prewarm completes so P1 zones unlock within `< 3 s`.
5. **Seamless early-interaction priority boost:** If the user turns toward east/south or uses the remote before P1/P2 settles, boost the requested zone or environment immediately without interrupting the active gesture or regressing steady-state render budgets.

## Measured Baseline (BEFORE — `origin/dev` @ `cc195b2`)

Measured on Windows Chrome (`ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)`) against a local pre-compressed Brotli-6 immutable-cache HTTP server with deterministic clear-night weather fixture (`api.open-meteo.com` mocked via CDP Fetch so native HTTP disk cache remains active):

| Profile & visit                                             | Loader duration | `studio-room-shaded` | `studio-room-rear-ready` | `loaderLongTaskMax` (sum / count) | Max loader rAF gap | `roomBuild` / `materialPrep` / `shaderWarm` | GL uploads & programs before dismiss | Pre-shaded wire (reqs)        | Settled wire (reqs) |
| ----------------------------------------------------------- | --------------: | -------------------: | -----------------------: | --------------------------------: | -----------------: | ------------------------------------------- | ------------------------------------ | ----------------------------- | ------------------- |
| Desktop cold (`1920×1080`, `dpr=1`)                         |        6,270 ms |             6,362 ms |                 3,345 ms |            769 ms (2,403 ms / 11) |           1,057 ms | 552 / 191 / 4,490 ms                        | 2,097 calls (154 ms) / 78 programs   | 26.49 MB (101)                | 28.86 MB (106)      |
| Desktop warm (`1920×1080`, `dpr=1`)                         |        2,007 ms |             2,084 ms |                 1,732 ms |               349 ms (961 ms / 6) |             449 ms | 305 / 223 / 972 ms                          | 2,132 calls (81 ms) / 78 programs    | 0.25 MB (100, 98 hits, 0 304) | 0.25 MB (104)       |
| Mobile cold (`390×844`, `dpr=2`, `?studio-platform=mobile`) |        3,550 ms |             3,621 ms |                 2,430 ms |             757 ms (1,176 ms / 7) |           1,051 ms | 557 / 108 / 2,033 ms                        | 1,924 calls (142 ms) / 76 programs   | 25.02 MB (92)                 | 25.86 MB (93)       |
| Mobile warm (`390×844`, `dpr=2`, `?studio-platform=mobile`) |        1,649 ms |             1,699 ms |                 1,139 ms |               336 ms (590 ms / 4) |             429 ms | 290 / 105 / 790 ms                          | 1,950 calls (70 ms) / 76 programs    | 0.00 MB (89, 88 hits, 0 304)  | 0.00 MB (90)        |

### Bottleneck Diagnosis

1. **Full-room shader compilation on startup (`shaderWarm`: 4,490 ms desktop cold / 2,033 ms mobile cold / 790–972 ms warm):** Compiling all 76–78 programs across all four zones before dismissing the loader dominates wall-clock load time.
2. **Synchronous main-thread build and unpacking (`loaderLongTaskMax`: 757–769 ms cold / 336–349 ms warm; max rAF gap > 1,050 ms):** Un-sliced `roomBuild` (552–557 ms cold), `materialPrep` (108–223 ms), and main-thread gzip inflate + unpack (`partsStudio` ~144 ms + `partsWorkshop` ~203–244 ms) freeze the loading screen for over a second.
3. **Non-P0 blocking downloads before dismissal (25.02–26.49 MB):** Before entering the desk view, startup downloads `zone-south-rear.glb.gz` (5.67 MB), `zone-east-workshop.glb.gz` (1.23 MB), `workshop-tools.bpk`, non-active city panoramas on desktop (1.57 MB / 10 reqs), and fixture + opposite-phase PMREM lighting probes (1.81–2.07 MB / 7–8 reqs).

## Architecture and Module Ownership

### 1. Web Worker Asset Decode Pipeline

- **`src/scene/asset-decode.worker.ts` & `src/scene/asset-worker-client.ts`:** Typed Vite module worker pool (`new Worker(new URL('./asset-decode.worker.ts', import.meta.url), { type: 'module' })`) transferring raw and decoded `ArrayBuffer` payloads with zero copies, honoring mobile concurrency caps (`1` worker on mobile, up to `2` on desktop), and falling back transparently to synchronous/inline decode in environments without `Worker` (e.g., Node unit tests).
- **`src/scene/packed-buffer.ts` & `src/scene/blender-library.ts`:** Offload `.bpk` / packed mesh gzip decompression and binary buffer unpacking to the Asset Worker.
- **`src/scene/pmrem-decode.ts`:** Offload PMR2 `.pmrem.gz` gzip inflation and HalfFloat `Uint16Array` cubemap decoding to the Asset Worker.
- **`src/scene/zone-bundles.ts` & `src/scene/display-model.ts`:** Offload `.glb.gz` / `.glb` fetch + gzip inflate + Meshopt decoding off the main thread while preserving `assetUrl` / `LoadingManager.resolveURL` content-hashed URLs, glTF node names, materials, KTX2 embedded textures, and `HeroLru` contracts.

### 2. Progressive P0 / P1 / P2 Loading and Idle-Yielding Scheduler

- **`src/scene/StudioView.tsx`, `src/scene/Finish.tsx`, `src/scene/room-warmup.ts`, `src/scene/studio.ts`, `src/scene/rear-loading.ts`:**
  - **Time-sliced P0 build:** Re-enable time-sliced `buildStudioSteps` and P0 material prep (`<= 12 ms` loader slice budget) on the default progressive path and report smooth `0% -> 100%` P0 progress milestones.
  - **P0 dismissal gate & furniture-shell Zone Readiness Gate:** Wait for front room shell, `zone-desk`, active city + active day/night window panorama/depth, active day/night PMREM (`reflectionMap.select`), visible P0 non-gated architecture & furniture-shell shaders (`compileVisible` with `includeNonExcludedVisible` via `gl.compileAsync` covering workbench desk/pegboard/task lamp, fabrication stand, display vitrine glass/oak carcass, floor lamp, and north bookcase while skipping gated `deferredPropRoots` and hidden close-ups), P0 desk texture uploads, a 1-frame `64×64` desk-facing shadow warmup when shadows are enabled, and the initial desk frame render before firing `studio-room-shaded` and `onReady`. Light-safe gating (`applyZoneGate` / `releaseZoneGate`) keeps only heavy placed/interior `deferredPropRoots` (pegboard tools, workbench electronics/printer, vitrine inventory/mounts, field gear, task chair) hidden until their P1 load, localized batching, `compileAsync`, trickle upload, and `64×64` silent warm sweep finish, so an immediate 0 ms 360° spin reveals furnished room shells with zero mid-drag shader compiles.
  - **P1 background queue (360° readiness):** Immediately after P0 dismissal, start `prepareRear()` (`zone-east-workshop`, `zone-south-rear`, `workshop-tools.bpk`) and idle-queued `preloadFixtureReflections()`.
  - **P2 background queue (window/daylight switching):** Queue active city alternate weather exposure, then other cities' window panoramas (only when `platform.rendering.preloadAllWindowCities === true`) via `bgTextureProxy` and the opposite day/night PMREM (`reflectionMap.preload()`) via `enqueueIdleTask`.
  - **Interaction-yielding main-thread budget:** Pause all background GPU/mount work whenever `interacting.current === true`, within `80 ms` after interaction release, or while `paused === true`; bypass mobile `idleFpsCap: 30` throttling while P1/P2 prewarm is still active. On idle frames (shared `6 ms` budget):
    - Run localized static batching per arrived rear subtree instead of re-batching the whole room.
    - Micro-batch `gl.compileAsync` (`<= 12` with `KHR_parallel_shader_compile`, `2` sync) and overlap ready texture uploads (`<= 24` textures within `5 ms` budget) concurrently with in-flight shader linking.
    - Execute one hidden `64×64` scissor warm draw per completed background zone as soon as its shaders and ready textures finish (without starving on placeholder textures or P2 work) so turning to that zone incurs zero shader compiles or VBO upload stalls.
  - **Early-interaction priority boost:** Immediately elevate the requested zone or environment if the user spins toward east/south or clicks the remote before P1/P2 completes.
  - **Platform contracts preserved:** Keep `StudioPlatformProfile` mobile budgets (`maxDpr`, `antialias`, `paused`, `idleFpsCap: 30`, `preloadAllWindowCities: false`, `heroLruCapacity: 1`, `onComputerReady`, `onContextLost`), `0` `RectAreaLight`s, desk draws `<= 550`, compiled shader programs `<= 100`, and `?studio-prewarm=full` intact.

## Measured Results (AFTER — `perf/progressive-worker-loading`)

Verified on the same machine and matched harness (`Chrome ANGLE D3D11 RTX 4090`, local pre-compressed Brotli-6 immutable-cache server, clear-night weather fixture):

| Profile & visit                                             | Loader duration (Δ) | `studio-room-shaded` (Δ) | `shaderWarm` & programs (Δ)  | `loaderLongTaskMax` (Δ) | Max loader rAF gap (Δ) | Pre-shaded wire / reqs (Δ)    | `rearReady` (+bg)  | `postLoaderLongTaskMax` |
| ----------------------------------------------------------- | ------------------- | ------------------------ | ---------------------------- | ----------------------- | ---------------------- | ----------------------------- | ------------------ | ----------------------- |
| Desktop cold (`1920×1080`, `dpr=1`)                         | 4,909 ms (-21.7%)   | 4,974 ms (-21.8%)        | 3,116 ms / 61 progs (-30.6%) | 246 ms (-68.0%)         | 330 ms (-68.8%)        | 16.50 MB / 87 (-37.7% / -14)  | 5,238 ms (+264 ms) | 0 ms                    |
| Desktop warm (`1920×1080`, `dpr=1`)                         | 1,787 ms (-11.0%)   | 2,116 ms\*               | 148 ms / 61 progs (-84.8%)   | 256 ms (-26.6%)         | 299 ms (-33.4%)        | 0.00 MB / 86 (-0.25 MB / -14) | 2,370 ms (+253 ms) | 0 ms                    |
| Mobile cold (`390×844`, `dpr=2`, `?studio-platform=mobile`) | 3,017 ms (-15.0%)   | 3,085 ms (-14.8%)        | 1,011 ms / 59 progs (-50.3%) | 243 ms (-67.9%)         | 335 ms (-68.1%)        | 16.15 MB / 84 (-35.5% / -8)   | 3,459 ms (+374 ms) | 0 ms                    |
| Mobile warm (`390×844`, `dpr=2`, `?studio-platform=mobile`) | 1,643 ms (-0.4%)    | 1,686 ms (-0.8%)         | 160 ms / 59 progs (-79.8%)   | 158 ms (-53.0%)         | 173 ms (-59.6%)        | 0.00 MB / 83 (0.00 MB / -6)   | 1,890 ms (+204 ms) | 0 ms                    |

_\*Desktop warm `studio-room-shaded` includes a persistent-context reload pre-JS navigation offset; net loader duration dropped `2,007 → 1,787 ms` (`-11.0%`)._

### 0 ms Immediate Post-Dismissal 360° Drag Audit (`vite preview`, `1920×1080`)

| Phase                                                             | `newShaderCompiles` / `newProgramLinks` | Long tasks (`maxLongTaskMs`) | `p95` / `max` rAF gap          | Scene draws (`min`)                        |
| ----------------------------------------------------------------- | --------------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------ |
| Immediate 0 ms 360° drag (before Zone Readiness Gate)             | `46` / `23`                             | `20` (`864 ms`)              | `13.9` / `861.1 ms`            | —                                          |
| Immediate 0 ms 360° drag (after furniture-shell gate, 846 frames) | **`0` / `0`**                           | **`0` (`0 ms`)**             | **`7.1` ms** (median `6.9 ms`) | `30` (furnished shells vs `14` bare walls) |
| Post-reveal 360° drag (855 frames)                                | **`0` / `0`**                           | **`0` (`0 ms`)**             | **`7.0` / `7.1 ms`**           | `78` (P1 props revealed cleanly)           |

### Additional Verified Checks

- **P0-only HTML preloads (`vite.config.ts`):** Trimmed `studioFetchPreloads` in `dist/index.html` to the 9 true P0 assets (removing `zone-east-workshop.glb.gz`, `zone-south-rear.glb.gz`, and both `desk-{day,night}.pmrem.gz` while preserving the `isMobileDevice` guard), cutting cold pre-shaded wire transfer by **-37.7%** on desktop (`26.49 → 16.50 MB`) and **-35.5%** on mobile (`25.02 → 16.15 MB`).
- **Worker decode offload & preview bundle:** `partsStudio` unpack dropped **144 → 24 ms** and `partsWorkshop` dropped **244 → 38 ms** off the main thread; `dist/assets/asset-decode.worker-*.js` (30.56 kB) loads HTTP 200 under `vite preview` with `0` page, console, or network errors.
- **First-draw & draw-call parity:** `fullDrawToShaded` dropped **27 → 7.4 ms** (desktop cold) and **27 → 7.5 ms** (desktop warm); desk draw calls remain at **717** (exact baseline parity); total compiled programs stay at **83** (`<= 100`).
- **Fast mobile P1 zone unlock:** Mobile (`390×844`, `dpr=2`, `?studio-platform=mobile`) unlocks `east-workshop` in `+2,694 ms` (`+2,705 ms` @ 4× CPU throttle), `south-rear` in `+2,736 ms` (`+2,917 ms` @ 4×), and `studio-room-bg-prewarm-ready` in `+2,744 ms` (`+2,985 ms` @ 4×, down from ~20 s) with `0` post-loader long tasks at 1×.
- **Post-prewarm remote & audio unification:** Post-prewarm remote city (×2) and day/night (×2) switches incurred **0 shader compiles, 0 texture uploads, 0 long tasks, 8.6 ms max rAF gap**. All 6 studio audio assets are unified to `.m4a` (`audio/mp4`, `-2.35 MB`, HTTP 206 verified under `vite preview`, `0` `.ogg`/`.mp3` requests or 404s) with a 44×44 bottom-left safe-area mobile sound toggle enabling mobile music + rain playback.
- **Automated tests & formatting:** `npm run format:check` (309 files), `npm run build`, `npm run test:ci` (**110/110**), and targeted `@webgl`/unit suites (`tests/mobile-studio.spec.ts` [10/10], `tests/progressive-prewarm.spec.ts` [9/9], `tests/media-manifest.spec.ts` [2/2], `tests/rear-loading.spec.ts` [2/2], `tests/room-warmup.spec.ts` [5/5], `tests/bookshelf-view.spec.ts` [2/2]) all passed.

## Reproducible Checks

Run inside the repository root (Node.js 24+):

```powershell
npm run build
npm run format:check
npm run test:ci
npx playwright test tests/asset-worker.spec.ts tests/progressive-prewarm.spec.ts
npx playwright test tests/mobile-studio.spec.ts tests/rear-loading.spec.ts tests/room-warmup.spec.ts tests/bookshelf-view.spec.ts
node scripts/performance/studio-delivery-audit.mjs
```
