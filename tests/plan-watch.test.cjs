const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../static/plan-watch.js');
const C = require('../static/day-core.js');

const T0 = 1782864000;      // a Wednesday, 00:00 UTC
/* Candles from closing prices: each opens at the last close, with a small wick unless one is given. */
function bars(path, sec = 900, t0 = T0) {
  let last = Array.isArray(path[0]) ? path[0][0] : path[0];
  return path.map((p, i) => { const [close, hi, lo] = Array.isArray(p) ? p : [p]; const open = last; last = close; return {time: t0 + i * sec, open, close, high: Math.max(open, close, hi == null ? -Infinity : hi) + (hi == null ? .2 : 0), low: Math.min(open, close, lo == null ? Infinity : lo) - (lo == null ? .2 : 0)}; });
}
const rule = (id, text, required = true) => ({id, text, required});
const OB = {id: 'p', minRR: 2.5, rules: [rule('bos', 'Confirmed BOS by candle close'), rule('zone', 'Entry inside 50–79% OTE discount/premium'), rule('ob', 'Origin Order Block unmitigated'), rule('stop', 'Stop placed beyond OB invalidation wick'), rule('rr', 'Planned R:R at least 2.5:1')]};
const skip = pb => r => C.measure(r, pb, {}) !== null;
const spec = pb => W.compile(pb, skip(pb));
/* A flat start, a swing high at 110, a pullback to 100 whose last down candle is the order block, a close above 110, then a pullback. */
const FLAT = Array.from({length: 20}, (_, i) => 100 + (i % 2)), UP = [102, 104, 106, 108, 110, 108.5, 107, 105, 103, 101.5, 100], PUSH = [103, 106, 109, 112, 115, 118];
const RISE = FLAT.concat(UP, PUSH), BACK = RISE.concat([115, 112, 109, 107]);

test('rules in plain words are read, and the ones only a person can judge are left alone', () => {
  const kind = t => { const r = W.readRule(t); return r && r.kind; };
  assert.equal(kind('Confirmed BOS by candle close'), 'bos'); assert.equal(kind('Wait for the break of structure'), 'bos');
  assert.equal(kind('Lower-TF CHoCH confirms rejection'), 'choch'); assert.equal(kind('Asian high or low swept'), 'sweep');
  assert.equal(kind('Displacement candle closed with FVG'), 'gap'); assert.equal(kind('Enter on the FVG retest'), 'gapback');
  assert.equal(kind('Origin Order Block unmitigated'), 'block'); assert.equal(kind('Price taps the order block'), 'blockback');
  assert.equal(kind('Stop placed beyond OB invalidation wick'), 'stop'); assert.equal(kind('Entry taken without chasing candle'), 'chase');
  assert.deepEqual(W.readRule('Entry inside 50–79% OTE discount/premium'), {kind: 'zone', lo: .5, hi: .79});
  assert.deepEqual(W.readRule('4H and 1H trend align').tfs, ['4h', '1h']); assert.deepEqual(W.readRule('Price above the 200 EMA'), {kind: 'ema', n: 200});
  for (const t of ['I slept well', 'I feel calm', 'Move stop to breakeven after 1R', 'Risk 1% or less']) assert.equal(kind(t), null, t);
});

test('reward to risk, risk, news and session stay with the checks that already measure them', () => {
  const s = spec(OB); assert.deepEqual(s.market.map(r => r.id), ['bos', 'zone', 'ob']); assert.equal(s.stop.id, 'stop'); assert.equal(s.anchor, 'bos'); assert.equal(s.need, 2.5);
});

