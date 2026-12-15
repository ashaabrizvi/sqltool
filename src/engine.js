/* ENGINE:BEGIN */
/*
 * ============================================================================
 * SQL Compare engine (pure JavaScript, no DOM, runs in a Web Worker or Node)
 * ============================================================================
 * Design, written before the implementation:
 *
 *   API (global SQLCompareEngine)
 *     DIALECTS            member id -> dialect config (lexer flags, folding, parser map)
 *     FAMILIES            ordered families for the picker
 *     RULES               the ONE classification policy table (array of rules)
 *     tokenize(text, d)   -> {tokens, errors}        dialect aware lexer
 *     split(text, d)      -> {tokens, statements}    dialect aware statement splitter
 *     analyze(a, b, opt)  -> result                  full comparison
 *     applyAst(res, P)    -> res                     optional AST corroboration
 *     capabilities(d)     -> depth badge per object type
 *     lineDiff(A, B)      -> aligned rows for the side by side view
 *     wordDiff(a, b)      -> changed spans for word level highlighting
 *     toMarkdown/toJSON/toHTML(res, meta)            exports
 *
 *   Pipeline
 *     1 tokenize both sides (comments, strings, quoted identifiers, dollar
 *       quoting, q-quotes, delimiters GO, / and DELIMITER, nested comments)
 *     2 split into statements without splitting procedural bodies
 *     3 match statements: by object key, then by canonical hash (LCS), then by
 *       similarity inside the same object group; leftovers are added/removed
 *     4 canonicalise each statement: drop whitespace and comments, fold case
 *       using the dialect's real identifier rules, remove provably redundant
 *       parentheses, optional AS, INNER/OUTER, ASC, != synonyms. Every drop
 *       is recorded as an event tagged with a COSMETIC rule id.
 *     5 reconcile provable reorders (CTE order, AND/OR chains, GROUP BY, IN
 *       lists, table alias renaming) and structured DDL (CREATE TABLE)
 *     6 token diff (Myers O(ND), patience/histogram fallback) on the
 *       canonical streams, hunks classified by the RULES table
 *     7 verdict: Formatting only ONLY when every change is proven cosmetic
 *       and depth is sufficient; otherwise Logic changed or Needs review
 *
 *   Safety principle: when unsure, escalate (LOGIC or Needs review). Comment
 *   handling is the only place where code could be hidden, so nested comments
 *   are enabled only where the dialect documents them (or the brief lists them).
 * ============================================================================
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var NOTES_DATE = '2026-12-15';

  /* ------------------------------------------------------------------ */
  /* Dialects                                                            */
  /* ------------------------------------------------------------------ */
  // Lexical base configurations per family. Sources are listed in the UI
  // dialect notes and in 01-market-research-report.md (retrieved 2026-12-15).
  var LEX = {
    postgres: { dq: 'ident', backtick: false, bracket: false, backslash: false, estr: true, dollar: 'tag',
      nested: true, hash: false, slashslash: false, hints: 'pg_hint_plan', mysqlDash: false, qquote: false,
      go: false, slash: false, delimiterCmd: false, triple: false, rawPrefix: false, execComment: false,
      colonParam: false, atVar: false, hashWord: false, fold: 'lower' },
    oracle: { dq: 'ident', nested: false, qquote: true, hints: 'oracle', slash: true, colonParam: true, hashWord: true, fold: 'upper' },
    mysql: { dq: 'string', backtick: true, backslash: true, nested: false, hash: true, hints: 'mysql', mysqlDash: true,
      delimiterCmd: true, execComment: true, atVar: true, estr: false, dollar: null, fold: 'mysql' },
    snowflake: { dq: 'ident', backslash: true, dollar: 'plain', nested: false, slashslash: true, hints: null, estr: false, fold: 'upper' },
    tsql: { dq: 'ident', bracket: true, nested: true, go: true, hints: null, atVar: true, hashWord: true, estr: false, dollar: null, fold: 'collation' },
    bigquery: { dq: 'string', backtick: true, backslash: true, triple: true, rawPrefix: true, hash: true, nested: false, hints: null, estr: false, dollar: null, atVar: true, fold: 'bigquery' },
    databricks: { dq: 'string', backtick: true, backslash: true, rawPrefix: true, nested: true, hints: 'spark', estr: false, dollar: null, fold: 'ci' },
    trino: { dq: 'ident', nested: false, hints: null, estr: false, dollar: null, fold: 'lower' },
    sqlite: { dq: 'ident', backtick: true, bracket: true, nested: false, hints: null, estr: false, dollar: null, atVar: false, fold: 'ci' },
    duckdb: { dq: 'ident', nested: true, dollar: 'tag', estr: true, hints: null, fold: 'ci' }
  };

  // node-sql-parser 5.4.0 bundles (checked at build time from the npm tarball).
  // scope lists the object groups the grammar handled in our build-time probe.
  var AST = {
    postgresql: { file: 'postgresql', db: 'PostgresQL', sri: 'sha384-eLcK3tIEDdC5juY+t72hcrU1YIPUi/RiPTmE0dxPx/nF+uXFCEcqlTuroAmHCoAB', scope: ['query', 'view', 'ddl'] },
    redshift: { file: 'redshift', db: 'Redshift', sri: 'sha384-vhloIn0V9XnUPL6LJuxVNVxQ2qB3bzPqLlZji4lRkXXy6XrZulrUrxHx8mkyNG1f', scope: ['query', 'view', 'ddl'] },
    mysql: { file: 'mysql', db: 'MySQL', sri: 'sha384-fPWeyOzBw75BPCRfBtVBPbk+GQxT4lwuvGARppV/c16FDmc7QzWT/ALfQIQ1uXYu', scope: ['query', 'view', 'ddl'] },
    mariadb: { file: 'mariadb', db: 'MariaDB', sri: 'sha384-rj+QmYdDvha3XMB5D/xaCysaSC1FoX7diXY8KiYtTmgqFU2OZiEpJNK8+zK6fozT', scope: ['query', 'view', 'ddl'] },
    snowflake: { file: 'snowflake', db: 'Snowflake', sri: 'sha384-ZOxMyzZN0bqpTcsCKPrh3MaO+h2L3WMd1OR9fihphd7bjEP9rE0BBY8ofnJ7YLRB', scope: ['query', 'view', 'ddl'] },
    transactsql: { file: 'transactsql', db: 'TransactSQL', sri: 'sha384-GxJHq+b7etKi5q4U8YaO25NFfVcIe4YCLjD4LwEhvZfNqqG/zbU+Uq6CsETqR8/5', scope: ['query', 'view', 'ddl'] },
    bigquery: { file: 'bigquery', db: 'BigQuery', sri: 'sha384-yGZgzqfoiVKJCtgPpK7nP9KyOPwJ7JlmKdu/BQ49KS1BSZBDjfEL/p9GFUsrfy4A', scope: ['query', 'view'] },
    hive: { file: 'hive', db: 'Hive', sri: 'sha384-qvE92zK60P/z6sS+D9zRN9IinIpLoMHiH2Ss9GJyyH6GsCVTthA7soAaID9DiCMB', scope: ['query', 'ddl'] },
    trino: { file: 'trino', db: 'Trino', sri: 'sha384-B9zJjWR0iETgmrf0bdtKykFMqjKNGpNzviHS9Ia8aRZto6m0J7XTE0LwoepUfeQ6', scope: ['query', 'view', 'ddl'] },
    athena: { file: 'athena', db: 'Athena', sri: 'sha384-wvz/BXR8cXFO/EZnE9FtIrbITudZEFdQcXD2u99pSeHCAzSj+sTB9Go1ASj4mSH+', scope: ['query', 'ddl'] },
    sqlite: { file: 'sqlite', db: 'Sqlite', sri: 'sha384-7/F3WzXSapOiX03gW9LVwwhOskhOX0JftYjG+/xNqrezHaWv8jwH4PYhhycuVicM', scope: ['query', 'view', 'ddl'] }
  };
  var PARSER_VERSION = '5.4.0';

  var MEMBERS = [
    // id, display name, family, lex base, overrides, ast key, ast note
    ['postgres', 'PostgreSQL', 'postgres', 'postgres', {}, 'postgresql', ''],
    ['redshift', 'Amazon Redshift', 'postgres', 'postgres', { nested: false, hints: null, redshift: true }, 'redshift', ''],
    ['greenplum', 'Greenplum', 'postgres', 'postgres', {}, 'postgresql', 'PostgreSQL grammar used as an approximation'],
    ['cockroachdb', 'CockroachDB', 'postgres', 'postgres', { hints: null }, 'postgresql', 'PostgreSQL grammar used as an approximation'],
    ['yugabyte', 'YugabyteDB (YSQL)', 'postgres', 'postgres', {}, 'postgresql', 'PostgreSQL grammar used as an approximation'],
    ['timescaledb', 'TimescaleDB', 'postgres', 'postgres', {}, 'postgresql', 'PostgreSQL extension; base grammar'],
    ['aurora_pg', 'Aurora PostgreSQL', 'postgres', 'postgres', {}, 'postgresql', ''],
    ['oracle', 'Oracle (PL/SQL)', 'oracle', 'oracle', {}, null, 'node-sql-parser has no Oracle grammar'],
    ['mysql', 'MySQL', 'mysql', 'mysql', {}, 'mysql', ''],
    ['mariadb', 'MariaDB', 'mysql', 'mysql', {}, 'mariadb', ''],
    ['tidb', 'TiDB', 'mysql', 'mysql', {}, 'mysql', 'MySQL grammar used as an approximation'],
    ['aurora_mysql', 'Aurora MySQL', 'mysql', 'mysql', {}, 'mysql', ''],
    ['singlestore', 'SingleStore', 'mysql', 'mysql', {}, 'mysql', 'MySQL grammar used as an approximation'],
    ['snowflake', 'Snowflake', 'snowflake', 'snowflake', {}, 'snowflake', 'Parser marks Snowflake support as alpha'],
    ['tsql', 'SQL Server T-SQL', 'tsql', 'tsql', {}, 'transactsql', ''],
    ['synapse', 'Azure Synapse', 'tsql', 'tsql', {}, 'transactsql', 'T-SQL grammar used as an approximation'],
    ['azuresql', 'Azure SQL', 'tsql', 'tsql', {}, 'transactsql', ''],
    ['bigquery', 'BigQuery', 'bigquery', 'bigquery', {}, 'bigquery', 'Parser handles queries and views, not DDL'],
    ['databricks', 'Databricks SQL', 'databricks', 'databricks', {}, 'hive', 'Hive grammar used as an approximation'],
    ['sparksql', 'Spark SQL', 'databricks', 'databricks', {}, 'hive', 'Hive grammar used as an approximation'],
    ['hive', 'Hive', 'databricks', 'databricks', { nested: false }, 'hive', ''],
    ['trino', 'Trino', 'trino', 'trino', {}, 'trino', ''],
    ['presto', 'Presto', 'trino', 'trino', {}, 'trino', 'Trino grammar used as an approximation'],
    ['athena', 'Amazon Athena', 'trino', 'trino', {}, 'athena', ''],
    ['sqlite', 'SQLite', 'sqlite', 'sqlite', {}, 'sqlite', ''],
    ['duckdb', 'DuckDB', 'sqlite', 'duckdb', {}, null, 'node-sql-parser has no DuckDB grammar']
  ];

  var FAMILY_NAMES = {
    postgres: 'PostgreSQL', oracle: 'Oracle', mysql: 'MySQL', snowflake: 'Snowflake', tsql: 'SQL Server T-SQL',
    bigquery: 'BigQuery', databricks: 'Databricks SQL', trino: 'Trino', sqlite: 'SQLite and DuckDB'
  };

  var DIALECTS = {};
  var FAMILIES = [];
  (function buildDialects() {
    var famIndex = {};
    MEMBERS.forEach(function (m) {
      var lex = {};
      var k;
      for (k in LEX.postgres) lex[k] = LEX.postgres[k];
      // non postgres families start from a neutral base, not from postgres
      if (m[3] !== 'postgres') {
        lex.estr = false; lex.dollar = null; lex.hints = null; lex.nested = false;
      }
      for (k in LEX[m[3]]) lex[k] = LEX[m[3]][k];
      for (k in m[4]) lex[k] = m[4][k];
      var d = { id: m[0], name: m[1], family: m[2], familyName: FAMILY_NAMES[m[2]], lex: lex,
        ast: m[5] ? AST[m[5]] : null, astKey: m[5], astNote: m[6], isBase: m[0] === m[2] };
      DIALECTS[m[0]] = d;
      if (famIndex[m[2]] === undefined) {
        famIndex[m[2]] = FAMILIES.length;
        FAMILIES.push({ id: m[2], name: FAMILY_NAMES[m[2]], members: [] });
      }
      FAMILIES[famIndex[m[2]]].members.push(m[0]);
    });
  })();

  function getDialect(id) {
    if (id && typeof id === 'object') return id;
    var d = DIALECTS[id];
    if (!d) throw new Error('Unknown dialect: ' + id);
    return d;
  }

  /* ------------------------------------------------------------------ */
  /* Word lists                                                          */
  /* ------------------------------------------------------------------ */
  function set(s) { var o = Object.create(null); s.split(/\s+/).forEach(function (w) { if (w) o[w] = true; }); return o; }

  var TYPES = set('INT INTEGER BIGINT SMALLINT TINYINT MEDIUMINT DECIMAL DEC NUMERIC NUMBER FLOAT REAL DOUBLE PRECISION ' +
    'VARCHAR VARCHAR2 NVARCHAR NVARCHAR2 CHAR NCHAR CHARACTER VARYING TEXT NTEXT STRING CLOB NCLOB BLOB DATE TIME TIMESTAMP TIMESTAMPTZ ' +
    'TIMESTAMP_NTZ TIMESTAMP_LTZ TIMESTAMP_TZ DATETIME DATETIME2 DATETIMEOFFSET SMALLDATETIME BOOLEAN BOOL BIT BINARY VARBINARY ' +
    'BYTEA JSON JSONB VARIANT OBJECT ARRAY UUID UNIQUEIDENTIFIER MONEY SMALLMONEY INTERVAL SERIAL BIGSERIAL SMALLSERIAL INT64 FLOAT64 ' +
    'BIGNUMERIC GEOGRAPHY GEOMETRY XML IMAGE LONG RAW ROWID UROWID BINARY_FLOAT BINARY_DOUBLE STRUCT MAP HUGEINT UBIGINT ' +
    'INT2 INT4 INT8 FLOAT4 FLOAT8 TINYTEXT MEDIUMTEXT LONGTEXT ENUM YEAR');
  var KEYWORDS = set('SELECT FROM WHERE AND OR NOT NULL IS IN LIKE ILIKE RLIKE BETWEEN EXISTS AS ON USING JOIN LEFT RIGHT FULL INNER OUTER ' +
    'CROSS NATURAL APPLY LATERAL GROUP BY HAVING ORDER ASC DESC NULLS FIRST LAST LIMIT OFFSET FETCH NEXT ROWS ROW ONLY TOP PERCENT TIES ' +
    'WITH RECURSIVE UNION ALL DISTINCT INTERSECT EXCEPT MINUS CASE WHEN THEN ELSE END INSERT INTO VALUES UPDATE SET DELETE MERGE MATCHED ' +
    'CREATE OR REPLACE ALTER DROP TRUNCATE TABLE VIEW INDEX UNIQUE PRIMARY KEY FOREIGN REFERENCES CHECK CONSTRAINT DEFAULT COLUMN ADD ' +
    'MODIFY RENAME TO PROCEDURE PROC FUNCTION TRIGGER PACKAGE BODY TYPE SEQUENCE SCHEMA DATABASE RETURNS RETURN LANGUAGE BEGIN DECLARE ' +
    'IF ELSIF ELSEIF LOOP WHILE FOR REPEAT UNTIL EXIT CONTINUE GOTO LEAVE ITERATE BREAK DO EXCEPTION RAISE RAISERROR THROW SIGNAL RESIGNAL ' +
    'HANDLER TRY CATCH OTHERS COMMIT ROLLBACK SAVEPOINT RELEASE TRANSACTION TRAN WORK EXECUTE EXEC IMMEDIATE PREPARE CALL PERFORM CURSOR ' +
    'OPEN CLOSE BULK COLLECT FORALL GRANT REVOKE DENY PRIVILEGES SECURITY DEFINER INVOKER AUTHID OWNER CALLER SQL DATA READS MODIFIES CONTAINS ' +
    'DETERMINISTIC IMMUTABLE STABLE VOLATILE STRICT PARALLEL SAFE LEAKPROOF CALLED INPUT TEMPORARY TEMP GLOBAL LOCAL TRANSIENT SECURE ' +
    'MATERIALIZED PARTITION OVER RANGE GROUPS UNBOUNDED PRECEDING FOLLOWING CURRENT QUALIFY WINDOW CLUSTER CLUSTERED NONCLUSTERED ' +
    'COLUMNSTORE DISTKEY SORTKEY DISTSTYLE DISTRIBUTION BEFORE AFTER INSTEAD OF EACH STATEMENT NEW OLD TRUE FALSE UNKNOWN CAST TRY_CAST ' +
    'SAFE_CAST CONVERT TRY_CONVERT AT ZONE INTERVAL COLLATE ESCAPE ANY SOME OUT INOUT NOCOPY IN_OUT RETURNING CONFLICT NOTHING DUPLICATE ' +
    'IGNORE USE GO DELIMITER PRAGMA AUTONOMOUS_TRANSACTION OPTION NOLOCK READPAST UPDLOCK HOLDLOCK TABLOCK ROWLOCK NOWAIT SKIP LOCKED ' +
    'SHARE MODE ISOLATION LEVEL COMMITTED UNCOMMITTED SERIALIZABLE SNAPSHOT ENABLE DISABLE IDENTITY AUTO_INCREMENT AUTOINCREMENT ' +
    'GENERATED ALWAYS STORED VIRTUAL COMMENT ENGINE CHARSET TABLESPACE FILTER WITHIN SEPARATOR OVERWRITE LOCATION PARTITIONED BUCKETS ' +
    'TBLPROPERTIES OPTIONS SAMPLE TABLESAMPLE PIVOT UNPIVOT CONNECT PRIOR START NOCYCLE LEVEL CONCURRENTLY CASCADE RESTRICT ATOMIC ' +
    'ELSEIF WHILE SQLEXCEPTION SQLWARNING SQLSTATE FOUND NOTFOUND ROWTYPE ' + Object.keys(TYPES).join(' '));
  var BUILTIN_FUNCS = set('UPPER LOWER INITCAP TRIM LTRIM RTRIM BTRIM UCASE LCASE NVL NVL2 COALESCE IFNULL ISNULL NULLIF ZEROIFNULL ' +
    'NULLIFZERO SUM AVG COUNT COUNT_BIG MIN MAX STDDEV VARIANCE LISTAGG STRING_AGG GROUP_CONCAT ARRAY_AGG MEDIAN ROUND TRUNC TRUNCATE CEIL ' +
    'CEILING FLOOR ABS LENGTH LEN CHAR_LENGTH SUBSTR SUBSTRING CONCAT CONCAT_WS REPLACE DATEADD DATE_ADD DATEDIFF DATE_DIFF DATE_SUB ' +
    'DATE_TRUNC DATETRUNC ADD_MONTHS MONTHS_BETWEEN NOW SYSDATE SYSTIMESTAMP GETDATE GETUTCDATE SYSDATETIME CURRENT_DATE CURRENT_TIMESTAMP ' +
    'ROW_NUMBER RANK DENSE_RANK NTILE LAG LEAD FIRST_VALUE LAST_VALUE NTH_VALUE RANDOM RAND NEWID UUID DECODE IIF IFF TO_CHAR TO_DATE ' +
    'TO_NUMBER TO_TIMESTAMP EXTRACT DATE_PART DATEPART');

  var JOIN_W = set('LEFT RIGHT FULL CROSS INNER OUTER NATURAL JOIN APPLY LATERAL SEMI ANTI ASOF POSITIONAL STRAIGHT_JOIN');
  var SETOP_W = set('UNION INTERSECT EXCEPT MINUS');
  var LIMIT_W = set('LIMIT TOP FETCH OFFSET ROWNUM PERCENT TIES SAMPLE TABLESAMPLE');
  var CASEFN = set('UPPER LOWER INITCAP TRIM LTRIM RTRIM BTRIM UCASE LCASE');
  var NULLFN = set('NVL NVL2 COALESCE IFNULL ISNULL NULLIF ZEROIFNULL NULLIFZERO');
  var NULLFN_SWAP = set('NVL COALESCE IFNULL ISNULL');
  var AGG = set('SUM AVG COUNT COUNT_BIG MIN MAX STDDEV STDDEV_POP STDDEV_SAMP VARIANCE VAR_POP VAR_SAMP LISTAGG STRING_AGG GROUP_CONCAT ' +
    'ARRAY_AGG MEDIAN APPROX_COUNT_DISTINCT ANY_VALUE COLLECT_LIST COLLECT_SET BOOL_AND BOOL_OR EVERY PERCENTILE_CONT PERCENTILE_DISC MODE ' +
    'CORR COVAR_POP COVAR_SAMP BIT_AND BIT_OR');
  var WINDOW_W = set('OVER PARTITION ROWS RANGE GROUPS UNBOUNDED PRECEDING FOLLOWING CURRENT ROW_NUMBER RANK DENSE_RANK NTILE LAG LEAD ' +
    'FIRST_VALUE LAST_VALUE NTH_VALUE CUME_DIST PERCENT_RANK RATIO_TO_REPORT');
  var CAST_W = set('CAST TRY_CAST SAFE_CAST CONVERT TRY_CONVERT TO_NUMBER TO_DECIMAL PARSE_JSON TRY_PARSE PARSE');
  var DATETIME_W = set('DATEADD DATE_ADD DATEDIFF DATE_DIFF DATE_SUB DATE_TRUNC DATETRUNC ADD_MONTHS MONTHS_BETWEEN NOW SYSDATE ' +
    'SYSTIMESTAMP GETDATE GETUTCDATE SYSDATETIME SYSUTCDATETIME CURRENT_DATE CURRENT_TIMESTAMP CURRENT_TIME LOCALTIMESTAMP LOCALTIME ' +
    'INTERVAL ZONE CONVERT_TIMEZONE FROM_TZ TIMESTAMPADD TIMESTAMPDIFF TIMESTAMP_DIFF TIMESTAMP_ADD TIMESTAMP_SUB TIMESTAMP_TRUNC EXTRACT ' +
    'DATE_PART DATEPART DATENAME TO_DATE TO_TIMESTAMP DATE_FORMAT FORMAT_DATE FORMAT_TIMESTAMP STRFTIME TIMEZONE LAST_DAY EOMONTH AGE ' +
    'DATE_FROM_PARTS DATEFROMPARTS UNIX_TIMESTAMP FROM_UNIXTIME TO_UTC_TIMESTAMP FROM_UTC_TIMESTAMP AT_TIMEZONE ' +
    'DAY MONTH YEAR HOUR MINUTE SECOND WEEK QUARTER DAYOFWEEK ISOWEEK EPOCH');
  var ROUND_W = set('ROUND TRUNC TRUNCATE CEIL CEILING FLOOR');
  var SEC_PRIV_W = set('GRANT REVOKE DENY PRIVILEGES');
  var SEC_CTX_W = set('SECURITY DEFINER INVOKER AUTHID CALLER OWNER SETUSER');
  var TXN_W = set('COMMIT ROLLBACK SAVEPOINT RELEASE TRANSACTION TRAN AUTONOMOUS_TRANSACTION XACT_ABORT ISOLATION');
  var DYN_W = set('IMMEDIATE SP_EXECUTESQL PREPARE DEALLOCATE DBMS_SQL FORMAT');
  var EXC_W = set('EXCEPTION RAISE RAISERROR THROW SIGNAL RESIGNAL HANDLER TRY CATCH OTHERS SQLEXCEPTION SQLWARNING SQLSTATE ' +
    'RAISE_APPLICATION_ERROR EXCEPTION_INIT ERROR_MESSAGE ERROR_NUMBER DIAGNOSTICS SQLERRM SQLCODE');
  var CTRL_W = set('IF ELSIF ELSEIF ELSE LOOP WHILE FOR REPEAT UNTIL EXIT CONTINUE RETURN GOTO LEAVE ITERATE BREAK FOREACH');
  var CURSOR_W = set('CURSOR OPEN FETCH CLOSE BULK COLLECT FORALL NOTFOUND FOUND ROWTYPE');
  var ROUTINE_OPT_W = set('LANGUAGE IMMUTABLE STABLE VOLATILE DETERMINISTIC PARALLEL STRICT LEAKPROOF COST CONTAINS READS MODIFIES ' +
    'CALLED INPUT RECOMPILE SCHEMABINDING NATIVE_COMPILATION ENCRYPTION SAFE UNSAFE RESTRICTED');
  var TRIGGER_W = set('BEFORE AFTER INSTEAD INSERT UPDATE DELETE EACH ROW STATEMENT WHEN OF REFERENCING TRUNCATE');
  var INDEX_W = set('INDEX CLUSTERED NONCLUSTERED COLUMNSTORE INCLUDE BTREE HASH GIN GIST BRIN FILLFACTOR');
  var PARTITION_W = set('PARTITION PARTITIONED CLUSTER DISTKEY SORTKEY DISTSTYLE DISTRIBUTION BUCKETS ZORDER TABLESPACE ENGINE ' +
    'INTERLEAVED COMPOUND ROUND_ROBIN REPLICATE HEAP LOCATION TBLPROPERTIES OPTIONS CLUSTERING');
  var CONSTRAINT_W = set('PRIMARY FOREIGN REFERENCES CHECK CONSTRAINT UNIQUE CASCADE RESTRICT ENFORCED DEFERRABLE');
  var ALTER_W = set('ADD DROP MODIFY ALTER COLUMN RENAME');
  var DML_W = set('INSERT UPDATE DELETE MERGE UPSERT INTO SET MATCHED VALUES CONFLICT DUPLICATE OVERWRITE');
  var NONDET = set('RANDOM RAND NEWID UUID GEN_RANDOM_UUID UUID_GENERATE_V4 SYS_GUID DBMS_RANDOM UUID_STRING RANDOMBLOB ' +
    'CLOCK_TIMESTAMP STATEMENT_TIMESTAMP TIMEOFDAY NEXTVAL SETVAL CRYPT_GEN_RANDOM SEQ4 SEQ8 UNIFORM NORMAL GENERATE_UUID');
  var PURE_FUNCS = set('UPPER LOWER TRIM LTRIM RTRIM BTRIM UCASE LCASE INITCAP COALESCE NVL IFNULL ISNULL NULLIF ABS LENGTH LEN ' +
    'CHAR_LENGTH CHARACTER_LENGTH SUBSTR SUBSTRING CONCAT REPLACE LEFT RIGHT ROUND FLOOR CEIL CEILING SIGN CAST GREATEST LEAST ' +
    'POSITION STRPOS INSTR LPAD RPAD REVERSE');

  /* ------------------------------------------------------------------ */
  /* Tokenizer                                                           */
  /* ------------------------------------------------------------------ */
  // Token: {t: type, v: raw text, s: start offset, e: end offset, l: line, el: end line}
  // Types: ws lc bc hint exec str qid dollar word num op punc param var delim
  var RE_WS = /[ \t\f\v\u00a0\ufeff]*\r?\n|[ \t\f\v\u00a0\ufeff]+/y;
  var RE_WORD = /[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_$\u00C0-\uFFFF]*/y;
  var RE_WORD_HASH = /[A-Za-z_#\u00C0-\uFFFF][A-Za-z0-9_$#\u00C0-\uFFFF]*/y;
  var RE_NUM = /(?:0[xX][0-9a-fA-F]+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/y;
  var MULTI_OPS = ['<=>', '->>', '#>>', '!~*', '::', '<=', '>=', '<>', '!=', '^=', '||', '&&', ':=', '=>', '->', '#>', '@>', '<@',
    '~*', '!~', '<<', '>>', '**', '==', '!<', '!>'];
  var PUNC = { '(': 1, ')': 1, ',': 1, ';': 1, '.': 1, '[': 1, ']': 1, '{': 1, '}': 1 };
  var CLOSER = { '[': ']', '{': '}', '<': '>', '(': ')' };

  function countNl(s) { var n = 0, i = -1; while ((i = s.indexOf('\n', i + 1)) !== -1) n++; return n; }

  function tokenize(text, dialect, base) {
    var d = getDialect(dialect);
    var L = d.lex;
    base = base || { offset: 0, line: 1 };
    var toks = [], errors = [];
    var n = text.length, i = 0, line = base.line, lineStart = true, delim = null;
    var off = base.offset, pendingWs = '';

    function add(t, s, e, extra) {
      var v = text.slice(s, e);
      var tok = { t: t, v: v, s: s + off, e: e + off, l: line, el: line };
      if (t === 'ws') pendingWs += v; else { tok.pw = pendingWs; pendingWs = ''; }
      if (extra) for (var k in extra) tok[k] = extra[k];
      var nl = countNl(v);
      line += nl; tok.el = line;
      toks.push(tok);
      return tok;
    }
    function err(msg, s) { errors.push({ msg: msg, line: line, offset: s + off }); }

    while (i < n) {
      var c = text[i];
      // --- line level directives (GO, Oracle slash, MySQL DELIMITER) ---
      if (lineStart) {
        lineStart = false;
        var eol = text.indexOf('\n', i); if (eol < 0) eol = n;
        var lt = text.slice(i, eol);
        var m;
        if (L.go && /^[ \t]*GO(?:[ \t]+\d+)?[ \t]*(?:--.*)?\r?$/i.test(lt)) { add('delim', i, eol, { go: true }); i = eol; continue; }
        if (L.slash && /^[ \t]*\/[ \t]*\r?$/.test(lt)) { add('delim', i, eol, { slash: true }); i = eol; continue; }
        if (L.delimiterCmd && (m = /^[ \t]*DELIMITER[ \t]+(\S+)/i.exec(lt))) {
          add('delim', i, eol, { directive: true, value: m[1] });
          delim = m[1] === ';' ? null : m[1];
          i = eol; continue;
        }
      }
      // --- whitespace ---
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === '\u00a0' || c === '\ufeff') {
        RE_WS.lastIndex = i;
        var mw = RE_WS.exec(text);
        var we = mw && mw[0].length ? i + mw[0].length : i + 1;
        add('ws', i, we);
        if (text[we - 1] === '\n') lineStart = true;
        i = we; continue;
      }
      // --- custom MySQL delimiter ---
      if (delim && text.startsWith(delim, i)) { add('delim', i, i + delim.length, { term: true }); i += delim.length; continue; }
      var c2 = text[i + 1];
      // --- line comments ---
      if (c === '-' && c2 === '-' && (!L.mysqlDash || i + 2 >= n || /[\s]/.test(text[i + 2]) || text[i + 2] === '-')) {
        var le = text.indexOf('\n', i); if (le < 0) le = n;
        if (text[le - 1] === '\r') le--;
        add(L.hints === 'oracle' && text[i + 2] === '+' ? 'hint' : 'lc', i, le);
        i = le; continue;
      }
      if ((c === '#' && L.hash) || (c === '/' && c2 === '/' && L.slashslash)) {
        var le2 = text.indexOf('\n', i); if (le2 < 0) le2 = n;
        if (text[le2 - 1] === '\r') le2--;
        add('lc', i, le2); i = le2; continue;
      }
      // --- block comments (nested where the dialect supports it) ---
      if (c === '/' && c2 === '*') {
        var j = i + 2, depth = 1;
        while (j < n) {
          if (L.nested && text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue; }
          if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; if (depth === 0) break; continue; }
          j++;
        }
        var type = 'bc';
        if (text[i + 2] === '+' && L.hints) type = 'hint';
        else if (text[i + 2] === '!' && L.execComment) type = 'exec';
        if (depth > 0) { err('Unterminated block comment', i); add(type, i, n, { err: true }); i = n; continue; }
        add(type, i, j); i = j; continue;
      }
      // --- Oracle q-quote ---
      if (L.qquote && (c === 'q' || c === 'Q' || ((c === 'n' || c === 'N') && (c2 === 'q' || c2 === 'Q'))) ) {
        var qs = (c === 'n' || c === 'N') ? i + 1 : i;
        if (text[qs + 1] === "'" && qs + 2 < n) {
          var od = text[qs + 2], cd = CLOSER[od] || od;
          var qe = text.indexOf(cd + "'", qs + 3);
          if (qe < 0) { err('Unterminated q-quoted string', i); add('str', i, n, { err: true, q: true }); i = n; continue; }
          add('str', i, qe + 2, { q: true }); i = qe + 2; continue;
        }
      }
      // --- string prefixes: E'', N'', X'', B'', U&'', r'', b'', rb'' ---
      var pre = 0;
      if (/[A-Za-z]/.test(c)) {
        var p2 = text.slice(i, i + 3);
        var mp;
        if (L.estr && (c === 'e' || c === 'E') && c2 === "'") pre = 1;
        else if ((c === 'n' || c === 'N' || c === 'x' || c === 'X') && c2 === "'") pre = 1;
        else if ((c === 'b' || c === 'B') && (c2 === "'" || (L.rawPrefix && c2 === '"'))) pre = 1;
        else if (L.estr && (c === 'u' || c === 'U') && c2 === '&' && text[i + 2] === "'") pre = 2;
        else if (L.rawPrefix && (mp = /^(?:[rR][bB]?|[bB][rR])(?=['"])/.exec(p2))) pre = mp[0].length;
      }
      var qc = text[i + pre];
      if (qc === "'" || (qc === '"' && (pre > 0 || L.dq === 'string'))) {
        var prefix = text.slice(i, i + pre).toUpperCase();
        var raw = prefix.indexOf('R') >= 0;
        var bs = (L.backslash || prefix === 'E') && !raw;
        var st = i + pre;
        // triple quoted (BigQuery)
        if (L.triple && text[st + 1] === qc && text[st + 2] === qc) {
          var tq = qc + qc + qc;
          var k3 = st + 3;
          while (k3 < n) {
            if (bs && text[k3] === '\\') { k3 += 2; continue; }
            if (text.startsWith(tq, k3)) break;
            k3++;
          }
          if (k3 >= n) { err('Unterminated string', i); add('str', i, n, { err: true }); i = n; continue; }
          add('str', i, k3 + 3, { pre: prefix }); i = k3 + 3; continue;
        }
        var k = st + 1, closed = false;
        while (k < n) {
          var ch = text[k];
          if (bs && ch === '\\') { k += 2; continue; }
          if (ch === qc) {
            if (text[k + 1] === qc) { k += 2; continue; }
            closed = true; k++; break;
          }
          k++;
        }
        if (!closed) { err('Unterminated string', i); add('str', i, n, { err: true }); i = n; continue; }
        add('str', i, k, { pre: prefix }); i = k; continue;
      }
      // --- quoted identifiers ---
      if ((c === '"' && L.dq === 'ident') || (c === '`' && L.backtick) || (c === '[' && L.bracket)) {
        var qe2 = c === '[' ? ']' : c;
        var k2 = i + 1, closed2 = false;
        while (k2 < n) {
          if (text[k2] === qe2) { if (text[k2 + 1] === qe2) { k2 += 2; continue; } closed2 = true; k2++; break; }
          k2++;
        }
        if (!closed2) { err('Unterminated quoted identifier', i); add('qid', i, n, { err: true, name: text.slice(i + 1) }); i = n; continue; }
        var inner = text.slice(i + 1, k2 - 1).split(qe2 + qe2).join(qe2);
        add('qid', i, k2, { name: inner }); i = k2; continue;
      }
      // --- dollar quoting / positional params ---
      if (c === '$') {
        if (L.dollar) {
          var md = L.dollar === 'tag' ? /^\$([A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_\u00C0-\uFFFF]*)?\$/.exec(text.slice(i, i + 64)) : (c2 === '$' ? ['$$'] : null);
          if (md) {
            var tag = md[0];
            var de = text.indexOf(tag, i + tag.length);
            if (de < 0) { err('Unterminated dollar-quoted string', i); add('dollar', i, n, { err: true, tag: tag, body: text.slice(i + tag.length), bodyOffset: i + tag.length + off }); i = n; continue; }
            var bodyLine = line + countNl(text.slice(i, i + tag.length));
            add('dollar', i, de + tag.length, { tag: tag, body: text.slice(i + tag.length, de), bodyOffset: i + tag.length + off, bodyLine: bodyLine });
            i = de + tag.length; continue;
          }
        }
        var mpar = /^\$\d+/.exec(text.slice(i, i + 12));
        if (mpar) { add('param', i, i + mpar[0].length); i += mpar[0].length; continue; }
      }
      // --- variables and parameters ---
      if (c === '@' && L.atVar) {
        var mv = /^@@?[A-Za-z0-9_$#.]*/.exec(text.slice(i, i + 256));
        if (mv && mv[0].length > 1) { add('var', i, i + mv[0].length); i += mv[0].length; continue; }
      }
      if (c === ':' && L.colonParam && c2 && /[A-Za-z0-9_]/.test(c2) && text[i - 1] !== ':') {
        var mc = /^:[A-Za-z0-9_]+/.exec(text.slice(i, i + 256));
        add('param', i, i + mc[0].length); i += mc[0].length; continue;
      }
      if (c === '?') { add('param', i, i + 1); i++; continue; }
      // --- numbers ---
      if ((c >= '0' && c <= '9') || (c === '.' && c2 >= '0' && c2 <= '9')) {
        RE_NUM.lastIndex = i;
        var mn = RE_NUM.exec(text);
        add('num', i, i + mn[0].length); i += mn[0].length; continue;
      }
      // --- words ---
      var rw = L.hashWord ? RE_WORD_HASH : RE_WORD;
      rw.lastIndex = i;
      var mwd = rw.exec(text);
      if (mwd && mwd.index === i && mwd[0].length) { add('word', i, i + mwd[0].length); i += mwd[0].length; continue; }
      // --- punctuation and operators ---
      if (PUNC[c]) { add('punc', i, i + 1, delim && c === ';' ? { inner: true } : null); i++; continue; }
      var op = null;
      for (var oi = 0; oi < MULTI_OPS.length; oi++) { if (text.startsWith(MULTI_OPS[oi], i)) { op = MULTI_OPS[oi]; break; } }
      if (op) { add('op', i, i + op.length); i += op.length; continue; }
      add('op', i, i + 1); i++;
    }
    return { tokens: toks, errors: errors };
  }

  function isSig(t) { return t.t !== 'ws' && t.t !== 'lc' && t.t !== 'bc'; }
  function upper(t) { return t.t === 'word' ? t.v.toUpperCase() : ''; }

  /* ------------------------------------------------------------------ */
  /* Statement splitter                                                  */
  /* ------------------------------------------------------------------ */
  var BEGIN_NOT_BLOCK = set('TRANSACTION TRAN WORK ISOLATION DISTRIBUTED DEFERRED IMMEDIATE EXCLUSIVE READ');
  var END_NO_POP = set('IF LOOP WHILE REPEAT FOR');
  var ROUTINE_OBJ = set('PROCEDURE PROC FUNCTION TRIGGER PACKAGE TYPE');
  var CREATE_MODIFIERS = set('OR REPLACE ALTER TEMP TEMPORARY GLOBAL LOCAL TRANSIENT SECURE MATERIALIZED RECURSIVE UNIQUE ' +
    'EDITIONABLE NONEDITIONABLE EDITIONING FORCE NOFORCE NONCLUSTERED CLUSTERED BITMAP EXTERNAL VOLATILE MULTISET SET ' +
    'ALGORITHM DEFINER SQL SECURITY INVOKER UNDEFINED MERGE TEMPTABLE AGGREGATE CONSTRAINT');

  function split(text, dialect) {
    var d = getDialect(dialect);
    var tk = tokenize(text, d);
    var toks = tk.tokens;
    var stmts = [];
    var n = toks.length;
    // next significant token index
    var nextSig = new Int32Array(n + 1);
    nextSig[n] = -1;
    for (var x = n - 1; x >= 0; x--) nextSig[x] = (isSig(toks[x]) && toks[x].t !== 'delim') ? x : nextSig[x + 1];
    // index of the next Oracle slash delimiter
    var nextSlash = new Int32Array(n + 1);
    nextSlash[n] = -1;
    for (var y = n - 1; y >= 0; y--) nextSlash[y] = (toks[y].t === 'delim' && toks[y].slash) ? y : nextSlash[y + 1];

    var start = 0, depth = 0, block = 0, words = [], mode = null, endSeen = false, sigSeen = false;
    function close(endIdx, termIdx) {
      if (sigSeen) {
        stmts.push({ s: start, e: endIdx, term: termIdx });
      } else if (stmts.length && endIdx > start) {
        // trailing whitespace/comments only: attach to previous statement range
        stmts[stmts.length - 1].e = endIdx;
      }
      start = endIdx; depth = 0; block = 0; words = []; mode = null; endSeen = false; sigSeen = false;
    }
    for (var i = 0; i < n; i++) {
      var t = toks[i];
      if (t.t === 'delim') {
        if (t.directive) { close(i, -1); start = i + 1; continue; }
        if (t.go || t.term || t.slash) {
          if (t.slash && !sigSeen) { start = i + 1; continue; }
          close(i + 1, i); continue;
        }
        continue;
      }
      if (!isSig(t)) continue;
      sigSeen = true;
      var u = upper(t);
      if (words.length < 10 && u) words.push(u);
      if (u && words.length <= 10 && mode !== 'plsql' && mode !== 'tsqlRoutine') mode = detectMode(words, d);
      if (t.v === '(') depth++;
      else if (t.v === ')') depth = Math.max(0, depth - 1);
      else if (u === 'BEGIN') {
        var ns = nextSig[i + 1];
        var nu = ns >= 0 ? toks[ns] : null;
        if (!(nu && (nu.v === ';' || BEGIN_NOT_BLOCK[upper(nu)])) && nu) block++;
      } else if (u === 'CASE') block++;
      else if (u === 'END') {
        var ns2 = nextSig[i + 1];
        var nu2 = ns2 >= 0 ? upper(toks[ns2]) : '';
        if (!END_NO_POP[nu2]) { block = Math.max(0, block - 1); if (block === 0) endSeen = true; }
      } else if (t.v === ';' && t.t === 'punc' && !t.inner) {
        if (mode === 'tsqlRoutine') continue;
        if (mode === 'plsql') {
          if (nextSlash[i] >= 0) continue;
          if (block === 0 && endSeen) close(i + 1, i);
          continue;
        }
        if (depth === 0 && block === 0) close(i + 1, i);
      }
    }
    if (start < n) close(n, -1);
    // annotate
    stmts.forEach(function (st, idx) {
      st.i = idx;
      var fs = -1, ls = -1;
      for (var k = st.s; k < st.e; k++) {
        var tk2 = toks[k];
        if (k === st.term || tk2.t === 'delim') continue;
        if (isSig(tk2)) { if (fs < 0) fs = k; ls = k; }
      }
      // trailing semicolons inside range (when term is a GO or /)
      while (ls > fs && toks[ls].v === ';' && toks[ls].t === 'punc' && !toks[ls].inner) {
        st.extraSemi = true;
        var k3 = ls - 1;
        while (k3 > fs && !isSig(toks[k3])) k3--;
        ls = k3;
      }
      st.fs = fs; st.ls = ls;
      st.line = fs >= 0 ? toks[fs].l : toks[st.s] ? toks[st.s].l : 1;
      st.endLine = ls >= 0 ? toks[ls].el : st.line;
      st.hasTerm = st.term >= 0 && toks[st.term].v === ';' || !!st.extraSemi;
      st.text = fs >= 0 ? text.slice(toks[fs].s, toks[ls].e) : '';
      st.errors = tk.errors.filter(function (e) { return fs >= 0 && e.offset >= toks[st.s].s && e.offset < (toks[st.e - 1] || toks[n - 1]).e; });
      describeStatement(st, toks, d);
    });
    return { tokens: toks, statements: stmts, errors: tk.errors, text: text };
  }

  function detectMode(w, d) {
    var fam = d.family;
    var i = 0;
    if (w[0] === 'CREATE' || w[0] === 'ALTER') {
      i = 1;
      while (i < w.length && CREATE_MODIFIERS[w[i]]) i++;
      var obj = w[i];
      if (fam === 'oracle' && ROUTINE_OBJ[obj]) return 'plsql';
      if (fam === 'tsql' && (ROUTINE_OBJ[obj] || obj === 'VIEW')) return 'tsqlRoutine';
      return 'normal';
    }
    if (fam === 'oracle' && (w[0] === 'DECLARE' || w[0] === 'BEGIN')) return 'plsql';
    return 'normal';
  }

  var KIND_GROUP = { query: 'query', dml: 'query', view: 'view', table: 'ddl', alter: 'ddl', index: 'ddl', drop: 'ddl', truncate: 'ddl',
    grant: 'ddl', sequence: 'ddl', ddl: 'ddl', comment: 'ddl', procedure: 'routine', function: 'routine', trigger: 'routine', package: 'routine',
    block: 'routine', call: 'query', other: 'other', txn: 'other', set: 'other', use: 'other' };

  function describeStatement(st, toks, d) {
    var sig = [];
    for (var k = st.fs; k >= 0 && k <= st.ls && sig.length < 40; k++) if (isSig(toks[k]) && toks[k].t !== 'delim') sig.push(toks[k]);
    var w = sig.map(function (t) { return t.t === 'word' ? t.v.toUpperCase() : t.v; });
    var kind = 'other', name = '', nameAt = -1;
    var f = w[0] || '';
    if (f === 'WITH' || f === 'SELECT' || f === 'VALUES' || f === '(' || f === 'TABLE' || f === 'FROM') kind = 'query';
    else if (f === 'INSERT' || f === 'UPDATE' || f === 'DELETE' || f === 'MERGE' || f === 'UPSERT' || f === 'REPLACE') {
      kind = 'dml';
      var p = w.indexOf('INTO'); if (f === 'UPDATE') p = 0; if (f === 'DELETE') p = w.indexOf('FROM'); if (p < 0) p = 0;
      nameAt = p + 1;
    } else if (f === 'CREATE' || (f === 'ALTER' && /^(PROCEDURE|PROC|FUNCTION|TRIGGER|VIEW|PACKAGE)$/.test(w[1] || ''))) {
      var i = 1;
      while (i < w.length && CREATE_MODIFIERS[w[i]] && !(w[i] === 'SET' && false)) {
        if ((w[i] === 'DEFINER' || w[i] === 'ALGORITHM') && w[i + 1] === '=') { i += 3; while (i < w.length && (w[i] === '@' || sig[i].t === 'qid' || sig[i].t === 'str' || sig[i].t === 'var') && !/^(VIEW|PROCEDURE|FUNCTION|TRIGGER)$/.test(w[i])) i++; continue; }
        i++;
      }
      var obj = w[i] || '';
      if (obj === 'PACKAGE' && w[i + 1] === 'BODY') i++;
      if (obj === 'TYPE' && w[i + 1] === 'BODY') i++;
      kind = { TABLE: 'table', VIEW: 'view', INDEX: 'index', PROCEDURE: 'procedure', PROC: 'procedure', FUNCTION: 'function',
        TRIGGER: 'trigger', PACKAGE: 'package', SEQUENCE: 'sequence', TYPE: 'package' }[obj] || 'ddl';
      nameAt = i + 1;
      if (w[nameAt] === 'IF') nameAt += (w[nameAt + 1] === 'NOT' ? 3 : 2);
    } else if (f === 'ALTER') { kind = w[1] === 'TABLE' ? 'alter' : 'ddl'; nameAt = 2; if (w[2] === 'IF') nameAt = 4; if (w[2] === 'ONLY') nameAt = 3; }
    else if (f === 'DROP') { kind = 'drop'; nameAt = 2; if (w[2] === 'IF') nameAt = 4; }
    else if (f === 'TRUNCATE') { kind = 'truncate'; nameAt = w[1] === 'TABLE' ? 2 : 1; }
    else if (f === 'GRANT' || f === 'REVOKE' || f === 'DENY') { kind = 'grant'; var on = w.indexOf('ON'); nameAt = on >= 0 ? on + 1 : -1; if (w[nameAt] === 'TABLE' || w[nameAt] === 'SCHEMA' || w[nameAt] === 'FUNCTION' || w[nameAt] === 'PROCEDURE') nameAt++; }
    else if (f === 'DECLARE' || f === 'BEGIN' || f === 'DO' || (f === 'EXECUTE' && w[1] === 'IMMEDIATE')) kind = (f === 'BEGIN' && (w[1] === 'TRANSACTION' || w[1] === 'TRAN' || w[1] === ';' || !w[1])) ? 'txn' : 'block';
    else if (f === 'CALL' || f === 'EXEC' || f === 'EXECUTE' || f === 'PERFORM') { kind = 'call'; nameAt = 1; }
    else if (f === 'COMMIT' || f === 'ROLLBACK' || f === 'SAVEPOINT' || f === 'START') kind = 'txn';
    else if (f === 'SET') kind = 'set';
    else if (f === 'COMMENT') { kind = 'comment'; nameAt = w.indexOf('ON') + 2; }
    else if (f === 'USE') kind = 'use';
    if (nameAt >= 0 && sig[nameAt]) {
      var parts = [], q = nameAt;
      while (q < sig.length) {
        var tk = sig[q];
        if (tk.t === 'word' || tk.t === 'qid' || tk.t === 'var') {
          parts.push(identKey(tk, d, true).replace(/^I:/, ''));
          if (sig[q + 1] && sig[q + 1].v === '.') { q += 2; continue; }
        }
        break;
      }
      name = parts.join('.');
    }
    if (kind === 'grant') {
      var to = w.indexOf(w[0] === 'REVOKE' ? 'FROM' : 'TO');
      name = name + '>' + (to >= 0 && sig[to + 1] ? sig[to + 1].v.toLowerCase() : '') + '|' + w.slice(0, w.indexOf('ON') > 0 ? w.indexOf('ON') : 3).join(' ');
    }
    st.kind = kind;
    st.group = KIND_GROUP[kind] || 'other';
    st.name = name;
    st.label = (kind === 'query' ? 'Query' : kind.charAt(0).toUpperCase() + kind.slice(1)) + (name ? ' ' + name.split('|')[0] : '');
  }

  // Identifier canonical key. tpos = table/alias position (case sensitive in some dialects).
  function identKey(tok, d, tpos, settings) {
    settings = settings || {};
    var L = d.lex;
    if (tok.t === 'qid') return 'I:' + tok.name;
    if (tok.t === 'var') return 'V:' + ((d.family === 'tsql' && settings.tsqlCollation !== 'CS') || d.family === 'mysql' ? tok.v.toLowerCase() : tok.v);
    var v = tok.v;
    switch (L.fold) {
      case 'upper': return 'I:' + v.toUpperCase();
      case 'lower': return 'I:' + v.toLowerCase();
      case 'ci': return 'I:' + v.toLowerCase();
      case 'collation': return 'I:' + (settings.tsqlCollation === 'CS' ? v : v.toLowerCase());
      case 'mysql': return 'I:' + (tpos && !(settings.mysqlLowerCaseTableNames > 0) ? v : v.toLowerCase());
      case 'bigquery': return 'I:' + (tpos && !settings.bigqueryCaseInsensitive ? v : v.toLowerCase());
      default: return 'I:' + v;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Canonicalisation                                                    */
  /* ------------------------------------------------------------------ */
  var CLAUSE_KW = { SELECT: 'select', FROM: 'from', WHERE: 'where', GROUP: 'group', HAVING: 'having', ORDER: 'order', LIMIT: 'limit',
    OFFSET: 'limit', FETCH: 'limit', QUALIFY: 'qualify', WINDOW: 'window', ON: 'on', USING: 'on', UNION: 'setop', INTERSECT: 'setop',
    EXCEPT: 'setop', MINUS: 'setop', SET: 'set', VALUES: 'values', INTO: 'into', RETURNING: 'returning', WITH: 'with', CONNECT: 'connect',
    LEFT: 'join', RIGHT: 'join', FULL: 'join', CROSS: 'join', INNER: 'join', NATURAL: 'join', JOIN: 'join', APPLY: 'join', PARTITION: 'partition' };
  var TABLE_INTRO = set('FROM JOIN INTO UPDATE TABLE REFERENCES VIEW TRUNCATE');
  var SUBQ_OWNERS = set('IN EXISTS ANY ALL SOME AS LATERAL FROM JOIN');
  var CAST_OWNERS = set('CAST TRY_CAST SAFE_CAST CONVERT TRY_CONVERT');
  var HEADER_OPTS = set('LANGUAGE AS IS BEGIN IMMUTABLE STABLE VOLATILE DETERMINISTIC SECURITY AUTHID WITH COMMENT EXECUTE NOT ' +
    'CALLED STRICT PARALLEL PIPELINED RESULT_CACHE CONTAINS READS MODIFIES NO SQL COST LEAKPROOF RETURNS SET');
  var STMT_START = set('SELECT SET IF WHILE INSERT UPDATE DELETE MERGE EXEC EXECUTE RETURN BEGIN OPEN FETCH CLOSE CALL PRINT RAISERROR THROW ' +
    'FOR LOOP COMMIT ROLLBACK WITH TRUNCATE CREATE DROP ALTER');
  var DECLARE_UNTIL_BEGIN = { postgres: true, oracle: true, snowflake: true };
  var BOOL_PREV = set('WHERE AND OR ON HAVING WHEN QUALIFY IF WHILE ELSIF ELSEIF UNTIL');
  var BOOL_NEXT = set('AND OR THEN LOOP DO BEGIN GROUP ORDER HAVING LIMIT UNION INTERSECT EXCEPT MINUS WINDOW QUALIFY OFFSET FETCH ' +
    'RETURNING WHERE LEFT RIGHT FULL CROSS INNER JOIN NATURAL FOR CONNECT START ELSE END WHEN');
  var ATOM_PREV_K = set('WHERE AND OR NOT ON HAVING WHEN THEN ELSE BETWEEN LIKE ILIKE RETURN IS');
  var SAFE_LANG = /^(sql|plpgsql|plsql|sqlscript|snowflake|tsql|edbspl)$/i;

  function collapse(s) { return s.replace(/\s+/g, ' ').trim(); }

  function ctypeOf(k) { return k.charAt(0); }

  // Collect the raw token list for a statement, expanding dollar-quoted routine bodies.
  function statementTokens(side, st, d) {
    var toks = side.tokens, out = [], comments = [];
    if (st.fs < 0) return { list: out, comments: comments, lang: null, opaque: null };
    var lang = null;
    for (var a = st.fs; a <= st.ls; a++) {
      if (toks[a].t === 'word' && toks[a].v.toUpperCase() === 'LANGUAGE') {
        for (var b = a + 1; b <= st.ls; b++) if (isSig(toks[b])) { lang = toks[b].t === 'str' ? toks[b].v.replace(/^'|'$/g, '') : toks[b].v; break; }
        break;
      }
    }
    var routine = st.group === 'routine' || st.kind === 'call';
    var expand = routine && (!lang || SAFE_LANG.test(lang));
    var opaque = null;
    for (var i = st.s; i < st.e; i++) {
      var t = toks[i];
      if (i < st.fs || i > st.ls) { if (t.t === 'lc' || t.t === 'bc') comments.push(t); continue; }
      if (t.t === 'ws' || t.t === 'delim') continue;
      if (t.t === 'lc' || t.t === 'bc') { comments.push(t); continue; }
      if (t.t === 'dollar' && routine) {
        if (expand) {
          var sub = tokenize(t.body, d, { offset: t.bodyOffset, line: t.bodyLine || t.l });
          out.push({ t: 'dopen', v: t.tag, s: t.s, e: t.s + t.tag.length, l: t.l, el: t.l });
          sub.tokens.forEach(function (x) {
            if (x.t === 'ws' || x.t === 'delim') return;
            if (x.t === 'lc' || x.t === 'bc') { comments.push(x); return; }
            out.push(x);
          });
          if (sub.errors.length) st.errors = (st.errors || []).concat(sub.errors);
          out.push({ t: 'dclose', v: t.tag, s: t.e - t.tag.length, e: t.e, l: t.el, el: t.el });
          continue;
        } else {
          opaque = lang || 'unknown';
        }
      }
      out.push(t);
    }
    return { list: out, comments: comments, lang: lang, opaque: opaque };
  }

  /*
   * canon(): turns a statement into canonical tokens. Each canonical token:
   *   k   key used for equality (type prefix + folded value)
   *   w   upper case word (for rule matching)
   *   cl  clause, fn innermost paren owner, fns all owners, reg routine region
   *   tok original token (offsets and lines), q quoted identifier flag
   */
  function canon(side, st, d, settings) {
    settings = settings || {};
    var L = d.lex;
    var raw = statementTokens(side, st, d);
    var src = raw.list;
    var out = [];
    var events = [];
    var frames = [{ owner: '', clause: st.group === 'routine' ? 'body' : '', sub: true, restore: 0, rclause: '' }];
    var tstate = 0;
    var routine = st.group === 'routine' && st.kind !== 'block';
    var reg = routine ? 'header' : (st.kind === 'block' ? 'body' : '');
    var nameSeen = false, paramsDepth = -1, headerParamsDone = false, declEndsAtBegin = !!DECLARE_UNTIL_BEGIN[d.family];
    var tsqlParams = routine && d.family === 'tsql' && (st.kind === 'procedure' || st.kind === 'function');
    var bodyStarted = !routine; var sawReturns = false;
    var prevU = '', prev2U = '';
    for (var i = 0; i < src.length; i++) {
      var t = src[i];
      var nx = src[i + 1];
      var fr = frames[frames.length - 1];
      var U = t.t === 'word' ? t.v.toUpperCase() : '';
      var ct = { k: '', v: t.v, w: '', tok: t, cl: fr.clause, fn: fr.owner, fns: '', reg: reg, depth: frames.length - 1 };
      var isIdent = t.t === 'qid' || (t.t === 'word' && !KEYWORDS[U]);
      // ---- table position state machine (for case sensitive table names) ----
      var tpos = false;
      if (isIdent) {
        var dot = nx && nx.v === '.';
        if (tstate === 1) { tpos = true; tstate = dot ? 1 : ((nx && nx.v === '(') ? 0 : 2); }
        else if (tstate === 2) { tpos = true; ct.talias = true; tstate = 0; }
        else if (dot) tpos = true;
      } else if (U === 'AS' && tstate === 2) { /* keep */ }
      else if (t.v === '.' && tstate === 1) { /* keep */ }
      else if (TABLE_INTRO[U] && !(U === 'FROM' && prevU === 'DISTINCT')) { tstate = (fr.owner && !fr.sub) ? 0 : 1; }
      else if (JOIN_W[U] && U !== 'JOIN') { /* LEFT etc before JOIN */ }
      else if (t.v === ',' && (fr.clause === 'from' || fr.clause === 'join')) tstate = 1;
      else if (!(t.v === ')' && fr.sub && frames.length > 1 && (frames[frames.length - 2].clause === 'from' || frames[frames.length - 2].clause === 'join'))) tstate = 0;
      ct.tpos = tpos;
      // ---- key ----
      switch (t.t) {
        case 'word':
          if (tpos && isIdent) { ct.k = identKey(t, d, true, settings); ct.w = t.v.toUpperCase(); }
          else if (KEYWORDS[U]) { ct.k = 'K:' + U; ct.w = U; }
          else if (nx && nx.v === '(' && !tpos) { ct.k = 'F:' + U; ct.w = U; }
          else { ct.k = identKey(t, d, false, settings); ct.w = U; }
          break;
        case 'qid': ct.k = identKey(t, d, tpos, settings); ct.w = t.name.toUpperCase(); ct.q = true; break;
        case 'str': ct.k = 'S:' + (t.pre || '') + t.v.slice((t.pre || '').length); break;
        case 'dollar': ct.k = 'S:$' + t.body; break;
        case 'dopen': case 'dclose': ct.k = 'P:$$'; ct.v = '$$'; break;
        case 'num': ct.k = 'N:' + t.v.toLowerCase(); break;
        case 'op':
          if (t.v === '!=' || t.v === '^=') { ct.k = 'O:<>'; events.push({ rule: 'C_OPERATOR_SYNONYM', tok: t }); }
          else ct.k = 'O:' + t.v;
          break;
        case 'punc': ct.k = 'P:' + t.v; break;
        case 'param': ct.k = 'V:' + t.v; break;
        case 'var': ct.k = identKey(t, d, false, settings); break;
        case 'hint': ct.k = 'H:' + collapse(t.v.replace(/^--\+|^\/\*\+|\*\/$/g, '')).toUpperCase(); break;
        case 'exec': ct.k = 'X:' + collapse(t.v); break;
        default: ct.k = '?:' + t.v;
      }
      // ---- routine regions ----
      if (routine) {
        var top = frames.length === 1;
        if (!bodyStarted) {
          if (t.t === 'dopen') { bodyStarted = true; reg = 'body'; }
          else if (top && (U === 'AS' || U === 'IS') && prevU !== 'EXECUTE' && !(U === 'AS' && st.kind === 'trigger' && false)) {
            bodyStarted = true;
            reg = d.family === 'oracle' ? 'declare' : 'body';
          } else if (top && U === 'BEGIN') { bodyStarted = true; reg = 'body'; }
          else if (top && st.kind === 'trigger' && (U === 'EXECUTE' || (d.family === 'mysql' && (prevU === 'ROW' && prev2U === 'EACH') && U !== 'BEGIN' && U !== 'FOLLOWS' && U !== 'PRECEDES'))) { bodyStarted = true; reg = 'body'; }
          else if (top && U === 'RETURN' && sawReturns) { bodyStarted = true; reg = 'body'; }
          else if (top && (U === 'RETURNS' || U === 'RETURN')) { reg = 'returns'; if (U === 'RETURNS') sawReturns = true; }
          else if (top && reg === 'returns' && HEADER_OPTS[U] && U !== 'RETURNS') reg = 'header';
          else if (top && reg === 'params' && tsqlParams && (U === 'WITH' || U === 'AS')) reg = 'header';
          else if (!headerParamsDone && top && t.v === '(' && nameSeen && reg === 'header') { reg = 'params'; paramsDepth = 1; }
          else if (!headerParamsDone && top && tsqlParams && nameSeen && reg === 'header' && t.t === 'var') { reg = 'params'; headerParamsDone = true; }
          if (!nameSeen && isIdent && st.name) nameSeen = true;
        } else {
          if (reg === 'declare' && U === 'BEGIN') reg = 'body';
          else if (U === 'DECLARE') reg = 'declare';
          else if (reg === 'declare' && !declEndsAtBegin && (t.v === ';' || (STMT_START[U] && U !== 'SET'))) reg = 'body';
        }
        ct.reg = (reg === 'params' && t.v === '(' && paramsDepth === 1 && frames.length === 1) ? 'params' : reg;
      }
      // ---- clause tracking ----
      var applies = fr.sub || !fr.owner;
      if (t.t === 'word' && CLAUSE_KW[U] && applies && !(nx && nx.v === '(' && (U === 'LEFT' || U === 'RIGHT' || U === 'VALUES')) &&
          !(U === 'FROM' && prevU === 'DISTINCT') && !(U === 'SET' && st.kind !== 'dml' && fr.clause !== 'set' && prevU !== 'UPDATE' && !/^(UPDATE|MATCHED)$/.test(prevU) && st.group !== 'routine') &&
          !(U === 'PARTITION' && fr.owner !== 'OVER') && !(U === 'ON' && st.kind !== 'query' && st.kind !== 'dml' && st.kind !== 'view' && st.group !== 'routine')) {
        fr.clause = CLAUSE_KW[U];
        ct.cl = fr.clause;
      }
      if (U === 'TOP' && fr.clause === 'select') { fr.rclause = 'select'; fr.clause = 'limit'; ct.cl = 'limit'; fr.restore = (nx && nx.v === '(') ? 1 : 2; }
      else if (fr.restore > 0 && t.v !== '(') { fr.restore--; if (fr.restore === 0 && !(nx && nx.t === 'word' && /^(PERCENT|WITH|TIES)$/i.test(nx.v))) fr.clause = fr.rclause; else if (fr.restore === 0) fr.restore = 1; }
      // ---- frames ----
      if (t.v === '(' && t.t === 'punc') {
        var pk = out.length ? out[out.length - 1] : null;
        var owner = '';
        if (pk) {
          var pt = ctypeOf(pk.k);
          if (pt === 'F' || pt === 'K') owner = pk.w;
          else if (pt === 'I') owner = 'I';
        }
        var nU = nx && nx.t === 'word' ? nx.v.toUpperCase() : '';
        var sub = nU === 'SELECT' || nU === 'WITH' || (nU === 'VALUES' && owner !== 'VALUES');
        out.push(ct);
        ct.fns = frames.map(function (f) { return f.owner; }).join('>');
        frames.push({ owner: owner, clause: fr.clause, sub: sub, restore: 0, rclause: '' });
        prev2U = prevU; prevU = U;
        continue;
      }
      if (t.v === ')' && t.t === 'punc' && frames.length > 1) {
        frames.pop();
        var parent = frames[frames.length - 1];
        ct.cl = parent.clause; ct.fn = parent.owner;
        if (routine && reg === 'params' && frames.length === 1) { reg = 'header'; headerParamsDone = true; ct.reg = 'params'; }
        if (fr.sub && (parent.clause === 'from' || parent.clause === 'join')) tstate = 2;
      }
      ct.fns = frames.map(function (f) { return f.owner; }).join('>');
      out.push(ct);
      prev2U = prevU; prevU = U || (t.t === 'punc' ? t.v : '');
    }
    markSelectItems(out);
    var arr = dropCosmetic(out, events, d);
    arr = removeParens(arr, events);
    var comments = raw.comments.map(function (c) {
      var inert = !L.hints && /^\/\*\+/.test(c.v);
      return { v: collapse(c.v), tok: c, inert: inert };
    });
    return { arr: arr, all: out, events: events, comments: comments, lang: raw.lang, opaque: raw.opaque };
  }

  // Mark select list items: aliases (output names) and item boundaries.
  var SELECT_END = set('FROM WHERE GROUP HAVING ORDER LIMIT UNION INTERSECT EXCEPT MINUS INTO QUALIFY WINDOW OFFSET FETCH FOR');
  function selectItems(arr, si) {
    // returns [{s, e}] item ranges (exclusive e) for the select starting at index si (K:SELECT)
    var d0 = arr[si].depth;
    var items = [], s = si + 1, i = si + 1;
    while (i < arr.length && arr[i].depth >= d0) {
      var a = arr[i];
      if (a.depth === d0) {
        if (a.k === 'P:)') break;
        if (ctypeOf(a.k) === 'K' && SELECT_END[a.w]) break;
        if (a.k === 'P:,') { items.push({ s: s, e: i }); s = i + 1; }
        if (a.k === 'P:;') break;
      }
      i++;
    }
    if (i > s) items.push({ s: s, e: i });
    // skip DISTINCT / ALL / TOP n in the first item
    if (items.length) {
      var f = items[0];
      while (f.s < f.e && /^K:(DISTINCT|ALL|TOP|PERCENT|TIES|WITH)$/.test(arr[f.s].k)) {
        f.s++;
        if (arr[f.s - 1].k === 'K:TOP' && f.s < f.e) {
          if (arr[f.s].k === 'P:(') { var dd = arr[f.s].depth; f.s++; while (f.s < f.e && !(arr[f.s].k === 'P:)' && arr[f.s].depth === dd)) f.s++; f.s++; }
          else f.s++;
        }
        if (arr[f.s - 1] && arr[f.s - 1].k === 'K:DISTINCT' && arr[f.s] && arr[f.s].k === 'K:ON' && arr[f.s + 1] && arr[f.s + 1].k === 'P:(') {
          var d2 = arr[f.s + 1].depth; f.s += 2; while (f.s < f.e && !(arr[f.s].k === 'P:)' && arr[f.s].depth === d2)) f.s++; f.s++;
        }
      }
    }
    return { items: items, end: i };
  }
  function markSelectItems(arr) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].k !== 'K:SELECT') continue;
      var r = selectItems(arr, i);
      r.items.forEach(function (it) {
        var n = it.e - it.s;
        if (n < 2) return;
        var last = arr[it.e - 1], before = arr[it.e - 2];
        if (ctypeOf(last.k) !== 'I' || before.k === 'P:.') return;
        var bt = ctypeOf(before.k);
        if (before.k === 'K:AS' || bt === 'I' || bt === 'S' || bt === 'N' || before.k === 'P:)' || before.k === 'K:NULL' || bt === 'V') {
          last.alias = true;
          if (before.k === 'K:AS') before.aliasAs = true;
        }
      });
    }
  }

  function dropCosmetic(out, events, d) {
    var arr = [];
    for (var i = 0; i < out.length; i++) {
      var c = out[i], nx = out[i + 1], pv = arr[arr.length - 1];
      if (c.k === 'K:INNER' && nx && nx.k === 'K:JOIN') { events.push({ rule: 'C_JOIN_SYNONYM', tok: c.tok }); continue; }
      if (c.k === 'K:OUTER' && nx && nx.k === 'K:JOIN' && pv && /^K:(LEFT|RIGHT|FULL)$/.test(pv.k)) { events.push({ rule: 'C_JOIN_SYNONYM', tok: c.tok }); continue; }
      if (c.k === 'K:ASC') { events.push({ rule: 'C_DEFAULT_ASC', tok: c.tok }); continue; }
      if (c.k === 'K:AS' && nx && pv) {
        var nt = ctypeOf(nx.k), pt = ctypeOf(pv.k);
        var aliasCtx = c.aliasAs || ((c.cl === 'from' || c.cl === 'join') && nx.talias);
        if (aliasCtx && nt === 'I' && !CAST_OWNERS[c.fn] && (pt === 'I' || pt === 'S' || pt === 'N' || pt === 'V' || pv.k === 'P:)' || pv.k === 'K:NULL') &&
            !(out[i + 2] && out[i + 2].k === 'P:(') && c.reg !== 'header' && c.reg !== 'params') {
          events.push({ rule: 'C_ALIAS_AS', tok: c.tok });
          continue;
        }
      }
      arr.push(c);
    }
    return arr;
  }

  function matchParens(arr) {
    var m = new Int32Array(arr.length).fill(-1), st = [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].k === 'P:(') st.push(i);
      else if (arr[i].k === 'P:)' && st.length) { var o = st.pop(); m[o] = i; m[i] = o; }
    }
    return m;
  }
  function topLevel(arr, s, e, m) {
    // scan [s,e) skipping nested parens; returns info about top level tokens
    var info = { comma: false, or: false, and: false, first: arr[s] };
    var between = 0;
    for (var i = s; i < e; i++) {
      var a = arr[i];
      if (a.k === 'P:(' && m[i] > i) { i = m[i]; continue; }
      if (a.k === 'P:,') info.comma = true;
      else if (a.k === 'K:OR' || a.k === 'O:||' && false) info.or = true;
      else if (a.k === 'K:BETWEEN') between++;
      else if (a.k === 'K:AND') { if (between > 0) between--; else info.and = true; }
    }
    return info;
  }
  function isAtomRange(arr, s, e) {
    if (e - s === 1) { var t = ctypeOf(arr[s].k); return t === 'I' || t === 'N' || t === 'S' || t === 'V' || /^K:(NULL|TRUE|FALSE)$/.test(arr[s].k); }
    if ((e - s) % 2 === 0) return false;
    for (var i = s; i < e; i++) {
      if ((i - s) % 2 === 0) { if (ctypeOf(arr[i].k) !== 'I') return false; }
      else if (arr[i].k !== 'P:.') return false;
    }
    return true;
  }
  function removeParens(arr, events) {
    for (var pass = 0; pass < 6; pass++) {
      var m = matchParens(arr), drop = new Uint8Array(arr.length), changed = false;
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].k !== 'P:(' || m[i] < 0 || drop[i]) continue;
        var j = m[i];
        if (j === i + 1) continue;
        var pv = i > 0 ? arr[i - 1] : null, nx = j + 1 < arr.length ? arr[j + 1] : null;
        if (pv && drop[i - 1]) continue;
        var ok = false;
        // A: parenthesised atom in an expression position
        if (isAtomRange(arr, i + 1, j) && pv && (ctypeOf(pv.k) === 'O' && pv.k !== 'O:::' || (ctypeOf(pv.k) === 'K' && ATOM_PREV_K[pv.w]) ||
            (pv.k === 'P:,' && arr[i].fn && arr[i].fn !== 'I' && arr[i].fn !== 'VALUES' && arr[i].fn !== 'IN' && ctypeOf('F:') === 'F' && !KEYWORDS[arr[i].fn])) &&
            !(nx && (nx.k === 'P:(' || nx.k === 'P:.' || nx.k === 'P:['))) ok = true;
        // B: double parentheses ((x)) where x is not a row (no top level comma)
        if (!ok && arr[i + 1].k === 'P:(' && m[i + 1] === j - 1) {
          var inn = topLevel(arr, i + 2, j - 1, m);
          if (!inn.comma && j - 1 > i + 2) { drop[i + 1] = 1; drop[j - 1] = 1; changed = true; events.push({ rule: 'C_PARENS', tok: arr[i + 1].tok }); continue; }
        }
        // C: boolean group whose removal cannot change precedence
        if (!ok && pv && ctypeOf(pv.k) === 'K' && BOOL_PREV[pv.w] && arr[i].reg !== 'header' &&
            (!nx || nx.k === 'P:)' || nx.k === 'P:;' || nx.k === 'P:,' || (ctypeOf(nx.k) === 'K' && BOOL_NEXT[nx.w]))) {
          var info = topLevel(arr, i + 1, j, m);
          var first = arr[i + 1];
          if (!info.comma && !/^K:(SELECT|WITH|VALUES)$/.test(first.k)) {
            var prevAnd = pv.k === 'K:AND', nextAnd = nx && nx.k === 'K:AND';
            if (!info.or || (!prevAnd && !nextAnd)) ok = true;
          }
        }
        if (ok) { drop[i] = 1; drop[j] = 1; changed = true; events.push({ rule: 'C_PARENS', tok: arr[i].tok }); }
      }
      if (!changed) break;
      var next = [];
      for (var k = 0; k < arr.length; k++) if (!drop[k]) next.push(arr[k]);
      arr = next;
    }
    return arr;
  }

  /* ------------------------------------------------------------------ */
  /* Diff algorithms: Myers O(ND) with patience and histogram fallback   */
  /* ------------------------------------------------------------------ */
  var MYERS_MAX_D = 1200;

  function intern(a, b) {
    var map = new Map(), A = new Int32Array(a.length), B = new Int32Array(b.length), id = 0;
    for (var i = 0; i < a.length; i++) { var v = map.get(a[i]); if (v === undefined) { v = id++; map.set(a[i], v); } A[i] = v; }
    for (var j = 0; j < b.length; j++) { var w = map.get(b[j]); if (w === undefined) { w = id++; map.set(b[j], w); } B[j] = w; }
    return { A: A, B: B };
  }

  // Returns false when the edit distance exceeds maxD (caller falls back).
  function myers(A, B, aLo, aHi, bLo, bHi, maxD, out) {
    var N = aHi - aLo, M = bHi - bLo;
    if (N === 0 || M === 0) return true;
    var MAX = N + M, off = MAX + 1;
    var v = new Int32Array(2 * MAX + 3);
    var trace = [];
    var limit = Math.min(MAX, maxD);
    for (var d = 0; d <= limit; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2));
      for (var k = -d; k <= d; k += 2) {
        var x;
        if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
        else x = v[off + k - 1] + 1;
        var y = x - k;
        while (x < N && y < M && A[aLo + x] === B[bLo + y]) { x++; y++; }
        v[off + k] = x;
        if (x >= N && y >= M) {
          // backtrack
          var res = [];
          var cx = N, cy = M;
          for (var dd = d; dd > 0; dd--) {
            var vp = trace[dd];
            var base = dd + 1; // index of k=0 in vp
            var kk = cx - cy;
            var pk;
            if (kk === -dd || (kk !== dd && vp[base + kk - 1] < vp[base + kk + 1])) pk = kk + 1; else pk = kk - 1;
            var px = vp[base + pk], py = px - pk;
            while (cx > px && cy > py) { cx--; cy--; res.push(aLo + cx, bLo + cy); }
            cx = px; cy = py;
          }
          while (cx > 0 && cy > 0) { cx--; cy--; res.push(aLo + cx, bLo + cy); }
          for (var r = res.length - 2; r >= 0; r -= 2) out.push(res[r], res[r + 1]);
          return true;
        }
      }
    }
    return false;
  }

  // Patience / histogram style fallback: anchor on rare common elements, recurse.
  function anchored(A, B, aLo, aHi, bLo, bHi, out, depth, stats) {
    while (aLo < aHi && bLo < bHi && A[aLo] === B[bLo]) { out.push(aLo, bLo); aLo++; bLo++; }
    var tail = [];
    while (aHi > aLo && bHi > bLo && A[aHi - 1] === B[bHi - 1]) { aHi--; bHi--; tail.push(aHi, bHi); }
    if (aLo < aHi && bLo < bHi) {
      var N = aHi - aLo, M = bHi - bLo;
      if (N * M <= 4000000 || depth > 60) {
        var tmp = [];
        if (myers(A, B, aLo, aHi, bLo, bHi, depth > 60 ? 4000 : MYERS_MAX_D, tmp)) { for (var q = 0; q < tmp.length; q++) out.push(tmp[q]); }
        else if (depth > 60) { stats.replaced++; }
        else anchorSplit();
      } else anchorSplit();
    }
    for (var t = tail.length - 2; t >= 0; t -= 2) out.push(tail[t], tail[t + 1]);

    function anchorSplit() {
      stats.fallback++;
      var ca = new Map(), cb = new Map(), pa = new Map(), pb = new Map();
      for (var i = aLo; i < aHi; i++) { ca.set(A[i], (ca.get(A[i]) || 0) + 1); if (!pa.has(A[i])) pa.set(A[i], i); }
      for (var j = bLo; j < bHi; j++) { cb.set(B[j], (cb.get(B[j]) || 0) + 1); if (!pb.has(B[j])) pb.set(B[j], j); }
      // patience: unique in both, longest increasing subsequence on b index
      var cand = [];
      for (var i2 = aLo; i2 < aHi; i2++) { var e = A[i2]; if (ca.get(e) === 1 && cb.get(e) === 1) cand.push([i2, pb.get(e)]); }
      var anchors = lis(cand);
      if (!anchors.length) {
        // histogram: lowest occurrence common element
        var best = -1, bestC = Infinity;
        for (var i3 = aLo; i3 < aHi; i3++) {
          var e2 = A[i3]; if (!cb.has(e2)) continue;
          var c = ca.get(e2) + cb.get(e2);
          if (c < bestC) { bestC = c; best = i3; }
        }
        if (best < 0 || bestC > 128) { stats.replaced++; return; }
        anchors = [[best, pb.get(A[best])]];
      }
      var pa0 = aLo, pb0 = bLo;
      for (var z = 0; z < anchors.length; z++) {
        anchored(A, B, pa0, anchors[z][0], pb0, anchors[z][1], out, depth + 1, stats);
        out.push(anchors[z][0], anchors[z][1]);
        pa0 = anchors[z][0] + 1; pb0 = anchors[z][1] + 1;
      }
      anchored(A, B, pa0, aHi, pb0, bHi, out, depth + 1, stats);
    }
  }
  function lis(pairs) {
    // pairs sorted by first; LIS on second
    var tails = [], prevIdx = new Int32Array(pairs.length), tailIdx = [];
    for (var i = 0; i < pairs.length; i++) {
      var b = pairs[i][1], lo = 0, hi = tails.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (tails[mid] < b) lo = mid + 1; else hi = mid; }
      tails[lo] = b; tailIdx[lo] = i; prevIdx[i] = lo > 0 ? tailIdx[lo - 1] : -1;
    }
    var res = [], k = tails.length ? tailIdx[tails.length - 1] : -1;
    while (k >= 0) { res.push(pairs[k]); k = prevIdx[k]; }
    return res.reverse();
  }

  // Generic diff on arrays of strings. Returns {m: [ai, bi, ai, bi, ...], stats}
  function diffKeys(a, b) {
    var iv = intern(a, b), out = [], stats = { fallback: 0, replaced: 0 };
    anchored(iv.A, iv.B, 0, a.length, 0, b.length, out, 0, stats);
    return { m: out, stats: stats };
  }
  // Hunks from matches: [{aS, aE, bS, bE}]
  function hunks(m, na, nb, mergeGap) {
    var res = [], pa = 0, pb = 0;
    for (var i = 0; i <= m.length; i += 2) {
      var ai = i < m.length ? m[i] : na, bi = i < m.length ? m[i + 1] : nb;
      if (ai > pa || bi > pb) res.push({ aS: pa, aE: ai, bS: pb, bE: bi });
      pa = ai + 1; pb = bi + 1;
    }
    if (mergeGap) {
      var merged = [];
      res.forEach(function (h) {
        var l = merged[merged.length - 1];
        if (l && h.aS - l.aE <= mergeGap && h.bS - l.bE <= mergeGap && h.aS - l.aE === h.bS - l.bE) { l.aE = h.aE; l.bE = h.bE; }
        else merged.push({ aS: h.aS, aE: h.aE, bS: h.bS, bE: h.bE });
      });
      res = merged;
    }
    return res;
  }

  // Line diff for the side by side panes. Rows: {t: eq|del|ins|mod, a, b} (1 based lines or 0)
  function lineDiff(aLines, bLines) {
    var r = diffKeys(aLines, bLines), m = r.m;
    var rows = [], pa = 0, pb = 0;
    function gap(ae, be) {
      var nd = ae - pa, ni = be - pb, k = Math.min(nd, ni);
      for (var q = 0; q < k; q++) rows.push({ t: 'mod', a: pa + q + 1, b: pb + q + 1 });
      for (q = k; q < nd; q++) rows.push({ t: 'del', a: pa + q + 1, b: 0 });
      for (q = k; q < ni; q++) rows.push({ t: 'ins', a: 0, b: pb + q + 1 });
    }
    for (var i = 0; i < m.length; i += 2) {
      gap(m[i], m[i + 1]);
      rows.push({ t: 'eq', a: m[i] + 1, b: m[i + 1] + 1 });
      pa = m[i] + 1; pb = m[i + 1] + 1;
    }
    gap(aLines.length, bLines.length);
    return { rows: rows, stats: r.stats };
  }

  // Word level diff of two lines. Returns {a: [[s,e]], b: [[s,e]]} changed character ranges.
  var RE_WORDSPLIT = /[A-Za-z0-9_$#@À-￿]+|\s+|[^A-Za-z0-9_$#@\sÀ-￿]/g;
  function wordDiff(a, b) {
    var wa = a.match(RE_WORDSPLIT) || [], wb = b.match(RE_WORDSPLIT) || [];
    var r = diffKeys(wa, wb).m;
    var posA = [0], posB = [0];
    for (var i = 0; i < wa.length; i++) posA.push(posA[i] + wa[i].length);
    for (var j = 0; j < wb.length; j++) posB.push(posB[j] + wb[j].length);
    var ma = new Uint8Array(wa.length), mb = new Uint8Array(wb.length);
    for (var k = 0; k < r.length; k += 2) { ma[r[k]] = 1; mb[r[k + 1]] = 1; }
    function ranges(words, marks, pos) {
      var out = [], s = -1;
      for (var x = 0; x <= words.length; x++) {
        var changed = x < words.length && !marks[x];
        if (changed && s < 0) s = pos[x];
        if (!changed && s >= 0) { out.push([s, pos[x]]); s = -1; }
      }
      return out;
    }
    return { a: ranges(wa, ma, posA), b: ranges(wb, mb, posB) };
  }

  /* ------------------------------------------------------------------ */
  /* Reconcilers: provable reorders, alias renaming, structured DDL      */
  /* ------------------------------------------------------------------ */
  function redepth(arr) {
    var d = 0;
    for (var i = 0; i < arr.length; i++) {
      var k = arr[i].k;
      if (k === 'P:(') { arr[i].depth = d; d++; }
      else if (k === 'P:)') { arr[i].depth = d; d = Math.max(0, d - 1); }
      else arr[i].depth = d;
    }
    return arr;
  }
  function keysOf(arr, s, e) { var o = []; for (var i = s; i < e; i++) o.push(arr[i].k); return o.join('\u0001'); }
  var CLAUSE_STOP = set('GROUP ORDER HAVING LIMIT UNION INTERSECT EXCEPT MINUS WINDOW QUALIFY OFFSET FETCH RETURNING WHERE LEFT RIGHT ' +
    'FULL CROSS INNER JOIN NATURAL FOR CONNECT START THEN LOOP END WHEN ELSE INTO SELECT FROM SET VALUES ON USING PARTITION');
  // end of an expression starting at s (exclusive index), respecting parentheses
  function exprEnd(arr, s, m, stops) {
    stops = stops || CLAUSE_STOP;
    for (var i = s; i < arr.length; i++) {
      var a = arr[i];
      if (a.k === 'P:(' && m[i] > i) { i = m[i]; continue; }
      if (a.k === 'P:)' || a.k === 'P:;' || a.k === 'P:$$') return i;
      if (ctypeOf(a.k) === 'K' && stops[a.w]) return i;
      if (a.k === 'P:,' && stops !== LIST_STOP) return i;
    }
    return arr.length;
  }
  var LIST_STOP = set('HAVING ORDER LIMIT UNION INTERSECT EXCEPT MINUS WINDOW QUALIFY OFFSET FETCH RETURNING THEN LOOP END INTO FOR');
  function splitTop(arr, s, e, m, sepFn) {
    var parts = [], ps = s, between = 0;
    for (var i = s; i < e; i++) {
      var a = arr[i];
      if (a.k === 'P:(' && m[i] > i) { i = m[i]; continue; }
      if (a.k === 'K:BETWEEN') between++;
      if (sepFn(a)) {
        if (a.k === 'K:AND' && between > 0) { between--; continue; }
        parts.push({ s: ps, e: i, sep: a }); ps = i + 1;
      }
    }
    parts.push({ s: ps, e: e, sep: null });
    return parts;
  }
  function boolStruct(arr, s, e, m) {
    var ors = splitTop(arr, s, e, m, function (a) { return a.k === 'K:OR'; });
    return ors.map(function (o) {
      var ands = splitTop(arr, o.s, o.e, m, function (a) { return a.k === 'K:AND'; });
      ands.forEach(function (p) { p.key = keysOf(arr, p.s, p.e); });
      o.ands = ands;
      o.skey = ands.map(function (p) { return p.key; }).sort().join('\u0002');
      o.key = ands.map(function (p) { return p.key; }).join('\u0002');
      return o;
    });
  }
  function purity(arr, s, e) {
    for (var i = s; i < e; i++) {
      var a = arr[i], t = ctypeOf(a.k);
      var nxp = arr[i + 1] && arr[i + 1].k === 'P:(';
      if (NONDET[a.w] && (t === 'F' || t === 'I' || t === 'K')) return 'non-deterministic ' + a.w + (nxp ? '()' : '');
      if (a.w === 'ROWNUM') return 'pseudo column ROWNUM';
      if (t === 'F' && !PURE_FUNCS[a.w]) return 'function ' + a.w + '() whose side effects are unknown';
      if (t === 'K' && nxp && !PURE_FUNCS[a.w] && !/^(IN|EXISTS|ANY|ALL|SOME|AND|OR|NOT|ON|VALUES|OVER)$/.test(a.w)) return 'function ' + a.w + '()';
      if (a.k === 'K:SELECT') return 'a subquery';
      if (a.k === 'O:/' || a.k === 'O:%') return 'division (an error such as divide by zero may depend on evaluation order)';
      if (a.k === 'H:' || t === 'V') { /* params are fine */ }
    }
    return null;
  }

  function findAll(arr, pred) { var r = []; for (var i = 0; i < arr.length; i++) if (pred(arr[i], i)) r.push(i); return r; }

  // Reorder B[s,e) parts to follow the order of A parts with the same key.
  function reorderParts(bArr, bParts, aParts, keyName, sepK) {
    var used = new Uint8Array(bParts.length), order = [];
    for (var i = 0; i < aParts.length; i++) {
      for (var j = 0; j < bParts.length; j++) {
        if (!used[j] && bParts[j][keyName] === aParts[i][keyName]) { used[j] = 1; order.push(j); break; }
      }
    }
    if (order.length !== bParts.length) return null;
    var seps = bParts.filter(function (p) { return p.sep; }).map(function (p) { return p.sep; });
    var out = [];
    order.forEach(function (j, n) {
      if (n > 0) out.push(seps[n - 1] || { k: sepK, w: sepK.slice(2), tok: bParts[j].sep && bParts[j].sep.tok });
      var p = bParts[j];
      if (p.sub) out = out.concat(p.sub); else for (var q = p.s; q < p.e; q++) out.push(bArr[q]);
    });
    return out;
  }

  function reconcile(A, B, ctx) {
    var items = [];
    var a = A.slice(), b = B.slice();
    var ma, mb;
    function remap() { redepth(a); redepth(b); ma = matchParens(a); mb = matchParens(b); }
    remap();

    // 1. CTE order
    (function ctes() {
      function parse(arr, m) {
        var i = 0; if (arr[0] && arr[0].k === 'K:WITH') i = 1; else return null;
        var rec = false;
        if (arr[i] && arr[i].k === 'K:RECURSIVE') { rec = true; i++; }
        var list = [], start = i;
        while (i < arr.length) {
          var s = i, name = arr[i];
          if (!name || ctypeOf(name.k) !== 'I') return null;
          i++;
          if (arr[i] && arr[i].k === 'P:(' && m[i] > i) i = m[i] + 1;
          if (!arr[i] || arr[i].k !== 'K:AS') return null;
          i++;
          while (arr[i] && /^K:(NOT|MATERIALIZED)$/.test(arr[i].k)) i++;
          if (!arr[i] || arr[i].k !== 'P:(' || m[i] < 0) return null;
          var bs = i + 1, be = m[i];
          i = m[i] + 1;
          list.push({ s: s, e: i, name: name.k, key: keysOf(arr, s, i), bs: bs, be: be });
          if (arr[i] && arr[i].k === 'P:,') { list[list.length - 1].sep = arr[i]; i++; continue; }
          break;
        }
        return { rec: rec, list: list, start: start, end: i };
      }
      var pa = parse(a, ma), pb = parse(b, mb);
      if (!pa || !pb || pa.list.length !== pb.list.length || pa.list.length < 2) return;
      var ka = pa.list.map(function (x) { return x.key; }), kb = pb.list.map(function (x) { return x.key; });
      if (ka.join('\u0003') === kb.join('\u0003')) return;
      if (ka.slice().sort().join('\u0003') !== kb.slice().sort().join('\u0003')) return;
      function deps(arr, p) {
        var names = p.list.map(function (x) { return x.name; });
        var bad = [];
        p.list.forEach(function (c, idx) {
          for (var q = c.bs; q < c.be; q++) {
            var at = names.indexOf(arr[q].k);
            if (at >= 0 && (at > idx || (at === idx && !p.rec))) { bad.push({ cte: c, ref: arr[q] }); break; }
          }
        });
        return bad;
      }
      var badB = deps(b, pb), badA = deps(a, pa);
      var aT = [], bT = [];
      pa.list.forEach(function (c) { aT.push(a[c.s]); });
      pb.list.forEach(function (c) { bT.push(b[c.s]); });
      if (badB.length && !badA.length) {
        items.push({ rule: 'L_CTE_DEPENDENCY', a: aT, b: badB.map(function (x) { return x.ref; }),
          vars: { cte: badB[0].cte && b[badB[0].cte.s].v, ref: badB[0].ref.v } });
      } else {
        var likely = pa.rec;
        items.push({ rule: likely ? 'C_REORDER_CTE_LIKELY' : 'C_REORDER_CTE', a: aT, b: bT, vars: {} });
      }
      // reconcile B to A order
      var parts = pb.list.map(function (c) { return { key: c.key, s: c.s, e: c.e, sep: c.sep }; });
      var aparts = pa.list.map(function (c) { return { key: c.key }; });
      var seq = reorderParts(b, parts, aparts, 'key', 'P:,');
      if (seq) { b = b.slice(0, pb.start).concat(seq, b.slice(pb.end)); remap(); }
    })();

    // 2. AND / OR chains in WHERE, HAVING, ON, QUALIFY
    (function chains() {
      var kws = ['K:WHERE', 'K:HAVING', 'K:ON', 'K:QUALIFY'];
      kws.forEach(function (kw) {
        var ia = findAll(a, function (x) { return x.k === kw; }), ib = findAll(b, function (x) { return x.k === kw; });
        if (ia.length !== ib.length) return;
        for (var n = 0; n < ia.length; n++) {
          var sa = ia[n] + 1, ea = exprEnd(a, sa, ma, kw === 'K:ON' ? set('WHERE GROUP ORDER HAVING LIMIT UNION INTERSECT EXCEPT MINUS LEFT RIGHT FULL CROSS INNER JOIN NATURAL WHEN WINDOW QUALIFY RETURNING SET') : null);
          var sb = ib[n] + 1, eb = exprEnd(b, sb, mb, kw === 'K:ON' ? set('WHERE GROUP ORDER HAVING LIMIT UNION INTERSECT EXCEPT MINUS LEFT RIGHT FULL CROSS INNER JOIN NATURAL WHEN WINDOW QUALIFY RETURNING SET') : null);
          if (keysOf(a, sa, ea) === keysOf(b, sb, eb)) continue;
          var sA = boolStruct(a, sa, ea, ma), sB = boolStruct(b, sb, eb, mb);
          var skA = sA.map(function (o) { return o.skey; }).sort().join('\u0003');
          var skB = sB.map(function (o) { return o.skey; }).sort().join('\u0003');
          if (skA !== skB || (sA.length === 1 && sA[0].ands.length === 1)) continue;
          var why = purity(a, sa, ea) || purity(b, sb, eb);
          var rule = why ? 'C_REORDER_BOOL_LIKELY' : 'C_REORDER_BOOL';
          items.push({ rule: rule, a: a.slice(sa, ea), b: b.slice(sb, eb), vars: { clause: kw.slice(2), reason: why || '' } });
          // reorder each OR term's conjuncts, then the OR terms
          sB.forEach(function (o, idx) {
            var match = null;
            for (var q = 0; q < sA.length; q++) if (sA[q].skey === o.skey) { match = sA[q]; break; }
            o.sub = match ? reorderParts(b, o.ands, match.ands, 'key', 'K:AND') : null;
            if (!o.sub) { o.sub = []; for (var z = o.s; z < o.e; z++) o.sub.push(b[z]); }
          });
          sA.forEach(function (o) { o.key2 = o.skey; });
          sB.forEach(function (o) { o.key2 = o.skey; });
          var seq = reorderParts(b, sB, sA, 'key2', 'K:OR');
          if (seq) {
            b = b.slice(0, sb).concat(seq, b.slice(eb));
            remap();
            ib = findAll(b, function (x) { return x.k === kw; });
          }
        }
      });
    })();

    // 3. GROUP BY list order
    (function groupBy() {
      var ia = findAll(a, function (x, i) { return x.k === 'K:GROUP' && a[i + 1] && a[i + 1].k === 'K:BY'; });
      var ib = findAll(b, function (x, i) { return x.k === 'K:GROUP' && b[i + 1] && b[i + 1].k === 'K:BY'; });
      if (ia.length !== ib.length) return;
      for (var n = 0; n < ia.length; n++) {
        var sa = ia[n] + 2, ea = exprEnd(a, sa, ma, LIST_STOP), sb = ib[n] + 2, eb = exprEnd(b, sb, mb, LIST_STOP);
        var ka = keysOf(a, sa, ea), kb = keysOf(b, sb, eb);
        if (ka === kb) continue;
        if (/ROLLUP|CUBE|GROUPING/.test(ka + kb)) continue;
        var pa = splitTop(a, sa, ea, ma, function (x) { return x.k === 'P:,'; }), pb = splitTop(b, sb, eb, mb, function (x) { return x.k === 'P:,'; });
        pa.forEach(function (p) { p.key = keysOf(a, p.s, p.e); });
        pb.forEach(function (p) { p.key = keysOf(b, p.s, p.e); });
        if (pa.map(function (p) { return p.key; }).sort().join('\u0003') !== pb.map(function (p) { return p.key; }).sort().join('\u0003')) continue;
        var likely = ctx.d.family === 'mysql';
        items.push({ rule: likely ? 'C_REORDER_GROUPBY_LIKELY' : 'C_REORDER_GROUPBY', a: a.slice(sa, ea), b: b.slice(sb, eb), vars: {} });
        var seq = reorderParts(b, pb, pa, 'key', 'P:,');
        if (seq) { b = b.slice(0, sb).concat(seq, b.slice(eb)); remap(); ib = findAll(b, function (x, i) { return x.k === 'K:GROUP' && b[i + 1] && b[i + 1].k === 'K:BY'; }); }
      }
    })();

    // 4. IN lists of literals
    (function inLists() {
      function lists(arr, m) {
        return findAll(arr, function (x, i) {
          if (x.k !== 'K:IN' || !arr[i + 1] || arr[i + 1].k !== 'P:(' || m[i + 1] < 0) return false;
          for (var q = i + 2; q < m[i + 1]; q++) { var t = ctypeOf(arr[q].k); if (!(t === 'S' || t === 'N' || arr[q].k === 'P:,' || arr[q].k === 'K:NULL')) return false; }
          return true;
        });
      }
      var ia = lists(a, ma), ib = lists(b, mb);
      if (ia.length !== ib.length) return;
      for (var n = 0; n < ia.length; n++) {
        var sa = ia[n] + 2, ea = ma[ia[n] + 1], sb = ib[n] + 2, eb = mb[ib[n] + 1];
        var pa = splitTop(a, sa, ea, ma, function (x) { return x.k === 'P:,'; }), pb = splitTop(b, sb, eb, mb, function (x) { return x.k === 'P:,'; });
        pa.forEach(function (p) { p.key = keysOf(a, p.s, p.e); });
        pb.forEach(function (p) { p.key = keysOf(b, p.s, p.e); });
        var ka = pa.map(function (p) { return p.key; }), kb = pb.map(function (p) { return p.key; });
        if (ka.join('\u0003') === kb.join('\u0003')) continue;
        if (ka.slice().sort().join('\u0003') !== kb.slice().sort().join('\u0003')) continue;
        items.push({ rule: 'C_REORDER_INLIST', a: a.slice(sa, ea), b: b.slice(sb, eb), vars: {} });
        var seq = reorderParts(b, pb, pa, 'key', 'P:,');
        if (seq) { b = b.slice(0, sb).concat(seq, b.slice(eb)); remap(); ib = lists(b, mb); }
      }
    })();

    // 5. Output column order of the single top level SELECT
    (function columnOrder() {
      function topSelects(arr, m) {
        var r = [], depth = 0;
        for (var i = 0; i < arr.length; i++) {
          if (arr[i].k === 'P:(') depth++; else if (arr[i].k === 'P:)') depth--;
          else if (arr[i].k === 'K:SELECT' && depth === 0) r.push(i);
        }
        return r;
      }
      var ta = topSelects(a, ma), tb = topSelects(b, mb);
      if (ta.length !== 1 || tb.length !== 1) return;
      var ra = selectItems(a, ta[0]), rb = selectItems(b, tb[0]);
      if (ra.items.length !== rb.items.length || ra.items.length < 2) return;
      ra.items.forEach(function (p) { p.key = keysOf(a, p.s, p.e); });
      rb.items.forEach(function (p) { p.key = keysOf(b, p.s, p.e); });
      var ka = ra.items.map(function (p) { return p.key; }), kb = rb.items.map(function (p) { return p.key; });
      if (ka.join('\u0003') === kb.join('\u0003')) return;
      if (ka.slice().sort().join('\u0003') !== kb.slice().sort().join('\u0003')) return;
      items.push({ rule: 'L_COLUMN_ORDER', a: a.slice(ra.items[0].s, ra.items[ra.items.length - 1].e), b: b.slice(rb.items[0].s, rb.items[rb.items.length - 1].e), vars: {} });
      var bs = rb.items[0].s, be = rb.items[rb.items.length - 1].e;
      var parts = rb.items.map(function (p, idx) { return { s: p.s, e: p.e, key: p.key, sep: idx < rb.items.length - 1 ? b[p.e] : null }; });
      var seq = reorderParts(b, parts, ra.items, 'key', 'P:,');
      if (seq) { b = b.slice(0, bs).concat(seq, b.slice(be)); remap(); }
    })();

    // 6. Table alias renaming (alpha equivalence)
    (function aliases() {
      var da = a.filter(function (x) { return x.talias; }), db = b.filter(function (x) { return x.talias; });
      if (!da.length || da.length !== db.length) return;
      var map = {}, rev = {}, diff = false;
      for (var i = 0; i < da.length; i++) {
        var ak = da[i].k, bk = db[i].k;
        if (map[bk] !== undefined && map[bk] !== ak) return;
        if (rev[ak] !== undefined && rev[ak] !== bk) return;
        map[bk] = ak; rev[ak] = bk;
        if (ak !== bk) diff = true;
      }
      if (!diff) return;
      var touched = [];
      var nb = b.map(function (x, i) {
        if (map[x.k] !== undefined && map[x.k] !== x.k && (x.talias || (b[i + 1] && b[i + 1].k === 'P:.' && (!b[i - 1] || b[i - 1].k !== 'P:.')))) {
          var c = {}; for (var p in x) c[p] = x[p];
          c.k = map[x.k]; touched.push(x);
          return c;
        }
        return x;
      });
      // only accept when the renaming makes the FROM/JOIN alias definitions identical
      var aDefs = da.map(function (x) { return x.k; }).join(','), bDefs = nb.filter(function (x) { return x.talias; }).map(function (x) { return x.k; }).join(',');
      if (aDefs !== bDefs) return;
      items.push({ rule: 'C_ALIAS_RENAME', a: da, b: touched, vars: { pairs: da.map(function (x, i) { return db[i].v + ' to ' + x.v; }).filter(function (s, i) { return da[i].k !== db[i].k; }).join(', ') } });
      b = nb; remap();
    })();

    return { a: a, b: b, items: items };
  }

  /* Structured CREATE TABLE comparison */
  var COLDEF_STOP = set('NOT NULL DEFAULT PRIMARY REFERENCES UNIQUE CHECK CONSTRAINT COLLATE GENERATED IDENTITY AUTO_INCREMENT ' +
    'AUTOINCREMENT COMMENT ENCODE ON MASKING WITH');
  function tableColumns(arr) {
    var m = matchParens(arr);
    var i = 0;
    while (i < arr.length && arr[i].k !== 'P:(') { if (arr[i].k === 'K:AS') return null; i++; }
    if (i >= arr.length || m[i] < 0) return null;
    var s = i + 1, e = m[i];
    var parts = splitTop(arr, s, e, m, function (x) { return x.k === 'P:,'; });
    var cols = [], cons = [];
    parts.forEach(function (p) {
      if (p.e <= p.s) return;
      var f = arr[p.s];
      if (ctypeOf(f.k) === 'K' && /^(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY|PERIOD|LIKE|EXCLUDE)$/.test(f.w)) {
        cons.push({ key: keysOf(arr, p.s, p.e), toks: arr.slice(p.s, p.e) });
        return;
      }
      var j = p.s + 1, typeS = j;
      while (j < p.e) {
        var a = arr[j];
        if (a.k === 'P:(' && m[j] > j) { j = m[j] + 1; continue; }
        if (ctypeOf(a.k) === 'K' && COLDEF_STOP[a.w]) break;
        j++;
      }
      var col = { name: f.k, nameTok: f, type: keysOf(arr, typeS, j), typeToks: arr.slice(typeS, j), nullable: '', def: '', defToks: [], cons: [], consToks: [], collate: '', toks: arr.slice(p.s, p.e) };
      while (j < p.e) {
        var b = arr[j];
        if (b.k === 'K:NOT' && arr[j + 1] && arr[j + 1].k === 'K:NULL') { col.nullable = 'NOT NULL'; col.nullToks = [b, arr[j + 1]]; j += 2; continue; }
        if (b.k === 'K:NULL') { col.nullable = 'NULL'; col.nullToks = [b]; j++; continue; }
        if (b.k === 'K:DEFAULT') {
          var ds = j + 1, de = ds;
          while (de < p.e) { var c = arr[de]; if (c.k === 'P:(' && m[de] > de) { de = m[de] + 1; continue; } if (ctypeOf(c.k) === 'K' && COLDEF_STOP[c.w] && c.w !== 'NULL') break; de++; }
          col.def = keysOf(arr, ds, de); col.defToks = arr.slice(j, de); j = de; continue;
        }
        if (b.k === 'K:COLLATE') { col.collate = arr[j + 1] ? arr[j + 1].k : ''; col.collToks = arr.slice(j, j + 2); j += 2; continue; }
        col.cons.push(b.k); col.consToks.push(b); j++;
      }
      col.consKey = col.cons.join('\u0001');
      cols.push(col);
    });
    return { s: s, e: e, cols: cols, cons: cons };
  }
  function typeInfo(toks) {
    var name = toks.length ? toks[0].w || toks[0].v.toUpperCase() : '';
    var nums = toks.filter(function (t) { return ctypeOf(t.k) === 'N'; }).map(function (t) { return Number(t.v); });
    return { name: name, nums: nums, text: toks.map(function (t) { return t.v; }).join(' ').replace(/ \( /g, '(').replace(/ \)/g, ')').replace(/ , /g, ',') };
  }
  var NUM_RANK = { TINYINT: 1, SMALLINT: 2, INT2: 2, MEDIUMINT: 3, INT: 4, INTEGER: 4, INT4: 4, BIGINT: 5, INT8: 5, INT64: 5, HUGEINT: 6 };
  function typeChange(fromT, toT) {
    var f = typeInfo(fromT), t = typeInfo(toT);
    var syn = { INTEGER: 'INT', INT4: 'INT', INT8: 'BIGINT', INT2: 'SMALLINT', VARCHAR2: 'VARCHAR', DEC: 'DECIMAL', NUMERIC: 'DECIMAL', BOOL: 'BOOLEAN', FLOAT8: 'DOUBLE', CHARACTER: 'CHAR' };
    var fn = syn[f.name] || f.name, tn = syn[t.name] || t.name;
    var res = { from: f.text, to: t.text, risk: 'High', impact: '' };
    if (fn === tn && f.nums.length && t.nums.length) {
      if (/CHAR|BINARY|TEXT|STRING/.test(fn)) {
        if (t.nums[0] < f.nums[0]) res.impact = 'length reduced from ' + f.nums[0] + ' to ' + t.nums[0] + ': existing longer values will be rejected or truncated';
        else { res.impact = 'length increased from ' + f.nums[0] + ' to ' + t.nums[0] + ': widening, existing data fits'; res.risk = 'Medium'; }
      } else if (/DECIMAL|NUMBER|NUMERIC/.test(fn)) {
        var fp = f.nums[0], fs = f.nums[1] || 0, tp = t.nums[0], ts = t.nums[1] || 0;
        if (ts < fs) res.impact = 'scale reduced from ' + fs + ' to ' + ts + ': values will be rounded or truncated';
        else if (tp - ts < fp - fs) res.impact = 'integer digits reduced from ' + (fp - fs) + ' to ' + (tp - ts) + ': large values will overflow';
        else { res.impact = 'precision or scale widened (' + f.text + ' to ' + t.text + '): existing data fits, but downstream types and rounding may change'; res.risk = 'Medium'; }
      } else res.impact = 'type parameters changed';
    } else if (fn === tn && !f.nums.length && !t.nums.length && f.text.toUpperCase() !== t.text.toUpperCase()) {
      res.impact = 'type spelling changed (' + f.text + ' to ' + t.text + '); possibly a synonym, verify'; res.risk = 'Low';
    } else if (fn === tn && f.text === t.text) {
      res.impact = 'synonym spelling (' + fromT.map(function (x) { return x.v; }).join(' ') + ' to ' + toT.map(function (x) { return x.v; }).join(' ') + '); possibly equivalent, verify'; res.risk = 'Low';
    } else if (NUM_RANK[fn] && NUM_RANK[tn]) {
      if (NUM_RANK[tn] < NUM_RANK[fn]) res.impact = 'integer type narrowed from ' + f.text + ' to ' + t.text + ': large values will overflow';
      else { res.impact = 'integer type widened from ' + f.text + ' to ' + t.text + ': existing data fits, consumers see a different type'; res.risk = 'Medium'; }
    } else res.impact = 'data type changed from ' + f.text + ' to ' + t.text + ': conversion may fail, lose precision or change comparison semantics';
    return res;
  }
  function reconcileTable(A, B) {
    var ta = tableColumns(A), tb = tableColumns(B);
    if (!ta || !tb) return null;
    var items = [];
    var byA = {}, byB = {};
    ta.cols.forEach(function (c) { byA[c.name] = c; });
    tb.cols.forEach(function (c) { byB[c.name] = c; });
    ta.cols.forEach(function (c) {
      var o = byB[c.name];
      if (!o) { items.push({ rule: 'D_COLUMN_DROPPED', a: c.toks, b: [], vars: { col: c.nameTok.v } }); return; }
      if (c.type !== o.type) {
        var tc = typeChange(c.typeToks, o.typeToks);
        items.push({ rule: 'D_COLUMN_TYPE', a: c.typeToks, b: o.typeToks, vars: { col: c.nameTok.v, before: tc.from, after: tc.to, detail: tc.impact }, risk: tc.risk, uncertain: tc.risk === 'Low' });
      }
      if (c.nullable !== o.nullable) {
        items.push({ rule: 'D_NULLABILITY', a: c.nullToks || [c.nameTok], b: o.nullToks || [o.nameTok], vars: { col: c.nameTok.v, before: c.nullable || 'unspecified (nullable)', after: o.nullable || 'unspecified (nullable)',
          detail: o.nullable === 'NOT NULL' ? 'existing NULL values will make the change fail and inserts without a value are rejected' : 'NULL values become allowed; queries and code that assume a value may break' } });
      }
      if (c.def !== o.def) items.push({ rule: 'D_DEFAULT', a: c.defToks.length ? c.defToks : [c.nameTok], b: o.defToks.length ? o.defToks : [o.nameTok], vars: { col: c.nameTok.v, before: c.defToks.slice(1).map(function (x) { return x.v; }).join(' ') || 'none', after: o.defToks.slice(1).map(function (x) { return x.v; }).join(' ') || 'none' } });
      if (c.collate !== o.collate) items.push({ rule: 'D_COLLATION', a: c.collToks || [c.nameTok], b: o.collToks || [o.nameTok], vars: { col: c.nameTok.v } });
      if (c.consKey !== o.consKey) items.push({ rule: 'D_COLUMN_CONSTRAINT', a: c.consToks.length ? c.consToks : [c.nameTok], b: o.consToks.length ? o.consToks : [o.nameTok], vars: { col: c.nameTok.v,
        before: c.consToks.map(function (x) { return x.v; }).join(' ') || 'none', after: o.consToks.map(function (x) { return x.v; }).join(' ') || 'none' } });
    });
    tb.cols.forEach(function (c) { if (!byA[c.name]) items.push({ rule: 'D_COLUMN_ADDED', a: [], b: c.toks, vars: { col: c.nameTok.v, notnull: c.nullable === 'NOT NULL' && !c.def } }); });
    var commonA = ta.cols.filter(function (c) { return byB[c.name]; }).map(function (c) { return c.name; });
    var commonB = tb.cols.filter(function (c) { return byA[c.name]; }).map(function (c) { return c.name; });
    if (commonA.join(',') !== commonB.join(',')) items.push({ rule: 'D_COLUMN_ORDER', a: ta.cols.map(function (c) { return c.nameTok; }), b: tb.cols.map(function (c) { return c.nameTok; }), vars: {} });
    var ca = ta.cons.map(function (c) { return c.key; }), cb = tb.cons.map(function (c) { return c.key; });
    ta.cons.forEach(function (c) { if (cb.indexOf(c.key) < 0) items.push({ rule: 'D_TABLE_CONSTRAINT', a: c.toks, b: [], vars: { change: 'removed' } }); });
    tb.cons.forEach(function (c) { if (ca.indexOf(c.key) < 0) items.push({ rule: 'D_TABLE_CONSTRAINT', a: [], b: c.toks, vars: { change: 'added' } }); });
    var ph = { k: 'P:#COLS', w: '', v: '(columns)' };
    return { a: A.slice(0, ta.s).concat([ph], A.slice(ta.e)), b: B.slice(0, tb.s).concat([ph], B.slice(tb.e)), items: items };
  }

  /* Procedural block outline */
  function outline(arr, d) {
    var root = { type: 'ROOT', children: [], s: 0 }, stack = [root];
    var tsql = d.family === 'tsql';
    function top() { return stack[stack.length - 1]; }
    function header(i) {
      var o = [], j = i;
      while (j < arr.length && o.length < 10) { var k = arr[j].k; if (k === 'P:;' || (j > i && /^K:(THEN|LOOP|DO|BEGIN|IS|AS)$/.test(k))) break; o.push(arr[j].v); j++; }
      return o.join(' ').replace(/ ([,.)])/g, '$1').replace(/([(.]) /g, '$1').replace(/(\w) \(\)/g, '$1()');
    }
    function push(type, i) { var n = { type: type, s: i, line: arr[i].tok ? arr[i].tok.l : 0, label: header(i), children: [] }; top().children.push(n); stack.push(n); }
    function leaf(type, i) { var j = i; while (j < arr.length && arr[j].k !== 'P:;') j++; top().children.push({ type: type, s: i, e: j, line: arr[i].tok ? arr[i].tok.l : 0, label: header(i), children: [] }); }
    function closeTo(types, i) {
      for (var q = stack.length - 1; q > 0; q--) {
        if (types.indexOf(stack[q].type) >= 0) {
          while (stack.length > q) { var n = stack.pop(); n.e = i; }
          return;
        }
      }
    }
    var pendingLoop = false;
    for (var i = 0; i < arr.length; i++) {
      var a = arr[i], k = a.k, nx = arr[i + 1] ? arr[i + 1].k : '';
      if (a.reg === 'header' || a.reg === 'params' || a.reg === 'returns') continue;
      if (k === 'K:BEGIN') {
        if (nx === 'K:TRY') { push('TRY', i); i++; continue; }
        if (nx === 'K:CATCH') { push('CATCH', i); i++; continue; }
        if (/^K:(TRAN|TRANSACTION|WORK|DISTRIBUTED)$/.test(nx) || nx === 'P:;') { leaf('TRANSACTION', i); continue; }
        push('BEGIN', i); continue;
      }
      if (k === 'K:END') {
        if (nx === 'K:IF') { closeTo(['IF'], i); i++; continue; }
        if (/^K:(LOOP|WHILE|REPEAT|FOR)$/.test(nx)) { closeTo(['LOOP'], i); i++; continue; }
        if (nx === 'K:TRY') { closeTo(['TRY'], i); i++; continue; }
        if (nx === 'K:CATCH') { closeTo(['CATCH'], i); i++; continue; }
        if (nx === 'K:CASE') { closeTo(['CASE'], i); i++; continue; }
        closeTo(['BEGIN', 'CASE', 'EXCEPTION'], i);
        if (top().type === 'BEGIN' && stack.length > 1 && false) stack.pop();
        continue;
      }
      if (k === 'K:CASE') { push('CASE', i); continue; }
      if (k === 'K:IF' && nx !== 'P:(' || (k === 'K:IF' && tsql)) {
        if (arr[i - 1] && (arr[i - 1].k === 'K:END' || arr[i - 1].k === 'K:EXISTS')) continue;
        if (/^K:(NOT|EXISTS)$/.test(nx) && arr[i - 1] && /^K:(CREATE|DROP|TABLE|VIEW|INDEX)$/.test(arr[i - 1].k)) continue;
        if (tsql) leaf('IF', i); else push('IF', i);
        continue;
      }
      if ((k === 'K:ELSIF' || k === 'K:ELSEIF') && !tsql) { leaf('ELSIF', i); continue; }
      if (k === 'K:ELSE' && top().type === 'IF') { leaf('ELSE', i); continue; }
      if (k === 'K:WHILE' || (k === 'K:FOR' && a.reg === 'body' && !/^K:(UPDATE|EACH|SYSTEM_TIME|SHARE|XML|JSON)$/.test(nx) && arr[i - 1] && !/^K:(OPEN|CURSOR)$/.test(arr[i - 1].k) && arr[i - 1].k !== 'P:,')) {
        if (tsql) { leaf('WHILE', i); continue; }
        push('LOOP', i); pendingLoop = true; continue;
      }
      if (k === 'K:REPEAT') { push('LOOP', i); continue; }
      if (k === 'K:LOOP') { if (pendingLoop) { pendingLoop = false; continue; } push('LOOP', i); continue; }
      if (k === 'K:DO' && pendingLoop) { pendingLoop = false; continue; }
      if (k === 'K:EXCEPTION' && a.reg === 'body' && top().type === 'BEGIN') { push('EXCEPTION', i); continue; }
      if (k === 'K:WHEN' && top().type === 'EXCEPTION') { leaf('HANDLER', i); continue; }
      if (k === 'K:HANDLER') { leaf('HANDLER', i); continue; }
      if (k === 'K:CURSOR' || (k === 'K:DECLARE' && arr[i + 2] && arr[i + 2].k === 'K:CURSOR')) { leaf('CURSOR', i); if (k === 'K:DECLARE') i += 2; continue; }
      if ((k === 'K:EXECUTE' && nx === 'K:IMMEDIATE') || ((k === 'K:EXEC' || k === 'K:EXECUTE') && (nx === 'P:(' || /SP_EXECUTESQL/i.test(nx) || ctypeOf(nx) === 'V')) ||
          k === 'K:PREPARE' || (k === 'K:EXECUTE' && /^F:FORMAT$/.test(nx)) || (k === 'K:OPEN' && arr[i + 2] && arr[i + 2].k === 'K:FOR' && arr[i + 3] && ctypeOf(arr[i + 3].k) !== 'K')) {
        leaf('DYNAMIC SQL', i); continue;
      }
      if (/^K:(COMMIT|ROLLBACK|SAVEPOINT)$/.test(k)) { leaf('TRANSACTION', i); continue; }
      if (/^K:(RAISE|SIGNAL|RESIGNAL|THROW|RAISERROR)$/.test(k) || a.w === 'RAISE_APPLICATION_ERROR') { leaf('RAISE', i); continue; }
    }
    while (stack.length > 1) { var n = stack.pop(); n.e = arr.length; }
    function fill(n) {
      if (n.e === undefined) n.e = arr.length;
      n.key = keysOf(arr, n.s, Math.min(arr.length, (n.e || n.s) + 1));
      n.hkey = n.type + '|' + keysOf(arr, n.s, Math.min(n.e, n.s + 8));
      n.children.forEach(fill);
    }
    root.children.forEach(fill);
    return root;
  }
  function outlineDiff(oa, ob) {
    var out = [];
    function walk(ca, cb, depth) {
      var r = diffKeys(ca.map(function (n) { return n.type; }), cb.map(function (n) { return n.type; })).m;
      var pa = 0, pb = 0;
      function emitGap(ae, be) {
        for (var x = pa; x < ae; x++) emitSub(ca[x], depth, 'removed', 'a');
        for (var y = pb; y < be; y++) emitSub(cb[y], depth, 'added', 'b');
      }
      for (var i = 0; i < r.length; i += 2) {
        emitGap(r[i], r[i + 1]);
        var na = ca[r[i]], nb = cb[r[i + 1]];
        var st = na.key === nb.key ? 'unchanged' : 'modified';
        out.push({ depth: depth, type: na.type, label: nb.label || na.label, status: st, aLine: na.line, bLine: nb.line });
        walk(na.children, nb.children, depth + 1);
        pa = r[i] + 1; pb = r[i + 1] + 1;
      }
      emitGap(ca.length, cb.length);
    }
    function emitSub(n, depth, status, side) {
      out.push({ depth: depth, type: n.type, label: n.label, status: status, aLine: side === 'a' ? n.line : 0, bLine: side === 'b' ? n.line : 0 });
      n.children.forEach(function (c) { emitSub(c, depth + 1, status, side); });
    }
    walk(oa ? oa.children : [], ob ? ob.children : [], 0);
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* RULES: the single classification policy table                       */
  /* ------------------------------------------------------------------ */
  /*
   * Every rule: id, dialects ('*' or list), stage, category (Cosmetic, Logic,
   * Structural, Security, Performance), risk (None, Low, Medium, High),
   * template (plain English with {placeholders}), rationale, optional flags
   * likely (cosmetic but not proven) and uncertain (possibly equivalent,
   * verify), optional match(h) for hunk rules, and tests: [[dialect, a, b]]
   * which tests/run.js iterates (expects this rule id in the result).
   * Hunk rules are evaluated in table order; the first match wins and the
   * highest risk of all matching rules is kept.
   */
  var PRED = set('where on having join qualify connect');
  function hw(h, S) { var r = []; for (var w in h.cnt) if (S[w] && h.cnt[w] !== 0) r.push(w); return r; }
  function hasW(h, S) { for (var i = 0; i < h.all.length; i++) if (S[h.all[i].w]) return true; return false; }
  function inFn(h, S) { for (var i = 0; i < h.all.length; i++) { var f = h.all[i].fns.split('>'); for (var j = 0; j < f.length; j++) if (S[f[j]]) return f[j]; } return ''; }
  function anyType(h, t) { for (var i = 0; i < h.all.length; i++) if (ctypeOf(h.all[i].k) === t) return true; return false; }
  function anyReg(h, r) { for (var i = 0; i < h.all.length; i++) if (h.all[i].reg === r) return true; return h.all.length === 0 && h.ctx && h.ctx.reg === r; }
  function single(h, t) { return h.del.length === 1 && h.ins.length === 1 && ctypeOf(h.del[0].k) === t && ctypeOf(h.ins[0].k) === t; }
  function predRisk(h, hi, lo) { return PRED[h.clause] ? hi : lo; }
  function near(h, words, dist) {
    function scan(arr, s) { for (var i = Math.max(0, s - dist); i < Math.min(arr.length, s + 2); i++) if (words[arr[i].w]) return true; return false; }
    return scan(h.A, h.aS) || scan(h.B, h.bS);
  }
  function phraseAt(arr, i, S, extra) {
    // contiguous words in S around index i
    var s = i, e = i;
    while (s > 0 && arr[s - 1] && (S[arr[s - 1].w] || (extra && extra[arr[s - 1].w]))) s--;
    while (e < arr.length && arr[e] && (S[arr[e].w] || (extra && extra[arr[e].w]))) e++;
    return arr.slice(s, e).map(function (x) { return x.w; }).join(' ');
  }

  var RULES = [
    /* ---------------- Cosmetic: canonicalisation (proven) ---------------- */
    { id: 'C_WHITESPACE', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Whitespace or layout', template: 'Whitespace, line breaks or indentation changed ({count} places). No effect on results.',
      rationale: 'Tokens are compared after dropping whitespace; the lexer guarantees whitespace inside strings and quoted identifiers is kept.',
      tests: [['postgres', 'SELECT a, b FROM orders WHERE a = 1', 'SELECT a,\n       b\n  FROM orders\n WHERE a = 1'], ['tsql', 'SELECT id FROM orders', 'SELECT   id\n\tFROM orders']] },
    { id: 'C_KEYWORD_CASE', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Keyword or function name case', template: 'Case of keywords or built-in function names changed ({examples}). SQL keywords and built-in function names are case-insensitive in every supported dialect.',
      rationale: 'Keywords and built-in functions are matched case-insensitively by all supported engines.',
      tests: [['mysql', 'select count(*) from orders', 'SELECT COUNT(*) FROM orders'], ['oracle', 'Select Nvl(a, 0) From orders', 'SELECT NVL(a, 0) FROM orders']] },
    { id: 'C_IDENT_CASE', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Unquoted identifier case', template: 'Case of unquoted identifiers changed ({examples}). Rule applied: {rule}',
      rationale: 'Unquoted identifiers are resolved using the dialect folding rule shown in the change; positions that are case sensitive in the dialect are excluded and reported as logic.',
      tests: [['postgres', 'SELECT Total FROM Orders', 'SELECT total FROM orders'], ['oracle', 'SELECT total FROM orders', 'SELECT TOTAL FROM ORDERS'],
        ['snowflake', 'select total from orders', 'select TOTAL from ORDERS'], ['mysql', 'SELECT Total FROM orders', 'SELECT total FROM orders'],
        ['tsql', 'SELECT Total FROM Orders', 'SELECT total FROM orders'], ['bigquery', 'SELECT Total FROM ds.orders', 'SELECT total FROM ds.orders'],
        ['databricks', 'SELECT Total FROM Orders', 'SELECT total FROM orders'], ['trino', 'SELECT Total FROM Orders', 'SELECT total FROM orders'],
        ['sqlite', 'SELECT Total FROM Orders', 'SELECT total FROM orders'], ['duckdb', 'SELECT Total FROM Orders', 'SELECT total FROM orders'],
        ['redshift', 'SELECT Total FROM Orders', 'SELECT total FROM orders']] },
    { id: 'C_QUOTE_EQUIV', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Equivalent identifier quoting', template: 'Quoting added or removed where the quoted name equals the folded unquoted name ({examples}). Rule applied: {rule}',
      rationale: 'A quoted identifier that exactly equals what the engine stores for the unquoted form names the same object.',
      tests: [['postgres', 'SELECT total FROM orders', 'SELECT "total" FROM "orders"'], ['oracle', 'SELECT total FROM orders', 'SELECT "TOTAL" FROM orders'], ['tsql', 'SELECT total FROM orders', 'SELECT [total] FROM [orders]'], ['mysql', 'SELECT total FROM orders', 'SELECT `total` FROM `orders`']] },
    { id: 'C_COMMENT', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Comment changed', template: 'Comments added, removed or edited ({count}). Comments are not executed.',
      rationale: 'Line and block comments (nested where the dialect supports it) are removed by the lexer. Optimizer hints and MySQL executable comments are NOT treated as comments.',
      tests: [['postgres', 'SELECT a FROM orders -- old note', 'SELECT a /* new note */ FROM orders'], ['postgres', 'SELECT a /* outer /* nested */ still comment */ FROM orders', 'SELECT a FROM orders'],
        ['mysql', 'SELECT a FROM orders # note', 'SELECT a FROM orders'], ['snowflake', 'SELECT a FROM orders // note', 'SELECT a FROM orders'], ['tsql', 'SELECT a /* x /* y */ z */ FROM orders', 'SELECT a FROM orders']] },
    { id: 'C_HINT_INERT', dialects: ['bigquery', 'trino', 'presto', 'athena', 'sqlite', 'duckdb', 'snowflake', 'tsql', 'synapse', 'azuresql', 'redshift', 'cockroachdb'], stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Hint-like comment in a dialect without comment hints', template: 'A comment that looks like an optimizer hint (/*+ ... */) changed. {dialect} does not read optimizer hints from comments, so it is treated as a plain comment.',
      rationale: 'Only Oracle, MySQL family, Spark/Databricks and PostgreSQL with pg_hint_plan read /*+ */ comments; elsewhere they are ordinary comments.',
      tests: [['trino', 'SELECT /*+ BROADCAST(o) */ a FROM orders o', 'SELECT a FROM orders o']] },
    { id: 'C_SEMICOLON', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Trailing semicolon', template: 'Statement terminator added or removed. No effect on the statement.',
      rationale: 'The splitter removes terminators before comparison.',
      tests: [['postgres', 'SELECT a FROM orders;', 'SELECT a FROM orders']] },
    { id: 'C_PARENS', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Optional parentheses', template: 'Redundant parentheses added or removed ({count}). Operator precedence is unchanged.',
      rationale: 'Parentheses are removed only when provably redundant: around a single atom, doubled pairs, or a boolean group whose operators bind at least as tightly as its neighbours (AND groups anywhere in a chain, OR groups only between OR or clause boundaries).',
      tests: [['postgres', 'SELECT a FROM orders WHERE (status = 1)', 'SELECT a FROM orders WHERE status = 1'], ['postgres', 'SELECT a FROM orders WHERE (a = 1 AND b = 2) OR c = 3', 'SELECT a FROM orders WHERE a = 1 AND b = 2 OR c = 3'],
        ['oracle', 'SELECT a FROM orders WHERE x = (5)', 'SELECT a FROM orders WHERE x = 5']] },
    { id: 'C_ALIAS_AS', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Optional AS keyword', template: 'The optional AS keyword before an alias was added or removed. The alias name is unchanged.',
      rationale: 'AS before a column or table alias is optional syntax; the alias itself is still compared.',
      tests: [['postgres', 'SELECT o.total AS t FROM orders AS o', 'SELECT o.total t FROM orders o']] },
    { id: 'C_JOIN_SYNONYM', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Join keyword synonym', template: 'INNER or OUTER keyword added or removed (JOIN is INNER JOIN, LEFT JOIN is LEFT OUTER JOIN).',
      rationale: 'INNER and OUTER are optional noise words in the SQL standard and in every supported dialect.',
      tests: [['mysql', 'SELECT a FROM orders o INNER JOIN customers c ON o.cid = c.id', 'SELECT a FROM orders o JOIN customers c ON o.cid = c.id'], ['oracle', 'SELECT a FROM orders o LEFT OUTER JOIN customers c ON o.cid = c.id', 'SELECT a FROM orders o LEFT JOIN customers c ON o.cid = c.id']] },
    { id: 'C_DEFAULT_ASC', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Default ASC', template: 'Explicit ASC added or removed. Ascending is the default sort direction.',
      rationale: 'ASC is the default in every supported dialect; NULLS FIRST/LAST defaults depend on direction, which is unchanged.',
      tests: [['snowflake', 'SELECT a FROM orders ORDER BY a ASC', 'SELECT a FROM orders ORDER BY a']] },
    { id: 'C_OPERATOR_SYNONYM', dialects: '*', stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Operator synonym', template: 'Not-equal operator spelling changed (!= and <> are the same operator).',
      rationale: 'Every supported dialect treats != as an alias of <>.',
      tests: [['tsql', 'SELECT a FROM orders WHERE a <> 1', 'SELECT a FROM orders WHERE a != 1']] },
    { id: 'C_DOLLAR_TAG', dialects: ['postgres', 'redshift', 'greenplum', 'cockroachdb', 'yugabyte', 'timescaledb', 'aurora_pg', 'duckdb', 'snowflake'], stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Dollar quote tag', template: 'Dollar quote tag changed ({examples}). The routine body is compared token by token inside the quotes.',
      rationale: 'The tag only delimits the body; the body is tokenised and compared.',
      tests: [['postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $body$ SELECT 1 $body$']] },
    { id: 'C_DELIMITER', dialects: ['mysql', 'mariadb', 'tidb', 'aurora_mysql', 'singlestore'], stage: 'canon', category: 'Cosmetic', risk: 'None',
      title: 'Client delimiter', template: 'Client delimiter directive changed. Statements split identically.',
      rationale: 'DELIMITER is a client command; statements are compared after splitting.',
      tests: [['mysql', 'DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; END //\nDELIMITER ;', 'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END $$\nDELIMITER ;']] },

    /* ---------------- Cosmetic: provable reordering ---------------- */
    { id: 'C_REORDER_CTE', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'None',
      title: 'Independent CTE order', template: 'CTEs were reordered. Every CTE is still defined before it is used, so results are identical.',
      rationale: 'Non recursive CTEs are named subqueries; their order only matters for visibility, which was checked.',
      tests: [['postgres', 'WITH a AS (SELECT 1 AS x), b AS (SELECT 2 AS y) SELECT * FROM a, b', 'WITH b AS (SELECT 2 AS y), a AS (SELECT 1 AS x) SELECT * FROM a, b']] },
    { id: 'C_REORDER_BOOL', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'None',
      title: 'Commutative conditions reordered', template: 'Conditions in the {clause} AND/OR chain were reordered. Every condition is deterministic and free of side effects, so the result is identical.',
      rationale: 'AND and OR are commutative in SQL three valued logic. Applied only when no condition contains non-deterministic or unknown functions, subqueries or division.',
      tests: [['postgres', "SELECT a FROM orders WHERE status = 'open' AND total > 10", "SELECT a FROM orders WHERE total > 10 AND status = 'open'"], ['mysql', 'SELECT a FROM o JOIN c ON o.cid = c.id AND o.r = c.r', 'SELECT a FROM o JOIN c ON o.r = c.r AND o.cid = c.id']] },
    { id: 'C_REORDER_GROUPBY', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'None',
      title: 'GROUP BY order', template: 'GROUP BY items were reordered. Grouping is by the same set of expressions.',
      rationale: 'Plain GROUP BY groups by a set; order matters only for ROLLUP, CUBE and GROUPING SETS (excluded) and implicit sorting in old MySQL (handled separately).',
      tests: [['postgres', 'SELECT a, b, COUNT(*) FROM orders GROUP BY a, b', 'SELECT a, b, COUNT(*) FROM orders GROUP BY b, a']] },
    { id: 'C_REORDER_INLIST', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'None',
      title: 'IN list order', template: 'Literal values in an IN list were reordered. Membership is unchanged.',
      rationale: 'IN (v1, v2) is a disjunction of equalities over literals, which is commutative.',
      tests: [['oracle', "SELECT a FROM orders WHERE s IN ('A', 'B')", "SELECT a FROM orders WHERE s IN ('B', 'A')"]] },
    { id: 'C_ALIAS_RENAME', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'None',
      title: 'Table alias renamed consistently', template: 'Table aliases were renamed consistently ({pairs}). Output column names do not depend on table aliases.',
      rationale: 'Consistent renaming of table aliases (alpha equivalence) does not change results; every qualified reference was renamed.',
      tests: [['postgres', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id', 'SELECT ord.id FROM orders ord JOIN customers c ON ord.cid = c.id']] },
    { id: 'C_REORDER_BOOL_LIKELY', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'Low', likely: true,
      title: 'Conditions reordered (likely cosmetic)', template: 'Conditions in the {clause} chain were reordered, but the chain contains {reason}. Likely cosmetic; cannot prove equivalence.',
      rationale: 'Non-deterministic or side effecting calls can be evaluated a different number of times when the order changes, so commutativity is not proven.',
      tests: [['postgres', 'SELECT a FROM orders WHERE random() < 0.5 AND total > 10', 'SELECT a FROM orders WHERE total > 10 AND random() < 0.5'], ['postgres', 'SELECT a FROM orders WHERE f(a) = 1 AND b = 2', 'SELECT a FROM orders WHERE b = 2 AND f(a) = 1']] },
    { id: 'C_REORDER_GROUPBY_LIKELY', dialects: ['mysql', 'mariadb', 'tidb', 'aurora_mysql', 'singlestore'], stage: 'reconcile', category: 'Cosmetic', risk: 'Low', likely: true,
      title: 'GROUP BY order (likely cosmetic)', template: 'GROUP BY items were reordered. Grouping is the same, but MySQL 5.7 and older sort implicitly by the GROUP BY list, so row order may change on old servers.',
      rationale: 'MySQL 8.0 removed implicit GROUP BY sorting; earlier versions sorted by the grouping columns.',
      tests: [['mysql', 'SELECT a, b, COUNT(*) FROM orders GROUP BY a, b', 'SELECT a, b, COUNT(*) FROM orders GROUP BY b, a']] },
    { id: 'C_REORDER_CTE_LIKELY', dialects: '*', stage: 'reconcile', category: 'Cosmetic', risk: 'Low', likely: true,
      title: 'Recursive CTE order (likely cosmetic)', template: 'CTEs in a WITH RECURSIVE block were reordered. Likely cosmetic; cannot prove equivalence for recursive CTEs.',
      rationale: 'Visibility rules differ for recursive CTEs across dialects.',
      tests: [['postgres', 'WITH RECURSIVE a AS (SELECT 1 AS x), b AS (SELECT 2 AS y) SELECT * FROM a, b', 'WITH RECURSIVE b AS (SELECT 2 AS y), a AS (SELECT 1 AS x) SELECT * FROM a, b']] },

    /* ---------------- Statement level ---------------- */
    { id: 'S_ADDED', dialects: '*', stage: 'statement', category: 'Structural', risk: 'Medium',
      title: 'Statement added', template: 'New statement: {before}', rationale: 'A statement exists only in the modified script.',
      tests: [['postgres', 'SELECT 1;', 'SELECT 1;\nCREATE TABLE accounts (id int);']] },
    { id: 'S_REMOVED', dialects: '*', stage: 'statement', category: 'Structural', risk: 'Medium',
      title: 'Statement removed', template: 'Statement removed: {before}', rationale: 'A statement exists only in the original script.',
      tests: [['postgres', 'SELECT 1;\nDELETE FROM accounts WHERE id = 1;', 'SELECT 1;']] },
    { id: 'S_MOVED', dialects: '*', stage: 'statement', category: 'Structural', risk: 'Low',
      title: 'Statement order changed', template: 'Statement {before} moved. Object dependencies and execution order may change.',
      rationale: 'Scripts run top to bottom; reordering can break dependencies even when each statement is identical.',
      tests: [['postgres', 'CREATE TABLE a (id int);\nCREATE TABLE b (id int);', 'CREATE TABLE b (id int);\nCREATE TABLE a (id int);']] },
    { id: 'S_DESTRUCTIVE', dialects: '*', stage: 'statement', category: 'Logic', risk: 'High',
      title: 'Destructive statement added', template: 'Destructive statement added: {before}. Data or objects will be removed.',
      rationale: 'DROP, TRUNCATE and DELETE without WHERE remove data.',
      tests: [['mysql', 'SELECT 1;', 'SELECT 1;\nTRUNCATE TABLE orders;']] },
    { id: 'S_OPAQUE_BODY', dialects: '*', stage: 'statement', category: 'Logic', risk: 'Medium', uncertain: true,
      title: 'Non SQL routine body', template: 'Routine body in language {lang} changed. The body is not SQL, so it is compared as text only (Limited).',
      rationale: 'Bodies in Python, JavaScript and other languages have their own case and whitespace rules.',
      tests: [['snowflake', "CREATE FUNCTION f() RETURNS int LANGUAGE python AS $$\ndef f(): return 1\n$$", "CREATE FUNCTION f() RETURNS int LANGUAGE python AS $$\ndef f():  return 1\n$$"]] },
    { id: 'S_LEX_ERROR', dialects: '*', stage: 'statement', category: 'Logic', risk: 'Medium', uncertain: true,
      title: 'Could not tokenise fully', template: 'The statement contains {detail}. Analysis is Limited; review manually.',
      rationale: 'Unterminated strings or comments make token boundaries unreliable.',
      tests: [['postgres', "SELECT 'abc FROM orders", "SELECT 'abd FROM orders"]] },
    { id: 'L_SUBQUERY_JOIN', dialects: '*', stage: 'statement', category: 'Logic', risk: 'Medium', uncertain: true,
      title: 'Subquery rewritten as join (or back)', template: 'A subquery was rewritten as a join (or the reverse). Possibly equivalent, verify: a join can duplicate rows when the joined side is not unique, and NOT IN behaves differently with NULLs.',
      rationale: 'IN/EXISTS to JOIN rewrites are equivalent only under uniqueness and NULL conditions that cannot be checked from the text.',
      tests: [['postgres', 'SELECT o.id FROM orders o WHERE o.cid IN (SELECT c.id FROM customers c)', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id']] },
    { id: 'AST_DISAGREE', dialects: '*', stage: 'ast', category: 'Logic', risk: 'Low', uncertain: true,
      title: 'Parser disagrees', template: 'The token analysis found only cosmetic changes, but the parser produced different syntax trees ({detail}). Needs review.',
      rationale: 'Conservative cross check: any disagreement escalates.', tests: [] },

    /* ---------------- Reconcile: logic ---------------- */
    { id: 'L_COLUMN_ORDER', dialects: '*', stage: 'reconcile', category: 'Logic', risk: 'Medium',
      title: 'Output column order', template: 'Output columns were reordered. Consumers that read columns by position (INSERT ... SELECT, positional fetches, exports) will receive different data.',
      rationale: 'Column order is part of the result shape.',
      tests: [['postgres', 'SELECT id, total FROM orders', 'SELECT total, id FROM orders']] },
    { id: 'L_CTE_DEPENDENCY', dialects: '*', stage: 'reconcile', category: 'Logic', risk: 'High',
      title: 'CTE used before definition', template: 'After reordering, CTE {cte} references {ref} before {ref} is defined. It may now resolve to a table with that name or fail.',
      rationale: 'Dependent CTEs cannot be reordered freely.',
      tests: [['postgres', 'WITH a AS (SELECT 1 AS x), b AS (SELECT x FROM a) SELECT * FROM b', 'WITH b AS (SELECT x FROM a), a AS (SELECT 1 AS x) SELECT * FROM b']] },

    /* ---------------- DDL structured ---------------- */
    { id: 'D_COLUMN_ADDED', dialects: '*', stage: 'ddl', category: 'Structural', risk: 'Medium',
      title: 'Column added', template: 'Column {col} added.{detail}', rationale: 'Adds storage and changes SELECT * shape.',
      tests: [['postgres', 'CREATE TABLE orders (id int)', 'CREATE TABLE orders (id int, note text)']] },
    { id: 'D_COLUMN_DROPPED', dialects: '*', stage: 'ddl', category: 'Structural', risk: 'High',
      title: 'Column removed', template: 'Column {col} removed. Data in it is lost and code that references it breaks.', rationale: 'Destructive.',
      tests: [['mysql', 'CREATE TABLE orders (id int, note text)', 'CREATE TABLE orders (id int)']] },
    { id: 'D_COLUMN_TYPE', dialects: '*', stage: 'ddl', category: 'Logic', risk: 'High',
      title: 'Column data type', template: 'Column {col}: type {before} changed to {after}: {detail}.', rationale: 'Type changes affect storage, conversion and comparison semantics.',
      tests: [['postgres', 'CREATE TABLE orders (total numeric(10,2))', 'CREATE TABLE orders (total numeric(10,4))'], ['oracle', 'CREATE TABLE orders (note VARCHAR2(100))', 'CREATE TABLE orders (note VARCHAR2(50))']] },
    { id: 'D_NULLABILITY', dialects: '*', stage: 'ddl', category: 'Logic', risk: 'High',
      title: 'Nullability', template: 'Column {col}: {before} changed to {after}: {detail}.', rationale: 'Nullability is a constraint on data.',
      tests: [['tsql', 'CREATE TABLE orders (cid int NULL)', 'CREATE TABLE orders (cid int NOT NULL)']] },
    { id: 'D_DEFAULT', dialects: '*', stage: 'ddl', category: 'Logic', risk: 'Medium',
      title: 'Column default', template: 'Column {col}: default {before} changed to {after}. Rows inserted without a value get a different value.', rationale: 'Defaults define data written implicitly.',
      tests: [['snowflake', 'CREATE TABLE orders (status varchar DEFAULT \'open\')', 'CREATE TABLE orders (status varchar DEFAULT \'new\')']] },
    { id: 'D_COLUMN_CONSTRAINT', dialects: '*', stage: 'ddl', category: 'Logic', risk: 'High',
      title: 'Column constraint', template: 'Column {col}: constraints {before} changed to {after}. Data that is accepted or rejected changes.', rationale: 'Constraints change validity of data.',
      tests: [['sqlite', 'CREATE TABLE orders (id int)', 'CREATE TABLE orders (id int UNIQUE)']] },
    { id: 'D_COLUMN_ORDER', dialects: '*', stage: 'ddl', category: 'Structural', risk: 'Low',
      title: 'Column order', template: 'Column order changed. SELECT * and positional INSERT without a column list see a different layout.', rationale: 'Physical order is visible to positional consumers.',
      tests: [['postgres', 'CREATE TABLE orders (id int, cid int)', 'CREATE TABLE orders (cid int, id int)']] },
    { id: 'D_TABLE_CONSTRAINT', dialects: '*', stage: 'ddl', category: 'Logic', risk: 'High',
      title: 'Table constraint', template: 'Table constraint {change}: {before}{after}. Data that is accepted or rejected changes.', rationale: 'Keys and checks govern data validity and joins.',
      tests: [['postgres', 'CREATE TABLE orders (id int, cid int)', 'CREATE TABLE orders (id int, cid int, PRIMARY KEY (id))']] },

    /* ---------------- Hunk rules (priority order) ---------------- */
    { id: 'SEC_PRIVILEGE', dialects: '*', stage: 'hunk', category: 'Security', risk: 'High',
      title: 'Privilege change', template: 'Privilege change: {before} to {after}. Who can read or change data is different.',
      rationale: 'GRANT, REVOKE and DENY change access control.',
      match: function (h) { return (h.kind === 'grant' || hw(h, SEC_PRIV_W).length) ? {} : null; },
      tests: [['postgres', 'GRANT SELECT ON orders TO analyst', 'GRANT SELECT, UPDATE ON orders TO analyst']] },
    { id: 'SEC_CONTEXT', dialects: '*', stage: 'hunk', category: 'Security', risk: 'High',
      title: 'Security context', template: 'Security context changed: {before} to {after}. The code now runs with different privileges (definer, invoker or impersonation).',
      rationale: 'SECURITY DEFINER/INVOKER, AUTHID, SQL SECURITY, DEFINER= and EXECUTE AS decide whose privileges apply.',
      match: function (h) { return (hw(h, SEC_CTX_W).length || (hasW(h, set('EXECUTE')) && hasW(h, set('AS')))) ? {} : null; },
      tests: [['postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY INVOKER AS $$ SELECT 1 $$', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$'],
        ['oracle', 'CREATE OR REPLACE PROCEDURE p AUTHID DEFINER IS BEGIN NULL; END;', 'CREATE OR REPLACE PROCEDURE p AUTHID CURRENT_USER IS BEGIN NULL; END;'],
        ['tsql', 'CREATE PROCEDURE p AS SELECT 1', 'CREATE PROCEDURE p WITH EXECUTE AS OWNER AS SELECT 1']] },
    { id: 'P_DYNAMIC_SQL', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Dynamic SQL', template: 'Dynamic SQL changed: {before} to {after}. The statement text is built at run time; review the logic and the SQL injection risk.',
      rationale: 'EXECUTE IMMEDIATE, EXEC(@sql), sp_executesql, EXECUTE format() and PREPARE run strings as code.',
      match: function (h) { return (hw(h, DYN_W).length || near(h, set('IMMEDIATE SP_EXECUTESQL PREPARE'), 6) || (hasW(h, set('EXEC EXECUTE')) && h.group === 'routine')) ? {} : null; },
      tests: [['oracle', "BEGIN EXECUTE IMMEDIATE 'DELETE FROM orders WHERE id = 1'; END;", "BEGIN EXECUTE IMMEDIATE 'DELETE FROM orders WHERE id = ' || v_id; END;"],
        ['tsql', "CREATE PROCEDURE p AS BEGIN EXEC sp_executesql N'SELECT 1' END", "CREATE PROCEDURE p AS BEGIN EXEC sp_executesql N'SELECT 2' END"]] },
    { id: 'P_TRANSACTION', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Transaction control', template: 'Transaction control changed: {before} to {after}. Atomicity and what is rolled back on error change.',
      rationale: 'COMMIT, ROLLBACK, SAVEPOINT and autonomous transactions change durability boundaries.',
      match: function (h) { return hw(h, TXN_W).length ? {} : null; },
      tests: [['postgres', 'CREATE PROCEDURE p() LANGUAGE plpgsql AS $$ BEGIN UPDATE accounts SET b = 0; END $$', 'CREATE PROCEDURE p() LANGUAGE plpgsql AS $$ BEGIN UPDATE accounts SET b = 0; COMMIT; END $$']] },
    { id: 'P_EXCEPTION', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Exception handling', template: 'Error handling changed: {before} to {after}. Errors may now be swallowed, raised differently or handled by another path.',
      rationale: 'Exception blocks, handlers, TRY/CATCH and RAISE/THROW/SIGNAL change control flow on error.',
      match: function (h) { return (hw(h, EXC_W).length || near(h, set('RAISE SIGNAL THROW RESIGNAL'), 1)) ? {} : null; },
      tests: [['oracle', 'CREATE OR REPLACE PROCEDURE p IS BEGIN NULL; EXCEPTION WHEN OTHERS THEN RAISE; END;', 'CREATE OR REPLACE PROCEDURE p IS BEGIN NULL; EXCEPTION WHEN OTHERS THEN NULL; END;'],
        ['tsql', 'CREATE PROCEDURE p AS BEGIN TRY SELECT 1 END TRY BEGIN CATCH THROW; END CATCH', 'CREATE PROCEDURE p AS BEGIN TRY SELECT 1 END TRY BEGIN CATCH PRINT 1 END CATCH']] },
    { id: 'P_PARAMS', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Routine parameters', template: 'Parameters changed: {before} to {after}. Callers may break or bind values differently (names, modes, types or defaults).',
      rationale: 'The parameter list is the routine contract.',
      match: function (h) { return anyReg(h, 'params') ? {} : null; },
      tests: [['mysql', 'CREATE PROCEDURE p(IN a INT) BEGIN SELECT a; END', 'CREATE PROCEDURE p(INOUT a INT) BEGIN SELECT a; END'], ['postgres', 'CREATE FUNCTION f(a int DEFAULT 1) RETURNS int LANGUAGE sql AS $$ SELECT a $$', 'CREATE FUNCTION f(a int DEFAULT 2) RETURNS int LANGUAGE sql AS $$ SELECT a $$'],
        ['tsql', 'CREATE PROCEDURE p @a INT = 0 AS SELECT @a', 'CREATE PROCEDURE p @a BIGINT = 0 AS SELECT @a']] },
    { id: 'P_RETURNS', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Return type', template: 'Return type changed: {before} to {after}. Callers receive a different type or shape.',
      rationale: 'Return types are part of the function contract.',
      match: function (h) { return anyReg(h, 'returns') ? {} : null; },
      tests: [['postgres', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE FUNCTION f() RETURNS bigint LANGUAGE sql AS $$ SELECT 1 $$'],
        ['databricks', 'CREATE FUNCTION f(a INT) RETURNS INT RETURN a + 1', 'CREATE FUNCTION f(a INT) RETURNS BIGINT RETURN a + 1']] },
    { id: 'P_TRIGGER_EVENT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Trigger timing or event', template: 'Trigger timing, event or condition changed: {before} to {after}. The trigger fires at different times or for different rows.',
      rationale: 'BEFORE/AFTER, events and WHEN conditions decide when trigger code runs.',
      match: function (h) { return h.kind === 'trigger' && anyReg(h, 'header') ? {} : null; },
      tests: [['postgres', 'CREATE TRIGGER t BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION f()', 'CREATE TRIGGER t AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION f()']] },
    { id: 'D_CREATE_MODE', dialects: '*', stage: 'hunk', category: 'Structural', risk: 'Medium',
      title: 'Create mode', template: 'Create or drop mode changed: {before} to {after}. Deployment behaviour changes (replace silently, fail if exists, temporary object or stored results).',
      rationale: 'OR REPLACE, IF [NOT] EXISTS, TEMPORARY and MATERIALIZED change what the statement does to existing objects.',
      match: function (h) { return (Math.min(h.aS, h.bS) < 8 && hw(h, set('OR REPLACE TEMP TEMPORARY TRANSIENT SECURE MATERIALIZED IF EXISTS GLOBAL LOCAL ALTER')).length && /^(table|view|index|procedure|function|trigger|package|sequence|ddl|drop)$/.test(h.kind)) ? {} : null; },
      tests: [['snowflake', 'CREATE VIEW v AS SELECT 1 AS a', 'CREATE OR REPLACE VIEW v AS SELECT 1 AS a']] },
    { id: 'P_ROUTINE_OPTIONS', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Routine characteristics', template: 'Routine characteristics changed: {before} to {after}. Volatility, determinism or language marks affect caching, optimisation and correctness.',
      rationale: 'A wrong IMMUTABLE or DETERMINISTIC mark can return stale cached results.',
      match: function (h) { return (h.group === 'routine' && anyReg(h, 'header')) ? {} : null; },
      tests: [['postgres', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE sql VOLATILE AS $$ SELECT a $$', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT a $$']] },
    { id: 'P_CURSOR', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Cursor', template: 'Cursor handling changed: {before} to {after}. Rows fetched or loop termination may change.',
      rationale: 'Cursor declarations, OPEN/FETCH/CLOSE and bulk collection define row processing.',
      match: function (h) { return (h.group === 'routine' && hw(h, CURSOR_W).length) ? {} : null; },
      tests: [['oracle', 'CREATE OR REPLACE PROCEDURE p IS CURSOR c IS SELECT id FROM orders; BEGIN OPEN c; CLOSE c; END;', 'CREATE OR REPLACE PROCEDURE p IS CURSOR c IS SELECT id FROM orders; BEGIN OPEN c; END;']] },
    { id: 'P_CONTROL_FLOW', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Control flow', template: 'Control flow changed: {before} to {after}. Different branches or iterations run.',
      rationale: 'IF, loops, EXIT, RETURN and GOTO decide what code runs.',
      match: function (h) { return (h.group === 'routine' && (hw(h, CTRL_W).length && !(hw(h, set('ELSE')).length && hasW(h, set('CASE'))))) ? {} : null; },
      tests: [['postgres', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $$ BEGIN IF a > 0 THEN RETURN 1; END IF; RETURN 0; END $$', 'CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$']] },
    { id: 'P_DECLARE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Variable declaration', template: 'Variable declarations changed: {before} to {after}. Types, initial values or scope of variables differ.',
      rationale: 'Declared types and initial values affect every later use.',
      match: function (h) { return (h.group === 'routine' && (anyReg(h, 'declare') || hw(h, set('DECLARE')).length)) ? {} : null; },
      tests: [['oracle', 'CREATE OR REPLACE PROCEDURE p IS v NUMBER := 10; BEGIN NULL; END;', 'CREATE OR REPLACE PROCEDURE p IS v NUMBER := 20; BEGIN NULL; END;']] },
    { id: 'L_EXEC_COMMENT', dialects: ['mysql', 'mariadb', 'tidb', 'aurora_mysql', 'singlestore'], stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'MySQL executable comment', template: 'Executable comment changed: {before} to {after}. MySQL runs the text inside /*! */ (optionally version gated), so this is code.',
      rationale: 'MySQL executes /*! ... */ content; it is not a comment.',
      match: function (h) { return anyType(h, 'X') ? {} : null; },
      tests: [['mysql', 'SELECT /*! STRAIGHT_JOIN */ a FROM orders', 'SELECT a FROM orders']] },
    { id: 'PERF_HINT', dialects: '*', stage: 'hunk', category: 'Performance', risk: 'Low',
      title: 'Optimizer hint', template: 'Optimizer hint changed: {before} to {after}. Results should be the same, but the execution plan and run time can change a lot.',
      rationale: 'Oracle and MySQL /*+ */ hints, Spark hints and pg_hint_plan comments steer the optimizer. Not cosmetic.',
      match: function (h) { return anyType(h, 'H') ? {} : null; },
      tests: [['oracle', 'SELECT /*+ INDEX(o ix_orders) */ id FROM orders o', 'SELECT /*+ FULL(o) */ id FROM orders o'], ['mysql', 'SELECT a FROM orders', 'SELECT /*+ NO_INDEX(orders) */ a FROM orders'], ['databricks', 'SELECT a FROM orders o', 'SELECT /*+ BROADCAST(o) */ a FROM orders o']] },
    { id: 'L_LOCKING_HINT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Locking or isolation hint', template: 'Locking or isolation changed: {before} to {after}. NOLOCK and READPAST read uncommitted or skip locked rows, so results can differ.',
      rationale: 'Table hints such as NOLOCK change isolation and therefore results, not just speed.',
      match: function (h) { return hw(h, set('NOLOCK READPAST UPDLOCK HOLDLOCK TABLOCK ROWLOCK NOWAIT SKIP LOCKED SHARE READUNCOMMITTED')).length ? {} : null; },
      tests: [['tsql', 'SELECT id FROM orders', 'SELECT id FROM orders WITH (NOLOCK)']] },
    { id: 'PERF_QUERY_OPTION', dialects: '*', stage: 'hunk', category: 'Performance', risk: 'Low',
      title: 'Query option', template: 'Query option changed: {before} to {after}. Plan or resource use changes.',
      rationale: 'OPTION (RECOMPILE, MAXDOP...) affects execution, not results.',
      match: function (h) { return hw(h, set('OPTION RECOMPILE MAXDOP FORCESEEK FORCESCAN')).length ? {} : null; },
      tests: [['tsql', 'SELECT id FROM orders', 'SELECT id FROM orders OPTION (RECOMPILE)']] },
    // DDL hunk rules come before query rules for DDL statements
    { id: 'D_TYPE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Data type (DDL)', template: 'Data type changed: {before} to {after}. Conversion, storage and comparison semantics change.',
      rationale: 'Type changes in ALTER or other DDL affect stored data.',
      match: function (h) { return (h.group === 'ddl' && (hw(h, TYPES).length || TYPES[h.ctx.fn])) ? {} : null; },
      tests: [['postgres', 'ALTER TABLE orders ALTER COLUMN total TYPE numeric(10,2)', 'ALTER TABLE orders ALTER COLUMN total TYPE numeric(12,2)']] },
    { id: 'D_INDEX', dialects: '*', stage: 'hunk', category: 'Performance', risk: 'Medium',
      title: 'Index', template: 'Index definition changed: {before} to {after}. {detail}',
      rationale: 'Indexes change plans; UNIQUE indexes also change which data is accepted.',
      match: function (h) {
        if (!(h.kind === 'index' || (h.group === 'ddl' && hw(h, INDEX_W).length))) return null;
        return hw(h, set('UNIQUE')).length ? { detail: 'Uniqueness enforcement changed: duplicates are now rejected or allowed.', risk: 'High', category: 'Logic' } : { detail: 'Query plans and write cost change.' };
      },
      tests: [['postgres', 'CREATE INDEX ix_orders ON orders (cid)', 'CREATE INDEX ix_orders ON orders (cid, created_at)'], ['mysql', 'CREATE INDEX ix_o ON orders (cid)', 'CREATE UNIQUE INDEX ix_o ON orders (cid)']] },
    { id: 'D_PARTITION', dialects: '*', stage: 'hunk', category: 'Performance', risk: 'Medium',
      title: 'Partitioning or clustering', template: 'Partitioning, clustering or distribution changed: {before} to {after}. Data layout, pruning and cost change.',
      rationale: 'Physical layout options rarely change results but strongly affect performance and maintenance.',
      match: function (h) { return (h.group === 'ddl' && hw(h, PARTITION_W).length) ? {} : null; },
      tests: [['bigquery', 'CREATE TABLE ds.orders (id INT64, d DATE) PARTITION BY d', 'CREATE TABLE ds.orders (id INT64, d DATE) PARTITION BY d CLUSTER BY id'], ['redshift', 'CREATE TABLE orders (id int) DISTKEY(id)', 'CREATE TABLE orders (id int) DISTSTYLE EVEN']] },
    { id: 'D_CONSTRAINT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Constraint (DDL)', template: 'Constraint changed: {before} to {after}. Data that is accepted or rejected changes.',
      rationale: 'Keys, foreign keys and checks govern data validity.',
      match: function (h) { return (h.group === 'ddl' && (hw(h, CONSTRAINT_W).length || inFn(h, set('CHECK REFERENCES UNIQUE KEY')))) ? {} : null; },
      tests: [['oracle', 'ALTER TABLE orders ADD CONSTRAINT ck CHECK (total >= 0)', 'ALTER TABLE orders ADD CONSTRAINT ck CHECK (total > 0)']] },
    { id: 'D_COLLATION', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Collation', template: 'Collation changed: {before} to {after}. Case and accent sensitivity of comparisons, sorting and uniqueness change.',
      rationale: 'Collation defines string equality.',
      match: function (h) { return hw(h, set('COLLATE')).length || near(h, set('COLLATE'), 2) ? {} : null; },
      tests: [['tsql', 'SELECT id FROM orders WHERE note = \'a\' COLLATE Latin1_General_CI_AS', 'SELECT id FROM orders WHERE note = \'a\' COLLATE Latin1_General_CS_AS']] },
    { id: 'D_COMMENT_META', dialects: '*', stage: 'hunk', category: 'Structural', risk: 'Low',
      title: 'Object comment (metadata)', template: 'Stored object comment changed: {before} to {after}. Metadata only; no effect on data.',
      rationale: 'COMMENT ON and COMMENT clauses store documentation in the catalog. Not cosmetic because it changes catalog contents.',
      match: function (h) { return (h.kind === 'comment' || (near(h, set('COMMENT'), 3) && h.group === 'ddl')) ? {} : null; },
      tests: [['postgres', "COMMENT ON TABLE orders IS 'Orders'", "COMMENT ON TABLE orders IS 'Customer orders'"]] },
    { id: 'D_ALTER', dialects: '*', stage: 'hunk', category: 'Structural', risk: 'High',
      title: 'ALTER action', template: 'ALTER action changed: {before} to {after}. The schema change applied is different.',
      rationale: 'ALTER TABLE actions modify structure and data.',
      match: function (h) { return (h.kind === 'alter') ? {} : null; },
      tests: [['mysql', 'ALTER TABLE orders ADD COLUMN note TEXT', 'ALTER TABLE orders DROP COLUMN note']] },
    { id: 'D_DDL_OTHER', dialects: '*', stage: 'hunk', category: 'Structural', risk: 'Medium',
      title: 'DDL definition', template: 'DDL definition changed: {before} to {after}.',
      rationale: 'Other DDL changes alter object definitions.',
      match: function (h) { return (h.group === 'ddl' && h.kind !== 'grant') ? {} : null; },
      tests: [['postgres', 'CREATE SEQUENCE s START 1', 'CREATE SEQUENCE s START 100']] },
    // Query logic
    { id: 'L_SET_OP', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Set operation', template: 'Set operation changed from {before} to {after}: {impact}',
      rationale: 'UNION removes duplicates, UNION ALL keeps them; INTERSECT/EXCEPT/MINUS change which rows survive.',
      match: function (h) {
        var cw = hw(h, set('UNION INTERSECT EXCEPT MINUS ALL DISTINCT'));
        if (!cw.length) return null;
        var pa = phraseAt(h.A, h.aS, SETOP_W, set('ALL DISTINCT')), pb = phraseAt(h.B, h.bS, SETOP_W, set('ALL DISTINCT'));
        if (!/UNION|INTERSECT|EXCEPT|MINUS/.test(pa + pb)) return null;
        var imp = 'the rows returned change.';
        if (/^UNION( DISTINCT)?$/.test(pa) && pb === 'UNION ALL') imp = 'duplicates are no longer removed, so row counts can grow.';
        if (pa === 'UNION ALL' && /^UNION( DISTINCT)?$/.test(pb)) imp = 'duplicates are now removed (NULLs compare as equal here), which can drop legitimate repeated rows and adds a sort or hash step.';
        return { before: pa || '(none)', after: pb || '(none)', impact: imp };
      },
      tests: [['postgres', 'SELECT id FROM a UNION SELECT id FROM b', 'SELECT id FROM a UNION ALL SELECT id FROM b'], ['oracle', 'SELECT id FROM a UNION ALL SELECT id FROM b', 'SELECT id FROM a MINUS SELECT id FROM b']] },
    { id: 'L_JOIN_TYPE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Join type', template: '{before} changed to {after}: {impact}',
      rationale: 'The join type decides which unmatched rows are kept.',
      match: function (h) {
        if (!hw(h, JOIN_W).length) return null;
        function jt(arr, i) {
          var j = i; while (j < arr.length && j < i + 4 && arr[j].k !== 'K:JOIN') j++;
          var p = arr[j] && arr[j].k === 'K:JOIN' ? phraseAt(arr, j, JOIN_W) : phraseAt(arr, i, JOIN_W);
          if (!p) return '';
          return /^(JOIN|NATURAL JOIN)$/.test(p) ? p.replace('JOIN', 'INNER JOIN') : p;
        }
        var a = jt(h.A, h.aS), b = jt(h.B, h.bS);
        if (!a && !b) return null;
        var imp = 'the set of matched and unmatched rows changes.';
        if (/LEFT/.test(a) && /^INNER/.test(b)) imp = 'rows without a match will now disappear.';
        else if (/^INNER/.test(a) && /LEFT|RIGHT/.test(b)) imp = 'rows without a match will now be kept with NULLs in the other side, which can add rows and NULL values.';
        else if (/CROSS/.test(b)) imp = 'every row now pairs with every row (cartesian product).';
        else if (/FULL/.test(b)) imp = 'unmatched rows from both sides are now kept.';
        else if (/LEFT/.test(a) && /RIGHT/.test(b) || /RIGHT/.test(a) && /LEFT/.test(b)) imp = 'the preserved side switched.';
        return { before: a || '(no join)', after: b || '(no join)', impact: imp };
      },
      tests: [['postgres', 'SELECT o.id FROM orders o LEFT JOIN customers c ON o.cid = c.id', 'SELECT o.id FROM orders o INNER JOIN customers c ON o.cid = c.id'], ['tsql', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id', 'SELECT o.id FROM orders o LEFT JOIN customers c ON o.cid = c.id']] },
    { id: 'L_JOIN_COND', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Join condition', template: 'Join condition changed: {before} to {after}. Which rows match, and how many, can change.',
      rationale: 'ON and USING predicates define matches.',
      match: function (h) { return h.clause === 'on' ? {} : null; },
      tests: [['snowflake', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id', 'SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id AND c.active = 1']] },
    { id: 'L_DISTINCT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'DISTINCT', template: 'DISTINCT {action}: {impact}', rationale: 'DISTINCT removes duplicate rows.',
      match: function (h) {
        if (!hw(h, set('DISTINCT')).length || AGG[h.ctx.fn]) return null;
        var added = h.cnt.DISTINCT > 0;
        return { action: added ? 'added' : 'removed', impact: added ? 'duplicate rows are now removed, which can lower row counts.' : 'duplicate rows are now returned, which can raise row counts.' };
      },
      tests: [['bigquery', 'SELECT cid FROM ds.orders', 'SELECT DISTINCT cid FROM ds.orders']] },
    { id: 'L_LIMIT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Row limit', template: 'Row limit or offset changed: {before} to {after}. A different number of rows, or different rows, are returned.',
      rationale: 'LIMIT, TOP, FETCH FIRST, OFFSET and ROWNUM bound the result.',
      match: function (h) { return (hw(h, LIMIT_W).length || h.clause === 'limit' || hw(h, set('ROWNUM')).length || near(h, set('ROWNUM'), 3)) ? {} : null; },
      tests: [['mysql', 'SELECT id FROM orders ORDER BY id LIMIT 10', 'SELECT id FROM orders ORDER BY id LIMIT 20'], ['tsql', 'SELECT TOP 10 id FROM orders', 'SELECT TOP 5 id FROM orders'], ['oracle', 'SELECT id FROM orders FETCH FIRST 10 ROWS ONLY', 'SELECT id FROM orders FETCH FIRST 10 ROWS WITH TIES'], ['oracle', 'SELECT id FROM orders WHERE ROWNUM <= 10', 'SELECT id FROM orders WHERE ROWNUM <= 5']] },
    { id: 'L_STRING_CASE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'String literal case', template: 'String literal case changed: {before} to {after}. {impact}',
      rationale: 'Case inside string literals is data, never formatting.',
      match: function (h) {
        if (!single(h, 'S') || h.del[0].k.toLowerCase() !== h.ins[0].k.toLowerCase()) return null;
        var ci = h.d.family === 'mysql' || (h.d.family === 'tsql' && h.settings.tsqlCollation !== 'CS');
        return { risk: predRisk(h, 'High', 'Medium'), impact: 'Comparisons are case-sensitive under binary or case-sensitive collations, so matching rows or produced values change.' + (ci ? ' The default collation in ' + h.d.name + ' is often case-insensitive, so matches may survive, but stored and displayed values still change.' : '') };
      },
      tests: [['postgres', "SELECT id FROM orders WHERE status = 'Active'", "SELECT id FROM orders WHERE status = 'ACTIVE'"], ['snowflake', "SELECT 'Open' AS s", "SELECT 'OPEN' AS s"], ['mysql', "SELECT id FROM orders WHERE status = 'open'", "SELECT id FROM orders WHERE status = 'Open'"]] },
    { id: 'L_STRING_SPACE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Spacing inside string literal', template: 'Spacing inside a string literal changed: {before} to {after}. Values and comparisons differ.',
      rationale: 'Whitespace inside strings is data.',
      match: function (h) { return single(h, 'S') && h.del[0].k.replace(/\s+/g, '') === h.ins[0].k.replace(/\s+/g, '') ? { risk: predRisk(h, 'High', 'Medium') } : null; },
      tests: [['oracle', "SELECT id FROM orders WHERE note = 'a b'", "SELECT id FROM orders WHERE note = 'a  b'"]] },
    { id: 'L_QUOTED_IDENT', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Quoted identifier', template: 'Quoted identifier changed: {before} to {after}. Quoted names are matched exactly, so this can refer to a different column or object, or fail.{note}',
      rationale: 'Case and spacing inside quoted identifiers are significant by policy (exactly significant in PostgreSQL, Oracle, Snowflake).',
      match: function (h) {
        if (!(h.del.length === 1 && h.ins.length === 1 && ctypeOf(h.del[0].k) === 'I' && ctypeOf(h.ins[0].k) === 'I' && (h.del[0].q || h.ins[0].q))) return null;
        var note = '';
        if (h.d.id === 'redshift') note = ' Note: Redshift folds quoted identifiers to lower case unless enable_case_sensitive_identifier is on; flagged by policy.';
        if (h.d.id === 'duckdb') note = ' Note: DuckDB resolves quoted identifiers case-insensitively; flagged by policy.';
        if (h.d.family === 'tsql' || h.d.family === 'mysql' || h.d.family === 'databricks') note = ' Note: in ' + h.d.name + ' quoting does not by itself make names case sensitive; flagged by policy because the name text changed.';
        return { note: note };
      },
      tests: [['postgres', 'SELECT "Total" FROM orders', 'SELECT "total" FROM orders'], ['snowflake', 'SELECT "OrderId" FROM orders', 'SELECT "ORDERID" FROM orders'], ['oracle', 'SELECT "Order Id" FROM orders', 'SELECT "Order  Id" FROM orders']] },
    { id: 'L_IDENT_CASE_SENSITIVE', dialects: ['mysql', 'mariadb', 'tidb', 'aurora_mysql', 'singlestore', 'bigquery', 'tsql', 'synapse', 'azuresql'], stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Identifier case in a case sensitive position', template: 'Identifier case changed: {before} to {after}. {rule}',
      rationale: 'Table names in MySQL with lower_case_table_names=0, BigQuery dataset and table names, and identifiers under case sensitive SQL Server collations are case sensitive.',
      match: function (h) {
        if (!(single(h, 'I') && !h.del[0].q && !h.ins[0].q && h.del[0].k.toLowerCase() === h.ins[0].k.toLowerCase())) return null;
        return { rule: caseRuleText(h.d, h.settings, true) };
      },
      tests: [['mysql', 'SELECT id FROM Orders', 'SELECT id FROM orders'], ['bigquery', 'SELECT id FROM ds.Orders', 'SELECT id FROM ds.orders']] },
    { id: 'L_CASE_FUNC', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Case or trim function', template: '{fn} {action}: {before} to {after}. Case or whitespace normalisation of values changes, so comparisons and output differ.',
      rationale: 'UPPER, LOWER, INITCAP and TRIM change values.',
      match: function (h) {
        var c = hw(h, CASEFN); if (!c.length) return null;
        var add = h.cnt[c[0]] > 0;
        return { fn: c.join(', '), action: c.length > 1 ? 'changed' : (add ? 'added' : 'removed'), risk: predRisk(h, 'High', 'Medium') };
      },
      tests: [['postgres', "SELECT id FROM customers WHERE email = 'x'", "SELECT id FROM customers WHERE LOWER(email) = 'x'"], ['oracle', 'SELECT UPPER(name) FROM customers', 'SELECT name FROM customers'], ['tsql', 'SELECT LTRIM(name) FROM customers', 'SELECT TRIM(name) FROM customers']] },
    { id: 'L_NULL_FUNC', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'NULL handling function', template: 'NULL handling changed: {before} to {after}. {impact}',
      rationale: 'NVL, COALESCE, IFNULL, ISNULL, NVL2 and NULLIF decide what NULL becomes.',
      match: function (h) {
        var c = hw(h, NULLFN); if (!c.length && !inFn(h, NULLFN)) return null;
        if (h.del.length === 1 && h.ins.length === 1 && NULLFN_SWAP[h.del[0].w] && NULLFN_SWAP[h.ins[0].w]) {
          return { uncertain: true, risk: 'Low', impact: 'Possibly equivalent, verify: with two arguments these usually return the same value, but type resolution differs (SQL Server ISNULL uses the first argument type and can truncate; Oracle NVL evaluates both arguments; COALESCE short circuits).' };
        }
        return { risk: predRisk(h, 'High', 'Medium'), impact: 'Rows with NULL values produce different results or are filtered differently.' };
      },
      tests: [['oracle', 'SELECT NVL(discount, 0) FROM orders', 'SELECT COALESCE(discount, 0) FROM orders'], ['postgres', 'SELECT total FROM orders', 'SELECT COALESCE(total, 0) FROM orders'], ['mysql', 'SELECT IFNULL(a, 0) FROM orders', 'SELECT IFNULL(a, 1) FROM orders'], ['oracle', 'SELECT NVL2(a, 1, 0) FROM orders', 'SELECT NVL(a, 0) FROM orders'], ['tsql', 'SELECT NULLIF(a, 0) FROM orders', 'SELECT a FROM orders']] },
    { id: 'L_NULL_PRED', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'NULL predicate', template: 'NULL test changed: {before} to {after}. {impact}',
      rationale: 'IS NULL, IS NOT NULL and = NULL behave very differently under three valued logic.',
      match: function (h) {
        if (!hw(h, set('NULL IS')).length && !(hw(h, set('NOT')).length && near(h, set('NULL IS'), 2))) return null;
        var bad = /(=|<>|!=)\s*NULL\b/i.test(h.afterCtx) && !/(=|<>|!=)\s*NULL\b/i.test(h.beforeCtx);
        return { impact: bad ? 'Comparing with = NULL or <> NULL is never true, so no rows match.' : 'Rows with NULL values are filtered differently.' };
      },
      tests: [['postgres', 'SELECT id FROM orders WHERE shipped IS NULL', 'SELECT id FROM orders WHERE shipped IS NOT NULL'], ['tsql', 'SELECT id FROM orders WHERE shipped IS NULL', 'SELECT id FROM orders WHERE shipped = NULL']] },
    { id: 'L_AGGREGATE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Aggregate', template: 'Aggregate changed: {before} to {after}. {impact}',
      rationale: 'Aggregates define computed values; COUNT(col) skips NULLs, COUNT(*) does not.',
      match: function (h) {
        var c = hw(h, AGG), f = inFn(h, AGG);
        if (!c.length && !f) return null;
        var imp = 'Computed values change.';
        if (/COUNT\s*\(\s*\*\s*\)/i.test(h.before + ' ' + h.beforeCtx) && f === 'COUNT') imp = 'COUNT(column) skips NULLs while COUNT(*) counts every row, so counts can drop.';
        if (hasW(h, set('DISTINCT'))) imp = 'DISTINCT inside the aggregate changed, so duplicates are counted or summed differently.';
        return { impact: imp };
      },
      tests: [['postgres', 'SELECT COUNT(*) FROM orders', 'SELECT COUNT(shipped) FROM orders'], ['mysql', 'SELECT SUM(total) FROM orders', 'SELECT AVG(total) FROM orders'], ['snowflake', 'SELECT COUNT(cid) FROM orders', 'SELECT COUNT(DISTINCT cid) FROM orders']] },
    { id: 'L_WINDOW', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Window function or frame', template: 'Window definition changed: {before} to {after}. {impact}',
      rationale: 'PARTITION BY, ORDER BY and the frame decide which rows each window value sees.',
      match: function (h) {
        if (!(hw(h, WINDOW_W).length || inFn(h, set('OVER')) || h.clause === 'partition')) return null;
        var imp = 'Running totals, rankings or offsets are computed over different rows.';
        if (hw(h, set('ROWS RANGE GROUPS')).length) imp = 'ROWS and RANGE frames differ when ORDER BY values tie: RANGE includes all peer rows.';
        return { impact: imp };
      },
      tests: [['postgres', 'SELECT SUM(t) OVER (ORDER BY d ROWS UNBOUNDED PRECEDING) FROM orders', 'SELECT SUM(t) OVER (ORDER BY d RANGE UNBOUNDED PRECEDING) FROM orders'], ['snowflake', 'SELECT ROW_NUMBER() OVER (PARTITION BY cid ORDER BY d) FROM orders', 'SELECT ROW_NUMBER() OVER (PARTITION BY cid, region ORDER BY d) FROM orders'], ['tsql', 'SELECT RANK() OVER (ORDER BY t) FROM orders', 'SELECT DENSE_RANK() OVER (ORDER BY t) FROM orders']] },
    { id: 'P_CALL', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Call to another object', template: 'Call changed: {before} to {after}. A different routine runs or receives different arguments.',
      rationale: 'Calls to other procedures and functions bring in their logic.',
      match: function (h) { return ((h.group === 'routine' || h.kind === 'call') && (hw(h, set('CALL EXEC EXECUTE PERFORM')).length || (h.kind === 'call') || (anyType(h, 'F') && !hasW(h, BUILTIN_FUNCS)))) ? {} : null; },
      tests: [['mysql', 'CREATE PROCEDURE p() BEGIN CALL audit_orders(1); END', 'CREATE PROCEDURE p() BEGIN CALL audit_accounts(1); END']] },
    { id: 'L_GROUP_BY', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Grouping', template: 'Grouping changed: {before} to {after}. The number of output rows and the aggregate values change.',
      rationale: 'GROUP BY defines the output grain.',
      match: function (h) { return h.clause === 'group' ? {} : null; },
      tests: [['postgres', 'SELECT cid, COUNT(*) FROM orders GROUP BY cid', 'SELECT cid, COUNT(*) FROM orders GROUP BY cid, region'], ['trino', 'SELECT a, COUNT(*) FROM orders GROUP BY ROLLUP (a, b)', 'SELECT a, COUNT(*) FROM orders GROUP BY ROLLUP (b, a)']] },
    { id: 'L_HAVING', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'HAVING filter', template: 'Group filter changed: {before} to {after}. Different groups are returned.',
      rationale: 'HAVING filters aggregated groups.',
      match: function (h) { return h.clause === 'having' ? {} : null; },
      tests: [['mysql', 'SELECT cid FROM orders GROUP BY cid HAVING COUNT(*) > 1', 'SELECT cid FROM orders GROUP BY cid HAVING COUNT(*) > 2']] },
    { id: 'L_ORDER_BY', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Sort order', template: 'Sort order changed: {before} to {after}. {impact}',
      rationale: 'ORDER BY decides row order and, with a row limit, which rows are returned.',
      match: function (h) {
        if (h.clause !== 'order') return null;
        var imp = 'Consumers that rely on row order see a different order.';
        if (hasW(h, set('NULLS FIRST LAST'))) imp = 'NULL placement changed.';
        return h.hasLimit ? { risk: 'High', impact: imp + ' Because the result is limited, different rows are returned.' } : { impact: imp };
      },
      tests: [['postgres', 'SELECT id FROM orders ORDER BY created_at', 'SELECT id FROM orders ORDER BY created_at DESC'], ['tsql', 'SELECT TOP 1 id FROM orders ORDER BY d', 'SELECT TOP 1 id FROM orders ORDER BY d DESC']] },
    { id: 'L_IMPLICIT_CONV', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Literal type (implicit conversion)', template: 'Literal type changed: {before} to {after}. Implicit conversion may change comparison results, prevent index use or fail on non-numeric data.',
      rationale: 'Comparing a column with a string versus a number triggers different implicit casts per dialect.',
      match: function (h) {
        if (!(h.del.length === 1 && h.ins.length === 1)) return null;
        var a = ctypeOf(h.del[0].k), b = ctypeOf(h.ins[0].k);
        return ((a === 'S' && b === 'N') || (a === 'N' && b === 'S')) ? { risk: predRisk(h, 'High', 'Medium') } : null;
      },
      tests: [['mysql', "SELECT id FROM orders WHERE code = '5'", 'SELECT id FROM orders WHERE code = 5']] },
    { id: 'L_CAST', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Type conversion', template: 'Type conversion changed: {before} to {after}. Values may be rounded, truncated, or fail to convert.',
      rationale: 'CAST, ::, CONVERT, TRY_CAST and SAFE_CAST change data types and error behaviour.',
      match: function (h) { return (hw(h, CAST_W).length || inFn(h, CAST_W) || hasW(h, TYPES) || TYPES[h.ctx.fn] || h.all.some(function (x) { return x.k === 'O:::'; })) ? { risk: predRisk(h, 'High', 'Medium') } : null; },
      tests: [['postgres', 'SELECT total::int FROM orders', 'SELECT total::numeric(10,2) FROM orders'], ['tsql', 'SELECT CAST(total AS INT) FROM orders', 'SELECT TRY_CAST(total AS INT) FROM orders'], ['bigquery', 'SELECT CAST(x AS INT64) FROM ds.t', 'SELECT SAFE_CAST(x AS INT64) FROM ds.t']] },
    { id: 'L_DATETIME', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Date or time handling', template: 'Date or time handling changed: {before} to {after}. Boundaries, units or time zones shift results.',
      rationale: 'Date arithmetic, truncation, current time functions and time zone conversion are frequent sources of silent errors.',
      match: function (h) { return (hw(h, DATETIME_W).length || inFn(h, DATETIME_W) || near(h, set('DATE TIMESTAMP INTERVAL ZONE'), 2)) ? {} : null; },
      tests: [['snowflake', "SELECT DATEADD(day, 7, d) FROM orders", "SELECT DATEADD(month, 7, d) FROM orders"], ['postgres', "SELECT created_at AT TIME ZONE 'UTC' FROM orders", "SELECT created_at AT TIME ZONE 'Europe/London' FROM orders"], ['oracle', 'SELECT SYSDATE FROM dual', 'SELECT SYSTIMESTAMP FROM dual'], ['bigquery', "SELECT DATE_TRUNC(d, MONTH) FROM ds.t", "SELECT DATE_TRUNC(d, WEEK) FROM ds.t"]] },
    { id: 'L_ROUNDING', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Rounding or precision', template: 'Rounding or precision changed: {before} to {after}. Numeric results change.',
      rationale: 'ROUND, TRUNC, CEIL and FLOOR change values; half rounding rules differ by dialect.',
      match: function (h) { return (hw(h, ROUND_W).length || inFn(h, ROUND_W)) ? {} : null; },
      tests: [['mysql', 'SELECT ROUND(total, 2) FROM orders', 'SELECT ROUND(total, 0) FROM orders'], ['oracle', 'SELECT TRUNC(total) FROM orders', 'SELECT ROUND(total) FROM orders']] },
    { id: 'L_CASE_EXPR', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'CASE expression', template: 'CASE expression changed: {before} to {after}. Values produced for some rows change.',
      rationale: 'CASE branches map inputs to outputs.',
      match: function (h) { return hw(h, set('CASE WHEN THEN ELSE END DECODE IIF IFF')).length ? { risk: predRisk(h, 'High', 'Medium') } : null; },
      tests: [["postgres", "SELECT CASE WHEN t > 100 THEN 'big' ELSE 'small' END FROM orders", "SELECT CASE WHEN t > 100 THEN 'big' WHEN t > 50 THEN 'mid' ELSE 'small' END FROM orders"]] },
    { id: 'L_BOOL_OP', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Boolean logic', template: 'Boolean logic changed: {before} to {after}. Conditions are combined differently, so different rows pass.',
      rationale: 'AND, OR and NOT define filter logic.',
      match: function (h) {
        if (hw(h, set('AND OR NOT')).length) return { risk: predRisk(h, 'High', 'Medium') };
        if (h.all.length && h.all.every(function (x) { return x.k === 'P:(' || x.k === 'P:)'; })) return { risk: predRisk(h, 'High', 'Medium'), before: h.before || '(no parenthesis)', after: (h.after || '(no parenthesis)') + ' (parentheses that change operator precedence)' };
        return null;
      },
      tests: [['postgres', 'SELECT id FROM orders WHERE a = 1 AND b = 2', 'SELECT id FROM orders WHERE a = 1 OR b = 2'], ['postgres', 'SELECT id FROM orders WHERE (a = 1 OR b = 2) AND c = 3', 'SELECT id FROM orders WHERE a = 1 OR b = 2 AND c = 3']] },
    { id: 'L_OPERATOR', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Operator', template: 'Operator changed: {before} to {after}. {impact}',
      rationale: 'Comparison and arithmetic operators define predicates and values.',
      match: function (h) {
        var ops = h.all.filter(function (x) { return ctypeOf(x.k) === 'O'; });
        var kw = hw(h, set('LIKE ILIKE RLIKE IN BETWEEN EXISTS ANY ALL SOME REGEXP SIMILAR'));
        if (!ops.length && !kw.length) return null;
        var a = h.before, b = h.after, imp = 'Values or matching rows change.';
        if ((/^>$/.test(a) && /^>=$/.test(b)) || (/^<$/.test(a) && /^<=$/.test(b))) imp = 'Boundary rows equal to the value are now included.';
        else if ((/^>=$/.test(a) && /^>$/.test(b)) || (/^<=$/.test(a) && /^<$/.test(b))) imp = 'Boundary rows equal to the value are now excluded.';
        else if (kw.indexOf('LIKE') >= 0 || kw.indexOf('ILIKE') >= 0) imp = 'Pattern matching and exact matching differ (wildcards, case and trailing spaces).';
        else if (kw.indexOf('IN') >= 0 && hasW(h, set('NOT'))) imp = 'NOT IN returns no rows when the list or subquery contains NULL.';
        return { impact: imp, risk: predRisk(h, 'High', 'Medium') };
      },
      tests: [['postgres', 'SELECT id FROM orders WHERE total > 100', 'SELECT id FROM orders WHERE total >= 100'], ['oracle', "SELECT id FROM customers WHERE name = 'A'", "SELECT id FROM customers WHERE name LIKE 'A'"], ['mysql', 'SELECT a + b FROM orders', 'SELECT a - b FROM orders']] },
    { id: 'L_DML', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Data modification', template: 'Data modification changed: {before} to {after}. Different rows or values are written.',
      rationale: 'INSERT, UPDATE, DELETE and MERGE change stored data.',
      match: function (h) { return (h.kind === 'dml' && (hw(h, DML_W).length || /^(set|values|into)$/.test(h.clause))) ? {} : null; },
      tests: [['postgres', 'UPDATE accounts SET status = 1 WHERE id = 1', 'UPDATE accounts SET status = 2 WHERE id = 1'], ['mysql', 'INSERT INTO accounts (id, b) VALUES (1, 2)', 'INSERT INTO accounts (id, c) VALUES (1, 2)']] },
    { id: 'L_ALIAS', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Output column name', template: 'Output column name changed: {before} to {after}. Consumers that read columns by name will break.',
      rationale: 'Column aliases define output names.',
      match: function (h) { return h.all.some(function (x) { return x.alias; }) ? {} : null; },
      tests: [['tsql', 'SELECT total AS amount FROM orders', 'SELECT total AS order_total FROM orders']] },
    { id: 'L_LITERAL', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Literal value', template: 'Literal value changed: {before} to {after}.',
      rationale: 'Literals are data.',
      match: function (h) { return (anyType(h, 'S') || anyType(h, 'N')) ? { risk: predRisk(h, 'High', 'Medium') } : null; },
      tests: [['postgres', "SELECT id FROM orders WHERE status = 'open'", "SELECT id FROM orders WHERE status = 'closed'"], ['postgres', 'SELECT id FROM orders WHERE total > 100', 'SELECT id FROM orders WHERE total > 200']] },
    { id: 'L_FROM', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Source object', template: 'Source changed: {before} to {after}. Data is read from a different table, view or subquery.',
      rationale: 'FROM and JOIN sources define the input rows.',
      match: function (h) { return /^(from|join|into)$/.test(h.clause) ? {} : null; },
      tests: [['trino', 'SELECT id FROM orders', 'SELECT id FROM orders_archive']] },
    { id: 'L_WHERE', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'High',
      title: 'Filter', template: 'Filter changed: {before} to {after}. Different rows pass the filter.',
      rationale: 'WHERE, QUALIFY and CONNECT BY decide which rows are kept.',
      match: function (h) { return /^(where|qualify|connect)$/.test(h.clause) ? {} : null; },
      tests: [['postgres', 'SELECT id FROM orders WHERE region = cid', 'SELECT id FROM orders WHERE region = sid']] },
    { id: 'L_SELECT_LIST', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Selected columns', template: 'Selected columns or expressions changed: {before} to {after}. The result shape or values change.',
      rationale: 'The select list defines output.',
      match: function (h) { return h.clause === 'select' ? {} : null; },
      tests: [['postgres', 'SELECT id FROM orders', 'SELECT id, total FROM orders']] },
    { id: 'L_FUNCTION', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Function call', template: 'Function call changed: {before} to {after}.',
      rationale: 'Functions compute values.', match: function (h) { return anyType(h, 'F') ? {} : null; },
      tests: [] },
    { id: 'L_GENERIC', dialects: '*', stage: 'hunk', category: 'Logic', risk: 'Medium',
      title: 'Code changed', template: 'Code changed: {before} to {after}. Cannot prove equivalence.',
      rationale: 'Fallback: any token difference not covered by a more specific rule is a logic change.',
      match: function () { return {}; }, tests: [['postgres', 'SET search_path = a', 'SET search_path = b']] }
  ];
  var RULE_BY_ID = {};
  RULES.forEach(function (r) { RULE_BY_ID[r.id] = r; });

  function caseRuleText(d, settings, sensitive) {
    settings = settings || {};
    var n = d.name;
    switch (d.lex.fold) {
      case 'lower': return d.id === 'redshift' ? 'Amazon Redshift folds identifiers to lower case (quoted ones too unless enable_case_sensitive_identifier is on).' :
        n + ' folds unquoted identifiers to lower case, so Orders and orders name the same object.';
      case 'upper': return n + ' resolves unquoted identifiers as upper case, so orders and ORDERS name the same object.';
      case 'ci': return n + ' resolves unquoted identifiers case-insensitively.';
      case 'collation': return settings.tsqlCollation === 'CS' ? 'Setting: case-sensitive collation (CS). SQL Server identifier matching follows the database collation, so a different case names a different object.' :
        'SQL Server identifier matching follows the database collation; assumed case-insensitive (CI), the common default. Change the collation setting if your database is CS.';
      case 'mysql': return sensitive ? 'MySQL table names (and table aliases) are case-sensitive when lower_case_table_names=0, the Linux default (current setting: ' + (settings.mysqlLowerCaseTableNames || 0) + ').' :
        'MySQL column names and column aliases are case-insensitive on all platforms; table names are compared case-insensitively only when lower_case_table_names is 1 or 2 (current setting: ' + (settings.mysqlLowerCaseTableNames || 0) + ').';
      case 'bigquery': return sensitive ? 'BigQuery dataset and table names are case-sensitive unless the dataset has is_case_insensitive set (current setting: ' + (settings.bigqueryCaseInsensitive ? 'true' : 'false') + ').' :
        'BigQuery column names are case-insensitive; dataset and table names follow the is_case_insensitive setting.';
      default: return n + ' identifier rule.';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Analysis                                                            */
  /* ------------------------------------------------------------------ */
  var MAX_LINES = 20000, MAX_CHARS = 2000000;
  var RISK_ORDER = { None: 0, Low: 1, Medium: 2, High: 3 };
  var GENERIC_RULES = set('L_LITERAL L_FROM L_WHERE L_SELECT_LIST L_FUNCTION L_GENERIC D_DDL_OTHER P_CALL L_ALIAS');
  var CATEGORY_BY_GROUP = { query: 'Logic', view: 'Structural', ddl: 'Structural', routine: 'Structural', other: 'Logic' };

  function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
  function fill(tpl, vars) { return tpl.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''; }); }
  function clip(s, n) { s = collapse(s || ''); return s.length > n ? s.slice(0, n - 3) + '...' : s; }
  function tokText(text, toks) {
    var t = toks.filter(function (x) { return x && x.tok && x.tok.s !== undefined; });
    if (!t.length) return '';
    var inc = true;
    for (var i = 1; i < t.length; i++) if (t[i].tok.s < t[i - 1].tok.e) { inc = false; break; }
    if (inc && t[t.length - 1].tok.e - t[0].tok.s < 400) return text.slice(t[0].tok.s, t[t.length - 1].tok.e);
    return t.map(function (x) { return x.tok.v; }).join(' ');
  }
  function lineRange(toks, fallbackArr, idx) {
    var lo = Infinity, hi = -Infinity;
    toks.forEach(function (x) { if (x && x.tok && x.tok.l) { lo = Math.min(lo, x.tok.l); hi = Math.max(hi, x.tok.el || x.tok.l); } });
    if (lo === Infinity && fallbackArr) {
      var n = fallbackArr[Math.max(0, Math.min(fallbackArr.length - 1, idx))] || fallbackArr[idx - 1];
      if (n && n.tok) return { from: n.tok.l, to: n.tok.l, point: true };
      return null;
    }
    return lo === Infinity ? null : { from: lo, to: hi };
  }

  function makeItem(ruleId, vars, aToks, bToks, ctx, extra) {
    var r = RULE_BY_ID[ruleId];
    vars = vars || {};
    var before = vars.before !== undefined ? vars.before : clip(tokText(ctx.textA, aToks || []), 120) || '(nothing)';
    var after = vars.after !== undefined ? vars.after : clip(tokText(ctx.textB, bToks || []), 120) || '(nothing)';
    var v = {}; for (var k in vars) v[k] = vars[k];
    v.before = before; v.after = after; v.dialect = ctx.d.name;
    var it = {
      rule: ruleId, category: (extra && extra.category) || vars.category || r.category, risk: (extra && extra.risk) || vars.risk || r.risk,
      likely: !!r.likely, uncertain: !!(r.uncertain || vars.uncertain || (extra && extra.uncertain)),
      title: r.title, text: fill(r.template, v), rationale: r.rationale,
      object: ctx.label, before: before, after: after,
      a: lineRange(aToks || [], ctx.A, ctx.aIdx), b: lineRange(bToks || [], ctx.B, ctx.bIdx),
      aToks: aToks || [], bToks: bToks || []
    };
    if (extra && extra.also) it.also = extra.also;
    return it;
  }

  function prepHunk(hk, A, B, ctx) {
    var del = A.slice(hk.aS, hk.aE), ins = B.slice(hk.bS, hk.bE);
    var cnt = {};
    del.forEach(function (x) { if (x.w) cnt[x.w] = (cnt[x.w] || 0) - 1; });
    ins.forEach(function (x) { if (x.w) cnt[x.w] = (cnt[x.w] || 0) + 1; });
    var c = del[0] || ins[0] || A[hk.aS] || B[hk.bS] || A[hk.aS - 1] || B[hk.bS - 1];
    var bc = A.slice(Math.max(0, hk.aS - 4), Math.min(A.length, hk.aE + 4));
    return {
      del: del, ins: ins, all: del.concat(ins), cnt: cnt, ctx: c, clause: c ? c.cl : '', A: A, B: B,
      aS: hk.aS, aE: hk.aE, bS: hk.bS, bE: hk.bE, kind: ctx.kind, group: ctx.group, d: ctx.d, settings: ctx.settings,
      hasLimit: ctx.hasLimit, before: collapse(tokText(ctx.textA, del)), after: collapse(tokText(ctx.textB, ins)),
      beforeCtx: collapse(tokText(ctx.textA, bc)), afterCtx: collapse(tokText(ctx.textB, B.slice(Math.max(0, hk.bS - 4), Math.min(B.length, hk.bE + 4))))
    };
  }
  function ruleApplies(r, d) { return r.dialects === '*' || r.dialects.indexOf(d.id) >= 0; }
  function classifyHunk(h, ctx) {
    var primary = null, pv = null, also = [];
    for (var i = 0; i < RULES.length; i++) {
      var r = RULES[i];
      if (r.stage !== 'hunk' || !ruleApplies(r, h.d)) continue;
      var v = r.match(h);
      if (!v) continue;
      if (!primary) { primary = r; pv = v; }
      else if (!GENERIC_RULES[r.id]) also.push({ id: r.id, risk: v.risk || r.risk });
    }
    var risk = pv.risk || primary.risk;
    also.forEach(function (x) { if (RISK_ORDER[x.risk] > RISK_ORDER[risk] && !pv.uncertain) risk = x.risk; });
    var vars = {}; for (var k in pv) vars[k] = pv[k];
    vars.risk = risk;
    if (!vars.before) vars.before = clip(h.before, 120) || '(nothing)';
    if (!vars.after) vars.after = clip(h.after, 120) || '(nothing)';
    var c2 = { textA: ctx.textA, textB: ctx.textB, d: ctx.d, label: ctx.label, A: h.A, B: h.B, aIdx: h.aS, bIdx: h.bS };
    return makeItem(primary.id, vars, h.del, h.ins, c2, { also: also.map(function (x) { return x.id; }) });
  }

  function countSubq(arr) {
    var n = 0, j = 0;
    for (var i = 0; i < arr.length - 2; i++) {
      if ((arr[i].k === 'K:IN' || arr[i].k === 'K:EXISTS') && arr[i + 1].k === 'P:(' && arr[i + 2].k === 'K:SELECT') n++;
      if (arr[i].k === 'K:JOIN') j++;
    }
    for (var q = Math.max(0, arr.length - 2); q < arr.length; q++) if (arr[q].k === 'K:JOIN') j++;
    return { sub: n, join: j };
  }

  function analyzePair(sideA, sideB, sa, sb, d, settings, res) {
    var ca = canon(sideA, sa, d, settings), cb = canon(sideB, sb, d, settings);
    var label = sb.label || sa.label;
    var ctx = { textA: sideA.text, textB: sideB.text, d: d, settings: settings, label: label, kind: sa.kind === sb.kind ? sa.kind : sb.kind,
      group: sb.group, hasLimit: false };
    var items = [], depth = 'token', notes = [];
    var A = redepth(ca.arr), B = redepth(cb.arr);
    ctx.hasLimit = A.concat(B).some(function (x) { return LIMIT_W[x.w] || x.w === 'ROWNUM'; });
    var pairCtx = { textA: ctx.textA, textB: ctx.textB, d: d, label: label, A: A, B: B, aIdx: 0, bIdx: 0 };
    if (sa.errors && sa.errors.length || sb.errors && sb.errors.length) {
      depth = 'limited'; notes.push('Lexer error: ' + (sa.errors[0] || sb.errors[0]).msg);
      if (sa.text !== sb.text) items.push(makeItem('S_LEX_ERROR', { detail: (sa.errors[0] || sb.errors[0]).msg.toLowerCase() }, A.slice(0, 1), B.slice(0, 1), pairCtx));
    }
    if (ca.opaque || cb.opaque) {
      depth = 'limited'; notes.push('Routine body in ' + (ca.opaque || cb.opaque) + ' compared as text');
    }
    var reconciled = false;
    if (sa.kind === 'table' && sb.kind === 'table') {
      var rt = reconcileTable(A, B);
      if (rt) {
        rt.items.forEach(function (x) { items.push(makeItem(x.rule, x.vars, x.a, x.b, pairCtx, { risk: x.risk, uncertain: x.uncertain })); });
        A = redepth(rt.a); B = redepth(rt.b);
      }
    }
    var rc = reconcile(A, B, { d: d });
    rc.items.forEach(function (x) { items.push(makeItem(x.rule, x.vars, x.a, x.b, pairCtx)); if (x.rule !== 'L_CTE_DEPENDENCY') reconciled = true; });
    A = rc.a; B = rc.b;
    var ka = A.map(function (x) { return x.k; }), kb = B.map(function (x) { return x.k; });
    var dk = diffKeys(ka, kb);
    if (dk.stats.replaced) { depth = 'limited'; notes.push('Very large difference; part of the statement was compared as a whole block'); }
    var hs = hunks(dk.m, A.length, B.length, 1);
    // subquery to join rewrite
    var sqA = countSubq(A), sqB = countSubq(B), rewrite = null;
    if ((sqA.sub > sqB.sub && sqB.join > sqA.join) || (sqB.sub > sqA.sub && sqA.join > sqB.join)) rewrite = { a: [], b: [] };
    hs.forEach(function (hk) {
      var h = prepHunk(hk, A, B, ctx);
      if (rewrite && /^(where|from|join|on|select)$/.test(h.clause) && h.clause !== 'select' || (rewrite && h.all.some(function (x) { return x.k === 'K:SELECT' || x.k === 'K:JOIN'; }))) {
        rewrite.a = rewrite.a.concat(h.del); rewrite.b = rewrite.b.concat(h.ins); return;
      }
      if (ca.opaque || cb.opaque) {
        if (h.all.some(function (x) { return x.k.indexOf('S:$') === 0; })) { items.push(makeItem('S_OPAQUE_BODY', { lang: ca.opaque || cb.opaque }, h.del, h.ins, pairCtx)); return; }
      }
      items.push(classifyHunk(h, ctx));
    });
    if (rewrite && (rewrite.a.length || rewrite.b.length)) items.push(makeItem('L_SUBQUERY_JOIN', {}, rewrite.a, rewrite.b, pairCtx));
    // cosmetic reporting from matched canonical pairs
    var cos = {};
    function addCos(rule, ta, tb, ex) {
      var c = cos[rule] || (cos[rule] = { a: [], b: [], n: 0, ex: [] });
      if (ta) c.a.push(ta); if (tb) c.b.push(tb); c.n++;
      if (ex && c.ex.length < 4 && c.ex.indexOf(ex) < 0) c.ex.push(ex);
    }
    var m = dk.m, wsN = 0;
    for (var i = 0; i < m.length; i += 2) {
      var x = A[m[i]], y = B[m[i + 1]];
      if (!x.tok || !y.tok) continue;
      var pwa = (x.tok.pw || '').replace(/\r\n/g, '\n'), pwb = (y.tok.pw || '').replace(/\r\n/g, '\n');
      if (i > 0 && pwa !== pwb) { wsN++; addCos('C_WHITESPACE', x, y); }
      if (x.tok.v === y.tok.v) continue;
      var t = ctypeOf(x.k);
      var ex = x.tok.v + ' / ' + y.tok.v;
      if (t === 'K' || t === 'F' || t === 'S' || t === 'N') addCos('C_KEYWORD_CASE', x, y, ex);
      else if (t === 'I' || t === 'V') {
        if (!!x.q !== !!y.q || (x.q && y.q)) addCos('C_QUOTE_EQUIV', x, y, ex);
        else addCos('C_IDENT_CASE', x, y, ex);
      } else if (x.k === 'P:$$') addCos('C_DOLLAR_TAG', x, y, ex);
    }
    // events (dropped tokens) that differ in count between sides
    var ev = {};
    ca.events.forEach(function (e) { (ev[e.rule] = ev[e.rule] || { a: [], b: [] }).a.push(e.tok); });
    cb.events.forEach(function (e) { (ev[e.rule] = ev[e.rule] || { a: [], b: [] }).b.push(e.tok); });
    Object.keys(ev).forEach(function (r) {
      var e = ev[r];
      if (e.a.length !== e.b.length) {
        var c = cos[r] || (cos[r] = { a: [], b: [], n: 0, ex: [] });
        e.a.forEach(function (tk) { c.a.push({ tok: tk }); }); e.b.forEach(function (tk) { c.b.push({ tok: tk }); });
        c.n += Math.abs(e.a.length - e.b.length);
      }
    });
    // comments
    var cma = ca.comments.map(function (c) { return c.v; }).join('\n'), cmb = cb.comments.map(function (c) { return c.v; }).join('\n');
    if (cma !== cmb) {
      var inert = ca.comments.concat(cb.comments).some(function (c) { return c.inert; });
      var setA = {}; ca.comments.forEach(function (c) { setA[c.v] = (setA[c.v] || 0) + 1; });
      var dA = [], dB = [];
      cb.comments.forEach(function (c) { if (setA[c.v]) setA[c.v]--; else dB.push({ tok: c.tok }); });
      var setB = {}; cb.comments.forEach(function (c) { setB[c.v] = (setB[c.v] || 0) + 1; });
      ca.comments.forEach(function (c) { if (setB[c.v]) setB[c.v]--; else dA.push({ tok: c.tok }); });
      var onlyInert = inert && dA.concat(dB).every(function (c) { return /^\/\*\+/.test(c.tok.v); });
      cos[onlyInert && ruleApplies(RULE_BY_ID.C_HINT_INERT, d) ? 'C_HINT_INERT' : 'C_COMMENT'] = { a: dA, b: dB, n: Math.max(dA.length, dB.length, 1), ex: [] };
    }
    if (sa.hasTerm !== sb.hasTerm) cos.C_SEMICOLON = { a: [], b: [], n: 1, ex: [] };
    var termA = sa.term >= 0 ? sideA.tokens[sa.term] : null, termB = sb.term >= 0 ? sideB.tokens[sb.term] : null;
    if (termA && termB && termA.t === 'delim' && termB.t === 'delim' && termA.term && termB.term && termA.v !== termB.v) cos.C_DELIMITER = { a: [{ tok: termA }], b: [{ tok: termB }], n: 1, ex: [termA.v + ' / ' + termB.v] };
    Object.keys(cos).forEach(function (r) {
      var c = cos[r];
      var vars = { count: c.n, examples: c.ex.join(', '), rule: caseRuleText(d, settings, false), before: c.ex.length ? undefined : '', after: c.ex.length ? undefined : '' };
      if (r === 'C_IDENT_CASE' || r === 'C_QUOTE_EQUIV') vars.rule = caseRuleText(d, settings, false);
      var it = makeItem(r, vars, c.a, c.b, pairCtx);
      if (!c.ex.length) { it.before = ''; it.after = ''; }
      items.push(it);
    });
    // outline for routines
    var ol = null;
    if (sa.group === 'routine' || sb.group === 'routine') ol = outlineDiff(outline(A, d), outline(B, d));
    var logic = items.some(function (it) { return it.category !== 'Cosmetic'; });
    var status = items.length === 0 ? (sa.text === sb.text ? 'same' : 'cosmetic') : (logic ? 'changed' : 'cosmetic');
    if (status === 'same' && ca.comments.length + cb.comments.length && cma !== cmb) status = 'cosmetic';
    return { items: items, depth: depth, notes: notes, status: status, outline: ol, normA: A, normB: B, reconciled: reconciled };
  }

  function stmtHash(side, st, d, settings, cache) {
    var key = st.i;
    if (cache[key]) return cache[key];
    var c = canon(side, st, d, settings);
    var h = st.kind + '|' + c.arr.map(function (x) { return x.k; }).join('\u0001');
    cache[key] = { hash: h, keys: c.arr.map(function (x) { return x.k; }) };
    return cache[key];
  }
  function similarity(ka, kb) {
    var sa = {}, n = 0, inter = 0;
    var la = ka.slice(0, 3000), lb = kb.slice(0, 3000);
    la.forEach(function (k) { sa[k] = (sa[k] || 0) + 1; });
    lb.forEach(function (k) { if (sa[k]) { sa[k]--; inter++; } });
    n = la.length + lb.length - inter;
    return n ? inter / n : 1;
  }

  function matchStatements(A, B, d, settings) {
    var SA = A.statements, SB = B.statements, pairs = [];
    var usedA = new Uint8Array(SA.length), usedB = new Uint8Array(SB.length);
    var cacheA = {}, cacheB = {};
    function nameKey(st, occ) { return st.kind + ':' + st.name.split('|')[0]; }
    var named = { view: 1, ddl: 1, routine: 1 };
    var idxB = {};
    var occB = {};
    SB.forEach(function (st, j) {
      if (!st.name || !named[st.group]) return;
      var k = nameKey(st); occB[k] = (occB[k] || 0) + 1; var kk = k + '#' + occB[k];
      idxB[kk] = j;
    });
    var occA = {};
    SA.forEach(function (st, i) {
      if (!st.name || !named[st.group]) return;
      var k = nameKey(st); occA[k] = (occA[k] || 0) + 1; var kk = k + '#' + occA[k];
      if (idxB[kk] !== undefined && !usedB[idxB[kk]]) { usedA[i] = 1; usedB[idxB[kk]] = 1; pairs.push([i, idxB[kk], 'key']); }
    });
    // LCS on canonical hashes of the rest
    var ra = [], rb = [];
    SA.forEach(function (st, i) { if (!usedA[i] && st.fs >= 0) ra.push(i); });
    SB.forEach(function (st, j) { if (!usedB[j] && st.fs >= 0) rb.push(j); });
    var ha = ra.map(function (i) { return stmtHash(A, SA[i], d, settings, cacheA).hash; });
    var hb = rb.map(function (j) { return stmtHash(B, SB[j], d, settings, cacheB).hash; });
    var mm = diffKeys(ha, hb).m;
    for (var q = 0; q < mm.length; q += 2) { var i2 = ra[mm[q]], j2 = rb[mm[q + 1]]; usedA[i2] = 1; usedB[j2] = 1; pairs.push([i2, j2, 'hash']); }
    // similarity pairing inside the same group, in order
    var lastB = -1;
    ra.forEach(function (i) {
      if (usedA[i]) return;
      var best = -1, bestS = 0.45, seen = 0;
      for (var x = 0; x < rb.length && seen < 60; x++) {
        var j = rb[x];
        if (usedB[j] || SB[j].group !== SA[i].group) continue;
        if (SA[i].name && SB[j].name && named[SA[i].group] && SA[i].name !== SB[j].name) continue;
        seen++;
        var s = similarity(stmtHash(A, SA[i], d, settings, cacheA).keys, stmtHash(B, SB[j], d, settings, cacheB).keys);
        if (j < lastB) s -= 0.1;
        if (s > bestS) { bestS = s; best = j; }
      }
      if (best >= 0) { usedA[i] = 1; usedB[best] = 1; pairs.push([i, best, 'similar']); lastB = best; }
    });
    // gap pairing: unmatched statements of the same group that sit between the same matched neighbours
    var anchors = pairs.slice().sort(function (x, y) { return x[0] - y[0]; });
    ra.forEach(function (i) {
      if (usedA[i]) return;
      var lo = -1, hi = SB.length;
      anchors.forEach(function (p) { if (p[0] < i && p[1] > lo) lo = p[1]; if (p[0] > i && p[1] < hi) hi = p[1]; });
      for (var j = lo + 1; j < hi; j++) {
        if (!usedB[j] && SB[j].fs >= 0 && SB[j].group === SA[i].group && (!named[SA[i].group] || !SA[i].name || !SB[j].name || SA[i].name === SB[j].name)) {
          usedA[i] = 1; usedB[j] = 1; pairs.push([i, j, 'gap']); anchors.push([i, j]); break;
        }
      }
    });
    SA.forEach(function (st, i) { if (!usedA[i] && st.fs >= 0) pairs.push([i, -1, 'removed']); });
    SB.forEach(function (st, j) { if (!usedB[j] && st.fs >= 0) pairs.push([-1, j, 'added']); });
    // detect moved statements (not in the longest increasing run of B indices)
    var matched = pairs.filter(function (p) { return p[0] >= 0 && p[1] >= 0; }).sort(function (x, y) { return x[0] - y[0]; });
    var inLis = {};
    lis(matched.map(function (p) { return [p[0], p[1]]; })).forEach(function (p) { inLis[p[0]] = true; });
    matched.forEach(function (p) { if (!inLis[p[0]]) p.push('moved'); });
    // display order: by position in B (or A for removed)
    pairs.sort(function (x, y) {
      var px = x[1] >= 0 ? SB[x[1]].line : (x[0] >= 0 ? SA[x[0]].line : 0) - 0.5;
      var py = y[1] >= 0 ? SB[y[1]].line : (y[0] >= 0 ? SA[y[0]].line : 0) - 0.5;
      return px - py;
    });
    return pairs;
  }

  /* Normalised (canonical) text for the "Normalised" and "Logic only" views */
  var NL_BEFORE = set('SELECT FROM WHERE GROUP HAVING ORDER LIMIT OFFSET FETCH UNION INTERSECT EXCEPT MINUS LEFT RIGHT FULL CROSS NATURAL ' +
    'QUALIFY WINDOW VALUES SET RETURNING BEGIN END DECLARE IF ELSIF ELSEIF ELSE LOOP WHILE EXCEPTION RETURN RETURNS LANGUAGE WHEN ON');
  function display(c) {
    var t = ctypeOf(c.k);
    if (t === 'K' || t === 'F') return c.w;
    if (t === 'I') return c.q ? c.tok.v : c.k.slice(2);
    if (t === 'H') return '/*+ ' + c.k.slice(2) + ' */';
    if (c.k === 'P:#COLS') return '(columns compared separately)';
    return c.tok ? c.tok.v : c.v;
  }
  function printNorm(arr, out, map) {
    var line = '', lineOrig = 0, depth = 0, prev = null;
    function flush() { if (line.trim()) { out.push(line); map.push(lineOrig); } line = ''; lineOrig = 0; }
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i], k = c.k, t = ctypeOf(k);
      var brk = (t === 'K' && NL_BEFORE[c.w] && !(prev && ctypeOf(prev.k) === 'K' && (JOIN_W[prev.w] || prev.w === 'END' || prev.w === 'UNION' || prev.w === 'ORDER' || prev.w === 'GROUP' || prev.w === 'NATURAL'))) ||
        (c.w === 'JOIN' && !(prev && JOIN_W[prev.w]));
      if (c.w === 'ON' && prev && /^(DISTINCT|CONFLICT)$/.test(prev.w)) brk = false;
      if (brk && line.trim()) flush();
      var s = display(c);
      if (!line) { line = new Array(Math.min(depth, 12) + 1).join('  '); }
      else if (!(k === 'P:,' || k === 'P:)' || k === 'P:.' || k === 'P:;' || (prev && (prev.k === 'P:(' || prev.k === 'P:.')) || (k === 'P:(' && prev && (ctypeOf(prev.k) === 'F' || ctypeOf(prev.k) === 'I')))) line += ' ';
      if (!lineOrig && c.tok) lineOrig = c.tok.l;
      line += s;
      if (k === 'P:(') depth++; else if (k === 'P:)') depth = Math.max(0, depth - 1);
      if (k === 'P:;') flush();
      prev = c;
    }
    flush();
  }

  function capabilities(dialect) {
    var d = getDialect(dialect);
    var sc = d.ast ? d.ast.scope : [];
    function lvl(g) { return sc.indexOf(g) >= 0 ? 'ast' : 'token'; }
    return { query: lvl('query'), view: lvl('view'), ddl: lvl('ddl'), routine: 'token',
      parser: d.ast ? 'node-sql-parser ' + PARSER_VERSION + ' (' + d.ast.db + ' grammar)' : null, note: d.astNote };
  }

  function sideOf(text, d) {
    var r = split(text, d);
    r.lines = text.split('\n').map(function (l) { return l.replace(/\r$/, ''); });
    return r;
  }

  function analyze(textA, textB, opts) {
    opts = opts || {};
    var d = getDialect(opts.dialect || 'postgres');
    var settings = opts.settings || {};
    var T = { start: now() };
    textA = textA || ''; textB = textB || '';
    var la = textA.split('\n').length, lb = textB.split('\n').length;
    var maxLines = opts.maxLines || MAX_LINES;
    if (la > maxLines || lb > maxLines || textA.length > MAX_CHARS || textB.length > MAX_CHARS) {
      return { error: 'cap', message: 'Input is above the analysis cap (' + maxLines.toLocaleString('en-US') + ' lines or ' + (MAX_CHARS / 1e6) + ' million characters per side). Original: ' + la + ' lines, modified: ' + lb + ' lines. Split the script and compare it in parts.', dialect: d.id };
    }
    var A = sideOf(textA, d); T.tokA = now();
    var B = sideOf(textB, d); T.tokB = now();
    var prog = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    if (prog) prog('Tokenised ' + (A.statements.length + B.statements.length) + ' statements', 0.2);
    var pairs = matchStatements(A, B, d, settings); T.match = now();
    if (prog) prog('Matched statements', 0.3);
    var items = [], outPairs = [];
    var normA = [], mapA = [], normB = [], mapB = [];
    var normByA = {}, normByB = {};
    pairs.forEach(function (p, pi) {
      if (prog && pi % 50 === 0 && pi) prog('Compared ' + pi + ' of ' + pairs.length + ' statements', 0.3 + 0.6 * pi / pairs.length);
      var sa = p[0] >= 0 ? A.statements[p[0]] : null, sb = p[1] >= 0 ? B.statements[p[1]] : null;
      var rec = { ai: p[0], bi: p[1], kind: (sb || sa).kind, group: (sb || sa).group, label: (sb || sa).label, how: p[2],
        aLines: sa ? [sa.line, sa.endLine] : null, bLines: sb ? [sb.line, sb.endLine] : null, items: [], depth: 'token', notes: [],
        ta: sa ? sa.text : null, tb: sb ? sb.text : null };
      var base = items.length;
      if (sa && sb) {
        var r = analyzePair(A, B, sa, sb, d, settings, null);
        r.items.forEach(function (it) { items.push(it); });
        rec.status = r.status; rec.depth = r.depth; rec.notes = r.notes; rec.outline = r.outline; rec.reconciled = r.reconciled;
        normByA[p[0]] = r.normA; normByB[p[1]] = r.normB;
        if (p[3] === 'moved') {
          items.push(makeItem('S_MOVED', { before: sb.label }, [], [], { textA: A.text, textB: B.text, d: d, label: sb.label }));
          var mv = items[items.length - 1]; mv.a = { from: sa.line, to: sa.endLine }; mv.b = { from: sb.line, to: sb.endLine };
          if (rec.status === 'same' || rec.status === 'cosmetic') rec.status = 'moved';
        }
      } else {
        var st = sa || sb, side = sa ? A : B;
        var c = canon(side, st, d, settings);
        if (sa) normByA[p[0]] = redepth(c.arr); else normByB[p[1]] = redepth(c.arr);
        var destructive = sb && (st.kind === 'drop' || st.kind === 'truncate' || (st.kind === 'dml' && /^DELETE/i.test(st.text) && !/\bWHERE\b/i.test(st.text)));
        var rid = destructive ? 'S_DESTRUCTIVE' : (sa ? 'S_REMOVED' : 'S_ADDED');
        var cat = st.group === 'query' ? 'Logic' : (st.kind === 'grant' ? 'Security' : 'Structural');
        var risk = (st.kind === 'drop' || st.kind === 'truncate' || st.kind === 'grant' || (sa && (st.group === 'ddl' || st.group === 'routine' || st.group === 'view'))) ? 'High' : 'Medium';
        var it = makeItem(rid, { before: clip(st.text, 100) }, [], [], { textA: A.text, textB: B.text, d: d, label: st.label }, destructive ? null : { category: cat, risk: risk });
        if (sa) it.a = { from: sa.line, to: sa.endLine }; else it.b = { from: sb.line, to: sb.endLine };
        it.wholeA = sa ? [side.tokens[sa.fs].s, side.tokens[sa.ls].e] : null;
        it.wholeB = sb ? [side.tokens[sb.fs].s, side.tokens[sb.ls].e] : null;
        items.push(it);
        rec.status = sa ? 'removed' : 'added';
        if (st.errors && st.errors.length) rec.depth = 'limited';
        if (st.group === 'routine') rec.outline = sa ? outlineDiff(outline(redepth(c.arr), d), null) : outlineDiff(null, outline(redepth(c.arr), d));
      }
      for (var q = base; q < items.length; q++) { items[q].pair = outPairs.length; rec.items.push(q); }
      outPairs.push(rec);
    });
    T.pairs = now();
    // normalised text in each side's own statement order
    A.statements.forEach(function (st, i) { if (normByA[i]) { printNorm(normByA[i], normA, mapA); normA.push(''); mapA.push(st.endLine); } });
    B.statements.forEach(function (st, j) { if (normByB[j]) { printNorm(normByB[j], normB, mapB); normB.push(''); mapB.push(st.endLine); } });
    // spans and line marks
    var spansA = [], spansB = [], marksA = new Uint8Array(A.lines.length + 2), marksB = new Uint8Array(B.lines.length + 2);
    items.forEach(function (it, idx) {
      it.id = idx;
      var cls = it.category === 'Cosmetic' ? 1 : 2;
      function mark(toks, spans, marks, whole, range) {
        if (whole) { spans.push([whole[0], whole[1], cls]); for (var l = range.from; l <= range.to; l++) marks[l] = Math.max(marks[l], cls); return; }
        toks.forEach(function (x) {
          if (!x || !x.tok || x.tok.s === undefined) return;
          spans.push([x.tok.s, x.tok.e, cls]);
          for (var l2 = x.tok.l; l2 <= (x.tok.el || x.tok.l); l2++) marks[l2] = Math.max(marks[l2], cls);
        });
      }
      mark(it.aToks, spansA, marksA, it.wholeA, it.a);
      mark(it.bToks, spansB, marksB, it.wholeB, it.b);
    });
    // raw and normalised line diffs
    var raw = lineDiff(A.lines, B.lines); T.lineDiff = now();
    var nrm = lineDiff(normA, normB); T.normDiff = now();
    // strip token references before returning (keeps the result serialisable)
    items.forEach(function (it) { delete it.aToks; delete it.bToks; });
    var res = {
      version: VERSION, dialect: d.id, dialectName: d.name, family: d.family, familyName: d.familyName, settings: settings,
      notesDate: NOTES_DATE, capabilities: capabilities(d), astRan: false,
      a: { lines: A.lines.length, statements: A.statements.length, errors: A.errors },
      b: { lines: B.lines.length, statements: B.statements.length, errors: B.errors },
      identical: textA === textB,
      pairs: outPairs, items: items,
      spans: { a: spansA, b: spansB }, marks: { a: Array.from(marksA), b: Array.from(marksB) },
      rows: raw.rows, norm: { a: normA, b: normB, mapA: mapA, mapB: mapB, rows: nrm.rows },
      diffStats: { raw: raw.stats, norm: nrm.stats }
    };
    summarize(res);
    T.end = now();
    res.timings = { tokenizeSplitMs: Math.round(T.tokB - T.start), matchMs: Math.round(T.match - T.tokB), compareMs: Math.round(T.pairs - T.match),
      lineDiffMs: Math.round(T.normDiff - T.pairs), totalMs: Math.round(T.end - T.start) };
    return res;
  }

  function summarize(res) {
    var c = { Cosmetic: 0, Logic: 0, Structural: 0, Security: 0, Performance: 0 }, likely = 0, uncertain = 0, hi = 'None';
    res.items.forEach(function (it) {
      c[it.category]++;
      if (it.likely) likely++;
      if (it.uncertain) uncertain++;
      if (RISK_ORDER[it.risk] > RISK_ORDER[hi]) hi = it.risk;
    });
    var limited = res.pairs.filter(function (p) { return p.depth === 'limited' && p.status !== 'same'; }).length;
    var reasons = [];
    var confirmedLogic = res.items.filter(function (it) { return it.category !== 'Cosmetic' && it.category !== 'Performance' && !it.uncertain; });
    var verdict;
    if (res.identical || res.items.length === 0) {
      verdict = 'No differences';
      reasons.push(res.identical ? 'The two scripts are byte for byte identical.' : 'Every statement matched with identical tokens.');
    } else if (confirmedLogic.length) {
      verdict = 'Logic changed';
      var ids = {}; confirmedLogic.forEach(function (it) { ids[it.rule] = (ids[it.rule] || 0) + 1; });
      reasons.push(confirmedLogic.length + ' change(s) alter results or structure (rules: ' + Object.keys(ids).slice(0, 8).join(', ') + ').');
    } else {
      var unproven = res.items.filter(function (it) { return it.likely || it.uncertain || it.category === 'Performance'; });
      if (unproven.length || limited) {
        verdict = 'Needs review';
        if (unproven.length) reasons.push(unproven.length + ' change(s) cannot be proven cosmetic (rules: ' + unproven.map(function (it) { return it.rule; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', ') + '). Cannot prove equivalence.');
      } else {
        verdict = 'Formatting only';
        reasons.push('Every change matched a proven cosmetic rule (' + res.items.map(function (it) { return it.rule; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', ') + ') and analysis depth was sufficient for all changed statements.');
      }
    }
    if (limited) reasons.push(limited + ' statement(s) were analysed with Limited depth, so formatting only cannot be claimed.');
    if (verdict === 'Formatting only' && limited) verdict = 'Needs review';
    res.summary = { counts: c, likely: likely, uncertain: uncertain, highestRisk: hi, verdict: verdict, reasons: reasons, limited: limited,
      depth: depthCounts(res) };
    return res;
  }
  function depthCounts(res) {
    var o = {};
    res.pairs.forEach(function (p) { var g = p.group; o[g] = o[g] || { ast: 0, token: 0, limited: 0 }; o[g][p.depth]++; });
    return o;
  }

  /* Optional AST corroboration (node-sql-parser). Never upgrades a verdict to cosmetic. */
  function normAst(ast) {
    return JSON.stringify(ast, function (k, v) {
      if (k === 'loc' || k === 'parentheses') return undefined;
      if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.type === 'string' && /string|number|bool|null|param|hex|bit|natural|regex/.test(v.type) && 'value' in v) {
        var c = {}; for (var x in v) c[x] = v[x]; c.__lit = true; return c;
      }
      return v;
    }).replace(/"(?!__lit)([^"\\]*(?:\\.[^"\\]*)*)"/g, function (m) { return m.toLowerCase(); });
  }
  function astClauses(a, b) {
    var keys = {}, out = [];
    function obj(x) { return Array.isArray(x) ? x[0] : x; }
    var oa = obj(a) || {}, ob = obj(b) || {};
    Object.keys(oa).concat(Object.keys(ob)).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) { if (k !== 'loc' && JSON.stringify(oa[k]) !== JSON.stringify(ob[k])) out.push(k); });
    return out;
  }
  function applyAst(res, parser, opt) {
    opt = opt || {};
    var d = getDialect(res.dialect);
    var stats = { parsed: 0, failed: 0, skipped: 0, budgetHit: false };
    if (!parser || !d.ast) { res.ast = { ran: false, reason: !d.ast ? 'No parser grammar for ' + d.name : 'Parser not available', stats: stats }; return res; }
    var budget = opt.budgetMs || 4000, t0 = now();
    res.pairs.forEach(function (p) {
      if (p.status === 'same') return;
      if (d.ast.scope.indexOf(p.group) < 0) { stats.skipped++; p.astNote = 'Parser grammar not used for this object type; token analysis applies.'; return; }
      if (p.depth === 'limited') { stats.skipped++; return; }
      if (now() - t0 > budget || (p.ta && p.ta.length > 40000) || (p.tb && p.tb.length > 40000)) { stats.skipped++; stats.budgetHit = true; p.astNote = 'Skipped by the AST time or size budget; token analysis applies.'; return; }
      var ast = [];
      var ok = [p.ta, p.tb].every(function (t, i) {
        if (t === null) { ast[i] = null; return true; }
        try { ast[i] = parser.astify(t, { database: d.ast.db }); return true; } catch (e) { return false; }
      });
      if (!ok) { stats.failed++; p.depth = 'token'; p.astNote = 'Parser could not parse this statement; downgraded to token analysis.'; return; }
      stats.parsed++;
      p.depth = 'ast';
      if (ast[0] && ast[1]) {
        var equal = normAst(ast[0]) === normAst(ast[1]);
        if (p.status === 'cosmetic' && !equal && !p.reconciled) {
          var clauses = astClauses(ast[0], ast[1]).join(', ') || 'structure';
          var it = { rule: 'AST_DISAGREE', category: 'Logic', risk: 'Low', likely: false, uncertain: true, title: RULE_BY_ID.AST_DISAGREE.title,
            text: fill(RULE_BY_ID.AST_DISAGREE.template, { detail: 'differs in: ' + clauses }), rationale: RULE_BY_ID.AST_DISAGREE.rationale,
            object: p.label, before: '', after: '', a: { from: p.aLines[0], to: p.aLines[1] }, b: { from: p.bLines[0], to: p.bLines[1] }, pair: res.pairs.indexOf(p), id: res.items.length };
          res.items.push(it); p.items.push(it.id); p.status = 'changed';
        } else if (p.status === 'changed' && equal) {
          p.astNote = 'Parser sees the same structure after identifier case folding; the token rules still report the changes (never downgraded).';
        } else if (p.status === 'changed') {
          p.astNote = 'Parser confirms differences in: ' + (astClauses(ast[0], ast[1]).join(', ') || 'structure') + '.';
        } else p.astNote = 'Parser confirms identical structure.';
      }
    });
    res.ast = { ran: true, parser: 'node-sql-parser ' + PARSER_VERSION, grammar: d.ast.db, stats: stats };
    res.astRan = true;
    summarize(res);
    return res;
  }

  /* ------------------------------------------------------------------ */
  /* Exports                                                             */
  /* ------------------------------------------------------------------ */
  function badgeText(x) { return x === 'ast' ? 'AST analysis' : x === 'token' ? 'Token analysis' : 'Limited'; }
  function depthLines(res) {
    var out = [];
    var cap = res.capabilities;
    out.push('Available for ' + res.dialectName + ': queries ' + badgeText(res.astRan ? cap.query : 'token') + ', views ' + badgeText(res.astRan ? cap.view : 'token') +
      ', DDL ' + badgeText(res.astRan ? cap.ddl : 'token') + ', routines ' + badgeText(cap.routine) + (res.astRan ? '' : ' (parser not loaded; token analysis only)'));
    var dc = res.summary.depth;
    Object.keys(dc).forEach(function (g) { out.push('Ran on ' + g + ' statements: ' + dc[g].ast + ' AST, ' + dc[g].token + ' token, ' + dc[g].limited + ' limited'); });
    return out;
  }
  function loc(it) {
    function r(x) { return x ? (x.from === x.to ? 'L' + x.from : 'L' + x.from + '-' + x.to) : '-'; }
    return 'orig ' + r(it.a) + ', mod ' + r(it.b);
  }
  function toMarkdown(res, meta) {
    meta = meta || {};
    var s = res.summary, L = [];
    var esc = function (x) { return String(x || '').replace(/\|/g, '\\|').replace(/\n/g, ' '); };
    L.push('# SQL Compare report');
    L.push('');
    L.push('- Generated: ' + (meta.generated || '') + ' (in the browser; SQL never left the device)');
    L.push('- Dialect: ' + res.dialectName + ' (' + res.familyName + ' family)');
    L.push('- Dialect notes dated: ' + res.notesDate);
    L.push('- Engine: SQL Compare ' + res.version + (res.ast && res.ast.ran ? ', AST cross check with ' + res.ast.parser + ' (' + res.ast.grammar + ')' : ', token analysis only'));
    depthLines(res).forEach(function (x) { L.push('- Depth: ' + x); });
    L.push('');
    L.push('## Verdict: ' + s.verdict);
    L.push('');
    s.reasons.forEach(function (x) { L.push('- ' + x); });
    L.push('- Highest risk: ' + s.highestRisk);
    L.push('- Counts: ' + Object.keys(s.counts).map(function (k) { return k + ' ' + s.counts[k]; }).join(', ') + ', likely cosmetic ' + s.likely + ', needs verification ' + s.uncertain);
    L.push('');
    L.push('## Changes');
    L.push('');
    L.push('| # | Object | Location | Category | Risk | Rule | Impact |');
    L.push('|---|---|---|---|---|---|---|');
    res.items.forEach(function (it, i) {
      L.push('| ' + (i + 1) + ' | ' + esc(it.object) + ' | ' + loc(it) + ' | ' + it.category + (it.likely ? ' (likely)' : '') + (it.uncertain ? ' (verify)' : '') + ' | ' + it.risk + ' | ' + it.rule + ' | ' + esc(it.text) + ' |');
    });
    var outl = res.pairs.filter(function (p) { return p.outline && p.outline.length; });
    if (outl.length) {
      L.push(''); L.push('## Procedural block outline'); L.push('');
      outl.forEach(function (p) {
        L.push('### ' + p.label);
        p.outline.forEach(function (o) { L.push(new Array(o.depth + 1).join('  ') + '- ' + o.type + ' [' + o.status + '] ' + esc(o.label)); });
      });
    }
    L.push(''); L.push('## Statements'); L.push('');
    res.pairs.forEach(function (p) { L.push('- ' + p.label + ': ' + p.status + ', ' + badgeText(p.depth) + (p.astNote ? ' (' + p.astNote + ')' : '') + (p.notes.length ? ' (' + p.notes.join('; ') + ')' : '')); });
    L.push('');
    L.push('Equivalence is claimed only for changes matching a proven cosmetic rule. Everything else is reported as a change, and "cannot prove equivalence" applies.');
    return L.join('\n');
  }
  function toJSON(res, meta) {
    var o = { tool: 'SQL Compare', version: res.version, generated: (meta || {}).generated, dialect: res.dialect, dialectName: res.dialectName, family: res.familyName,
      dialectNotesDate: res.notesDate, settings: res.settings, depth: { capabilities: res.capabilities, astRan: res.astRan, ast: res.ast || null, perGroup: res.summary.depth },
      summary: res.summary, items: res.items.map(function (it) {
        return { id: it.id, rule: it.rule, object: it.object, original: it.a, modified: it.b, category: it.category, risk: it.risk, likelyCosmetic: it.likely,
          possiblyEquivalentVerify: it.uncertain, title: it.title, impact: it.text, before: it.before, after: it.after, rationale: it.rationale, alsoMatched: it.also || [] };
      }), statements: res.pairs.map(function (p) { return { label: p.label, kind: p.kind, status: p.status, depth: p.depth, original: p.aLines, modified: p.bLines, astNote: p.astNote || null, notes: p.notes, outline: p.outline || null }; }),
      timings: res.timings };
    return JSON.stringify(o, null, 2);
  }
  function h(s) { return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function toHTML(res, meta) {
    meta = meta || {};
    var s = res.summary;
    var rows = res.items.map(function (it, i) {
      return '<tr class="r-' + it.risk.toLowerCase() + ' c-' + it.category.toLowerCase() + '"><td>' + (i + 1) + '</td><td>' + h(it.object) + '</td><td>' + h(loc(it)) + '</td><td>' + h(it.category) +
        (it.likely ? ' (likely)' : '') + (it.uncertain ? ' (verify)' : '') + '</td><td>' + h(it.risk) + '</td><td><code>' + h(it.rule) + '</code></td><td>' + h(it.text) + '</td></tr>';
    }).join('');
    var outl = res.pairs.filter(function (p) { return p.outline && p.outline.length; }).map(function (p) {
      return '<h3>' + h(p.label) + '</h3><ul class="ol">' + p.outline.map(function (o) { return '<li style="margin-left:' + (o.depth * 18) + 'px"><b>' + h(o.type) + '</b> [' + h(o.status) + '] ' + h(o.label) + '</li>'; }).join('') + '</ul>';
    }).join('');
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>SQL Compare report</title><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem;color:#14171f;background:#fff}h1{font-size:1.4rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #c8ccd6;padding:4px 6px;text-align:left;vertical-align:top}' +
      'th{background:#eef0f5}.c-cosmetic{color:#5b6170}.r-high td:nth-child(5){color:#a1001f;font-weight:700}.badge{display:inline-block;border:1px solid #888;border-radius:4px;padding:0 6px;margin-right:4px;font-size:12px}code{font-size:12px}</style></head><body>' +
      '<h1>SQL Compare report</h1><p>Generated ' + h(meta.generated) + ' in the browser. SQL never left the device.</p>' +
      '<p><span class="badge">Dialect: ' + h(res.dialectName) + ' (' + h(res.familyName) + ')</span><span class="badge">Dialect notes dated ' + h(res.notesDate) + '</span></p>' +
      '<ul>' + depthLines(res).map(function (x) { return '<li>' + h(x) + '</li>'; }).join('') + '</ul>' +
      '<h2>Verdict: ' + h(s.verdict) + '</h2><ul>' + s.reasons.map(function (x) { return '<li>' + h(x) + '</li>'; }).join('') + '<li>Highest risk: ' + h(s.highestRisk) + '</li></ul>' +
      '<h2>Changes</h2><table><thead><tr><th>#</th><th>Object</th><th>Location</th><th>Category</th><th>Risk</th><th>Rule</th><th>Impact</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      (outl ? '<h2>Procedural block outline</h2>' + outl : '') +
      '<p>Equivalence is claimed only for changes matching a proven cosmetic rule.</p></body></html>';
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */
  var API = {
    VERSION: VERSION, NOTES_DATE: NOTES_DATE, PARSER_VERSION: PARSER_VERSION, DIALECTS: DIALECTS, FAMILIES: FAMILIES, RULES: RULES, AST: AST,
    MAX_LINES: MAX_LINES, tokenize: tokenize, split: split, analyze: analyze, applyAst: applyAst, capabilities: capabilities,
    lineDiff: lineDiff, wordDiff: wordDiff, diffKeys: diffKeys, caseRuleText: caseRuleText,
    toMarkdown: toMarkdown, toJSON: toJSON, toHTML: toHTML, _internal: { canon: canon, outline: outline, normAst: normAst }
  };
  root.SQLCompareEngine = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this));
/* ENGINE:END */
