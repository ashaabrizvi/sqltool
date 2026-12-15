/*
 * Browser verification with Playwright (Chromium).
 *   node tests/browser.js [outDir]
 * - loads sql-compare.html from disk
 * - serves the node-sql-parser CDN URL from a local npm copy when
 *   SQLC_PARSER_DIR points at node-sql-parser/umd (otherwise the CDN is
 *   blocked, which exercises the fallback path)
 * - records every network request, console error and page error
 * - takes screenshots, exercises views, navigation, change list, tabs and exports
 * - runs the 5,000 line generator and reports timings
 */
'use strict';
var path = require('path');
var fs = require('fs');
var chromium = require('playwright').chromium;

var root = path.join(__dirname, '..');
var outDir = process.argv[2] || path.join(root, 'tests', 'output');
fs.mkdirSync(outDir, { recursive: true });
var parserDir = process.env.SQLC_PARSER_DIR || path.join(__dirname, '..', 'node_modules', 'node-sql-parser', 'umd');
var url = 'file://' + path.join(root, 'sql-compare.html');

var results = [], failures = 0;
function check(name, ok, detail) {
  results.push((ok ? 'ok   ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
  if (!ok) failures++;
}

async function session(browser, opts) {
  var ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, deviceScaleFactor: opts.scale || 1, acceptDownloads: true, colorScheme: opts.scheme || 'light' });
  var page = await ctx.newPage();
  var log = { requests: [], errors: [], console: [] };
  page.on('request', function (r) { log.requests.push(r.url()); });
  page.on('pageerror', function (e) { log.errors.push(String(e)); });
  page.on('console', function (m) { log.console.push(m.type() + ': ' + m.text()); if (m.type() === 'error') log.errors.push(m.text()); });
  await page.route('https://cdn.jsdelivr.net/**', async function (route) {
    var m = /node-sql-parser@[\d.]+\/umd\/([a-z]+)\.umd\.js$/.exec(route.request().url());
    if (opts.cdn && m && parserDir && fs.existsSync(path.join(parserDir, m[1] + '.umd.js'))) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(path.join(parserDir, m[1] + '.umd.js')) });
    } else await route.abort();
  });
  return { ctx: ctx, page: page, log: log };
}
async function verdict(page) {
  await page.waitForFunction(function () { var s = window.__sqlCompare && window.__sqlCompare.state; return s && s.res && !s.running; }, null, { timeout: 30000 });
  return page.evaluate(function () { return window.__sqlCompare.state.res.summary.verdict; });
}
async function waitAst(page) {
  await page.waitForFunction(function () { var r = window.__sqlCompare.state.res; return r && r.ast; }, null, { timeout: 20000 });
  await page.waitForTimeout(150);
  return page.evaluate(function () { return window.__sqlCompare.state.res.ast; });
}

