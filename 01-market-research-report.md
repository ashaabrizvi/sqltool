# Inside SQL: market research report

Prepared 2026-12-15 for a browser-only tool that separates cosmetic SQL changes from logic changes.

**Method and limits.** Research used web search only, on 2026-12-15. The session network blocked direct loads of vendor sites, and Stack Overflow and Reddit could not be searched, so every fact comes from search-engine extracts of the cited pages, not the live pages. Re-check prices before publication. Citations read [12; 2026-12-15]: source number in section 9, then retrieval date; event dates are in the text. "Unverified" marks facts not tied to the vendor's own page, conflicting between sources, or resting on absence of evidence. Market figures are marked primary (publisher's own page) or secondary (press or third party).

## 1. Executive summary

- **No credible market size for SQL diff tools exists.** No analyst publishes one; three syndicated "database comparison software" reports contradict each other and size schema and data comparison, so they were rejected [1, 2, 3; 2026-12-15]; proxies are used.
- **Proxies:** about 58% of 2026 Stack Overflow survey respondents use SQL (published 6 October 2026) [4; 2026-12-15]; Redgate passed USD 100M ARR in July 2024 [5; 2026-12-15]; dbt Labs did so in February 2025 [6; 2026-12-15].
- **Nobody does what Inside SQL does.** Text diff tools ignore whitespace or case by option with no SQL meaning; schema tools compare database objects, usually for one engine; sqlglot has a true AST diff but is a Python library; AI reviewers give model opinions. Beyond Compare comes closest, sorting differences into important and unimportant, but its grammar is lexical (unverified) [7; 2026-12-15].
- **The gap:** label each change between two SQL versions, in a named dialect, as cosmetic or logic with a visible rule id; say "Formatting only" only when provable; never send the SQL anywhere.
- **User need is real but indirect:** reformatted procedures flooding schema compares [8; 2026-12-15], linter fixes that corrupt SQL [9; 2026-12-15], a removed WHERE clause that passed review [10; 2026-12-15]. No interviews or willingness-to-pay data exist yet.
- **Main risks:** the working name "SQL Compare" clashed with Redgate's paid product [11; 2026-12-15] and a free Aiven tool [12; 2026-12-15], so the product is now Inside SQL (clearance search still to run); a wrong "Formatting only" verdict could ship a logic change; SQL equivalence is undecidable in general [13; 2026-12-15].
- **Dialects:** of 17 non-base picker members, 7 are confirmed, 9 partially fit and 1 (DuckDB under SQLite) is questionable. All 26 entries were kept with sourced, dated notes.

## 2. Market landscape

**Market size.** No credible figure exists for SQL diff or SQL review tooling. The rejected reports give USD 419M (2026) rising to USD 1,102M (2036) [1; 2026-12-15], or about USD 945M (2025) with schema comparison at 62% [2; 2026-12-15], against 38% in a third [3; 2026-12-15]. Context only, not an addressable market: Gartner put the DBMS market at USD 119.7B in 2024, up 13.4% (primary) [14; 2026-12-15].

**Proxies (not market size):**

- *SQL users.* Stack Overflow survey SQL share: about 51% in 2024 (65,437 respondents; secondary) [15, 16; 2026-12-15], about 59% in 2025 (49,000+ respondents; secondary) [17, 18; 2026-12-15], 58% in 2026 (30,000+ respondents; primary) [4, 19; 2026-12-15]. The survey gives no population total, so no user count is derived.
- *Adjacent tooling spend.* Redgate USD 100M ARR (July 2024, primary) [5; 2026-12-15] and 200,000+ users (self-reported) [20; 2026-12-15]; Fivetran and dbt Labs near USD 600M combined ARR at the October 2025 merger announcement (primary) [21; 2026-12-15]; Datafold USD 20M Series A (9 November 2021, primary) [22; 2026-12-15].
- *Multi-dialect estates.* Redgate's 2026 survey (2,162 respondents, late 2025): only 16% run a single database type (primary) [23; 2026-12-15]; 39% still test and deploy database changes manually (primary) [24; 2026-12-15]. Oracle, MySQL, SQL Server and PostgreSQL led DB-Engines in July 2026 (secondary) [25, 26; 2026-12-15].
- *Interest signals.* SQLFluff about 10.78M PyPI downloads in a month (snapshot date not shown; secondary) [27; 2026-12-15]; sqlglot 9.1k GitHub stars on 16 April 2026 (secondary) [28; 2026-12-15].
- *AI-written SQL.* dbt Labs' 2026 survey (363 respondents, published 14 April 2026): 72% prioritise AI-assisted coding, 71% worry about hallucinations reaching stakeholders (secondary) [29; 2026-12-15].

Prices are list prices as extracted; "not public" means none on the vendor page.

