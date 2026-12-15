# Inside SQL: monetisation plan

Date: 2026-12-15. Inputs: the competitor and market research notes gathered on 2026-12-15. No new web research was done for this plan.

How to read the numbers:

- A number with a source carries the URL in the text or in "Sources" and was retrieved 2026-12-15. The research notes say these figures came from search snippets, not from loaded pages, so every competitor price must be checked on the live page before it appears on a public pricing page.
- Every other number is marked "(assumption)". Proposed prices are decisions, so they are marked "(assumption)" too.
- Product facts (26 dialects in 9 families, 98 rules, node-sql-parser 5.4.0) describe the product as built.

## 1. Segments and value proposition

**One line:** paste the original and modified SQL and see in seconds whether only formatting changed or the logic changed, with a rule id for every decision, without the SQL ever leaving your machine.

Competitors handle "cosmetic versus logic" through ignore options on a text or schema diff (Redgate, dbForge, DataGrip, Diffchecker, Beyond Compare) or through LLM judgement (Copilot, CodeRabbit, Graphite, Sourcery, Qodo). None documents a deterministic SQL classifier. Inside SQL says "Formatting only" only when proven under stated rules; otherwise "Logic changed" or "Needs review".

| Segment | Pain (sourced) | What they get |
|---|---|---|
| Analytics engineers reviewing dbt PRs | dbt's classic `state:modified` treats whitespace and comment edits as changes (docs.getdbt.com); adopting a formatter creates a huge one-time diff (sqlfmt docs); teams hand-roll proof that a reformat PR is safe (zohelo-data PR 338); 71% worry about AI hallucinations reaching stakeholders (dbt State of Analytics Engineering 2026, secondary) | A PR label "formatting only" with rule ids, so reviewers spend their time on the models whose logic changed |
| DBAs and database developers doing release reviews | Redgate users report reformatted procedures showing as changed (three forum threads); SSDT "ignore whitespace" missed whitespace inside comments (SQL Server Central); 39% still test and deploy database changes manually (Redgate 2026 AI report) | Release diff of procedure, view and query bodies, separated into cosmetic and logic, exported as Markdown or HTML for the change ticket |
| Migration teams | Only 16% of organisations run a single database type (Redgate 2026 State of the Database Landscape); quoting and case rules differ by engine (Snowflake and PostgreSQL docs) | Proof that the "cleanup" commits during a migration changed nothing, and a "Needs review" flag for quoting and case changes that can change meaning. It compares within one dialect; it does not translate between dialects |
| Consultancies | Client SQL often cannot be uploaded to third-party tools (assumption, no source) | Offline review, HTML reports for deliverables, one licence across clients |
| Regulated industries (finance, health, public sector) | 77% lack formal control and governance processes for AI work (Redgate press release); AI reviewers send code to an LLM service | Air-gapped use, a CSP that anyone can inspect, open engine code, no account and no telemetry |

## 2. Pricing tiers

| Tier | Price | Included | Anchor (competitor price, source, retrieved 2026-12-15) |
|---|---|---|---|
| Free | $0 | Browser tool, all 26 dialects, all 98 rules, all verdicts, Markdown/HTML/JSON export, AST cross-check, CLI and GitHub Action for public repositories | Diffchecker free Basic tier limits hide-whitespace to 5 tries per month (diffchecker.com/pricing); Meld and WinMerge are free under GPL (Wikipedia); Bytebase Community free (bytebase.com/pricing) |
| Pro (1 person) | $9 per month or $90 per year (assumption) | CLI for private repositories (folders, git ranges, exit codes), VS Code extension pro features, rule pack updates, email support | Atlas Pro from $9 per developer per month (atlasgo.io/pricing); Copilot Pro $10 per month (docs.github.com); Sourcery Pro $12 per seat per month annual (sourcery.ai/pricing); Diffchecker Pro + Desktop $15 per user per month (diffchecker.com/pricing); DataGrip individual $99 first year (jetbrains.com/buy) |
| Pro perpetual | $79 one time with 12 months of updates (assumption) | Same as Pro, current major version forever | Beyond Compare 5 Standard $35, Pro $70, one-time (scootersoftware.com/shop/pricing) |
| Team (3 seats minimum, assumption) | $19 per user per month or $190 per user per year (assumption) | Everything in Pro, GitHub Action for private repositories in the customer's runner, team rule configuration file, shared rule packs, PR summary output, priority email support | Copilot Business $19 per user per month (docs.github.com); Bytebase Pro $20 per user per month (bytebase.com/pricing); Graphite Starter $20 per user per month annual (graphite.com/pricing); Sourcery Team $24 (sourcery.ai/pricing); CodeRabbit Essentials was $24 per developer per month annual, now credits from $1 per review (coderabbit.ai); Qodo pooled credits from $30 per month (qodo.ai/pricing) |
| Enterprise (10 seats minimum, assumption) | $300 per user per year (assumption), invoiced | Everything in Team, offline install bundle with the AST parser vendored, signed builds with SBOM, custom rule packs, security questionnaire answers, 2 business day support response (assumption) | Redgate SQL Compare from $315 per user per year, $282 at higher seat bands (red-gate.com); dbForge Schema Compare Professional $299.95 per year (devart.com); DataGrip organisations $229 per user per year (jetbrains.com/buy); dbt Starter $100 per seat per month (getdbt.com/pricing) |

