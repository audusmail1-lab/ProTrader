// One paper account on a phone and a computer: nothing either of them did is lost, and no money is counted twice.
const test = require('node:test'), assert = require('node:assert/strict');
const P = require('../static/paper-sync.js');
const pos = (id, o) => Object.assign({ id, symbol: 'R_75', side: 'buy', volume: 0.1, entry: 100 + id, sl: 90, tp: 130, openTime: 1000 * id, trail: 0, mx: 101 + id, mn: 99 + id }, o);
const ord = (id, o) => Object.assign({ id, symbol: 'R_75', side: 'buy', orderType: 'limit', volume: 0.1, price: 95, sl: 90, tp: 110, placed: 500 * id }, o);
const fill = (p, pnl, o) => Object.assign({ id: p.id, sym: p.symbol, entry: p.entry, openTime: p.openTime, volume: p.volume, pnl, won: pnl >= 0, closeTime: 9000 + p.id, final: true }, o);
const doc = o => Object.assign({ balance: 10000, pnlToday: 0, wins: 0, losses: 0, bestTrade: 0, posStats: null, trades: [], positions: [], orders: [], seq: 10, ticket: { volume: 0.1 } }, o);
const after = (d, ...f) => doc(Object.assign({}, d, { trades: d.trades.concat(f), balance: d.balance + f.reduce((a, t) => a + t.pnl, 0), wins: d.wins + f.filter(t => t.won).length, losses: d.losses + f.filter(t => !t.won).length, positions: d.positions.filter(p => !f.some(t => t.final && t.id === p.id && t.entry === p.entry)) }));
const money = (base, d) => assert.equal(d.balance, +(10000 + d.trades.reduce((a, t) => a + t.pnl, 0)).toFixed(6));
const ids = d => d.positions.map(p => p.id).sort();

