# Repository guide

Run `npm run check` and `npm run test:ci` to verify changes. Put new deterministic rules in `.oxlintrc.json`, `scripts/performance/budgets.json`, or `tests/` rather than adding prose or `docs/specs/` files.

- **Real rendering verification:** `npm run test:ci` skips `@webgl`. For `src/scene/`, `src/spectral/`, or `public/media/` changes, run matching `@webgl` specs (`npm test -- <spec>`) and inspect real browser rendering; delete unsuccessful visual experiments instead of leaving dead flags or half-baked fallbacks.
- **Minimal comments:** Omit comments by default; comment only non-obvious _why_ (3D units/invariants, WebGL/ANGLE workarounds, Blender contracts).
- **Art repository boundary:** Never modify `.blend` masters in `felix-studio-art` for web workarounds; this repo consumes reviewed exports under `public/media/` in meters. Reuse existing placement and camera helpers in `src/scene/`.
- **Media licensing:** Record third-party sources and license terms in [Media](docs/media.md) and `public/media/credits.txt`.
- **Docs & CJK fonts:** Write repository docs in English (keep `README.zh-CN.md` synced), and rebuild subset fonts via `scripts/assets/build-han-font.py` when adding uncovered CJK characters.
- **Performance targets:** Keep [Performance standards](docs/performance-standards.md) and [budgets.json](scripts/performance/budgets.json) satisfied for `src/scene/` and `public/media/` changes.
- **Environment hygiene:** Run Python asset scripts via `uv` (never global Python) and keep temporary screenshots, traces, and review captures untracked.
