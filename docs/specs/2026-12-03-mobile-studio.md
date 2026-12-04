# Mobile 3D Studio support

This plan brings the interactive 3D studio directly to mobile devices (phones and tablets) while keeping desktop behavior identical to `origin/dev` and preserving the hardware, shader, memory, and visual guardrails in [Studio performance standards](../performance-standards.md).

## Goals

1. **Direct 3D studio entry on mobile:** Remove the mobile short-circuit to the static 2D profile page so mobile visitors enter the 3D room directly, with graceful fallback to `<Profile mobile />` only when WebGL2 is unavailable, the studio bundle fails to load, or a `webglcontextlost` event occurs.
2. **Mobile-native computer and phone interactions:** Clicking the 3D workstation monitor on mobile zooms into the screen and reveals a full-bleed scrollable `MobileProfileOverlay` (`<Profile mobile />`) dismissed via swipe-right (in-page horizontal gesture + `history.pushState`/`popstate` edge-swipe back) or `Escape`, pausing the WebGL render loop while open and never loading the desktop OS `Desktop.tsx` chunk. `PhoneHome` renders as a touch-friendly modal sheet on mobile.
3. **Thermal, VRAM, and sharpness budgets:** Introduce a single platform profile contract (`src/app/studio-platform.ts`) with two mobile sharpness tiers: high-tier mobile GPUs (Apple GPU / Adreno 7xx+ / Immortalis / Mali-G710+ / Mali-G1 / Xclipse 9xx / Maleoon 9xx) render at `maxDpr: 2` with `antialias: true`, while balanced/lower-tier mobile GPUs render at `maxDpr: 1.5` with `antialias: false`. Both tiers keep `defaultQuality: 'low'`, disable shadows and fullscreen CSS filter grading, limit Basis/KTX2 transcode workers to `2`, shrink the Hero mesh LRU cache to `1`, avoid preloading non-active window city panoramas on startup, throttle settled idle rendering to `30` FPS while rendering full speed during touch interaction, and adaptively step down DPR toward `device.minScale` during slow interactions.
4. **Touch navigation and portrait framing:** Support single-finger drag and two-finger pinch zoom (`src/scene/input-controller.ts`), disable hover raycasting on touch devices, adapt vertical FOV smoothly on portrait viewports without wall clipping, preserve camera heading across portrait ↔ landscape resizes, and expose tappable `>= 44 px` exit controls (including workbench exit) inside safe-area insets.
5. **Zero desktop regressions:** Desktop devices keep the exact `origin/dev` rendering defaults, DPR limits, shader counts, keyboard hints, hover picking, projected `PhoneHome`, and full `Desktop` OS surface.

## Architecture and module ownership

- **Platform & graphics detection (`src/app/studio-platform.ts`, `src/app/graphics-device.ts`):**
  - `detectGraphicsProfile(context, mobile)` and `graphicsDevice(mobile)` distinguish mobile GPUs (so iOS/iPadOS `Apple GPU` is not classified as desktop Apple Silicon `high` quality with desktop DPR) while preserving desktop RTX / Apple M1–M4 / Intel UHD 770 / SwiftShader classification.
  - `resolveStudioPlatformProfile({ navigator, search, graphics })` resolves `StudioPlatformProfile` with `?studio-platform=mobile|desktop` URL overrides for deterministic testing.
- **Render pipeline hygiene (`src/scene/Finish.tsx`, `src/scene/ktx2-loader.ts`):**
  - `initStudioKtx2(renderer, { workerLimit })` accepts a platform-configured Basis worker limit (defaulting to `min(8, max(2, cores - 2))` on desktop, `2` on mobile).
  - `Finish` accepts optional `paused`, `idleFpsCap`, and `maxDpr` props: completely skips WebGL rendering when `paused` is `true`, throttles settled idle frames to `idleFpsCap` FPS while rendering full speed during interaction, runs interaction-window adaptive DRS for low-quality mobile sessions without idle-throttle interference, and respects `maxDpr`.
- **Scene input, camera, and wiring (`src/scene/input-controller.ts`, `src/scene/camera.ts`, `src/scene/view-framing.ts`, `src/scene/StudioView.tsx`):**
  - Multi-touch pointer map with pinch zoom, `resolveEffectiveFov` for portrait viewports, interior room-bounds clamping for wall/screen framing, `webglcontextlost` handling, and `onComputerReady` handoff.
- **App shell and touch HUD (`src/app/App.tsx`, `src/app/ui/MobileProfileOverlay.tsx`, `src/app/ui/StudioHud.tsx`, `src/app/ui/PhoneHome.tsx`, `src/app/studio.css`):**
  - Direct 3D entry on mobile, lazy `Desktop` gated to `computerSurface === 'desktop-os'`, paused 3D canvas while `MobileProfileOverlay` is open, touch-friendly `StudioHud` without keyboard badges, and `PhoneHome` sheet presentation.

## Reproducible checks

Run inside the repository root (Node.js 24+):

```powershell
npm run build
npm run format:check
npm run test:ci
npx playwright test tests/studio-platform.spec.ts
npx playwright test tests/mobile-studio.spec.ts
npx playwright test tests/studio.spec.ts tests/phone-home.spec.ts tests/bookshelf-view.spec.ts
```