test('the reported case: one device closed the trade and placed an order, the other only watched', () => {
  const a = doc({ positions: [pos(1)] }), base = P.sign(a), watching = doc({ positions: [pos(1, { mx: 109 })] });
  const acted = after(a, fill(pos(1), -7.67)); acted.orders = [ord(4)];
  for (const inUse of [true, false]) {
    const r = P.merge(base, watching, acted, inUse);
    assert.deepEqual([r.doc.positions.length, r.doc.orders.length, r.doc.trades.length, r.doc.balance], [0, 1, 1, 9992.33]);
    assert.equal(r.mineNew, false); assert.equal(r.theirsNew, true);
    const back = P.merge(base, acted, watching, inUse);
    assert.deepEqual([back.doc.positions.length, back.doc.orders.length, back.doc.trades.length, back.doc.balance], [0, 1, 1, 9992.33]);
    assert.equal(back.mineNew, true);
  }
});
test('both acted: a new trade here and a close there both stand', () => {
  const a = doc({ positions: [pos(1), pos(2)] }), base = P.sign(a);
  const mine = doc({ positions: [pos(1), pos(2), pos(10, { openTime: 20000 })], seq: 11 }), theirs = after(a, fill(pos(2), 12.5));
  const r = P.merge(base, mine, theirs, true); assert.deepEqual(ids(r.doc), [1, 10]); assert.equal(r.doc.trades.length, 1); money(a, r.doc); assert.equal(r.doc.wins, 1);
});
test('the same trade closed on both is one result, the first one', () => {
  const a = doc({ positions: [pos(1)] }), base = P.sign(a);
  const m = after(a, fill(pos(1), -10, { closeTime: 9002 })), t = after(a, fill(pos(1), -11, { closeTime: 9001 }));
  for (const [x, y] of [[m, t], [t, m]]) { const r = P.merge(base, x, y, true); assert.equal(r.doc.trades.length, 1); assert.equal(r.doc.trades[0].pnl, -11); assert.equal(r.doc.balance, 9989); }
});
test('half closed here, stop moved there', () => {
  const a = doc({ positions: [pos(1)] }), base = P.sign(a);
  const half = doc({ balance: 10005, trades: [fill(pos(1, { volume: 0.05 }), 5, { final: false })], positions: [pos(1, { volume: 0.05 })] }), moved = doc({ positions: [pos(1, { sl: 101 })] });
  const r = P.merge(base, half, moved, false); assert.equal(r.doc.positions[0].volume, 0.05); assert.equal(r.doc.balance, 10005);
  assert.equal(P.merge(base, doc({ positions: [pos(1)] }), moved, true).doc.positions[0].sl, 101, 'a stop moved on the other device is kept even when this one is in use');
});
test('a cancelled order stays cancelled, a new one is kept', () => {
  const a = doc({ orders: [ord(1), ord(2)] }), base = P.sign(a);
  const r = P.merge(base, doc({ orders: [ord(1), ord(2), ord(3)] }), doc({ orders: [ord(1)] }), true); assert.deepEqual(r.doc.orders.map(o => o.id), [1, 3]);
});
test('one waiting order filled by both devices is one trade', () => {
  const a = doc({ orders: [ord(5)] }), base = P.sign(a), from = P.ordKey(ord(5));
  const m = doc({ positions: [pos(6, { fromOrder: from, openTime: 7000 })] }), t = doc({ positions: [pos(6, { fromOrder: from, openTime: 6500, entry: 94.9 })] });
  const r = P.merge(base, m, t, true); assert.equal(r.doc.positions.length, 1); assert.equal(r.doc.positions[0].openTime, 6500); assert.equal(r.doc.orders.length, 0);
});
test('two new trades with the same number both stay, with their own numbers', () => {
  const base = P.sign(doc({}));
  const r = P.merge(base, doc({ positions: [pos(3, { openTime: 1 })], seq: 4 }), doc({ positions: [pos(3, { openTime: 2, entry: 55 })], seq: 4 }), true);
  assert.equal(r.doc.positions.length, 2); assert.notEqual(r.doc.positions[0].id, r.doc.positions[1].id); assert.ok(r.doc.seq > Math.max(...r.doc.positions.map(p => p.id)));
});
test('an empty copy never wipes a real one, and a reset is respected', () => {
  const full = after(doc({ positions: [pos(1)] }), fill(pos(1), 20));
  for (const [m, t] of [[doc({}), full], [full, doc({})]]) assert.equal(P.merge(null, m, t, true).doc.trades.length, 1);
  assert.equal(P.merge(P.sign(full), full, doc({}), false).doc.trades.length, 0); assert.equal(P.merge(P.sign(full), full, doc({}), true).why, 'replaced');
  assert.equal(P.merge(P.sign(full), doc({}), full, false).doc.trades.length, 0, 'a reset made here is sent, not undone');
});
test('price marks are not decisions', () => {
  assert.ok(P.sameDecisions(P.sign(doc({ positions: [pos(1)] })), P.sign(doc({ positions: [pos(1, { mx: 500, mn: 1 })] }))));
  assert.ok(!P.sameDecisions(P.sign(doc({ positions: [pos(1)] })), P.sign(doc({ positions: [pos(1, { sl: 91 })] }))));
});
test('long histories: a full list never double counts', () => {
  const many = Array.from({ length: 500 }, (_, i) => fill(pos(i + 1), 1, { closeTime: i + 10 })), t = doc({ trades: many, balance: 10700 });   // 200 older ones already fell off
  const m = doc({ trades: many.slice(0, 499), balance: 10699 }); m.trades = [fill(pos(900), 1, { closeTime: 1 })].concat(m.trades);
  assert.equal(P.merge(P.sign(doc({ trades: many.slice(0, 499) })), m, t, true).doc.balance, 10700);
});
test('a balance set by hand on one device stands, and what the other did meanwhile is counted on it', () => {
  const a = doc({ positions: [pos(1)] }), base = P.sign(a), set = { t: 5000, to: 100000, own: 10000 };
  const mine = Object.assign(doc({ positions: [pos(1)] }), { balance: 100000, balanceSet: set }), theirs = after(a, fill(pos(1), -50));
  for (const [x, y] of [[mine, theirs], [theirs, mine]]) for (const inUse of [true, false]) {
    const d = P.merge(base, x, y, inUse).doc;
    assert.deepEqual([d.balance, d.trades.length, d.balanceSet], [99950, 1, set]);
    const again = P.merge(P.sign(d), d, d, true); assert.ok(!again.mineNew && !again.theirsNew);
  }
  // set on both: the later one stands, and is not added to the first
  const later = Object.assign({}, mine, { balance: 50000, balanceSet: { t: 6000, to: 50000, own: 10000 } });
  for (const [x, y] of [[mine, later], [later, mine]]) assert.deepEqual([P.merge(base, x, y, true).doc.balance, P.merge(base, x, y, true).doc.balanceSet.t], [50000, 6000]);
  // the same trade closed on both: the close that stands is the one that counts, once
  const p = pos(1), first = Object.assign(after(mine, fill(p, -20, { closeTime: 7000 })), { balance: 99980 }), second = after(a, fill(p, -35, { closeTime: 8000 }));
  for (const [x, y] of [[first, second], [second, first]]) assert.equal(P.merge(base, x, y, true).doc.balance, 99980);
  const lateMine = Object.assign(after(mine, fill(p, -35, { closeTime: 8000 })), { balance: 99965 }), earlyTheirs = after(a, fill(p, -20, { closeTime: 7000 }));
  for (const [x, y] of [[lateMine, earlyTheirs], [earlyTheirs, lateMine]]) assert.equal(P.merge(base, x, y, true).doc.balance, 99980);
});
test('random histories on two devices always agree afterwards, whichever saves first', () => {
  let s = 7; const rnd = n => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let run = 0; run < 400; run++) {
    let id = 1, clock = 1000; const start = doc({ positions: Array.from({ length: rnd(4) }, () => pos(id++, { openTime: clock++ })), orders: Array.from({ length: rnd(3) }, () => ord(id++, { placed: clock++ })) }); start.seq = id;
    const act = d => { d = JSON.parse(JSON.stringify(d)); for (let k = rnd(4); k > 0; k--) { const w = rnd(4), c = ++clock;
      if (w === 0) d.positions.push(pos(d.seq++, { openTime: c, entry: 100 + rnd(50) })); else if (w === 1) d.orders.push(ord(d.seq++, { placed: c }));
      else if (w === 2 && d.positions.length) { const p = d.positions.splice(rnd(d.positions.length), 1)[0], g = rnd(40) - 20; d.trades.push(fill(p, g, { closeTime: c })); d.balance += g; g >= 0 ? d.wins++ : d.losses++; }
      else if (d.orders.length) d.orders.splice(rnd(d.orders.length), 1); } return d; };
    const base = P.sign(start), a = act(start), b = act(start), x = P.merge(base, a, b, true).doc, y = P.merge(base, b, a, false).doc;
    money(start, x); money(start, y); assert.equal(x.balance, y.balance); assert.equal(x.wins + x.losses, x.trades.length);
    assert.deepEqual(x.trades.map(P.fillKey), y.trades.map(P.fillKey)); assert.equal(x.positions.length, y.positions.length); assert.equal(x.orders.length, y.orders.length);
    assert.equal(new Set(x.positions.concat(x.orders).map(p => p.id)).size, x.positions.length + x.orders.length);
    const again = P.merge(P.sign(x), x, x, true); assert.ok(!again.mineNew && !again.theirsNew);
    // the same two histories, with the balance also set by hand on one of them half-way
    const to = 1000 * (1 + rnd(100)), c = act(Object.assign(JSON.parse(JSON.stringify(a)), { balance: to, balanceSet: { t: ++clock, to, own: 1 } }));
    const u = P.merge(base, c, b, true).doc, w = P.merge(base, b, c, false).doc, inA = new Set(a.trades.map(P.fillKey)), sinceSet = c.trades.filter(t => !inA.has(P.fillKey(t)));
    assert.equal(u.balance, w.balance); assert.equal(u.balanceSet.to, to);
    if (!b.trades.length) assert.equal(u.balance, to + sinceSet.reduce((n, t) => n + t.pnl, 0));
  }
});
test('tracking records: a closed one wins, the better mark is kept', () => {
  const r = P.mergeRecords({ 'paper:1': { opened: 1, closed: 5, events: [1], peak_pnl: 3 }, 'paper:2': { opened: 2, events: [1] } }, { 'paper:1': { opened: 1, closed: null, events: [1, 2], peak_pnl: 9 }, 'paper:3': { opened: 3, events: [] } });
  assert.equal(r['paper:1'].closed, 5); assert.equal(r['paper:1'].peak_pnl, 9); assert.deepEqual(Object.keys(r).sort(), ['paper:1', 'paper:2', 'paper:3']);
});
