# Inside SQL

Inside SQL is a dialect-aware SQL comparison tool that runs entirely in the browser. It separates cosmetic changes (case, whitespace, comments, provable reorders) from logic changes. SQL never leaves the device.

- **Use it online:** GitHub Pages serves the latest `main` at https://ashaabrizvi.github.io/sqltool/ once Pages is enabled.
- **Use it offline:** download `inside-sql.html` and open it in a browser.

## Files
- `inside-sql.html`: the tool, one self-contained file.
- `src/`: sources for the engine, UI, styles, samples and dialect notes. Run `node build.js` to regenerate the HTML.
- `tests/run.js`: engine tests. Run them with `node tests/run.js`.
- `tests/browser.js`: Playwright checks. Run them with `node tests/browser.js`.
- `01-market-research-report.md`, `02-monetisation-plan.md` and `README-assumptions.md`: the research, the business plan, and the assumptions with timings.

## CI and deployment
- **`.github/workflows/ci.yml`** runs on every push and pull request. It:
  - checks that `inside-sql.html` matches `src/`
  - runs the engine tests
  - checks that no em or en dashes appear and that the page contains no network APIs
  - runs the Playwright browser checks and uploads the screenshots
- **`.github/workflows/pages.yml`** builds and tests every push to `main`, then deploys the tool to GitHub Pages as `index.html`.
- **One-time setup:** go to Settings > Pages > Build and deployment and set Source to "GitHub Actions".
