#!/usr/bin/env node
/*
 * SQL Compare test harness. Plain Node, no framework: node tests/run.js
 * Loads the engine block (between ENGINE:BEGIN and ENGINE:END markers) from
 * sql-compare.html (the deliverable) or, before the first build, src/engine.js.
 */
'use strict';
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var root = path.join(__dirname, '..');
var htmlPath = path.join(root, 'sql-compare.html');
var srcPath = path.join(root, 'src', 'engine.js');
var source = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : fs.readFileSync(srcPath, 'utf8');
var from = fs.existsSync(htmlPath) ? 'sql-compare.html' : 'src/engine.js';
var m = /\/\* ENGINE:BEGIN \*\/([\s\S]*?)\/\* ENGINE:END \*\//.exec(source);
if (!m) { console.error('Engine markers not found in ' + from); process.exit(2); }
var sandbox = { console: console, performance: { now: function () { return Number(process.hrtime.bigint()) / 1e6; } } };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: from + '#engine' });
var E = sandbox.SQLCompareEngine;
if (!E) { console.error('Engine did not register'); process.exit(2); }

var pass = 0, fail = 0, skipped = 0, failures = [];
var only = process.argv[2] || '';
function t(name, fn) {
  if (only && name.indexOf(only) < 0) return;
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(name + '\n      ' + (e && e.message || e)); }
}
function assert(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
function run(d, a, b, settings) { return E.analyze(a, b, { dialect: d, settings: settings || {} }); }
function rules(r) { return r.items.map(function (i) { return i.rule; }); }
function show(r) { return r.summary.verdict + ' :: ' + r.items.map(function (i) { return i.rule + '(' + i.category + ',' + i.risk + ')'; }).join(' '); }
function verdict(d, a, b, expect, settings) {
  var r = run(d, a, b, settings);
  assert(r.summary.verdict === expect, 'expected ' + expect + ' got ' + show(r));
  return r;
}
function hasRule(r, id) { assert(rules(r).indexOf(id) >= 0, 'expected rule ' + id + ' got ' + show(r)); }
function noLogic(r) { assert(r.items.every(function (i) { return i.category === 'Cosmetic'; }), 'expected only cosmetic, got ' + show(r)); }

/* ------------------------------------------------------------------ */
/* 1. Iterate the rules table                                          */
/* ------------------------------------------------------------------ */
E.RULES.forEach(function (rule) {
  assert(rule.id && rule.category && rule.risk && rule.template && rule.rationale && rule.dialects, 'rule fields');
  (rule.tests || []).forEach(function (tc, i) {
    t('rule ' + rule.id + ' #' + (i + 1) + ' [' + tc[0] + ']', function () {
      var r = run(tc[0], tc[1], tc[2]);
      hasRule(r, rule.id);
      if (rule.category === 'Cosmetic' && !rule.likely) assert(r.summary.verdict === 'Formatting only', 'cosmetic rule should give Formatting only: ' + show(r));
      else if (rule.likely) assert(r.summary.verdict === 'Needs review', 'likely rule should give Needs review: ' + show(r));
      else assert(r.summary.verdict !== 'Formatting only' && r.summary.verdict !== 'No differences', 'non cosmetic rule must not be Formatting only: ' + show(r));
    });
  });
});
t('rules table: every rule has the required fields and unique ids', function () {
  var seen = {};
  E.RULES.forEach(function (r) {
    assert(!seen[r.id], 'duplicate ' + r.id); seen[r.id] = 1;
    assert(['Cosmetic', 'Logic', 'Structural', 'Security', 'Performance'].indexOf(r.category) >= 0, r.id + ' category');
    assert(['None', 'Low', 'Medium', 'High'].indexOf(r.risk) >= 0, r.id + ' risk');
    assert(r.dialects === '*' || Array.isArray(r.dialects), r.id + ' dialects');
    if (r.stage === 'hunk') assert(typeof r.match === 'function', r.id + ' match');
    if (r.category === 'Cosmetic' && !r.likely) assert(r.risk === 'None', r.id + ' proven cosmetic must have risk None');
  });
});

/* ------------------------------------------------------------------ */
/* 2. Case folding per dialect                                         */
/* ------------------------------------------------------------------ */
Object.keys(E.DIALECTS).forEach(function (d) {
  t('keyword case is cosmetic [' + d + ']', function () {
    verdict(d, 'select id, count(*) from orders where total > 10 group by id', 'SELECT id, COUNT(*) FROM orders WHERE total > 10 GROUP BY id', 'Formatting only');
  });
  t('string literal case is logic [' + d + ']', function () {
    var r = run(d, "SELECT id FROM orders WHERE status = 'open'", "SELECT id FROM orders WHERE status = 'OPEN'");
    hasRule(r, 'L_STRING_CASE');
    assert(r.summary.verdict === 'Logic changed', show(r));
  });
  t('whitespace and comments are cosmetic [' + d + ']', function () {
    verdict(d, 'SELECT id FROM orders WHERE total > 10', '-- note\nSELECT id\n  FROM orders\n WHERE total > 10', 'Formatting only');
  });
});
t('PostgreSQL: unquoted case folds to lower, rule text stated', function () {
  var r = verdict('postgres', 'SELECT Total FROM Orders', 'SELECT total FROM orders', 'Formatting only');
  var it = r.items.filter(function (i) { return i.rule === 'C_IDENT_CASE'; })[0];
  assert(/lower case/.test(it.text), it.text);
});
t('Oracle: rule text says upper case', function () {
  var r = run('oracle', 'SELECT total FROM orders', 'SELECT TOTAL FROM ORDERS');
  assert(/upper case/.test(r.items.filter(function (i) { return i.rule === 'C_IDENT_CASE'; })[0].text));
});
t('PostgreSQL: unquoted vs quoted lower is the same name', function () { verdict('postgres', 'SELECT total FROM orders', 'SELECT "total" FROM orders', 'Formatting only'); });
t('PostgreSQL: unquoted vs quoted mixed case is a different name', function () { hasRule(run('postgres', 'SELECT total FROM orders', 'SELECT "Total" FROM orders'), 'L_QUOTED_IDENT'); });
t('Oracle: quoted upper equals unquoted', function () { verdict('oracle', 'SELECT total FROM orders', 'SELECT "TOTAL" FROM orders', 'Formatting only'); });
t('Oracle: quoted lower differs from unquoted', function () { verdict('oracle', 'SELECT total FROM orders', 'SELECT "total" FROM orders', 'Logic changed'); });
t('Snowflake: quoted lower differs from unquoted', function () { verdict('snowflake', 'SELECT total FROM orders', 'SELECT "total" FROM orders', 'Logic changed'); });
t('MySQL lower_case_table_names=0: table case is logic', function () { hasRule(run('mysql', 'SELECT id FROM Orders', 'SELECT id FROM orders', { mysqlLowerCaseTableNames: 0 }), 'L_IDENT_CASE_SENSITIVE'); });
t('MySQL lower_case_table_names=1: table case is cosmetic', function () { verdict('mysql', 'SELECT id FROM Orders', 'SELECT id FROM orders', 'Formatting only', { mysqlLowerCaseTableNames: 1 }); });
t('MySQL: column case is always cosmetic', function () { verdict('mysql', 'SELECT ID FROM orders', 'SELECT id FROM orders', 'Formatting only', { mysqlLowerCaseTableNames: 0 }); });
t('MySQL: inconsistent table alias case is logic with lctn=0', function () { verdict('mysql', 'SELECT O.id FROM orders O', 'SELECT o.id FROM orders O', 'Logic changed'); });
t('MySQL: consistent alias case rename is alpha equivalent (cosmetic)', function () { verdict('mysql', 'SELECT O.id FROM orders O', 'SELECT o.id FROM orders o', 'Formatting only'); });
t('SQL Server CI collation: identifier case cosmetic', function () { verdict('tsql', 'SELECT ID FROM Orders', 'SELECT id FROM orders', 'Formatting only', { tsqlCollation: 'CI' }); });
t('SQL Server CS collation: identifier case logic', function () { verdict('tsql', 'SELECT ID FROM Orders', 'SELECT id FROM orders', 'Logic changed', { tsqlCollation: 'CS' }); });
t('SQL Server: CI collation rule text states the assumption', function () {
  var r = run('tsql', 'SELECT ID FROM orders', 'SELECT id FROM orders');
  assert(/collation/.test(r.items[0].text), r.items[0].text);
});
t('BigQuery: table name case is logic by default', function () { verdict('bigquery', 'SELECT id FROM ds.Orders', 'SELECT id FROM ds.orders', 'Logic changed'); });
t('BigQuery: is_case_insensitive dataset makes it cosmetic', function () { verdict('bigquery', 'SELECT id FROM ds.Orders', 'SELECT id FROM ds.orders', 'Formatting only', { bigqueryCaseInsensitive: true }); });
t('BigQuery: column case cosmetic', function () { verdict('bigquery', 'SELECT ID FROM ds.orders', 'SELECT id FROM ds.orders', 'Formatting only'); });
t('BigQuery: double quotes are strings', function () { hasRule(run('bigquery', 'SELECT "a" AS x', 'SELECT "A" AS x'), 'L_STRING_CASE'); });
t('MySQL: double quotes are strings by default', function () { hasRule(run('mysql', 'SELECT id FROM orders WHERE s = "a"', 'SELECT id FROM orders WHERE s = "A"'), 'L_STRING_CASE'); });
t('T-SQL: bracket quoted case change is logic by policy', function () { hasRule(run('tsql', 'SELECT [Total] FROM orders', 'SELECT [total] FROM orders'), 'L_QUOTED_IDENT'); });
t('Spacing inside quoted identifier is logic', function () { verdict('postgres', 'SELECT "order id" FROM orders', 'SELECT "order  id" FROM orders', 'Logic changed'); });

/* ------------------------------------------------------------------ */
/* 3. Lexer features                                                   */
/* ------------------------------------------------------------------ */
t('PostgreSQL nested block comment hides nothing', function () {
  var r = E.tokenize('SELECT 1 /* a /* b */ c */ + 2', 'postgres');
  var bc = r.tokens.filter(function (x) { return x.t === 'bc'; });
  assert(bc.length === 1 && bc[0].v === '/* a /* b */ c */', JSON.stringify(bc));
});
t('MySQL block comments do not nest', function () {
  var r = E.tokenize('SELECT 1 /* a /* b */ c */', 'mysql');
  assert(r.tokens.filter(function (x) { return x.t === 'bc'; })[0].v === '/* a /* b */', 'first */ closes');
});
t('Code after a non-nesting comment is still compared (MySQL)', function () {
  verdict('mysql', 'SELECT 1 /* a /* b */ + 2 */', 'SELECT 1 /* a /* b */ + 3 */', 'Logic changed');
});
t('Dollar quoting: whitespace inside function body is cosmetic', function () {
  verdict('postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$;', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$\nBEGIN\n  RETURN 1;\nEND\n$$;', 'Formatting only');
});
t('Dollar quoting: semicolons inside the body do not split statements', function () {
  var s = E.split('CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $fn$ BEGIN RETURN 1; END; $fn$; SELECT 1;', 'postgres');
  assert(s.statements.length === 2, 'got ' + s.statements.length);
});
t('Dollar quoting: logic change inside body detected', function () {
  verdict('postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$', 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 2; END $$', 'Logic changed');
});
t('Snowflake $$ body tokenised', function () {
  verdict('snowflake', "CREATE PROCEDURE p() RETURNS varchar LANGUAGE sql AS $$ BEGIN RETURN 'x'; END $$", "create procedure p() returns varchar language sql as $$\nbegin\n  return 'x';\nend\n$$", 'Formatting only');
});
t('Positional parameter $1 is not a dollar quote', function () {
  var r = E.tokenize('SELECT $1, $2', 'postgres');
  assert(r.tokens.filter(function (x) { return x.t === 'param'; }).length === 2);
});
t('E-string with backslash escaped quote', function () {
  var r = E.tokenize("SELECT E'it\\'s', 'a''b'", 'postgres');
  var s = r.tokens.filter(function (x) { return x.t === 'str'; });
  assert(s.length === 2 && s[0].v === "E'it\\'s'" && s[1].v === "'a''b'", JSON.stringify(s.map(function (x) { return x.v; })));
});
t('Standard PostgreSQL string: backslash is literal', function () {
  var r = E.tokenize("SELECT 'a\\', 'b'", 'postgres');
  assert(r.tokens.filter(function (x) { return x.t === 'str'; }).length === 2);
});
t('MySQL backslash escape inside string', function () {
  var r = E.tokenize("SELECT 'it\\'s' FROM t", 'mysql');
  assert(r.tokens.filter(function (x) { return x.t === 'str'; })[0].v === "'it\\'s'");
});
t('Oracle q-quote with brackets', function () {
  var r = E.tokenize("SELECT q'[It's; fine]' FROM dual", 'oracle');
  var s = r.tokens.filter(function (x) { return x.t === 'str'; });
  assert(s.length === 1 && s[0].v === "q'[It's; fine]'", JSON.stringify(s));
});
t('Oracle q-quote content case change is logic', function () { verdict('oracle', "SELECT q'{Open}' FROM dual", "SELECT q'{OPEN}' FROM dual", 'Logic changed'); });
t('Oracle q-quote does not split on inner semicolon', function () { assert(E.split("SELECT q'!a;b!' FROM dual;", 'oracle').statements.length === 1); });
t('BigQuery raw and triple quoted strings', function () {
  var r = E.tokenize("SELECT r'\\d+', '''multi\nline''', b'x'", 'bigquery');
  assert(r.tokens.filter(function (x) { return x.t === 'str'; }).length === 3, JSON.stringify(r.tokens.map(function (x) { return x.t + ':' + x.v; })));
});
t('Quoted identifiers per dialect', function () {
  assert(E.tokenize('SELECT "a"', 'postgres').tokens.some(function (x) { return x.t === 'qid'; }));
  assert(E.tokenize('SELECT `a`', 'mysql').tokens.some(function (x) { return x.t === 'qid'; }));
  assert(E.tokenize('SELECT [a]', 'tsql').tokens.some(function (x) { return x.t === 'qid'; }));
  assert(E.tokenize('SELECT `a`', 'databricks').tokens.some(function (x) { return x.t === 'qid'; }));
  assert(!E.tokenize('SELECT arr[1]', 'postgres').tokens.some(function (x) { return x.t === 'qid'; }));
});
t('MySQL DELIMITER directive keeps procedure body together', function () {
  var s = E.split('DELIMITER //\nCREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND //\nDELIMITER ;\nSELECT 3;', 'mysql');
  assert(s.statements.length === 2, 'got ' + s.statements.length);
});
t('SQL Server GO separates batches and keeps procedures whole', function () {
  var s = E.split('CREATE PROCEDURE p AS\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND\nGO\nSELECT 3\nGO', 'tsql');
  assert(s.statements.length === 2, 'got ' + s.statements.length);
});
t('Oracle slash terminates PL/SQL block with inner semicolons', function () {
  var s = E.split('CREATE OR REPLACE PROCEDURE p IS\n  v NUMBER;\nBEGIN\n  v := 1;\nEND;\n/\nSELECT 1 FROM dual;', 'oracle');
  assert(s.statements.length === 2, 'got ' + s.statements.length);
});
t('Oracle PL/SQL block without slash ends at final END', function () {
  var s = E.split('CREATE OR REPLACE PROCEDURE p IS v NUMBER; BEGIN v := 1; IF v > 0 THEN v := 2; END IF; END;\nSELECT 1 FROM dual;', 'oracle');
  assert(s.statements.length === 2, 'got ' + s.statements.length);
});
t('MySQL procedure without DELIMITER uses BEGIN/END depth', function () {
  assert(E.split('CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END; SELECT 3;', 'mysql').statements.length === 2);
});
t('CASE ... END in a query does not confuse the splitter', function () {
  assert(E.split("SELECT CASE WHEN a = 1 THEN 'x' END FROM t; SELECT 2;", 'postgres').statements.length === 2);
});
t('BEGIN; as a transaction is not a block', function () {
  assert(E.split('BEGIN; UPDATE accounts SET b = 1; COMMIT;', 'postgres').statements.length === 3);
});
t('Unterminated string downgrades depth to Limited', function () {
  var r = run('postgres', "SELECT 'abc FROM orders", "SELECT 'abd FROM orders");
  assert(r.pairs[0].depth === 'limited' && r.summary.verdict !== 'Formatting only', show(r));
});
t('MySQL # and Snowflake // line comments', function () {
  verdict('mysql', 'SELECT 1 # a', 'SELECT 1 # b', 'Formatting only');
  verdict('snowflake', 'SELECT 1 // a', 'SELECT 1 // b', 'Formatting only');
});
t('MySQL --x without space is not a comment', function () {
  assert(!E.tokenize('SELECT 5--3', 'mysql').tokens.some(function (x) { return x.t === 'lc'; }));
});

/* ------------------------------------------------------------------ */
/* 4. Hints                                                            */
/* ------------------------------------------------------------------ */
t('Oracle hint change is Performance, not cosmetic', function () {
  var r = verdict('oracle', 'SELECT /*+ FULL(o) */ id FROM orders o', 'SELECT /*+ INDEX(o ix_o) */ id FROM orders o', 'Needs review');
  hasRule(r, 'PERF_HINT');
});
t('Oracle --+ line hint recognised', function () { hasRule(run('oracle', 'SELECT --+ FULL(o)\n id FROM orders o', 'SELECT id FROM orders o'), 'PERF_HINT'); });
t('MySQL optimizer hint added', function () { hasRule(run('mysql', 'SELECT id FROM orders', 'SELECT /*+ MAX_EXECUTION_TIME(100) */ id FROM orders'), 'PERF_HINT'); });
t('MySQL executable comment is logic', function () { verdict('mysql', 'SELECT /*!50000 SQL_NO_CACHE */ id FROM orders', 'SELECT id FROM orders', 'Logic changed'); });
t('Hint-like comment in Trino is a plain comment', function () { verdict('trino', 'SELECT /*+ x */ id FROM orders', 'SELECT id FROM orders', 'Formatting only'); });
t('PostgreSQL /*+ */ treated as pg_hint_plan hint (not cosmetic)', function () { assert(run('postgres', 'SELECT /*+ SeqScan(o) */ id FROM orders o', 'SELECT id FROM orders o').summary.verdict !== 'Formatting only'); });

/* ------------------------------------------------------------------ */
/* 5. Reordering                                                       */
/* ------------------------------------------------------------------ */
t('Independent CTE reorder is cosmetic', function () { verdict('snowflake', 'WITH a AS (SELECT 1 x), b AS (SELECT 2 y) SELECT * FROM a JOIN b ON 1 = 1', 'WITH b AS (SELECT 2 y), a AS (SELECT 1 x) SELECT * FROM a JOIN b ON 1 = 1', 'Formatting only'); });
t('Dependent CTE reorder is logic', function () { var r = verdict('postgres', 'WITH a AS (SELECT 1 AS x), b AS (SELECT x FROM a) SELECT * FROM b', 'WITH b AS (SELECT x FROM a), a AS (SELECT 1 AS x) SELECT * FROM b', 'Logic changed'); hasRule(r, 'L_CTE_DEPENDENCY'); });
t('Dependent CTEs kept in valid order but swapped with an independent one is cosmetic', function () {
  verdict('postgres', 'WITH a AS (SELECT 1 AS x), c AS (SELECT 3 AS z), b AS (SELECT x FROM a) SELECT * FROM b, c', 'WITH c AS (SELECT 3 AS z), a AS (SELECT 1 AS x), b AS (SELECT x FROM a) SELECT * FROM b, c', 'Formatting only');
});
t('AND chain reorder of pure predicates is cosmetic', function () { verdict('postgres', "SELECT id FROM orders WHERE a = 1 AND b > 2 AND c LIKE 'x%'", "SELECT id FROM orders WHERE c LIKE 'x%' AND a = 1 AND b > 2", 'Formatting only'); });
t('AND chain reorder with RANDOM() is not provable', function () { var r = verdict('postgres', 'SELECT id FROM orders WHERE random() < 0.1 AND a = 1', 'SELECT id FROM orders WHERE a = 1 AND random() < 0.1', 'Needs review'); assert(/RANDOM/.test(r.items[0].text), r.items[0].text); });
t('AND chain reorder with RAND() in MySQL is not provable', function () { verdict('mysql', 'SELECT id FROM orders WHERE RAND() < 0.1 AND a = 1', 'SELECT id FROM orders WHERE a = 1 AND RAND() < 0.1', 'Needs review'); });
t('AND chain reorder with NEWID() in T-SQL is not provable', function () { verdict('tsql', 'SELECT id FROM orders WHERE NEWID() IS NOT NULL AND a = 1', 'SELECT id FROM orders WHERE a = 1 AND NEWID() IS NOT NULL', 'Needs review'); });
t('AND chain reorder with user function is not provable', function () { verdict('oracle', 'SELECT id FROM orders WHERE pkg.check_it(id) = 1 AND a = 1', 'SELECT id FROM orders WHERE a = 1 AND pkg.check_it(id) = 1', 'Needs review'); });
t('AND chain reorder with division is not provable', function () { verdict('postgres', 'SELECT id FROM orders WHERE b <> 0 AND a / b > 1', 'SELECT id FROM orders WHERE a / b > 1 AND b <> 0', 'Needs review'); });
t('OR chain reorder of pure predicates is cosmetic', function () { verdict('postgres', 'SELECT id FROM orders WHERE a = 1 OR b = 2', 'SELECT id FROM orders WHERE b = 2 OR a = 1', 'Formatting only'); });
t('Mixed AND/OR reorder respecting precedence is cosmetic', function () { verdict('postgres', 'SELECT id FROM orders WHERE a = 1 AND b = 2 OR c = 3', 'SELECT id FROM orders WHERE c = 3 OR b = 2 AND a = 1', 'Formatting only'); });
t('Changing precedence with parentheses is logic', function () { verdict('postgres', 'SELECT id FROM orders WHERE a = 1 AND (b = 2 OR c = 3)', 'SELECT id FROM orders WHERE a = 1 AND b = 2 OR c = 3', 'Logic changed'); });
t('Reorder plus a real change still reports the change', function () { verdict('postgres', 'SELECT id FROM orders WHERE a = 1 AND b = 2', 'SELECT id FROM orders WHERE b = 2 AND a = 3', 'Logic changed'); });
t('GROUP BY reorder is cosmetic, ROLLUP reorder is logic', function () {
  verdict('bigquery', 'SELECT a, b, COUNT(*) FROM t GROUP BY a, b', 'SELECT a, b, COUNT(*) FROM t GROUP BY b, a', 'Formatting only');
  verdict('postgres', 'SELECT a, b, COUNT(*) FROM t GROUP BY ROLLUP (a, b)', 'SELECT a, b, COUNT(*) FROM t GROUP BY ROLLUP (b, a)', 'Logic changed');
});
t('SELECT column reorder is logic', function () { verdict('mysql', 'SELECT id, total FROM orders', 'SELECT total, id FROM orders', 'Logic changed'); });
t('ORDER BY reorder is logic', function () { verdict('postgres', 'SELECT id FROM orders ORDER BY a, b', 'SELECT id FROM orders ORDER BY b, a', 'Logic changed'); });
t('Consistent table alias rename is cosmetic', function () { verdict('postgres', 'SELECT o.id, c.name FROM orders o JOIN customers c ON o.cid = c.id', 'SELECT x.id, y.name FROM orders x JOIN customers y ON x.cid = y.id', 'Formatting only'); });
t('Inconsistent alias rename is logic', function () { verdict('postgres', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id', 'SELECT x.id FROM orders x JOIN customers c ON c.cid = c.id', 'Logic changed'); });

/* ------------------------------------------------------------------ */
/* 6. Logic categories                                                 */
/* ------------------------------------------------------------------ */
t('LEFT to INNER JOIN has the plain English impact', function () {
  var r = run('postgres', 'SELECT o.id FROM orders o LEFT JOIN customers c ON o.cid = c.id', 'SELECT o.id FROM orders o INNER JOIN customers c ON o.cid = c.id');
  var it = r.items.filter(function (i) { return i.rule === 'L_JOIN_TYPE'; })[0];
  assert(/LEFT JOIN changed to INNER JOIN: rows without a match will now disappear/.test(it.text), it.text);
  assert(it.risk === 'High');
});
t('UNION to UNION ALL explains duplicates', function () {
  var it = run('postgres', 'SELECT id FROM a UNION SELECT id FROM b', 'SELECT id FROM a UNION ALL SELECT id FROM b').items[0];
  assert(/duplicates are no longer removed/.test(it.text), it.text);
});
t('NVL to COALESCE is possibly equivalent (Needs review)', function () { verdict('oracle', 'SELECT NVL(a, 0) FROM t', 'SELECT COALESCE(a, 0) FROM t', 'Needs review'); });
t('ISNULL to COALESCE in T-SQL is possibly equivalent', function () { verdict('tsql', 'SELECT ISNULL(a, 0) FROM t', 'SELECT COALESCE(a, 0) FROM t', 'Needs review'); });
t('IFNULL default value change is logic', function () { verdict('mysql', 'SELECT IFNULL(a, 0) FROM t', 'SELECT IFNULL(a, -1) FROM t', 'Logic changed'); });
t('UPPER added in WHERE is high risk', function () { var it = run('postgres', "SELECT id FROM c WHERE name = 'x'", "SELECT id FROM c WHERE UPPER(name) = 'x'").items[0]; assert(it.rule === 'L_CASE_FUNC' && it.risk === 'High', JSON.stringify(it)); });
t('INITCAP change is logic', function () { hasRule(run('oracle', 'SELECT INITCAP(name) FROM c', 'SELECT name FROM c'), 'L_CASE_FUNC'); });
t('TRIM removed is logic', function () { hasRule(run('snowflake', 'SELECT TRIM(name) FROM c', 'SELECT name FROM c'), 'L_CASE_FUNC'); });
t('= NULL warning', function () { var it = run('tsql', 'SELECT id FROM o WHERE x IS NULL', 'SELECT id FROM o WHERE x = NULL').items[0]; assert(/never true/.test(it.text), it.text); });
t('Implicit conversion risk', function () { hasRule(run('mysql', "SELECT id FROM o WHERE code = '1'", 'SELECT id FROM o WHERE code = 1'), 'L_IMPLICIT_CONV'); });
t('Window frame ROWS vs RANGE', function () { assert(/peer rows/.test(run('postgres', 'SELECT SUM(a) OVER (ORDER BY d ROWS UNBOUNDED PRECEDING) FROM t', 'SELECT SUM(a) OVER (ORDER BY d RANGE UNBOUNDED PRECEDING) FROM t').items[0].text)); });
t('ORDER BY change with LIMIT is High', function () { var it = run('postgres', 'SELECT id FROM o ORDER BY a LIMIT 5', 'SELECT id FROM o ORDER BY a DESC LIMIT 5').items[0]; assert(it.rule === 'L_ORDER_BY' && it.risk === 'High', JSON.stringify(it)); });
t('Subquery to join rewrite is possibly equivalent', function () {
  var r = verdict('postgres', 'SELECT o.id FROM orders o WHERE o.cid IN (SELECT c.id FROM customers c)', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id', 'Needs review');
  hasRule(r, 'L_SUBQUERY_JOIN');
});
t('Date unit change is logic', function () { hasRule(run('tsql', 'SELECT DATEADD(day, 1, d) FROM t', 'SELECT DATEADD(hour, 1, d) FROM t'), 'L_DATETIME'); });
t('Rounding precision change', function () { hasRule(run('postgres', 'SELECT ROUND(a, 2) FROM t', 'SELECT ROUND(a, 3) FROM t'), 'L_ROUNDING'); });
t('Interval arithmetic change', function () { hasRule(run('postgres', "SELECT d + INTERVAL '1 day' FROM t", "SELECT d + INTERVAL '1 month' FROM t"), 'L_DATETIME'); });
t('FETCH FIRST change', function () { hasRule(run('oracle', 'SELECT id FROM o FETCH FIRST 5 ROWS ONLY', 'SELECT id FROM o FETCH FIRST 6 ROWS ONLY'), 'L_LIMIT'); });
t('OFFSET change', function () { hasRule(run('postgres', 'SELECT id FROM o LIMIT 5 OFFSET 10', 'SELECT id FROM o LIMIT 5 OFFSET 20'), 'L_LIMIT'); });
t('Literal number change in WHERE is High', function () { var it = run('mysql', 'SELECT id FROM o WHERE total > 1', 'SELECT id FROM o WHERE total > 2').items[0]; assert(it.risk === 'High'); });
t('Change list items carry line ranges and rule ids', function () {
  var r = run('postgres', 'SELECT id\nFROM orders\nWHERE total > 1', 'SELECT id\nFROM orders\nWHERE total > 2');
  var it = r.items[0];
  assert(it.a.from === 3 && it.b.from === 3 && it.rule, JSON.stringify(it));
});

/* ------------------------------------------------------------------ */
/* 7. DDL and procedures                                               */
/* ------------------------------------------------------------------ */
t('CREATE TABLE: type narrowing explained', function () { var r = run('mysql', 'CREATE TABLE orders (note VARCHAR(100))', 'CREATE TABLE orders (note VARCHAR(20))'); assert(/reduced from 100 to 20/.test(r.items[0].text), r.items[0].text); });
t('CREATE TABLE: NOT NULL added', function () { hasRule(run('postgres', 'CREATE TABLE orders (cid int)', 'CREATE TABLE orders (cid int NOT NULL)'), 'D_NULLABILITY'); });
t('CREATE TABLE: column formatting only', function () { verdict('postgres', 'CREATE TABLE orders (id int NOT NULL, total numeric(10,2))', 'create table orders (\n  id    INT     not null,\n  total NUMERIC(10, 2)\n);', 'Formatting only'); });
t('CREATE TABLE: partition change', function () { hasRule(run('databricks', 'CREATE TABLE orders (id INT, d DATE) PARTITIONED BY (d)', 'CREATE TABLE orders (id INT, d DATE)'), 'D_PARTITION'); });
t('GRANT change is Security', function () { var r = run('snowflake', 'GRANT SELECT ON TABLE orders TO ROLE analyst', 'GRANT SELECT, INSERT ON TABLE orders TO ROLE analyst'); assert(r.items.some(function (i) { return i.category === 'Security'; }), show(r)); });
t('DROP TABLE added is High', function () { var r = run('postgres', 'SELECT 1;', 'SELECT 1;\nDROP TABLE orders;'); assert(r.summary.highestRisk === 'High', show(r)); });
t('View body change', function () { verdict('trino', 'CREATE VIEW v AS SELECT id FROM orders WHERE s = 1', 'CREATE VIEW v AS SELECT id FROM orders WHERE s = 2', 'Logic changed'); });
t('View formatting only', function () { verdict('trino', 'CREATE VIEW v AS SELECT id FROM orders', 'create view v as\n  select id\n  from orders', 'Formatting only'); });
t('Procedure parameter mode change', function () { hasRule(run('oracle', 'CREATE OR REPLACE PROCEDURE p (a IN NUMBER) IS BEGIN NULL; END;', 'CREATE OR REPLACE PROCEDURE p (a IN OUT NUMBER) IS BEGIN NULL; END;'), 'P_PARAMS'); });
t('Procedure: COMMIT added inside body', function () { hasRule(run('oracle', 'CREATE OR REPLACE PROCEDURE p IS BEGIN UPDATE accounts SET b = 0; END;', 'CREATE OR REPLACE PROCEDURE p IS BEGIN UPDATE accounts SET b = 0; COMMIT; END;'), 'P_TRANSACTION'); });
t('Procedure: block outline shows modified IF', function () {
  var r = run('postgres', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $$ BEGIN IF a > 0 THEN RETURN 1; END IF; RETURN 0; END $$', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $$ BEGIN IF a > 1 THEN RETURN 1; END IF; RETURN 0; END $$');
  var ol = r.pairs[0].outline;
  assert(ol && ol.some(function (o) { return o.type === 'IF' && o.status === 'modified'; }), JSON.stringify(ol));
});
t('Procedure: outline shows added EXCEPTION block', function () {
  var r = run('oracle', 'CREATE OR REPLACE PROCEDURE p IS BEGIN NULL; END;', 'CREATE OR REPLACE PROCEDURE p IS BEGIN NULL; EXCEPTION WHEN OTHERS THEN NULL; END;');
  assert(r.pairs[0].outline.some(function (o) { return o.type === 'EXCEPTION' && o.status === 'added'; }), JSON.stringify(r.pairs[0].outline));
});
t('Procedure: dynamic SQL in outline', function () {
  var r = run('tsql', "CREATE PROCEDURE p AS BEGIN DECLARE @s NVARCHAR(100) = N'SELECT 1'; EXEC sp_executesql @s; END", "CREATE PROCEDURE p AS BEGIN DECLARE @s NVARCHAR(100) = N'SELECT 2'; EXEC sp_executesql @s; END");
  assert(r.pairs[0].outline.some(function (o) { return o.type === 'DYNAMIC SQL'; }), JSON.stringify(r.pairs[0].outline));
  assert(r.summary.verdict === 'Logic changed');
});
t('Function formatting only in Oracle', function () {
  verdict('oracle', 'CREATE OR REPLACE FUNCTION f (a NUMBER) RETURN NUMBER IS BEGIN RETURN a * 2; END;\n/', 'create or replace function f (a number) return number is\nbegin\n  -- double it\n  return a * 2;\nend;\n/', 'Formatting only');
});
t('Trigger formatting only (MySQL)', function () { verdict('mysql', 'CREATE TRIGGER t BEFORE INSERT ON orders FOR EACH ROW SET NEW.total = 0;', 'create trigger t before insert on orders for each row set new.total = 0;', 'Formatting only'); });
t('Python UDF body is opaque and Limited', function () {
  var r = run('snowflake', "CREATE FUNCTION f() RETURNS int LANGUAGE python AS $$\nx = 1\n$$", "CREATE FUNCTION f() RETURNS int LANGUAGE python AS $$\nX = 1\n$$");
  assert(r.summary.verdict !== 'Formatting only' && r.pairs[0].depth === 'limited', show(r));
});

/* ------------------------------------------------------------------ */
/* 8. Statement matching                                               */
/* ------------------------------------------------------------------ */
t('Statements matched by object name across reordering', function () {
  var r = run('postgres', 'CREATE VIEW a AS SELECT 1 AS x;\nCREATE VIEW b AS SELECT 2 AS y;', 'CREATE VIEW b AS SELECT 2 AS y;\nCREATE VIEW a AS SELECT 1 AS x;');
  hasRule(r, 'S_MOVED');
  assert(!rules(r).some(function (x) { return x === 'S_ADDED' || x === 'S_REMOVED'; }), show(r));
});
t('Identical scripts give No differences', function () { verdict('postgres', 'SELECT 1;', 'SELECT 1;', 'No differences'); });
t('Formatting only never appears with a limited statement', function () {
  var r = run('postgres', "SELECT 'unterminated", "select 'unterminated");
  assert(r.summary.verdict !== 'Formatting only', show(r));
});

/* ------------------------------------------------------------------ */
/* 9. Fuzz: cosmetic mutations must stay cosmetic, logic must not      */
/* ------------------------------------------------------------------ */
var BASES = [
  ['postgres', "SELECT o.id, c.name, SUM(o.total) AS amount FROM orders o LEFT JOIN customers c ON o.cid = c.id WHERE o.status = 'open' AND o.total > 10 GROUP BY o.id, c.name HAVING SUM(o.total) > 100 ORDER BY amount DESC LIMIT 20"],
  ['tsql', "SELECT TOP 10 a.id, ISNULL(a.balance, 0) AS bal FROM accounts a WHERE a.region = 'EU' ORDER BY bal"],
  ['oracle', "SELECT id, NVL(discount, 0) FROM orders WHERE created_at >= DATE '2026-01-01' AND ROWNUM <= 5"],
  ['bigquery', "SELECT cid, COUNT(DISTINCT id) AS n FROM ds.orders WHERE status IN ('a', 'b') GROUP BY cid"]
];
var seed = 7;
function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }
function cosmeticMutate(sql, d) {
  var toks = E.tokenize(sql, d).tokens, out = '';
  toks.forEach(function (tk) {
    var v = tk.v;
    if (tk.t === 'word' && /^(SELECT|FROM|WHERE|AND|GROUP|BY|ORDER|HAVING|LIMIT|LEFT|JOIN|ON|AS|DESC|TOP|IN|COUNT|SUM|DISTINCT|NVL|ISNULL|DATE)$/i.test(v)) v = rnd(2) ? v.toLowerCase() : v.toUpperCase();
    if (tk.t === 'ws') v = ['\n  ', ' ', '\t', '\n'][rnd(4)];
    out += v;
    if (tk.v === ',' && rnd(3) === 0) out += ' /* c */ ';
  });
  return out;
}
BASES.forEach(function (b, bi) {
  for (var k = 0; k < 5; k++) {
    t('fuzz cosmetic ' + b[0] + ' #' + bi + '.' + k, function () {
      var mod = cosmeticMutate(b[1], b[0]);
      var r = run(b[0], b[1], mod);
      assert(r.summary.verdict === 'Formatting only' || r.summary.verdict === 'No differences', show(r) + '\n' + mod);
    });
  }
  [["'", "'X"], ['> 10', '>= 10'], ['DESC', 'ASC'], ['LEFT JOIN', 'JOIN'], [', 0)', ', 1)'], ['AND', 'OR'], ['DISTINCT ', ''], ['20', '21']].forEach(function (mu, mi) {
    if (b[1].indexOf(mu[0]) < 0) return;
    t('fuzz logic ' + b[0] + ' #' + bi + '.' + mi + ' (' + mu[0] + ')', function () {
      var mod = b[1].replace(mu[0], mu[1]);
      var r = run(b[0], b[1], mod);
      assert(r.summary.verdict !== 'Formatting only' && r.summary.verdict !== 'No differences', show(r) + '\n' + mod);
    });
  });
});

/* ------------------------------------------------------------------ */
/* 10. Parser fallback, AST, exports, line diff, performance          */
/* ------------------------------------------------------------------ */
t('Parser unavailable: tool still works with token analysis', function () {
  var r = run('postgres', 'SELECT a FROM t', 'select a from t');
  E.applyAst(r, null);
  assert(r.ast.ran === false && r.summary.verdict === 'Formatting only' && r.pairs[0].depth === 'token', JSON.stringify(r.ast));
  var md = E.toMarkdown(r, { generated: '2026-12-15' });
  assert(/token analysis only/.test(md), 'markdown states token only');
});
t('Parser that throws downgrades the badge for that statement', function () {
  var r = run('mysql', 'SELECT a FROM t WHERE x = 1', 'SELECT a FROM t WHERE x = 2');
  E.applyAst(r, { astify: function () { throw new Error('boom'); } });
  assert(r.pairs[0].depth === 'token' && /could not parse/.test(r.pairs[0].astNote), JSON.stringify(r.pairs[0]));
});
t('Dialect without grammar (Oracle) never claims AST', function () {
  var r = run('oracle', 'SELECT a FROM dual', 'select a from dual');
  E.applyAst(r, { astify: function () { return {}; } });
  assert(r.pairs[0].depth === 'token' && E.capabilities('oracle').query === 'token');
});
t('Routines never claim AST', function () { assert(E.capabilities('postgres').routine === 'token'); });
t('AST cross check never downgrades a logic verdict', function () {
  var r = run('postgres', "SELECT a FROM t WHERE s = 'x'", "SELECT a FROM t WHERE s = 'X'");
  E.applyAst(r, { astify: function () { return { type: 'select' }; } });
  assert(r.summary.verdict === 'Logic changed');
});
t('AST disagreement escalates a cosmetic result', function () {
  var r = run('postgres', 'SELECT a FROM t', 'select a from t');
  var n = 0;
  E.applyAst(r, { astify: function () { return { type: 'select', n: n++ }; } });
  assert(r.summary.verdict === 'Needs review', show(r));
});
// Real parser: SQLC_PARSER, or a local `npm install node-sql-parser@5.4.0` (no package.json needed).
var parserPath = process.env.SQLC_PARSER || path.join(__dirname, '..', 'node_modules', 'node-sql-parser', 'umd', 'postgresql.umd.js');
if (fs.existsSync(parserPath)) {
  var P = require(parserPath);
  t('Real node-sql-parser: cosmetic change confirmed with AST badge', function () {
    var r = run('postgres', 'SELECT id, total FROM orders WHERE total > 10', 'select id,\n total from ORDERS where total > 10');
    E.applyAst(r, new P.Parser());
    assert(r.pairs[0].depth === 'ast' && r.summary.verdict === 'Formatting only', show(r) + ' ' + r.pairs[0].astNote);
  });
  t('Real node-sql-parser: logic change confirmed', function () {
    var r = run('postgres', 'SELECT id FROM orders WHERE total > 10', 'SELECT id FROM orders WHERE total >= 10');
    E.applyAst(r, new P.Parser());
    assert(r.pairs[0].depth === 'ast' && r.summary.verdict === 'Logic changed' && /confirms/.test(r.pairs[0].astNote), r.pairs[0].astNote);
  });
  t('Real node-sql-parser: parse failure downgrades', function () {
    var r = run('postgres', 'SELECT id FROM orders WHERE total > 10 QUALIFY x', 'SELECT id FROM orders WHERE total > 11 QUALIFY x');
    E.applyAst(r, new P.Parser());
    assert(r.pairs[0].depth === 'token', r.pairs[0].depth);
  });
} else skipped += 3;
t('Exports include dialect, depth badges and notes date', function () {
  var r = run('snowflake', 'SELECT a FROM t', 'SELECT b FROM t');
  var meta = { generated: '2026-12-15' };
  var md = E.toMarkdown(r, meta), js = JSON.parse(E.toJSON(r, meta)), html = E.toHTML(r, meta);
  assert(/Dialect: Snowflake/.test(md) && /Dialect notes dated: 2026-12-15/.test(md) && /Depth:/.test(md), 'md');
  assert(js.dialect === 'snowflake' && js.dialectNotesDate === '2026-12-15' && js.depth.capabilities, 'json');
  assert(/Snowflake/.test(html) && /2026-12-15/.test(html) && /Token analysis|AST analysis/.test(html) && !/<script/i.test(html), 'html');
});
t('Line diff aligns inserted lines', function () {
  var r = E.lineDiff(['a', 'b', 'c'], ['a', 'x', 'b', 'c']);
  assert(r.rows.length === 4 && r.rows[1].t === 'ins', JSON.stringify(r.rows));
});
t('Word diff finds changed words', function () {
  var w = E.wordDiff('SELECT a FROM t', 'SELECT b FROM t');
  assert(w.a.length === 1 && w.a[0][0] === 7 && w.b[0][0] === 7, JSON.stringify(w));
});
t('Cap: above the cap returns a clear message', function () {
  var big = new Array(E.MAX_LINES + 5).join('SELECT 1;\n');
  var r = E.analyze(big, 'SELECT 1;', { dialect: 'postgres' });
  assert(r.error === 'cap' && /cap/.test(r.message));
});
function gen(n, variant) {
  var out = [], i = 0;
  while (out.length < n) {
    i++;
    out.push('-- block ' + i);
    out.push('CREATE OR REPLACE VIEW v_orders_' + i + ' AS');
    out.push('SELECT o.id, o.cid, c.name, SUM(o.total) AS amount');
    out.push('  FROM orders o');
    out.push('  LEFT JOIN customers c ON o.cid = c.id');
    out.push("  WHERE o.status = '" + (variant && i % 50 === 0 ? 'closed' : 'open') + "' AND o.total > " + (i % 7));
    out.push('  GROUP BY o.id, o.cid, c.name;');
    out.push('');
  }
  return out.slice(0, n).join('\n');
}
t('Performance: 5,000 lines per side', function () {
  var a = gen(5000, false), b = gen(5000, true).replace(/SELECT/g, 'select');
  var t0 = Date.now();
  var r = run('postgres', a, b);
  var ms = Date.now() - t0;
  console.log('    5,000 line benchmark (Node): ' + ms + ' ms total, engine timings ' + JSON.stringify(r.timings) + ', statements ' + r.a.statements + ', items ' + r.items.length + ', verdict ' + r.summary.verdict);
  assert(r.summary.verdict === 'Logic changed' && ms < 15000, 'too slow or wrong: ' + ms);
});

/* ------------------------------------------------------------------ */
console.log('\nSQL Compare tests (engine from ' + from + ')');
console.log('  passed:  ' + pass);
console.log('  failed:  ' + fail);
if (skipped) console.log('  skipped: ' + skipped + ' (real parser bundle not found; run `npm install --no-save node-sql-parser@5.4.0` or set SQLC_PARSER to its umd/postgresql.umd.js)');
if (failures.length) { console.log('\nFailures:'); failures.forEach(function (f) { console.log('  x ' + f); }); }
process.exit(fail ? 1 : 0);
