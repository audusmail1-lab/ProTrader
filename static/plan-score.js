/* PLAN SCORE (window.PLAN_SCORE): how good is a finished playbook setup? Pure maths, no page and no network, so tests can run it.
   One market and one timeframe only, because that is all the evidence covers: Bitcoin on 1-minute candles. 42 clues known at the
   close that finished the setup (recent moves, how busy the market is, where price sits in its range, the bigger trends, the
   candle itself) go through 240 small decision trees. The answer is the average result to expect, in R, before the spread.
   How it was chosen and tested: research/playbook_score/README.md. It is an average over hundreds of trades, never a promise about one. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PLAN_SCORE = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const NEED = 3000, KEEP = 5000;      // one-minute candles: under NEED the slow clues are not settled yet
  const bytes = s => typeof Buffer !== 'undefined' && Buffer.from ? new Uint8Array(Buffer.from(s, 'base64')) : Uint8Array.from(atob(s), c => c.charCodeAt(0));
  function load(j) {
    const b = bytes(j.trees), v = new DataView(b.buffer, b.byteOffset, b.byteLength), T = []; let p = 0;
    while (p < b.length) {
      const n = b[p++], t = {f: new Uint8Array(n), c: new Float64Array(n), a: new Int8Array(n), b: new Int8Array(n), v: new Float64Array(n + 1)};
      for (let i = 0; i < n; i++, p += 4) { t.f[i] = b[p]; t.c[i] = j.cuts[b[p]][b[p + 1]]; t.a[i] = v.getInt8(p + 2); t.b[i] = v.getInt8(p + 3); }
      for (let i = 0; i <= n; i++, p += 2) t.v[i] = v.getInt16(p, true) * j.scale;
      T.push(t);
    }
    return {v: j.v, clues: j.clues, trees: T, seeds: j.seeds, line: j.line};
  }
  function answer(m, x) {
    let s = 0;
    for (const t of m.trees) { let i = 0; do { i = x[t.f[i]] <= t.c[i] ? t.a[i] : t.b[i]; } while (i > 0); s += t.v[-i - 1]; }
    return s / m.seeds;
  }
  /* B: closed 1-minute candles, oldest first, the last one is the candle that finished the setup.
     s: {dir, stop, atr, age, room, last, at, mit, h15, h1, h4, h1d}; the h's are the bigger trends, 1 up, -1 down, 0 not known. */
  function clues(B, s) {
    const n = B.length, m = n - 1, d = s.dir, z = B[m], c = z.close, lc = new Float64Array(n), ab = new Float64Array(n);
    for (let i = 0; i < n; i++) { lc[i] = Math.log(B[i].close); ab[i] = i && B[i].time - B[i - 1].time <= 1800 ? Math.abs(lc[i] - lc[i - 1]) : 0; }
    const ema = (x, k, from) => { const a = 2 / (k + 1); let y = from; for (let i = 0; i < n; i++) y += a * (x[i] - y); return y; };
    let warm = 0; const w0 = Math.min(500, n); for (let i = 1; i < w0; i++) warm += ab[i]; warm /= Math.max(1, w0 - 1);
    const v = {}; [15, 60, 1440].forEach(k => { v[k] = ema(ab, k, warm) + 1e-7; }); const V = v[1440], o = {}, back = k => lc[Math.max(0, m - k)];
    [1, 3, 5, 15, 60, 240, 1440].forEach(k => { o['r' + k] = d * (lc[m] - back(k)) / (V * Math.sqrt(k)); });
    o.v15_60 = Math.log(v[15] / v[60]); o.v15_1440 = Math.log(v[15] / V); o.v60_1440 = Math.log(v[60] / V);
    [60, 240, 1440].forEach(k => {
      let hi = -Infinity, lo = Infinity; for (let i = Math.max(0, m - k + 1); i <= m; i++) { if (B[i].high > hi) hi = B[i].high; if (B[i].low < lo) lo = B[i].low; }
      const r = hi - lo + 1e-12; o['pos' + k] = d > 0 ? (c - lo) / r : (hi - c) / r; o['w' + k] = Math.log((hi - lo) / c / (V * Math.sqrt(k))); o['e' + k] = d * (lc[m] - ema(lc, k, lc[0])) / (V * Math.sqrt(k));
    });
    [10, 30, 120].forEach(k => { let q = 0; for (let i = Math.max(1, m - k + 1); i <= m; i++) q += Math.abs(lc[i] - lc[i - 1]); o['eff' + k] = d * (lc[m] - back(k)) / (q + 1e-9); });
    const risk = Math.abs(c - s.stop); o.risk_v = Math.log(risk / c / V); o.risk_a = Math.log(risk / s.atr); o.hour = (s.at % 86400) / 3600; o.dow = (Math.floor(s.at / 86400) + 3) % 7;
    const day = Math.floor(z.time / 86400); let i = m; while (i > 0 && Math.floor(B[i - 1].time / 86400) === day) i--; o.dopen = d * (lc[m] - Math.log(B[i].open)) / (V * 38);
    let hi = -Infinity, lo = Infinity; const prev = i > 0 ? Math.floor(B[i - 1].time / 86400) : day; for (let j = i > 0 ? i - 1 : m; j >= 0 && Math.floor(B[j].time / 86400) === prev; j--) { if (B[j].high > hi) hi = B[j].high; if (B[j].low < lo) lo = B[j].low; }
    o.pdh = d * (Math.log(hi) - lc[m]) / (V * 38); o.pdl = d * (Math.log(lo) - lc[m]) / (V * 38);
    const rg = Math.max(1e-12, z.high - z.low); o.age = s.age; o.room = s.room; o.ext = d * (s.last - c) / s.atr; o.leg = Math.abs(s.last - s.stop) / s.atr; o.body = d * (c - z.open) / s.atr;
    o.wick = (d > 0 ? Math.min(z.open, c) - z.low : z.high - Math.max(z.open, c)) / rg; o.rng = rg / s.atr; o.h15 = s.h15 * d; o.h1 = s.h1 * d; o.h4 = s.h4 * d; o.h1d = s.h1d * d; o.mit = s.mit ? 1 : 0; o.side = d;
    return o;
  }
  /* null while it cannot say. Otherwise the expected average before the spread, and what a setup has to beat after it. */
  function score(model, B, s) {
    if (!model || !B || B.length < NEED || !(s.atr > 0) || !(Math.abs(B[B.length - 1].close - s.stop) > 0)) return null;
    const o = clues(B, s), x = model.clues.map(k => Math.fround(o[k])); if (x.some(q => Number.isNaN(q))) return null;
    return {value: answer(model, x), line: model.line};
  }
  return {NEED, KEEP, load, answer, clues, score};
});
