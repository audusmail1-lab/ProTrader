const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const JPRO = require('../static/journal-pro-v1.js');

const sampleTrades = () => [
  { key: 't1', pair: 'EUR/USD', side: 'buy', c: 20000, r: 2.0, risk0: 100, mfeR: 2.6, maeR: -0.3, closeTime: Date.UTC(2026, 11, 1, 10, 0), flags: new Set(), playbookId: 'pb1', checkedRules: ['r1', 'r2'], grade: 'A+' },
  { key: 't2', pair: 'EUR/USD', side: 'buy', c: -10000, r: -1.0, risk0: 100, mfeR: 0.4, maeR: -1.1, closeTime: Date.UTC(2026, 11, 1, 11, 0), flags: new Set(['revenge']), playbookId: 'pb1', checkedRules: ['r1'], grade: 'C' },
  { key: 't3', pair: 'XAU/USD', side: 'sell', c: -18000, r: -1.8, risk0: 100, mfeR: 0.2, maeR: -1.8, closeTime: Date.UTC(2026, 11, 1, 12, 0), flags: new Set(['widen']), playbookId: 'pb1', checkedRules: [], grade: 'F' },
  { key: 't4', pair: 'XAU/USD', side: 'buy', c: 15000, r: 1.5, risk0: 100, mfeR: 3.0, maeR: -0.2, closeTime: Date.UTC(2026, 11, 2, 10, 0), flags: new Set(), playbookId: 'pb1', checkedRules: ['r1', 'r2'], grade: 'A' },
];

test('JPRO: Edge Score returns 0-100 composite, 5 axes, radar SVG, and prescription', () => {
  const empty = JPRO.computeEdgeScore([], []);
  assert.equal(empty.score, 0);
  const edge = JPRO.computeEdgeScore(sampleTrades(), []);
  assert.ok(edge.score >= 0 && edge.score <= 100);
  assert.equal(edge.axes.length, 5);
  assert.ok(edge.weakest && edge.prescription.length > 10);
  const svg = JPRO.radarSVG(edge);
  assert.match(svg, /<svg viewBox="0 0 200 200"/);
  assert.match(svg, /<polygon/);
});

test('JPRO: Exit Efficiency computes MFE/MAE, capture %, giveback, and scatter SVG', () => {
  const eff = JPRO.computeExitEfficiency(sampleTrades());
  assert.equal(eff.covered, 4);
  assert.ok(eff.avgMfeR > 1.4 && eff.avgMaeR < -0.5);
  assert.ok(eff.avgCapturePct > 40 && eff.avgCapturePct < 90);
  assert.ok(eff.totalGivebackUsd > 0);
  const svg = JPRO.scatterSVG(eff);
  assert.match(svg, /<circle/);
});

test('JPRO: What-If Simulator accurately applies loss cap, daily stop, habits strip, A+, and fixed R', () => {
  const list = sampleTrades();
  const base = JPRO.simulateWhatIf(list, {});
  assert.equal(base.actualC, 7000);
  assert.equal(base.simC, 7000);
  assert.equal(base.deltaC, 0);

  const capped = JPRO.simulateWhatIf(list, { maxLossR: 1.0 });
  assert.equal(capped.simC, 15000); // t3 capped from -180 to -100 => +$80
  assert.equal(capped.deltaC, 8000);

  const noHabits = JPRO.simulateWhatIf(list, { stripHabits: true });
  assert.equal(noHabits.simC, 35000); // t2 & t3 removed
  assert.equal(noHabits.skipped, 2);

  const onlyA = JPRO.simulateWhatIf(list, { onlyAPlus: true });
  assert.equal(onlyA.simC, 35000);

  const fixed2 = JPRO.simulateWhatIf(list, { fixedTargetR: 2.0 });
  // t4 reached MFE 3.0R so upgraded from +1.5R ($150) to +2.0R ($200)
  assert.equal(fixed2.simC, 12000);

  const dayStop = JPRO.simulateWhatIf(list, { maxDailyLosses: 1 });
  assert.equal(dayStop.skipped, 1); // t3 skipped on Dec 1 after t2 lost
  assert.match(JPRO.whatIfSVG(capped), /<path/);
});

test('JPRO: Playbooks scorecard splits A+ vs Off-Plan and tracks missed R', () => {
  const pbs = [{ id: 'pb1', name: 'FVG', rules: [{ id: 'r1', text: 'Bias', required: true }, { id: 'r2', text: 'FVG', required: true }] }];
  const missed = [{ id: 'm1', playbookId: 'pb1', estimatedR: 2.5 }];
  const [sc] = JPRO.scorePlaybooks(pbs, sampleTrades(), missed);
  assert.equal(sc.count, 4);
  assert.equal(sc.aPlusCount, 2);
  assert.equal(sc.aPlusNetC, 35000);
  assert.equal(sc.offPlanCount, 2);
  assert.equal(sc.offPlanNetC, -28000);
  assert.equal(sc.missedCount, 1);
  assert.equal(sc.missedR, 2.5);
});

test('JPRO: excursionFromCandles reconstructs exact MFE/MAE from historical OHLC', () => {
  const p = { side: 'buy', entry: 1.08, exit: 1.083, sl0: 1.078, openTime: 1000 * 1000, closeTime: 1300 * 1000, gran: 60 };
  const bars = [
    { time: 1020, open: 1.08, high: 1.081, low: 1.079, close: 1.0805 },
    { time: 1120, open: 1.0805, high: 1.085, low: 1.0795, close: 1.084 },
    { time: 1240, open: 1.084, high: 1.0845, low: 1.0825, close: 1.083 },
  ];
  const ex = JPRO.excursionFromCandles(p, bars);
  assert.equal(ex.mfeR, 2.5);
  assert.equal(ex.maeR, -0.5);
});

test('JPRO: static security guard — zero inline onclick handlers in journal-pro-v1.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'journal-pro-v1.js'), 'utf8');
  assert.doesNotMatch(src, /\sonclick\s*=/i);
  assert.doesNotMatch(src, /innerHTML\s*=\s*[^;`]*\$\{(?!esc\()/);
});
