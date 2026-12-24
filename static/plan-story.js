/* PLAN STORY: shows a trader what their written plan looks like when it plays out.
   today():  starts from the real candles as they stand, writes the candles that would still have to come, and lets the real
             plan engine (plan-watch.js) tick each check on them. The path is an example, never a forecast.
   replay(): the last times the plan really completed on this market, from the first check to how it ended.
   Pure functions, no DOM, no orders: tests/plan-story.test.cjs. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports, api = factory(node ? require('./plan-watch.js') : root.PLAN_WATCH);
  if (node) module.exports = api; else root.PLAN_STORY = api;
})(typeof window !== 'undefined' ? window : globalThis, function (W) {
  'use strict';
  const ORDER = ['bos', 'choch', 'sweep', 'gap', 'block', 'zone', 'blockback', 'gapback', 'ema', 'chase'], MOST = 70, FAR = 9;
  const rng = seed => { let x = (seed % 2147483646) + 1; return () => (x = x * 16807 % 2147483647) / 2147483647; };
  const snap = v => ({setup: v.setup, checks: Object.assign({}, v.checks), met: v.met, total: v.total, next: v.next || null, wait: v.wait || null, price: v.price});

  /* Which way the plan can go from here: the setup in progress, else the side its bigger-picture rule asks for, else the nearer trigger. */
  function sides(spec, v, bias) {
    if (v.setup) return [v.setup.dir];
    const n = v.next || {}, L = [1, -1].filter(d => !spec.anchor || spec.anchor === 'gap' || (d > 0 ? n.up : n.down) != null);
    const far = d => Math.abs(((d > 0 ? n.up : n.down) ?? v.price) - v.price);
    return (L.length ? L : [1, -1]).sort((a, b) => (b === bias) - (a === bias) || far(a) - far(b));
  }
  function biasOf(spec, htf, at) {
    const T = spec.market.filter(r => r.kind === 'htf' && r.required).flatMap(r => r.tfs).map(t => htf && htf[t] ? W.dirAt(htf[t], at) : 0);
    return T.length && T.every(x => x && x === T[0]) ? T[0] : 0;
  }

  /* Candles that would complete the plan, written one at a time: look at what the plan still waits for, move towards it. */
  function write(spec, B, o, dir, seed) {
    const w = W.follower(spec, o); B.forEach(b => w.step(b));
    const r = rng(seed), tf = o.tfSec, G = [], states = [], need = k => spec.market.some(q => q.kind === k && q.required);
    let v = w.read(), leg = null; const A = v.atr || Math.abs(v.price) * .001;
    const add = (c, up, dn, open) => { const p = G.length ? G[G.length - 1] : B[B.length - 1], op = open == null ? p.close : open, b = {time: p.time + tf, open: op, close: c, high: Math.max(op, c) + up * A, low: Math.min(op, c) - dn * A, ghost: true}; G.push(b); w.step(b); v = w.read(); states.push(snap(v)); };
    const wick = () => .08 + .22 * r(), at = () => v.price;
    /* One candle on the way to a price: about eight to the target, with a pause now and then. */
    function walk(to, key) {
      const left = to - at(); if (!leg || leg.key !== key) leg = {key, n: 0, size: Math.max(.45 * A, Math.min(1.15 * A, Math.abs(left) / 7))};
      leg.n++; const s = Math.sign(left);
      if (Math.abs(left) <= leg.size * 1.15) return add(to, wick(), wick());
      if (leg.n > 1 && leg.n % 4 === 3) return add(at() - s * leg.size * (.25 + .25 * r()), wick(), wick());
      add(at() + s * leg.size * (.8 + .45 * r()), wick(), wick());
    }
    /* A strong candle that leaves a gap: a small one, the push, then one that holds above it. */
    const push = beyond => { add(at() - dir * .12 * A, .1, .1); const from = at(), to = Math.max(dir * (from + dir * 1.9 * A), beyond == null ? -Infinity : dir * (beyond + dir * .4 * A)) * dir; add(to, dir > 0 ? .1 : .06, dir > 0 ? .06 : .1); add(at() + dir * .3 * A, dir > 0 ? .15 : .08, dir > 0 ? .08 : .15); };
    let quiet = 0;
    while (G.length < MOST) {
      const s = v.setup;
      if (s && s.dir === dir && s.complete) break;
      if (!s || s.dir !== dir) {
        const n = v.next || {}, lv = dir > 0 ? n.up : n.down;
        if (spec.anchor === 'gap') { push(null); if (++quiet > 3) return null; continue; }
        // no level yet: price steps back first, so the last high (or low) becomes one
        if (lv == null && spec.anchor !== 'sweep' && quiet < 5) { quiet++; add(at() - dir * (.3 + .25 * r()) * A, wick(), wick()); continue; }
        if (lv == null) { if (++quiet > 34) return null; add(at() + (quiet % 2 ? 1 : -1) * .3 * A * (.6 + .5 * r()), wick(), wick()); continue; }
        if (spec.anchor === 'sweep') {
          if (dir * (at() - lv) > 1.1 * A) { walk(lv + dir * .8 * A, 'level'); continue; }
          add(lv + dir * (.28 + .1 * r()) * A, dir > 0 ? .1 : .45, dir > 0 ? .45 : .1);         // the wick goes past the level, the close comes back inside
          const b = G[G.length - 1]; if (dir > 0 ? b.low >= lv : b.high <= lv) return null; continue;
        }
        if (dir * (lv - at()) > 1.3 * A) { walk(lv - dir * .7 * A, 'level'); continue; }
        if (need('gap')) push(lv); else add(lv + dir * (.4 + .15 * r()) * A, wick(), wick());
        continue;
      }
      const open = spec.market.filter(q => q.required && !(v.checks[q.id] || {}).ok && q.kind !== 'htf' && q.kind !== 'block' && (v.checks[q.id] || {}).ok !== null).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)), q = open[0];
      if (!q) break;                                                                            // only something no candle here can change: the bigger picture, or no clear block
      const to = v.checks[q.id].to;
      if (q.kind === 'bos' || q.kind === 'choch') {
        if (s.minor == null) { if (++quiet > 34) return null; add(at() + (quiet % 2 ? 1 : -1) * .3 * A * (.6 + .5 * r()), wick(), wick()); }
        else if (dir * (s.minor - at()) > 1.4 * A) walk(s.minor - dir * .8 * A, 'minor');
        else if (need('gap') && !open.some(x => x.kind === 'gap' && v.checks[x.id].ok)) push(s.minor);
        else add(s.minor + dir * (.3 + .1 * r()) * A, wick(), wick());
      } else if (q.kind === 'gap') push(null);
      else if (to == null) return null;
      else if (q.kind === 'chase' && Math.abs(to - at()) < 1.2 * A) add(at() - dir * .15 * A, .12, .12);
      else walk(q.kind === 'ema' ? to + dir * .3 * A : to, q.id);
    }
    const s = v.setup; if (!s || s.dir !== dir) return null;
    const missing = spec.market.filter(q => q.required && !(v.checks[q.id] || {}).ok).map(q => q.id);
    if (missing.length && missing.some(id => !['htf', 'block'].includes(spec.market.find(q => q.id === id).kind))) return null;
    if (s.risk < .25 * A) return null;                                                          // too tight to be a stop anyone would use
    return {ghost: G, states, v, missing, atr: A, dir};
  }

  /* The two ways it can end, as price paths from the entry. */
  function endings(entry, stop, target, seed) {
    const r = rng(seed + 77), d = Math.sign(target - entry), R = Math.abs(entry - stop), far = Math.abs(target - entry);
    const path = (to, n, wob, start) => { const L = [entry]; if (start) L.push(entry + d * .35 * R, entry + d * .55 * R, entry + d * .2 * R); const a = L[L.length - 1]; for (let i = 1; i <= n; i++) { const k = i / n, w = i === n ? 0 : (i % 3 === 0 ? -1 : .5) * wob * (.6 + .6 * r()); L.push(a + (to - a) * k + d * w); } return L.map(p => d > 0 ? Math.max(p, Math.min(stop, to)) : Math.min(p, Math.max(stop, to))); };
    return {win: path(target, 15, .06 * far).map((p, i) => i ? (d > 0 ? Math.max(p, entry - .45 * R) : Math.min(p, entry + .45 * R)) : p), lose: path(stop, 7, .12 * R, true)};
  }

  /* The plan after each of the last candles, and where the setup it ends with began. */
  function trail(spec, B, o, back) {
    const w = W.follower(spec, o), S = []; B.forEach((b, i) => { w.step(b); if (i >= B.length - back) S.push(snap(w.read())); });
    const off = B.length - S.length, z = S[S.length - 1]; let a = B.length - 1;
    if (z && z.setup) while (a > off && S[a - off - 1].setup && S[a - off - 1].setup.key === z.setup.key) a--;
    return {v: w.read(), from: z && z.setup ? Math.max(off + 1, a - 1) : B.length, state: i => S[i - off]};
  }
  /* How clean a written path is: nothing missing, no false start, the level it asked for is the one that broke, short. */
  function mess(spec, t, v0, now) {
    const keys = t.states.map(x => x.setup && x.setup.key).filter(Boolean), first = v0.setup ? v0.setup.key : keys[0], last = keys[keys.length - 1];
    const m = t.v.checks[(spec.market.find(q => q.kind === spec.anchor) || {}).id], mark = m && m.mark, lost = t.states.filter((x, i) => i && x.met < t.states[i - 1].met).length;
    return t.missing.length * 1000 + (first !== last ? 200 : 0) + lost * 40 + (!v0.setup && mark && mark.t0 >= now ? 120 : 0) + t.ghost.length + Math.max(0, t.ghost.length - 24) * 3;
  }

  /* ── today: if this happens ── */
  function today(spec, B, o) {
    if (!spec.anchor || B.length < 60) return null;
    const last = B[B.length - 1], at = last.time + o.tfSec, T = trail(spec, B, o, 220), v0 = T.v, bias = biasOf(spec, o.htf, at), seed = o.seed || 1; if (!v0.atr) return null;
    const done = v0.setup && v0.setup.complete; let best = null;
    if (!done) for (const dir of sides(spec, v0, bias)) {
      for (let k = 0; k < 9; k++) { const t = write(spec, B, o, dir, seed + k * 101); if (!t) continue; t.mess = mess(spec, t, v0, at) + (best && best.dir !== dir ? 60 : 0); if (!best || t.mess < best.mess) best = t; }
      if (best && best.mess < 60) break;
    }
    // nothing within reach: say what it needs and how far that is, instead of inventing a path
    const nx = v0.next || {}, gaps = [nx.up, nx.down].filter(p => p != null).map(p => ({level: p, times: Math.abs(p - v0.price) / v0.atr})).sort((a, b) => a.times - b.times);
    if (!done && (!best || (!v0.setup && gaps[0] && gaps[0].times > FAR))) return {kind: 'none', wait: v0.wait || null, level: gaps[0] ? gaps[0].level : null, times: gaps[0] ? gaps[0].times : null, price: v0.price};
    const ghost = done ? [] : best.ghost, v = done ? v0 : best.v, s = v.setup, entry = v.price, d = s.dir, target = entry + d * spec.need * s.risk;
    const from = v0.setup && v0.setup.dir === d && (done || best.states.every(x => x.setup && x.setup.key === v0.setup.key)) ? T.from : B.length, real = B.slice(from), states = [from < B.length ? T.state(from - 1) : snap(v0)];
    for (let i = from; i < B.length; i++) states.push(T.state(i));
    return scene(spec, B.slice(0, from), real.concat(ghost), states.concat(done ? [] : best.states), {kind: done ? 'now' : 'today', now: real.length, dir: d, entry, stop: s.stop, risk: s.risk, target, missing: done ? [] : best.missing, atr: v0.atr, bias, ends: endings(entry, s.stop, target, seed)}, o);
  }

  /* ── the last times it really happened: from just before the first check to the end ── */
  function replay(spec, B, o, spread) {
    const v = W.follow(spec, B, o), R = W.outcomes(v.done, B, spec.need, spread || 0).list.filter(x => x.r != null), out = [];
    return {n: R.length, won: R.filter(x => x.r > 0).length, days: Math.max(1, (B[B.length - 1].time - B[0].time) / 86400), avg: R.length ? R.reduce((a, x) => a + x.r, 0) / R.length : null,
      at: i => {                                                                               // i = 0 is the latest
        const x = R[R.length - 1 - i]; if (!x) return null; if (out[i]) return out[i];
        const w = W.follower(spec, o), S = [], keep = Math.max(0, x.i - 230); B.slice(0, x.i + 1).forEach((b, i) => { w.step(b); S.push(i < keep ? null : snap(w.read())); });
        const key = S[x.i].setup && S[x.i].setup.key; let a = x.i; while (a > keep + 1 && S[a - 1].setup && S[a - 1].setup.key === key) a--;
        const from = Math.max(keep + 1, a - 2), last = Math.min(B.length - 1, x.end), d = x.d, target = x.entry + d * spec.need * x.risk;
        return out[i] = scene(spec, B.slice(0, from), B.slice(from, x.i + 1), S.slice(from - 1, x.i + 1), {kind: 'real', dir: d, entry: x.entry, stop: x.stop, risk: x.risk, target, missing: [], atr: v.atr, r: x.r, after: B.slice(x.i + 1, last + 1), at: x.t, endAt: B[last].time + o.tfSec}, o);
      }};
  }

  /* One story: the candles before it, the candles it adds, the plan after each, and the moments worth a sentence.
     x.now: how many of the added candles are real (today's story can start before today's price). */
  function scene(spec, before, added, states, x, o) {
    const f = o.fmt, name = o.name || 'Price', tf = o.tfName || '', up = x.dir > 0, beats = [], first = states[0], end = states[states.length - 1], past = x.kind === 'real', K = states.length - 1, now = past ? K : x.now || 0;
    const say = (k, id, text, part) => beats.push({k, id: id || null, text, part: part || null}), A = spec.anchor, chart = spec.market.filter(q => q.required), ruleOf = k => spec.market.find(q => q.kind === k);
    const key = end.setup ? end.setup.key : null, ours = v => !!(v.setup && v.setup.key === key);       // one setup, start to finish: an earlier one on the chart is not part of this story
    const won = {}, open = added.length ? added[0].time : Infinity, am = ruleOf(A), mk = am && end.checks[am.id] && end.checks[am.id].mark, nx = first.next && (up ? first.next.up : first.next.down);
    const lv = mk && mk.price != null && mk.t0 < open ? mk.price : nx;                          // the level that really breaks, when it was already on the chart
    const side = up ? 'above' : 'below', cap = t => t.charAt(0).toLowerCase() + t.slice(1);
    const need = {
      bos: () => lv == null ? `First, price has to step back and leave a clear ${up ? 'high' : 'low'}. Then ${tf ? `a ${tf} candle` : 'a candle'} has to close ${side} it. That is the break of structure.` : `First, ${tf ? `a ${tf} candle` : 'a candle'} has to close ${side} ${f(lv)}. That is the break of structure.`,
      choch: () => A === 'sweep' ? 'Now price has to turn: a close past its last small swing.' : `First, a candle has to close ${side} ${lv == null ? 'the last clear swing' : f(lv)}. That is the change of character.`,
      sweep: () => `First, price has to poke ${up ? 'below' : 'above'} ${lv == null ? 'a clear ' + (up ? 'low' : 'high') : f(lv)} and close back inside. That is the sweep.`,
      gap: () => 'Now a strong candle has to push away and leave a gap behind it.', break: () => `First, a candle has to close ${side} ${lv == null ? 'the last clear swing' : f(lv)}.`,
      zone: c => `Do not chase it. Your plan waits for price to come back${c && c.mark ? ` to between ${f(c.mark.bottom)} and ${f(c.mark.top)}` : ''}.`,
      gapback: () => 'Do not chase it. Wait for price to come back to the gap.', blockback: () => 'Do not chase it. Wait for price to come back to the order block.', ema: () => 'Price also has to be on the right side of the average.', chase: () => 'Now wait for a calm candle, close to the level.'};
    const got = {bos: 'Break of structure', choch: 'Change of character', sweep: 'Sweep', block: 'Order block', zone: 'Entry zone', gapback: 'Back at the gap', blockback: 'Back at the block', htf: 'Bigger picture', chase: 'Not chasing', ema: 'Average'};
    const told = (q, c) => q.kind === 'gap' ? `A ${cap(c.why)}` : `${got[q.kind]}: ${cap(c.why)}`;
    const asked = {}, askFor = (k, st) => {                                                      // the next thing it waits for, said once
      const q = !ours(st) ? am || {kind: A, id: '_'} : chart.filter(z => !won[z.id] && !['htf', 'block'].includes(z.kind)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0];
      if (!q || asked[q.id] || !need[q.kind]) return; asked[q.id] = 1; say(k, null, need[q.kind](st.checks[q.id]), 'ask');
    };
    const here = k => { say(k, null, x.kind === 'now' ? `That is now. ${name} is at ${f(states[k].price)}, and the chart part of your plan is complete.` : `That is where ${name} is now: ${f(states[k].price)}.`, 'now'); };
    if (now && !past) say(0, null, `This one has already started. ${name} was at ${f(first.price)}.`, 'start');
    else say(0, null, `${name} ${past ? 'was' : 'is'} at ${f(first.price)}. ${past ? 'Nothing had happened yet.' : 'Nothing has happened yet, so there is nothing to trade.'}`, 'start');
    if (!now || past) askFor(0, first);
    for (let k = 1; k <= K; k++) {
      const st = states[k], mine = ours(st), hit = mine ? spec.market.filter(q => st.checks[q.id] && st.checks[q.id].ok && !won[q.id]) : [], off = Object.keys(won).filter(id => !(mine && st.checks[id] && st.checks[id].ok));
      off.forEach(id => { delete won[id]; delete asked[id]; });
      const upto = k <= now ? now : K, stays = q => { for (let i = k; i <= upto; i++) if (!(ours(states[i]) && states[i].checks[q.id] && states[i].checks[q.id].ok)) return false; return true; };      // in and out of a zone is not a story: only the tick that holds is told
      const seen = off.map(id => spec.market.find(q => q.id === id)).filter(q => !['htf', 'chase'].includes(q.kind));
      if (seen.length && (seen.length > 1 || k > now)) say(k, seen[0].id, seen.length > 1 ? 'That setup failed, so its ticks come off.' : `${got[seen[0].kind] || 'The gap'}: no longer true, so that tick comes off.`, 'off');
      if (hit.length) { hit.forEach(q => { won[q.id] = true; }); const main = hit.filter(q => q.kind !== 'htf' && q.kind !== 'chase' && stays(q)), show = main.length ? main.concat(hit.filter(q => q.kind === 'htf')) : hit; if (main.length || (k === K && hit.length)) say(k, show[0].id, show.map(q => told(q, st.checks[q.id])).join('. ') + '.', 'tick'); }
      if (k === now && !past) here(k);
      if (k < K && (past || k >= now) && (hit.length || off.length || k === now)) askFor(k, st);
    }
    if (!past && x.kind === 'now' && !K) here(0);
    const miss = x.missing.map(id => spec.market.find(q => q.id === id));
    say(K, spec.stop ? spec.stop.id : null, `The stop ${past ? 'belonged' : 'goes'} at ${f(x.stop)}, just past the level that proves the idea wrong.`, 'stop');
    say(K, null, `The target ${past ? 'was' : 'is'} ${spec.need} times that far: ${f(x.target)}.`, 'target');
    const day = o.others || []; if (day.length) say(K, null, `${day.length === 1 ? 'One check' : `${day.length} checks`} only the day can answer: ${day.join('; ')}.`, 'day');
    if (miss.length) say(K, miss[0].id, `One thing is still missing: ${(end.checks[miss[0].id].wait || miss[0].text).replace('. This setup is', ', but this setup is')}. So this is not a trade today, unless that changes.`, 'missing');
    else say(K, null, past ? `That ${tf ? tf + ' ' : ''}close completed the plan. A trader following it could enter here.` : x.kind === 'now' ? 'Read your plan once more. If you agree with it, you can enter.' : 'If exactly this happens, your plan is complete, and you can enter.', 'enter');
    if (past) say(K, null, x.r > 0 ? `This one reached the target: +${spec.need}R.` : 'This one hit the stop: −1R. A complete plan can still lose. That is why the risk stays small.', 'end');
    else if (!miss.length) say(K, null, `Then it goes one of two ways: the target, +${spec.need}R, or the stop, −1R.`, 'ends');
    return Object.assign({before, added, states, beats, rules: spec.rules, key}, x, {now});
  }
  return {today, replay, biasOf};
});