Reasoning: Pro sits at the bottom of the single-developer band ($9 to $15) because the buyer often pays personally. Team matches the per-seat price of Copilot Business and Bytebase Pro, which buyers already accept for review tooling. Enterprise sits just under Redgate's per-user price because a DBA team already budgets at that level, and it is a fraction of Datafold's reported $15,000 for 5 developers per year on AWS Marketplace (aws.amazon.com/marketplace).

## 3. Free versus paid

**Free forever:**

- The browser tool with every dialect, rule and verdict: it builds trust and reach and is one static file to serve.
- All exports, because shared reports spread the product.
- CLI and GitHub Action on public repositories, as Sourcery and CodeRabbit do for open source (notes, partly unverified).
- The engine source, so the privacy claims can be audited.

**Paid:**

- Use in private repositories and in automation (CLI, Action, VS Code extension pro features). This is where time is saved at scale, and where companies pay.
- Team rule configuration files (for example: treat a rule as "Needs review" instead of cosmetic, or turn off a reorder rule) and shared rule packs. This is a team need, so it is a team price.
- Offline Enterprise bundle, signed builds, SBOM, support. These cost real effort to produce.

**Why this split:** an individual pasting two queries will never pay, and charging them would kill word of mouth. A team that wires the check into every pull request gets repeated value and has a budget. The line is "private automation and team control", not "accuracy". The free verdicts are the same as the paid verdicts.

## 4. Privacy-first positioning while charging

The promise: SQL never leaves the device or the customer's own infrastructure, in the free tool and in every paid feature.

How to keep it:

1. **Offline licence keys.** A licence is a signed token (Ed25519) holding organisation, seats, tier and expiry, checked against a public key embedded in the CLI, Action and extension. No activation call, no phone-home. Seats rely on the honour system plus an annual true-up.
2. **No telemetry** anywhere. Decisions use npm and marketplace download counts, GitHub stars, support email and interviews.
3. **Paid features run locally.** The CLI runs on the developer's machine. The GitHub Action runs in the customer's own runner and writes to the job summary; it only posts a PR comment through the repository's own token if the customer turns that on. Rule packs and team rule configuration files are plain files checked into the customer's repository. Enterprise is a self-hosted bundle.
4. **Payments on a separate site.** Checkout and licence delivery run on a separate origin (for example `pay.` subdomain) through a merchant-of-record processor. That site sees name, email, company and billing details, never SQL. The tool page keeps `connect-src 'none'`, so it could not send SQL even by mistake.
5. **Verifiable claims.** Publish the CSP, the engine source and build hashes of the HTML file, plus a "how to verify" guide (DevTools Network tab, CSP header).
6. **Be honest about the one fetch.** The optional AST cross-check loads node-sql-parser 5.4.0 from cdn.jsdelivr.net. Pin it with Subresource Integrity and state plainly that turning it on makes the browser fetch a script (the CDN sees IP address and user agent, not SQL). Enterprise ships it vendored, so no fetch happens.
7. **Visitor counts** come from server logs on marketing pages only, never the tool page.

Engine licence: FSL-1.1-ALv2 keeps the code readable while blocking resold clones; Liquibase moved Community to it in v5.0 and says it is not OSI open source (liquibase.com blog). Recommendation: FSL-1.1-ALv2, decided before the code is public.