(async function () {
  var browser = await chromium.launch();
  try {
    /* ---------- 1. default load, CDN served locally ---------- */
    var s1 = await session(browser, { cdn: true, scale: 2 });
    var page = s1.page;
    await page.goto(url);
    var v = await verdict(page);
    check('initial sample renders a verdict', v === 'Formatting only', v);
    var ast = await waitAst(page);
    check('AST cross check ran with the routed CDN parser', !fs.existsSync(parserDir) || ast.ran === true, JSON.stringify(ast));
    var header = await page.textContent('header');
    var footer = await page.textContent('footer');
    check('header states SQL never leaves the device', /SQL never leaves the device/.test(header));
    check('footer states SQL never leaves the device', /SQL never leaves the device/.test(footer));
    await page.screenshot({ path: path.join(outDir, '01-formatting-only-light.png'), fullPage: false });

    // logic sample (view)
    await page.selectOption('#sampleSel', '1');
    v = await verdict(page);
    check('view sample gives Logic changed', v === 'Logic changed', v);
    await waitAst(page);
    var items = await page.$$eval('#changeList .item', function (els) { return els.length; });
    check('change list populated', items > 3, String(items));
    await page.click('#changeList .item');
    var sel = await page.$$eval('#changeList .item.sel', function (els) { return els.length; });
    check('clicking a change selects it and scrolls', sel === 1);
    await page.keyboard.press('Escape');
    await page.click('body', { position: { x: 5, y: 5 } });
    await page.keyboard.press('n');
    var pos = await page.textContent('#posText');
    check('keyboard n moves to the next change', /Change block 1 of/.test(pos), pos);
    await page.keyboard.press('3');
    var pressed = await page.getAttribute('[data-view="logic"]', 'aria-pressed');
    check('key 3 switches to Logic only view', pressed === 'true');
    await page.screenshot({ path: path.join(outDir, '02-view-logic-only.png') });
    await page.keyboard.press('2');
    await page.screenshot({ path: path.join(outDir, '03-view-normalised.png') });
    await page.keyboard.press('1');
    await page.screenshot({ path: path.join(outDir, '04-view-raw-logic-change.png') });


    // procedure sample with outline
    await page.selectOption('#sampleSel', '4');
    v = await verdict(page);
    check('procedure sample gives Logic changed', v === 'Logic changed', v);
    await page.click('#tab-outline');
    var outline = await page.$$eval('#panel-outline .outline li', function (els) { return els.length; });
    check('block outline rendered for procedure', outline > 0, String(outline));
    await page.screenshot({ path: path.join(outDir, '05-procedure-outline.png'), fullPage: true });

    // dialect notes
    await page.click('#tab-notes');
    var fnRows = await page.$$eval('#panel-notes table.data:last-of-type tbody tr', function (els) { return els.length; });
    check('dialect notes list at least 20 function pairs', fnRows >= 20, String(fnRows));
    var notesText = await page.textContent('#panel-notes');
    check('dialect notes show retrieved date', /2026-12-15/.test(notesText));
    await page.selectOption('#dialect', 'redshift');
    await page.waitForTimeout(300);
    notesText = await page.textContent('#panel-notes');
    check('member dialect shows Differences from the base dialect', /Differences from the base dialect/.test(notesText));
    await page.screenshot({ path: path.join(outDir, '06-dialect-notes-redshift.png'), fullPage: false });
    await page.click('#tab-rules');
    var ruleRows = await page.$$eval('#panel-rules tbody tr', function (els) { return els.length; });
    check('rules table rendered', ruleRows > 40, String(ruleRows));

    // exports
    await page.click('#tab-export');
    for (var kind of ['md', 'html', 'json']) {
      var dl = await Promise.all([page.waitForEvent('download'), page.click('[data-export="' + kind + '"]')]);
      var file = path.join(outDir, 'export.' + kind);
      await dl[0].saveAs(file);
      var txt = fs.readFileSync(file, 'utf8');
      check('export ' + kind + ' contains dialect, depth and notes date', /Redshift/.test(txt) && /2026-12-15/.test(txt) && /(Token analysis|AST analysis|Limited|"depth")/.test(txt), dl[0].suggestedFilename());
      if (kind === 'json') { try { JSON.parse(txt); check('JSON export parses', true); } catch (e) { check('JSON export parses', false, e.message); } }
    }

    // themes
    await page.selectOption('#dialect', 'postgres');
    await page.selectOption('#sampleSel', '1');
    await verdict(page);
    await page.click('#themeBtn');
    check('theme switches to dark', (await page.getAttribute('html', 'data-theme')) === 'dark');
    await page.screenshot({ path: path.join(outDir, '07-dark-theme.png') });
    await page.click('#themeBtn');
    check('theme switches to high contrast', (await page.getAttribute('html', 'data-theme')) === 'contrast');
    await page.screenshot({ path: path.join(outDir, '08-high-contrast.png') });
    await page.click('#themeBtn');

    // storage: only dialect and theme
    var keys = await page.evaluate(function () { return Object.keys(localStorage); });
    check('localStorage holds only dialect and theme', keys.every(function (k) { return /^sqlcompare\.(dialect|theme)$/.test(k); }), keys.join(','));

    // 5,000 line benchmark
    await page.click('#genBtn');
    await page.waitForFunction(function () { return window.__sqlCompareBenchmark; }, null, { timeout: 60000 });
    var bench = await page.evaluate(function () { return window.__sqlCompareBenchmark; });
    check('5,000 line benchmark completed in a worker', bench.lines === 5000 && bench.where === 'worker', JSON.stringify(bench));
    var t0 = Date.now();
    await page.evaluate(function () { var a = document.getElementById('paneA'); a.scrollTop = a.scrollHeight / 2; a.dispatchEvent(new Event('scroll')); });
    await page.waitForTimeout(50);
    var rendered = await page.$$eval('#layerA .row', function (els) { return els.length; });
    check('virtualised pane renders only a window of rows', rendered > 0 && rendered < 300, rendered + ' rows in DOM, scroll paint ' + (Date.now() - t0) + ' ms');
    await page.screenshot({ path: path.join(outDir, '09-benchmark-5000-lines.png') });
    var synced = await page.evaluate(function () { var a = document.getElementById('paneA'), b = document.getElementById('paneB'); a.scrollTop = 4000; return new Promise(function (r) { setTimeout(function () { r([a.scrollTop, b.scrollTop]); }, 150); }); });
    check('panes scroll in sync', synced[0] === 4000 && synced[1] === 4000, JSON.stringify(synced));

    // cap message
    await page.evaluate(function () { var a = new Array(20002).join('SELECT 1;\n'); document.getElementById('srcA').value = a; document.getElementById('srcB').value = a; window.__sqlCompare.compare(); });
    var alertText = await page.textContent('#alertBox');
    check('cap shows a clear message', /above the analysis cap/.test(alertText), alertText.slice(0, 90));

    var foreign = s1.log.requests.filter(function (r) { return !/^file:|^blob:|^data:|^https:\/\/cdn\.jsdelivr\.net\/npm\/node-sql-parser@/.test(r); });
    check('no network requests except the optional parser script', foreign.length === 0, foreign.join(', '));
    check('no console or page errors (session 1)', s1.log.errors.length === 0, s1.log.errors.join(' | '));
    fs.writeFileSync(path.join(outDir, 'console-session1.txt'), s1.log.console.join('\n'));
    await s1.ctx.close();

    /* ---------- 2. CDN unavailable: fallback ---------- */
    var s2 = await session(browser, { cdn: false });
    await s2.page.goto(url);
    v = await verdict(s2.page);
    var ast2 = await waitAst(s2.page);
    check('parser unavailable: tool still works', v === 'Formatting only' && ast2.ran === false, v + ' / ' + ast2.reason);
    var status = await s2.page.textContent('#parserStatus');
    check('parser status explains the fallback', /unavailable|timed out/.test(status), status);
    var errs2 = s2.log.errors.filter(function (e) { return !/ERR_FAILED|net::|Failed to load resource/.test(e); });
    check('no page errors in fallback session (blocked request aside)', errs2.length === 0, errs2.join(' | '));
    await s2.ctx.close();

    /* ---------- 3. narrow viewport ---------- */
    var s3 = await session(browser, { cdn: false, viewport: { width: 390, height: 844 }, scale: 2 });
    await s3.page.goto(url);
    await verdict(s3.page);
    await s3.page.screenshot({ path: path.join(outDir, '10-mobile.png'), fullPage: true });
    var overflow = await s3.page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; });
    check('responsive layout has no horizontal page overflow', overflow <= 1, String(overflow));
    await s3.ctx.close();
  } finally {
    await browser.close();
  }
  console.log(results.join('\n'));
  console.log('\nbrowser checks: ' + (results.length - failures) + ' passed, ' + failures + ' failed. Screenshots in ' + outDir);
  process.exit(failures ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
