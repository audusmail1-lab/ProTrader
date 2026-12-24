const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../static/plan-watch.js');
const T = require('../static/plan-story.js');
const C = require('../static/day-core.js');
const J = require('../static/journal-pro-v1.js');

const spec = pb => W.compile(pb, r => C.measure(r, pb, {}) !== null);
/* A made-up market that drifts and turns, the same every run. */
function market(n, sec, seed, t0 = 1782864000) {
  let x = seed; const r = () => (x = (x * 16807) % 2147483647) / 2147483647; let p = 100, d = .05; const out = [];
  for (let i = 0; i < n; i++) { if (r() < .04) d = -d; const o = p, c = p + d + (r() - .5) * .9; p = c; out.push({time: t0 + i * sec, open: o, close: c, high: Math.max(o, c) + r() * .35, low: Math.min(o, c) - r() * .35}); }
  return out;
}
const opt = (B, sec, more) => Object.assign({tfSec: sec, htf: {'1h': W.trendLine(B, sec), '4h': W.trendLine(B, sec)}, fmt: v => v.toFixed(2), name: 'Gold', tfName: '1H', seed: 7}, more);
const PLANS = J.TEMPLATES;

test('every story is one the real plan engine agrees with, for every starter plan', () => {
  let told = 0;
  for (const pb of PLANS) for (let k = 1; k <= 14; k++) {
    const sec = pb.timeframe === '1H' ? 3600 : 900, B = market(500 + k * 23, sec, 100 + k), s = spec(pb), o = opt(B, sec), x = T.today(s, B, o);
    if (!x || x.kind === 'none') continue; told++;
    const v = W.follow(s, x.before.concat(x.added), o); assert.equal(v.setup && v.setup.dir, x.dir);
    if (!x.missing.length) assert.equal(v.setup.complete, true, `${pb.name} ${k}`); else assert.ok(x.missing.every(id => ['htf', 'block'].includes(s.market.find(q => q.id === id).kind)));
    assert.ok(x.dir * (x.entry - x.stop) > 0 && x.dir * (x.target - x.entry) > 0); assert.ok(Math.abs(Math.abs(x.target - x.entry) / Math.abs(x.entry - x.stop) - s.need) < 1e-6);
    assert.equal(x.states.length, x.added.length + 1); assert.deepEqual(x.before.concat(x.added.slice(0, x.now)), B, 'the real candles are untouched'); assert.ok(x.added.slice(x.now).every(b => b.ghost) && x.added.slice(0, x.now).every(b => !b.ghost), 'and the written ones are marked');
  }
  assert.ok(told > 25, `${told} stories told`);
});

test('the sentences come in order and say what has to happen before it happens', () => {
  const pb = PLANS.find(p => p.name.startsWith('BOS')), s = spec(pb); let seen = 0;
  for (let k = 1; k < 40 && seen < 6; k++) {
    const B = market(600 + k, 3600, 900 + k), x = T.today(s, B, opt(B, 3600)); if (!x || x.kind !== 'today' || x.now) continue; seen++;
    const parts = x.beats.map(b => b.part); assert.deepEqual([parts[0], parts[1]], ['start', 'ask']); assert.deepEqual(parts.slice(-4), ['stop', 'target', 'enter', 'ends']);
    assert.ok(x.beats.every((b, i) => !i || b.k >= x.beats[i - 1].k)); assert.match(x.beats[1].text, /close (above|below)/); const tick = x.beats.find(b => b.part === 'tick'); assert.match(tick.text, /^Break of structure: closed (above|below)/);
    const asked = x.beats[1].text.match(/(?:above|below) (\d[\d.]*\d)/); if (asked) assert.ok(tick.text.includes(asked[1]), `asked for ${asked[1]}, got: ${tick.text}`);
    assert.match(x.beats[x.beats.length - 2].text, /If exactly this happens, your plan is complete, and you can enter\./);
  }
  assert.ok(seen >= 6);
});

test('every number in a story belongs to the one setup it tells', () => {
  const pb = PLANS.find(p => p.name.startsWith('BOS')), s = spec(pb), ob = s.market.find(q => q.kind === 'block').id, bos = s.market.find(q => q.kind === 'bos').id; let n = 0, renewed = 0;
  const same = x => { const end = x.states[x.states.length - 1], said = x.beats.filter(b => b.part === 'tick').map(b => b.text).join(' '); assert.equal(x.key, end.setup.key);
    assert.ok(said.includes(end.checks[bos].why.slice(1)), `the break it tells is the one that counts: ${end.checks[bos].why} / ${said}`); assert.ok(said.includes(end.checks[ob].why.split(',')[0]), `and so is the order block: ${end.checks[ob].why} / ${said}`); if (x.states[0].setup && x.states[0].setup.key !== x.key) renewed++; n++; };
  for (let k = 1; k < 90; k++) { const B = market(500 + k * 7, 3600, 40 + k), o = opt(B, 3600), x = T.today(s, B, o); if (x && x.beats && !x.missing.length) same(x); const R = T.replay(s, B, o, 0); for (let i = 0; i < Math.min(3, R.n); i++) same(R.at(i)); }
  assert.ok(n > 150 && renewed > 5, `${n} stories, ${renewed} where an earlier setup was still on the chart`);
});