## 5. Distribution

**SEO pages (static, no tracking on the tool):**

- 26 dialect pages, for example "Compare Snowflake SQL ignoring formatting", with a live example, the dialect's case and quoting rules, and the rule ids that apply.
- 98 rule pages, one per rule id, with a before and after example. The tool links each rule id to its page.
- 10 pitfall pages (assumption) built on the sourced pain points: NOT IN versus NOT EXISTS with NULLs (dev.to, MySQL bug 60885), Snowflake quoted identifier case, PostgreSQL case folding (bug 18619), UNION versus UNION ALL, removed WHERE clauses (Circle engineering case study), formatter-induced breakage (SQLFluff issues 6946, 1425).
- 5 honest comparison pages (assumption): versus text diff, versus schema compare, versus SQLFluff, versus AI review, versus sqlglot diff. Nominative use of names only, no logos.

**Integrations (same engine, no changes):**

- **CLI** on npm: `npx insidesql old.sql new.sql`, git range mode, exit code 0 for formatting only, 1 for logic changed, 2 for needs review.
- **GitHub Action** listed on GitHub Marketplace: runs in the customer's runner, writes a job summary table, optional label "sql: formatting only".
- **VS Code extension** on the VS Code Marketplace and Open VSX (for VS Code forks). Command: "Compare with HEAD".
- **dbt package and recipe:** a small dbt package plus a documented CI recipe that compares compiled SQL of modified models against the production manifest and marks models whose change is formatting only. This speaks directly to the `state:modified` limitation (docs.getdbt.com).
- **JetBrains Marketplace:** a plugin for DataGrip after day 90, only if 20 or more (assumption) users ask for it.
- **Snowflake Marketplace:** the engine is plain JavaScript, so it could run inside the customer's account as a JavaScript UDF in a native app. Explore after day 90; feasibility and listing terms are not covered by the research and must be checked.
- **Databricks Marketplace:** lower priority; there is no obvious JavaScript runtime there. Revisit only if 5 (assumption) paying customers ask.

**Communities (posts must give value first, no spam):**

- dbt Community Slack: a write-up of the "is my reformat PR safe" problem.
- Show HN once (assumption), with the CSP verification guide as the hook.
- r/SQL, r/dataengineering, r/PostgreSQL: 1 post each (assumption), a week apart.
- SQL Server Central: why "ignore whitespace" is not enough, citing the SSDT case.
- dev.to: the NOT IN versus NOT EXISTS pitfall with a live link.
- Lightning talks at PostgreSQL and data events: submit 3 proposals (assumption).

## 6. 90 day launch plan

Day 1 is Monday 2027-01-04. Day 90 is Saturday 2027-04-03. All targets are assumptions.

**Before day 1 (2026-12-15 to 2027-01-03):** trademark clearance on the name (see section 9), choose the engine licence, register the domain, generate and store the licence signing key offline.

| Weeks | Dates | Work | Measurable goal |
|---|---|---|---|
| 1 to 2 | Jan 4 to Jan 17 | Publish site, tool, CSP verification guide and 26 dialect pages; publish engine source | 26 pages indexed (assumption); 300 visitors (assumption) |
| 3 to 4 | Jan 18 to Jan 31 | Free CLI on npm; free GitHub Action for public repos; Show HN; dbt Slack write-up | 1,500 visitors in January (assumption); 50 GitHub stars (assumption); 10 public repos using the Action (assumption) |
| 5 to 6 | Feb 1 to Feb 14 | VS Code extension on both marketplaces; first 50 rule pages (assumption); 10 customer interviews (assumption) | 150 extension installs (assumption); 10 interviews done (assumption) |
| 7 to 8 | Feb 15 to Feb 28 | Remaining 48 rule pages; payment site; licence issuing; ToS and privacy policy after legal review; recruit design partners | Checkout tested end to end; 10 design partners (assumption) |
| 9 to 10 | Mar 1 to Mar 14 | Paid launch of Pro, Pro perpetual and Team; dbt recipe; first pitfall pages | 5 paying accounts by Mar 14 (assumption) |
| 11 to 13 | Mar 15 to Apr 3 | Enterprise bundle and security questionnaire; 2 case studies (assumption); comparison pages; review against kill criteria on Apr 3 | 3,500 visitors in March (assumption); 15 paying accounts and $479 MRR by Apr 3 (assumption, equals base case month 3); 1 Enterprise trial started (assumption) |

