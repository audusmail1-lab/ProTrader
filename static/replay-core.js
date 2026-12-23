/* Trade replay: the sums behind the trade review's chart, with no screen code (window.REPLAYCORE).
   A trade is rebuilt from the finest real prices there are (ticks for short trades, one-minute
   candles for longer ones), so an entry sits at its own minute inside a candle and a candle that is
   still forming shows only what had happened by then. Nothing is invented: what the prices cannot
   tell is null.

   base: [{t, o, h, l, c}] in time order; t in seconds. `span` is the seconds one row covers (0 = a tick).
   trade: {side, entry, exit, openTime, closeTime (ms), sl0, tp0, r, reason, mx, mn, tracked}; mx and mn
   are exact only when the app watched the trade while it was open (tracked). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.REPLAYCORE = api;
}(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';
  const TFS = [5, 15, 30, 60, 300, 900, 3600, 14400, 86400];
  const NAME = {5: '5s', 15: '15s', 30: '30s', 60: '1m', 300: '5m', 900: '15m', 3600: '1h', 14400: '4h', 86400: '1D'};
  const sign = p => p.side === 'buy' ? 1 : -1;
  const risk = p => p.sl0 != null && Math.abs(p.entry - p.sl0) > 0 ? Math.abs(p.entry - p.sl0) : null;

  /* The timeframes worth offering for a trade held this long, and the one that shows it best. */
  function frames(p, narrow) {
    const held = Math.max(1, (p.closeTime - p.openTime) / 1000), n = tf => held / tf, max = narrow ? 45 : 90;
    const all = TFS.filter(tf => tf > 5 || held < 90);
    const pick = all.find(tf => n(tf) <= max) || 86400;
    let i = all.indexOf(pick), lo = i, hi = i;
    while (lo > 0 && n(all[lo - 1]) <= 260 && i - lo < 2) lo--;
    while (hi < all.length - 1 && hi - lo < 3) hi++;
    while (lo > 0 && hi - lo < 3 && n(all[lo - 1]) <= 260) lo--;
    return {list: all.slice(lo, hi + 1), pick};
  }
  /* What to load to draw one timeframe: room before the entry, room after the exit, finest prices that fit. */
  function need(p, tf, now, narrow) {
    const open = Math.floor(p.openTime / 1000), close = Math.ceil(p.closeTime / 1000), n = (close - open) / tf, fit = (lo, hi) => Math.round(Math.max(lo, Math.min(hi, n * 0.9))) * tf;
    const before = narrow ? fit(14, 26) : fit(22, 45), after = narrow ? fit(10, 20) : fit(16, 40);
    const start = Math.floor((open - before) / tf) * tf, end = Math.min(Math.floor(now / 1000), Math.ceil((close + after) / tf) * tf), secs = end - start;
    const base = tf < 60 || secs <= 4500 ? 0 : [60, 300, 900, 3600].find(g => g <= tf && secs / g <= 4000) || tf;
    return {start, end, base, tf};
  }

  /* How long to look on after the exit: as long as the trade lasted, at least an hour, at most eight. */
  function later(p, now) {
    const close = Math.floor(p.closeTime / 1000), h = Math.max(1, Math.min(8, Math.ceil((p.closeTime - p.openTime) / 36e5)));
    return {start: close - close % 60, end: Math.min(Math.floor(now / 1000), close + h * 3600), base: h > 5 ? 300 : 60};
  }

  const bucket = (t, tf) => Math.floor(t / tf) * tf;
  /* Candles of `tf` from the first `n` base rows. The last one is whatever had formed by then. */
  function bars(base, tf, n) {
    const out = []; let b = null;
    for (let i = 0, m = n == null ? base.length : Math.min(n, base.length); i < m; i++) {
      const x = base[i], t = bucket(x.t, tf);
      if (!b || b.time !== t) out.push(b = {time: t, open: x.o, high: x.h, low: x.l, close: x.c});
      else { b.high = Math.max(b.high, x.h); b.low = Math.min(b.low, x.l); b.close = x.c; }
    }
    return out;
  }
  /* How many base rows had finished by `ms`: the replay's position for a moment in time. */
  function at(base, ms, span) {
    let lo = 0, hi = base.length; const t = ms / 1000;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (base[mid].t + (span || 0) <= t) lo = mid + 1; else hi = mid; }
    return lo;
  }
  /* Where inside its candle a moment sits: 0 at the left edge, 1 at the right. */
  const place = (ms, tf) => { const t = ms / 1000, b = bucket(t, tf); return {time: b, frac: (t - b) / tf}; };

  /* The best and worst prices the trade saw. Rows that also hold prices from before the entry or after
     the exit are left out, because they cannot be split; the fills themselves always count. */
  function range(base, p, span) {
    const a = p.openTime / 1000, b = p.closeTime / 1000;
    if (p.tracked && Number.isFinite(p.mx) && Number.isFinite(p.mn)) return {hi: Math.max(p.mx, p.entry, p.exit), lo: Math.min(p.mn, p.entry, p.exit), exact: true};
    let hi = Math.max(p.entry, p.exit), lo = Math.min(p.entry, p.exit), n = 0;
    for (const x of base) { if (x.t < a) continue; if (x.t + (span || 0) > b) break; hi = Math.max(hi, x.h); lo = Math.min(lo, x.l); n++; }
    return {hi, lo, exact: !span && n > 0};
  }
  function excursion(base, p, span) {
    const d = risk(p); if (!d) return {mfe: null, mae: null, exact: false};
    const g = range(base, p, span), s = sign(p);
    return {mfe: Math.max(0, (s > 0 ? g.hi - p.entry : p.entry - g.lo) / d), mae: Math.min(0, (s > 0 ? g.lo - p.entry : p.entry - g.hi) / d), exact: g.exact};
  }
  /* When the best and worst prices came, for the marks on the chart. */
  function peaks(base, p, span) {
    const a = p.openTime / 1000, b = p.closeTime / 1000, s = sign(p); let best = null, worst = null;
    for (const x of base) {
      if (x.t < a) continue; if (x.t + (span || 0) > b) break;
      const g = s > 0 ? x.h : x.l, w = s > 0 ? x.l : x.h;
      if (!best || (g - best.price) * s > 0) best = {t: (x.t + (span || 0) / 2) * 1000, price: g};
      if (!worst || (w - worst.price) * s < 0) worst = {t: (x.t + (span || 0) / 2) * 1000, price: w};
    }
    return {best, worst};
  }
  /* The result in R: from the money when the risk was known, from the prices when only the stop was. */
  const rOf = p => p.r != null ? p.r : risk(p) ? (p.exit - p.entry) * sign(p) / risk(p) : null;
  /* After the exit: did price go on to the target or the stop, and which came first? */
  function after(base, p, span) {
    const s = sign(p), b = p.closeTime / 1000, tol = Math.abs(p.entry - (p.sl0 ?? p.exit)) * 0.02 || 0;
    const near = v => v != null && Math.abs(p.exit - v) <= tol;
    const out = {tp: null, sl: null, best: 0, until: null, tie: false, atStop: near(p.sl0) || p.reason === 'Stop loss', atTarget: near(p.tp0) || p.reason === 'Take profit'};
    for (const x of base) {
      if (x.t < b) continue;
      out.until = (x.t + (span || 0) - b) * 1000;
      out.best = Math.max(out.best, s > 0 ? x.h - p.exit : p.exit - x.l);
      const tp = p.tp0 != null && (s > 0 ? x.h >= p.tp0 : x.l <= p.tp0), sl = p.sl0 != null && (s > 0 ? x.l <= p.sl0 : x.h >= p.sl0);
      if (tp && sl && out.tp == null && out.sl == null && span) out.tie = true;      // both inside one candle: the order is unknown
      if (tp && out.tp == null) out.tp = Math.max(0, (x.t - b) * 1000);
      if (sl && out.sl == null) out.sl = Math.max(0, (x.t - b) * 1000);
    }
    return out;
  }
  const dur = ms => { const m = Math.round(ms / 60000); if (ms < 90000) return m <= 1 ? 'a minute' : '90 seconds'; if (Math.abs(m - 60) < 2) return 'hour'; if (m < 90) return m + ' minutes'; const h = Math.floor(m / 60), r = m % 60; if (h < 36) return r < 2 ? h + ' hours' : h + 'h ' + r + 'm'; return Math.round(h / 24) + ' days'; };
  const R = v => (Math.abs(v) < 0.005 ? 0 : Math.abs(v)).toFixed(2).replace(/0$/, '') + 'R';
  /* One or two plain sentences on what happened. Facts only, never a verdict on the trader. */
  function story(p, ex, af) {
    const out = [], d = risk(p), r = rOf(p);
    if (d && ex.mfe != null && r != null) {
      if (r > 0.05) out.push(ex.mfe - r < 0.12 ? `You took ${R(r)}, nearly all this trade offered.` : `You took ${R(r)} of the ${R(ex.mfe)} this trade offered.`);
      else if (ex.mfe >= 0.5) out.push(`It was ${R(ex.mfe)} in your favour before it turned.`);
      else if (r < -0.05) out.push(ex.mfe < 0.1 ? 'It hardly moved your way.' : `The best it offered was ${R(ex.mfe)}.`);
    } else if (!d) out.push(p.stopUnknown ? 'cTrader did not record a stop at entry here, so this trade cannot be measured in R.' : 'There was no stop at entry, so this trade cannot be measured in R.');
    if (!af || af.until == null || af.until < 60000) return out;
    const tpFirst = af.tp != null && (af.sl == null || af.tp < af.sl), slFirst = af.sl != null && (af.tp == null || af.sl < af.tp);
    const had = d && ex.mfe != null && p.tp0 != null && ex.mfe >= Math.abs(p.tp0 - p.entry) / d - 1e-9 && !af.atTarget;      // it had been there while the trade was open
    if (af.tie || had) return out;
    if (af.atStop) { if (af.tp != null) out.push(`Price reached your target ${dur(af.tp)} after your stop was hit.`); else if (p.tp0 != null) out.push(`Price did not come back to your target in the next ${dur(af.until)}.`); }
    else if (af.atTarget) { if (d && af.best / d >= 0.3) out.push(`Price went another ${R(af.best / d)} your way after the target.`); }
    else if (tpFirst) out.push(`Price reached your target ${dur(af.tp)} after you closed.`);
    else if (slFirst) out.push(`Closing helped: your stop would have been hit ${dur(af.sl)} later.`);
    else if (p.tp0 != null && p.sl0 != null) out.push(`In the next ${dur(af.until)}, price reached neither your stop nor your target.`);
    return out;
  }
  /* R at a moment of the replay. Before the entry there is none; from the exit on it is the real result. */
  function live(p, base, n, span) {
    const x = base[n - 1]; if (!x) return {phase: 'before', r: null, move: null};
    const t = (x.t + (span || 0)) * 1000, d = risk(p);
    if (t < p.openTime) return {phase: 'before', r: null, move: null};
    if (t >= p.closeTime) return {phase: 'after', r: rOf(p), move: (p.exit - p.entry) * sign(p)};
    const m = (x.c - p.entry) * sign(p); return {phase: 'in', r: d ? m / d : null, move: m};
  }
  /* How far a fill sits outside the chart's own prices at that minute: broker and chart can differ. */
  function gap(base, p, span) {
    const t = p.openTime / 1000; let hi = -Infinity, lo = Infinity;
    for (const x of base) { if (x.t + (span || 0) < t - 2 - (span ? 0 : 5)) continue; if (x.t > t + 2 + (span ? 0 : 5)) break; hi = Math.max(hi, x.h); lo = Math.min(lo, x.l); }
    if (hi === -Infinity) return null;
    return p.entry > hi ? p.entry - hi : p.entry < lo ? p.entry - lo : 0;
  }
  return {TFS, NAME, frames, need, later, bucket, bars, at, place, range, excursion, peaks, rOf, after, story, live, gap, risk, dur};
}));
