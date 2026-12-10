# Contributing to Felix Studio

[Code of conduct](CODE_OF_CONDUCT.md)

## Report a bug or suggest a change

Search [existing issues](https://github.com/felixpy/felixpy.com/issues) first, then use the [issue forms](https://github.com/felixpy/felixpy.com/issues/new/choose). English and Simplified Chinese are both welcome.

For bugs, include the page or view, reproduction steps, expected vs. actual behavior, browser/OS, and a screenshot with viewport size for visual issues. For larger changes to the studio or its controls, discuss the design in an issue before opening a pull request.

## Local setup

Use Node.js 24+ (see [.nvmrc](.nvmrc)):

```sh
npm ci
npm run dev
```

`npm ci` installs Husky hooks that run `oxlint` and `oxfmt` on staged files before commit and validate [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) subjects. Run `npm run format` to format files or `npm run hooks:install` to reinstall hooks.

## Verify changes

```sh
npm run check       # oxlint, oxfmt --check, tsc --noEmit, vite build
npm run test:ci     # non-WebGL Playwright & repo guardrail tests
npm test            # full Playwright suite including @webgl (run `npx playwright install chrome` once)
```

- See [AGENTS.md](AGENTS.md) for cross-repo boundaries (`felix-studio-art`), bilingual copy rules, and performance targets.
- Record third-party asset sources and licenses in [docs/media.md](docs/media.md) and [public/media/credits.txt](public/media/credits.txt).
- Keep temporary review screenshots and recordings untracked, and attach before/after visuals in pull requests for visible changes.

## Open a pull request

Use a Conventional Commit title (for example `fix(scene): align the window projection`). Explain what changed, why, and how you verified it. [GitHub Actions](.github/workflows/ci.yml) validates PR titles and runs `npm run check` and `npm run test:ci`.
