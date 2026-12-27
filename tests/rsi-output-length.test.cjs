'use strict';
/*
 * calcRSI (protrader_mobile.html, TECHNICAL INDICATORS block) used to always
 * pad its output to exactly `p + 1` entries regardless of how many closes
 * it was given. Every other indicator here (calcSMA/calcBB/calcATR) instead
 * walks the input and returns an array the same length as `closes`, filling
 * `null` until its warm-up window is satisfied. The RSI pane zips its result
 * against candles by index (`cdles.map((c, i) => ... arr[i] ...)`), so with
 * fewer than `p + 1` closes (a freshly switched 4h/1d view, a newly listed
 * symbol, or right after a feed reset) the real value sat past the end of
 * the candle array and the pane silently rendered empty.
 *
 * Pulled straight out of the shipped HTML (not re-typed) so this exercises
 * the real function, the same way tests/extract_order_math.js does for the
 * order-ticket money math.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const HTML_PATH = path.join(__dirname, '..', 'protrader_mobile.html');

function loadCalcRSI() {
  const src = fs.readFileSync(HTML_PATH, 'utf8');
  const startMarker = 'function calcRSI(closes, p = 14) {';
  const endMarker = '\nfunction calcMACD(closes) {';
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, 'calcRSI start marker not found in protrader_mobile.html');
  const end = src.indexOf(endMarker, start);
  assert.notEqual(end, -1, 'calcRSI end marker not found in protrader_mobile.html');
  const fnSrc = src.slice(start, end);

  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${fnSrc}\nthis.calcRSI = calcRSI;`, ctx);
  return ctx.calcRSI;
}

function seriesOf(n, seed) {
  let s = seed, v = 100;
  const out = [];
  for (let i = 0; i < n; i++) {
    s = (s * 9301 + 49297) % 233280;
    v += (s / 233280 - 0.5) * 2;
    out.push(v);
  }
  return out;
}

test('calcRSI output length always equals the number of closes given', () => {
  const calcRSI = loadCalcRSI();
  for (const n of [0, 1, 5, 13, 14, 15, 16, 30, 100]) {
    const closes = seriesOf(n, 7);
    const out = calcRSI(closes);
    assert.equal(out.length, n, `calcRSI(closes of length ${n}) must return ${n} entries, got ${out.length}`);
  }
});

test('calcRSI returns all-null when there is not yet a full warm-up window (n <= p)', () => {
  const calcRSI = loadCalcRSI();
  for (const n of [1, 5, 14]) {
    const out = calcRSI(seriesOf(n, 11), 14);
    assert.equal(out.length, n);
    assert.ok(out.every((v) => v === null), `expected every entry null for n=${n} <= p=14, got ${JSON.stringify(out)}`);
  }
});

test('calcRSI matches a plain reference implementation of Wilder smoothing on sufficient data', () => {
  const calcRSI = loadCalcRSI();
  const p = 14;
  const closes = seriesOf(60, 42);

  // Independent reference implementation (not copied from the production
  // function's control flow) of standard Wilder-smoothed RSI.
  function referenceRSI(closes, p) {
    const n = closes.length, out = new Array(n).fill(null);
    if (n <= p) return out;
    let gainSum = 0, lossSum = 0;
    for (let i = 1; i <= p; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gainSum += d; else lossSum += -d;
    }
    let ag = gainSum / p, al = lossSum / p;
    out[p] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    for (let i = p + 1; i < n; i++) {
      const d = closes[i] - closes[i - 1];
      const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
      ag = (ag * (p - 1) + g) / p;
      al = (al * (p - 1) + l) / p;
      out[i] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    }
    return out;
  }

  const got = calcRSI(closes, p);
  const want = referenceRSI(closes, p);
  assert.equal(got.length, want.length);
  for (let i = 0; i < want.length; i++) {
    if (want[i] === null) {
      assert.equal(got[i], null, `index ${i} should be null`);
    } else {
      assert.ok(Math.abs(got[i] - want[i]) < 1e-9, `index ${i}: got ${got[i]}, want ${want[i]}`);
    }
  }
});
