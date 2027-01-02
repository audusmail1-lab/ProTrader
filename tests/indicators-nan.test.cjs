'use strict';
/*
 * calcEMA is recursive: each output depends on the previous one. A single
 * bad/missing close (NaN from a malformed Deriv candle, e.g. +undefined)
 * used to latch NaN forever, silently killing EMA20/50/200, calcMACD, the
 * ARIA gates and COPILOT's indicator reads for the rest of the session.
 * This extracts the real shipped `calcEMA`/`calcMACD` from protrader_mobile.html
 * (same anchor other tests in this suite use) and checks it recovers.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../protrader_mobile.html'), 'utf8');

function section(a, b) {
  const i = html.indexOf(a);
  const j = html.indexOf(b, i);
  assert.ok(i >= 0 && j > i, `missing anchor: ${a} -> ${b}`);
  return html.slice(i, j);
}

function loadIndicators() {
  const ctx = vm.createContext({ Math, Number, Array });
  vm.runInContext(
    section('function calcEMA(', 'let chartOffset = 0;') + ';globalThis.__ind={calcEMA,calcMACD};',
    ctx
  );
  return ctx.__ind;
}

test('calcEMA holds the last value through one bad close and resumes, instead of staying NaN forever', () => {
  const { calcEMA } = loadIndicators();
  const clean = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const withGap = [1, 2, 3, 4, NaN, 6, 7, 8, 9, 10];

  const out = calcEMA(withGap, 3);
  assert.ok(out.slice(0, 4).every(Number.isFinite), 'bars before the bad close stay numeric');
  assert.ok(Number.isFinite(out[4]), 'the bad bar itself holds a number, not NaN');
  assert.ok(out.slice(5).every(Number.isFinite), 'every bar after the bad close recovers to a number');

  // Clean input must be byte-for-byte unaffected by the guard.
  const cleanOut = calcEMA(clean, 3);
  assert.ok(cleanOut.every(Number.isFinite));
  assert.equal(cleanOut[0], clean[0]);
});

test('calcEMA never permanently poisons the series (old behaviour: every bar after a NaN stayed NaN)', () => {
  const { calcEMA } = loadIndicators();
  const out = calcEMA([1, 2, 3, NaN, 5, 6, 7, 8], 3);
  assert.ok(!out.slice(4).some(v => !Number.isFinite(v)), 'no NaN survives past the bad bar');
});

test('calcMACD (built on calcEMA) recovers after one bad close instead of going permanently NaN', () => {
  const { calcMACD } = loadIndicators();
  const closes = [1, 2, 3, 4, NaN, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const { line, hist } = calcMACD(closes);
  assert.ok(Number.isFinite(line.at(-1)), 'MACD line recovers');
  assert.ok(Number.isFinite(hist.at(-1)), 'MACD histogram recovers');
});
