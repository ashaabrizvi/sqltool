/* =====================================================================
   SQL Compare UI
   ---------------------------------------------------------------------
   Responsibilities: dialect picker, input handling, running the engine
   in a Web Worker (Blob URL, main thread fallback), the optional lazy
   AST parser, the virtualised side by side diff, the change list, the
   summary card, outline, dialect notes, rules table and exports.

   Privacy: this script makes no network calls with user SQL. The only
   remote request is the optional parser <script> from cdn.jsdelivr.net
   (pinned version and SRI hash). Only the dialect and theme are stored,
   unless the user ticks "Remember my SQL".
   ===================================================================== */
(function () {
  'use strict';
  var E = window.SQLCompareEngine;
  var $ = function (id) { return document.getElementById(id); };
  var RH = 20;                       // row height in px, matches --rh
  var BUFFER = 40;                   // rows rendered above and below the viewport
  var RISK_N = { None: 0, Low: 1, Medium: 2, High: 3 };
  var CAT_ORDER = { Logic: 0, Security: 1, Structural: 2, Performance: 3, Cosmetic: 4 };
  var THEMES = ['light', 'dark', 'contrast'];
  var THEME_LABEL = { light: 'Light', dark: 'Dark', contrast: 'High contrast' };

  /* ------------------------------------------------------------------ */
  /* Storage: dialect and theme only (plus SQL when the user opts in)    */
  /* ------------------------------------------------------------------ */
  var store = {
    get: function (k) { try { return window.localStorage.getItem('sqlcompare.' + k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem('sqlcompare.' + k, v); } catch (e) { /* storage unavailable */ } },
    del: function (k) { try { window.localStorage.removeItem('sqlcompare.' + k); } catch (e) { /* storage unavailable */ } }
  };

  var state = {
    dialect: 'postgres', res: null, view: 'raw', rows: [], changeStarts: [], cur: -1,
    textA: '', textB: '', linesA: [], linesB: [], clsA: null, clsB: null, lineSpansA: null, lineSpansB: null,
    selItem: -1, running: false, pending: false, jobId: 0, lastRunMs: 0, sourceDirty: false
  };

  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  function announce(msg) { $('posText').textContent = msg; }

  /* ------------------------------------------------------------------ */
  /* Dialect picker                                                      */
  /* ------------------------------------------------------------------ */
  function buildDialectPicker() {
    var sel = $('dialect');
    E.FAMILIES.forEach(function (f) {
      var g = document.createElement('optgroup');
      g.label = f.name + ' family';
      f.members.forEach(function (id) {
        var d = E.DIALECTS[id];
        var o = document.createElement('option');
        o.value = id;
        o.textContent = d.isBase ? d.name + ' (' + memberList(f) + ')' : d.name + ' (' + f.name + ')';
        g.appendChild(o);
      });
      sel.appendChild(g);
    });
    var saved = store.get('dialect');
    if (saved && E.DIALECTS[saved]) state.dialect = saved;
    sel.value = state.dialect;
  }
  function memberList(f) {
    var others = f.members.filter(function (m) { return m !== f.id; }).map(function (m) { return E.DIALECTS[m].name.replace(/^Amazon |^Azure /, ''); });
    return others.length ? 'family: ' + others.join(', ') : 'standalone';
  }

  function settings() {
    var d = E.DIALECTS[state.dialect];
    var s = {};
    if (d.family === 'mysql') s.mysqlLowerCaseTableNames = +$('lctn').value;
    if (d.family === 'tsql') s.tsqlCollation = document.querySelector('input[name="coll"]:checked').value;
    if (d.family === 'bigquery') s.bigqueryCaseInsensitive = $('bqci').checked;
    return s;
  }
  function showRelevantSettings() {
    var fam = E.DIALECTS[state.dialect].family;
    $('setMysql').hidden = fam !== 'mysql';
    $('setTsql').hidden = fam !== 'tsql';
    $('setBq').hidden = fam !== 'bigquery';
  }

  /* ------------------------------------------------------------------ */
  /* Theme                                                               */
  /* ------------------------------------------------------------------ */
  function applyTheme(t) {
    if (THEMES.indexOf(t) < 0) t = 'light';
    document.documentElement.setAttribute('data-theme', t);
    $('themeBtn').textContent = 'Theme: ' + THEME_LABEL[t];
    $('themeBtn').setAttribute('aria-label', 'Theme: ' + THEME_LABEL[t] + '. Activate to switch.');
    store.set('theme', t);
  }
  function initTheme() {
    var t = store.get('theme');
    if (!t) {
      var mq = window.matchMedia;
      t = mq && mq('(prefers-contrast: more)').matches ? 'contrast' : (mq && mq('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    applyTheme(t);
  }
  function cycleTheme() {
    var cur = document.documentElement.getAttribute('data-theme');
    applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
  }

  /* ------------------------------------------------------------------ */
  /* Engine execution: Web Worker from a Blob URL, main thread fallback  */
  /* ------------------------------------------------------------------ */
  var worker = null, workerBroken = false;
  function workerMain() {
    /* Runs inside the worker. Receives text, returns the analysis. */
    self.onmessage = function (e) {
      var m = e.data;
      try {
        var r = self.SQLCompareEngine.analyze(m.a, m.b, { dialect: m.dialect, settings: m.settings,
          onProgress: function (text, frac) { self.postMessage({ id: m.id, type: 'progress', text: text, frac: frac }); } });
        self.postMessage({ id: m.id, type: 'done', res: r });
      } catch (err) {
        self.postMessage({ id: m.id, type: 'error', message: String(err && err.message || err) });
      }
    };
  }
  function getWorker() {
    if (worker || workerBroken) return worker;
    try {
      var src = $('engine-src').textContent + '\n;(' + workerMain.toString() + ')();';
      var url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onerror = function () { workerBroken = true; worker = null; if (state.running) runMainThread(state.lastJob); };
      worker.onmessage = onWorkerMessage;
    } catch (e) {
      workerBroken = true; worker = null;
    }
    return worker;
  }
  function onWorkerMessage(e) {
    var m = e.data;
    if (m.id !== state.jobId) return;
    if (m.type === 'progress') progress(m.text, m.frac);
    else if (m.type === 'done') finish(m.res, 'worker');
    else if (m.type === 'error') fail('The analysis failed: ' + m.message);
  }
  function runMainThread(job) {
    progress('Running on the main thread (Web Worker unavailable)', 0.1);
    setTimeout(function () {
      try {
        var r = E.analyze(job.a, job.b, { dialect: job.dialect, settings: job.settings });
        if (job.id === state.jobId) finish(r, 'main thread');
      } catch (err) { fail('The analysis failed: ' + (err && err.message || err)); }
    }, 20);
  }

  function progress(text, frac) {
    $('progress').hidden = false;
    $('progText').textContent = text;
    $('progBar').style.width = Math.round(Math.max(0.03, Math.min(1, frac || 0)) * 100) + '%';
  }
  function progressDone() { $('progress').hidden = true; }

  function compare() {
    var a = $('srcA').value, b = $('srcB').value;
    var la = a.split('\n').length, lb = b.split('\n').length;
    hideAlert();
    if (la > E.MAX_LINES || lb > E.MAX_LINES) {
      showAlert('Input is above the analysis cap of ' + fmt(E.MAX_LINES) + ' lines per side (original ' + fmt(la) + ', modified ' + fmt(lb) + ' lines). Split the script and compare it in parts. Nothing was analysed.');
      return;
    }
    if (!a.trim() && !b.trim()) { clearResults(); return; }
    var job = { id: ++state.jobId, a: a, b: b, dialect: state.dialect, settings: settings() };
    state.lastJob = job; state.running = true; state.t0 = performance.now();
    progress('Tokenising ' + fmt(la + lb) + ' lines', 0.05);
    if (store.get('rememberSql') === '1') { store.set('sqlA', a); store.set('sqlB', b); }
    var w = getWorker();
    if (w) {
      // a newer job supersedes an older one: restart the worker if busy
      if (state.busyWorker) { try { w.terminate(); } catch (e) { /* ignore */ } worker = null; w = getWorker(); }
      state.busyWorker = true;
      if (w) { w.postMessage(job); return; }
    }
    runMainThread(job);
  }

  function finish(res, where) {
    state.busyWorker = false;
    state.running = false;
    var t1 = performance.now();
    if (res.error === 'cap') { progressDone(); showAlert(res.message); return; }
    state.res = res;
    state.textA = state.lastJob.a; state.textB = state.lastJob.b;
    state.runWhere = where;
    prepare();
    renderAll();
    var t2 = performance.now();
    state.lastRunMs = Math.round(t2 - state.t0);
    console.info('[SQL Compare] ' + fmt(res.a.lines) + ' + ' + fmt(res.b.lines) + ' lines, dialect ' + res.dialect + ', ' + where +
      ': engine ' + res.timings.totalMs + ' ms ' + JSON.stringify(res.timings) + ', end to end ' + state.lastRunMs + ' ms (render ' + Math.round(t2 - t1) + ' ms)');
    if (state.benchmark) { state.benchmark = false; reportBenchmark(res, state.lastRunMs); }
    // Optional AST cross check, lazily loaded. Never blocks the token result.
    if ($('useAst').checked && E.DIALECTS[res.dialect].ast) {
      progress('Loading parser for AST cross check', 0.95);
      var jobId = state.jobId;
      loadParser(res.dialect).then(function (P) {
        if (jobId !== state.jobId) return;
        if (P) {
          var ta = performance.now();
          try { E.applyAst(res, new P(), { budgetMs: 1500 }); } catch (e) { res.ast = { ran: false, reason: 'Parser error: ' + e.message }; }
          console.info('[SQL Compare] AST cross check ' + Math.round(performance.now() - ta) + ' ms', res.ast && res.ast.stats);
        } else {
          res.ast = { ran: false, reason: 'Parser unavailable (' + parserState.status + '); token analysis applies.' };
        }
        prepare(); renderAll(true);
        progressDone();
      });
    } else {
      if (!E.DIALECTS[res.dialect].ast) res.ast = { ran: false, reason: 'No parser grammar for ' + res.dialectName + '; token analysis applies.' };
      else res.ast = { ran: false, reason: 'AST cross check is switched off in Settings.' };
      renderSummary();
      progressDone();
    }
  }
  function fail(msg) { state.running = false; state.busyWorker = false; progressDone(); showAlert(msg); }
  function showAlert(msg) { var b = $('alertBox'); b.textContent = msg; b.hidden = false; }
  function hideAlert() { $('alertBox').hidden = true; }

  var debounceTimer = null;
  function scheduleCompare(ms) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(compare, ms);
  }
  function onInput() {
    updateCounts();
    if (!$('liveChk').checked) return;
    var n = $('srcA').value.length + $('srcB').value.length;
    scheduleCompare(n > 200000 ? 1200 : n > 40000 ? 700 : 350);
  }
  function updateCounts() {
    $('countA').textContent = fmt($('srcA').value.split('\n').length) + ' lines';
    $('countB').textContent = fmt($('srcB').value.split('\n').length) + ' lines';
  }

  /* ------------------------------------------------------------------ */
  /* Optional parser: lazy <script> with SRI and a timeout               */
  /* ------------------------------------------------------------------ */
  var parserState = { status: 'not loaded', cache: {} };
  function setParserStatus(t) { parserState.status = t; $('parserStatus').textContent = 'Parser: ' + t + '.'; }
  function loadParser(dialect) {
    var ast = E.DIALECTS[dialect].ast;
    if (!ast) return Promise.resolve(null);
    if (parserState.cache[ast.file]) return parserState.cache[ast.file];
    var url = 'https://cdn.jsdelivr.net/npm/node-sql-parser@' + E.PARSER_VERSION + '/umd/' + ast.file + '.umd.js';
    setParserStatus('loading ' + ast.db + ' grammar');
    var p = new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { end(null, 'timed out after 8 s, using token analysis'); }, 8000);
      function end(ctor, status) { if (done) return; done = true; clearTimeout(timer); setParserStatus(status); resolve(ctor); }
      var s = document.createElement('script');
      s.src = url; s.integrity = ast.sri; s.crossOrigin = 'anonymous'; s.referrerPolicy = 'no-referrer'; s.async = true;
      s.onload = function () {
        var ctor = window.Parser;   // the UMD bundle defines Parser on window
        end(typeof ctor === 'function' ? ctor : null, typeof ctor === 'function' ? 'node-sql-parser ' + E.PARSER_VERSION + ' loaded (' + ast.db + ' grammar)' : 'bundle loaded but no Parser found, using token analysis');
      };
      s.onerror = function () { end(null, 'unavailable (offline, blocked or integrity mismatch), using token analysis'); };
      document.head.appendChild(s);
    });
    parserState.cache[ast.file] = p;
    return p;
  }

  /* ------------------------------------------------------------------ */
  /* Prepare per-line classes and spans from the engine result           */
  /* ------------------------------------------------------------------ */
  // line classes: 0 unchanged, 1 cosmetic (dim), 2 logic or unproven, 3 changed (neutral)
  function prepare() {
    var res = state.res;
    state.linesA = state.textA.split('\n').map(function (l) { return l.replace(/\r$/, ''); });
    state.linesB = state.textB.split('\n').map(function (l) { return l.replace(/\r$/, ''); });
    state.clsA = lineClasses(res, 'a', state.linesA.length);
    state.clsB = lineClasses(res, 'b', state.linesB.length);
    state.lineSpansA = spansPerLine(state.textA, res.spans.a);
    state.lineSpansB = spansPerLine(state.textB, res.spans.b);
    state.selItem = -1;
  }
  function lineClasses(res, side, n) {
    var cls = new Uint8Array(n + 2), marks = res.marks[side];
    // statement status: lines of statements whose status is cosmetic, same or moved default to cosmetic
    res.pairs.forEach(function (p) {
      var r = side === 'a' ? p.aLines : p.bLines;
      if (!r) return;
      var v = (p.status === 'cosmetic' || p.status === 'same' || p.status === 'moved') ? 1 : 3;
      for (var l = r[0]; l <= r[1] && l <= n; l++) cls[l] = v;
    });
    for (var l = 1; l <= n; l++) {
      if (marks[l] === 2) cls[l] = 2;
      else if (marks[l] === 1 && cls[l] !== 3) cls[l] = 1;
    }
    // Findings that are not proven cosmetic (logic, likely, verify) never leave
    // a line dimmed: lines in their range without a logic token mark become
    // "changed" (neutral), so nothing unproven is visually hidden.
    res.items.forEach(function (it) {
      if (it.category === 'Cosmetic' && !it.likely && !it.uncertain) return;
      var r = it[side];
      if (!r || !r.from) return;
      for (var q = r.from; q <= r.to && q <= n; q++) if (cls[q] < 2) cls[q] = 3;
    });
    return cls;
  }
  function spansPerLine(text, spans) {
    var starts = [0];
    for (var i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    var out = {};
    function lineOf(pos) { var lo = 0, hi = starts.length - 1; while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo; }
    spans.forEach(function (s) {
      var l0 = lineOf(s[0]), l1 = lineOf(Math.max(s[0], s[1] - 1));
      for (var l = l0; l <= l1 && l - l0 < 400; l++) {
        var ls = starts[l], le = (l + 1 < starts.length ? starts[l + 1] - 1 : text.length);
        var a = Math.max(s[0], ls) - ls, b = Math.min(s[1], le) - ls;
        if (b > a) (out[l + 1] = out[l + 1] || []).push([a, b, s[2]]);
      }
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Views: Raw, Normalised, Logic only                                  */
  /* ------------------------------------------------------------------ */
  function buildRows() {
    var res = state.res, rows;
    if (!res) { state.rows = []; return; }
    if (state.view === 'norm') {
      rows = res.norm.rows.map(function (r) { return { t: r.t, a: r.a, b: r.b, n: true }; });
    } else if (state.view === 'logic') {
      rows = [];
      var hidden = 0;
      res.rows.forEach(function (r) {
        var show = r.t !== 'eq' && ((r.a && state.clsA[r.a] >= 2) || (r.b && state.clsB[r.b] >= 2));
        if (show) {
          if (hidden) { rows.push({ t: 'skip', count: hidden }); hidden = 0; }
          rows.push(r);
        } else hidden++;
      });
      if (hidden) rows.push({ t: 'skip', count: hidden });
    } else rows = res.rows;
    state.rows = rows;
    // change blocks for next and previous navigation
    var starts = [], prevChanged = false;
    rows.forEach(function (r, i) {
      var ch = r.t !== 'eq' && r.t !== 'skip';
      if (ch && !prevChanged) starts.push(i);
      prevChanged = ch;
    });
    state.changeStarts = starts;
    state.cur = -1;
  }

  function sideText(side, line, norm) {
    if (!line) return null;
    if (norm) return (side === 'a' ? state.res.norm.a : state.res.norm.b)[line - 1];
    return (side === 'a' ? state.linesA : state.linesB)[line - 1];
  }
  function origLine(side, line, norm) {
    if (!norm) return line;
    var map = side === 'a' ? state.res.norm.mapA : state.res.norm.mapB;
    return map[line - 1] || 0;
  }
  function classOf(side, line, norm) {
    var o = origLine(side, line, norm);
    var cls = side === 'a' ? state.clsA : state.clsB;
    return o ? cls[o] : 3;
  }

  var CLASS_NAME = ['', 'cos', 'logic', 'chg'];
  var GLYPH = ['', 'c', 'L', '~'];
  var WORD_CLASS = ['w-chg', 'w-cos', 'w-logic', 'w-chg'];

  // Render one side of a row as HTML.
  var wdCache = {};
  function rowHtml(r, i, side) {
    if (r.t === 'skip') return '<div class="row skip" data-i="' + i + '">' + fmt(r.count) + ' unchanged or proven cosmetic line' + (r.count === 1 ? '' : 's') + ' hidden</div>';
    var line = side === 'a' ? r.a : r.b;
    if (!line) return '<div class="row fill" data-i="' + i + '"><span class="ln"></span><span class="mk">' + (side === 'a' ? '+' : '-') + '</span><span class="code"></span></div>';
    var norm = !!r.n;
    var text = sideText(side, line, norm) || '';
    var changed = r.t !== 'eq';
    var lc = changed ? classOf(side, line, norm) : 0;
    if (changed && lc === 0) lc = 3;
    var cls = 'row' + (changed ? ' ' + CLASS_NAME[lc] : '') + (state.cur >= 0 && inCurBlock(i) ? ' cur' : '');
    var glyph = changed ? (r.t === 'mod' ? GLYPH[lc] : (side === 'a' ? '-' : '+')) : '';
    if (changed && r.t !== 'mod' && lc === 2) glyph = 'L';
    var title = changed ? ' title="' + (lc === 2 ? 'Logic or unproven change' : lc === 1 ? 'Proven cosmetic change' : 'Changed') + '"' : '';
    var ranges = [];
    if (changed) {
      if (r.t === 'mod') {
        var other = sideText(side === 'a' ? 'b' : 'a', side === 'a' ? r.b : r.a, norm) || '';
        var key = (norm ? 'n' : 'r') + i;
        var wd = wdCache[key] || (wdCache[key] = side === 'a' ? E.wordDiff(text, other) : E.wordDiff(other, text));
        ranges = (side === 'a' ? wd.a : wd.b).map(function (x) { return [x[0], x[1], wordClass(side, line, norm, x, lc)]; });
      } else if (!norm) {
        var sp = (side === 'a' ? state.lineSpansA : state.lineSpansB)[line] || [];
        ranges = sp.filter(function (x) { return x[2] === 2; }).map(function (x) { return [x[0], x[1], 2]; });
      }
    }
    return '<div class="' + cls + '" data-i="' + i + '"' + title + '><span class="ln">' + (norm ? origLine(side, line, true) || '' : line) + '</span><span class="mk">' + glyph + '</span><span class="code">' + paint(text, ranges) + '</span></div>';
  }
  // A changed word is logic if it overlaps an engine logic span, cosmetic if it only overlaps cosmetic spans.
  function wordClass(side, line, norm, x, lc) {
    if (norm) return lc === 1 ? 1 : lc === 2 ? 2 : 3;
    var sp = (side === 'a' ? state.lineSpansA : state.lineSpansB)[line];
    var best = 0;
    if (sp) for (var q = 0; q < sp.length; q++) if (sp[q][0] < x[1] && sp[q][1] > x[0]) best = Math.max(best, sp[q][2]);
    if (best) return best;
    return lc === 1 ? 1 : lc === 2 ? 2 : (lc === 3 ? 3 : 1);
  }
  function paint(text, ranges) {
    if (text.length > 5000) text = text.slice(0, 5000) + ' [line truncated for display]';
    if (!ranges.length) return esc(text);
    ranges.sort(function (p, q) { return p[0] - q[0]; });
    var out = '', pos = 0;
    ranges.forEach(function (r) {
      var s = Math.max(r[0], pos), e = Math.min(r[1], text.length);
      if (e <= s) return;
      out += esc(text.slice(pos, s)) + '<mark class="' + WORD_CLASS[r[2]] + '">' + esc(text.slice(s, e)) + '</mark>';
      pos = e;
    });
    return out + esc(text.slice(pos));
  }
  function inCurBlock(i) {
    var s = state.changeStarts[state.cur];
    if (s === undefined || i < s) return false;
    for (var j = s; j <= i; j++) { var r = state.rows[j]; if (!r || r.t === 'eq' || r.t === 'skip') return false; }
    return true;
  }

  /* Virtualised rendering of both panes */
  var paneA, paneB, layerA, layerB, sizerA, sizerB, syncing = false, rafPending = false;
  function setupPanes() {
    paneA = $('paneA'); paneB = $('paneB'); layerA = $('layerA'); layerB = $('layerB'); sizerA = $('sizerA'); sizerB = $('sizerB');
    function sync(src, dst) {
      return function () {
        if (syncing) { syncing = false; return; }
        if (dst.scrollTop !== src.scrollTop || ($('syncH').checked && dst.scrollLeft !== src.scrollLeft)) {
          syncing = true;
          dst.scrollTop = src.scrollTop;
          if ($('syncH').checked) dst.scrollLeft = src.scrollLeft;
        }
        requestPaint();
      };
    }
    paneA.addEventListener('scroll', sync(paneA, paneB), { passive: true });
    paneB.addEventListener('scroll', sync(paneB, paneA), { passive: true });
    window.addEventListener('resize', requestPaint);
  }
  function requestPaint() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () { rafPending = false; paintPanes(); });
  }
  function maxWidth(lines) { var m = 0; for (var i = 0; i < lines.length; i++) if (lines[i].length > m) m = lines[i].length; return Math.min(m, 5040); }
  function sizePanes() {
    var n = state.rows.length;
    var wa, wb;
    if (state.view === 'norm' && state.res) { wa = maxWidth(state.res.norm.a); wb = maxWidth(state.res.norm.b); }
    else { wa = maxWidth(state.linesA); wb = maxWidth(state.linesB); }
    var w = Math.max(wa, wb);
    sizerA.style.height = sizerB.style.height = (n * RH) + 'px';
    sizerA.style.width = sizerB.style.width = 'calc(' + (w + 2) + 'ch + 90px)';
    wdCache = {};
  }
  function paintPanes() {
    if (!state.res || !state.rows.length) {
      layerA.innerHTML = layerB.innerHTML = state.res ? '<div class="empty-diff">' + (state.view === 'logic' ? 'No logic or unproven changes. Every difference is proven cosmetic.' : 'No differences.') + '</div>' : '<div class="empty-diff">No comparison yet.</div>';
      return;
    }
    var h = paneA.clientHeight || 400;
    var first = Math.max(0, Math.floor(paneA.scrollTop / RH) - BUFFER);
    var last = Math.min(state.rows.length, Math.ceil((paneA.scrollTop + h) / RH) + BUFFER);
    var ha = [], hb = [];
    for (var i = first; i < last; i++) { ha.push(rowHtml(state.rows[i], i, 'a')); hb.push(rowHtml(state.rows[i], i, 'b')); }
    layerA.style.transform = layerB.style.transform = 'translateY(' + (first * RH) + 'px)';
    layerA.innerHTML = ha.join('');
    layerB.innerHTML = hb.join('');
  }
  function scrollToRow(i, flash) {
    var h = paneA.clientHeight || 400;
    var top = Math.max(0, i * RH - h / 3);
    paneA.scrollTop = top; paneB.scrollTop = top;
    paintPanes();
    if (flash) {
      [layerA, layerB].forEach(function (L) {
        var el = L.querySelector('[data-i="' + i + '"]');
        if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      });
    }
  }
  function setView(v) {
    state.view = v;
    Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === v)); });
    $('headA').textContent = v === 'norm' ? 'Original (normalised: case folded, comments and layout removed)' : 'Original';
    $('headB').textContent = v === 'norm' ? 'Modified (normalised)' : 'Modified';
    buildRows(); sizePanes(); paneA.scrollTop = paneB.scrollTop = 0; paintPanes(); updatePos();
  }
  function go(delta) {
    var n = state.changeStarts.length;
    if (!n) { announce('No changes in this view'); return; }
    state.cur = state.cur < 0 ? (delta > 0 ? 0 : n - 1) : (state.cur + delta + n) % n;
    scrollToRow(state.changeStarts[state.cur], true);
    updatePos();
  }
  function updatePos() {
    var n = state.changeStarts.length;
    announce(n ? (state.cur >= 0 ? 'Change block ' + (state.cur + 1) + ' of ' + n : n + ' change block' + (n === 1 ? '' : 's') + ' in this view') : (state.res ? 'No changes in this view' : ''));
  }

  /* Find the row for an original line in the current view */
  function rowForLine(side, line) {
    if (!line) return -1;
    var rows = state.rows, best = -1, bestD = Infinity;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.t === 'skip') continue;
      var l = side === 'a' ? r.a : r.b;
      if (!l) continue;
      var o = r.n ? origLine(side, l, true) : l;
      var dd = Math.abs(o - line);
      if (o >= line && dd < bestD) { best = i; bestD = dd; if (dd === 0) break; }
    }
    return best;
  }
  function gotoItem(idx) {
    var it = state.res.items[idx];
    if (!it) return;
    state.selItem = idx;
    if (state.view === 'logic' && it.category === 'Cosmetic') setView('raw');
    var row = it.a && it.a.from ? rowForLine('a', it.a.from) : -1;
    if (row < 0 && it.b && it.b.from) row = rowForLine('b', it.b.from);
    if (row < 0 && state.view !== 'raw') { setView('raw'); row = it.a && it.a.from ? rowForLine('a', it.a.from) : rowForLine('b', it.b && it.b.from); }
    if (row >= 0) {
      // set the current change block to the one containing this row
      for (var k = state.changeStarts.length - 1; k >= 0; k--) if (state.changeStarts[k] <= row) { state.cur = k; break; }
      scrollToRow(row, true);
      updatePos();
    }
    Array.prototype.forEach.call(document.querySelectorAll('#changeList .item'), function (b) { b.classList.toggle('sel', +b.getAttribute('data-item') === idx); });
  }

  /* ------------------------------------------------------------------ */
  /* Summary card                                                        */
  /* ------------------------------------------------------------------ */
  var DEPTH_LABEL = { ast: 'AST analysis', token: 'Token analysis', limited: 'Limited' };
  var GROUP_LABEL = { query: 'Queries', view: 'Views', ddl: 'DDL', routine: 'Procedures and functions', dml: 'DML', other: 'Other' };
  function renderSummary() {
    var res = state.res, el = $('summary');
    if (!res) return;
    var s = res.summary;
    var vcls = s.verdict === 'Formatting only' || s.verdict === 'No differences' ? 'v-ok' : s.verdict === 'Logic changed' ? 'v-bad' : 'v-warn';
    var icon = s.verdict === 'Formatting only' || s.verdict === 'No differences' ? '&#10003;' : s.verdict === 'Logic changed' ? '!' : '?';
    var sub = s.verdict === 'Formatting only' ? 'Every change is proven cosmetic by a listed rule.' :
      s.verdict === 'No differences' ? 'Nothing to review.' :
      s.verdict === 'Logic changed' ? 'At least one change alters results, structure or behaviour.' : 'Cannot prove equivalence. A person should check the flagged changes.';
    var chips = Object.keys(s.counts).map(function (k) { return '<li class="chip">' + k + ' <b>' + s.counts[k] + '</b></li>'; }).join('') +
      '<li class="chip">Likely cosmetic <b>' + s.likely + '</b></li><li class="chip">Verify <b>' + s.uncertain + '</b></li>' +
      '<li class="chip">Highest risk <b class="risk-' + s.highestRisk + '">' + s.highestRisk + '</b></li>';
    var caps = res.capabilities;
    var capBadges = ['query', 'view', 'ddl', 'routine'].map(function (g) {
      var lvl = caps[g];
      if (lvl === 'ast' && !(res.ast && res.ast.ran)) lvl = 'token';
      return '<span class="badge ' + lvl + '" title="Depth available for ' + GROUP_LABEL[g] + ' in ' + esc(res.dialectName) + '">' + GROUP_LABEL[g] + ': ' + DEPTH_LABEL[lvl] + '</span>';
    }).join('');
    var used = Object.keys(s.depth).map(function (g) {
      var o = s.depth[g];
      return ['ast', 'token', 'limited'].filter(function (k) { return o[k]; }).map(function (k) { return '<span class="badge ' + k + '">' + (GROUP_LABEL[g] || g) + ': ' + DEPTH_LABEL[k] + ' x' + o[k] + '</span>'; }).join('');
    }).join('');
    var astLine = res.ast ? (res.ast.ran ? 'AST cross check: ' + esc(res.ast.parser) + ' (' + esc(res.ast.grammar) + '), parsed ' + res.ast.stats.parsed + ', failed ' + res.ast.stats.failed + ', skipped ' + res.ast.stats.skipped + '.' : esc(res.ast.reason || '')) : 'AST cross check: pending.';
    el.className = '';
    el.innerHTML =
      '<div><div class="verdict ' + vcls + '"><span class="icon" aria-hidden="true">' + icon + '</span><div><h2>' + esc(s.verdict) + '</h2><p>' + esc(sub) + '</p></div></div>' +
      '<ul class="chips" aria-label="Counts">' + chips + '</ul></div>' +
      '<div><strong>Why this verdict</strong><ul class="reasons">' + s.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' +
      '<div class="badges" aria-label="Depth available for this dialect">' + capBadges + '</div>' +
      '<div class="badges" aria-label="Depth used per statement type">' + used + '</div>' +
      '<div class="meta">' + esc(res.dialectName) + ' (' + esc(res.familyName) + ' family). Statements: ' + res.a.statements + ' original, ' + res.b.statements + ' modified. ' + astLine +
      ' Engine ' + res.timings.totalMs + ' ms in ' + esc(state.runWhere || '') + '. Dialect notes dated ' + esc(res.notesDate) + '.</div></div>';
  }

  /* ------------------------------------------------------------------ */
  /* Change list                                                         */
  /* ------------------------------------------------------------------ */
  function loc(it) {
    var p = [];
    if (it.a && it.a.from) p.push('Original ' + it.a.from + (it.a.to > it.a.from ? '-' + it.a.to : ''));
    if (it.b && it.b.from) p.push('Modified ' + it.b.from + (it.b.to > it.b.from ? '-' + it.b.to : ''));
    return p.join(', ') || 'Whole script';
  }
  function renderChanges() {
    var res = state.res, ul = $('changeList');
    if (!res) { ul.innerHTML = ''; $('listMeta').textContent = ''; return; }
    var cat = $('fCat').value, minRisk = +$('fRisk').value, q = $('fText').value.trim().toLowerCase(), showCos = $('fCos').checked, sort = $('fSort').value;
    var list = res.items.filter(function (it) {
      if (cat && it.category !== cat) return false;
      if (!showCos && it.category === 'Cosmetic' && !cat) return false;
      if (RISK_N[it.risk] < minRisk) return false;
      if (q && (it.title + ' ' + it.text + ' ' + it.rule + ' ' + it.object + ' ' + it.before + ' ' + it.after).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    function lineKey(it) { return (it.a && it.a.from) || (it.b && it.b.from) || 0; }
    list.sort(function (x, y) {
      if (sort === 'risk') return RISK_N[y.risk] - RISK_N[x.risk] || lineKey(x) - lineKey(y);
      if (sort === 'cat') return CAT_ORDER[x.category] - CAT_ORDER[y.category] || lineKey(x) - lineKey(y);
      if (sort === 'rule') return x.rule < y.rule ? -1 : x.rule > y.rule ? 1 : lineKey(x) - lineKey(y);
      return lineKey(x) - lineKey(y) || x.id - y.id;
    });
    var LIMIT = 1500, shown = list.slice(0, LIMIT);
    ul.innerHTML = shown.map(function (it) {
      var flags = (it.likely ? '<span class="badge limited">likely cosmetic</span>' : '') + (it.uncertain ? '<span class="badge limited">possibly equivalent, verify</span>' : '');
      var ba = (it.before || it.after) && it.category !== 'Cosmetic' ? '<div class="ba">- ' + esc(it.before) + '<br>+ ' + esc(it.after) + '</div>' : '';
      return '<li><button type="button" class="item ' + (it.category === 'Cosmetic' ? 'cosmetic' : '') + (it.id === state.selItem ? ' sel' : '') + '" data-item="' + it.id + '">' +
        '<div class="l1"><span class="cat cat-' + it.category + '">' + it.category + '</span><span class="risk risk-' + it.risk + '">Risk: ' + it.risk + '</span><code>' + esc(it.rule) + '</code>' + flags + '</div>' +
        '<div class="title">' + esc(it.title) + '</div>' +
        '<div class="l1">' + esc(loc(it)) + ' &middot; ' + esc(it.object) + '</div>' +
        '<div class="txt">' + esc(it.text) + '</div>' + ba + '</button></li>';
    }).join('');
    $('listMeta').textContent = 'Showing ' + fmt(shown.length) + ' of ' + fmt(res.items.length) + ' changes' + (list.length > LIMIT ? ' (first ' + fmt(LIMIT) + ' matching; narrow the filters to see more)' : '') + '.';
  }

  /* ------------------------------------------------------------------ */
  /* Statements, outline, notes, rules                                   */
  /* ------------------------------------------------------------------ */
  function renderStatements() {
    var res = state.res, el = $('panel-stmts');
    if (!res) { el.innerHTML = '<p>No comparison yet.</p>'; return; }
    var caps = res.capabilities;
    var html = '<h3>Depth for ' + esc(res.dialectName) + '</h3><p>' +
      ['query', 'view', 'ddl', 'routine'].map(function (g) { return '<span class="badge ' + caps[g] + '">' + GROUP_LABEL[g] + ': ' + (caps[g] === 'ast' ? 'AST analysis when the parser is loaded' : 'Token analysis') + '</span>'; }).join(' ') +
      '</p><p class="meta">' + (caps.parser ? 'Parser: ' + esc(caps.parser) + '. ' : 'No parser grammar for this dialect. ') + esc(caps.note || '') + ' A statement the parser cannot read is downgraded to token analysis; a statement with lexer errors (for example an unterminated string) is marked Limited and blocks a Formatting only verdict.</p>';
    html += '<h3>Statements (' + res.pairs.length + ')</h3><table class="data"><thead><tr><th>#</th><th>Object</th><th>Kind</th><th>Status</th><th>Depth</th><th>Original lines</th><th>Modified lines</th><th>Notes</th></tr></thead><tbody>';
    res.pairs.slice(0, 3000).forEach(function (p, i) {
      html += '<tr><td>' + (i + 1) + '</td><td class="mono">' + esc(p.label) + '</td><td>' + esc(p.kind) + '</td><td>' + esc(p.status) + (p.how && p.how !== 'key' && p.how !== 'hash' ? ' (' + esc(p.how) + ')' : '') + '</td><td><span class="badge ' + p.depth + '">' + DEPTH_LABEL[p.depth] + '</span></td>' +
        '<td>' + (p.aLines ? '<a href="#" data-line="a:' + p.aLines[0] + '">' + p.aLines[0] + '-' + p.aLines[1] + '</a>' : '') + '</td><td>' + (p.bLines ? '<a href="#" data-line="b:' + p.bLines[0] + '">' + p.bLines[0] + '-' + p.bLines[1] + '</a>' : '') + '</td>' +
        '<td>' + esc([p.astNote].concat(p.notes || []).filter(Boolean).join(' ')) + '</td></tr>';
    });
    html += '</tbody></table>';
    if (res.pairs.length > 3000) html += '<p class="meta">First 3,000 statements shown.</p>';
    el.innerHTML = html;
  }
  var OUTLINE_GLYPH = { added: '+', removed: '-', modified: '~', unchanged: '=' };
  function renderOutline() {
    var res = state.res, el = $('panel-outline');
    if (!res) { el.innerHTML = '<p>No comparison yet.</p>'; return; }
    var ps = res.pairs.filter(function (p) { return p.outline && p.outline.length; });
    if (!ps.length) { el.innerHTML = '<p>No procedures, functions or triggers with procedural blocks in this comparison.</p>'; return; }
    el.innerHTML = '<p class="meta">Blocks are matched by type and nesting. + added, - removed, ~ modified (contents differ after normalisation), = unchanged.</p>' + ps.map(function (p) {
      return '<h3>' + esc(p.label) + ' <span class="badge">' + esc(p.status) + '</span></h3><ul class="outline">' + p.outline.map(function (o) {
        var line = o.bLine ? 'b:' + o.bLine : o.aLine ? 'a:' + o.aLine : '';
        return '<li style="padding-left:' + (o.depth * 20) + 'px"><span class="st st-' + o.status + '" title="' + o.status + '">' + OUTLINE_GLYPH[o.status] + '</span><span class="ty">' + esc(o.type) + '</span>' +
          (line ? '<a href="#" class="lb" data-line="' + line + '">' + esc(o.label || '(line ' + line.slice(2) + ')') + '</a>' : '<span class="lb">' + esc(o.label) + '</span>') + '<span class="sr-only">' + o.status + '</span></li>';
      }).join('') + '</ul>';
    }).join('');
  }

  function srcLinks(list) {
    return list.map(function (s) {
      var url = s.url || s;
      if (!/^https?:/.test(url)) return '<span class="unverified">unverified (no source found)</span>';
      return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url.replace(/^https?:\/\//, '').slice(0, 70)) + '</a>' + (s.verified === false ? ' <span class="unverified">unverified</span>' : '');
    }).join('<br>');
  }
  // Lexical facts the research could not confirm for a member (research-dialects, retrieved 2026-12-15).
  // The engine still applies the base-family behaviour; the notes panel labels these "unverified".
  var PG_MEMBERS = ['redshift', 'greenplum', 'cockroachdb', 'yugabyte', 'timescaledb', 'aurora_pg'];
  var UNVERIFIED = { nested: PG_MEMBERS.concat(['snowflake', 'duckdb', 'trino', 'presto', 'athena']), dollar: PG_MEMBERS,
    backslash: ['oracle', 'tsql', 'synapse', 'azuresql', 'sqlite', 'trino', 'presto', 'athena'], fold: ['sqlite', 'cockroachdb', 'trino', 'presto', 'athena'] };
  function unv(feature, id) { return UNVERIFIED[feature].indexOf(id) >= 0 ? ' (unverified)' : ''; }
  var FORM_KEYS = ['postgres', 'oracle', 'mysql', 'snowflake', 'tsql', 'bigquery', 'databricks', 'trino', 'sqlite', 'duckdb'];
  var FORM_LABEL = { postgres: 'PostgreSQL', oracle: 'Oracle', mysql: 'MySQL', snowflake: 'Snowflake', tsql: 'T-SQL', bigquery: 'BigQuery', databricks: 'Databricks', trino: 'Trino', sqlite: 'SQLite', duckdb: 'DuckDB' };
  function formKey(id) { var d = E.DIALECTS[id]; return id === 'duckdb' ? 'duckdb' : d.family; }
  function renderNotes() {
    var el = $('panel-notes'), d = E.DIALECTS[state.dialect], m = NOTES.members[d.id], base = NOTES.members[d.family];
    var mine = formKey(d.id);
    var otherSel = $('notesOther') ? $('notesOther').value : (mine === 'postgres' ? 'oracle' : 'postgres');
    if (otherSel === mine) otherSel = mine === 'postgres' ? 'oracle' : 'postgres';
    var html = '<h3>' + esc(d.name) + ' (' + esc(d.familyName) + ' family)</h3>';
    if (m) {
      html += '<div class="note-box"><p><strong>' + (d.isBase ? 'Base dialect' : 'Differences from the base dialect') + '</strong> (' + esc(m.verdict) + ' as a member of the ' + esc(d.familyName) + ' family): ' + esc(m.text) + '</p>' +
        '<p class="srcs">Sources, retrieved ' + esc(m.retrieved) + ': ' + (m.urls.length ? srcLinks(m.urls.map(function (u) { return { url: u }; })) : '<span class="unverified">unverified</span>') + '</p></div>';
    }
    if (!d.isBase && base) html += '<div class="note-box"><p><strong>Base dialect ' + esc(E.DIALECTS[d.family].name) + ':</strong> ' + esc(base.text) + '</p><p class="srcs">Retrieved ' + esc(base.retrieved) + ': ' + srcLinks(base.urls.map(function (u) { return { url: u }; })) + '</p></div>';
    var L = d.lex;
    var feats = [
      ['Identifier case rule applied', E.caseRuleText(d, settings()) + unv('fold', d.id)],
      ['Nested block comments', (L.nested ? 'Yes (a /* inside a comment opens an inner comment)' : 'No') + unv('nested', d.id)],
      ['Double quotes', L.dq === 'ident' ? 'Quoted identifier (case preserved, compared exactly)' : 'String literal'],
      ['Backslash escapes in strings', (L.backslash ? 'Yes' : 'No (doubled quote only)' + (L.estr ? '; E\'...\' strings support escapes' : '')) + unv('backslash', d.id)],
      ['Dollar quoting', (L.dollar === 'tag' ? '$$...$$ and $tag$...$tag$' : L.dollar === 'plain' ? '$$...$$' : 'No') + unv('dollar', d.id)],
      ['Other quoting', [L.backtick ? 'backtick identifiers' : '', L.bracket ? '[bracket] identifiers' : '', L.qquote ? "q'[...]' alternative quoting" : '', L.triple ? 'triple-quoted strings' : '', L.rawPrefix ? "r'' raw strings" : ''].filter(Boolean).join(', ') || 'None'],
      ['Script delimiters', [L.go ? 'GO batch separator' : '', L.slash ? '/ on its own line ends a PL/SQL block' : '', L.delimiterCmd ? 'DELIMITER command' : ''].filter(Boolean).join(', ') || 'Semicolon'],
      ['Optimizer hints', L.hints ? L.hints + ' hint comments are treated as PERFORMANCE changes, never cosmetic' : 'No hint comment syntax; comments are cosmetic'],
      ['Executable comments', L.execComment ? '/*! ... */ comments are executed by MySQL and treated as LOGIC' : 'None']
    ];
    html += '<h3>Lexical rules the engine applies</h3><table class="data"><tbody>' + feats.map(function (f) { return '<tr><th scope="row">' + esc(f[0]) + '</th><td>' + markUnverified(f[1]) + '</td></tr>'; }).join('') + '</tbody></table>' +
      '<p class="meta">Rows marked unverified follow the base family behaviour because the member-specific documentation could not be confirmed. If a script relies on one of these behaviours (for example nested block comments), confirm it against the vendor documentation before trusting a Formatting only verdict.</p>';
    html += '<p class="meta">' + esc(NOTES.method) + ' All notes retrieved ' + esc(NOTES.retrieved) + '.</p>';
    html += '<h3>Function equivalents (' + NOTES.functions.length + ' pairs)</h3><p><label>Compare ' + esc(FORM_LABEL[mine]) + ' with <select id="notesOther">' +
      FORM_KEYS.filter(function (k) { return k !== mine; }).map(function (k) { return '<option value="' + k + '"' + (k === otherSel ? ' selected' : '') + '>' + FORM_LABEL[k] + '</option>'; }).join('') +
      '</select></label> <label><input type="checkbox" id="notesAll"' + (state.notesAll ? ' checked' : '') + '> Show all dialects</label></p>';
    var cols = state.notesAll ? FORM_KEYS : [mine, otherSel];
    html += '<table class="data"><thead><tr><th>Concept</th>' + cols.map(function (k) { return '<th>' + FORM_LABEL[k] + (k === mine ? ' (selected)' : '') + '</th>'; }).join('') + '<th>Behaviour note</th><th>Sources (retrieved ' + esc(NOTES.retrieved) + ')</th></tr></thead><tbody>';
    NOTES.functions.forEach(function (f) {
      html += '<tr><td><strong>' + esc(f.concept) + '</strong></td>' + cols.map(function (k) { return '<td class="mono">' + markUnverified(f.forms[k] || 'n/a') + '</td>'; }).join('') +
        '<td>' + esc(f.note) + '</td><td class="srcs">' + srcLinks(f.sources) + '</td></tr>';
    });
    html += '</tbody></table><p class="meta">A form marked unverified could not be checked against the vendor page during research and must be confirmed before use.</p>';
    el.innerHTML = html;
  }
  function markUnverified(s) { return esc(s).replace(/\(unverified\)/g, '<span class="unverified">(unverified)</span>'); }

  function renderRules() {
    var el = $('panel-rules');
    var q = state.rulesQ || '';
    var rows = E.RULES.filter(function (r) { return !q || (r.id + ' ' + r.title + ' ' + r.category + ' ' + r.template + ' ' + r.rationale).toLowerCase().indexOf(q.toLowerCase()) >= 0; });
    el.innerHTML = '<p>The classification policy is one data-driven table inside the engine. Each finding in the change list names the rule that produced it. Cosmetic rules are the only source of an equivalence claim.</p>' +
      '<p><label>Filter rules <input type="search" id="rulesQ" value="' + esc(q) + '"></label> <span class="meta">' + rows.length + ' of ' + E.RULES.length + ' rules</span></p>' +
      '<table class="data"><thead><tr><th>Id</th><th>Category</th><th>Risk</th><th>Stage</th><th>Dialects</th><th>Plain English template</th><th>Rationale</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td class="mono">' + esc(r.id) + '</td><td><span class="cat cat-' + r.category + '">' + r.category + '</span>' + (r.likely ? ' likely' : '') + (r.uncertain ? ' verify' : '') + '</td><td class="risk-' + r.risk + '">' + r.risk + '</td><td>' + esc(r.stage) +
          '</td><td>' + esc(r.dialects === '*' ? 'all' : [].concat(r.dialects).join(', ')) + '</td><td>' + esc(r.template) + '</td><td>' + esc(r.rationale) + '</td></tr>';
      }).join('') + '</tbody></table>';
    var inp = $('rulesQ');
    inp.addEventListener('input', function () { state.rulesQ = inp.value; var pos = inp.selectionStart; renderRules(); var n = $('rulesQ'); n.focus(); n.setSelectionRange(pos, pos); });
  }

  /* ------------------------------------------------------------------ */
  /* Exports: built locally, saved with a Blob download                  */
  /* ------------------------------------------------------------------ */
  function exportMeta() { return { generated: new Date().toISOString(), tool: 'SQL Compare' }; }
  function download(name, mime, text) {
    var url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function doExport(kind) {
    if (!state.res) { $('exportMsg').textContent = 'Run a comparison first.'; return; }
    var stamp = new Date().toISOString().slice(0, 10);
    var base = 'sql-compare-' + state.res.dialect + '-' + stamp;
    if (kind === 'md') download(base + '.md', 'text/markdown', E.toMarkdown(state.res, exportMeta()));
    if (kind === 'html') download(base + '.html', 'text/html', E.toHTML(state.res, exportMeta()));
    if (kind === 'json') download(base + '.json', 'application/json', E.toJSON(state.res, exportMeta()));
    $('exportMsg').textContent = 'Saved ' + kind.toUpperCase() + ' export.';
  }

  /* ------------------------------------------------------------------ */
  /* Samples and the 5,000 line generator                                */
  /* ------------------------------------------------------------------ */
  function samplesFor(id) { var d = E.DIALECTS[id]; return SAMPLES[d.family] || SAMPLES.postgres; }
  function buildSampleMenu() {
    var sel = $('sampleSel');
    sel.innerHTML = '<option value="">Load a sample for ' + esc(E.DIALECTS[state.dialect].familyName) + '</option>' +
      samplesFor(state.dialect).map(function (s, i) { return '<option value="' + i + '">' + esc(s.name) + '</option>'; }).join('');
  }
  function loadSample(i) {
    var s = samplesFor(state.dialect)[i];
    if (!s) return;
    $('srcA').value = s.a; $('srcB').value = s.b;
    updateCounts(); compare();
  }
  // Deterministic synthetic script: views, queries, DDL and DML over
  // orders, customers and accounts; the modified side gets cosmetic edits
  // everywhere and a logic edit in roughly one statement in twelve.
  function generate(lines) {
    var d = E.DIALECTS[state.dialect], fam = d.family;
    var seed = 7;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
    var lim = fam === 'tsql' ? function (n) { return { top: 'TOP ' + n + ' ', tail: '' }; } : fam === 'oracle' ? function (n) { return { top: '', tail: '\nFETCH FIRST ' + n + ' ROWS ONLY' }; } : function (n) { return { top: '', tail: '\nLIMIT ' + n }; };
    var term = fam === 'tsql' ? '\nGO' : ';';
    var A = [], B = [], i = 0, cA = 0, cB = 0;
    for (;;) {
      var t = i % 4, logic = rnd() < 0.08, a, b;
      var tbl = ['orders', 'customers', 'accounts', 'payments'][i % 4], col = ['amount', 'balance', 'total', 'quantity'][i % 4];
      if (t === 0) {
        var L = lim(10 + (i % 50));
        a = 'SELECT ' + L.top + 'o.order_id, o.customer_id, SUM(o.' + col + ') AS total_' + i + '\nFROM orders o\nINNER JOIN customers c ON c.customer_id = o.customer_id\nWHERE o.status = \'open\' AND o.' + col + ' > ' + (i % 97) + '\nGROUP BY o.order_id, o.customer_id' + L.tail + term;
        b = 'select ' + L.top.toLowerCase() + 'o.order_id, o.customer_id, sum(o.' + col + ') as total_' + i + ' -- generated\nfrom orders o\njoin customers c on c.customer_id = o.customer_id\nwhere o.' + col + ' > ' + (logic ? (i % 97) + 1 : i % 97) + ' and o.status = \'open\'\ngroup by o.order_id, o.customer_id' + L.tail.toLowerCase() + term;
      } else if (t === 1) {
        a = 'CREATE VIEW v_' + tbl + '_' + i + ' AS\nSELECT a.account_id, a.' + col + ', a.created_at\nFROM ' + tbl + ' a\nWHERE a.created_at >= ' + (fam === 'tsql' ? "'2026-01-01'" : "DATE '2026-01-01'") + term;
        b = 'CREATE VIEW v_' + tbl + '_' + i + ' AS\nSELECT a.account_id,\n       a.' + col + ',\n       a.created_at\n  FROM ' + tbl + ' a\n WHERE a.created_at ' + (logic ? '>' : '>=') + ' ' + (fam === 'tsql' ? "'2026-01-01'" : "DATE '2026-01-01'") + term;
      } else if (t === 2) {
        a = 'CREATE TABLE ' + tbl + '_' + i + ' (\n  id INT NOT NULL,\n  ' + col + ' DECIMAL(12,2),\n  note VARCHAR(100)\n)' + term;
        b = 'create table ' + tbl + '_' + i + ' (\n  id int not null,\n  ' + col + ' decimal(' + (logic ? '10' : '12') + ',2),\n  note varchar(100)\n)' + term;
      } else {
        a = 'UPDATE accounts SET balance = balance - ' + (i % 13) + ' WHERE account_id = ' + i + ' AND status = \'active\'' + term;
        b = 'UPDATE accounts\n   SET balance = balance - ' + (i % 13) + '\n WHERE status = \'active\' AND account_id = ' + (logic ? i + 1 : i) + term;
      }
      var la = a.split('\n').length + 1, lb = b.split('\n').length + 1;
      if (cA + la > lines || cB + lb > lines) break;
      A.push(a, ''); B.push(b, '');
      cA += la; cB += lb; i++;
    }
    // pad both sides with comment lines to exactly the requested length
    while (cA < lines) { A.push('-- end of generated script'); cA++; }
    while (cB < lines) { B.push('-- end of generated script'); cB++; }
    return { a: A.join('\n'), b: B.join('\n') };
  }
  function runGenerator() {
    var g = generate(5000);
    $('srcA').value = g.a; $('srcB').value = g.b;
    updateCounts();
    state.benchmark = true;
    compare();
  }
  function reportBenchmark(res, ms) {
    var msg = 'Benchmark: ' + fmt(res.a.lines) + ' + ' + fmt(res.b.lines) + ' lines, ' + fmt(res.a.statements + res.b.statements) + ' statements, ' + fmt(res.items.length) + ' findings. Engine ' + res.timings.totalMs + ' ms, end to end ' + ms + ' ms.';
    console.info('[SQL Compare] ' + msg);
    announce(msg);
    window.__sqlCompareBenchmark = { lines: res.a.lines, engineMs: res.timings.totalMs, endToEndMs: ms, timings: res.timings, where: state.runWhere };
  }

  /* ------------------------------------------------------------------ */
  /* Render all                                                          */
  /* ------------------------------------------------------------------ */
  function renderAll(keepScroll) {
    var top = paneA.scrollTop;
    renderSummary();
    buildRows(); sizePanes();
    if (keepScroll) { paneA.scrollTop = paneB.scrollTop = top; }
    paintPanes(); updatePos();
    renderChanges(); renderStatements(); renderOutline();
  }
  function clearResults() {
    state.res = null; state.rows = []; state.changeStarts = [];
    $('summary').className = 'empty';
    $('summary').textContent = 'Paste SQL on both sides or load a sample, then compare.';
    paintPanes(); renderChanges(); renderStatements(); renderOutline(); updatePos();
  }

  /* ------------------------------------------------------------------ */
  /* Tabs                                                                */
  /* ------------------------------------------------------------------ */
  function selectTab(btn, focus) {
    var tabs = document.querySelectorAll('[role="tab"]');
    Array.prototype.forEach.call(tabs, function (t) {
      var on = t === btn;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
    if (btn.id === 'tab-notes') renderNotes();
    if (btn.id === 'tab-rules') renderRules();
    if (focus) btn.focus();
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */
  function typing(e) { var t = e.target; return t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable); }
  function bind() {
    $('dialect').addEventListener('change', function () {
      state.dialect = this.value; store.set('dialect', state.dialect);
      showRelevantSettings(); buildSampleMenu(); renderNotes(); updateFoot();
      if ($('srcA').value || $('srcB').value) compare();
    });
    $('settingsBtn').addEventListener('click', function () { var s = $('settings'); s.hidden = !s.hidden; this.setAttribute('aria-expanded', String(!s.hidden)); });
    ['lctn', 'bqci'].forEach(function (id) { $(id).addEventListener('change', compare); });
    Array.prototype.forEach.call(document.querySelectorAll('input[name="coll"]'), function (r) { r.addEventListener('change', compare); });
    $('useAst').addEventListener('change', compare);
    $('rememberSql').addEventListener('change', function () {
      if (this.checked) { store.set('rememberSql', '1'); store.set('sqlA', $('srcA').value); store.set('sqlB', $('srcB').value); }
      else { store.del('rememberSql'); store.del('sqlA'); store.del('sqlB'); }
    });
    $('themeBtn').addEventListener('click', cycleTheme);
    $('helpBtn').addEventListener('click', function () { $('helpDlg').showModal(); });
    $('helpClose').addEventListener('click', function () { $('helpDlg').close(); });
    $('srcA').addEventListener('input', onInput);
    $('srcB').addEventListener('input', onInput);
    $('compareBtn').addEventListener('click', compare);
    $('sampleSel').addEventListener('change', function () { if (this.value !== '') loadSample(+this.value); this.value = ''; });
    $('genBtn').addEventListener('click', runGenerator);
    $('swapBtn').addEventListener('click', function () { var a = $('srcA').value; $('srcA').value = $('srcB').value; $('srcB').value = a; updateCounts(); compare(); });
    $('clearBtn').addEventListener('click', function () { $('srcA').value = $('srcB').value = ''; updateCounts(); clearResults(); hideAlert(); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-open]'), function (b) {
      b.addEventListener('click', function () { state.openSide = b.getAttribute('data-open'); $('fileInput').value = ''; $('fileInput').click(); });
    });
    $('fileInput').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var r = new FileReader();   // reads the file locally; nothing is uploaded
      r.onload = function () { $(state.openSide === 'B' ? 'srcB' : 'srcA').value = String(r.result); updateCounts(); compare(); };
      r.readAsText(f);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (b) { b.addEventListener('click', function () { setView(b.getAttribute('data-view')); }); });
    $('prevBtn').addEventListener('click', function () { go(-1); });
    $('nextBtn').addEventListener('click', function () { go(1); });
    $('syncH').addEventListener('change', function () { if (this.checked) paneB.scrollLeft = paneA.scrollLeft; });
    ['fCat', 'fRisk', 'fSort', 'fCos'].forEach(function (id) { $(id).addEventListener('change', renderChanges); });
    $('fText').addEventListener('input', renderChanges);
    $('changeList').addEventListener('click', function (e) {
      var b = e.target.closest('.item');
      if (b) gotoItem(+b.getAttribute('data-item'));
    });
    document.addEventListener('click', function (e) {
      var a = e.target.closest('[data-line]');
      if (!a) return;
      e.preventDefault();
      var parts = a.getAttribute('data-line').split(':');
      if (state.view !== 'raw') setView('raw');
      var row = rowForLine(parts[0], +parts[1]);
      if (row >= 0) { scrollToRow(row, true); paneA.focus(); }
    });
    $('panel-notes').addEventListener('change', function (e) {
      if (e.target.id === 'notesOther') renderNotes();
      if (e.target.id === 'notesAll') { state.notesAll = e.target.checked; renderNotes(); }
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-export]'), function (b) { b.addEventListener('click', function () { doExport(b.getAttribute('data-export')); }); });
    $('copyMd').addEventListener('click', function () {
      if (!state.res) { $('exportMsg').textContent = 'Run a comparison first.'; return; }
      var md = E.toMarkdown(state.res, exportMeta());
      var ok = function () { $('exportMsg').textContent = 'Markdown copied to the clipboard.'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(md).then(ok, function () { $('exportMsg').textContent = 'Clipboard not available; use Download Markdown.'; });
      else $('exportMsg').textContent = 'Clipboard not available; use Download Markdown.';
    });
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { selectTab(t); });
      t.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); selectTab(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length], true); }
        if (e.key === 'Home') { e.preventDefault(); selectTab(tabs[0], true); }
        if (e.key === 'End') { e.preventDefault(); selectTab(tabs[tabs.length - 1], true); }
      });
    });
    // Keyboard scrolling inside the focused pane
    [paneA, paneB].forEach(function (p) {
      p.addEventListener('keydown', function (e) {
        var step = { ArrowDown: RH, ArrowUp: -RH, PageDown: p.clientHeight - RH, PageUp: -(p.clientHeight - RH) }[e.key];
        if (step) { e.preventDefault(); p.scrollTop += step; }
        if (e.key === 'Home' && e.ctrlKey) { p.scrollTop = 0; }
        if (e.key === 'End' && e.ctrlKey) { p.scrollTop = p.scrollHeight; }
      });
    });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); compare(); return; }
      if (e.key === 'F7') { e.preventDefault(); go(e.shiftKey ? -1 : 1); return; }
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); go(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if ($('helpDlg').open) return;
      switch (e.key) {
        case 'n': case 'j': go(1); break;
        case 'p': case 'k': go(-1); break;
        case '1': setView('raw'); break;
        case '2': setView('norm'); break;
        case '3': setView('logic'); break;
        case 't': cycleTheme(); break;
        case '/': e.preventDefault(); $('fText').focus(); break;
        case '?': $('helpDlg').showModal(); break;
        default: return;
      }
    });
  }
  function updateFoot() {
    var d = E.DIALECTS[state.dialect];
    $('footMeta').textContent = 'Engine ' + E.VERSION + '. Dialect: ' + d.name + ' (' + d.familyName + ' family). Dialect notes dated ' + E.NOTES_DATE + '. Cap: ' + fmt(E.MAX_LINES) + ' lines per side.';
  }

  /* ------------------------------------------------------------------ */
  /* Start                                                               */
  /* ------------------------------------------------------------------ */
  function start() {
    initTheme();
    buildDialectPicker();
    showRelevantSettings();
    buildSampleMenu();
    setupPanes();
    bind();
    updateFoot();
    renderNotes(); renderStatements(); renderOutline(); renderChanges(); paintPanes();
    if (store.get('rememberSql') === '1') {
      $('rememberSql').checked = true;
      $('srcA').value = store.get('sqlA') || ''; $('srcB').value = store.get('sqlB') || '';
    }
    if (!$('srcA').value && !$('srcB').value) { var s = samplesFor(state.dialect)[0]; $('srcA').value = s.a; $('srcB').value = s.b; }
    updateCounts();
    compare();
    // test hook (read only): lets automated checks inspect the latest result
    window.__sqlCompare = { state: state, compare: compare, setView: setView, go: go, gotoItem: gotoItem, generate: generate };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