## 7. Revenue scenarios

Shared assumptions: month 1 is January 2027; paid sales start in month 3 (March), so there are 10 selling months to month 12 (December 2027). Prices are list monthly prices (Pro $9, Team $19 per seat), both assumptions; annual plans would pull cash forward but are modelled as monthly. "Visitors" is the average per month over months 3 to 12. Enterprise is counted as cash when invoiced.

Churn method: if A of new MRR is added each month and a share c of MRR is lost each month, MRR after n months is A x (1 - (1 - c)^n) / c. Example for the base case: month 3 ends at $479, month 4 at $479 x 0.97 + $479 = $944. Year 1 subscription revenue is the sum of the 10 monthly MRR values, which equals A / c x (10 - (1 - c) x F), where F = (1 - (1 - c)^10) / c.

**Low case**

- 3,000 visitors per month (assumption) x 1.0% to trial (assumption) = 30 trials.
- 30 trials x 10% to paid (assumption) = 3 new accounts per month: 2 Pro (assumption) and 1 Team of 3 seats (assumption).
- New MRR per month: 2 x $9 = $18, plus 3 x $19 = $57, so A = $75.
- Churn 5% per month (assumption). 0.95^10 = 0.5987, so F = (1 - 0.5987) / 0.05 = 8.0253.
- Month 12 MRR: $75 x 8.0253 = **$602**. No Enterprise (assumption).
- Year 1 revenue: $75 / 0.05 = $1,500; 10 - 0.95 x 8.0253 = 2.3760; $1,500 x 2.3760 = **$3,564**.

**Base case**

- 7,000 visitors per month (assumption) x 1.5% to trial (assumption) = 105 trials.
- 105 x 15% to paid (assumption) = 15.75, rounded down to 15 accounts: 11 Pro and 4 Team (assumption), Team average 5 seats (assumption), so 4 x 5 = 20 Team seats.
- New MRR per month: 11 x $9 = $99, plus 20 x $19 = $380, so A = $479.
- Churn 3% per month (assumption). 0.97^10 = 0.7374, so F = (1 - 0.7374) / 0.03 = 8.7525.
- Subscription MRR at month 12: $479 x 8.7525 = $4,192.
- Enterprise: 1 deal in month 10 (assumption) x 10 seats x $300 = $3,000 per year, which is $250 MRR.
- Month 12 MRR: $4,192 + $250 = **$4,442**.
- Year 1 revenue: $479 / 0.03 = $15,967; 10 - 0.97 x 8.7525 = 1.5100; $15,967 x 1.5100 = $24,110; plus $3,000 Enterprise = **$27,110**.

**High case**

- 15,000 visitors per month (assumption) x 2.0% to trial (assumption) = 300 trials.
- 300 x 20% to paid (assumption) = 60 accounts: 42 Pro and 18 Team (assumption), Team average 6 seats (assumption), so 18 x 6 = 108 Team seats.
- New MRR per month: 42 x $9 = $378, plus 108 x $19 = $2,052, so A = $2,430.
- Churn 2% per month (assumption). 0.98^10 = 0.8171, so F = (1 - 0.8171) / 0.02 = 9.1464.
- Subscription MRR at month 12: $2,430 x 9.1464 = $22,226.
- Enterprise: 3 deals (assumption) x 20 seats (assumption) x $300 = $18,000 per year, which is $1,500 MRR.
- Month 12 MRR: $22,226 + $1,500 = **$23,726**.
- Year 1 revenue: $2,430 / 0.02 = $121,500; 10 - 0.98 x 9.1464 = 1.0366; $121,500 x 1.0366 = about $125,950; plus $18,000 = **about $143,950**.

| | Low | Base | High |
|---|---|---|---|
| Month 12 MRR | $602 | $4,442 | $23,726 |
| Year 1 revenue | $3,564 | $27,110 | about $143,950 |

For scale, Redgate reported $100M ARR in July 2024 (BusinessWire). Even the high case is a small niche business.

## 8. Costs

No cost in the research notes is sourced, so every figure below is an assumption.