| Tool | Category | Cosmetic vs logic | Price | Licence / status | Target user | Source |
|---|---|---|---|---|---|---|
| Diffchecker | Text diff | Options: whitespace, case, custom ignores; no SQL awareness found (unverified) | $15/user/month Pro + Desktop | Commercial | General users, legal | [30, 31; 2026-12-15] |
| WinMerge, Meld | Text diff | Options: blank lines, case, comments (WinMerge); regex filters (Meld) | Free | GPL; WinMerge 2.16.60 dated 2026-10-27 (unverified) | Individual developers | [32, 33, 34, 35; 2026-12-15] |
| Beyond Compare 5 | Text diff | Grammar marks whitespace, case, comments "unimportant"; lexical (unverified) | $35 Standard, $70 Pro, perpetual | Commercial | Professional developers | [7, 36; 2026-12-15] |
| Aiven SQL Compare | Web text diff | None: whitespace and comments show as changes | Free | Vendor tool | Developers | [12; 2026-12-15] |
| Redgate SQL Compare | Schema compare (SQL Server) | Options: ignore whitespace, comments; no ignore-case found | From $315/user/year | Commercial | SQL Server DBAs | [37, 11; 2026-12-15] |
| dbForge Schema Compare | Schema compare (SQL Server) | Options: case, comments, whitespace | $239.95/year Standard | Commercial | SQL Server DBAs | [38, 39; 2026-12-15] |
| SSDT; Azure Data Studio | Schema compare | DacFx options: whitespace, comments, keyword casing | Bundled; free | Proprietary; ADS retired 2026-02-28 | SQL Server developers | [40, 41; 2026-12-15] |
| DataGrip | Database IDE | Whitespace modes only (unverified) | $229/user/year | Commercial | Multi-database developers | [42, 43; 2026-12-15] |
| Liquibase | Migrations, schema diff | Compares metadata, not SQL text | Not public | Community FSL-1.1-ALv2 from v5.0 (September 2025) | Enterprise DevOps | [44, 45, 46; 2026-12-15] |
| Atlas | Schema as code | Schema-state semantic | From $9/developer/month | Apache-2.0 core plus EULA | Platform teams | [47, 48, 49; 2026-12-15] |
| Bytebase | Database DevOps | Schema sync, lint; no text diff found (unverified) | $20/user/month Pro | MIT core plus enterprise (unverified) | Engineering orgs | [50, 51; 2026-12-15] |
| Flyway | Migrations | Enterprise compare ignores whitespace | Enterprise not public | Freeware plus commercial | App and DB teams | [52, 53; 2026-12-15] |
| migra | PostgreSQL schema diff | Schema-object semantic | Free | Archived; last release 2022-09-18 | PostgreSQL developers | [54; 2026-12-15] |
| SQLFluff | Linter, formatter | None: normalises, does not classify | Free | MIT; 4.2.2 on 2026-06-04 | Analytics engineers | [55, 56; 2026-12-15] |
| sqlglot diff | Python library | AST edit script | Free | MIT; Fivetran-owned since September 2025 | Tool builders | [57, 58; 2026-12-15] |
| Datafold | Data diff | Compares output data | Not public; $15,000/year for 5 developers on AWS Marketplace | Commercial; OSS archived 2024-05-17 | Data engineers | [59, 60; 2026-12-15] |
| dbt state / dbt State | Analytics CI | File hash (inference); dbt State parses SQL | $100/seat/month Starter | Commercial; Core Apache-2.0 | Analytics engineers | [61, 62; 2026-12-15] |
| Snowflake DCM; Databricks bundles | Native platform | Object or config plan, not query text | Consumption | Proprietary; DCM preview since 2026-03-20 | Platform teams | [63, 64; 2026-12-15] |
| GitHub Copilot review | AI review | Model judgement | $19 Business, $39 Enterprise per user/month; AI Credits from 2026-06-01 | Commercial | GitHub organisations | [65, 66; 2026-12-15] |
| CodeRabbit | AI review | Model judgement | From $1 per review for new customers since 2026-12-07 | Commercial | Engineering teams | [67; 2026-12-15] |
| Graphite, Sourcery, Qodo | AI review | Model judgement | $20 to $40 (Graphite), $12 to $24 (Sourcery) per user/month; Qodo credits from $30/month | Commercial | Engineering teams | [68, 69, 70; 2026-12-15] |
| Inside SQL | SQL text diff | 98 dialect-aware rules, rule id per finding | Not set | One offline HTML file | SQL reviewers, 26 dialects | Product build |

## 3. Competitor profiles

**Beyond Compare 5.** Desktop diff for Windows, macOS and Linux. Strength: it already marks whitespace, case and comments as unimportant by default and lets users define grammar elements [7; 2026-12-15]. Weaknesses: regex grammar rather than a SQL parse (unverified), text of different grammar types on each side is always important [71; 2026-12-15], and no dialect quoting or case rules. $35 or $70, perpetual [36; 2026-12-15].

**Diffchecker, WinMerge, Meld, Aiven SQL Compare.** General text diffs. Diffchecker ignores whitespace, case and custom strings and has an offline desktop app [31, 72; 2026-12-15], but caps hide-whitespace at 5 uses a month on the free tier [30; 2026-12-15]. WinMerge can ignore comments [32; 2026-12-15]; Meld uses regex filters [34; 2026-12-15]. Aiven's free page, which shares this product's name, is a plain text diff [12; 2026-12-15]. None explains why a change was ignored.

**Redgate SQL Compare.** The SQL Server schema compare leader. Ignore whitespace is on by default and ignore comments covers module code [37; 2026-12-15]. Weaknesses: SQL Server only, compares objects rather than two SQL texts, no ignore-case option found, and users report reformatted procedures still showing as changed [8, 73; 2026-12-15]. From $315/user/year [11; 2026-12-15].

**dbForge Schema Compare, SSDT, DataGrip.** Same pattern: dbForge ignores case, comments and whitespace [38; 2026-12-15]; SSDT uses DacFx options, which miss cases such as whitespace inside comments [40, 74; 2026-12-15]; DataGrip offers whitespace modes only (unverified) [42; 2026-12-15]. Azure Data Studio's Schema Compare lost support on 28 February 2026 [41; 2026-12-15].

**sqlglot and SQLMesh.** sqlglot diffs two ASTs into an edit script [57; 2026-12-15], and SQLMesh uses it to class changes as breaking or not [75; 2026-12-15]. The closest technical approach, but a Python library with no review UI, edits typed as insert, remove, move or update rather than risk-rated, and Fivetran-owned since September 2025 [58; 2026-12-15].

**SQLFluff.** Linter and formatter for 25+ dialects [55; 2026-12-15]. It removes cosmetic noise before a diff but does not classify one, and its fixes have been reported to corrupt SQL [9, 76; 2026-12-15].

**Liquibase, Atlas, Bytebase, Flyway.** Compare database state, not two SQL texts [44, 47, 50, 52; 2026-12-15]. Licences move: Liquibase Community became source-available FSL-1.1-ALv2 at v5.0 (September 2025) [45; 2026-12-15].

