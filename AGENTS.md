# Repository guide

Run `npm run check` (`oxlint`, `oxfmt`, `tsc`, `vite build`) and `npm run test:ci` to verify changes. File naming, README sync, `felix-studio-v1` storage compatibility, KTX2/GLB assets, and WebGL shader guardrails are mechanically enforced in `tests/repo-conventions.spec.ts`, `tests/performance-guardrails.spec.ts`, and `tests/ktx2-textures.spec.ts`.

- **Art repository boundary:** Never modify `.blend` source masters in `felix-studio-art` for web workarounds; this repo consumes reviewed exports under `public/media/` in meters. Reuse existing placement and camera helpers when editing `src/scene/`.
- **Third-party media & licensing:** Record external sources and usage terms in [Media](docs/media.md) and `public/media/credits.txt` whenever adding or replacing third-party assets.
- **Bilingual copy & subset fonts:** Pair English and Simplified Chinese UI copy, keep `README.md` and `README.zh-CN.md` in sync, and write other repository documentation in English. Rebuild subset fonts via `scripts/assets/build-han-font.py` when adding CJK characters not yet covered by `public/fonts/`.
- **Performance targets:** Keep [Performance standards](docs/performance-standards.md) and [budgets.json](scripts/performance/budgets.json) satisfied when modifying `src/scene/` or `public/media/`.
- **Environment hygiene:** Run Python asset scripts with `uv` so dependencies stay out of the global Python environment, and keep temporary screenshots, traces, and review captures untracked.