test('nothing ticks before the break, then each check ticks as it happens', () => {
  const s = spec(OB), before = W.follow(s, bars(RISE.slice(0, 32)), {tfSec: 900}); assert.equal(before.setup, null); assert.equal(before.met, 0); assert.match(before.wait, /close above/);
  const brk = W.follow(s, bars(RISE), {tfSec: 900}); assert.equal(brk.setup.dir, 1); assert.equal(brk.checks.bos.ok, true); assert.equal(brk.checks.ob.ok, true); assert.equal(brk.checks.zone.ok, false); assert.equal(brk.met, 2); assert.equal(brk.setup.complete, false);
  const all = W.follow(s, bars(BACK), {tfSec: 900}); assert.equal(all.met, 3); assert.equal(all.setup.complete, true); assert.equal(all.checks.zone.mark.type, 'box'); assert.ok(all.setup.stop < all.setup.kill);
  assert.ok(all.checks.bos.at < all.checks.zone.at, 'each tick carries the close it happened on');
});

test('a tick comes off when it stops being true, and all of them when the setup fails', () => {
  const s = spec(OB), away = W.follow(s, bars(BACK.concat([111, 116, 117])), {tfSec: 900});
  assert.equal(away.checks.zone.ok, false); assert.equal(away.checks.bos.ok, true); assert.ok(away.log.some(x => !x.on && x.text === 'Price left the entry zone'));
  const dead = W.follow(s, bars(BACK.concat([103, 99, 96])), {tfSec: 900}); assert.equal(dead.setup, null); assert.equal(dead.met, 0);
  assert.match(dead.log.filter(x => !x.on).pop().text, /order block was closed through.*All ticks are off/);
});

test('a wick through the block does not end the setup, only a close does', () => {
  const s = spec(OB), ob = W.follow(s, bars(BACK), {tfSec: 900}).checks.ob.mark, wick = BACK.concat([[107, 108, ob.bottom - 1]]);
  const v = W.follow(s, bars(wick), {tfSec: 900}); assert.ok(v.setup); assert.match(v.checks.ob.why, /touched and still holding/);
});

test('a sweep needs a wick past the level and a close back inside', () => {
  const pb = {rules: [rule('s', 'Equal highs/lows or PDH/PDL swept'), rule('c', 'Lower-TF CHoCH confirms rejection')], minRR: 2}, s = spec(pb);
  const day1 = Array.from({length: 96}, (_, i) => 100 + 5 * Math.sin(i / 96 * 2 * Math.PI)), low = Math.min(...bars(day1).map(b => b.low));
  const down = [100, 99, 98, 97, 96.5, 96, 95.5, 95.2], base = day1.concat(down);
  const through = W.follow(s, bars(base.concat([[low - 1.5], [low - 2.5], [low - 3]])), {tfSec: 900}); assert.ok(!through.setup || through.setup.dir < 0 || through.checks.s.why.includes('swing') === false);
  const swept = W.follow(s, bars(base.concat([[95.4, 95.6, low - 1]])), {tfSec: 900}); assert.equal(swept.setup.dir, 1); assert.match(swept.checks.s.why, /Yesterday’s low .* was swept/); assert.equal(swept.setup.kill, low - 1);
});

test('the higher timeframe only counts from the moment it was known', () => {
  const line = [{at: 1000, dir: 1}, {at: 5000, dir: -1}]; assert.equal(W.dirAt(line, 999), 0); assert.equal(W.dirAt(line, 1000), 1); assert.equal(W.dirAt(line, 5000), -1);
  const pb = {rules: OB.rules.concat([rule('h', '4H trend agrees')]), minRR: 2.5}, s = spec(pb), B = bars(BACK), run = d => W.follow(s, B, {tfSec: 900, htf: {'4h': [{at: T0, dir: d}]}});
  assert.equal(run(1).checks.h.ok, true); assert.equal(run(1).setup.complete, true); assert.equal(run(-1).checks.h.ok, false); assert.equal(run(-1).setup.complete, false);
  assert.equal(W.follow(s, B, {tfSec: 900}).checks.h.ok, null, 'not loaded is not a no');
});

