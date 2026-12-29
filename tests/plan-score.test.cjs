'use strict';
/* The playbook score must give the app the same answer the research gave. Expected values come from the Python research code. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const P = require('../static/plan-score.js'), root = path.join(__dirname, '..');
const J = JSON.parse(fs.readFileSync(path.join(root, 'static/plan-score-btc.json'), 'utf8')), CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures_plan_score.json'), 'utf8')), M = P.load(J);
const T0 = 1790000040 - 1790000040 % 60, r3 = v => Math.round(v * 1000) / 1000;
function series(seed, n = 5000) {
  let x = seed, p = 100000; const r = () => (x = x * 16807 % 2147483647) / 2147483647, out = [];
  for (let i = 0; i < n; i++) { const o = p, c = o * (1 + (r() - .5) * .0012), h = Math.max(o, c) * (1 + r() * .0003), l = Math.min(o, c) * (1 - r() * .0003); out.push({time: T0 + i * 60, open: r3(o), high: r3(h), low: r3(l), close: r3(c)}); p = c; }
  return out;
}

test('240 trees, 42 clues, and the line a setup has to beat', () => {
  assert.equal(M.trees.length, 240); assert.equal(M.clues.length, 42); assert.equal(M.seeds, 2); assert.ok(M.line > .05 && M.line < .06);
  M.trees.forEach(t => { const n = t.f.length, seen = new Set(); for (let i = 0; i < n; i++) for (const k of [t.a[i], t.b[i]]) { assert.ok(k > i && k < n || k < 0 && -k <= n + 1); assert.ok(!seen.has(k)); seen.add(k); } assert.equal(seen.size, 2 * n); });
});

test('every clue and the answer match the research code', () => {
  CASES.forEach(k => {
    const B = series(k.seed), o = P.clues(B, k.s);
    Object.entries(k.clues).forEach(([n, v]) => assert.ok(Math.abs(o[n] - v) < .02 + Math.abs(v) * .003, `${n}: ${o[n]} vs ${v}`));
    assert.ok(Math.abs(P.score(M, B, k.s).value - k.value) < .03, `${P.score(M, B, k.s).value} vs ${k.value}`);
  });
});

test('it uses nothing after the close, and says nothing when it cannot know', () => {
  const k = CASES[0], B = series(k.seed), a = P.score(M, B, k.s).value;
  assert.equal(P.score(M, B.slice(-3200), k.s) !== null, true); assert.equal(P.score(M, B.slice(-2000), k.s), null); assert.equal(P.score(null, B, k.s), null); assert.equal(P.score(M, null, k.s), null);
  assert.equal(P.score(M, B, Object.assign({}, k.s, {atr: 0})), null); assert.equal(P.score(M, B, Object.assign({}, k.s, {stop: B[B.length - 1].close})), null);
  const later = B.concat({time: B[B.length - 1].time + 60, open: 1, high: 9e9, low: 1, close: 5}); assert.equal(P.score(M, later.slice(0, B.length), k.s).value, a);
});

test('buy and sell are judged on their own side', () => {
  const k = CASES[1], B = series(k.seed), o = P.clues(B, k.s), c = B[B.length - 1].close, q = P.clues(B, Object.assign({}, k.s, {dir: -k.s.dir, stop: 2 * c - k.s.stop}));
  ['r5', 'r60', 'e240', 'dopen', 'eff30', 'body'].forEach(n => assert.ok(Math.abs(o[n] + q[n]) < 1e-9, n)); assert.ok(Math.abs(o.pos60 + q.pos60 - 1) < 1e-6); assert.equal(o.w240, q.w240); assert.equal(o.h15, -q.h15);
});
