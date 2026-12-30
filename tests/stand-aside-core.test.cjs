'use strict';
/* The browser copy of the Stand Aside rules, held to the same cases as stand_aside.py. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const C = require('../static/stand-aside-core.js');
const FIX = require('./fixtures/stand_aside_cases.json');

const PASS = { 1: true, 0: false, '?': null };
const aria = (side, passes) => ({ known: true, state: 'scored', dir: side, gates: FIX.gates.map((name, i) => ({ name, pass: PASS[passes[i]] })) });
const bodyOf = c => ({ ...c.body, evidence: { ...(c.evidence || {}), ...(c.aria ? { aria: aria(...c.aria) } : {}) } });

for (const c of FIX.cases) test('verdict: ' + c.name, () => {
  if (c.error) return assert.throws(() => C.prepare(bodyOf(c), !!c.consent), { message: c.error });
  const rec = C.prepare(bodyOf(c), !!c.consent);
  assert.equal(rec.verdict.code, c.code);
  for (const k of ['because', 'also']) if (c[k]) assert.deepEqual(rec.verdict[k], c[k]);
  for (const k of ['reason', 'note', 'emotion', 'reconsider']) if (k in c) assert.equal(rec[k], c[k]);
});

test('the browser and the server write the same record, word for word', () => {
  const ok = FIX.cases.filter(c => !c.error), root = path.join(__dirname, '..');
  const py = 'import sys, json, stand_aside; print(json.dumps([stand_aside.prepare(b, c) for b, c in json.load(sys.stdin)]))';
  const out = execFileSync('python3', ['-c', py], { cwd: root, input: JSON.stringify(ok.map(c => [bodyOf(c), !!c.consent])) });
  assert.deepEqual(JSON.parse(JSON.stringify(ok.map(c => C.prepare(bodyOf(c), !!c.consent)))), JSON.parse(out));
});

test('a result cannot be stored or change the verdict', () => {
  const b = { reason: 'setup', side: 'buy', evidence: { aria: aria('buy', '1100110000') } }, plain = C.prepare(b, false);
  assert.deepEqual(C.prepare({ ...b, pnl: 250, outcome: 'win', evidence: { ...b.evidence, pnl: 250, later: { price: 9 } } }, false), plain);
});