test('it never uses a candle that had not closed yet', () => {
  for (const seed of [1, 7]) {
    let x = seed; const r = () => (x = (x * 16807) % 2147483647) / 2147483647, path = [100]; for (let i = 1; i < 900; i++) path.push(path[i - 1] + (r() - .5) * 2);
    const B = bars(path).map(b => ({...b, high: b.high + r(), low: b.low - r()}));
    for (const pb of [OB, {rules: [rule('s', 'Equal highs/lows or PDH/PDL swept'), rule('c', 'CHoCH'), rule('e', 'No chasing')], minRR: 2}]) {
      const s = spec(pb), full = W.follow(s, B, {tfSec: 900}); assert.ok(full.done.length >= 2, `seed ${seed}`);
      for (const n of [200, 333, 471, 640, 812]) { const part = W.follow(s, B.slice(0, n), {tfSec: 900}); assert.deepEqual(part.done, full.done.filter(d => d.i < n)); }
    }
  }
});

test('results count the stop first when one candle holds both, and take the spread off', () => {
  const B = [100, 101, 102].map((c, i) => ({time: i, open: 100, close: c, high: 100 + i * 5, low: 100 - i * 5})), done = [{i: 0, d: 1, entry: 100, risk: 4}];
  const o = W.outcomes(done, B, 1, 0); assert.equal(o.n, 1); assert.equal(o.won, 0); assert.equal(o.avg, -1); assert.equal(W.outcomes(done, B, 1, 1).avg, -1.25);
  assert.equal(W.outcomes([{i: 2, d: 1, entry: 102, risk: 4}], B, 1, 0).open, 1);
});

test('the stop check knows the side, and where the setup is proved wrong', () => {
  const setup = {dir: 1, stop: 99, kill: 100}, f = String;
  assert.equal(W.stopCheck(null, 1, 90, f).ok, false); assert.match(W.stopCheck(setup, 1, null, f).wait, /Belongs at 99/); assert.match(W.stopCheck(setup, -1, 101, f).wait, /set to sell/);
  assert.equal(W.stopCheck(setup, 1, 101, f).ok, false); assert.equal(W.stopCheck(setup, 1, 99.5, f).ok, true);
});

test('the checklist takes the chart ticks, and a tick by hand still wins', () => {
  const watch = {bos: {ok: true, why: 'Closed above 110', watch: true}, zone: {ok: null, why: 'Waits', watch: true}}, ctx = {rr: 3, hasStop: true, watch};
  const a = C.checklist(OB, {}, ctx); assert.equal(a.met, 2); assert.equal(a.rows.find(r => r.id === 'bos').on, true); assert.equal(a.rows.find(r => r.id === 'rr').measured.why, '3.0R planned, 2.5R needed');
  const b = C.checklist(OB, {bos: false, zone: true}, ctx); assert.equal(b.rows.find(r => r.id === 'bos').on, false); assert.equal(b.rows.find(r => r.id === 'zone').on, true);
  assert.equal(C.checklist(OB, {}, {rr: 3}).met, 1, 'without the watcher nothing changes');
});

test('how far back it looks never changes a tick: the last 1000 candles read the same as the whole history', () => {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, path = []; let x = 1000; for (let i = 0; i < 2600; i++) path.push(x += (rnd() - .5) * 8);
  const B = bars(path), SW = {id: 's', minRR: 2, rules: [rule('sw', 'Equal highs/lows or PDH/PDL swept'), rule('ch', 'CHoCH confirms rejection'), rule('no', 'Entry taken without chasing candle')]};
  let alive = 0;
  for (const pb of [OB, SW]) { const s = spec(pb), all = W.follower(s, {tfSec: 900}); B.forEach((b, i) => { all.step(b); if (i < 1300 || i % 29) return; const a = all.read(), w = W.follow(s, B.slice(i - 998, i + 1), {tfSec: 900}); assert.deepEqual([w.met, w.setup && w.setup.key], [a.met, a.setup && a.setup.key], `candle ${i}`); if (a.setup) alive++; }); }
  assert.ok(alive > 20, 'the walk really holds setups');
});

