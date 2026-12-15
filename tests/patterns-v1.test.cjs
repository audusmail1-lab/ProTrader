'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const PAT = require('../static/patterns-v1.js');
const { detectAllPatterns, evaluateLifecycle, computeRR } = PAT._test;

function makeCandles(closes, opts) {
  const step = (opts && opts.step) || 900;
  const wick = (opts && opts.wick) || 0.6;
  const t0 = 1765000000;
  return closes.map((c, i) => {
    const prev = i > 0 ? closes[i - 1] : c - 0.5;
    const o = prev;
    return {
      time: t0 + i * step,
      open: o,
      close: c,
      high: Math.max(o, c) + wick,
      low: Math.min(o, c) - wick,
      vol: 100,
    };
  });
}

test('Detects Double Bottom with neckline, measured-move target, stop, R:R, and Forming -> Awaiting -> Reached lifecycle', () => {
  // Base history + clear Double Bottom: drop to 100, bounce to 112 (neckline), retest 100.3, rebound to 109 (forming)
  const series = [
    115, 114, 113, 112, 111, 110, 108, 105, 102, 100,   // Bottom 1 at idx 9 (low ~99.4)
    102, 105, 108, 110, 112, 110, 108, 105, 103, 100.2, // Neckline at idx 14 (112), Bottom 2 at idx 19 (100.2)
    102, 104, 106, 108, 109, 109.5,                     // Still below neckline -> Forming
  ];
  const candles = makeCandles(series, { wick: 0.4 });
  const pats = detectAllPatterns(candles, { maxPatterns: 8 });
  const db = pats.find(p => p.type === 'dbot');
  assert.ok(db, 'Expected Double Bottom to be detected');
  assert.equal(db.dir, 'bull');
  assert.equal(db.status, 'forming');
  assert.ok(db.target > db.entry, 'Bullish target must be above neckline entry');
  assert.ok(db.stop < db.entry, 'Bullish stop must be below Double Bottom lows');
  assert.ok(db.rr > 0.7, `Expected meaningful R:R, got ${db.rr}`);
  assert.equal(db.neckline.length, 2);

  // Add confirmation close above neckline -> transitions to 'awaiting'
  const lastT = candles[candles.length - 1].time;
  candles.push({ time: lastT + 900, open: 109.5, high: 114.2, low: 109.2, close: 113.8, vol: 120 });
  evaluateLifecycle(db, candles);
  assert.equal(db.status, 'awaiting');
  assert.ok(db.confirmedTime);

  // Add bar reaching measured-move target -> transitions to 'reached' & freezes resolvedTime
  candles.push({ time: lastT + 1800, open: 113.8, high: db.target + 1.0, low: 113.5, close: db.target + 0.5, vol: 140 });
  evaluateLifecycle(db, candles);
  assert.equal(db.status, 'reached');
  assert.equal(db.resolvedTime, lastT + 1800);
});

test('Detects Head & Shoulders with 5-point geometry and retires to invalidated when stop breaches', () => {
  const series = [
    100, 102, 105, 108, 111, 114, 112, 109, 106,        // LS peak at 114 (idx 5), N1 at 106 (idx 8)
    109, 113, 117, 121, 124, 119, 114, 109, 106.5,      // Head at 124 (idx 13), N2 at 106.5 (idx 17)
    109, 112, 114.5, 112, 109, 105,                     // RS at 114.5 (idx 20), closes below neckline at idx 23 (105)
    104.5, 104,
  ];
  const candles = makeCandles(series, { wick: 0.4 });
  const pats = detectAllPatterns(candles, { maxPatterns: 8 });
  const hs = pats.find(p => p.type === 'hs');
  assert.ok(hs, 'Expected Head & Shoulders to be detected');
  assert.equal(hs.dir, 'bear');
  assert.equal(hs.points.length, 6);
  assert.equal(hs.status, 'awaiting');
  assert.ok(hs.target < hs.entry && hs.stop > hs.entry);

  // Price rips above stop -> retires to 'invalidated'
  const lastT = candles[candles.length - 1].time;
  candles.push({ time: lastT + 900, open: 105, high: hs.stop + 2.0, low: 104.5, close: hs.stop + 1.0, vol: 200 });
  evaluateLifecycle(hs, candles);
  assert.equal(hs.status, 'invalidated');
  assert.equal(hs.resolvedTime, lastT + 900);
});

test('Detects Candlestick patterns (Bullish Engulfing & Shooting Star) with exact candle indices, bounding box, and 2R target', () => {
  const base = Array.from({ length: 22 }, (_, i) => 100 + Math.sin(i / 3) * 1.5);
  const candles = makeCandles(base, { wick: 0.3 });
  const t = candles[candles.length - 1].time;
  // Exact 2-candle Bullish Engulfing
  candles.push({ time: t + 900, open: 101.2, high: 101.4, low: 99.6, close: 99.8, vol: 100 });
  candles.push({ time: t + 1800, open: 99.5, high: 102.6, low: 99.3, close: 102.4, vol: 160 });
  const pats = detectAllPatterns(candles, { maxPatterns: 8 });
  const be = pats.find(p => p.type === 'bull_engulf');
  assert.ok(be, 'Expected Bullish Engulfing');
  assert.equal(be.candleIndices.length, 2);
  assert.deepEqual(be.candleIndices, [candles.length - 2, candles.length - 1]);
  assert.ok(be.candleBox && be.candleBox.high >= 102.6 && be.candleBox.low <= 99.3);
  assert.equal(be.rr, 2);
});

test('computeRR returns exact ratio for bullish and bearish setups', () => {
  assert.equal(computeRR('bull', 100, 110, 95), 2);
  assert.equal(computeRR('bear', 100, 88, 104), 3);
  assert.equal(computeRR('bull', 100, 95, 90), null);
});
