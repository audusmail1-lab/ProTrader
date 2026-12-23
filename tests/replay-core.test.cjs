/* The trade replay's sums (static/replay-core.js): fills sit at their own minute, candles hold only what
   had happened, and nothing from before the entry or after the exit counts towards the trade. */
const test = require('node:test'), assert = require('node:assert/strict');
const R = require('../static/replay-core.js');
const T = 1797900000;                                   // a round 5-minute mark
const m1 = (from, rows) => rows.map((r, i) => ({t: from + i * 60, o: r[0], h: r[1], l: r[2], c: r[3]}));
const flat = (from, n, v) => m1(from, Array.from({length: n}, () => [v, v, v, v]));
const trade = o => Object.assign({side: 'sell', entry: 1.07007, exit: 1.06975, sl0: 1.07087, tp0: 1.06847, r: 0.4, reason: 'Manual', openTime: (T + 130) * 1000, closeTime: (T + 1330) * 1000}, o);

test('a fill sits inside the candle that holds it, at its own moment', () => {
  assert.deepEqual(R.place((T + 450) * 1000, 300), {time: T + 300, frac: 0.5});
  assert.deepEqual(R.place(T * 1000, 300), {time: T, frac: 0});
});

test('a candle still forming shows only what had happened by then', () => {
  const base = m1(T, [[10, 12, 9, 11], [11, 15, 10, 14], [14, 14, 8, 9], [9, 10, 9, 10], [10, 11, 10, 11], [11, 13, 11, 12]]);
  assert.deepEqual(R.bars(base, 300, 2), [{time: T, open: 10, high: 15, low: 9, close: 14}]);
  assert.deepEqual(R.bars(base, 300), [{time: T, open: 10, high: 15, low: 8, close: 11}, {time: T + 300, open: 11, high: 13, low: 11, close: 12}]);
  assert.equal(R.at(base, (T + 119) * 1000, 60), 1);     // the second minute is not over yet
  assert.equal(R.at(base, (T + 120) * 1000, 60), 2);
  assert.equal(R.at([{t: T}, {t: T}, {t: T + 1}], T * 1000, 0), 2);      // ticks: every tick of that second
});

test('best and worst come only from inside the trade', () => {
  const p = trade(), base = flat(T, 30, 1.07);
  base[1].l = 1.06; base[2].l = 1.0601;                 // before the entry, and the minute that holds it
  base[5].l = 1.06960; base[9].h = 1.07050; base[22].l = 1.06; base[25].h = 1.09;     // inside, inside, the exit's minute, after
  const e = R.excursion(base, p, 60);
  assert.ok(Math.abs(e.mfe - (1.07007 - 1.0696) / 0.0008) < 1e-9); assert.ok(Math.abs(e.mae + (1.0705 - 1.07007) / 0.0008) < 1e-9); assert.equal(e.exact, false);
  const k = R.peaks(base, p, 60); assert.equal(k.best.price, 1.0696); assert.equal(k.best.t, (T + 330) * 1000);
});

test('a range the app watched is used as it is; one rebuilt from candles is not called exact', () => {
  const p = trade({mx: 1.0702, mn: 1.0695, tracked: true}); assert.deepEqual(R.range([], p, 60), {hi: 1.0702, lo: 1.0695, exact: true});
  assert.equal(R.range(flat(T, 30, 1.07), Object.assign(p, {tracked: false}), 60).lo, 1.06975);
});

test('the replay ends on the real result, with no reading before the entry', () => {
  const p = trade(), base = flat(T, 30, 1.06999);
  assert.equal(R.live(p, base, 2, 60).phase, 'before'); assert.equal(R.live(p, base, 2, 60).r, null);
  const mid = R.live(p, base, 10, 60); assert.equal(mid.phase, 'in'); assert.ok(Math.abs(mid.r - 0.1) < 1e-6);
  const end = R.live(p, base, 30, 60); assert.equal(end.phase, 'after'); assert.equal(end.r, 0.4);
  assert.ok(Math.abs(R.rOf(trade({r: null})) - 0.4) < 1e-9); assert.equal(R.rOf(trade({r: null, sl0: null})), null);
});

