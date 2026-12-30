'use strict';
/* A practice prop challenge is counted in the page (static/prop-paper.js) by the server's own rules. The histories and answers in
   fixtures_prop_paper.json come from the Python engine (tests/make_prop_paper_fixtures.py); tests/test_prop_paper.py checks those. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const P = require('../static/prop-paper.js'), CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures_prop_paper.json'), 'utf8'));
const at = s => Date.parse(s), H = 3600e3;
const FTMO = {model: 'STATIC', basis: 'day_start_balance', amountBasis: 'initial_balance', dailyPct: 5, maxPct: 10, buffer: 15, tz: 'Europe/Prague', reset: '00:00:00'};
const run = (trades, x = {}) => P.attempt(Object.assign({initial: 100000, since: at('2026-12-01T08:00:00Z'), now: at('2026-12-01T20:00:00Z'), rules: FTMO, floating: 0,
  fills: trades.map(t => ({t: at(t[1]), pnl: t[2]})), spans: trades.map(t => ({from: at(t[0]), to: at(t[3] || t[1])}))}, x));

test('the page gives the server engine\'s answer on every history', () => {
  assert.ok(CASES.length >= 150);
  const seen = {status: new Set(), model: new Set(), basis: new Set()};
  CASES.forEach((c, i) => {
    const r = P.attempt({initial: c.initial, since: c.since, now: c.now, rules: c.rules, floating: c.floating, fills: c.fills.map(([t, pnl]) => ({t, pnl})), spans: c.fills.map(([t]) => ({from: t - 1, to: t}))}), e = c.expect;
    for (const k of ['balance', 'equity', 'dayBalance', 'dailyLimit', 'dailyFloor', 'dailyUsed', 'dailyRoom', 'maxLimit', 'maxFloor', 'maxUsed', 'maxRoom', 'safeRoom', 'bestDay', 'share'])
      assert.ok(Math.abs(r[k] - e[k]) < .021, `history ${i}, ${k}: ${r[k]} against ${e[k]}`);
    assert.equal(r.days, e.days, `history ${i}: trading days`);
    assert.deepEqual(r.ended ? [r.ended.t, r.ended.kind] : null, e.ended, `history ${i}: when it ended`);
    assert.equal(P.status(r, false), e.status, `history ${i}: status`);
    seen.status.add(e.status); seen.model.add(c.rules.model); seen.basis.add(c.rules.basis);
  });
  assert.deepEqual([seen.status.size, seen.model.size, seen.basis.size], [4, 5, 3]);      // every answer, loss model and daily basis is in there
});

test('before the server answers, the page counts by the same rules', () => {
  const src = fs.readFileSync(path.join(__dirname, '../static/prop-mode-v1.js'), 'utf8'), a = src.indexOf('const DEFAULT_PRESETS = '), b = src.indexOf('\n  ];', a);
  const list = JSON.parse(require('node:vm').runInNewContext(`const VERIFIED_DATE = ''; JSON.stringify(${src.slice(a + 'const DEFAULT_PRESETS = '.length, b)}\n])`)), WANT = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures_prop_rules.json'), 'utf8'));
  assert.deepEqual(list.map(p => p.preset_id).sort(), Object.keys(WANT).sort());
  for (const p of list) {
    const w = WANT[p.preset_id];
    for (const k in w) if (k !== 'phases') assert.equal(p[k], w[k], `${p.preset_id} ${k}`);
    for (const ph in w.phases) for (const k in w.phases[ph]) assert.equal(p.phases[ph][k] ?? null, w.phases[ph][k], `${p.preset_id} ${ph} ${k}`);
  }
});

test('FTMO\'s own rule: the balance at midnight less 5% of the starting capital, however much the account has grown', () => {
  const r = run([['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', 10000]], {now: at('2026-12-02T08:00:00Z')});
  assert.deepEqual([r.dayBalance, r.dailyLimit, r.dailyFloor], [110000, 5000, 105000]);      // ftmo.com/en/trading-objectives, read 29 Dec 2026
});

test('the firm\'s day turns at its own midnight, through a change of the clocks', () => {
  const day = (t, tz, reset) => P.dayOf(at(t), tz, reset);
  assert.equal(day('2026-12-01T22:59:59Z', 'Europe/Prague') + 1, day('2026-12-01T23:00:00Z', 'Europe/Prague'));
  assert.equal(day('2026-07-01T21:59:59Z', 'Europe/Prague') + 1, day('2026-07-01T22:00:00Z', 'Europe/Prague'));
  // 29 March 2026 has 23 hours in Prague, 25 October has 25
  const span = from => { const d = day(from, 'Europe/Prague'); let n = 0; while (P.dayOf(at(from) + n * H, 'Europe/Prague') === d) n++; return n; };
  assert.deepEqual([span('2026-03-28T23:00:00Z'), span('2026-10-24T22:00:00Z'), span('2026-06-09T22:00:00Z')], [23, 25, 24]);
  assert.equal(day('2026-12-01T21:59:00Z', 'America/New_York', '17:00:00') + 1, day('2026-12-01T22:00:00Z', 'America/New_York', '17:00:00'));
  assert.equal(day('2026-12-01T10:00:00Z', 'Not/AZone'), day('2026-12-01T10:00:00Z', 'UTC'));
});

test('a new day gives the daily room back and leaves the overall loss', () => {
  const t = [['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -2500]], a = run(t), b = run(t, {now: at('2026-12-02T08:00:00Z')});
  assert.deepEqual([a.dailyUsed, a.maxUsed, a.days, a.today], [2500, 2500, 0, -2500]);
  assert.deepEqual([b.dailyUsed, b.maxUsed, b.days, b.today, b.dayBalance], [0, 2500, 1, 0, 97500]);
});

test('what is open counts at once, both ways', () => {
  const t = [['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -1000]];
  assert.equal(run(t, {floating: -3500}).dailyUsed, 4500); assert.equal(P.status(run(t, {floating: -3500})), 'danger');
  assert.equal(run(t, {floating: 1500}).dailyUsed, 0); assert.equal(run(t, {floating: -4000}).out, true);
});

test('an attempt that ended stays ended', () => {
  const t = [['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -5000], ['2026-12-01T10:00:00Z', '2026-12-01T10:30:00Z', 9000]], r = run(t, {now: at('2026-12-03T08:00:00Z')});
  assert.deepEqual(r.ended, {t: at('2026-12-01T09:30:00Z'), kind: 'daily'}); assert.equal(P.status(r), 'breached'); assert.equal(r.net, 4000);
  // $4,999.99 is still inside
  assert.equal(run([['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -4999.99]]).ended, null);
  // four quiet days and one bad one: out on the overall limit
  const slow = [1, 2, 3, 4].map(d => [`2026-12-0${d}T09:00:00Z`, `2026-12-0${d}T09:30:00Z`, -2500]);
  assert.deepEqual(run(slow, {now: at('2026-12-04T12:00:00Z')}).ended, {t: at('2026-12-04T09:30:00Z'), kind: 'max'});
});

test('a closed loss is not judged alone while another trade was open', () => {
  // -5,100 closed while another trade was running: what that one stood at is not known, and a firm would count it
  const two = [['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -5100], ['2026-12-01T09:10:00Z', '2026-12-01T11:00:00Z', 3000]];
  assert.equal(run(two).ended, null); assert.equal(run(two).balance, 97900);
  // the same loss with the other one still open now is judged by what it stands at now
  const still = {fills: [{t: at('2026-12-01T09:30:00Z'), pnl: -5100}], spans: [{from: at('2026-12-01T09:00:00Z'), to: at('2026-12-01T09:30:00Z')}, {from: at('2026-12-01T09:10:00Z'), to: Infinity}]};
  assert.equal(run([], Object.assign({floating: 3000}, still)).out, false); assert.equal(run([], Object.assign({floating: 50}, still)).out, true);
  // and one seen touched while the app was open ends it, whatever came after
  const seen = {t: at('2026-12-01T09:20:00Z'), kind: 'daily'}; assert.deepEqual(run(two, {out: seen}).ended, seen);
  // a partial close is no end while the rest of that trade runs
  assert.equal(run([['2026-12-01T09:00:00Z', '2026-12-01T09:30:00Z', -5100, '2026-12-01T12:00:00Z']]).ended, null);
});

test('trading days follow the firm: any trade, or a day of enough profit', () => {
  const t = [1, 2, 3].map((d, i) => [`2026-12-0${d}T09:00:00Z`, `2026-12-0${d}T09:30:00Z`, [600, 100, -300][i]]), now = at('2026-12-05T08:00:00Z');
  assert.equal(run(t, {now}).days, 3); assert.equal(run(t, {now, rules: Object.assign({}, FTMO, {minDayPct: .5})}).days, 1);
});

test('nothing yet, and odd input, is a clean start', () => {
  const r = run([]); assert.deepEqual([r.balance, r.dailyRoom, r.maxRoom, r.safeRoom, r.trades, r.ended], [100000, 5000, 10000, 4250, 0, null]);
  const odd = P.attempt({initial: 'x', since: 0, now: at('2026-12-01T08:00:00Z'), fills: [null, {t: NaN, pnl: 5}, {t: 5, pnl: 'a'}]}); assert.deepEqual([odd.balance, odd.ended], [100000, null]);
  assert.equal(P.status(r, true), 'locked');
});

test('thousands of trades are read once, and each moment after costs almost nothing', () => {
  const fills = [], spans = []; let t = at('2026-01-01T00:00:00Z');
  for (let i = 0; i < 20000; i++) { t += 6e5; fills.push({t, pnl: i % 2 ? 40 : -39}); spans.push({from: t - 3e5, to: t}); }
  const x = {initial: 1e6, since: at('2026-01-01T00:00:00Z'), now: t, rules: FTMO, fills, spans}, a = process.hrtime.bigint(), L = P.ledger(x), b = process.hrtime.bigint();
  for (let i = 0; i < 1000; i++) P.standing(L, {now: t, floating: i}); const c = process.hrtime.bigint();
  assert.ok(Number(b - a) / 1e6 < 1500, `first read ${Number(b - a) / 1e6} ms`); assert.ok(Number(c - b) / 1e9 < .2, `each moment ${Number(c - b) / 1e9} ms`);
  assert.deepEqual(P.standing(L, {now: t}), P.attempt(x));
});