test('a setup that has started is told from its real beginning', () => {
  const pb = PLANS.find(p => p.name.startsWith('BOS')), s = spec(pb); let n = 0;
  for (let k = 1; k < 60 && n < 4; k++) { const B = market(500 + k * 7, 3600, 40 + k), v = W.follow(s, B, opt(B, 3600)), x = T.today(s, B, opt(B, 3600)); if (!v.setup || !x || !x.now) continue; n++; assert.equal(x.beats[0].text.startsWith('This one has already started.'), true); const now = x.beats.find(b => b.part === 'now'); assert.equal(now.k, x.now); assert.equal(x.kind === 'now', v.setup.complete); }
  assert.ok(n >= 4);
});

test('when the bigger picture disagrees it says so, and does not say enter', () => {
  const pb = PLANS.find(p => p.name.startsWith('ICT')), s = spec(pb); let n = 0;
  for (let k = 1; k < 40 && n < 3; k++) { const B = market(600 + k * 5, 900, 300 + k), x = T.today(s, B, opt(B, 900, {htf: {'1h': [{at: 0, dir: 1}], '4h': [{at: 0, dir: -1}]}})); if (!x || x.kind === 'none') continue; n++; assert.ok(x.missing.length); const last = x.beats[x.beats.length - 1]; assert.equal(last.part, 'missing'); assert.match(last.text, /not a trade today/); assert.ok(!x.beats.some(b => b.part === 'enter')); }
  assert.ok(n >= 3);
});

test('checks only the day can answer are named, not assumed', () => {
  const pb = PLANS.find(p => p.name.startsWith('BOS')), s = spec(pb), B = market(640, 3600, 911); let x = null; for (let k = 0; k < 30 && !(x && x.beats); k++) x = T.today(s, market(600 + k, 3600, 900 + k), opt(B, 3600, {others: ['No red news']}));
  assert.ok(x.beats.some(b => b.part === 'day' && b.text.includes('No red news')));
});

test('nothing within reach is said plainly, with how far it is', () => {
  const pb = PLANS.find(p => p.name.startsWith('HTF')), s = spec(pb); const B = market(400, 3600, 5); for (let i = 1; i <= 60; i++) { const l = B[B.length - 1]; B.push({time: l.time + 3600, open: l.close, close: l.close + .8, high: l.close + .9, low: l.close - .05}); }
  const x = T.today(s, B, opt(B, 3600)); if (x.kind === 'none') { assert.ok(x.times > 9 || x.level == null); assert.equal(x.beats, undefined); } else assert.ok(x.beats.length);
  assert.equal(T.today(W.compile({rules: [{id: 'a', text: 'Price above the 50 EMA'}]}), B, opt(B, 3600)), null, 'a plan with only trend rules has no story to tell');
});

test('real examples are what happened: same count, wins and stops as the plan’s own record, latest first', () => {
  const pb = PLANS.find(p => p.name.startsWith('BOS')), s = spec(pb), B = market(1000, 3600, 77), o = opt(B, 3600), R = T.replay(s, B, o, .1), L = W.outcomes(W.follow(s, B, o).done, B, s.need, .1);
  assert.equal(R.n, L.n); assert.equal(R.won, L.won); assert.ok(R.n >= 3);
  for (let i = 0; i < R.n; i++) { const x = R.at(i); assert.ok(x.states.every(Boolean)); assert.deepEqual(x.before.concat(x.added, x.after), B.slice(0, x.before.length + x.added.length + x.after.length)); const z = x.after[x.after.length - 1]; if (x.r > 0) assert.ok(x.dir > 0 ? z.high >= x.target : z.low <= x.target); else assert.ok(x.dir > 0 ? z.low <= x.stop : z.high >= x.stop); assert.match(x.beats[x.beats.length - 1].text, x.r > 0 ? /reached the target/ : /hit the stop/); if (i) assert.ok(x.at < R.at(i - 1).at); }
  assert.equal(R.at(R.n), null);
});

test('one candle at a time gives the same reading as all at once', () => {
  const pb = PLANS[1], s = spec(pb), B = market(700, 3600, 13), o = opt(B, 3600), w = W.follower(s, o); B.forEach((b, i) => { w.step(b); if (i % 97 === 0) assert.deepEqual(w.read().checks, W.follow(s, B.slice(0, i + 1), o).checks); });
});
