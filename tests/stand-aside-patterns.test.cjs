/* Stand Aside patterns (static/stand-aside-patterns.js): what may be counted, and what must not be.
   Run: node tests/stand-aside-patterns.test.cjs */
const assert = require('node:assert/strict');
const test = require('node:test');
const Core = require('../static/stand-aside-core.js');
const P = require('../static/stand-aside-patterns.js');

const T0 = Date.parse('2026-12-01T10:00:00Z'), MINUTE = 60000, DAY = 86400000;
const NAMES = ['EMA Stack', 'Market Structure', 'ATR Band', 'Zone', 'Fib', 'Candle', 'Session', 'Spread', 'RSI', 'Volume'];
const month = ms => new Date(ms).toISOString().slice(0, 7);
const aria = (n, over) => Object.assign({known: true, state: 'scored', dir: 'buy', gates: NAMES.map((name, i) => ({name, pass: i < n}))}, over);
let seq = 0;
const aside = (ms, reason, score, over) => { const o = Object.assign({symbol: 'R_50', timeframe: '1h', side: 'buy', reason, note: 'because', evidence: score == null ? {} : {aria: aria(score)}}, over);
  return Object.assign({id: 'a' + seq++, symbol: o.symbol, timeframe: o.timeframe, created_at: ms / 1000}, Core.prepare(o, true)); };
const trade = (ms, over) => Object.assign({symbol: 'R_50', side: 'buy', at: ms, aria: 5}, over);
const run = (a, t) => P.summarize(a, t || [], month);
const days = (n, f) => Array.from({length: n}, (_, i) => f(T0 + i * DAY, i));
const ids = r => r.findings.map(f => f.id);

test('nothing recorded gives nothing: no zero out of zero, no pattern', () => {
  const r = run([], [trade(T0)]);
  assert.equal(r.n.all, 0); assert.deepEqual(r.findings, []); assert.equal(r.line.below.traded, 0); assert.deepEqual(r.months, []);
});

test('pressing the button again and again is one decision', () => {
  const r = run([0, 5, 20, 59].map(m => aside(T0 + m * MINUTE, 'setup', 5)));
  assert.deepEqual([r.n.all, r.n.repeats, r.n.supported], [1, 3, 1]);
  assert.equal(run([0, 61].map(m => aside(T0 + m * MINUTE, 'setup', 5))).n.all, 2, 'an hour later it is a new one');
  assert.equal(run([0, 40, 80].map(m => aside(T0 + m * MINUTE, 'setup', 5))).n.all, 2, 'and repeats cannot chain for ever');
});

test('a different market, side, timeframe or reason is a different decision', () => {
  const r = run([aside(T0, 'setup', 5), aside(T0, 'confirm', 5), aside(T0, 'setup', 5, {symbol: 'R_75'}), aside(T0, 'setup', 5, {side: 'sell'}), aside(T0, 'setup', 5, {timeframe: '15m'})]);
  assert.equal(r.n.all, 5);
});

test('the first verdict stands: saving again once the checks changed does not improve it', () => {
  const r = run([aside(T0, 'setup', 8), aside(T0 + 10 * MINUTE, 'setup', 5)]);
  assert.deepEqual([r.n.supported, r.n.unsupported], [0, 1]);
});

test('unknown reasons and personal ones never count for or against', () => {
  const r = run([aside(T0, 'setup', 5), aside(T0, 'news', null), aside(T0, 'other', null), aside(T0, 'state', 5), aside(T0, 'personal', 5)]);
  assert.deepEqual([r.n.all, r.n.checked, r.n.supported, r.n.not_enough, r.n.own_call], [5, 1, 1, 2, 2]);
});

test('ten empty entries earn nothing: no praise, and it says why', () => {
  const r = run(days(10, t => aside(t, 'other', null)));
  assert.equal(r.n.checked, 0); assert.deepEqual(ids(r), ['unread:other']);
});

test('four of a kind is not yet a pattern, five is an early sign, ten keeps happening', () => {
  assert.deepEqual(ids(run(days(4, t => aside(t, 'confirm', 9)))), []);
  const five = run(days(5, t => aside(t, 'confirm', 9))).findings[0], ten = run(days(10, t => aside(t, 'confirm', 9))).findings[0];
  assert.deepEqual([five.id, five.seen, five.of, five.strength], ['mismatch:confirm', 5, 5, 'Early sign']); assert.equal(ten.strength, 'Keeps happening');
  assert.equal(five.items.length, 5, 'and it shows the entries behind it');
});

test('less than half is not a pattern', () => {
  assert.ok(!ids(run(days(5, (t, i) => aside(t, 'setup', i < 2 ? 8 : 5)))).includes('mismatch:setup'));
  assert.ok(ids(run(days(5, (t, i) => aside(t, 'setup', i < 3 ? 8 : 5)))).includes('mismatch:setup'));
});

test('waiting and trading are asked the same question, and a full setup skipped is not hidden', () => {
  const r = run([aside(T0, 'setup', 5), aside(T0, 'confirm', 9), aside(T0, 'news', null)], [trade(T0 + DAY, {aria: 6}), trade(T0 + DAY, {aria: 7}), trade(T0 + DAY, {aria: null})]);
  assert.deepEqual(r.line, {below: {waited: 1, traded: 1}, ready: {waited: 1, traded: 1}, unread: {waited: 1, traded: 1}});
});