| Item | Year 1 cost |
|---|---|
| Static hosting for site and tool | $20 per month x 12 = $240 (assumption) |
| Domain | $20 (assumption) |
| Code signing: Windows certificate $300 and Apple developer membership $99, only if native binaries ship | $399 (assumption) |
| Hardware key for the licence signing key | $50 (assumption) |
| Marketplace listing fees: GitHub Marketplace, VS Code Marketplace, Open VSX; paid sales go through our own site | $0 (assumption) |
| Accounting | $1,200 (assumption) |
| Legal review: ToS, privacy policy, EULA, trademark clearance search | $3,000 one-off (assumption) |
| Trademark filing for Inside SQL, 1 class (assumption) | $350 (assumption) |
| Insurance: professional indemnity and cyber | $1,200 (assumption) |
| Support mailbox | $6 per month x 12 = $72 (assumption) |
| **Fixed total** | 240 + 20 + 399 + 50 + 0 + 1,200 + 3,000 + 350 + 1,200 + 72 = **$6,531** |

Payment processing through a merchant of record (handles sales tax and VAT): 6% of revenue all in (assumption).

- Low: $3,564 x 6% = $214; total costs $6,531 + $214 = $6,745; result $3,564 - $6,745 = **minus $3,181**.
- Base: $27,110 x 6% = $1,627; total $8,158; result $27,110 - $8,158 = **$18,952**.
- High: $143,950 x 6% = $8,637, plus a part-time support contractor $10,000 (assumption); total $25,168; result $143,950 - $25,168 = **$118,782**.

These exclude founder time and income tax. JetBrains Marketplace and Snowflake Marketplace fees are unknown and excluded until those channels are chosen.

## 9. Legal notes

This section is not legal advice. Have a qualified lawyer review it before paid launch.

**Product name.** The working name "SQL Compare" is already used by a Redgate product (red-gate.com/products/sql-compare) and by a free Aiven tool (aiven.io/tools/sql-compare), so the product is now named **Inside SQL** (decided 2026-12-15). A trademark clearance search for "Inside SQL" in the launch markets (registers and app marketplaces) has not been run yet; run it before day 1 and before buying the domain. "SQL compare" may still appear as a descriptive phrase in page text.

**CDN and third-party licences.** node-sql-parser 5.4.0 is Apache-2.0. Keep its licence text and any NOTICE file in an "Open source notices" page linked from the tool, and include both in the Enterprise bundle that vendors it. Review jsDelivr's terms of use and privacy statement before launch (not covered by the research notes) and disclose in the privacy policy that the optional cross-check fetches from it. Pin the version with Subresource Integrity.

**Trademarks of database names.** Use names such as PostgreSQL, Oracle, Snowflake or DuckDB only to say which dialect is handled (nominative use). No logos, no vendor look, no "certified" or "official" claims. Footer: "All product names are trademarks of their respective owners. This tool is not affiliated with or endorsed by them." Apply the same to competitor names on comparison pages, and state facts only, with dates.

**Terms of service.**

- The tool processes SQL locally; we collect no SQL.
- Verdicts are aids to review, not guarantees. Wording to use everywhere: "Formatting only means the two inputs are identical after the listed normalisation rules for the chosen dialect. Inside SQL cannot prove that two different queries are equivalent." This matches the research: general SQL equivalence is undecidable (Cosette, CIDR 2017).
- Liability capped at fees paid in the previous 12 months (assumption, confirm with counsel); no liability for data loss or production incidents.
- Licence terms: seat definition, annual true-up, no resale.

**Privacy policy.** The tool stores only the selected dialect and theme in the browser. The payment site processes name, email, company and billing data through the processor, which is the only personal data held. No cookies or analytics on the tool page. Name the processor and the CDN as third parties.

**Export control.** Only signature checks and standard HTTPS, as in normal mass-market software; the processor screens sanctioned countries. Not relevant beyond normal; confirm with counsel.

## 10. Kill criteria

Each threshold is an assumption set at roughly one third of the base case path.