**Datafold and dbt.** Datafold compares the data two versions produce, strong evidence for one dataset but it needs warehouse access; its open-source data-diff was archived on 17 May 2024 [77; 2026-12-15]. dbt's managed State parses SQL and ignores whitespace, but only inside dbt projects [61; 2026-12-15]; Fivetran and dbt Labs completed their merger on 1 June 2026 [78; 2026-12-15].

**AI reviewers (Copilot, CodeRabbit, Graphite, Sourcery, Qodo).** All use language models; none documents a deterministic SQL cosmetic-versus-logic classifier (unverified absence). Copilot is the incumbent and moved to usage-based AI Credits on 1 June 2026 [66; 2026-12-15]. Research finds models judge SQL equivalence unreliably [79, 80; 2026-12-15], and code goes to a hosted service unless self-hosted (Qodo's PR-Agent) [70; 2026-12-15].

## 4. Gap analysis

| Capability | Text diff tools | Schema compare | sqlglot | AI reviewers | Inside SQL |
|---|---|---|---|---|---|
| Compares two SQL texts | Yes | No (objects) | Yes | Yes | Yes |
| Dialect-aware tokenizing and case folding | No | One engine | Yes (library) | Not deterministic | 26 dialects |
| Labels each change cosmetic or logic | Beyond Compare only, lexical | Options hide, do not label | Edit types, not risk | Model opinion | Rule-based, with risk |
| Shows why (rule id, rationale) | No | No | No | Free text | Yes |
| Says "cannot prove" when unsure | No | No | No | No | Yes |
| Runs with no network | Desktop only | Desktop only | Local library | No | Yes, browser |

Absence entries rest on what the research found (unverified).

1. **Dialect-aware classification of SQL text.** Ignoring case or comments blindly is unsafe: case and quoting change meaning in Snowflake, PostgreSQL and Redshift [81, 82, 83; 2026-12-15], and MySQL `/*! ... */` comments are executed [84; 2026-12-15]. Inside SQL's tokenizer handles documented nested comments, backslash escapes, dollar quoting, Oracle q-quotes, bracket and backtick identifiers, GO, / and DELIMITER, and keeps hints and executable comments apart from plain comments. Case folding follows each dialect (MySQL lower_case_table_names, T-SQL collation and BigQuery dataset case are settings).
2. **Visible rule ids.** Competitors ignore formatting silently. Inside SQL drives every finding from one 98-rule table (id, dialects, category, risk, plain English template, rationale) and shows the id, so reviewers can check or dispute it.
3. **Honest depth labels.** No competitor found says "I could not prove this". Inside SQL gives "Formatting only" only when every change matches a proven cosmetic rule at sufficient depth; otherwise "Logic changed" or "Needs review", with an AST analysis, Token analysis or Limited badge.
4. **Browser-only privacy.** AI reviewers and web diffs receive the code; desktop tools need installing. Inside SQL is one HTML file; its engine runs in a Web Worker from a Blob URL, and a Content-Security-Policy with connect-src 'none' blocks network connections. Nothing is uploaded, tracked or stored without opt-in.
5. **Procedure internals, DDL, reorders, speed.** Redgate users cannot separate the formatting part of a mixed procedure change [8, 85; 2026-12-15]. Inside SQL diffs procedure bodies with the same rules, gives a structured DDL diff, and accepts only provable reorders: independent CTEs, commutative AND/OR chains passing a purity check, GROUP BY lists. 5,000 lines per side take about 250 ms engine time (about 300 ms end to end) in headless Chromium, with no warehouse, CI job or account.

## 5. User needs

**Evidence quality.** Thin. No Stack Overflow or Reddit threads, interviews, survey or pricing tests were possible. The evidence below (forums, GitHub issues, docs, practitioner posts) shows the problem exists, not how many would pay to solve it. Interviews and 5 to 10 community threads collected by hand are the main open task. Job wording is this report's inference.

1. *"Is this reformat safe to approve?"* Redgate users report reformatted procedures all showing as changed [8, 73, 85; 2026-12-15]; ignore-whitespace misses whitespace inside comments [74; 2026-12-15]. Teams hand-build proof: stripping whitespace and case then running `dbt parse` [86; 2026-12-15], or comparing datasets after a format-only PR [87; 2026-12-15].
2. *"Where did the logic change in this big diff?"* A removed WHERE clause passed review and corrupted data [10; 2026-12-15]. Style choices inflate diffs, for example trailing commas [88; 2026-12-15].
3. *"Let us adopt a formatter without losing review."* sqlfmt warns its first run creates a huge diff [89; 2026-12-15] and may occasionally break SQL [90; 2026-12-15]; SQLFluff fixes have removed a needed alias [9; 2026-12-15], never settled [91; 2026-12-15] and corrupted Jinja [76; 2026-12-15].
4. *"Warn me when a cosmetic-looking edit is not."* Snowflake and PostgreSQL fold unquoted names differently and quoted names are exact [81, 82; 2026-12-15]; dbt warns quoting can break BI queries [92; 2026-12-15]; NOT IN and NOT EXISTS differ with NULLs [93, 94; 2026-12-15].
5. *"Are these two queries the same?"* The usual workaround, a two-way EXCEPT, proves equality only for current data [95; 2026-12-15]; sqlglot's authors argue for AST canonicalisation [96; 2026-12-15].
6. *"Review SQL an AI wrote."* 71% of surveyed analytics engineers worry about AI hallucinations reaching stakeholders (secondary) [29; 2026-12-15]; the link to demand for this product is inference.
7. *"Keep our SQL private."* Evidence is thinnest here: Diffchecker markets offline comparison [72; 2026-12-15] and Qodo sells air-gapped review [70; 2026-12-15], but no direct user evidence was gathered.

## 6. Dialect groupings verified, with corrections

Checked against official vendor documentation via search extracts. **Confirmed**: documented lineage, close fit. **Partially**: real lineage or wire compatibility, notable gaps. **Questionable**: grouping misleads.

| Family | Member | Verdict | Key difference from base | Source URL | Retrieved |
|---|---|---|---|---|---|
| PostgreSQL | PostgreSQL | base | Unquoted names fold to lower case; nested block comments; E'' strings; dollar quoting | https://www.postgresql.org/docs/current/sql-syntax-lexical.html [97] | 2026-12-15 |
| PostgreSQL | Amazon Redshift | partially | Fork of PostgreSQL 8.0.2; no triggers, sequences, partitioning or secondary indexes; quoted identifiers also fold to lower case by default | https://docs.aws.amazon.com/redshift/latest/dg/c_redshift-and-postgres-sql.html [98] | 2026-12-15 |
| PostgreSQL | Greenplum | partially | MPP fork; version 7 is built on PostgreSQL 12, version 6 on 9.4 | https://techdocs.broadcom.com/us/en/vmware-tanzu/data-solutions/tanzu-greenplum/7/greenplum-database/admin_guide-intro-arch_overview.html [99] | 2026-12-15 |
| PostgreSQL | CockroachDB | partially | Own engine speaking the PostgreSQL wire protocol; published list of unsupported features | https://docs.cockroachlabs.com/docs/stable/postgresql-compatibility [100] | 2026-12-15 |
| PostgreSQL | YugabyteDB (YSQL) | confirmed | Reuses a fork of the PostgreSQL query layer (PG 15 from v2025.1) | https://docs.yugabyte.com/stable/architecture/query-layer/ [101] | 2026-12-15 |
| PostgreSQL | TimescaleDB | confirmed (not a dialect) | PostgreSQL extension; adds functions and DDL options, not grammar | https://github.com/timescale/timescaledb [102] | 2026-12-15 |
| PostgreSQL | Aurora PostgreSQL | confirmed | Managed edition tracking community PostgreSQL majors | https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/CHAP_AuroraOverview.html [103] | 2026-12-15 |
| Oracle | Oracle (PL/SQL) | base | Unquoted names treated as upper case; q'..' quoting; /*+ */ hints; no nested comments | https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/Database-Object-Names-and-Qualifiers.html [104] | 2026-12-15 |
| MySQL | MySQL | base | Backtick identifiers; backslash escapes by default; executable /*! */ comments | https://dev.mysql.com/doc/refman/8.4/en/identifiers.html [105] | 2026-12-15 |
| MySQL | MariaDB | partially | Diverged fork: JSON as LONGTEXT, no lateral derived tables, different GTID and auth | https://mariadb.com/docs/release-notes/compatibility-and-differences/mariadb-vs-mysql-compatibility [106] | 2026-12-15 |
| MySQL | TiDB | partially | No stored procedures, triggers, events or UDFs | https://docs.pingcap.com/tidb/stable/mysql-compatibility/ [107] | 2026-12-15 |
| MySQL | Aurora MySQL | confirmed | Managed MySQL-compatible edition; engine differences do not affect the lexer | https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/CHAP_AuroraOverview.html [103] | 2026-12-15 |
| MySQL | SingleStore | partially | MySQL wire protocol on a different engine; vendor says some queries need rewriting | https://docs.singlestore.com/db/v9.0/introduction/how-singlestore-works/highly-compatible/ [108] | 2026-12-15 |
| Snowflake | Snowflake | base | Unquoted names resolve as upper case; backslash escapes; $$ strings | https://docs.snowflake.com/en/sql-reference/identifiers-syntax [81] | 2026-12-15 |
| T-SQL | SQL Server | base | Case sensitivity follows collation; [brackets]; nested comments | https://learn.microsoft.com/en-us/sql/relational-databases/databases/database-identifiers?view=sql-server-ver17 [109] | 2026-12-15 |
| T-SQL | Azure Synapse (dedicated pool) | partially | T-SQL subset: no foreign keys, sequences, triggers or table variables | https://learn.microsoft.com/en-us/azure/synapse-analytics/sql/overview-features [110] | 2026-12-15 |
| T-SQL | Azure SQL Database | confirmed | Same engine; no USE, cross-database names or instance-level features | https://learn.microsoft.com/en-us/azure/azure-sql/database/transact-sql-tsql-differences-sql-server?view=azuresql [111] | 2026-12-15 |
| BigQuery | BigQuery (GoogleSQL) | base | Backtick identifiers; raw and triple-quoted strings; # comments; table names case-sensitive by default | https://docs.cloud.google.com/bigquery/docs/reference/standard-sql/lexical [112] | 2026-12-15 |
| Databricks | Databricks SQL | base | ANSI mode on by default for accounts created from 2022-10-19 | https://docs.databricks.com/aws/en/sql/language-manual/parameters/ansi_mode [113] | 2026-12-15 |
| Databricks | Spark SQL | confirmed | Same grammar; ANSI default on from Spark 4.0, off in 3.5 and earlier | https://spark.apache.org/docs/latest/sql-ref-ansi-compliance.html [114] | 2026-12-15 |
| Databricks | Hive (HiveQL) | partially | Compatibility target (metastore, SerDe, UDFs), not full HiveQL | https://docs.databricks.com/aws/en/sql/language-manual/sql-ref-hive-compatibility [115] | 2026-12-15 |
| Trino | Trino | base | Double-quoted, case-insensitive identifiers; no backticks | https://trino.io/docs/current/language/reserved.html [116] | 2026-12-15 |
| Trino | Presto | partially | PrestoSQL was renamed Trino in December 2020; PrestoDB is a separate, diverged project | https://trino.io/blog/2020/12/27/announcing-trino.html [117] | 2026-12-15 |
| Trino | Amazon Athena (engine v3) | confirmed | DML and functions from Trino; DDL is HiveQL-based | https://docs.aws.amazon.com/athena/latest/ug/engine-versions-reference-0003.html [118] | 2026-12-15 |
| SQLite and DuckDB | SQLite | base | Lenient quoting: "", [] and backticks all quote identifiers | https://www.sqlite.org/lang_keywords.html [119] | 2026-12-15 |
| SQLite and DuckDB | DuckDB | questionable | Not a SQLite fork; dialect follows PostgreSQL conventions; SQLite link is file interop only | https://duckdb.org/docs/lts/sql/dialect/postgresql_compatibility [120] | 2026-12-15 |

**Corrections (retrieved 2026-12-15) and what the product did:**

1. Redshift is an 8.0.2-era fork with features removed and quoted identifiers folded to lower case [98, 121, 83; 2026-12-15]. Kept, with a note and its own lexer settings; quoted-identifier case changes are flagged.
2. Greenplum depends on version: 7.x on PostgreSQL 12, 6.x on 9.4 [99; 2026-12-15]. Kept, note gives the mapping.
3. CockroachDB is PostgreSQL-compatible, not PostgreSQL [100; 2026-12-15]. Kept, caveat in the note.
4. TimescaleDB is an extension, not a dialect [102; 2026-12-15]. Kept because users search for it by name; labelled "PostgreSQL extension; base grammar".
5. MariaDB has diverged from MySQL 8.x [106; 2026-12-15]. Kept, with its own parser grammar and a note.
6. TiDB is a subset missing whole statement classes [107; 2026-12-15]. Kept with a note.
7. SingleStore shares the protocol, not the engine [108; 2026-12-15]. Kept with a note.
8. Azure Synapse dedicated pool is a restricted T-SQL subset [110; 2026-12-15]. Kept as "Azure Synapse"; the "T-SQL (subset)" label was not adopted, the note carries it.
9. Azure SQL Database lacks USE, cross-database names and instance features [111; 2026-12-15]. Kept with a note.
10. Athena uses Trino for DML and HiveQL for DDL [118, 122; 2026-12-15]. Kept, with its own parser grammar.
11. "Presto" is ambiguous between Trino's ancestor and PrestoDB [117; 2026-12-15]. Kept as one entry with a note; no separate PrestoDB entry.
12. Databricks, Spark and Hive differ on ANSI defaults, and Hive is only a compatibility target [113, 123, 115; 2026-12-15]. All kept with notes; Hive has its own lexer setting.
13. DuckDB is PostgreSQL-like, not SQLite-derived [120, 124; 2026-12-15]. Kept in the requested family, but with its own PostgreSQL-like lexer and case-insensitive quoted identifiers [125; 2026-12-15]; no parser grammar, so token analysis only.
14. Aurora PostgreSQL and Aurora MySQL are fine [103; 2026-12-15]. No change.

Nine members use a neighbouring parser grammar as an approximation, and the product says so.

**Why everything was kept.** The requester set the picker; users pick the product they run. Cosmetic classification depends mostly on lexer and identifier rules, which members largely share with their base; where they differ (Redshift, DuckDB, Hive) the product overrides them. Each entry shows its verdict and a "Differences from the base dialect" note with source and date, so limits are visible, not silent. The cost: a user reading only the label may assume full compatibility. Relabelling DuckDB and Presto is worth considering later.

**Still unverified:** SQLite identifier case-insensitivity; Trino metadata lower-casing; nested comments in Snowflake, DuckDB, CockroachDB, Trino and PostgreSQL-family members; backslash handling in Oracle, SQL Server, SQLite and Trino; dollar quoting per PostgreSQL-family member; CockroachDB identifier folding. Product defaults for these need re-checking.

## 7. Risks

**Legal**

- *Trademark.* The working name "SQL Compare" names Redgate's paid product [11; 2026-12-15] and Aiven's free tool [12; 2026-12-15], so the product was renamed **Inside SQL** (decided 2026-12-15). A clearance search for "Inside SQL" has not been run yet (unverified); do it before launch. Keep vendor names in the picker as plain text, no logos.
- *CDN licences.* The optional AST cross-check loads node-sql-parser 5.4.0 (Apache-2.0) from cdn.jsdelivr.net with Subresource Integrity and a timeout. jsDelivr's terms were not reviewed; bundling the parser would bring Apache-2.0 notice duties.
- *Liability for a wrong "Formatting only" verdict.* A logic change labelled cosmetic could ship and corrupt data, as in the missed WHERE clause case [10; 2026-12-15]. The design already requires every change to match a proven rule at sufficient depth and defaults to "Needs review". Add a no-warranty statement and a way to report a wrong rule by id.
- *Upstream licence changes.* Liquibase Community moved to FSL-1.1-ALv2, which its maker says is not OSI open source, in September 2025 [45; 2026-12-15]; Datafold archived data-diff on 17 May 2024 [77; 2026-12-15]; migra was archived [54; 2026-12-15]. The parser dependency carries the same risk; the pinned, integrity-checked version protects this build, and the engine works without it.

**Accuracy**

- *Equivalence is undecidable in general.* Cosette's authors (CIDR 2017) state this, so any prover is incomplete [13; 2026-12-15]; the root is Trakhtenbrot's theorem [126, 79; 2026-12-15]. Chandra and Merlin (1977) showed conjunctive-query equivalence is decidable but NP-complete [127; 2026-12-15]. Bag semantics defeat set-based checks [128; 2026-12-15]. The best provers are partial: SQLSolver (SIGMOD 2024) proved 346 of 359 equivalent pairs [129; 2026-12-15]; VeriEQL (OOPSLA 2024) checks bounded database sizes only [128, 130; 2026-12-15]; EQUITAS covers a subset [131; 2026-12-15]; the U-semiring method handles unions of conjunctive queries [132; 2026-12-15]; Cosette is reportedly unmaintained [133; 2026-12-15]; language models are unreliable [80; 2026-12-15]. The product must never claim general equivalence.
- *Same text, different meaning.* `5 / 2` is 2 in PostgreSQL and SQL Server but 2.5000 in MySQL [134, 135, 136; 2026-12-15]; Oracle treats an empty string as NULL [137; 2026-12-15]. Choosing the wrong dialect misleads; the tool is not a translator.
- *Dialect drift.* Spark turned ANSI mode on by default in 4.0 [123; 2026-12-15]; Redshift is retiring downcase_delimited_identifier [138; 2026-12-15]; MySQL 8.1+ accepts six-digit versioned comments [84; 2026-12-15]; DuckDB 2.0 changed preserve_identifier_case [139; 2026-12-15]. Notes carry dates and need scheduled re-checks.
- *Parser gaps.* node-sql-parser has no Oracle or DuckDB grammar and several members use approximations, so AST coverage is uneven; the product falls back to token analysis or "Limited" and says so.

**Trust**

- *Privacy claims must be verifiable.* The CSP (connect-src 'none') is readable in the file. The only remote request, the optional parser script, carries no SQL. Publish a short "how to verify" guide (view source, watch the network panel).
- *False negatives.* Calling a logic change cosmetic costs far more trust than the reverse. Publish the rules table and tests (404 Node tests, 32 Playwright checks) and keep "Needs review" as the default when unsure.

## 8. Positioning

**Positioning statement:** Inside SQL tells you, privately in your browser, whether two versions of SQL differ only in formatting or in logic, and shows the rule behind every call.

**Who it is for:**

- DBAs, data engineers and backend developers reviewing reformat PRs, migrations, procedure edits and AI-written SQL.
- Teams whose policy forbids pasting SQL into web services or AI tools.
- People working across engines; only 16% of organisations run one database type [23; 2026-12-15].

**What it is not:**

- Not a schema compare or deployment tool (Redgate, dbForge, Atlas, Liquibase).
- Not a data diff; it runs no queries (Datafold).
- Not an equivalence prover; unproven changes get "Needs review".
- Not a formatter, linter (SQLFluff) or dialect translator.
- Not an AI reviewer; verdicts are deterministic and traceable to rule ids.

## 9. Sources

All retrieved 2026-12-15 via search-engine extracts. The three market-size reports are listed as seen and rejected.

1. https://www.marketresearchintellect.com/product/database-comparison-software-market/ (retrieved 2026-12-15)
2. https://pmarketresearch.com/worldwide-database-comparison-software-market-research (retrieved 2026-12-15)
3. https://datahorizzonresearch.com/database-comparison-software-market-74771 (retrieved 2026-12-15)
4. https://stackoverflow.blog/2026/10/06/the-results-of-the-2026-developer-survey-are-here/ (retrieved 2026-12-15)
5. https://www.businesswire.com/news/home/20240716794244/en/Redgate-Celebrates-25th-Birthday-Launches-Community-Support-Initiatives-and-Announces-Commercial-Milestone (retrieved 2026-12-15)
6. https://getdbt.com/blog/dbt-labs-100m-arr-milestone (retrieved 2026-12-15)
7. https://scootersoftware.com/v5help/sessiontextimportance.html (retrieved 2026-12-15)
8. https://productsupport.red-gate.com/hc/en-us/community/posts/24964377338653-How-to-Ignore-All-Formatting-in-Stored-Procedures (retrieved 2026-12-15)
9. https://github.com/sqlfluff/sqlfluff/issues/6946 (retrieved 2026-12-15)
10. https://eng-practices.circle.com/learn/code-review/5-whys/sql-change (retrieved 2026-12-15)
11. https://www.red-gate.com/products/sql-compare/pricing (retrieved 2026-12-15)
12. https://aiven.io/tools/sql-compare (retrieved 2026-12-15)
13. https://www.cidrdb.org/cidr2017/papers/p51-chu-cidr17.pdf (retrieved 2026-12-15)
14. https://www.gartner.com/en/documents/6494271 (retrieved 2026-12-15)
15. https://survey.stackoverflow.co/2024/ (retrieved 2026-12-15)
16. https://www.itmedia.co.jp/news/article/2407/31/1240731095/ (retrieved 2026-12-15)
17. https://stackoverflow.co/company/press/archive/stack-overflow-2025-developer-survey/ (retrieved 2026-12-15)
18. https://i-programmer.info/news/99-professional/18213-what-does-stack-overflows-survey-tell-us.html (retrieved 2026-12-15)
19. https://atmarkit.itmedia.co.jp/ait/articles/2610/27/news029.html (retrieved 2026-12-15)
20. https://www.red-gate.com/our-company/ (retrieved 2026-12-15)
21. https://www.fivetran.com/de/press/fivetran-and-dbt-labs-unite-to-set-the-standard-for-open-data-infrastructure-2025 (retrieved 2026-12-15)
22. https://www.businesswire.com/news/home/20211109005656/en/Datafold-Raises-%252420M-Series-A-To-Help-Data-Teams-Deliver-Reliable-Products-Faster (retrieved 2026-12-15)
23. https://www.red-gate.com/simple-talk/opinion/editorials/my-thoughts-on-redgates-2026-state-of-the-database-landscape-report/ (retrieved 2026-12-15)
24. https://www.red-gate.com/our-company/newsroom/press-releases/as-organizations-pour-millions-into-ai-initiatives-77-still-arent-utilizing-formal-control-and-data-governance-processes/ (retrieved 2026-12-15)
25. https://www.ddaily.co.kr/page/view/2026082815391838873 (retrieved 2026-12-15)
26. https://db-engines.com/en/ranking (retrieved 2026-12-15)
27. https://pypistats.org/packages/sqlfluff (retrieved 2026-12-15)
28. https://star-history.com/tobymao/sqlglot (retrieved 2026-12-15)
29. https://www.getdbt.com/resources/state-of-analytics-engineering-2026 (retrieved 2026-12-15)
30. https://www.diffchecker.com/pricing/ (retrieved 2026-12-15)
31. https://www.diffchecker.com/ (retrieved 2026-12-15)
32. https://manual.winmerge.org/en/Command_line.html (retrieved 2026-12-15)
33. https://en.wikipedia.org/wiki/WinMerge (retrieved 2026-12-15)
34. https://help.gnome.org/meld/text-filters.html (retrieved 2026-12-15)
35. https://en.wikipedia.org/wiki/Meld_(software) (retrieved 2026-12-15)
36. https://scootersoftware.com/shop/pricing (retrieved 2026-12-15)
37. https://documentation.red-gate.com/sc/setting-up-the-comparison/setting-project-options (retrieved 2026-12-15)
38. https://docs.devart.com/schema-compare-for-sql-server/comparing-schemas/setting-comparison-options.html (retrieved 2026-12-15)
39. https://www.devart.com/dbforge/sql/schemacompare/editions.html (retrieved 2026-12-15)
40. https://learn.microsoft.com/en-us/sql/tools/sql-database-projects/concepts/schema-comparison (retrieved 2026-12-15)
41. https://learn.microsoft.com/en-us/azure-data-studio/whats-happening-azure-data-studio (retrieved 2026-12-15)
42. https://www.jetbrains.com/help/datagrip/2024.3/schema-comparison-and-migration.html (retrieved 2026-12-15)
43. https://jetbrains.com/buy (retrieved 2026-12-15)
44. https://docs.liquibase.com/commands/inspection/diff.html (retrieved 2026-12-15)
45. https://www.liquibase.com/blog/liquibase-community-for-the-future-fsl (retrieved 2026-12-15)
46. https://liquibase.com/pricing (retrieved 2026-12-15)
47. https://atlasgo.io/features (retrieved 2026-12-15)
48. https://www.atlasgo.io/pricing (retrieved 2026-12-15)
49. https://github.com/ariga/atlas/releases (retrieved 2026-12-15)
50. https://www.bytebase.com/blog/bytebase-vs-flyway/ (retrieved 2026-12-15)
51. https://www.bytebase.com/pricing (retrieved 2026-12-15)
52. https://github.com/flyway/flyway (retrieved 2026-12-15)
53. https://documentation.red-gate.com/fd/commercial-licensing-faq-181633028.html (retrieved 2026-12-15)
54. https://github.com/djrobstep/migra (retrieved 2026-12-15)
55. https://pypi.org/project/sqlfluff/4.2.2/ (retrieved 2026-12-15)
56. https://anaconda.org/conda-forge/sqlfluff (retrieved 2026-12-15)
57. https://sources.debian.org/src/sqlglot/28.6.0-1/posts/sql_diff.md (retrieved 2026-12-15)
58. https://www.fivetran.com/blog/fivetran-acquires-tobiko-data-to-power-enterprise-grade-transformations (retrieved 2026-12-15)
59. https://github.com/datafold/data-diff (retrieved 2026-12-15)
60. https://aws.amazon.com/marketplace/pp/prodview-fvnvwulb6kfbw (retrieved 2026-12-15)
61. https://docs.getdbt.com/blog/how-dbt-state-works (retrieved 2026-12-15)
62. https://www.getdbt.com/pricing (retrieved 2026-12-15)
63. https://docs.snowflake.com/en/user-guide/dcm-projects/dcm-projects-overview (retrieved 2026-12-15)
64. https://docs.databricks.com/aws/en/release-notes/dev-tools/bundles.md (retrieved 2026-12-15)
65. https://docs.github.com/en/copilot/get-started/plans (retrieved 2026-12-15)
66. https://github.blog/changelog/2026-06-01-updates-to-github-copilot-billing-and-plans/ (retrieved 2026-12-15)
67. https://www.coderabbit.ai/blog/v2-review-harness-usage-based-pricing-model (retrieved 2026-12-15)
68. https://graphite.com/pricing (retrieved 2026-12-15)
69. https://www.sourcery.ai/pricing (retrieved 2026-12-15)
70. https://www.qodo.ai/pricing/ (retrieved 2026-12-15)
71. https://beyondcompare.gitbook.io/project/other/how-to-ignore-parts-of-your-file (retrieved 2026-12-15)
72. https://www.diffchecker.com/desktop/ (retrieved 2026-12-15)
73. https://productsupport.red-gate.com/hc/en-us/community/posts/24968733866013-Script-vs-DB-comparison-not-ignoring-formatting (retrieved 2026-12-15)
74. https://www.sqlservercentral.com/blogs/when-is-a-whitespace-not-a-whitespace (retrieved 2026-12-15)
75. https://tobikodata.com/blog/automatically-detecting-breaking-changes-in-sql-queries (retrieved 2026-12-15)
76. https://github.com/sqlfluff/sqlfluff/issues/1425 (retrieved 2026-12-15)
77. https://www.datafold.com/blog/sunsetting-open-source-data-diff (retrieved 2026-12-15)
78. https://www.fivetran.com/press/fivetran-dbt-labs-complete-merger-to-create-the-data-infrastructure-for-trusted-ai-agents (retrieved 2026-12-15)
79. https://arxiv.org/html/2312.10321 (retrieved 2026-12-15)
80. https://arxiv.org/html/2412.05561v2 (retrieved 2026-12-15)
81. https://docs.snowflake.com/en/sql-reference/identifiers-syntax (retrieved 2026-12-15)
82. https://www.postgresql.org/message-id/18619-fc593e84ad9763fb@postgresql.org (retrieved 2026-12-15)
83. https://docs.aws.amazon.com/redshift/latest/dg/r_enable_case_sensitive_identifier.html (retrieved 2026-12-15)
84. https://dev.mysql.com/doc/refman/8.4/en/comments.html (retrieved 2026-12-15)
85. https://productsupport.red-gate.com/hc/en-us/community/posts/24972046877213-Is-it-possible-to-filter-formatting-error-when-compare-schema-in-databases (retrieved 2026-12-15)
86. https://github.com/zohelo/zohelo-data/pull/338 (retrieved 2026-12-15)
87. https://github.com/clayamakita/personal_finances_dbt/pull/45 (retrieved 2026-12-15)
88. https://ithelp.ithome.com.tw/articles/10363621 (retrieved 2026-12-15)
89. https://sqlfmt-docs-1l9rwlqju-tconbeers-projects.vercel.app/getting-started/git-blame (retrieved 2026-12-15)
90. https://pypi.org/project/shandy-sqlfmt/ (retrieved 2026-12-15)
91. https://github.com/sqlfluff/sqlfluff/issues/2134 (retrieved 2026-12-15)
92. https://docs.getdbt.com/reference/project-configs/quoting (retrieved 2026-12-15)
93. https://dev.to/amarrella/not-in-and-not-exists-dont-always-produce-the-same-result-3ih2 (retrieved 2026-12-15)
94. https://bugs.mysql.com/bug.php?id=60885 (retrieved 2026-12-15)
95. https://gist.github.com/KrashLeviathan/7f50588e9f5f4216d555a12fb2af3677 (retrieved 2026-12-15)
96. https://tobikodata.com/blog/are-these-sql-queries-the-same (retrieved 2026-12-15)
97. https://www.postgresql.org/docs/current/sql-syntax-lexical.html (retrieved 2026-12-15)
98. https://docs.aws.amazon.com/redshift/latest/dg/c_redshift-and-postgres-sql.html (retrieved 2026-12-15)
99. https://techdocs.broadcom.com/us/en/vmware-tanzu/data-solutions/tanzu-greenplum/7/greenplum-database/admin_guide-intro-arch_overview.html (retrieved 2026-12-15)
100. https://docs.cockroachlabs.com/docs/stable/postgresql-compatibility (retrieved 2026-12-15)
101. https://docs.yugabyte.com/stable/architecture/query-layer/ (retrieved 2026-12-15)
102. https://github.com/timescale/timescaledb (retrieved 2026-12-15)
103. https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/CHAP_AuroraOverview.html (retrieved 2026-12-15)
104. https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/Database-Object-Names-and-Qualifiers.html (retrieved 2026-12-15)
105. https://dev.mysql.com/doc/refman/8.4/en/identifiers.html (retrieved 2026-12-15)
106. https://mariadb.com/docs/release-notes/compatibility-and-differences/mariadb-vs-mysql-compatibility (retrieved 2026-12-15)
107. https://docs.pingcap.com/tidb/stable/mysql-compatibility/ (retrieved 2026-12-15)
108. https://docs.singlestore.com/db/v9.0/introduction/how-singlestore-works/highly-compatible/ (retrieved 2026-12-15)
109. https://learn.microsoft.com/en-us/sql/relational-databases/databases/database-identifiers?view=sql-server-ver17 (retrieved 2026-12-15)
110. https://learn.microsoft.com/en-us/azure/synapse-analytics/sql/overview-features (retrieved 2026-12-15)
111. https://learn.microsoft.com/en-us/azure/azure-sql/database/transact-sql-tsql-differences-sql-server?view=azuresql (retrieved 2026-12-15)
112. https://docs.cloud.google.com/bigquery/docs/reference/standard-sql/lexical (retrieved 2026-12-15)
113. https://docs.databricks.com/aws/en/sql/language-manual/parameters/ansi_mode (retrieved 2026-12-15)
114. https://spark.apache.org/docs/latest/sql-ref-ansi-compliance.html (retrieved 2026-12-15)
115. https://docs.databricks.com/aws/en/sql/language-manual/sql-ref-hive-compatibility (retrieved 2026-12-15)
116. https://trino.io/docs/current/language/reserved.html (retrieved 2026-12-15)
117. https://trino.io/blog/2020/12/27/announcing-trino.html (retrieved 2026-12-15)
118. https://docs.aws.amazon.com/athena/latest/ug/engine-versions-reference-0003.html (retrieved 2026-12-15)
119. https://www.sqlite.org/lang_keywords.html (retrieved 2026-12-15)
120. https://duckdb.org/docs/lts/sql/dialect/postgresql_compatibility (retrieved 2026-12-15)
121. https://docs.aws.amazon.com/redshift/latest/dg/c_unsupported-postgresql-features.html (retrieved 2026-12-15)
122. https://docs.aws.amazon.com/athena/latest/ug/ddl-sql-reference.html (retrieved 2026-12-15)
123. https://spark.apache.org/docs/4.0.1/sql-migration-guide.html (retrieved 2026-12-15)
124. https://duckdb.org/docs/2.0/core_extensions/sqlite (retrieved 2026-12-15)
125. https://duckdb.org/docs/current/sql/dialect/keywords_and_identifiers (retrieved 2026-12-15)
126. https://iccl.inf.tu-dresden.de/w/images/1/12/DBT2016-Lecture-07.pdf (retrieved 2026-12-15)
127. https://www.cs.ubc.ca/~laks/cpsc504/chandra-merlin-1977.pdf (retrieved 2026-12-15)
128. https://arxiv.org/abs/2403.03193 (retrieved 2026-12-15)
129. https://par.nsf.gov/biblio/10548354-proving-query-equivalence-using-linear-integer-arithmetic (retrieved 2026-12-15)
130. https://www.sfu.ca/fas/computing/news-events/news/2026/january/new-sfu-research-strengthens-data-systems-with-advanced-sql-veri.html (retrieved 2026-12-15)
131. https://faculty.cc.gatech.edu/~jarulraj/papers/2019.equitas.vldb.pdf (retrieved 2026-12-15)
132. https://arxiv.org/pdf/1802.02229.pdf (retrieved 2026-12-15)
133. https://digitalassets.lib.berkeley.edu/techreports/ucb/incoming/EECS-2023-188.pdf (retrieved 2026-12-15)
134. https://www.postgresql.org/docs/current/functions-math.html (retrieved 2026-12-15)
135. https://learn.microsoft.com/en-us/sql/t-sql/language-elements/divide-transact-sql?view=sql-server-ver17 (retrieved 2026-12-15)
136. https://dev.mysql.com/doc/refman/8.0/en/arithmetic-functions.html (retrieved 2026-12-15)
137. https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/Nulls.html (retrieved 2026-12-15)
138. https://docs.aws.amazon.com/redshift/latest/dg/r_downcase_delimited_identifier.html (retrieved 2026-12-15)
139. https://duckdb.org/docs/2.0/configuration/overview (retrieved 2026-12-15)
