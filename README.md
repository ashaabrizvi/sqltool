# InsideSQL

InsideSQL is a dialect-aware SQL comparison tool that runs entirely in the browser. It separates cosmetic changes (case, whitespace, comments, provable reorders) from logic changes. SQL never leaves the device.

- **Use it online:** https://ashaabrizvi.com/sqltool/ (GitHub Pages on the custom domain, latest `main`).
- **Use it offline:** download `insidesql.html` and open it in a browser.

## Files
- `insidesql.html`: the tool, one self-contained file. `index.html` is an identical copy for GitHub Pages.
- `src/`: sources for the engine, UI, styles, samples and dialect notes. Run `node build.js` to regenerate the HTML.
- `tests/run.js`: engine tests. Run them with `node tests/run.js`.
- `tests/browser.js`: Playwright checks. Run them with `node tests/browser.js`.
- `01-market-research-report.md`, `02-monetisation-plan.md` and `README-assumptions.md`: the research, the business plan, and the assumptions with timings.

## CI and deployment
- **`.github/workflows/ci.yml`** runs on every push and pull request. It:
  - checks that `insidesql.html` matches `src/`
  - runs the engine tests
  - checks that no em or en dashes appear and that the page contains no network APIs
  - runs the Playwright browser checks and uploads the screenshots
- **GitHub Pages** serves the repository root of `main`. `node build.js` writes the app to both `insidesql.html` and `index.html`, and `.nojekyll` stops Pages from rendering this README instead. Required setting: Settings > Pages > Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
