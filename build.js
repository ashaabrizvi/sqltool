#!/usr/bin/env node
/*
 * build.js: produces the single self-contained sql-compare.html from src/.
 * No dependencies and no build tooling: it only inlines text files.
 *
 *   src/template.html   page skeleton with placeholders
 *   src/style.css       styles
 *   src/engine.js       comparison engine (kept between ENGINE:BEGIN/END markers
 *                       so tests/run.js can extract it from the final HTML)
 *   src/notes.json      dialect notes and function equivalents (retrieved 2026-12-15)
 *   src/samples.js      built-in samples
 *   src/ui.js           user interface
 *
 * Usage: node build.js
 */
'use strict';
var fs = require('fs');
var path = require('path');

var dir = path.join(__dirname, 'src');
function read(f) { return fs.readFileSync(path.join(dir, f), 'utf8'); }

// Script text must not contain a closing script tag, or the HTML parser would end the block early.
function safeScript(name, text) {
  if (/<\/script/i.test(text)) throw new Error(name + ' contains a closing script tag; escape it before building.');
  return text;
}

var html = read('template.html');
var parts = {
  '/*@CSS@*/': read('style.css'),
  '/*@ENGINE@*/': safeScript('engine.js', read('engine.js')),
  '/*@NOTES@*/': safeScript('notes.json', JSON.stringify(JSON.parse(read('notes.json')))),
  '/*@SAMPLES@*/': safeScript('samples.js', read('samples.js')),
  '/*@UI@*/': safeScript('ui.js', read('ui.js'))
};
Object.keys(parts).forEach(function (k) {
  if (html.split(k).length !== 2) throw new Error('Placeholder ' + k + ' must appear exactly once in template.html');
  // split/join avoids special replacement patterns such as $& in the inserted text
  html = html.split(k).join(parts[k]);
});
if (html.indexOf('ENGINE:BEGIN') < 0 || html.indexOf('ENGINE:END') < 0) throw new Error('Engine markers missing');

var out = path.join(__dirname, 'sql-compare.html');
fs.writeFileSync(out, html);
console.log('Wrote ' + path.relative(process.cwd(), out) + ' (' + Math.round(html.length / 1024) + ' KB)');
