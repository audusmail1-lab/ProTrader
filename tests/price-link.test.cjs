// The price connection (LINK in protrader_mobile.html): never fifteen refusals in a row, back quickly, and a blink is not announced.
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'protrader_mobile.html'), 'utf8');
const src = html.slice(html.indexOf('const LINK = {'), html.indexOf('/* Request/reply on the shared Deriv socket.'));
const T0 = Date.UTC(2026, 11, 25, 10);

function setup(saved = {}) {
  let now = T0, seq = 0; const jobs = new Map(), on = {}, store = {...saved}, calls = [];
  const c = {
    Math: Object.assign(Object.create(Math), {random: () => 0}), JSON, Object, String, WebSocket: {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3}, S: {wsConnected: false}, otInfo: {}, ws: null,
    Date: class extends Date { static now() { return now; } }, document: {hidden: false, addEventListener: (k, f) => (on[k] = f)}, window: {addEventListener: (k, f) => (on[k] = f)},
    localStorage: {getItem: k => store[k] ?? null, setItem: (k, v) => (store[k] = v)}, updateFeedBadge() {}, renderChartStatusBanner() {},
    setTimeout: (f, ms) => { jobs.set(++seq, {at: now + ms, f}); return seq; }, clearTimeout: i => jobs.delete(i), setInterval: (f, ms) => { jobs.set(++seq, {at: now + ms, f, every: ms}); return seq; },
  };
  c.connectWS = () => { calls.push(now - T0); c.ws = sock(0); c.LINK.askedAt = now; };
  const sock = state => ({readyState: state, sent: [], send(m) { this.sent.push(m); }, close() { this.readyState = 2; }, onclose(e) { c.S.wsConnected = false; c.LINK.down(e); }});
  vm.createContext(c); vm.runInContext(src + ';globalThis.LINK = LINK', c);
  const advance = ms => { const end = now + ms; for (;;) { const n = [...jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!n) break; now = Math.max(now, n[1].at); if (n[1].every) n[1].at += n[1].every; else jobs.delete(n[0]); n[1].f(); } now = end; };
  const open = () => { c.ws = sock(1); c.S.wsConnected = true; c.LINK.up(); return c.ws; };
  const fail = () => { c.ws.readyState = 3; c.ws.onclose({code: 1006}); };
  return {c, L: c.LINK, on, store, calls, advance, open, fail, pings: w => w.sent.filter(m => /ping/.test(m)).length};
}
const shut = {error: {code: 'MarketIsClosed'}, msg_type: 'tick'};

test('forty-one shut markets: a ping goes out often enough that Deriv never counts fifteen refusals in a row', () => {
  const {L, open, pings} = setup(), w = open(); let run = 0, worst = 0, seen = 0;
  for (let i = 0; i < 41; i++) { L.heard(shut); run++; worst = Math.max(worst, run); if (pings(w) > seen) { seen = pings(w); run = 0; } if (i % 4 === 0) L.heard({msg_type: 'tick', tick: {}}); }
  assert.ok(worst <= 8, `${worst} refusals between two pings`); assert.ok(pings(w) >= 5);
});

test('shut markets are remembered until they open, so the next visit does not ask for them', () => {
  const a = setup(); a.open(); Object.assign(a.c.otInfo, {frxXAUUSD: {closedMsg: 'shut', reopen: '2026-12-28 00:00:00', reopenAt: T0 + 3 * 864e5}, OTC_DJI: {closedMsg: 'shut', reopenAt: null}, R_50: {}});
  a.L.heard(shut); a.advance(1000);
  const b = setup(a.store); b.L.start();
  assert.deepEqual(Object.keys(b.c.otInfo), ['frxXAUUSD']); assert.equal(b.c.otInfo.frxXAUUSD.reopenAt, T0 + 3 * 864e5);
  const late = setup({'protrader.shut.v1': JSON.stringify({frxXAUUSD: [T0 - 1, '', 'shut']})}); late.L.start(); assert.deepEqual(Object.keys(late.c.otInfo), [], 'an opening time that has passed is not used');
});

test('a drop after a good spell is tried again at once; without internet the tries slow down to every ten seconds', () => {
  const {calls, advance, open, fail} = setup(); open(); advance(60000); const t = 60000; fail(); advance(200); assert.deepEqual(calls, [t + 150]);
  for (let i = 0; i < 9; i++) { fail(); advance(10000); }
  const gaps = calls.slice(1).map((x, i) => x - calls[i]); assert.ok(Math.max(...gaps) <= 20000); assert.ok(calls.length >= 9);
});

test('a line that opens and is cut straight away is not hammered', () => {
  const {calls, advance, open, fail} = setup();
  for (let i = 0; i < 30; i++) { open(); advance(500); fail(); advance(12000); }
  const inFirst = calls.filter(x => x < 60000).length; assert.ok(inFirst <= 8, `${inFirst} calls in the first minute`);
});

test('back on the screen or back online: no waiting out the old delay', () => {
  const {L, on, c, calls, advance, open, fail} = setup(); L.start(); open(); advance(60000); c.document.hidden = true; fail();
  for (let i = 0; i < 8; i++) { advance(9000); if (c.ws.readyState === 0) fail(); }
  c.ws.readyState = 3; const n = calls.length; c.document.hidden = false; on.visibilitychange(); assert.equal(calls.length, n + 1);
  c.ws.readyState = 3; on.online(); assert.equal(calls.length, n + 2);
});

test('open but silent: asked once, then replaced; an answer keeps it', () => {
  const {L, c, calls, advance, open, pings} = setup(); L.start(); const w = open(); advance(9500); assert.equal(pings(w), 1); L.heard({msg_type: 'ping'}); advance(4000); assert.equal(calls.length, 0); assert.equal(c.ws, w);
  advance(14000); assert.equal(calls.length, 1, 'no answer: replaced'); assert.notEqual(c.ws, w);
});

test('the message waits five seconds, counted from when someone is looking', () => {
  const {L, c, advance, open, fail, on} = setup(); L.start(); open(); advance(2000); fail(); advance(3000); assert.ok(L.late() < L.LATE); advance(3000); assert.ok(L.late() > L.LATE);
  c.document.hidden = false; on.visibilitychange(); assert.equal(L.late(), 0); open(); assert.equal(L.late(), 0);
  assert.match(html, /LINK\.late\(\) > LINK\.LATE/);
});