test('while it waits it says what has to happen, in plain words', () => {
  let seed = 11; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, path = [], said = new Set(); let x = 1000; for (let i = 0; i < 2600; i++) path.push(x += (rnd() - .5) * 8);
  const w = W.follower(spec(OB), {tfSec: 900}); bars(path).forEach((b, i) => { w.step(b); const v = w.read(); if (i > 60 && !v.setup) said.add(v.wait.replace(/[\d.]+/g, '#').replace(/ +$/, '')); });
  assert.ok([...said].some(t => /^Waits for price to pause and leave a new (high|low) to break$/.test(t)), [...said].join(' | '));
  for (const t of said) assert.match(t, /^Waits for (price to pause and leave a (new|clear) (high|low|high or low)( to break)?|a candle to close (above|below) #( or below #)?)$/);
});

test('OTE zone accepts textbook wick rejection back in setup direction', () => {
  const s = spec(OB);
  // RISE pulls up to 118 from origin 100 (len=18). 50% is 109, 79% is 103.78.
  // A bullish candle that wicks down to 108 (55.5% retracement) and rejects strongly to close at 111.5 (36% retracement)
  const rej = RISE.concat([110, [111.5, 112, 108]]);
  const v = W.follow(s, bars(rej), {tfSec: 900});
  assert.equal(v.checks.zone.ok, true);
  assert.equal(v.checks.zone.rejected, true);
  assert.match(v.checks.zone.why, /Rejected from/);
});

test('a finished setup can be taken while price is close, is late once it has left, and is over once the stop was touched', () => {
  const base = {dir: 1, stop: 95, ok: {at: 0, ago: 0, price: 100, stop: 95, risk: 5, hit: false}}, at = p => W.still(base, p).state;
  assert.equal(at(100), 'go'); assert.equal(at(101.6), 'go'); assert.equal(at(101.7), 'late'); assert.equal(at(97), 'go'); assert.equal(at(95), 'over'); assert.equal(at(90), 'over');
  assert.equal(W.still({dir: -1, stop: 105, ok: {price: 100, stop: 105, risk: 5, hit: false}}, 98).state, 'late'); assert.equal(W.still({dir: -1, stop: 105, ok: {price: 100, stop: 105, risk: 5, hit: false}}, 103).state, 'go');
  assert.equal(W.still(Object.assign({}, base, {ok: Object.assign({}, base.ok, {hit: true})}), 100).state, 'over');
  assert.equal(W.still({dir: 1, stop: 95, ok: null}, 100), null); assert.equal(W.still(null, 100), null); assert.equal(W.still(base, NaN), null);
  assert.equal(W.costOf(1, 5), .2); assert.equal(W.costOf(1, 0), null); assert.equal(W.costOf(NaN, 5), null);
});

test('the setup remembers the close that finished it, moves on when it finishes again, and notices a touched stop', () => {
  let seed = 5, x = 1000; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, path = []; for (let i = 0; i < 4000; i++) path.push(x += (rnd() - .5) * 8);
  const B = bars(path).map(b => Object.assign({}, b, {high: b.high + rnd() * 9, low: b.low - rnd() * 9})), w = W.follower(spec(OB), {tfSec: 60}); let done = 0, hit = 0, kept = 0, prev = null;
  B.forEach((b, i) => { w.step(b); const s = w.read().setup;
    if (s && s.complete) { done++; assert.deepEqual([s.ok.price, s.ok.at, s.ok.ago, s.ok.hit], [b.close, b.time + 60, 0, false]); }
    else if (s && s.ok && prev && prev.key === s.key) { kept++; assert.equal(s.ok.price, prev.ok.price); const now = s.dir > 0 ? b.low <= s.ok.stop : b.high >= s.ok.stop; assert.equal(s.ok.hit, prev.ok.hit || now); if (s.ok.hit) hit++; }
    prev = s && s.ok ? s : null; });
  assert.ok(done > 30 && kept > 30 && hit > 0, [done, kept, hit].join());
});