| Date | Measure | Threshold | Action |
|---|---|---|---|
| 2027-02-28 | Trademark clearance | Clearance search finds a conflict for Inside SQL | Delay paid launch; do not sell under a conflicting name |
| 2027-04-03 (day 90) | March visitors and active installs (Action plus extension) | Under 1,200 visitors (assumption) or under 25 installs (assumption) | Stop building paid features; keep the free tool; rework positioning |
| 2027-04-03 | Paying accounts and MRR | Under 5 accounts (assumption) or under $150 MRR (assumption) | Pivot: drop Pro, sell only Team and Enterprise, or offer review as a consulting service |
| 2027-06-30 | MRR | Under $600 (assumption; base path is $479 x (1 - 0.97^4) / 0.03 = $1,832) | Stop paid development; keep the tool free in maintenance mode |
| Any month after 2027-06-30 | Monthly churn | Above 8% (assumption) for 3 months in a row (assumption) | Stop new acquisition spend; interview every churned account |
| 2027-12-31 | MRR | Under $1,500 (assumption, about one third of base $4,442) | Wind down paid tiers, open-source the integrations, keep the free tool |
| Any date | Wrong "Formatting only" verdict on a real logic change | Not fixed and published within 7 days (assumption) | Pause all sales until fixed; trust is the product |
| Any date | A paid feature that would need SQL to leave the customer's device | Any | Do not ship it |

## Sources

All retrieved 2026-12-15, via the research notes.

- https://www.red-gate.com/products/sql-compare/pricing
- https://www.devart.com/dbforge/sql/schemacompare/editions.html
- https://jetbrains.com/buy
- https://www.diffchecker.com/pricing/
- https://scootersoftware.com/shop/pricing
- https://www.atlasgo.io/pricing
- https://www.bytebase.com/pricing
- https://www.getdbt.com/pricing
- https://docs.github.com/en/copilot/get-started/plans
- https://graphite.com/pricing
- https://www.sourcery.ai/pricing
- https://www.qodo.ai/pricing/
- https://www.coderabbit.ai/blog/v2-review-harness-usage-based-pricing-model
- https://docs.coderabbit.ai/management/plans
- https://aws.amazon.com/marketplace/pp/prodview-fvnvwulb6kfbw
- https://en.wikipedia.org/wiki/Meld_(software)
- https://en.wikipedia.org/wiki/WinMerge
- https://www.liquibase.com/blog/liquibase-community-for-the-future-fsl
- https://docs.getdbt.com/faqs/State/state-modified-difference
- https://docs.getdbt.com/blog/how-dbt-state-works
- https://www.getdbt.com/resources/state-of-analytics-engineering-2026
- https://sqlfmt-docs-1l9rwlqju-tconbeers-projects.vercel.app/getting-started/git-blame
- https://github.com/zohelo/zohelo-data/pull/338
- https://productsupport.red-gate.com/hc/en-us/community/posts/24964377338653-How-to-Ignore-All-Formatting-in-Stored-Procedures
- https://productsupport.red-gate.com/hc/en-us/community/posts/24968733866013-Script-vs-DB-comparison-not-ignoring-formatting
- https://productsupport.red-gate.com/hc/en-us/community/posts/24972046877213-Is-it-possible-to-filter-formatting-error-when-compare-schema-in-databases
- https://www.sqlservercentral.com/blogs/when-is-a-whitespace-not-a-whitespace
- https://www.red-gate.com/simple-talk/opinion/editorials/my-thoughts-on-redgates-2026-state-of-the-database-landscape-report/
- https://www.red-gate.com/our-company/newsroom/press-releases/as-organizations-pour-millions-into-ai-initiatives-77-still-arent-utilizing-formal-control-and-data-governance-processes/
- https://docs.snowflake.com/en/sql-reference/identifiers-syntax
- https://www.postgresql.org/message-id/18619-fc593e84ad9763fb@postgresql.org
- https://dev.to/amarrella/not-in-and-not-exists-dont-always-produce-the-same-result-3ih2
- https://bugs.mysql.com/bug.php?id=60885
- https://eng-practices.circle.com/learn/code-review/5-whys/sql-change
- https://github.com/sqlfluff/sqlfluff/issues/6946
- https://github.com/sqlfluff/sqlfluff/issues/1425
- https://aiven.io/tools/sql-compare
- https://www.cidrdb.org/cidr2017/papers/p51-chu-cidr17.pdf
- https://www.businesswire.com/news/home/20240716794244/en/Redgate-Celebrates-25th-Birthday-Launches-Community-Support-Initiatives-and-Announces-Commercial-Milestone
