/* The ten-minute exercise (static/stand-aside-exercise.js): fair charts, honest marking.
   Run: node tests/stand-aside-exercise.test.cjs */
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const test = require('node:test');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const X = require('../static/stand-aside-exercise.js'), Core = require('../static/stand-aside-core.js');
const D = JSON.parse(read('static/stand-aside-exercise.json')), KEY = JSON.parse(read('tests/fixtures/stand_aside_exercise_key.json'));
const ALL = [...D.forms.A, ...D.forms.B], REASONS = ['setup', 'confirm', 'news', 'risk'];
const every = answer => Object.fromEntries(ALL.map(c => [c.id, answer])), best = Object.fromEntries(ALL.map(c => [c.id, KEY[c.id][0] || 'none']));

test("the app's own rules give the answers written down by hand", () => {
  assert.equal(ALL.length, 10); ALL.forEach(c => assert.deepEqual(X.validReasons(D, c), KEY[c.id], c.id));
});

test('the rules on the card are the rules in the app', () => {
  assert.equal(D.rules.aria_min, Core.PLAN_FROM); assert.equal(D.rules.aria_total, D.gates.length);
  const [, before, after, thr] = read('static/events-v1.js').match(/const DEF = \{before: (\d+), after: (\d+), thr: '(\w+)'/);
  assert.deepEqual([D.rules.news_before, D.rules.news_after, thr], [+before, +after, 'hi']);
  assert.match(read('static/stand-aside-core.js'), new RegExp(`RISK_CAP = ${D.rules.risk_pct},`));
  assert.deepEqual(D.gates, JSON.parse(read('static/academy-catalog.json')).ariaGates.map(g => g.name));
});

test('the two sets match in kind and share no chart', () => {
  const kinds = f => D.forms[f].map(c => c.kind).sort(), size = c => [c.kind, 10 - c.failed.length, Math.round(c.loss / c.account * 1000) / 10, c.news.impact].join();
  assert.deepEqual(kinds('A'), ['clear', 'low', 'news', 'risk', 'tempting']); assert.deepEqual(D.forms.A.map(size).sort(), D.forms.B.map(size).sort(), 'the same checks met, risk and news level');
  assert.equal(new Set(ALL.map(c => JSON.stringify(c.bars))).size, 10); assert.equal(new Set(ALL.map(c => c.title)).size, 10); assert.equal(new Set(ALL.map(c => c.id)).size, 10);
  assert.notDeepEqual(D.forms.A.map(c => c.kind), D.forms.B.map(c => c.kind), 'and not in the same place');
});

test('charts hold twelve closed bars and nothing about what came next', () => {
  for (const c of ALL) {
    assert.equal(c.bars.length, 12); assert.deepEqual(Object.keys(c).sort(), ['account', 'also', 'bars', 'failed', 'id', 'kind', 'level', 'loss', 'news', 'see', 'side', 'title']);
    c.bars.forEach(([o, h, l, x], i) => { assert.ok(h >= Math.max(o, x) && l <= Math.min(o, x), c.id); if (i) assert.equal(o, c.bars[i - 1][3]); });
    assert.equal(c.failed.includes('Live Candle'), c.side === 'buy' ? c.bars[11][3] < c.bars[11][0] : c.bars[11][3] > c.bars[11][0], c.id + ': the last candle agrees with its check');
    assert.ok(c.failed.every(f => D.gates.includes(f)));
  }
});

test('doing the same thing every time does not pass: not waiting, and not trading', () => {
  for (const order of ['AB', 'BA']) for (const part of ['before', 'after']) {
    assert.deepEqual(X.score(D, order, part, best), {right: 5, found: 3, clear: 2});
    assert.deepEqual(X.score(D, order, part, every('none')), {right: 2, found: 0, clear: 2}, 'never standing aside');
    REASONS.forEach(r => assert.deepEqual(X.score(D, order, part, every(r)), {right: 1, found: 1, clear: 0}, 'always standing aside for ' + r));
  }
});

test('a real reason with the wrong name, a missing answer and a made-up one are all wrong', () => {
  const c = D.forms.A.find(x => x.id === 'a-news'); assert.equal(X.right(D, c, 'news'), true);
  ['risk', 'setup', 'none', undefined, '', 'state', 'other', 'toString'].forEach(a => assert.equal(X.right(D, c, a), false, String(a)));
  assert.deepEqual(X.score(D, 'AB', 'before', null), {right: 0, found: 0, clear: 0});
});

test('the edges of each rule', () => {
  const c = D.forms.A.find(x => x.id === 'a-news'), at = (minutes, impact = 'high') => X.validReasons(D, {...c, news: {title: 'x', impact, minutes}}).includes('news');
  assert.deepEqual([at(30), at(31), at(0), at(-15), at(-16), at(5, 'medium')], [true, false, true, true, false, false]);
  const risk = loss => X.validReasons(D, {...c, news: {title: '', impact: 'none', minutes: null}, loss}).includes('risk'); assert.deepEqual([risk(100), risk(101)], [false, true]);
  const met = n => X.validReasons(D, {...c, news: {title: '', impact: 'none', minutes: null}, failed: D.gates.slice(n)}); assert.deepEqual([met(6), met(7), met(8)], [['setup', 'confirm'], ['confirm'], []]);
});

test('every answer comes with a reason in plain words, and none about price or money made', () => {
  for (const c of ALL) for (const a of [...REASONS, 'none']) {
    const t = X.explain(D, c, a); assert.ok(t.length && t.every(x => x.length > 10), c.id + a); assert.equal(new Set(t).size, t.length, c.id + a + ': said once');
    assert.ok(!/profit|won|lost|went up|went down/i.test(t.join(' ')));
  }
  assert.match(X.explain(D, D.forms.A.find(c => c.id === 'a-risk'), 'none').join(), /2\.4%, over the 1% cap/);
  assert.match(X.explain(D, D.forms.A.find(c => c.id === 'a-tempting'), 'news').join(), /news pause was not running/);
});

test('signed out, the parts come in order and are written once', () => {
  const s = (r, name, b) => X._stepHere(r, D, name, b), start = s(null, 'start', {new_to: true});
  assert.ok(['AB', 'BA'].includes(start.order) && start.new_to && !start.completed_at); assert.deepEqual(s(start, 'start', {new_to: false}), start, 'starting again keeps the first start');
  assert.equal(s(start, 'tried').tried_at, null, 'no workspace before the first five'); assert.equal(s(start, 'after', {answers: best}).completed_at, null);
  const b = s(start, 'before', {answers: every('none')}); assert.deepEqual(s(b, 'before', {answers: best}).before, every('none'), 'first answers stand');
  assert.equal(s(b, 'after', {answers: best}).completed_at, null, 'and none completed without the workspace'); const t = s(b, 'tried'), d = s(t, 'after', {answers: best});
  assert.ok(d.completed_at >= d.started_at); assert.deepEqual(s(d, 'after', {answers: every('none')}).after, best);
});
