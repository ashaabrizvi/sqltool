"""Generate src/notes.json (dialect member notes and function equivalents) from the
research files written during the research phase (retrieved 2026-12-15).
Usage: python3 tools/gen-notes.py <research-dialects.md> <research-functions.json>"""
import json, re, sys
md, fj = sys.argv[1], sys.argv[2]
IDS = {'PostgreSQL (base)': 'postgres', 'Amazon Redshift': 'redshift', 'Greenplum': 'greenplum', 'CockroachDB': 'cockroachdb',
       'YugabyteDB (YSQL)': 'yugabyte', 'TimescaleDB': 'timescaledb', 'Aurora PostgreSQL': 'aurora_pg', 'Oracle (SQL + PL/SQL)': 'oracle',
       'MySQL (base)': 'mysql', 'MariaDB': 'mariadb', 'TiDB': 'tidb', 'Aurora MySQL': 'aurora_mysql', 'SingleStore': 'singlestore',
       'Snowflake': 'snowflake', 'SQL Server (base)': 'tsql', 'Azure Synapse (dedicated SQL pool)': 'synapse', 'Azure SQL Database': 'azuresql',
       'BigQuery (GoogleSQL)': 'bigquery', 'Databricks SQL (base)': 'databricks', 'Spark SQL': 'sparksql', 'Hive (HiveQL)': 'hive',
       'Trino (base)': 'trino', 'Presto': 'presto', 'Amazon Athena (engine v3)': 'athena', 'SQLite': 'sqlite', 'DuckDB': 'duckdb'}
def clean(t):
    return t.replace('\u2014', ', ').replace('\u2013', '-').replace('**', '').strip()
members = {}
part = open(md, encoding='utf-8').read().split('## Part A')[1].split('### Corrections')[0]
for line in part.splitlines():
    cells = [c.strip() for c in line.strip().strip('|').split('|')]
    if len(cells) != 6 or cells[1] not in IDS: continue
    fam, mem, verdict, text, urls, date = cells
    members[IDS[mem]] = {'verdict': clean(verdict), 'text': clean(text),
                         'urls': [u.strip() for u in urls.split(';') if u.strip().startswith('http')], 'retrieved': date}
missing = [v for v in IDS.values() if v not in members]
assert not missing, missing
funcs = json.load(open(fj, encoding='utf-8'))
for f in funcs:
    f['concept'] = clean(f['concept']); f['note'] = clean(f['note'])
    f['forms'] = {k: clean(v) for k, v in f['forms'].items()}
    for s in f['sources']: s['url'] = s['url'].strip()
out = {'retrieved': '2026-12-15', 'members': members, 'functions': funcs,
       'method': 'Vendor documentation was checked through web search extracts restricted to vendor domains because direct page fetches were blocked by the build environment network policy. Items marked unverified were not confirmed.'}
json.dump(out, open('src/notes.json', 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print('members', len(members), 'functions', len(funcs))
