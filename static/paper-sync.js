/* PAPER SYNC: one paper account, several devices.
   Each device keeps its own copy and saves it to the account. When two of them changed since they last agreed,
   the copies are joined trade by trade instead of one replacing the other: a trade taken on the Mac and one closed
   on the phone both stand. Pure functions, no DOM: tests/paper-sync.test.cjs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PAPER_SYNC = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const LIMIT = 500, list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []);
  const posKey = p => `${p.id}@${p.entry}@${p.openTime || 0}`, ordKey = o => `${o.id}@${o.symbol}@${o.placed || 0}`;
  const lot = t => `${t.id}@${t.entry}@${t.openTime || 0}`, fillKey = t => `${lot(t)}|${t.closeTime || 0}|${t.volume}`;
  const posSig = p => [p.volume, p.sl ?? null, p.tp ?? null, p.trail || 0], ordSig = o => [o.volume, o.price, o.sl ?? null, o.tp ?? null];
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b), sum = (a, f) => a.reduce((x, y) => x + (Number(f(y)) || 0), 0);

  /* The decisions in a copy: what is open, what waits, what has closed. Prices and best/worst marks move by themselves and are left out. */
  function sign(doc) {
    const d = doc || {}, t = list(d.trades), last = t[t.length - 1];
    return {p: Object.fromEntries(list(d.positions).map(p => [posKey(p), posSig(p)])), o: Object.fromEntries(list(d.orders).map(o => [ordKey(o), ordSig(o)])), n: t.length, last: last ? fillKey(last) : null, b: +(Number(d.balance) || 0).toFixed(2)};
  }
  const sameDecisions = (a, b) => !!a && !!b && eq(sorted(a), sorted(b));
  const sorted = s => ({p: Object.entries(s.p).sort(), o: Object.entries(s.o).sort(), n: s.n, last: s.last, b: s.b});

  /* base: sign() of the copy both devices last agreed on (null when unknown). inUse: this device is being used right now. */
  function merge(base, mine, theirs, inUse) {
    const M = mine || {}, T = theirs || {}, mt = list(M.trades), tt = list(T.trades);
    const pick = (doc, why) => ({doc, why, mineNew: !eq(sorted(sign(doc)), sorted(sign(T))), theirsNew: !eq(sorted(sign(doc)), sorted(sign(M)))});
    // A paper account that was reset or replaced no longer holds the last trade both knew: that choice stands, whole.
    if (base && base.last) {
      const has = L => L.some(t => fillKey(t) === base.last), m = has(mt), t = has(tt);
      if (!m || !t) return pick(m ? T : t ? M : inUse ? M : T, 'replaced');
    }
    const byLot = L => { const g = new Map(); L.forEach(t => { const k = lot(t); g.has(k) ? g.get(k).push(t) : g.set(k, [t]); }); return g; };
    const gm = byLot(mt), gt = byLot(tt), pm = new Map(list(M.positions).map(p => [posKey(p), p])), pt = new Map(list(T.positions).map(p => [posKey(p), p]));
    const ended = L => { const f = L.filter(t => t.final); return f.length ? Math.min(...f.map(t => t.closeTime || 0)) : null; };
    const trades = [], side = new Map();                                    // side: whose version of a position was kept
    // When theirs is full, fills older than its first one were counted there before they fell off the list.
    const floor = tt.length >= LIMIT ? Math.min(...tt.map(t => t.closeTime || 0)) : -Infinity;
    for (const k of new Set([...gt.keys(), ...gm.keys()])) {
      const a = gm.get(k) || [], b = gt.get(k) || [], ka = new Set(a.map(fillKey)), kb = new Set(b.map(fillKey));
      let keep;
      if (a.every(t => kb.has(fillKey(t)))) keep = 'T'; else if (b.every(t => ka.has(fillKey(t)))) keep = 'M';
      else { const ea = ended(a), eb = ended(b); keep = ea != null && (eb == null || ea <= eb) ? 'M' : eb != null ? 'T' : inUse ? 'M' : 'T'; }   // both closed it: the first close is the one that happened
      side.set(k, keep); trades.push(...(keep === 'M' ? a : b));
    }
    const positions = [];
    for (const k of new Set([...pt.keys(), ...pm.keys()])) {
      const a = pm.get(k), b = pt.get(k), kept = side.get(k), was = base && base.p ? base.p[k] : undefined;
      if (trades.some(t => t.final && lot(t) === k)) continue;               // closed on one of them
      if (a && b) {
        const am = was && !eq(posSig(a), was), bm = was && !eq(posSig(b), was);
        const p = kept && a.volume !== b.volume ? (kept === 'M' ? a : b) : am && !bm ? a : bm && !am ? b : inUse ? a : b;
        const hi = [a.mx, b.mx].filter(Number.isFinite), lo = [a.mn, b.mn].filter(Number.isFinite);
        positions.push(Object.assign({}, p, hi.length ? {mx: Math.max(...hi)} : {}, lo.length ? {mn: Math.min(...lo)} : {}));
      } else if (!was) positions.push(a || b);                                // new on one of them
    }
    const om = new Map(list(M.orders).map(o => [ordKey(o), o])), ot = new Map(list(T.orders).map(o => [ordKey(o), o])), orders = [];
    const filled = new Set([...positions, ...trades].map(p => p.fromOrder).filter(Boolean));
    for (const k of new Set([...ot.keys(), ...om.keys()])) {
      const a = om.get(k), b = ot.get(k), was = base && base.o ? base.o[k] : undefined;
      if (filled.has(k)) continue;
      if (a && b) orders.push(was && !eq(ordSig(a), was) && eq(ordSig(b), was) ? a : was && eq(ordSig(a), was) && !eq(ordSig(b), was) ? b : inUse ? a : b);
      else if (!was) orders.push(a || b);
    }
    // One waiting order that both devices filled is one trade: the first fill stands.
    const seen = new Map();
    positions.slice().sort((x, y) => (x.openTime || 0) - (y.openTime || 0)).forEach(p => { if (p.fromOrder) { if (seen.has(p.fromOrder)) seen.set(p, true); else seen.set(p.fromOrder, p); } });
    const open = positions.filter(p => seen.get(p) !== true);
    // Two new trades can carry the same number: the later one gets a fresh one.
    let seq = Math.max(1, Number(M.seq) || 1, Number(T.seq) || 1); const used = new Set();
    open.sort((x, y) => (x.openTime || 0) - (y.openTime || 0)).forEach((p, i) => { if (used.has(p.id)) open[i] = Object.assign({}, p, {id: seq++}); used.add(open[i].id); });
    orders.forEach((o, i) => { if (used.has(o.id)) orders[i] = Object.assign({}, o, {id: seq++}); used.add(orders[i].id); });
    trades.sort((x, y) => (x.closeTime || 0) - (y.closeTime || 0));
    // Money: their balance, plus what my kept fills add to it and minus what my version replaced.
    const inT = new Set(tt.map(fillKey)), inK = new Set(trades.map(fillKey));
    const add = trades.filter(t => !inT.has(fillKey(t)) && (t.closeTime || 0) >= floor), gone = tt.filter(t => !inK.has(fillKey(t))), delta = sum(add, t => t.pnl) - sum(gone, t => t.pnl);
    const count = (k, f) => (Number(T[k]) || 0) + add.filter(f).length - gone.filter(f).length;
    // A balance set by hand (to match a practice challenge, or put back) is no result of a trade: count on from the copy that was set last.
    const setAt = d => Number(d.balanceSet && d.balanceSet.t) || 0, mineSet = setAt(M) > setAt(T), money = () => {
      const has = new Set(mt.map(fillKey)), from = mt.length >= LIMIT ? Math.min(...mt.map(t => t.closeTime || 0)) : -Infinity;
      return (Number(M.balance) || 0) + sum(trades.filter(t => !has.has(fillKey(t)) && (t.closeTime || 0) >= from), t => t.pnl) - sum(mt.filter(t => !inK.has(fillKey(t))), t => t.pnl);
    };
    const doc = Object.assign({}, T, mineSet ? {balanceSet: M.balanceSet} : {}, {balance: +(mineSet ? money() : (Number(T.balance) || 0) + delta).toFixed(6), pnlToday: +((Number(T.pnlToday) || 0) + delta).toFixed(6), wins: count('wins', t => t.won), losses: count('losses', t => !t.won),
      bestTrade: Math.max(Number(T.bestTrade) || 0, Number(M.bestTrade) || 0), posStats: delta || add.length || gone.length ? (trades.length < LIMIT ? null : T.posStats || null) : T.posStats || null,
      trades: trades.slice(-LIMIT), positions: open, orders, seq, ticket: M.ticket || T.ticket});
    return pick(doc, 'merged');
  }

  /* Trade-tracking records (one per position): a closed one beats an open one, otherwise the one that saw more. */
  function mergeRecords(mine, theirs) {
    const out = Object.assign({}, theirs || {});
    for (const [k, a] of Object.entries(mine || {})) {
      const b = out[k]; if (!b || !a) { if (a) out[k] = a; continue; }
      const n = r => (r.events || []).length;
      out[k] = a.opened !== b.opened ? ((a.opened || 0) > (b.opened || 0) ? a : b) : !!a.closed !== !!b.closed ? (a.closed ? a : b) : n(a) >= n(b) ? a : b;
      if (out[k].opened === a.opened && a.opened === b.opened && Number.isFinite(a.peak_pnl) && Number.isFinite(b.peak_pnl)) out[k] = Object.assign({}, out[k], {peak_pnl: Math.max(a.peak_pnl, b.peak_pnl)});
    }
    return out;
  }
  return {sign, sameDecisions, merge, mergeRecords, posKey, ordKey, fillKey};
});