test('after the exit: which came first, and honest when one candle holds both', () => {
  const p = trade(), base = flat(T + 1330 - 10, 60, 1.0698);
  base[0].l = 1.06;                                      // the minute that holds the exit cannot be split, so it says nothing
  base[20].l = 1.0684; base[40].h = 1.0710;
  const a = R.after(base, p, 60); assert.equal(a.tp, (20 * 60 - 10) * 1000); assert.ok(a.sl > a.tp); assert.equal(a.tie, false);
  assert.match(R.story(p, {mfe: 0.59, mae: -0.3}, a).join(' '), /^You took 0\.4R of the 0\.59R this trade offered\. Price reached your target 20 minutes after you closed\.$/);
  const both = flat(T + 1380, 5, 1.0698); both[1].l = 1.06; both[1].h = 1.08;
  assert.equal(R.after(both, p, 60).tie, true); assert.equal(R.story(p, {mfe: 0.59, mae: 0}, R.after(both, p, 60)).length, 1);
});

test('the sentences state facts and never judge', () => {
  const S = (o, mfe, af) => R.story(trade(o), {mfe, mae: -1}, Object.assign({tp: null, sl: null, best: 0, until: 36e5, tie: false, atStop: false, atTarget: false}, af)).join(' ');
  assert.equal(S({r: -1, exit: 1.07087, reason: 'Stop loss'}, 0.04, {atStop: true}), 'It hardly moved your way. Price did not come back to your target in the next hour.');
  assert.equal(S({r: -1, exit: 1.07087, reason: 'Stop loss'}, 1.03, {atStop: true, tp: 42 * 6e4}), 'It was 1.03R in your favour before it turned. Price reached your target 42 minutes after your stop was hit.');
  assert.equal(S({r: -0.3}, 0.2, {sl: 9 * 6e4}), 'The best it offered was 0.2R. Closing helped: your stop would have been hit 9 minutes later.');
  assert.equal(S({r: 2, exit: 1.06847, reason: 'Take profit'}, 2.05, {atTarget: true, best: 0.0008}), 'You took 2.0R, nearly all this trade offered. Price went another 1.0R your way after the target.');
  assert.equal(S({r: null, sl0: null}, null, {}), 'There was no stop at entry, so this trade cannot be measured in R.');
  assert.equal(S({}, 2.6, {tp: 6e4}), 'You took 0.4R of the 2.6R this trade offered.');            // the target had been passed while it was open
  assert.equal(S({}, 0.45, {until: 30000}), 'You took 0.4R, nearly all this trade offered.');      // just closed: nothing yet to say about later
});

test('every trade gets a readable timeframe and prices fine enough to rebuild it', () => {
  for (const held of [8, 45, 300, 1200, 5400, 4 * 3600, 30 * 3600, 12 * 86400]) for (const narrow of [false, true]) {
    const p = trade({closeTime: (T + 130 + held) * 1000}), f = R.frames(p, narrow), n = R.need(p, f.pick, (T + 9e6) * 1000, narrow);
    assert.ok(f.list.includes(f.pick) && f.list.length >= 2 && f.list.length <= 4, `${held}`); assert.ok(held / f.pick <= 90);
    assert.ok(n.start <= T + 130 - 10 * f.pick && n.end >= T + 130 + held); assert.ok(n.base <= f.pick); assert.equal(n.start % f.pick, 0);
    assert.ok((n.end - n.start) / Math.max(1, n.base) <= 4600, `${held}: ${(n.end - n.start) / Math.max(1, n.base)} rows`);
  }
  assert.equal(R.need(trade(), 300, (T + 1400) * 1000).end, T + 1400);           // never asks for the future
  assert.deepEqual(R.later(trade(), (T + 9e6) * 1000), {start: T + 1320, end: T + 1330 + 3600, base: 60});
});

test('a fill away from the chart\'s own price is noticed', () => {
  const base = flat(T, 30, 1.07); base[2].h = 1.0701; base[2].l = 1.0699;
  assert.equal(R.gap(base, trade(), 60), 0); assert.ok(Math.abs(R.gap(base, trade({entry: 1.0712}), 60) - 0.0011) < 1e-9); assert.equal(R.gap([], trade(), 60), null);
});
