# SQL Compare

A browser-only, dialect-aware SQL comparison tool. It separates cosmetic changes (case, whitespace, comments, provable reorders) from logic changes. SQL never leaves the device.

- `sql-compare.html`: the tool, one self-contained file. Open it in a browser.
- `src/`: sources (engine, UI, styles, samples, dialect notes). Run `node build.js` to regenerate the HTML.
- `tests/run.js`: engine tests (`node tests/run.js`). `tests/browser.js`: Playwright checks.
- `01-market-research-report.md`, `02-monetisation-plan.md`, `README-assumptions.md`: research, plan, assumptions and timings.
