const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../static/day-core.js');
const F = require('./fixtures/day_limits.json');
const now = F.now * 1000, tz = F.tz;

test('limit changes: the same cases as the server', () => {
  for (const c of F.change) {
    const p = { limits: C.cleanLimits(c.old) };
    if (c.prev) p.prev = { limits: C.cleanLimits(c.prev.limits), at: now - c.prev.ago * 1000 };
    const o = C.changeLimits(p, c.new, now, tz, !!c.reached);
    assert.deepEqual([o.limits, o.held], [C.cleanLimits(c.eff), c.held], c.name);
  }
});

test('limits reached: the same cases as the server', () => {
  for (const c of F.reached) assert.deepEqual(C.reachedLimits(C.cleanLimits(c.lim), c.facts, now, tz).map(h => h.id), c.ids, c.name);
});

test('the trader\'s day starts at their own midnight, clock changes included', () => {
  assert.equal(new Date(C.dayStart(now, 'Africa/Lagos')).toISOString(), '2026-12-21T23:00:00.000Z');
  const spring = Date.parse('2026-03-29T12:00:00Z');                       // London moves its clocks this morning
  assert.equal(new Date(C.dayStart(spring, 'Europe/London')).toISOString(), '2026-03-29T00:00:00.000Z');
  assert.equal(new Date(C.dayStart(spring + 864e5, 'Europe/London')).toISOString(), '2026-03-29T23:00:00.000Z');
});

const R = C.ROUTINE(), t = 1797940000000;
const ready = { done: { news: t, playbook: t, htf: t, focus: t }, focus: 'Gold only', start: t };
const day = (rec, f, isToday = false) => C.dayView(rec, Object.assign({ trades: 0, open: 0, answered: 0, breaks: 0 }, f), R, isToday);

test('a day is kept on process, never on profit', () => {
  assert.equal(day(ready, { trades: 2, answered: 2 }).result, 'kept');
  assert.equal(day(ready, { trades: 2, answered: 1 }).result, 'broken');
  assert.equal(day(ready, { trades: 2, answered: 2, breaks: 1 }).result, 'broken');
  assert.equal(day({}, { trades: 1, answered: 1 }).result, 'neutral');      // clean but not prepared
  assert.equal(day({}, {}).result, 'neutral');
  assert.equal(day(Object.assign({ end: t, noTrade: 'No setup came' }, ready), {}).result, 'kept');     // waited for a setup that never came
});

test('today says what comes next', () => {
  assert.equal(day({}, {}, true).next, 'prepare');
  assert.equal(day(ready, {}, true).next, 'trade');
  assert.equal(day(ready, { trades: 1, open: 1 }, true).next, 'trade');
  assert.equal(day(ready, { trades: 1 }, true).next, 'review');
  assert.equal(day(ready, { trades: 1, answered: 1 }, true).next, 'close');
  assert.equal(day(Object.assign({ end: t }, ready), { trades: 1, answered: 1 }, true).next, null);
  assert.equal(day({}, { trades: 1, open: 1 }, true).steps[0].state, 'late');
});

test('seven kept days earn one freeze, and it saves one broken day', () => {
  const run = s => C.streak([...s].map((c, i) => ({ date: C.addDays('2026-12-01', i), result: { k: 'kept', b: 'broken', n: 'neutral' }[c] })));
  assert.equal(run('kkknnk').cur, 4);
  assert.equal(run('kkkb').cur, 0);
  assert.deepEqual([run('kkkkkkk').freeze, run('kkkkkkkb').cur, run('kkkkkkkb').freeze], [1, 7, 0]);
  assert.deepEqual([run('kkkkkkkb').saved, run('kkkkkkkbb').cur], [['2026-12-08'], 0]);
  assert.equal(run('kkkkkkkbb').best, 7);
  assert.equal(run('kkkkkkkbk').cur, 8);
});

test('playbook rules the app can measure, and only those', () => {
  const pb = { minRR: 2, sessions: ['London'] }, m = (text, ctx, r = {}) => C.measure(Object.assign({ text }, r), pb, ctx);
  assert.equal(m('Target >= 2R at opposing liquidity pool', { rr: 2.3 }).ok, true);
  assert.equal(m('Reward to risk at least 1:3', { rr: 2.3 }).ok, false);
  assert.equal(m('At least 3R', { rr: 2.3 }).ok, false);
  assert.equal(m('Move stop to breakeven at 1R', { rr: 5 }), null);
  assert.equal(m('Risk <= 1% & no red-folder news in 15m', { riskPct: 0.9, news: 'clear' }).ok, true);
  assert.equal(m('Risk <= 1% & no red-folder news in 15m', { riskPct: 0.9, news: 'pause' }).ok, false);
  assert.equal(m('No red-folder news', { news: 'unknown' }).ok, null);
  assert.equal(m('Trade the London session only', { open: ['nyc'] }).ok, false);
  assert.equal(m('Asian session high or low swept', { open: ['nyc'] }), null);
  assert.equal(m('ARIA at least 8/10', { aria: { score: 8, total: 10 } }).ok, true);
  assert.equal(m('HTF bias aligned (1H / 4H structure)', { rr: 9, riskPct: 0.1, news: 'clear', open: [] }), null);
  assert.equal(m('Target >= 2R', { rr: 3 }, { auto: false }), null);
});

