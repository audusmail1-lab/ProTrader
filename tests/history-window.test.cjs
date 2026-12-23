// Deriv counts closed-market time inside `count`; the page asks from an explicit start so forex, gold and
// index charts get the bars they asked for, without ever reaching back into Deriv's strict request class.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'protrader_mobile.html'), 'utf8');
const src = html.slice(html.indexOf('function histWindow('), html.indexOf('const CAP = 180, WINDOW'));
const histWindow = new Function(src + 'return histWindow')();
const NOW = Date.UTC(2026, 11, 21, 8), DAY = 86400;
const ask = (sym, granularity, count, extra) => histWindow(Object.assign({ ticks_history: sym, style: 'candles', end: 'latest', granularity, count, subscribe: 1 }, extra), NOW);
const days = p => (NOW / 1000 - p.start) / DAY;

test('a market that closes gets a start far enough back to fill the count', () => {
  assert.ok(days(ask('OTC_NDX', 3600, 260)) >= 30);
  assert.ok(days(ask('frxXAUUSD', 900, 300)) >= 9);
  assert.equal(days(ask('frxEURUSD', 60, 300)), 5);            // a one-minute chart on Monday reaches over the weekend
  assert.equal(ask('frxEURUSD', 900, 300).subscribe, 1);
});
test('never further back than 60 days: older starts are in the strict class', () => {
  for (const g of [60, 300, 900, 3600, 14400, 86400]) for (const n of [160, 260, 400, 1000]) {
    const p = ask('OTC_NDX', g, n);
    if (p.start == null) assert.ok(g * n >= 60 * DAY, `${g}x${n} should have a start`);
    else assert.ok(days(p) <= 60 && days(p) * DAY >= g * n, `${g}x${n}: ${days(p)} days`);
  }
});
test('everything else is sent as it was', () => {
  for (const p of [{ ticks: 'frxEURUSD', subscribe: 1 }, { ticks_history: 'frxEURUSD', count: 2, end: 'latest', granularity: 86400, style: 'candles' },
    { ticks_history: 'frxEURUSD', count: 300, end: '1797840000', granularity: 900, style: 'candles' }, { ticks_history: 'frxEURUSD', start: 5, end: 'latest', count: 300, granularity: 900, style: 'candles' },
    { ticks_history: 'R_75', count: 300, end: 'latest', granularity: 900, style: 'candles' }, { ticks_history: 'cryBTCUSD', count: 300, end: 'latest', granularity: 900, style: 'candles' }])
    assert.equal(histWindow(p, NOW), p);
});
test('the four-hour row asks for enough bars on its own', () => assert.match(html, /count:tf==='4h'\?600:260/));