test('trades from before the first entry are not held against anyone', () => {
  const r = run([aside(T0, 'setup', 5)], [trade(T0 - DAY), trade(T0 - 1), trade(T0 + DAY)]);
  assert.equal(r.line.below.traded, 1); assert.equal(r.months[0].trades, 1);
});

test('a waiting order that fills later was not decided then', () => {
  const r = run([aside(T0, 'setup', 5)], [trade(T0 + MINUTE, {pending: true})]);
  assert.equal(r.returned.length, 0); assert.deepEqual([r.line.below.traded, r.line.unread.traded], [0, 1]);
});

test('going back in: the same market and side, within the hour, counted once', () => {
  const a = aside(T0, 'setup', 5), at = (m, o) => run([a], [trade(T0 + m * MINUTE, o)]).returned.length;
  assert.deepEqual([at(0), at(60), at(61), at(-1), at(5, {side: 'sell'}), at(5, {symbol: 'R_75'})], [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(run([a], [trade(T0 + 9 * MINUTE), trade(T0 + MINUTE)]).returned.map(x => x.minutes), [1], 'two entries overturn it once, at the first');
  assert.equal(run([aside(T0, 'setup', 5, {side: ''})], [trade(T0 + MINUTE, {side: 'sell'})]).returned.length, 1, 'with no side written down, either counts');
});

test('repeats before going back in are still one, timed from the latest press', () => {
  const r = run([aside(T0, 'setup', 5), aside(T0 + 50 * MINUTE, 'setup', 6)], [trade(T0 + 70 * MINUTE, {aria: 8})]);
  assert.equal(r.returned.length, 1); assert.deepEqual([r.returned[0].minutes, r.returned[0].then, r.returned[0].now], [20, 6, 8]);
});

test('going back in is only named when ARIA had not reached its line', () => {
  const a = days(6, t => aside(t, 'setup', 5)), back = aria => a.slice(0, 3).map(x => trade(x.created_at * 1000 + 5 * MINUTE, {aria}));
  assert.ok(ids(run(a, back(5))).includes('returned')); assert.ok(!ids(run(a, back(8))).includes('returned')); assert.ok(!ids(run(a, back(null))).includes('returned'));
  assert.equal(run(a, back(8)).returned.length, 3, 'though it is still shown');
});

test('a date filter leaves a trade out of the comparison, not out of going back in', () => {
  const r = run([aside(T0, 'setup', 5)], [trade(T0 + MINUTE, {counted: false})]);
  assert.equal(r.line.below.traded, 0); assert.equal(r.returned.length, 1); assert.equal(r.months[0].trades, 0);
});

test('a missing check is named only when it held the trade back, was read, and stands alone', () => {
  const without = (...no) => ({evidence: {aria: aria(10, {gates: NAMES.map((name, i) => ({name, pass: no.includes(i) ? false : i === 9 && no.length === 1 ? null : true}))})}, reason: 'confirm'});
  const one = run(days(5, t => aside(t, 'confirm', 0, without(1)))), f = one.findings.find(x => x.id === 'missing');
  assert.match(f.title, /^Market Structure/); assert.deepEqual([f.seen, f.of], [5, 5]);
  assert.ok(!one.missing.some(m => m.name === 'Volume'), 'a check that could not be read was not missing');
  const two = run(days(5, t => aside(t, 'confirm', 0, without(1, 2)))); assert.equal(two.missing.length, 2); assert.ok(!ids(two).includes('missing'), 'two level at the top');
  assert.deepEqual(run(days(5, t => aside(t, 'confirm', 9))).missing, [], 'nor in a setup ARIA called aligned');
});

test('praise needs reasons the checks could test', () => {
  assert.deepEqual(ids(run(days(5, t => aside(t, 'risk', null, {evidence: {limits: {known: true, hits: [{id: 'loss', text: 'x'}]}}})))), ['match']);
  assert.ok(!ids(run(days(5, (t, i) => aside(t, 'setup', i < 2 ? 8 : 5)))).includes('match'));
});

test('months follow the clock they are given', () => {
  const late = Date.parse('2026-11-30T23:30:00Z'), lagos = ms => month(ms + 3600000);
  assert.equal(P.summarize([aside(late, 'setup', 5)], [], month).months[0].key, '2026-11'); assert.equal(P.summarize([aside(late, 'setup', 5)], [], lagos).months[0].key, '2026-12');
});

test('blind to results: a win, a loss or a later note changes nothing', () => {
  const a = days(6, t => aside(t, 'setup', 5)), t = a.map(x => trade(x.created_at * 1000 + MINUTE)), plain = x => JSON.stringify(run(...x), (k, v) => k === 'items' || k === 'aside' ? undefined : v);
  const marked = (pnl, res) => [a.map(x => Object.assign({}, x, {later: [{text: 'it flew'}], pnl, outcome: res})), t.map(x => Object.assign({}, x, {pnl, r: pnl / 100, res, exit: 1}))];
  assert.equal(plain(marked(900, 'win')), plain([a, t])); assert.equal(plain(marked(-900, 'loss')), plain([a, t]));
  assert.ok(!/pnl|score"|points|streak/.test(plain(marked(900, 'win'))));
});

test('it reads the records and never changes them', () => {
  const a = [aside(T0 + DAY, 'setup', 5), aside(T0, 'confirm', 9)], was = JSON.stringify(a); run(a, [trade(T0 + DAY)]); assert.equal(JSON.stringify(a), was);
});
