// Our own symbols (static/tool-icons-v1.js): every tool has one, its rings are the points you click, and its straight lines fill whole pixels.
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..'), html = fs.readFileSync(path.join(root, 'protrader_mobile.html'), 'utf8');
global.window = global; require('../static/tool-icons-v1.js'); const P = global.PTI;
const kinds = [...html.slice(html.indexOf("  const GROUPS = ["), html.indexOf('  const LABEL = Object.fromEntries(GROUPS')).matchAll(/\['([\w-]+)', '[^']+'\]/g)].map(m => m[1]);
const all = [P.tool, P.ui, P.nav, P.mini].flatMap(o => Object.entries(o));

test('every drawing tool on the bar has its own symbol', () => {
  assert.ok(kinds.length >= 85, `${kinds.length} tools`);
  for (const k of kinds) assert.ok(P.tool[k], `no symbol for ${k}`);
  assert.equal(new Set(kinds.map(k => P.tool[k])).size, kinds.length, 'two tools share a symbol');
});

test('rings and dots are the points you click to place the drawing', () => {
  const clicks = { 'horizontal-line': 1, 'vertical-line': 1, 'long-position': 1, 'anchored-vwap': 1, 'trend-line': 2, ray: 2, 'gann-fan': 2, 'fib-retracement': 2, rectangle: 2, circle: 2, 'price-range': 2,
    'fib-wedge': 3, ellipse: 3, triangle: 3, pitchfork: 3, 'parallel-channel': 3, 'flat-top-bottom': 3, 'trend-based-fib-extension': 3, 'abcd-pattern': 4, 'xabcd-pattern': 5, 'elliott-impulse': 6, 'head-and-shoulders': 7 };
  for (const [k, n] of Object.entries(clicks)) assert.equal((P.tool[k].match(/a2 2 0 1 0 4 0|a1\.5 1\.5 0 1 0 3 0/g) || []).length, n, k);
});

test('level and upright lines sit on half pixels, so a 1-pixel line is never smeared over two', () => {
  for (const [k, s] of all) {
    assert.ok(!/NaN|undefined/.test(s), k);
    for (const [, cls, d] of s.matchAll(/<path(?: class="(\w)")? d="([^"]*)"/g)) {
      if (cls === 'f') continue;                                         // filled marks have edges on whole pixels instead
      let x = 0, y = 0;
      for (const [, c, a] of d.matchAll(/([MLHVAaCcz])([^MLHVAaCcz]*)/g)) {
        const v = (a.match(/-?[\d.]+/g) || []).map(Number), half = (n, w) => assert.equal(Math.abs(n % 1), 0.5, `${k}: ${w} line at ${n}`);
        if (c === 'H') { half(y, 'level'); x = v[0]; } else if (c === 'V') { half(x, 'upright'); y = v[0]; }
        else if (c === 'L') { if (v[1] === y && v[0] !== x) half(y, 'level'); if (v[0] === x && v[1] !== y) half(x, 'upright'); [x, y] = v; }
        else if (c === 'M') [x, y] = v; else if (c === 'A' || c === 'C') [x, y] = v.slice(-2); else if (c === 'a' || c === 'c') { x += v.at(-2); y += v.at(-1); }
      }
    }
  }
});

test('the page shows them at the size they were drawn for and draws no older ones beside them', () => {
  assert.match(html, /svg\.pti\{width:28px!important;height:28px!important;/); assert.match(html, /svg\.pti\.s\{width:18px!important;height:18px!important\}/);
  assert.ok(html.indexOf('/static/tool-icons-v1.js') < html.indexOf('/static/candle-store.js'), 'loaded before the code that uses it');
  const bar = html.slice(html.indexOf('id="wsTogWatch"'), html.indexOf('title="Workspace settings"') + 900); assert.equal((bar.match(/class="ws-ico" /g) || []).length, 0);
  for (const f of ['day-v1.js', 'events-v1.js']) assert.ok(!/class="ws-ico" viewBox="0 0 24 24"/.test(fs.readFileSync(path.join(root, 'static', f), 'utf8')), f);
});

test('the left bar runs in order of use: what a trade needs today, then the rest', () => {
  const bar = html.slice(html.indexOf('id="wsBar"'), html.indexOf('</nav>', html.indexOf('id="wsBar"')));
  assert.deepEqual([...bar.matchAll(/class="ws-lbl">([^<]+)<|class="(ws-sep|ws-spacer)/g)].map(m => m[1] || m[2]).slice(0, 13),
    ['Markets', 'Analysis', 'Positions', 'Timeframes', 'ws-sep', 'Tools', 'Portfolio', 'APEX', 'Prop', 'Learn', 'Community', 'ws-spacer', 'Theme']);
  for (const f of ['day-v1.js', 'events-v1.js']) assert.match(fs.readFileSync(path.join(root, 'static', f), 'utf8'), /insertBefore\(b, [^;]*\[data-go=mtf\]/, `${f}: Trading day and News stand before Timeframes`);
});