test('a tick made by hand wins over the measurement', () => {
  const pb = { minRR: 2, rules: [{ id: 'a', text: 'At least 2R', required: true }, { id: 'b', text: 'Bias agrees', required: true }] };
  assert.deepEqual(C.checklist(pb, {}, { rr: 3 }).rows.map(r => r.on), [true, false]);
  assert.deepEqual(C.checklist(pb, { a: false, b: true }, { rr: 3 }).rows.map(r => r.on), [false, true]);
});

test('costs: commission only from the trader\'s own closed trades', () => {
  const deals = [{ kind: 'close', lotsKnown: true, lots: 0.5, app: 'X', commission: -1.5 }, { kind: 'close', lotsKnown: true, lots: 1.5, app: 'X', commission: -4.5 }, { kind: 'close', lotsKnown: true, lots: 1, app: 'Y', commission: -99 }];
  assert.deepEqual(C.commissionPerLot(deals, 'X'), { perLot: 3, n: 2 });
  assert.equal(C.commissionPerLot(deals, 'Z'), null);
  const c = C.costs({ spreadMoney: 2, commission: C.commissionPerLot(deals, 'X'), lots: 1, risk: 50 });
  assert.deepEqual([c.total, c.share], [5, 0.1]);
  assert.equal(C.costs({ spreadMoney: 2, commission: null, lots: 1, risk: 50 }).commission, null);         // unknown stays unknown
});

test('margin at the stop: the smaller size offered really does fit', () => {
  const a = { equity: 1000, usedOther: 100, marginPerLot: 500, lossPerLot: 400, stopOut: 50, step: 0.01, min: 0.01 };
  assert.equal(C.fitMargin(Object.assign({ lots: 0.2 }, a)).ok, true);
  const m = C.fitMargin(Object.assign({ lots: 2 }, a));
  assert.equal(m.ok, false);
  assert.ok(m.lots > 0.2 && m.lots < 2);
  assert.equal(C.fitMargin(Object.assign({}, a, { lots: m.lots })).ok, true);
  assert.equal(C.fitMargin(Object.assign({}, a, { lots: +(m.lots + 0.02).toFixed(2) })).ok, false);
});

const T = (n, f) => Array.from({ length: n }, (_, i) => Object.assign({ closeTime: i + 1, c: 0, r: 0, res: 'flat' }, f(i)));
const win = r => ({ r, c: r * 100, res: r > 0 ? 'win' : 'loss' }), bad = p => !!p.bad;

test('scores: one lucky win is not an A', () => {
  const one = C.scores(T(1, () => win(2)), bad, bad);
  assert.deepEqual([one.status, one.process, one.results, one.need], ['locked', null, null, 29]);
  const s = C.scores(T(30, i => Object.assign(win(i % 2 ? 1.5 : -1), { follow: 'Yes', bad: i % 2 === 0 && i > 10 })), bad, bad);
  assert.equal(s.status, 'provisional');
  assert.ok(s.process.score <= 79 && s.process.capped);                    // serious breaks in the last 20 trades cap it
});

test('scores: process and results are judged apart', () => {
  const tidyLoser = C.scores(T(100, i => Object.assign(win(i % 3 ? -1 : 1), { follow: 'Yes' })), bad, bad);
  assert.ok(tidyLoser.process.score >= 95 && tidyLoser.results.score <= 5);
  const luckyMess = C.scores(T(100, i => Object.assign(win(i % 2 ? 2 : -1), { bad: true })), bad, bad);
  assert.ok(luckyMess.process.score < 40 && luckyMess.results.score > 80);
  assert.equal(luckyMess.results.luck.proven, true);
  assert.equal(C.scores(T(40, i => win(i % 2 ? 1.1 : -1)), bad, bad).results.luck.proven, false);
});

test('review periods and figures', () => {
  assert.deepEqual(C.periodOf('w', '2026-12-22'), { a: '2026-12-21', b: '2026-12-27' });
  assert.deepEqual(C.periodOf('m', '2026-02-10'), { a: '2026-02-01', b: '2026-02-28' });
  assert.equal(C.shift('m', '2026-01-01', -1), '2025-12-01');
  const s = C.stats(T(4, i => Object.assign(win([2, -1, -1, 1][i]), { follow: i ? 'Yes' : 'No' })), bad);
  assert.deepEqual([s.n, s.wins, s.netC, s.netR, s.pf, s.maxDD, s.followed, s.answered], [4, 2, 100, 1, 1.5, 2, 3, 4]);
});

test('a trade is counted once, even when the broker stamps its deal and its position a moment apart', () => {
  assert.equal(C.countOpened([1000], [1000]), 1);
  assert.equal(C.countOpened([1001], [1000]), 1);
  assert.equal(C.countOpened([1000, 2000], [1002, 2001]), 2);          // two quick trades stay two
  assert.equal(C.countOpened([1000], [1000, 90000]), 2);              // opened after the deals were last read
  assert.equal(C.countOpened([1000, 50000], []), 2);                   // both already closed
  assert.equal(C.countOpened([], undefined), 0);
});
