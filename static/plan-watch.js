/* PLAN WATCH: follows a written plan on the candles and ticks each check when it happens.
   Reads closed candles only, one after the other, so nothing here ever knows the future. It locks onto one setup at a
   time: every check is about the same break (or sweep), the same block, the same gap. When that setup fails the ticks
   come off with the reason. Pure functions, no DOM, no orders: tests/plan-watch.test.cjs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PLAN_WATCH = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const SWING = 5, MINOR = 3, MAX_AGE = 200, EQUAL_LOOKBACK = 180, SWEEP_RECLAIM_BARS = 3, SWEEP_MAX_ATR = 1.8, RETEST_LOOKBACK = 5, RETEST_MAX_ATR = 1.25, TF = {'1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '1d': 86400, '1w': 604800};
  const num = v => Number.isFinite(+v) ? +v : null;

  /* ── a rule in plain words → what to look for ── */
  function readRule(text) {
    const t = String(text || '').toLowerCase();
    if (/\bstop\b|\bsl\b/.test(t) && /beyond|behind|below|above|past|under|outside/.test(t) && !/\bmove|trail|breakeven|after\b/.test(t)) return {kind: 'stop'};
    if (/swept|sweep|stop[- ]?(run|hunt)|liquidity (grab|taken|run)|raid/.test(t)) {
      const src = [/asia/.test(t) && 'asia', /\bpdh\b|\bpdl\b|previous day|yesterday|prior day/.test(t) && 'day', /equal (high|low)|\beqh\b|\beql\b/.test(t) && 'equal'].filter(Boolean);
      return {kind: 'sweep', src: src.length ? src : ['asia', 'day', 'equal', 'swing']};
    }
    if (/choch|change of character|\bmss\b|(structure|character) shift/.test(t)) return {kind: 'choch'};
    if (/\bbos\b|break of structure|structure break|\bmsb\b|breaks? structure/.test(t)) return {kind: 'bos'};
    const gap = /\bfvg\b|fair value|imbalance/.test(t), back = /retest|retrac|return|\btap|\bfills?\b|enter|entry|pull ?back/.test(t), ob = /order ?block|\bob\b/.test(t);
    if (/displacement/.test(t) || gap) return back && !/displacement/.test(t) ? {kind: 'gapback'} : {kind: 'gap'};
    if (/\bote\b|optimal trade|discount|premium|golden (zone|pocket)|\d+\s*(?:%|)\s*[–—-]\s*\d+\s*%/.test(t) && !/risk|account/.test(t)) {
      const m = t.match(/(\d+(?:\.\d+)?)\s*%?\s*[–—-]\s*(\d+(?:\.\d+)?)\s*%/), r = m ? [+m[1] / 100, +m[2] / 100] : /\bote\b|optimal trade|golden/.test(t) ? [0.62, 0.79] : [0.5, 1];
      return {kind: 'zone', lo: Math.min(...r), hi: Math.max(...r)};
    }
    if (ob) return back && !/unmitigated|fresh|untested|untouched|valid|intact/.test(t) ? {kind: 'blockback'} : {kind: 'block', requireFresh: /unmitigated|fresh|untested|untouched/.test(t)};
    if (/\bhtf\b|higher[- ]?time|(bias|trend|structure).*(align|agree|same)|(align|agree).*(bias|trend|structure)|with the (trend|bias)/.test(t)) {
      const tfs = [...t.matchAll(/\b(1|2|4)\s?h(?:r|our)?s?\b|\b(daily|1\s?d)\b/g)].map(m => m[1] ? m[1] + 'h' : '1d');
      return {kind: 'htf', tfs: tfs.length ? [...new Set(tfs)] : ['4h']};
    }
    if (/chas(e|ing)|over-?extended/.test(t)) return {kind: 'chase'};
    const ma = t.match(/(\d{1,3})\s*(?:ema|sma|\bma\b)|(?:ema|sma|\bma\b)\s*(\d{1,3})/); if (ma) return {kind: 'ema', n: Math.max(2, +(ma[1] || ma[2]))};
    return null;
  }
  /* skip(rule): true for a rule something else already measures (reward to risk, news, session…). */
  function compile(pb, skip) {
    const rules = ((pb && pb.rules) || []).map(r => ({id: r.id, text: r.text, required: r.required !== false, r: r.auto === false || (skip && skip(r)) ? null : readRule(r.text)})).filter(x => x.r).map(x => Object.assign({id: x.id, text: x.text, required: x.required}, x.r));
    const has = k => rules.find(r => r.kind === k), first = rules.find(r => r.kind === 'bos' || r.kind === 'choch');
    const anchor = has('sweep') ? 'sweep' : first ? first.kind : has('gap') || has('gapback') ? 'gap' : has('block') || has('blockback') || has('zone') ? 'break' : null;
    return {rules, anchor, src: (has('sweep') || {}).src || [], market: rules.filter(r => r.kind !== 'stop'), stop: has('stop') || null, htf: [...new Set(rules.filter(r => r.kind === 'htf').flatMap(r => r.tfs))], need: num(pb && pb.minRR) || 2};
  }

  /* ── swings and breaks, one candle at a time ── */
  function structure(len) {
    let hi = null, lo = null, trend = 0;
    return {
      get hi() { return hi; }, get lo() { return lo; }, get trend() { return trend; },
      step(B, i) {
        const p = i - len; let nh = null, nl = null;
        if (p >= len) {
          let H = true, L = true;
          for (let k = p - len; k <= i && (H || L); k++) { if (k === p) continue; if (k < p ? B[k].high > B[p].high : B[k].high >= B[p].high) H = false; if (k < p ? B[k].low < B[p].low : B[k].low <= B[p].low) L = false; }
          if (H) { const pvt = {i: p, price: B[p].high, open: true}; if (!hi || !hi.open || pvt.price >= hi.price || trend < 0) hi = pvt; nh = pvt; }
          if (L) { const pvt = {i: p, price: B[p].low, open: true}; if (!lo || !lo.open || pvt.price <= lo.price || trend > 0) lo = pvt; nl = pvt; }
        }
        let brk = null; const c = B[i].close;
        if (hi && hi.open && c > hi.price) { hi.open = false; brk = {dir: 1, level: hi.price, from: hi.i}; }
        else if (lo && lo.open && c < lo.price) { lo.open = false; brk = {dir: -1, level: lo.price, from: lo.i}; }
        if (brk) { brk.i = i; brk.kind = trend === 0 || trend === brk.dir ? 'bos' : 'choch'; trend = brk.dir; }
        return {brk, nh, nl};
      },
    };
  }
  /* The direction of a higher timeframe through time: [{at: epoch when it became known, dir}]. */
  function trendLine(B, tfSec) {
    const s = structure(SWING), out = []; let was = 0;
    for (let i = 0; i < B.length; i++) { s.step(B, i); if (s.trend !== was) { was = s.trend; out.push({at: B[i].time + tfSec, dir: was}); } }
    return out;
  }
  const dirAt = (line, t) => { let d = 0; for (const x of line || []) { if (x.at > t) break; d = x.dir; } return d; };

  /* ── follow the plan ── */
  /* o: {tfSec, htf: {'1h': trendLine, …}, fmt: price → text, clock: epoch → text} */
  function follow(spec, bars, o) { const w = follower(spec, o); for (const b of bars) w.step(b); return w.read(); }
  /* The same, one candle at a time: step(candle) as each one closes, read() for the plan as it stands. */
  function follower(spec, o) {
    const B = [], opt = o || {}, tf = opt.tfSec || 900, f = opt.fmt || (x => String(+(+x).toFixed(5))), at = i => B[i].time + tf;
    const big = structure(SWING), small = structure(MINOR), log = [], done = [], ema = {}, need = k => spec.rules.some(r => r.kind === k);
    let atr = 0, body = 0, S = null, ended = null, levels = [], day = null, prev = null, asia = null, pend = [], marks = {};
    const write = (i, on, text, id) => { log.push({t: at(i), on, text, id: id || null}); if (log.length > 60) log.shift(); };
    const side = (d, a, b) => d > 0 ? a : b, mid = (hi, lo, d) => d > 0 ? hi - .35 * (hi - lo) : lo + .35 * (hi - lo);

    function newSetup(i, d, from) {
      // where the move began: the furthest candle against it, then the last opposite candle there is the order block
      // prefer a meaningful-body candle (avoid tiny 1-pipette dojis) and inspect the launch candle (k0 + 1) too
      let k0 = from.start; for (let k = from.start; k <= i; k++) if (d > 0 ? B[k].low < B[k0].low : B[k].high > B[k0].high) k0 = k;
      let ob = null, fallbackOb = null;
      const topScan = Math.min(i - 1, k0 + 1), minBody = 0.15 * atr;
      for (let k = topScan; k >= Math.max(0, k0 - 6); k--) {
        const opp = d > 0 ? B[k].close < B[k].open : B[k].close > B[k].open;
        if (!opp) continue;
        const cand = {i: k, top: B[k].high, bottom: B[k].low, touched: false, touches: 0, leftAfterTouch: false, mitigated: false};
        if (!fallbackOb) fallbackOb = cand;
        if (Math.abs(B[k].close - B[k].open) >= minBody) { ob = cand; break; }
      }
      if (!ob) ob = fallbackOb;
      let ext = d > 0 ? -Infinity : Infinity; for (let k = k0; k <= i; k++) ext = d > 0 ? Math.max(ext, B[k].high) : Math.min(ext, B[k].low);
      const org = d > 0 ? B[k0].low : B[k0].high;
      return {d, i, start: k0, org, ext, ob, brk: from.brk || null, sweep: from.sweep || null, gap: from.gap || null, chk: {}, done: false, doneEntry: null, late: false};
    }
    const killOf = s => s.sweep ? s.sweep.extreme : (need('block') || need('blockback')) && s.ob ? side(s.d, s.ob.bottom, s.ob.top) : s.gap && spec.anchor === 'gap' ? side(s.d, s.gap.bottom, s.gap.top) : s.org;
    const stopOf = s => killOf(s) - s.d * 0.1 * atr;

    function check(r, s, i) {
      const b = B[i], d = s.d, up = d > 0, was = s.chk[r.id];
      if (r.kind === 'bos' || r.kind === 'choch') {
        if (!s.brk) return {ok: false, wait: `Waits for a candle to close ${up ? 'above' : 'below'} ${s.minor ? f(s.minor) : 'the last small swing'}`};
        return {ok: true, why: `Closed ${up ? 'above' : 'below'} ${f(s.brk.level)}`, mark: {type: 'line', price: s.brk.level, t0: B[s.brk.from].time, t1: B[s.brk.i].time, dir: d}};
      }
      if (r.kind === 'sweep') return {ok: true, why: `${s.sweep.name} ${f(s.sweep.level)} was swept, then price closed back ${up ? 'above' : 'below'}`, mark: {type: 'sweep', price: s.sweep.level, t0: B[s.sweep.from].time, t1: B[s.sweep.i].time, extreme: s.sweep.extreme, dir: d}};
      if (r.kind === 'block') {
        if (!s.ob) return {ok: false, wait: 'No clear block at the start of this move'};
        const mark = {type: 'box', top: s.ob.top, bottom: s.ob.bottom, t0: B[s.ob.i].time, dir: d};
        if (r.requireFresh && s.ob.mitigated) return {ok: false, mark, wait: 'Order block was already mitigated earlier'};
        return {ok: true, why: `${f(s.ob.bottom)} to ${f(s.ob.top)}, ${s.ob.touched ? 'touched and still holding' : 'not touched since'}`, mark};
      }
      if (r.kind === 'zone') {
        const len = Math.abs(s.ext - s.org), back = len ? (up ? s.ext - b.close : b.close - s.ext) / len : 0;
        const wickBack = len ? (up ? s.ext - b.low : b.high - s.ext) / len : 0;
        const p1 = s.ext - d * len * r.lo, p2 = s.ext - d * len * r.hi, lo = Math.min(p1, p2), hi = Math.max(p1, p2), mark = {type: 'box', top: hi, bottom: lo, t0: B[s.start].time, dir: d, soft: true};
        if (back >= r.lo - 1e-9 && back <= r.hi + 1e-9) return {ok: true, why: `Pulled back ${Math.round(back * 100)}% of the move`, mark};
        // Textbook wick rejection: tapped into the zone and rejected strongly in setup direction
        const dirClose = up ? b.close > b.open : b.close < b.open;
        if (wickBack >= r.lo - 1e-9 && back <= r.hi + 1e-9 && back >= r.lo * 0.55 && dirClose) {
          return {ok: true, rejected: true, why: `Rejected from ${Math.round(wickBack * 100)}% zone`, mark};
        }
        return {ok: false, mark, to: mid(hi, lo, d), band: [Math.min(lo, hi), Math.max(lo, hi)], wait: back > r.hi ? `Went past the zone: ${Math.round(back * 100)}% back` : `Waits for a close between ${f(lo)} and ${f(hi)}`};
      }
      if (r.kind === 'gap') return s.gap ? {ok: true, why: `Strong candle left a gap, ${f(s.gap.bottom)} to ${f(s.gap.top)}`, mark: {type: 'box', top: s.gap.top, bottom: s.gap.bottom, t0: B[s.gap.i - 2].time, dir: d}} : {ok: false, wait: `Waits for a strong candle ${up ? 'up' : 'down'} that leaves a gap`};
      if (r.kind === 'gapback' || r.kind === 'blockback') {
        const z = r.kind === 'gapback' ? s.gap : s.ob, what = r.kind === 'gapback' ? 'gap' : 'block';
        if (!z) return {ok: false, wait: `Waits for the ${what}`};
        const from = Math.max(r.kind === 'gapback' ? z.i + 1 : s.i + 1, i - RETEST_LOOKBACK); let hit = false; for (let k = from; k <= i; k++) if (B[k].low <= z.top && B[k].high >= z.bottom) hit = true;
        const far = b.close > z.top ? b.close - z.top : b.close < z.bottom ? z.bottom - b.close : 0;
        const near = !atr || far <= RETEST_MAX_ATR * atr;
        return hit && near ? {ok: true, why: `Price came back to the ${what}`} : {ok: false, to: up ? z.top - .2 * (z.top - z.bottom) : z.bottom + .2 * (z.top - z.bottom), band: [z.bottom, z.top], wait: `Waits for price to come back to ${f(up ? z.top : z.bottom)}`};
      }
      if (r.kind === 'htf') {
        const T = r.tfs.map(x => [x.toUpperCase(), opt.htf && opt.htf[x] ? dirAt(opt.htf[x], at(i)) : null]);
        if (T.some(x => x[1] == null)) return {ok: null, wait: `Loading ${T.filter(x => x[1] == null).map(x => x[0]).join(' and ')} candles`};
        const txt = T.map(x => `${x[0]} ${x[1] > 0 ? 'up' : x[1] < 0 ? 'down' : 'unclear'}`).join(', '); return T.every(x => x[1] === d) ? {ok: true, why: txt} : {ok: false, wait: `${txt}. This setup is a ${up ? 'buy' : 'sell'}`};
      }
      if (r.kind === 'chase') {
        const ref = s.gap ? side(d, s.gap.top, s.gap.bottom) : s.brk ? s.brk.level : s.sweep ? s.sweep.level : s.org, far = Math.abs(b.close - ref), wide = b.high - b.low;
        return wide <= 1.5 * atr && far <= 1.5 * atr ? {ok: true, why: `A normal candle, close to ${f(ref)}`} : {ok: false, to: ref, wait: wide > 1.5 * atr ? 'The last candle is too big. Wait for a calmer one' : `Price ran away from ${f(ref)}. Wait for it to come back`};
      }
      if (r.kind === 'ema') { const e = ema[r.n], ok = i >= r.n && (up ? b.close > e : b.close < e); return i < r.n ? {ok: null, wait: `Needs ${r.n} candles`} : ok ? {ok: true, why: `Price is ${up ? 'above' : 'below'} the ${r.n} EMA at ${f(e)}`} : {ok: false, to: e, wait: `Price is on the wrong side of the ${r.n} EMA at ${f(e)}`}; }
      return was || {ok: null};
    }
    const NAMES = {bos: 'Break confirmed', choch: 'Change of direction confirmed', sweep: 'Sweep confirmed', block: 'Order block found', zone: 'Price is in the entry zone', gap: 'Strong candle with a gap', gapback: 'Price is back at the gap', blockback: 'Price is back at the block', htf: 'Higher timeframes agree', chase: 'Not chasing', ema: 'Right side of the EMA'};
    const OFF = {zone: 'Price left the entry zone', gap: 'The gap was closed through', gapback: 'Price moved away from the gap', blockback: 'Price moved away from the block', htf: 'Higher timeframes no longer agree', chase: 'The last candle ran too far', ema: 'Price crossed the EMA'};

    function step(bar) {
      const i = B.push(bar) - 1, b = bar, pc = i ? B[i - 1].close : b.open, tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)), bod = Math.abs(b.close - b.open);
      atr = i < 14 ? (atr * i + tr) / (i + 1) : (atr * 13 + tr) / 14;
      const avgBody = body; body = i < 14 ? (body * i + bod) / (i + 1) : (body * 13 + bod) / 14;
      spec.rules.forEach(r => { if (r.kind === 'ema') ema[r.n] = i ? ema[r.n] + (b.close - ema[r.n]) * 2 / (r.n + 1) : b.close; });
      const L = big.step(B, i), M = small.step(B, i);
      // a strong candle that left a gap: known when the candle after it closes (ATR fallback avoids news-spike distortion)
      let gap = null;
      if (i > 15) { const a = B[i - 2], m = B[i - 1], mb = Math.abs(m.close - m.open), strong = (mb >= 1.25 * avgBody || (atr > 0 && mb >= 0.85 * atr)) && mb >= 0.55 * Math.max(1e-12, m.high - m.low);
        if (strong && b.low > a.high && m.close > m.open && b.low - a.high >= 0.1 * atr) gap = {dir: 1, i, top: b.low, bottom: a.high}; else if (strong && b.high < a.low && m.close < m.open && a.low - b.high >= 0.1 * atr) gap = {dir: -1, i, top: a.low, bottom: b.high}; }
      // liquidity levels, then sweeps of them: a wick past the level and a close back inside within 3 candles (with overshoot cap)
      let sweeps = [];
      if (spec.anchor === 'sweep') {
        const dk = Math.floor(b.time / 86400), hr = Math.floor(b.time % 86400 / 3600);
        if (!day || day.k !== dk) { if (day) prev = day; day = {k: dk, high: -Infinity, low: Infinity}; asia = {high: -Infinity, low: Infinity, n: 0, set: false}; levels = levels.filter(x => x.src !== 'asia' && x.src !== 'day'); if (prev && spec.src.includes('day')) levels.push({src: 'day', up: true, price: prev.high, name: 'Yesterday’s high', from: i}, {src: 'day', up: false, price: prev.low, name: 'Yesterday’s low', from: i}); }
        if (hr < 7) { asia.high = Math.max(asia.high, b.high); asia.low = Math.min(asia.low, b.low); asia.n++; asia.i = i; }
        else if (!asia.set) { asia.set = true; if (asia.n * tf >= 3 * 3600 && spec.src.includes('asia')) levels.push({src: 'asia', up: true, price: asia.high, name: 'The Asian high', from: asia.i}, {src: 'asia', up: false, price: asia.low, name: 'The Asian low', from: asia.i}); }
        [[L.nh, true], [L.nl, false]].forEach(([p, up]) => { if (!p) return;
          const twin = levels.find(x => x.src === 'pivot' && x.up === up && i - x.from <= EQUAL_LOOKBACK && Math.abs(x.price - p.price) <= 0.15 * atr);
          if (twin && spec.src.includes('equal')) levels.push({src: 'equal', up, price: up ? Math.max(twin.price, p.price) : Math.min(twin.price, p.price), name: up ? 'Equal highs' : 'Equal lows', from: twin.from});
          if (spec.src.includes('swing')) levels.push({src: 'swing', up, price: p.price, name: up ? 'The last swing high' : 'The last swing low', from: p.i});
          levels.push({src: 'pivot', up, price: p.price, from: p.i}); });
        const RANK = ['asia', 'day', 'equal', 'swing'];
        levels = levels.filter(x => { if (x.from >= i || !(x.up ? b.high > x.price : b.low < x.price)) return i - x.from < 600; if (x.src !== 'pivot') pend.push(Object.assign({at: i, extreme: x.up ? b.high : b.low}, x)); return false; });
        pend = pend.filter(x => {
          x.extreme = x.up ? Math.max(x.extreme, b.high) : Math.min(x.extreme, b.low);
          const overshoot = x.up ? x.extreme - x.price : x.price - x.extreme;
          if (atr > 0 && overshoot > SWEEP_MAX_ATR * atr) return false;
          if (x.up ? b.close < x.price : b.close > x.price) { sweeps.push({dir: x.up ? -1 : 1, level: x.price, name: x.name, extreme: x.extreme, from: x.from, i, rank: RANK.indexOf(x.src)}); return false; }
          return i - x.at < SWEEP_RECLAIM_BARS;
        });
        sweeps.sort((a, c) => a.rank - c.rank);
        if (day) { day.high = Math.max(day.high, b.high); day.low = Math.min(day.low, b.low); }
      }

      // 1. does the setup still stand?
      if (S) {
        const kill = killOf(S), up = S.d > 0; let why = null;
        if (up ? b.close < kill : b.close > kill) why = S.sweep ? `Price closed back ${up ? 'below the swept low' : 'above the swept high'}` : (need('block') || need('blockback')) && S.ob ? 'The order block was closed through' : spec.anchor === 'gap' ? 'The gap was closed through' : 'The move was taken back completely';
        else if (i - S.i > MAX_AGE) why = `Too old: ${MAX_AGE} candles without completing`;
        else if (L.brk && L.brk.dir !== S.d && !S.sweep) why = 'Structure broke the other way';
        if (why) { write(i, false, `${why}. ${Object.values(S.chk).some(c => c.ok) ? 'All ticks are off' : 'Setup dropped'}`); ended = {why, at: at(i), dir: S.d}; S = null; }
      }
      // 2. does a new one start? Protect a maturing same-direction setup from being wiped prematurely!
      let start = null;
      if (spec.anchor === 'sweep') { const w = sweeps[0]; if (w && !(S && S.d === w.dir && S.done === false && S.brk)) start = {d: w.dir, start: Math.max(0, i - 3), sweep: w}; }
      else if (spec.anchor === 'gap') { if (gap) start = {d: gap.dir, start: Math.max(0, i - 6), gap}; }
      else if (spec.anchor && L.brk && (spec.anchor === 'break' || L.brk.kind === spec.anchor)) start = {d: L.brk.dir, start: L.brk.from, brk: L.brk};
      else if (spec.anchor && M.brk && !S && (spec.anchor === 'break' || M.brk.kind === spec.anchor) && atr > 0 && Math.abs(b.close - M.brk.level) >= 0.05 * atr) {
        start = {d: M.brk.dir, start: M.brk.from, brk: M.brk};
      }
      if (start && S && S.d === start.d && !S.done && (S.met || 0) >= 2) {
        // Keep the maturing setup alive — only refresh its extension and attach a new gap if missing.
        S.ext = S.d > 0 ? Math.max(S.ext, b.high) : Math.min(S.ext, b.low);
        if (!S.gap && start.gap) S.gap = start.gap;
        start = null;
      }
      let fresh = false;
      if (start) { const again = !!S; S = newSetup(i, start.d, start); fresh = true; ended = null; write(i, true, `${again ? 'A newer' : 'New'} ${S.d > 0 ? 'buy' : 'sell'} setup: ${S.sweep ? `${S.sweep.name} was swept` : S.brk ? `closed ${S.d > 0 ? 'above' : 'below'} ${f(S.brk.level)}` : 'strong candle with a gap'}`); }
      if (!S) return;
      // 3. carry it forward (track OB first tap vs spent mitigation after bouncing >= 0.75 ATR away)
      if (!fresh) {
        S.ext = S.d > 0 ? Math.max(S.ext, b.high) : Math.min(S.ext, b.low);
        if (S.ob) {
          const hitNow = S.d > 0 ? b.low <= S.ob.top : b.high >= S.ob.bottom;
          if (hitNow) {
            if (S.ob.leftAfterTouch) S.ob.mitigated = true;
            S.ob.touched = true;
            S.ob.touches = (S.ob.touches || 0) + 1;
          } else if (S.ob.touched && atr > 0 && (S.d > 0 ? b.close > S.ob.top + 0.75 * atr : b.close < S.ob.bottom - 0.75 * atr)) {
            S.ob.leftAfterTouch = true;
          }
        }
        if (S.sweep) {
          if (!S.brk && M.brk && M.brk.dir === S.d) S.brk = M.brk;
          if (!S.gap && gap && gap.dir === S.d) S.gap = gap;
          else if (S.gap && (S.d > 0 ? b.close < S.gap.bottom : b.close > S.gap.top)) S.gap = null;
        } else if (spec.anchor !== 'gap' && !S.gap && gap && gap.dir === S.d) S.gap = gap;
        else if (spec.anchor !== 'gap' && S.gap && (S.d > 0 ? b.close < S.gap.bottom : b.close > S.gap.top)) S.gap = null;
      } else if (S.brk && !S.gap && gap && gap.dir === S.d) S.gap = gap;
      const mp = S.d > 0 ? small.hi : small.lo; S.minor = mp && mp.open ? mp.price : null;
      // 4. the checks at this close
      for (const r of spec.market) {
        const now = check(r, S, i), was = S.chk[r.id]; now.at = was && was.ok === now.ok ? was.at : at(i);
        if (!fresh && r.kind !== 'chase' && was && was.ok !== now.ok && (was.ok === true || now.ok === true)) write(i, now.ok === true, now.ok === true ? `${NAMES[r.kind]}${now.why ? `: ${now.why.charAt(0).toLowerCase() + now.why.slice(1)}` : ''}` : OFF[r.kind] || 'No longer true', r.id);
        S.chk[r.id] = now;
      }
      const all = spec.market.filter(r => r.required); S.met = all.filter(r => S.chk[r.id].ok).length;
      if (!S.done && all.length && S.met === all.length) {
        const stop = stopOf(S), risk = Math.abs(b.close - stop), room = risk ? Math.max(0, (S.d > 0 ? S.ext - b.close : b.close - S.ext) / risk) : 0;
        const htfDirs = opt.htf ? Object.keys(opt.htf).map(k => dirAt(opt.htf[k], at(i))).filter(Boolean) : [];
        const htfDir = htfDirs.length ? (htfDirs.every(x => x === S.d) ? S.d : htfDirs.every(x => x === -S.d) ? -S.d : 0) : null;
        const quality = scoreSetup({dir: S.d, risk, room}, b, atr, {htfDir, needRR: spec.need, spreadShare: opt.spreadShare ?? null, obMitigated: !!(S.ob && S.ob.mitigated)});
        S.done = true; S.doneAt = at(i); S.doneI = i; S.doneEntry = b.close; S.doneRisk = risk; S.quality = quality;
        done.push({i, t: at(i), d: S.d, entry: b.close, stop, risk, room, quality});
        write(i, true, `Everything on the chart lines up (${quality.grade} · ${quality.score}/100)`);
      }
    }

    function read() {
    const n = B.length, last = n ? B[n - 1] : null, out = {spec, n, at: last ? at(n - 1) : null, price: last ? last.close : null, atr, log, done, ended, setup: null, checks: {}, met: 0, total: spec.market.filter(r => r.required).length};
    if (S) {
      const stop = stopOf(S), risk = Math.abs(last.close - stop);
      const room = risk ? Math.max(0, (S.d > 0 ? S.ext - last.close : last.close - S.ext) / risk) : 0;
      const htfDirs = opt.htf ? Object.keys(opt.htf).map(k => dirAt(opt.htf[k], at(n - 1))).filter(Boolean) : [];
      const htfDir = htfDirs.length ? (htfDirs.every(x => x === S.d) ? S.d : htfDirs.every(x => x === -S.d) ? -S.d : 0) : null;
      const quality = S.quality || scoreSetup({dir: S.d, risk, room}, last, atr, {htfDir, needRR: spec.need, spreadShare: opt.spreadShare ?? null, obMitigated: !!(S.ob && S.ob.mitigated)});
      out.setup = {dir: S.d, since: at(S.i), key: `${S.d}@${B[S.i].time}`, complete: S.met === out.total && out.total > 0, completedAt: S.doneAt || null, fresh: S.done && n - 1 - S.doneI <= 1, entry: last.close, doneEntry: S.doneEntry, doneRisk: S.doneRisk, stop, kill: killOf(S), minor: S.minor, last: S.ext, risk, room, obMitigated: !!(S.ob && S.ob.mitigated), quality};
      out.checks = S.chk; out.met = S.met;
    } else if (spec.anchor && n) {
      const T = big.trend, h = big.hi && big.hi.open ? big.hi.price : null, l = big.lo && big.lo.open ? big.lo.price : null, any = [h != null && `above ${f(h)}`, l != null && `below ${f(l)}`];
      let wait = spec.anchor === 'sweep' ? 'Waits for a new clear high or low to form' : T > 0 ? `Waits for price to pause and leave a new ${spec.anchor === 'choch' ? 'low' : 'high'} to break` : T < 0 ? `Waits for price to pause and leave a new ${spec.anchor === 'choch' ? 'high' : 'low'} to break` : 'Waits for price to pause and leave a clear high or low'; const next = out.next = {up: null, down: null};      // the price that would start a setup, each way
      if (spec.anchor === 'sweep') { const near = up => levels.filter(x => x.up === up && x.src !== 'pivot').sort((a, c) => Math.abs(a.price - last.close) - Math.abs(c.price - last.close))[0], a = near(true), c = near(false); next.up = c ? c.price : null; next.down = a ? a.price : null; if (!a && !c && spec.src.length === 1 && spec.src[0] === 'asia') wait = asia && asia.set ? 'No Asian high or low left to sweep today' : 'Waits for the Asian session to finish'; if (!a && !c && spec.src.length === 1 && spec.src[0] === 'asia' && asia && asia.set && asia.n * tf < 3 * 3600) wait = 'This market has no Asian session today, so this plan cannot start here'; if (a || c) wait = `Waits for a wick ${[a && `above ${f(a.price)}`, c && `below ${f(c.price)}`].filter(Boolean).join(' or ')} that closes back inside`; }
      else if (spec.anchor === 'gap') wait = 'Waits for a strong candle that leaves a gap';
      else { const up = spec.anchor === 'bos' ? T >= 0 : spec.anchor === 'choch' ? T <= 0 : true, down = spec.anchor === 'bos' ? T <= 0 : spec.anchor === 'choch' ? T >= 0 : true; if (up) next.up = h; if (down) next.down = l; const w = spec.anchor === 'bos' ? (T > 0 ? any[0] : T < 0 ? any[1] : any.filter(Boolean).join(' or ')) : spec.anchor === 'choch' ? (T > 0 ? any[1] : T < 0 ? any[0] : null) : any.filter(Boolean).join(' or '); if (w) wait = `Waits for a candle to close ${w}`; }
      const a = spec.market.find(r => r.kind === spec.anchor) || spec.market.find(r => ['gap', 'gapback', 'block', 'zone', 'blockback'].includes(r.kind));
      spec.market.forEach(r => { out.checks[r.id] = {ok: r.kind === 'htf' && !(r.tfs || []).every(x => opt.htf && opt.htf[x]) ? null : false, wait: a && r.id === a.id ? wait : r.kind === 'htf' ? r.tfs.map(x => `${x.toUpperCase()} ${opt.htf && opt.htf[x] ? ({'1': 'up', '-1': 'down', 0: 'unclear'})[dirAt(opt.htf[x], at(n - 1))] : 'loading'}`).join(', ') : 'Comes after the first check'}; });
      out.wait = wait;
    } else if (!spec.anchor && n && spec.market.length) {
      // only trend rules: nothing to lock onto, so they are read for the side on the ticket
      const s = {d: opt.dir < 0 ? -1 : 1, i: n - 1, start: n - 1, org: last.close, ext: last.close, chk: {}};
      spec.market.forEach(r => { out.checks[r.id] = Object.assign(check(r, s, n - 1), {at: at(n - 1)}); }); out.met = spec.market.filter(r => r.required && out.checks[r.id].ok).length;
    }
    return out;
    }
    return {step, read};
  }

  /* What became of each time the whole plan lined up: target or stop first, the stop when one candle holds both. */
  function outcomes(done, B, need, spread) {
    const L = done.map(x => {
      const sl = x.entry - x.d * x.risk, tp = x.entry + x.d * need * x.risk, cost = x.risk ? (spread || 0) / x.risk : 0;
      for (let j = x.i + 1; j < B.length; j++) { if (x.d > 0 ? B[j].low <= sl : B[j].high >= sl) return Object.assign({r: -1 - cost, end: j}, x); if (x.d > 0 ? B[j].high >= tp : B[j].low <= tp) return Object.assign({r: need - cost, end: j}, x); }
      return Object.assign({r: null}, x);
    }), c = L.filter(x => x.r != null), ap = L.filter(x => x.r != null && x.quality && x.quality.grade === 'A+');
    return {list: L, n: c.length, won: c.filter(x => x.r > 0).length, open: L.length - c.length, avg: c.length ? c.reduce((a, x) => a + x.r, 0) / c.length : null,
      aPlus: {n: ap.length, won: ap.filter(x => x.r > 0).length, avg: ap.length ? ap.reduce((a, x) => a + x.r, 0) / ap.length : null}};
  }
  /* Is the ticket's stop on the safe side of the setup? */
  function stopCheck(setup, dir, sl, f) {
    if (!setup) return {ok: false, wait: 'Comes after the first check'};
    const at = f(setup.stop);
    if (sl == null) return {ok: false, wait: `Belongs at ${at}, just past the level that proves this wrong`};
    if (dir !== setup.dir) return {ok: false, wait: `The ticket is set to ${dir > 0 ? 'buy' : 'sell'}, this setup is a ${setup.dir > 0 ? 'buy' : 'sell'}`};
    return (setup.dir > 0 ? sl <= setup.kill : sl >= setup.kill) ? {ok: true, why: `Your stop is past ${f(setup.kill)}`} : {ok: false, wait: `Your stop is inside the setup. It belongs past ${f(setup.kill)}`};
  }
  /* Quantitative 5-pillar Setup Quality Grader (closed-candle evidence only — never promises certainty). */
  function scoreSetup(setup, bar, atr, opts) {
    const o = opts || {}, d = setup && setup.dir < 0 ? -1 : 1, up = d > 0;
    const needRR = num(o.needRR) || 2, spreadShare = o.spreadShare != null && Number.isFinite(+o.spreadShare) ? +o.spreadShare : null;
    const htfDir = o.htfDir === 1 || o.htfDir === -1 ? o.htfDir : o.htfDir === 0 ? 0 : null;
    const obMitigated = !!o.obMitigated, risk = Math.max(0, num(setup && setup.risk) || 0), room = Math.max(0, num(setup && setup.room) || 0);
    const a = Math.max(0, num(atr) || 0);
    const reasons = [], cautions = [];

    // 1. Reaction / Rejection candle (0–25)
    let pReact = 12;
    if (bar && Number.isFinite(+bar.high) && Number.isFinite(+bar.low) && Number.isFinite(+bar.open) && Number.isFinite(+bar.close)) {
      const rng = Math.max(1e-12, bar.high - bar.low);
      const body = Math.abs(bar.close - bar.open);
      const dirClose = up ? bar.close > bar.open : bar.close < bar.open;
      const rejWick = up ? Math.min(bar.open, bar.close) - bar.low : bar.high - Math.max(bar.open, bar.close);
      if ((dirClose && body / rng >= 0.45) || rejWick / rng >= 0.35) {
        pReact = dirClose || rejWick / rng >= 0.45 ? 25 : 12;
        if (pReact === 25) reasons.push(dirClose ? 'Closed in setup direction' : 'Strong rejection wick');
        else cautions.push('Neutral bar — confirm follow-through');
      } else {
        pReact = dirClose ? 12 : 0;
        cautions.push(dirClose ? 'Modest candle reaction' : 'No rejection candle yet');
      }
    }

    // 2. Higher-timeframe alignment (0–25)
    let pHtf = 12;
    if (htfDir === d) { pHtf = 25; reasons.push('Higher timeframe agrees'); }
    else if (htfDir === -d) { pHtf = 0; cautions.push('Counter-HTF trend'); }
    else { pHtf = 12; cautions.push('HTF neutral or loading'); }

    // 3. Clean structural room (0–20)
    let pRoom = 0;
    if (room >= needRR * 0.9) { pRoom = 20; reasons.push(`Clean room (${room.toFixed(1)}R)`); }
    else if (room >= needRR * 0.55) { pRoom = 10; cautions.push(`Moderate room (${room.toFixed(1)}R)`); }
    else { pRoom = 0; cautions.push('Tight room before opposing swing'); }

    // 4. Origin freshness & stop geometry (0–15)
    let pOrigin = 0;
    const goodStop = a <= 0 || risk >= 0.4 * a;
    if (!obMitigated && goodStop) { pOrigin = 15; reasons.push('Fresh zone & healthy stop'); }
    else if (!obMitigated || goodStop) { pOrigin = 8; cautions.push(obMitigated ? 'Spent / mitigated zone' : 'Tight stop vs ATR'); }
    else { pOrigin = 0; cautions.push('Tight stop or spent zone'); }

    // 5. Execution cost & calmness (0–15)
    let pCost = 0;
    const rngNow = bar && Number.isFinite(+bar.high - +bar.low) ? bar.high - bar.low : 0;
    const calmBar = a <= 0 || rngNow <= 1.6 * a;
    const goodSpread = spreadShare == null || spreadShare <= 0.10;
    if (goodSpread && calmBar) { pCost = 15; reasons.push('Low spread & calm candle'); }
    else if ((spreadShare == null || spreadShare <= 0.16) && (a <= 0 || rngNow <= 2.1 * a)) {
      pCost = 7;
      if (!goodSpread) cautions.push(`Spread is ${Math.round(spreadShare * 100)}% of stop`);
      if (!calmBar) cautions.push('Wide signal candle');
    } else {
      pCost = 0;
      cautions.push('High spread or over-extended bar');
    }

    const score = pReact + pHtf + pRoom + pOrigin + pCost;
    const grade = score >= 80 ? 'A+' : score >= 60 ? 'B' : 'C';
    const label = grade === 'A+' ? 'A+ High Conviction' : grade === 'B' ? 'B Standard Match' : 'C Caution — Wait for reaction';
    return {score, grade, label, reasons, cautions, pillars: {reaction: pReact, htf: pHtf, room: pRoom, origin: pOrigin, cost: pCost}};
  }
  /* Is a completed setup still fresh to enter right now, or has price already moved too far? */
  function freshness(setup, livePrice) {
    if (!setup || !(livePrice > 0)) return {ok: false, reason: 'gone', label: 'Setup is over'};
    if (setup.dir > 0 ? livePrice <= setup.kill : livePrice >= setup.kill) {
      return {ok: false, reason: 'invalidated', label: 'Too late, price passed stop'};
    }
    const base = num(setup.doneEntry) || num(setup.entry) || livePrice;
    const risk = num(setup.doneRisk) || num(setup.risk) || Math.abs(base - setup.stop);
    const movedR = risk > 0 ? setup.dir * (livePrice - base) / risk : 0;
    if (movedR >= 0.75) {
      return {ok: false, reason: 'moved', label: 'Too late, price has moved', movedR: +movedR.toFixed(2)};
    }
    return {ok: true, movedR: +movedR.toFixed(2)};
  }
  return {TF, readRule, compile, follow, follower, trendLine, dirAt, outcomes, stopCheck, scoreSetup, freshness};
});
