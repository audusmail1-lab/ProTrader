'use strict';
/*
 * Coverage for otMinDist() in protrader_mobile.html — the minimum
 * stop/target/pending-order distance the order ticket's validateCore()
 * enforces on every SL, TP, limit and stop price. It was exported by
 * extract_order_math.js for exactly this purpose but, until now, only ever
 * exercised inside a 25-minute Playwright suite (test_paper_rules_browser.py),
 * so a regression here would not fail a quick `node --test` run. Runs the
 * real shipped implementation, not a reimplementation.
 *
 * Run: node --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadOrderMath } = require('./extract_order_math');

function fresh() {
  // Each loadOrderMath() call re-runs the extracted source in a brand new VM
  // context, so XQ/pairPrices are pristine per test — no leakage between cases.
  return loadOrderMath();
}

test('otMinDist: with no live quote, floors at minStopPts points (class default, not a guessed spread)', () => {
  const m = fresh();
  const spec = m.otSpec('frxEURUSD');
  const expected = spec.minStopPts * spec.tick;   // 20 points * 0.00001 (5dp forex)
  assert.ok(Math.abs(m.otMinDist('frxEURUSD') - expected) < 1e-12);
});

test('otMinDist: a reference-only quote (no book, so hasSpread is false) still floors on points, never 0', () => {
  const m = fresh();
  m.pairPrices.frxEURUSD = { price: 1.1000, ts: Date.now() };   // Yahoo-style: no bid/ask book
  assert.equal(m.otQuote('frxEURUSD').hasSpread, false);
  const spec = m.otSpec('frxEURUSD');
  assert.ok(Math.abs(m.otMinDist('frxEURUSD') - spec.minStopPts * spec.tick) < 1e-12);
});

test('otMinDist: a live spread narrower than the point floor does not shrink the floor', () => {
  const m = fresh();
  m.XQ.put('frxEURUSD', 1.10000, 1.10001, 'Deriv');   // 1-point spread, far under the 20-point floor
  const spec = m.otSpec('frxEURUSD');
  const floor = spec.minStopPts * spec.tick;
  assert.ok(m.otQuote('frxEURUSD').spread < floor);
  assert.ok(Math.abs(m.otMinDist('frxEURUSD') - floor) < 1e-12);
});

test('otMinDist: a live spread wider than the point floor wins, so a stop can never sit inside the spread', () => {
  const m = fresh();
  m.XQ.put('frxEURUSD', 1.10000, 1.10030, 'Deriv');   // 30-point spread, over the 20-point floor
  const spec = m.otSpec('frxEURUSD');
  const floor = spec.minStopPts * spec.tick;
  const spread = m.otQuote('frxEURUSD').spread;
  assert.ok(spread > floor);
  assert.ok(Math.abs(m.otMinDist('frxEURUSD') - spread) < 1e-9);
});

test('otMinDist: each market class floors on its own minStopPts/tick, not a one-size-fits-all number', () => {
  const m = fresh();
  const forex = m.otSpec('frxEURUSD'), metal = m.otSpec('frxXAUUSD'), crypto = m.otSpec('cryBTCUSD');
  assert.ok(Math.abs(m.otMinDist('frxEURUSD') - forex.minStopPts * forex.tick) < 1e-12);
  assert.ok(Math.abs(m.otMinDist('frxXAUUSD') - metal.minStopPts * metal.tick) < 1e-9);
  assert.ok(Math.abs(m.otMinDist('cryBTCUSD') - crypto.minStopPts * crypto.tick) < 1e-9);
  // Crypto's floor (100 points) is wider in absolute terms than forex's (20 points at a finer tick).
  assert.ok(m.otMinDist('cryBTCUSD') > m.otMinDist('frxEURUSD'));
});
