/* PLAN STORY on the page (window.PSTORY): a small chart that plays the trader's own plan out on today's prices, sentence by
   sentence, with the checks ticking as the real plan engine reads them, and then how it really ended the last times.
   One card, shown wherever a [data-pstory] slot is on screen: under today's focus, in the Playbook tab, beside the chart.
   Candles that have not happened are drawn hollow and named as an example. It places no order and fills in no ticket. */
(function () {
  'use strict';
  const W = window.PLAN_WATCH, T = window.PLAN_STORY, C = window.DAYCORE; if (window.PSTORY || !W || !T || !C) return;
  const KEY = 'protrader.planstory.v1', $ = id => document.getElementById(id), safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const NAME = {'XAU/USD': 'Gold', 'XAG/USD': 'Silver', 'BTC/USD': 'Bitcoin', 'ETH/USD': 'Ethereum', 'US Tech 100': 'US Tech 100'};
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches, plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const st = {el: null, sym: null, mode: 'today', nth: 0, sig: '', sc: null, beat: -1, k: 0, part: 1, ends: 0, on: false, raf: 0, hold: 0, view: null, seen: false, plan: ''};
  const book = () => safe(() => window.TDAY.activeBook(), null);
  const when = s => new Date(s * 1000).toLocaleString('en-GB', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
  /* The green theme draws its small charts on white paper, like the trade review. */
  const pal = () => safe(() => CHART_THEME.get(CHART_THEME.name() === 'forest' ? 'light' : undefined), {}) || {};

  /* ── what to tell ── */
  const SHORT = {bos: 'Break', choch: 'Turn', sweep: 'Sweep', gap: 'Gap', block: 'Order block', zone: 'Entry zone', gapback: 'Retest', blockback: 'Retest', htf: 'Bigger picture', chase: 'Not chasing', ema: 'Average', stop: 'Stop'};
  /* Each rule of the plan and what answers it here: the candles, the stop, the target, or only the day itself. */
  function checksOf(pb, spec) {
    return (pb.rules || []).filter(r => r.required !== false).map(r => {
      const q = spec.market.find(x => x.id === r.id); if (q) return {id: r.id, by: 'chart', name: SHORT[q.kind], text: r.text};
      if (spec.stop && spec.stop.id === r.id) return {id: r.id, by: 'stop', name: 'Stop', text: r.text};
      const a = C.measure(r, pb, {rr: null, hasStop: false}), b = C.measure(r, pb, {rr: spec.need, hasStop: true});
      return b && b.ok === true && !(a && a.ok === true) ? {id: r.id, by: 'target', name: `${spec.need}R`, text: r.text} : {id: r.id, by: 'day', name: 'On the day', text: r.text};
    });
  }
  function build() {
    const pb = book(); if (!pb || !window.PLANW || !window.PLANW.watchable(pb)) return {none: pb ? 'plan' : 'book'};
    const M = window.PLANW.markets(pb); if (!M.includes(st.sym)) st.sym = M.find(m => (pb.markets || []).includes(safe(() => PAIR_MAP[m].label))) || M[0];
    const d = window.PLANW.data(pb, st.sym); if (!d.bars || d.waiting) return {pb, M, loading: !d.err, err: d.err};
    const last = d.bars[d.bars.length - 1], sig = [pb.id, d.spec.sig, st.sym, d.tf, last.time, last.close].join('|');
    if (st.data && st.data.sig === sig) return st.data;
    const checks = checksOf(pb, d.spec), q = safe(() => otQuote(st.sym), null), sp = q && q.ok && q.ask > q.bid ? q.ask - q.bid : 0, name = NAME[d.label] || d.label;
    const o = {tfSec: d.tfSec, htf: d.htf, fmt: d.fmt, name, tfName: d.tf.toUpperCase(), seed: Math.floor(last.time / d.tfSec) % 9973 + 7, others: checks.filter(c => c.by === 'day').map(c => c.text)};
    return st.data = {sig, pb, M, d, o, name, checks, today: T.today(d.spec, d.bars, o), past: T.replay(d.spec, d.bars, o, sp), at: last.time + d.tfSec};
  }
  const scene = X => !X || !X.d ? null : st.mode === 'past' ? X.past.at(st.nth) : X.today && X.today.kind !== 'none' ? X.today : null;

  /* ── the card ── */
  function shell() {
    const e = document.createElement('section'); e.className = 'ps'; e.setAttribute('aria-label', 'How your plan plays out');
    e.innerHTML = `<div class="ps-hd"><h4>How your plan plays out</h4><span class="ps-tag"></span></div><div class="ps-mk" role="group" aria-label="Market"></div>
      <div class="ps-tabs" role="group" aria-label="Which story"><button type="button" data-ps="today">Today’s example</button><button type="button" data-ps="past">Real examples</button></div>
      <div class="ps-plot"><canvas></canvas><button type="button" class="ps-big" data-ps="play" aria-label="Play">${ICON.play}</button></div>
      <p class="ps-say" aria-live="polite"></p><div class="ps-checks"></div>
      <div class="ps-ctl"><button type="button" data-ps="back" aria-label="Back one step">${ICON.back}</button><button type="button" class="pri" data-ps="play"></button><button type="button" data-ps="next" aria-label="Next step">${ICON.next}</button><div class="ps-bar" role="img"></div></div>
      <div class="ps-nth"></div><p class="ps-odds"></p><details class="ps-all"><summary>Read every step</summary><ol></ol></details>`;
    e.addEventListener('click', ev => { st.tapAt = performance.now(); const b = ev.target.closest('[data-ps]'); if (b) { ev.preventDefault(); ACT[b.dataset.ps] && ACT[b.dataset.ps](b.dataset.v); } ev.stopPropagation(); });      // the page around it has its own taps
    e.addEventListener('focusin', ev => { st.focus = ev.target; });
    new ResizeObserver(() => { size(); draw(); }).observe(e.querySelector('.ps-plot')); return e;
  }
  const ICON = {play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>', pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>', back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5 9 12l6.5 6.5" class="l"/></svg>', next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5 15 12l-6.5 6.5" class="l"/></svg>'};
  const q = s => st.el.querySelector(s), set = (e, h) => { if (e && e._h !== h) { e.innerHTML = h; e._h = h; } };
  const slot = () => { const L = [...document.querySelectorAll('[data-pstory]')].filter(x => x.offsetParent !== null), dx = $('dx'); return (dx && !dx.hidden ? L.find(x => dx.contains(x)) : null) || (dx && !dx.hidden ? null : L[0]) || null; };
  function mount() {
    const s = slot(); if (!s) { pause(); return; }
    if (!st.el) st.el = shell(); if (st.el.parentNode !== s) { const f = st.focus && st.el.contains(st.focus) && document.activeElement === document.body ? st.focus : null; s.appendChild(st.el); st.where = s.dataset.pstory; size(); if (f && performance.now() - (st.tapAt || 0) < 4000) f.focus({preventScroll: true}); }
    refresh();
  }
  function reset(b) { pause(); st.beat = b == null ? -1 : b; st.view = null; st.done = false; settle(); }
  function refresh() {
    if (!st.el || !st.el.isConnected) return; const X = build(), sc = scene(X), sig = [X.sig, st.mode, st.nth].join('|');
    if (sig !== st.sig && !(st.beat >= 0 && X.sig && st.sig && st.sig.startsWith(X.pb.id + '|'))) { /* a new candle never restarts a story someone is in */ st.sig = sig; st.X = X; st.sc = sc; reset(); }
    paint();
    if (sc && st.where === 'today' && !st.on && st.beat < 0 && !still() && !st.seen && inView()) { const day = new Date().toDateString(); st.seen = true; if (safe(() => localStorage.getItem(KEY)) !== day) { try { localStorage.setItem(KEY, day); } catch (_) {} play(); } }
  }
  const inView = () => { const r = q('.ps-plot').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 40 && !document.hidden; };
  function paint() {
    const X = st.X || {}, sc = st.sc, B = sc ? sc.beats : [], i = st.beat, map = sc && i < 0, cur = i >= 0 ? B[st.on && st.moving && i > 0 ? i - 1 : i] : null;      // the words wait for the candle
    st.el.classList.toggle('empty', !sc);
    set(q('.ps-tag'), !sc ? '' : sc.kind === 'real' ? `Real, ${esc(when(sc.at))}` : sc.kind === 'now' ? 'Happening now' : 'Example, not a forecast');
    set(q('.ps-mk'), (X.M || []).length > 1 ? X.M.map(m => `<button type="button" data-ps="mk" data-v="${esc(m)}" aria-pressed="${m === st.sym}">${esc(NAME[safe(() => PAIR_MAP[m].label, m)] || safe(() => PAIR_MAP[m].label, m))}</button>`).join('') : '');
    st.el.querySelectorAll('.ps-tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.ps === st.mode));
    let t = '';
    if (X.none) t = X.none === 'book' ? 'Choose a playbook first.' : 'This plan has no check the app can read on a chart yet. Write one, like “break of structure” or “4H trend agrees”, and its story appears here.';
    else if (X.loading) t = 'Reading the candles…'; else if (X.err) t = X.err;
    else if (!sc && st.mode === 'past') t = `This plan has not completed on ${X.name} in the last ${Math.round(X.past.days)} days, so there is no real example here yet. Try another market.`;
    else if (!sc) { const n = X.today || {}; t = `${X.name} has nothing within reach right now. ${n.wait ? n.wait.replace(/^Waits for the Asian session to finish$/, 'The Asian session has to finish first').replace(/^Waits for/, 'It needs') + (n.times > 3 ? `, and that is ${Math.round(n.times)} normal candles away` : '') + '. ' : ''}Waiting is the plan.`; }
    else if (map) t = sc.kind === 'real' ? `${X.name}, ${esc(when(sc.at))}: the plan completed here. Press play to see how it got there and how it ended.` : sc.kind === 'now' ? `${X.name}’s chart checks are in right now. Press play to see how it got here.` : sc.now ? `Your plan has started on ${X.name}. Press play to see how it began and what still has to happen.` : `This is what your plan would look like on ${X.name} if it happened today. Press play.`;
    else t = cur.text;
    set(q('.ps-say'), esc(t).replace(/&amp;/g, '&amp;'));
    const S = sc ? sc.states[map ? sc.states.length - 1 : Math.min(st.k, sc.states.length - 1)] : null, P = map ? 9 : i, has = p => map || B.slice(0, i + 1).some(b => b.part === p);
    const on = c => !S ? false : c.by === 'chart' ? !!(S.setup && S.setup.dir === sc.dir && S.checks[c.id] && S.checks[c.id].ok) : c.by === 'day' ? false : has(c.by); void P;
    const L = sc ? X.checks : [], n = map ? 0 : L.filter(on).length;
    set(q('.ps-checks'), sc ? `<b>${n}<small>/${L.length}</small></b>${L.map(c => `<span class="${!map && on(c) ? 'on' : c.by === 'day' ? 'day' : ''}" title="${esc(c.text)}"><i aria-hidden="true">${!map && on(c) ? '✓' : ''}</i>${esc(c.by === 'day' ? (c.text.length > 22 ? c.text.slice(0, 20).trim() + '…' : c.text) : c.name)}</span>`).join('')}` : '');
    const fin = i === B.length - 1; set(q('.ps-ctl .pri'), st.on ? ICON.pause + 'Pause' : ICON.play + (map ? 'Play' : fin ? 'Play again' : 'Carry on')); q('.ps-big').hidden = !map || !sc;
    set(q('.ps-bar'), B.map((b, j) => `<i class="${j <= i ? 'on' : ''}"></i>`).join('')); q('.ps-bar').setAttribute('aria-label', sc ? (map ? `${B.length} steps` : `Step ${i + 1} of ${B.length}`) : ''); q('[data-ps=back]').disabled = !sc || i < 0; q('[data-ps=next]').disabled = !sc || fin;
    set(q('.ps-nth'), sc && st.mode === 'past' && X.past.n > 1 ? `<button type="button" data-ps="older" ${st.nth >= X.past.n - 1 ? 'disabled' : ''}>Older</button><span>${st.nth === 0 ? `The latest of ${X.past.n}` : `${st.nth + 1} of ${X.past.n}`}: <b class="${sc.r > 0 ? 'w' : 'l'}">${sc.r > 0 ? `reached the target, +${sc.states && X.d.spec.need}R` : 'hit the stop, −1R'}</b></span><button type="button" data-ps="newer" ${st.nth ? '' : 'disabled'}>Newer</button>` : '');
    const p = X.past; set(q('.ps-odds'), p && p.n ? `${X.name} ${X.o.tfName}, last ${Math.round(p.days)} days: the chart part completed and finished ${plural(p.n, 'time')}, about ${(p.n / p.days * 7).toFixed(1).replace(/\.0$/, '')} a week. <b>${p.won} reached ${X.d.spec.need}R first, ${p.n - p.won} hit the stop first.</b>${p.n < 100 ? ' Too few to prove anything.' : ''}` : '');
    const d = q('.ps-all'); d.hidden = !sc; if (sc) set(d.querySelector('ol'), B.map((b, j) => `<li class="${j === i ? 'cur' : ''}">${esc(b.text)}</li>`).join(''));
    draw();
  }

  /* ── moving through it: one sentence at a time, the candles up to it first ── */
  function settle() { const sc = st.sc, b = sc && st.beat >= 0 ? sc.beats[st.beat] : null; if (!sc) return; st.k = b ? b.k : sc.states.length - 1; st.part = 1; st.ends = !b || ['ends', 'end'].includes(b.part) ? 1 : 0; st.pulse = 0; st.moving = false; }
  function pause() { cancelAnimationFrame(st.raf); st.raf = 0; if (st.on && st.moving) { st.on = false; settle(); return; } st.on = false; }
  function go(j, anim) {
    const sc = st.sc; if (!sc) return; const from = st.beat < 0 ? 0 : st.k; st.beat = Math.max(0, Math.min(sc.beats.length - 1, j)); const b = sc.beats[st.beat];
    if (st.beat === sc.beats.length - 1) finished();
    if (!anim) { settle(); st.view = null; paint(); return; }
    st.k = Math.min(from, b.k); st.part = 1; st.ends = 0; const run = b.k - st.k, real = i => sc.kind === 'real' || i <= sc.now, per = i => Math.max(28, Math.min(real(i) ? 110 : 330, (real(i) ? 2600 : 4200) / Math.max(1, run))); let t0 = performance.now(), last = t0; const read = 1200 + b.text.length * 38;
    let phase = run > 0 ? 'move' : 'say'; st.moving = run > 0; if (phase === 'say') { st.pulse = t0; } paint();
    const step = now => {
      if (!st.on || !st.el.isConnected) return pause();
      if (phase === 'move') { const p = per(st.k + 1); st.part = Math.min(1, (now - last) / p); if (st.shown !== st.k) { st.shown = st.k; } if (st.part >= 1) { st.k++; last = now; st.part = st.k >= b.k ? 1 : 0; if (st.k >= b.k) { phase = 'say'; st.moving = false; t0 = now; st.pulse = now; } paint(); } }
      else if (['ends', 'end'].includes(b.part) && st.ends < 1) st.ends = Math.min(1, (now - t0) / 2600);
      else if (now - t0 > read + (['ends', 'end'].includes(b.part) ? 2600 : 0)) { if (st.beat < sc.beats.length - 1) return go(st.beat + 1, true); pause(); paint(); return; }
      draw(now); st.raf = requestAnimationFrame(step);
    };
    cancelAnimationFrame(st.raf); st.raf = requestAnimationFrame(step);
  }
  function play() { const sc = st.sc; if (!sc) return; if (st.on) { pause(); paint(); return; } const again = st.beat >= sc.beats.length - 1; if (again) { st.sig = ''; st.beat = -1; refresh(); if (!st.sc) return; } st.on = true; if (again || st.beat < 0) { st.beat = -1; st.k = 0; st.view = null; } if (still()) { st.on = false; go(st.beat + 1, false); return; } go(st.beat < 0 ? 0 : st.beat + 1, true); }
  /* Watching a plan play out to the end is reading it. */
  function finished() { if (!st.done) { st.done = true; safe(() => window.TDAY.did('playbook')); } }
  const ACT = {
    play, back: () => { pause(); if (st.beat <= 0) { reset(); paint(); } else go(st.beat - 1, false); }, next: () => { pause(); go(st.beat + 1, false); },
    today: () => pick('today'), past: () => pick('past'), mk: v => { st.sym = v; st.nth = 0; st.sig = ''; pause(); refresh(); },
    older: () => { st.nth++; st.sig = ''; pause(); refresh(); }, newer: () => { st.nth = Math.max(0, st.nth - 1); st.sig = ''; pause(); refresh(); }};
  function pick(m) { st.mode = m; st.nth = 0; st.sig = ''; pause(); refresh(); }

  /* ── the picture ── */
  function size() { if (!st.el) return; const c = q('canvas'), r = q('.ps-plot').getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1); if (!(r.width > 0)) return; const w = Math.round(r.width * d), h = Math.round(r.height * d); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } st.box = {w: r.width, h: r.height, d}; }
  function draw(now) { if (st.el && st.box && st.el.isConnected) try { picture(now || performance.now()); } catch (e) { st.bad = String(e && e.stack || e); } }
  function picture(now) {
    const {w, h, d} = st.box, c = q('canvas'), g = c.getContext('2d'), p = pal(), light = p.mode === 'light', sc = st.sc, X = st.X || {}; g.setTransform(d, 0, 0, d, 0, 0); g.fillStyle = p.canvasBg || '#FFFFFF'; g.fillRect(0, 0, w, h);
    const css = getComputedStyle(st.el), V = n => css.getPropertyValue(n).trim(), text = p.text || '#64748b', blue = light ? p.priceLine || '#1D4ED8' : V('--blue') || '#2563eb', amber = light ? '#B45309' : '#D97706', up = p.up || '#26A69A', down = p.down || '#EF5350', green = p.positionTarget || '#059669', red = p.positionStop || '#DC2626';
    const bars = sc ? sc.before.concat(sc.added) : X.d ? X.d.bars : null; if (!bars) return;
    const axis = (g.font = '600 11px Geist, system-ui, sans-serif', Math.ceil(g.measureText(X.d.fmt(bars[bars.length - 1].high)).width) + 13), top = 14, bot = 14, pw = w - axis, n0 = sc ? sc.before.length : bars.length, map = sc && st.beat < 0, k = sc ? st.k : 0, tail = sc && (st.ends || map) ? 1 : 0, endN = sc ? sc.kind === 'real' ? Math.min(60, sc.after.length) : 16 : 4;
    const wide = w > 460, ctx = sc ? room(sc, bars, wide ? 34 : 22) : wide ? 44 : 26, all = sc ? sc.added.length : 0, cap = Math.floor(pw / 3.4), N = Math.min(cap, ctx + all + endN + 2), head = n0 + k, start = Math.max(0, Math.min(n0 - ctx, bars.length), head + (tail ? endN : Math.min(endN, 9)) + 2 - N), sw = pw / N, bw = Math.max(1.6, Math.min(11, sw * .66)), x = i => (i - start + .5) * sw;
    const shown = sc ? n0 + k : bars.length, S = sc ? sc.states[Math.min(k, sc.states.length - 1)] : null, has = q => map || (st.beat >= 0 && sc.beats.slice(0, st.beat + 1).some(b => b.part === q));
    // the price window follows the story and never jumps
    let lo = Infinity, hi = -Infinity; const see = (...L) => L.forEach(v => { if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    for (let i = start; i < Math.min(bars.length, shown + (sc && st.part < 1 ? 1 : 0)); i++) see(bars[i].low, bars[i].high);
    const lv = sc && !sc.now && sc.kind === 'today' && !(S && S.setup && S.setup.dir === sc.dir) ? trigger(sc) : !sc && X.today && X.today.level != null && X.today.times < 14 ? X.today.level : null; see(lv);
    if (sc && S && S.setup && S.setup.dir === sc.dir) Object.values(S.checks).forEach(c => { const m = c && c.mark; if (m && m.type === 'box') see(m.top, m.bottom); });
    if (sc && has('stop')) see(sc.stop); if (sc && has('target')) see(sc.target); if (sc && tail && sc.kind === 'real') sc.after.slice(0, endN).forEach(b => see(b.low, b.high));
    if (!(hi > lo)) return; const pad = (hi - lo) * .1; lo -= pad; hi += pad; const v = st.view; if (!v || !st.on) st.view = {lo, hi}; else { const e = 1 - Math.pow(.001, Math.min(60, now - (st.tick || now)) / 420); v.lo += (lo - v.lo) * e; v.hi += (hi - v.hi) * e; } st.tick = now;
    const y = P => top + (st.view.hi - P) / (st.view.hi - st.view.lo) * (h - top - bot), f = X.d.fmt;
    // the grid and its prices
    g.font = '11px Geist, system-ui, sans-serif'; g.textBaseline = 'middle'; const span = st.view.hi - st.view.lo, raw = span / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), stp = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw) || raw, pegs = [];
    for (let P = Math.ceil(st.view.lo / stp) * stp; P < st.view.hi; P += stp) { const Y = y(P); g.strokeStyle = p.grid || 'rgba(120,130,150,.12)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, Math.round(Y) + .5); g.lineTo(pw, Math.round(Y) + .5); g.stroke(); pegs.push([P, Y]); }
    // what has not happened stands on a tinted ground
    const cut = sc ? sc.kind === 'today' ? n0 + sc.now : sc.kind === 'now' ? bars.length : null : null, tags = [], F = '600 11px Geist, system-ui, sans-serif';
    if (cut != null && x(cut) < pw) { const X0 = Math.max(0, x(cut) - sw / 2); g.fillStyle = light ? 'rgba(37,99,235,.045)' : 'rgba(96,165,250,.06)'; g.fillRect(X0, 0, pw - X0, h); g.strokeStyle = text; g.globalAlpha = .55; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(Math.round(X0) + .5, 0); g.lineTo(Math.round(X0) + .5, h); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; g.fillStyle = text; g.font = '600 10.5px Geist, system-ui, sans-serif'; g.textAlign = 'right'; if (X0 > 34) g.fillText('Now', X0 - 6, h - 9); g.textAlign = 'left'; if (pw - X0 > 70) g.fillText('Example', X0 + 7, h - 9); }
    const flat = (x0, x1, P, col, dash, lw) => { const Y = Math.round(y(P)) + .5; g.strokeStyle = col; g.lineWidth = lw || 1.5; g.setLineDash(dash || []); g.beginPath(); g.moveTo(Math.max(0, x0), Y); g.lineTo(Math.min(pw, x1), Y); g.stroke(); g.setLineDash([]); }, tag = (id, txt, col, spots, to) => { g.font = F; tags.push({id, txt, col, spots, to, w: g.measureText(txt).width + 12}); };
    const at = t => { let a = 0, b = bars.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (bars[m].time <= t) a = m; else b = m - 1; } return x(a); }, fresh = st.pulse && now - st.pulse < 900 ? 1 - (now - st.pulse) / 900 : 0, cur = st.beat >= 0 && sc ? sc.beats[st.beat] : null;
    const around = (Y, w0, xs, first) => { const L = []; for (const X1 of xs) { L.push([X1, Y + first * 13, 0], [X1, Y - first * 13, 4]); for (let j = 1; j < 6; j++) L.push([X1, Y + first * (13 + j * 19), j * 19], [X1, Y - first * (13 + j * 19), 4 + j * 19]); } return L; };
    if (lv != null) { flat(0, pw, lv, blue, [6, 4], 1.5); const sweep = X.d.spec.anchor === 'sweep', over = sc ? (sc.dir > 0) !== sweep : lv > X.today.price, txt = sweep ? 'Wick past here' : over ? 'Close above here' : 'Close below here', tw = (g.font = F, g.measureText(txt).width + 12); tag('lv', txt, blue, around(y(lv), tw, [Math.min(pw - tw - 6, x(n0) + 4), 8, pw - tw - 6], over ? -1 : 1), {x0: 0, x1: pw, y0: y(lv), y1: y(lv)}); }
    if (sc && S && S.setup && S.setup.dir === sc.dir) X.d.spec.market.forEach(r => {
      const m = S.checks[r.id] && S.checks[r.id].mark, ok = S.checks[r.id] && S.checks[r.id].ok; if (!m || (r.kind === 'blockback' && X.d.spec.market.some(z => z.kind === 'block')) || (r.kind === 'gapback' && X.d.spec.market.some(z => z.kind === 'gap'))) return; const hot = cur && cur.part === 'tick' && (cur.ids || [cur.id]).includes(r.id) ? fresh : 0, nm = SHORT[r.kind] + (ok ? ' ✓' : ''); g.font = F; const tw = g.measureText(nm).width + 12;
      if (m.type === 'box') { const col = m.soft ? amber : r.kind === 'gap' ? '#7C3AED' : blue, X0 = Math.max(0, at(m.t0)), Y0 = y(m.top), H = Math.max(3, y(m.bottom) - Y0); g.globalAlpha = (m.soft ? .09 : .15) + hot * .25; g.fillStyle = col; g.fillRect(X0, Y0, pw - X0, H); g.globalAlpha = ok ? 1 : .6; g.strokeStyle = col; g.lineWidth = 1 + hot * 2; g.setLineDash(m.soft ? [5, 4] : []); g.strokeRect(X0 + .5, Math.round(Y0) + .5, pw - X0 - 1, H); g.setLineDash([]); g.globalAlpha = 1; const sp = []; for (const X1 of [pw - tw - 4, X0 + 3, X0 - tw - 5]) { sp.push([X1, Y0 + 11, 0], [X1, Y0 + H - 11, 1]); for (let j = 0; j < 6; j++) sp.push([X1, Y0 - 11 - j * 19, 6 + j * 19], [X1, Y0 + H + 11 + j * 19, 6 + j * 19]); } tag(r.id, nm, col, sp, {x0: X0, x1: pw, y0: Y0, y1: Y0 + H}); }
      else { const X0 = at(m.t0), X1 = Math.max(at(m.t1), X0 + 20), Y0 = y(m.price); flat(X0, X1, m.price, blue, hot ? [] : [2, 3], 1.6 + hot * 2); if (m.extreme != null) { g.fillStyle = blue; g.beginPath(); g.arc(at(m.t1), y(m.extreme), 4 + hot * 3, 0, 7); g.fill(); } tag(r.id, nm, blue, around(Y0, tw, [X0 + 4, X0 - tw - 5, X1 + 6], m.dir > 0 ? -1 : 1), {x0: Math.max(0, X0), x1: X1, y0: Y0, y1: Y0}); }
    });
    // candles: solid when real, hollow when they are only an example
    const boxes = [], one = (b, i, ghost, part) => { const X1 = x(i), o = b.open, cl = part < 1 ? o + (b.close - o) * part : b.close, H = part < 1 ? Math.max(o, cl) + (b.high - Math.max(o, b.close)) * part : b.high, L = part < 1 ? Math.min(o, cl) - (Math.min(o, b.close) - b.low) * part : b.low, col = cl >= o ? up : down, a = y(Math.max(o, cl)), z = Math.max(1, y(Math.min(o, cl)) - a); g.strokeStyle = col; g.lineWidth = Math.max(1, Math.min(1.4, sw * .16)); g.beginPath(); if (ghost) { g.moveTo(X1, y(H)); g.lineTo(X1, a); g.moveTo(X1, a + z); g.lineTo(X1, y(L)); } else { g.moveTo(X1, y(H)); g.lineTo(X1, y(L)); } g.stroke(); g.fillStyle = col; if (ghost) { g.globalAlpha = .16; g.fillRect(X1 - bw / 2, a, bw, z); g.globalAlpha = 1; if (bw > 3) g.strokeRect(X1 - bw / 2 + .5, a + .5, bw - 1, Math.max(1, z - 1)); else g.fillRect(X1 - bw / 2, a, bw, z); } else g.fillRect(X1 - bw / 2, a, bw, z); boxes.push({x: X1, r: bw / 2 + 1, high: y(H), low: y(L), k: i > shown - 14 ? 2.5 : 1}); };
    for (let i = Math.max(0, start); i < Math.min(shown, bars.length); i++) one(bars[i], i, !!bars[i].ghost, 1);
    if (sc && st.part < 1 && st.part > 0 && bars[shown]) one(bars[shown], shown, !!bars[shown].ghost, st.part);
    // the order, then the two ways it can end
    const e0 = n0 + all - 1, ex = x(e0);
    if (sc && has('stop')) { flat(ex, pw, sc.stop, red, [6, 4]); g.font = F; const tw = g.measureText('Stop').width + 12; tag('stop', 'Stop', red, around(y(sc.stop), tw, [ex + 6, pw - tw - 4, ex - tw - 6], sc.dir > 0 ? 1 : -1).concat([[pw - tw - 4, y(sc.stop), 1]]), {x0: ex, x1: pw, y0: y(sc.stop), y1: y(sc.stop)}); }
    if (sc && has('target')) { flat(ex, pw, sc.target, green, [6, 4]); g.font = F; const tw = g.measureText('Target').width + 12; tag('target', 'Target', green, around(y(sc.target), tw, [ex + 6, pw - tw - 4, ex - tw - 6], sc.dir > 0 ? -1 : 1).concat([[pw - tw - 4, y(sc.target), 1]]), {x0: ex, x1: pw, y0: y(sc.target), y1: y(sc.target)}); }
    if (sc && (has('enter') || (map && !sc.missing.length))) { const Y = y(sc.entry), s = sc.dir > 0 ? 1 : -1; g.fillStyle = blue; g.beginPath(); g.arc(ex, Y, 4 + (cur && cur.part === 'enter' ? fresh * 5 : 0), 0, 7); g.fill(); g.strokeStyle = light ? '#fff' : '#0b1220'; g.lineWidth = 1.5; g.stroke(); g.font = F; const nm = sc.dir > 0 ? 'Buy here' : 'Sell here', tw = g.measureText(nm).width + 12; tag('enter', nm, blue, around(Y, tw, [ex + 10, ex - tw - 10, ex - tw / 2], s), {x0: ex, x1: ex, y0: Y, y1: Y}); }
    if (sc && (st.ends > 0 || map) && !sc.missing.length) {
      const u = map ? 1 : st.ends;
      if (sc.kind === 'real') { const L = sc.after.slice(0, endN), m = Math.ceil(L.length * u); L.slice(0, m).forEach((b, i) => one(b, e0 + 1 + i, false, 1)); }
      else [['win', green], ['lose', red]].forEach(([key, col]) => { const L = sc.ends[key], m = u * (L.length - 1), gap = Math.min(sw * 14, pw - ex - 4) / 15; g.strokeStyle = col; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath(); g.moveTo(ex, y(L[0])); for (let i = 1; i <= Math.ceil(m); i++) { const t = Math.min(1, m - i + 1), P = L[i - 1] + (L[i] - L[i - 1]) * t; g.lineTo(ex + (i - 1 + t) * gap, y(P)); } g.stroke(); if (u >= 1) { g.fillStyle = col; g.beginPath(); g.arc(ex + (L.length - 1) * gap, y(L[L.length - 1]), 3.5, 0, 7); g.fill(); } });
    }
    // labels, clear of the candles
    if (tags.length) { const used = cut != null ? [{x: Math.max(0, x(cut) - sw / 2) - 32, y: h - 9, w: 92}] : [], keep = st.held && st.held.sc === sc ? st.held.at : {}, now2 = {}; tags.sort((a, b) => ['enter', 'stop', 'target'].includes(b.id) - ['enter', 'stop', 'target'].includes(a.id)); tags.forEach(t => { const P = window.PLANW.place(t.spots, t.w, 17, boxes, used, {left: 3, right: pw - 2, top: 2, bottom: h - 2}, keep[t.id]); now2[t.id] = P.i; used.push({x: P.x, y: P.y, w: t.w}); const nx = Math.max(t.to.x0, Math.min(P.x + t.w / 2, t.to.x1)), ny = Math.max(t.to.y0, Math.min(P.y, t.to.y1)); if (Math.abs(ny - P.y) > 17 || nx < P.x - 9 || nx > P.x + t.w + 9) { g.strokeStyle = t.col; g.lineWidth = 1; g.beginPath(); g.moveTo(Math.max(P.x, Math.min(nx, P.x + t.w)), P.y); g.lineTo(nx, ny); g.stroke(); } t.x = P.x; t.y = P.y; }); st.held = {sc, at: now2}; st.tags = tags;
      g.font = F; g.textBaseline = 'middle'; tags.forEach(t => { g.fillStyle = t.col; g.beginPath(); g.roundRect(t.x, t.y - 8.5, t.w, 17, 5); g.fill(); g.fillStyle = window.PLANW.ink(t.col); g.fillText(t.txt, t.x + 6, t.y + .5); }); }
    // the axis: quiet pegs, and the price right now
    const L1 = bars[Math.min(shown, bars.length) - 1], P1 = sc && st.part < 1 && bars[shown] ? bars[shown].open + (bars[shown].close - bars[shown].open) * st.part : L1.close, Yp = Math.max(9, Math.min(h - 9, y(P1)));
    g.font = '11px Geist, system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillStyle = text; pegs.forEach(([P, Y]) => { if (Math.abs(Y - Yp) > 13 && Y > 8 && Y < h - 8) g.fillText(f(P), pw + 6, Y); });
    g.fillStyle = blue; g.beginPath(); g.roundRect(pw + 1, Yp - 9, axis - 2, 18, 4); g.fill(); g.fillStyle = window.PLANW.ink(blue); g.font = '600 11px Geist, system-ui, sans-serif'; g.fillText(f(P1), pw + 6, Yp + .5);
  }
  /* How many older candles fit beside a story without making it small. */
  function room(sc, bars, most) {
    if (sc.room && sc.room.most === most) return sc.room.n; let lo = Math.min(sc.stop, sc.target), hi = Math.max(sc.stop, sc.target); sc.added.forEach(b => { lo = Math.min(lo, b.low); hi = Math.max(hi, b.high); });
    const max = (hi - lo) * 1.45; let n = 0; for (let i = sc.before.length - 1; i >= 0 && n < most; i--, n++) { lo = Math.min(lo, sc.before[i].low); hi = Math.max(hi, sc.before[i].high); if (n >= 10 && hi - lo > max) break; }
    sc.room = {most, n}; return n;
  }
  /* The level today's story waits for: the one that breaks (or is swept) in it. */
  function trigger(sc) { const q0 = st.X.d.spec.market.find(z => z.kind === st.X.d.spec.anchor), end = sc.states[sc.states.length - 1], m = q0 && end.checks[q0.id] && end.checks[q0.id].mark, first = sc.states[0].next; return m && m.price != null && m.t0 < (sc.added[0] ? sc.added[0].time : 0) ? m.price : first ? (sc.dir > 0 ? first.up : first.down) : null; }

  setInterval(() => { if (!document.hidden) safe(mount); }, 1500);
  window.addEventListener('protrader:theme', () => setTimeout(() => draw(), 60)); document.addEventListener('visibilitychange', () => { if (document.hidden && st.on) { pause(); if (st.el) paint(); } });
  window.PSTORY = {mount, play, pause, act: ACT, _state: () => st};
})();
