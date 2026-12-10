// A 70% (7/10) setup can open the trade plan; below 7/10 it cannot.
// Joel, 10 Dec 2026: "we need to be able to take such trades also".
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const html = fs.readFileSync(require('node:path').join(__dirname, '../protrader_mobile.html'), 'utf8');

const NAMES = ['EMA Stack', 'RSI Zone', 'MACD Direction', 'Market Structure', 'Live Candle', 'ATR Band', 'Macro Align', 'Stochastic', 'Pattern Gate', 'Fibonacci Zone'];

function run(passes, extra = {}) {
  const panel = {innerHTML: ''}, applied = [];
  const gates = NAMES.map((name, i) => ({name, detail: passes[i] ? '✓ ok' : '✗ not met', pass: passes[i]}));
  const score = passes.filter(Boolean).length;
  const model = {dataStatus: {time: 1800000000, message: 'Closed candle'}, atr: 0.001,
    gates: {dir: 'buy', score, total: 10, available: true, percentage: score * 10, gates},
    verdict: {v: score >= 8 ? 'QUALIFIED' : score >= 6 ? 'WAITING' : 'OBSERVER', msg: ''},
    entry: {entry: 1.1, slLevel: 1.09, tp2: 1.125}, mcc: {code: 'TREND', label: 'Trend'}, wyck: {phase: 'MARKUP'}, patternAlign: ''};
  const ctx = vm.createContext({window: {}, document: {activeElement: null, getElementById: id => (id === 'check-panel' ? panel : null)},
    S: {dp: 5, sym: 'frxEURUSD', symLabel: 'EUR/USD', tf: '15m', balance: 10000, riskPct: 1, candles: []},
    CHECK_TERMS: {}, ARIA_GATE_COUNT: 10, ARIA_QUAL_MIN: 8, ARIA_WAIT_MIN: 6, ARIA_PLAN_MIN: 7, LIVE: {routing: () => false},
    otMoney: n => n.toFixed(2), otPnl: () => 100, riskLots: () => ({lots: .1, min: .01}), otSpec: () => ({isForex: true, pip: .0001}),
    checkModel: () => model, isMobile: () => false,
    applyARIA: (sl, tp, dir) => applied.push([sl, tp, dir]),
    OT: {setStage() {}, sizeToRisk() {}}, ...extra});
  const end = html.indexOf('\n\nlet termReturnFocus');
  vm.runInContext(html.slice(html.indexOf('const CHECK_UI'), end), ctx);
  ctx.renderCheck();
  ctx.reviewFromCheck();
  return {html: panel.innerHTML, applied};
}

test('the plan constant is 7/10 and the old 8/10-plus-core rule no longer blocks the plan', () => {
  assert.match(html, /const ARIA_PLAN_MIN = 7;/);
  assert.doesNotMatch(html, /needs at least \$\{ARIA_QUAL_MIN\}\/10 checks with EMA Stack/);
  assert.doesNotMatch(html, /Setup requires at least 8\/10 checks/);
});

test('7/10 with a core check failing: the plan opens, marked lower match, and Review fills the ticket', () => {
  // EMA Stack, RSI, MACD, Live Candle, Macro, Stochastic, Fibonacci pass; Market Structure, ATR Band, Pattern fail
  const r = run([true, true, true, false, true, false, true, true, false, true]);
  assert.doesNotMatch(r.html, /class="review-btn" disabled/);
  assert.match(r.html, /data-lower-match="1"/);
  assert.match(r.html, /Lower match \(7\/10, 70%\)/);
  assert.match(r.html, /Market Structure/);
  assert.equal(r.applied.length, 1);
  assert.equal(r.applied[0][2], 'buy');
});

test('8/10 with the core checks passing is still "Checklist aligned", with no lower-match note', () => {
  const r = run([true, true, true, true, true, true, true, true, false, false]);
  assert.match(r.html, /Checklist aligned/);
  assert.doesNotMatch(r.html, /data-lower-match/);
  assert.equal(r.applied.length, 1);
});

test('6/10 stays closed: the button is disabled and Review does nothing', () => {
  const r = run([true, true, true, true, true, true, false, false, false, false]);
  assert.match(r.html, /class="review-btn" disabled/);
  assert.match(r.html, /a trade plan opens from 7\/10 checks \(70%\)/);
  assert.equal(r.applied.length, 0);
});
