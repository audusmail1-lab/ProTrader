/* PLAN WATCH on the page (window.PLANW): feeds closed candles to plan-watch.js for the active playbook, on its own
   timeframe and in every market it names; hands the ticks to the Plan tab, the Today card and the ticket; draws what it
   found on the chart; speaks up when a setup is one check away and when it is complete.
   It never places, changes or blocks an order. "Apply to trade" fills in side, stop, target and size and opens the ticket; the trader sends it. */
(function () {
  'use strict';
  const W = window.PLAN_WATCH, C = window.DAYCORE;
  if (window.PLANW || !W || !C) return;
  const KEY = 'protrader.planwatch.v1', TOLD = 'protrader.planwatch.told.v1', BARS = 1000, MAXM = 6;
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const load = (k, d) => safe(() => JSON.parse(localStorage.getItem(k)), null) || d;
  let P = Object.assign({on: true, marks: true, tf: {}, hand: {}}, load(KEY, {}));
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (_) {} };
  const WATCH = new Set(), DB = new Map(), RES = new Map(), SPEC = new Map(), LINE = new Map();
  const st = {paid: new Set(), late: new Set(), dead: new Set(), flash: null, redraw: null, attached: false, sig: '', mute: null, box: null};
  const book = () => safe(() => window.TDAY.activeBook(), null);
  const px = (sym, v) => safe(() => otFmtPx(sym, v), null) || String(+(+v).toFixed(5));
  const label = sym => safe(() => PAIR_MAP[sym].label, sym) || sym;
  const day = ms => new Intl.DateTimeFormat('en-CA', {year: 'numeric', month: '2-digit', day: '2-digit'}).format(ms);
  const clock = s => { const ms = s * 1000, hm = new Date(ms).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'}); return day(ms) === day(Date.now()) ? hm : `${new Date(ms).toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'})}, ${hm}`; };

  /* ── what to watch ── */
  const planTf = pb => { const t = String((pb && pb.timeframe) || '').toLowerCase().replace(/\s/g, ''); return W.TF[t] ? t : null; };
  const chartTf = () => { const t = safe(() => S.tf, '15m'); return W.TF[t] ? t : '15m'; };
  const tfFor = pb => { const own = P.tf[pb.id]; return own === 'chart' ? chartTf() : W.TF[own] ? own : planTf(pb) || chartTf(); };
  function spec(pb) {
    const sig = JSON.stringify([pb.rules, pb.minRR, pb.sessions]), hit = SPEC.get(pb.id);
    if (hit && hit.sig === sig) return hit.v;
    const v = W.compile(pb, r => C.measure(r, pb, {}) !== null); v.sig = sig; SPEC.set(pb.id, {sig, v}); return v;
  }
  const watchable = pb => !!pb && spec(pb).market.length > 0;
  let byLabel = null;
  function markets(pb) {
    if (!byLabel) byLabel = new Map(safe(() => PAIRS.flatMap(g => g.items), []).map(p => [p.label.toLowerCase(), p.id]));
    const ids = (pb.markets || []).map(m => byLabel.get(String(m).toLowerCase())).filter(Boolean), here = safe(() => S.sym, null);
    return [...new Set([here, ...ids].filter(Boolean))].slice(0, MAXM);
  }
  const inPlan = (pb, sym) => !(pb.markets || []).length || (pb.markets || []).some(m => String(m).toLowerCase() === label(sym).toLowerCase());

  /* ── closed candles: the chart's own when it shows the same thing, otherwise a quiet request ── */
  function closed(list, sec) { const now = Date.now() / 1000; let n = list.length; while (n && list[n - 1].time + sec > now) n--; return list.slice(Math.max(0, n - BARS), n); }
  function feed(sym, tf) {
    const k = sym + '|' + tf, sec = W.TF[tf], now = Date.now() / 1000; let d = DB.get(k); if (!d) DB.set(k, d = {bars: null, busy: false, next: 0, err: ''});
    const replay = safe(() => REPLAY.active, false);
    if (!replay && sym === safe(() => S.sym) && tf === safe(() => S.tf) && safe(() => ariaHistoryStatus().available, false) && S.candles.length > 80) {
      // a chart candle is only finished once the next one has started. The clock alone cannot say so: a laptop that slept wakes to a half-drawn candle.
      const L = S.candles, z = L[L.length - 2], was = d.bars && d.bars[d.bars.length - 1];
      if (!was || z.time > was.time || (z.time === was.time && was.close !== z.close)) d.bars = L.slice(Math.max(0, L.length - 1 - BARS), -1);
      d.err = ''; if (now < d.bars[d.bars.length - 1].time + 2 * sec + 2) return d;
    }
    const last = d.bars && d.bars.length ? d.bars[d.bars.length - 1].time : 0;
    if ((last && now < last + 2 * sec + 2) || d.busy || now < d.next || !safe(() => S.wsConnected, false)) return d;
    const t = safe(() => derivSym(sym), null); if (!t || !safe(() => typeof FEEDX !== 'undefined')) return d;
    d.busy = true;
    FEEDX.request({ticks_history: t, count: tf === '4h' ? 600 : tf === '1d' ? 400 : BARS, end: 'latest', granularity: sec, style: 'candles', adjust_start_time: 1}, 20000, 2, {key: `plan:${t}:${tf}`}).then(m => {
      const L = closed((m.candles || []).map(c => ({time: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close})), sec);
      if (!L.length) throw new Error('no candles');
      const fresh = L[L.length - 1].time > last; d.bars = L; d.err = ''; d.same = !fresh; d.next = fresh ? 0 : Date.now() / 1000 + Math.min(300, sec / 3);     // a closed market answers with the same candle
    }).catch(() => { d.err = 'Prices did not load. Trying again.'; d.next = Date.now() / 1000 + (safe(() => S.wsConnected, false) ? 20 : 1); }).finally(() => { d.busy = false; setTimeout(tick, 50); });
    return d;
  }
  function trend(sym, tf) {
    const d = feed(sym, tf); if (!d.bars) return null;
    const k = sym + '|' + tf, at = d.bars[d.bars.length - 1].time, hit = LINE.get(k); if (hit && hit.at === at) return hit.v;
    const v = W.trendLine(d.bars, W.TF[tf]); LINE.set(k, {at, v}); return v;
  }
  /* The plan as it stands in one market. */
  function read(pb, sym) {
    const tf = tfFor(pb), s = spec(pb), d = feed(sym, tf), k = `${pb.id}|${sym}|${tf}`;
    if (!d.bars || d.bars.length < 60) return {sym, tf, loading: !d.err, err: d.err || (d.bars ? 'Not enough candles yet.' : ''), checks: {}, met: 0, total: s.market.filter(r => r.required).length, log: [], done: [], setup: null, spec: s};
    const htf = {}; s.htf.forEach(t => { const v = trend(sym, t); if (v) htf[t] = v; });
    const dir = safe(() => TK.side, 'buy') === 'sell' ? -1 : 1, last = d.bars[d.bars.length - 1], sig = [s.sig, last.time, last.close, d.bars.length, s.htf.map(t => (LINE.get(sym + '|' + t) || {}).at).join(), s.anchor ? '' : dir].join('|'), hit = RES.get(k);
    if (hit && hit.sig === sig) return hit;
    const v = W.follow(s, d.bars, {tfSec: W.TF[tf], htf, fmt: x => px(sym, x), dir}); Object.assign(v, {sig, sym, tf, bars: d.bars, htfMap: htf}); RES.set(k, v); return v;
  }

  /* The candle still being drawn, put together from the chart when the chart shows this market in the same or smaller steps. */
  function forming(sym, tf) {
    const sec = W.TF[tf], cs = W.TF[safe(() => S.tf, '')], from = Math.floor(Date.now() / 1000 / sec) * sec;
    if (sym !== safe(() => S.sym) || !cs || cs > sec || sec % cs || safe(() => REPLAY.active, false) || !safe(() => ariaHistoryStatus().available, false)) return null;
    const L = S.candles, c = []; for (let i = L.length - 1; i >= 0 && L[i].time >= from; i--) c.push(L[i]); if (!c.length || c[c.length - 1].time !== from) return null; c.reverse();
    return {time: from, open: c[0].open, close: c[c.length - 1].close, high: Math.max(...c.map(b => b.high)), low: Math.min(...c.map(b => b.low))};
  }
  /* What would change if that candle closed right now. A look ahead for the trader's eyes only: it never ticks, scores or alerts. */
  function soon(pb, v) {
    if (v.loading || v.err || !v.bars) return {}; const f = forming(v.sym, v.tf), last = v.bars[v.bars.length - 1]; if (!f || f.time <= last.time) return {};
    const k = `${v.sym}|${v.tf}`, s = [v.sig, f.time, f.close, f.high, f.low].join('|'), hit = st.soon; if (hit && hit.k === k && (hit.s === s || (hit.v === v && Date.now() - hit.at < 3000))) return hit.out;
    const htf = {}; v.spec.htf.forEach(t => { const x = trend(v.sym, t); if (x) htf[t] = x; }); const z = W.follow(v.spec, v.bars.concat(f), {tfSec: W.TF[v.tf], htf, fmt: x => px(v.sym, x), dir: side()}), out = {};
    v.spec.market.forEach(r => { const a = !!(v.checks[r.id] || {}).ok, b = !!(z.checks[r.id] || {}).ok; if (a !== b && r.kind !== 'chase') out[r.id] = b ? 'on' : 'off'; });
    st.soon = {k, s, v, out, at: Date.now()}; return out;
  }
  /* The line that shows it is alive between candles: when it last looked, when it looks again, how far price is from what it waits for. */
  function beatText(pb) {
    const v = read(pb, S.sym); if (v.err) return v.err; if (v.loading) return ''; const sec = W.TF[v.tf], last = v.bars[v.bars.length - 1].time + sec, now = Date.now() / 1000, left = last + sec - now, T = v.tf.toUpperCase();
    if (left < 0 && lost()) return `No prices reaching the app right now. Last look ${clock(last)}. It catches up by itself.`;
    if (left < -15) return (DB.get(v.sym + '|' + v.tf) || {}).same || safe(() => v.sym === S.sym && ariaHistoryStatus().marketClosed, false) ? `Last look ${clock(last)}. No new ${T} candle since, so this market looks closed.` : `Last look ${clock(last)}. Catching up on the candles since then.`;
    const mins = left > 5400 ? `${Math.floor(left / 3600)} h ${Math.round(left % 3600 / 60)} min` : left > 90 ? `${Math.round(left / 60)} min` : left > 0 ? `${Math.max(1, Math.round(left))} sec` : 'a moment';
    // the price it waits for: a level to close past, a zone to close inside (none away when price is in it), or the level the next check names
    const q = safe(() => otQuote(v.sym), null), p = q && q.ok ? q.last ?? q.bid : v.price, N = v.next || {}, off = [];
    if (!v.setup) { const sw = v.spec.anchor === 'sweep'; if (N.up != null) off.push(sw ? p - N.up : N.up - p); if (N.down != null) off.push(sw ? N.down - p : p - N.down); }      // a sweep starts a buy from below
    else if (!v.setup.complete) { const c = v.spec.market.filter(r => r.required).map(r => v.checks[r.id] || {}).find(x => !x.ok && x.to != null); if (c) off.push(c.band ? Math.max(c.band[0] - p, p - c.band[1]) : Math.abs(c.to - p)); }
    const gap = off.length && p > 0 ? Math.min(...off) : null, there = Object.values(soon(pb, v)).includes('on') || (gap != null && gap <= 0);
    return `Last look ${clock(last)}. Next look in ${mins}, when this ${T} candle closes.${there ? ' Price is there now, and the close decides.' : gap != null ? ` Price is ${px(v.sym, gap)} away from what it waits for.` : ''}`;
  }
  const lost = () => !safe(() => S.wsConnected, false), behind = () => { const v = lost() && safe(() => read(book(), S.sym), null); return !!(v && v.bars) && Date.now() / 1000 > v.bars[v.bars.length - 1].time + 2 * W.TF[v.tf]; };
  function pulse() { nums(); const e = document.querySelector('#planPane [data-pwbeat]'); if (!e || !e.offsetParent) return; safe(() => e.previousElementSibling.classList.toggle('lost', P.on && behind())); const pb = book(), t = pb && P.on && watchable(pb) ? beatText(pb) : ''; if (e.textContent !== t) e.textContent = t; }
  const side = () => safe(() => TK.side, 'buy') === 'sell' ? -1 : 1, ticketStop = () => safe(() => TK.slOn && Number.isFinite(TK.sl) ? TK.sl : null, null);
  /* Everything needed to tell this plan's story in one market: its candles, rules and bigger picture (plan-story-v1.js). */
  function data(pb, sym) {
    const tf = tfFor(pb), s = spec(pb), d = feed(sym, tf), htf = {}; s.htf.forEach(t => { const v = trend(sym, t); if (v) htf[t] = v; });
    return {sym, tf, tfSec: W.TF[tf], spec: s, bars: d.bars && d.bars.length >= 60 ? d.bars : null, htf, waiting: s.htf.some(t => !htf[t]), err: d.err, fmt: x => px(sym, x), label: label(sym)};
  }
  /* ── ticks for the checklist (day-core.js checklist reads ctx.watch) ── */
  function ctx(pb, sym) {
    if (!P.on || !watchable(pb)) return null;
    const v = read(pb, sym), out = {}, ahead = sym === safe(() => S.sym) ? soon(pb, v) : {};
    // still to come is not the same as wrong: only a trend against the setup, or a stop in the wrong place, reads as a no
    v.spec.market.forEach(r => { const c = v.checks[r.id]; out[r.id] = c ? {ok: c.ok ? true : c.ok === false && v.setup && (r.kind === 'htf' || r.kind === 'ema') ? false : null, why: c.ok ? c.why : c.wait || c.why || '', at: c.ok && c.at ? clock(c.at) : null, watch: true, mark: !!c.mark && !!v.setup, soon: ahead[r.id] ? [ahead[r.id], v.tf.toUpperCase()] : null} : {ok: null, why: v.err || 'Reading the candles', watch: true}; });
    if (v.spec.stop) { const sl = ticketStop(), q = W.stopCheck(v.loading ? null : v.setup, side(), sl, x => px(sym, x)); out[v.spec.stop.id] = {ok: q.ok ? true : v.setup && sl != null ? false : null, why: q.why || q.wait, watch: true, mark: !!v.setup}; }
    return out;
  }
  /* A tick changed by hand belongs to the setup it was made on: the next setup starts clean. */
  function noteHand(pb, id) { const v = read(pb, S.sym); P.hand = {pb: pb.id, key: `${S.sym}|${v.setup ? v.setup.key : ''}`, ids: [...new Set((P.hand.pb === pb.id && P.hand.ids || []).concat(id))]}; keep(); }
  function freshHand(pb) {
    if (P.hand.pb !== pb.id || !(P.hand.ids || []).length) return;
    const v = read(pb, S.sym); if (v.loading || v.err || P.hand.key === `${S.sym}|${v.setup ? v.setup.key : ''}`) return;
    const hand = Object.assign({}, window.JPRO.ticketHand(pb.id)); P.hand.ids.forEach(i => delete hand[i]); P.hand = {}; keep();
    window.JPRO.setTicketSelection({playbookId: pb.id, hand}); safe(() => window.JPRO.renderTicketPlaybook());
  }

  /* ── words ── */
  const way = d => d > 0 ? 'buy' : 'sell';
  const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>';
  function headline(v, p) {
    if (p.all) return ['Matches your plan', 'Read your plan, then it is your decision.'];
    if (!v.setup && p.step) return ['Not yet', `Next: ${p.step}`];                     // the trader's own reading comes first
    if (v.err) return ['Not yet', `${p.left ? `Missing: ${p.left}. ` : ''}${v.err}`];
    if (v.loading) return ['Reading the chart', `Loading ${label(v.sym)} ${v.tf.toUpperCase()} candles`];
    if (!v.spec.anchor) return ['Not yet', `Missing: ${p.left}`];
    if (!v.setup) return [v.ended && v.at - v.ended.at < 3 * W.TF[v.tf] ? 'Setup is off' : 'Nothing yet', v.ended && v.at - v.ended.at < 3 * W.TF[v.tf] ? `${v.ended.why} at ${clock(v.ended.at)}. ${v.wait || ''}` : v.wait || 'Waiting for the first check'];
    if (!v.setup.complete && (offer(book(), v) || {}).state === 'go') return ['Your setup is still good', `All chart checks were in at ${clock(v.setup.ok.at)}, and price is still close.`];
    if (v.setup.complete && (offer(book(), v) || {}).state === 'tight') return ['Too small to trade', 'All chart checks are in, but the stop is closer than this market allows.'];
    const hold = v.setup.complete ? offer(book(), v) || {} : {};
    if (hold.state === 'weak') return ['Your setup, but not a strong one', `All chart checks are in, for a ${way(v.setup.dir)}. Setups like this lost a little on average.`];
    if (hold.state === 'cost') return ['Your setup, but it costs too much', `All chart checks are in, for a ${way(v.setup.dir)}. The spread is ${pct(hold.L.cost)} of the stop.`];
    if (hold.state === 'shut' || hold.state === 'wait') return [hold.state === 'shut' ? 'Market closed' : hold.why, hold.state === 'shut' ? `${hold.why}. This setup is from before.` : hold.grade ? 'All chart checks are in. Checking if it is one of the better ones.' : 'This setup is not offered until prices are live again.'];
    if (hold.grade === 'strong') return ['A strong setup is here', `All chart checks are in, for a ${way(v.setup.dir)}, and it is one of the better ones.`];
    if (hold.state === 'over') return ['Setup is over', `${hold.why}. Wait for the next one.`];
    if (v.setup.complete) return ['Your setup is here', `All chart checks are in, for a ${way(v.setup.dir)}.${p.left ? (v.spec.stop && p.left === v.spec.stop.text) || /r:r|reward|\br\b|target/i.test(p.left) ? ' Apply puts the stop and target on.' : ` Left: ${p.left}` : ''}`];
    const w = v.spec.market.find(r => r.required && !(v.checks[r.id] || {}).ok), c = w && v.checks[w.id]; return [`A ${way(v.setup.dir)} setup is forming`, c && c.wait || `Missing: ${p.left}`];
  }
  function short(v, n) { return v.loading ? '…' : v.err ? '!' : v.setup && v.setup.complete ? ({cost: 'Pass', weak: 'Pass', tight: 'Pass', shut: 'Closed', wait: '…', over: 'Over', late: 'Late'}[(offer(book(), v) || {}).state] || 'Ready') : `${v.met}/${n}`; }
  function headHtml(pb) {
    if (!watchable(pb)) return '';
    const tf = tfFor(pb), own = planTf(pb), ct = chartTf(), opts = [...new Set([own, ct, W.TF[P.tf[pb.id]] ? P.tf[pb.id] : null].filter(Boolean))], M = markets(pb), here = S.sym;
    const n = (pb.rules || []).filter(r => r.required !== false).length, chips = P.on && M.length > 1 ? `<div class="pw-mk" role="group" aria-label="Markets in this plan">${M.map(m => { const v = read(pb, m), c = v.setup && v.setup.complete ? (offer(pb, v) || {}).state === 'go' ? 'ok' : '' : v.setup ? 'go' : ''; return `<button type="button" class="${c} ${m === here ? 'here' : ''}" data-dx="pwgo" data-v="${esc(m)}" aria-pressed="${m === here}"><i aria-hidden="true"></i>${esc(label(m))}<b>${short(v, n)}</b></button>`; }).join('')}</div>` : '';
    return `<div class="pw-bar ${P.on ? '' : 'off'}"><span class="pw-live"><i aria-hidden="true"></i>${P.on ? 'Watching' : 'Not watching'}</span>${P.on ? `${opts.length > 1 ? `<select data-dxc="pwtf" aria-label="Timeframe to watch">${opts.map(t => `<option value="${t}" ${t === tf ? 'selected' : ''}>${t.toUpperCase()}${t === tf ? '' : t === own ? ', the plan’s' : t === ct ? ', like the chart' : ''}</option>`).join('')}</select>` : `<b class="pw-tf">${tf.toUpperCase()}</b>`}
      <button type="button" class="pw-t" data-dx="pwbest" aria-pressed="${!P.all}" title="On: setups that cost too much, or that the test says to pass on, are not offered">Best only</button>
      <button type="button" class="pw-t ico" data-dx="pwmarks" aria-pressed="${P.marks}" aria-label="Marks on the chart" title="${P.marks ? 'Hide' : 'Show'} the marks on the chart">${EYE}</button>` : ''}<button type="button" class="pw-t" data-dx="pwon" aria-pressed="${P.on}">${P.on ? 'Stop' : 'Watch my plan'}</button></div>${P.on ? '<p class="pw-beat" data-pwbeat></p>' : ''}${chips}${P.on && !inPlan(pb, here) ? `<p class="pw-out">${esc(label(here))} is not one of this plan’s markets.</p>` : ''}`;
  }
  /* Levels this panel put on the ticket belong to one setup. When that setup is gone they are the wrong levels. */
  const leftOver = v => { const F = st.filled; return !!F && F.sym === v.sym && ticketStop() === F.sl && !v.loading && !v.err && (!v.setup || v.setup.key !== F.key); };
  /* The numbers inside these boxes move with the price, so they are written in by nums(): the button under a finger is never redrawn. */
  const N = (k, sym) => `<span data-pwn="${k}|${esc(sym)}"></span>`;
  const GRID = (v, soon) => `<dl class="pw-nums"><div><dt>${v.setup.dir > 0 ? 'Buy' : 'Sell'} ${soon ? 'near' : 'now'}</dt><dd>${N('at', v.sym)}</dd></div><div><dt>Stop</dt><dd>${N('sl', v.sym)}</dd></div><div><dt>Target</dt><dd>${N('tp', v.sym)}</dd></div><div><dt>Size</dt><dd>${N('size', v.sym)}</dd></div></dl><p class="pw-cost" data-pwcost="${esc(v.sym)}"></p>`;
  /* What stands behind the offer, in one line and without a promise. */
  const broker = () => safe(() => CTR.routing(), false) ? 'cTrader' : safe(() => LIVE.routing(), false) ? 'MT5' : '';
  const proof = (v, O) => O.grade === 'strong' ? `<p class="pw-cost pw-proof"><b>One of the better ones.</b> Tested on 2024 to 2026: picks like this won 3 in 10 at 2.6R and made 0.05R a trade after Deriv’s spread. One trade proves nothing, and 24 losses in a row did happen, so keep each one small.</p>${broker() ? `<p class="pw-cost warn">On ${broker()} you pay its own spread. Over about $${Math.round(O.L.at * .00008 * 2) / 2} on Bitcoin, this edge is gone.</p>` : ''}`
    : O.grade ? '<p class="pw-cost">Not weighed: the price history it needs did not load. Treat it as any other setup.</p>' : `<p class="pw-cost">No edge has been shown on ${esc(label(v.sym))} ${v.tf.toUpperCase()}: this is your plan’s setup, not a better one.</p>`;
  function fillHtml(pb, p) {
    if (!P.on || p.inIt || !watchable(pb)) return '';
    const v = read(pb, S.sym), O = offer(pb, v), old = leftOver(v), off = '<button type="button" class="dx-btn" data-dx="pwclear">Take the stop and target off</button>';
    if (old && !(O && O.state === 'go')) return `<div class="pw-fill">${off}<small>The stop and target on your ticket belong to a setup that is over.</small></div>`;
    if (!O) return '';
    const mine = !old && !!filledHere();
    if (O.state === 'shut' || O.state === 'wait') return `<p class="pw-note"><b>${esc(O.why)}.</b> ${O.state === 'shut' ? 'This setup is from before it closed. Look again when it opens.' : 'The button comes back with them, if the setup is still good.'}</p>${mine ? `<div class="pw-fill">${off}</div>` : ''}`;
    if (O.state === 'weak') return `<div class="pw-fill pw-soonbox"><b>Pass on this one</b><small>All chart checks are in, but setups that looked like this lost a little on average. On Bitcoin’s 1-minute chart about 1 in 4 is worth taking.</small><button type="button" class="dx-btn" data-dx="pwforce">Put it on my ticket anyway</button></div>`;
    if (O.state === 'cost') return `<div class="pw-fill pw-soonbox"><b>Skip this one</b><small>All chart checks are in, but the spread is ${N('cost', v.sym)} of this stop. Over 10%, costs take more than the setup can give back. A bigger timeframe has more room.</small><button type="button" class="dx-btn" data-dx="pwforce">Put it on my ticket anyway</button></div>`;
    if (O.state === 'tight') return `<p class="pw-note"><b>Too small to trade here.</b> The stop would be closer than ${esc(label(v.sym))} allows. A bigger timeframe gives it more room.</p>`;
    if (O.state === 'late' || O.state === 'over') return `<p class="pw-note"><b>${O.state === 'late' ? 'Too late, price has moved.' : 'This one is over.'}</b> ${O.state === 'late' ? `It went ${N('moved', v.sym)} of the stop without you since ${clock(O.at)}. Wait for the next one.` : `${O.why}. Wait for the next one.`}</p>${mine ? `<div class="pw-fill">${off}</div>` : ''}`;
    if (O.state === 'soon') return `<div class="pw-fill pw-soonbox"><b>Get ready</b><small>One check left. If it comes in, the trade would look like this:</small>${GRID(v, true)}<small>Nothing to send yet. The button comes when the candle closes.</small></div>`;
    const sl = ticketStop(), rr = safe(() => TK.tpOn && Number.isFinite(TK.tp) && sl != null ? Math.abs(TK.tp - O.L.at) / Math.abs(O.L.at - sl) : 0, 0);
    if (mine && W.stopCheck(v.setup, side(), sl, String).ok && rr >= v.spec.need - .05) return '<p class="pw-note">It is on your ticket. Nothing has been sent.</p>';
    const room = v.setup.room < v.spec.need ? ` The last ${v.setup.dir > 0 ? 'high' : 'low'} is ${v.setup.room.toFixed(1)}R away, so this target needs a new ${v.setup.dir > 0 ? 'high' : 'low'}.` : '';
    return `<div class="pw-fill"><button type="button" class="dx-btn pri" data-dx="pwapply">${mine || old ? 'Apply again at this price' : 'Apply to trade'}</button>${GRID(v)}${proof(v, O)}<small>Fills your ticket and opens it. You press ${v.setup.dir > 0 ? 'Buy' : 'Sell'} yourself.${room}</small></div>`;
  }
  /* What each check means, for someone still learning it. */
  const TERM = {
    bos: 'A break of structure. Price closed past its last clear high (or low) in the direction it was already going. It says the move is still alive.',
    choch: 'A change of character. The first close past a clear high or low against the old direction. It is the first sign the move may be turning.',
    sweep: 'A sweep. Price pokes past an obvious high or low, where many traders keep their stops, then closes back inside. The poke set those stops off.',
    block: 'An order block. The last candle against the move before the strong push began. Price often comes back to test it. Your plan treats it as good until a candle closes through it.',
    zone: 'The entry zone. How far price has come back into the last move. Waiting for the pullback gives a closer stop than buying the high.',
    gap: 'A fair value gap. Three candles where the middle one was so strong that the first and the third do not touch. The space between them is the gap.',
    gapback: 'The retest. Price comes back to the gap it left behind, so you enter there and not at the end of the push.',
    blockback: 'The retest. Price comes back to the order block, so you enter there and not at the end of the push.',
    htf: 'The bigger picture. Which way the last clear break went on the higher timeframe. A setup with it has the larger move behind it.',
    chase: 'Chasing is entering after price has already run. The stop is then far away and the pullback often comes first.',
    ema: 'A moving average. The average of recent prices, with the newest counting most. Above it, buyers have been stronger lately. Below it, sellers have.',
    stop: 'The stop goes just past the level that proves the idea wrong. If price gets there the setup has failed, so there is no reason to stay.'};
  const ruleOf = (pb, id) => { const s = spec(pb); return s.market.find(r => r.id === id) || (s.stop && s.stop.id === id ? s.stop : null); };
  function rowHtml(pb, row) {
    const r = ruleOf(pb, row.id), m = row.measured; if (!r) return '';
    return `<span class="pw-acts">${row.byHand ? `<button type="button" data-dx="pwauto" data-v="${esc(row.id)}">Let the app check it</button>` : m && m.mark ? `<button type="button" data-dx="pwshow" data-v="${esc(row.id)}">Show on chart</button>` : ''}<button type="button" data-dx="pwterm" data-v="${esc(row.id)}" aria-expanded="${st.term === row.id}">What is this?</button></span>`;
  }
  const termHtml = (pb, id) => { const r = st.term === id && ruleOf(pb, id); return r ? `<p class="pw-term">${esc(TERM[r.kind] || '')}</p>` : ''; };
  const sameDay = t => day(t * 1000) === day(Date.now());
  function moreHtml(pb, part) {
    if (!P.on || !watchable(pb)) return '';
    const v = read(pb, S.sym); if (v.loading || v.err) return '';
    const L = v.log.slice(-7).reverse(), logs = L.length ? part('seen', 'What it has seen', sameDay(L[0].t) ? clock(L[0].t) : '', `<ul class="pw-log">${L.map(x => `<li class="${x.on ? 'on' : 'off'}"><i aria-hidden="true">${x.on ? '✓' : '✕'}</i><span>${esc(x.text)}</span><time>${esc(clock(x.t))}</time></li>`).join('')}</ul>`, true) : '';
    return logs + (v.spec.anchor ? part('mine', 'Setups you applied', '', mineHtml(pb), false) + part('past', 'How this plan did here', '', pastHtml(pb, v), false) : '');
  }
  /* The trader's own results with setups he applied, by market and timeframe: which ones are worth his time. */
  function mineHtml(pb) {
    const G = new Map(); (safe(() => window.TDAY.planTrades(pb), []) || []).forEach(p => { const k = `${p.pair || label(p.sym)} ${String(p.plan.tf).toUpperCase()}${p.plan.grade === 'strong' ? ', strong' : p.plan.grade === 'weak' ? ', passed on' : ''}`, g = G.get(k) || G.set(k, {n: 0, w: 0, r: [], c: []}).get(k); g.n++; if (p.c > 0) g.w++; if (p.r != null && Number.isFinite(p.r)) g.r.push(p.r); if (p.plan.cost != null) g.c.push(p.plan.cost); });
    if (!G.size) return '<p class="dxp-hint">Nothing here yet. Each setup you apply and send is kept here when it closes, by market and timeframe, so you can see which ones work for you.</p>';
    const avg = a => a.reduce((x, y) => x + y, 0) / a.length, L = [...G].sort((a, b) => b[1].n - a[1].n), all = L.reduce((n, x) => n + x[1].n, 0);
    return `<table class="pw-mine"><thead><tr><th scope="col">Setup</th><th scope="col">Trades</th><th scope="col">Won</th><th scope="col">Average</th><th scope="col">Cost</th></tr></thead><tbody>${L.slice(0, 8).map(([k, g]) => `<tr><th scope="row">${esc(k)}</th><td>${g.n}</td><td>${Math.round(100 * g.w / g.n)}%</td><td class="${g.r.length ? avg(g.r) >= 0 ? 'pos' : 'neg' : ''}">${g.r.length ? `${avg(g.r) >= 0 ? '+' : '−'}${Math.abs(avg(g.r)).toFixed(2)}R` : '–'}</td><td>${g.c.length ? pct(avg(g.c)) : '–'}</td></tr>`).join('')}</tbody></table><p class="dxp-hint">Cost is the spread as a share of the stop.${all < 30 ? ' Under 30 trades, luck decides more than the setup does.' : ''}</p>`;
  }
  function pastHtml(pb, v) {
    const q = safe(() => otQuote(v.sym), null), sp = q && q.ok && q.ask > q.bid ? q.ask - q.bid : 0, o = v.past && v.past.sp === sp ? v.past : (v.past = Object.assign(W.outcomes(v.done, v.bars, v.spec.need, sp), {sp})), days = Math.max(1, Math.round((v.bars[v.bars.length - 1].time - v.bars[0].time) / 86400));
    const span = `${label(v.sym)} ${v.tf.toUpperCase()}, last ${days} day${days === 1 ? '' : 's'}`;
    const me = safe(() => window.TDAY.bookScore(pb), null), mine = me && me.count ? `<p class="dxp-hint"><b>Your own trades with this plan:</b> ${me.count}, ${me.winRate}% won${me.avgR == null ? '' : `, ${me.avgR >= 0 ? '+' : '−'}${Math.abs(me.avgR).toFixed(2)}R on average`}.${me.count < 30 ? ` ${30 - me.count} more before that means much.` : ''}</p>` : '';
    if (!o.n) return `<p class="dxp-hint">${esc(span)}: it never completed and finished, so there is nothing to measure yet.</p>${mine}`;
    return `<div class="pw-dots" role="img" aria-label="${o.won} reached the target, ${o.n - o.won} hit the stop">${o.list.filter(x => x.r != null).slice(-40).map(x => `<i class="${x.r > 0 ? 'w' : 'l'}"></i>`).join('')}</div>
      <p class="dxp-hint"><b>${esc(span)}:</b> the chart part completed ${o.list.length} time${o.list.length === 1 ? '' : 's'}. ${o.won} reached ${v.spec.need}R first and ${o.n - o.won} hit the stop first${o.open ? `, ${o.open} still open` : ''}. That is ${o.avg >= 0 ? '+' : '−'}${Math.abs(o.avg).toFixed(2)}R a trade${sp ? ' after today’s spread' : ' before costs'}. ${o.n < 100 ? 'Too few to prove anything either way.' : ''} The past does not promise the next one.</p>${mine}`;
  }

  /* ── the ticket: filled in, never sent ── */
  /* from: an entry other than the price now, for a setup that is not complete yet. */
  function levels(v, from) {
    const q = safe(() => otQuote(v.sym), null), ok = q && q.ok, d = v.setup.dir, e = from != null ? from : ok ? (d > 0 ? q.ask : q.bid) : v.price, risk = d * (e - v.setup.stop); if (!(risk > 0) || !(e > 0)) return null;
    const dp = safe(() => otSpec(v.sym).dp, 5), r = x => +x.toFixed(dp), R = v.spec.need + .1;      // a little over what the plan asks, so a tick of movement does not undo it
    return {sl: r(v.setup.stop), tp: r(e + d * R * risk), dir: d > 0 ? 'buy' : 'sell', at: e, r: R, cost: ok && q.hasSpread !== false && q.ask > q.bid ? W.costOf(q.ask - q.bid, risk) : null, tight: risk < safe(() => otMinDist(v.sym), 0)};
  }
  /* The lot the ticket will work out for itself: the same rules, on the account in use. MT5 sizes on its own side. */
  function sizeOf(sym, L) {
    return safe(() => {
      if (typeof LIVE !== 'undefined' && LIVE.routing()) return null;
      const c = typeof CTR !== 'undefined' && CTR.routing && CTR.routing() ? OT.ctrBudget() : null, on = typeof CTR !== 'undefined' && CTR.routing && CTR.routing(); if (on && !c) return null;
      const z = on ? riskLots(sym, L.at, L.sl, c.base, c.budget) : paperLots(sym, L.at, L.sl, sizeBudget().budget); return z && z.lots > 0 ? {lots: z.lots, money: z.riskPerLot * z.lots, small: z.lots < z.min, cut: z.byMargin ? 'margin' : !on && z.lots >= otSpec(sym).maxLot - 1e-9 ? 'max' : ''} : z ? {small: true} : null;
    }, null);
  }
  const sizeText = z => !z ? 'sized on your ticket' : z.small ? 'below the smallest lot' : `${z.lots} lot${z.lots === 1 ? '' : 's'}`;
  const pct = c => `${c < .1 ? Math.max(1, Math.round(c * 100)) : Math.round(c * 100)}%`;
  function costLine(c) {
    return c == null ? {cls: '', text: 'The spread is not known yet.'} : c <= W.COST ? {cls: 'ok', text: `Cost is fine: the spread is ${pct(c)} of this stop.`}
      : {cls: 'warn', text: c <= .25 ? `Costly: the spread is ${pct(c)} of this stop. Under 10% is better.` : `Very costly: the spread is ${pct(c)} of this stop. A bigger timeframe gives it more room.`};
  }
  const facts = (v, L) => { const z = sizeOf(v.sym, L); return `${L.dir === 'buy' ? 'Buy' : 'Sell'}, stop ${px(v.sym, L.sl)}, target ${px(v.sym, L.tp)} (${L.r.toFixed(1)}R)${z && z.lots ? `, ${sizeText(z)}` : ''}.`; };
  /* An old setup stays on the chart when its market shuts, the candles stop or the connection drops. Until prices are live again it is not offered. */
  function standing(v) {
    if (safe(() => otMarketOpen(v.sym)) === false) return {state: 'shut', why: `${label(v.sym)} is closed now`};
    const q = safe(() => otQuote(v.sym), null), sec = W.TF[v.tf];
    return lost() || !q || !q.ok || q.age > 45000 || Date.now() / 1000 - v.bars[v.bars.length - 1].time - sec > sec + 45 ? {state: 'wait', why: 'Waiting for live prices'} : null;
  }
  /* The stop was reached between two closed candles: by a price just now, or by the candle still being drawn. Once is enough. */
  function touched(v) {
    const s = v.setup, id = `${v.sym}|${v.tf}|${s.key}|${s.ok ? s.ok.at : 0}`; if (st.dead.has(id)) return true; if (!s.ok) return false;
    const q = safe(() => otQuote(v.sym), null), gap = q && q.ok && q.ask > q.bid ? q.ask - q.bid : 0, f = forming(v.sym, v.tf), up = s.dir > 0;
    const hit = q && q.ok && (up ? q.bid <= s.ok.stop : q.ask >= s.ok.stop) || f && f.time >= s.ok.at - 1 && (up ? f.low <= s.ok.stop : f.high + gap >= s.ok.stop); if (hit) { if (st.dead.size > 300) st.dead.clear(); st.dead.add(id); } return !!hit;
  }
  /* ── is it one of the better ones? Only Bitcoin on 1-minute candles has evidence behind an answer (plan-score.js). Everywhere else the
     plan's setups have averaged about nothing before the spread, so there the spread is the only thing to judge. ── */
  const Q = window.PLAN_SCORE, SC = new Map(), ASK = new Map(), BOOK = {'bos,zone,block': 1, 'sweep,choch,chase': 1}, SCORED = {sym: 'cryBTCUSD', tf: '1m'};
  const kinds = v => v.spec.market.filter(r => r.required).map(r => r.kind).join(), scored = v => !!Q && v.sym === SCORED.sym && v.tf === SCORED.tf && !!BOOK[kinds(v)];
  const model = {m: null, busy: false, next: 0}, long = {bars: null, busy: false, next: 0};
  function loadModel() {
    if (model.m || model.busy || Date.now() < model.next) return; model.busy = true;
    fetch('/static/plan-score-btc.json?v=v186-20261229').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => { model.m = Q.load(j); setTimeout(tick, 0); }).catch(() => { model.next = Date.now() + 30000; }).finally(() => { model.busy = false; });
  }
  /* The slow clues need more minutes than the plan does: a few longer requests, then the plan's own closed candles keep it going. */
  function minutes(v) {
    const L = long.bars, B = v.bars, z = L && L[L.length - 1].time;
    if (L && B[0].time <= z + 60) { if (B[B.length - 1].time > z) { let i = B.length - 1; while (i > 0 && B[i - 1].time > z) i--; long.bars = L.concat(B.slice(i)).slice(-Q.KEEP - 500); } return long.bars; }
    if (long.busy || Date.now() < long.next || lost()) return null; const t = safe(() => derivSym(v.sym), null); if (!t || !safe(() => typeof FEEDX !== 'undefined')) return null; long.busy = true;
    // Deriv answers with 2,000 candles at most, so the days before are asked for page by page, oldest last
    const page = (end, K) => FEEDX.request({ticks_history: t, count: 2000, end, granularity: 60, style: 'candles', adjust_start_time: 1}, 20000, 2, {key: `plan:${t}:long:${end}`}).then(m => {
      const now = Date.now() / 1000, first = K.length ? K[0].time : Infinity, more = (m.candles || []).map(c => ({time: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close})).filter(c => c.time < first && c.time + 60 <= now);
      const all = more.concat(K); return more.length > 100 && all.length < Q.KEEP ? page(all[0].time - 1, all) : all;
    });
    page('latest', []).then(K => { if (K.length < Q.NEED) throw new Error('short'); long.bars = K; setTimeout(tick, 0); }).catch(() => { long.next = Date.now() + 20000; }).finally(() => { long.busy = false; });
    return null;
  }
  /* One answer per setup, at the close that finished it. It does not change while the setup is on screen. */
  function gradeOf(v) {
    if (!scored(v) || !v.setup || !v.setup.completedAt) return null; const id = `${v.setup.key}|${v.setup.completedAt}`, hit = SC.get(id); if (hit) return hit;
    loadModel(); const L = minutes(v), T = ['15m', '1h', '4h', '1d'].map(t => trend(v.sym, t)), at = v.setup.completedAt, q = safe(() => otQuote(v.sym), null); if (!ASK.has(id)) { if (ASK.size > 200) ASK.clear(); ASK.set(id, Date.now()); }
    if (!model.m || !L || T.some(t => !t) || !q || !q.ok || !(q.ask > q.bid)) return {state: Date.now() - ASK.get(id) > 45000 && !lost() ? 'unknown' : 'pending'};      // it says so, rather than keep a good setup back for ever
    const i = v.bars.findIndex(b => b.time + 60 === at), j = L.findIndex(b => b.time + 60 === at); if (i < 60 || j < Q.NEED) return {state: 'unknown'};
    const z = W.follow(v.spec, v.bars.slice(0, i + 1), {tfSec: 60, htf: v.htfMap || {}, dir: side()}), s = z.setup; if (!s || s.key !== v.setup.key) return {state: 'unknown'};
    const h = T.map(t => W.dirAt(t, at) || 0), r = Q.score(model.m, L.slice(Math.max(0, j + 1 - Q.KEEP), j + 1), {dir: s.dir, stop: s.stop, atr: z.atr, age: (at - s.since) / 60, room: s.room, last: s.last, at, mit: s.obMitigated, h15: h[0], h1: h[1], h4: h[2], h1d: h[3]});
    const out = r ? {state: r.value - (q.ask - q.bid) / Math.abs(L[j].close - s.stop) > r.line ? 'strong' : 'weak', value: r.value} : {state: 'unknown'}; if (SC.size > 200) SC.clear(); SC.set(id, out); return out;
  }
  const priceOf = v => { const q = safe(() => otQuote(v.sym), null); return q && q.ok ? q.last ?? q.bid : v.price; };
  /* What can be done about this setup now: go (complete, and price is still close), late, over, tight (the stop is closer than
     the market allows, common on 1-minute forex), or soon (one check left and its price is known). null: nothing to offer. */
  function offer(pb, v) {
    if (!v || v.loading || v.err || !v.setup || !v.spec.anchor) return null;
    const k = W.still(v.setup, priceOf(v)), id = `${v.sym}|${v.tf}|${v.setup.key}`, sit = standing(v);
    if (k) {
      const hit = touched(v); if (hit && k.state !== 'over') Object.assign(k, {state: 'over', why: 'Price has already touched the stop'});
      if (k.state === 'over') return k; if (sit) return Object.assign(k, sit);
      if (k.state === 'late') st.late.add(id); else if (st.late.has(id)) { if (k.moved > W.LATE * .6) k.state = 'late'; else st.late.delete(id); }      // one tick back is not a second chance
      if (k.state !== 'go') return k; const L = levels(v), g = gradeOf(v); if (g) k.grade = g.state;
      if (g && g.state === 'pending') return Object.assign(k, {state: 'wait', why: 'Weighing this setup'});
      return !L ? Object.assign(k, {state: 'over', why: 'Price is already past the stop'}) : L.tight ? Object.assign(k, {state: 'tight'}) : L.cost > (st.paid.has(id) ? W.COST * 1.25 : W.COST) && !P.all ? Object.assign(k, {state: 'cost', L}) : g && g.state === 'weak' && !P.all ? Object.assign(k, {state: 'weak', L}) : (st.paid.add(id), Object.assign(k, {L}));
    }
    if (sit) return null;
    const left = v.spec.market.filter(r => r.required && !(v.checks[r.id] || {}).ok), c = left.length === 1 && v.total > 1 ? v.checks[left[0].id] : null; if (!c || c.to == null) return null;
    const p = priceOf(v), L = levels(v, c.band && p >= c.band[0] && p <= c.band[1] ? p : c.to); return L && !L.tight && (P.all || !(L.cost > W.COST)) ? {state: 'soon', L, id: left[0].id, there: v.sym === safe(() => S.sym) && soon(pb, v)[left[0].id] === 'on'} : null;
  }
  /* What this panel put on the ticket, while it is still there untouched. */
  const filledHere = () => { const F = st.filled; return F && F.sym === safe(() => S.sym) && ticketStop() === F.sl ? F : null; };
  function openTicket() { if (safe(() => isMobile(), false)) openMobilePanel('trade'); else { if (safe(() => !WS.st.analysis, false)) WS.toggle('analysis'); setRTab('trade', null); } }
  /* One tap: side, stop, target and size on the ticket, the lines on the chart, the ticket open. Asked again at this very
     moment, because a message can be half a minute old. Nothing here sends an order. */
  function applyNow(sym, wait, anyway) {
    const pb = book(), v = pb && read(pb, sym); if (!v || S.sym !== sym) return;
    const O = v.loading ? null : offer(pb, v); if ((v.loading || O && O.state === 'wait') && wait > 0) return void setTimeout(() => applyNow(sym, wait - 1, anyway), 250);
    if (O && (O.state === 'cost' || O.state === 'weak') && anyway) O.state = 'go';
    const no = t => { showToast(t, 5200); TOUR(); };
    if (!O || O.state !== 'go') return no(O && O.state === 'late' ? `Too late, price has moved ${pct(O.moved)} of the stop since your setup completed. Wait for the next one.` : O && O.state === 'over' ? `${O.why}. Wait for the next one.` : O && (O.state === 'shut' || O.state === 'wait') ? `${O.why}. Nothing was put on your ticket.` : O && O.state === 'cost' ? `The spread is ${pct(O.L.cost)} of this stop, too much to pay. Wait for the next one.` : O && O.state === 'weak' ? 'Setups like this lost a little on average. Wait for a stronger one.' : O && O.state === 'tight' ? `The stop would be closer than ${label(sym)} allows. Wait for a bigger setup.` : 'That setup is over. Wait for the next one.');
    const L = O.L; if (safe(() => TK.type, 'market') !== 'market') safe(() => OT.setType('market'));
    fillLevels(L.sl, L.tp, L.dir); safe(() => OT.setStage('before')); safe(() => OT.sizeToRisk(true));
    st.filled = {sym, key: v.setup.key, sl: TK.sl, pb: pb.id, tf: v.tf, done: O.at, cost: L.cost, grade: O.grade || null}; st.mute = v.setup.key; safe(() => window.TDAY.planRead());
    openTicket(); live(); TOUR(); draw(); safe(() => { let e = document.getElementById('pwTicket'); for (e = e.parentElement; e && e !== document.body; e = e.parentElement) if (e.scrollTop) e.scrollTop = 0; });
  }

  /* ── on the ticket and on the chart: what this setup is worth right now ── */
  function ticketHtml() {
    const F = filledHere(), pb = F && book(); if (!pb || pb.id !== F.pb || !P.on) return '';
    const v = read(pb, F.sym), box = (cls, t, s, b) => `<div class="pw-tk ${cls}"><div><b>${t}</b><span>${s}</span></div>${b || ''}</div>`, off = '<button type="button" class="dx-btn sm" data-dx="pwclear">Take the levels off</button>'; if (v.loading || v.err) return '';
    const dead = !v.setup || v.setup.key !== F.key, k = dead ? null : W.still(v.setup, priceOf(v));
    if (dead || !k || k.state === 'over') return box('bad', 'This setup is over', `${esc(k && k.why || v.ended && v.ended.why || 'The chart has moved on')}. The levels below belong to it.`, off);
    const O = offer(pb, v); if (O && O.state === 'over') return box('bad', 'This setup is over', `${esc(O.why)}. The levels below belong to it.`, off);
    if (O && (O.state === 'shut' || O.state === 'wait')) return box('warn', O.state === 'shut' ? 'Market closed' : 'Waiting for live prices', O.state === 'shut' ? `${esc(O.why)}. These levels are from before.` : 'Do not send on an old price. This updates by itself.', off);
    if (k.state === 'late') return box('warn', 'Price has moved', `${N('moved', F.sym)} of the stop since your setup completed at ${clock(k.at)}.`, off);
    const e = safe(() => OT.entryRef(), null), rr = safe(() => TK.tpOn && Number.isFinite(TK.tp) && e > 0 ? Math.abs(TK.tp - e) / Math.abs(e - TK.sl) : null, null);
    if (rr != null && rr < v.spec.need - .05) return box('', 'From your plan', `Price moved a little, so the target is now ${rr.toFixed(1)}R. <span data-pwcost="${esc(F.sym)}"></span>`, '<button type="button" class="dx-btn sm" data-dx="pwapply">Update</button>');
    return box('ok', 'On your ticket, from your plan', `All chart checks were in at ${clock(k.at)}. <span data-pwcost="${esc(F.sym)}"></span> Nothing is sent until you press ${v.setup.dir > 0 ? 'Buy' : 'Sell'}.`);
  }
  const secsLeft = v => Math.max(0, Math.round(v.bars[v.bars.length - 1].time + 2 * W.TF[v.tf] - Date.now() / 1000));
  /* The chart in front of the trader says it by itself. Not in Quick, not over a page he opened, not when he is in a trade there. */
  const chartSeen = () => !document.hidden && !safe(() => QX.active(), false) && !safe(() => REPLAY.active, false) && !safe(() => window.TDAY.isOpen(), false) && !(safe(() => isMobile(), false) && safe(() => document.getElementById('rightPanel').classList.contains('open'), false)) && safe(() => { const r = document.getElementById('chartWrap').getBoundingClientRect(); return r.width > 220 && r.height > 170; }, false);
  function goHtml() {
    const pb = book(); if (!pb || !P.on || !P.marks || !watchable(pb) || !chartSeen() || !safe(() => window.TDAY.wantsSetup(S.sym), true)) return '';
    const v = read(pb, S.sym), O = offer(pb, v); if (!O || st.mute === v.setup.key || filledHere()) return '';
    const w = v.setup.dir > 0 ? 'Buy' : 'Sell', key = `${v.sym}|${v.tf}`, x = '<button type="button" class="pw-gx" data-dx="pwhide" aria-label="Hide this setup">✕</button>', txt = (t, s) => `<button type="button" class="pw-gt" data-dx="pwopen" data-v="${esc(key)}"><b>${t}</b><span>${s}</span></button>`;
    if (O.state === 'go') return `<div class="go">${txt(O.grade === 'strong' ? `Strong ${w.toLowerCase()} setup` : `${w} setup`, N('brief', v.sym))}<button type="button" class="dx-btn pri" data-dx="pwapply" data-v="${esc(key)}">Apply to trade</button>${x}</div>`;
    if (O.state === 'late') return O.ago <= 2 ? `<div class="late">${txt('Too late, price has moved', 'Wait for the next one')}${x}</div>` : '';
    return O.state === 'soon' && O.there ? `<div class="soon">${txt(`Get ready to ${w.toLowerCase()}`, `Complete if this candle closes here, in ${N('left', v.sym)}${scored(v) ? '. Then it is weighed' : ''}`)}${x}</div>` : '';
  }
  /* Where the pill goes: the corner that hides the fewest candles (the newest count most), and never the entry zone, the stop,
     the drawing bars or the prices written on the chart. It stays there for as long as this setup is on screen. */
  function corner(g) {
    const host = g.parentNode.getBoundingClientRect(), c = document.getElementById('lwChart').getBoundingClientRect(), v = read(book(), S.sym), w = g.offsetWidth, h = g.offsetHeight, ts = CH.chart.timeScale(), right = c.right - safe(() => CH.chart.priceScale('right').width(), 60) - 8, bottom = c.bottom - ts.height() - 8;
    const seen = ['.ohlc-bar', '#dtFav', '#dtFloat', '#dtRail', '.dt-rail', '.qx-bar', '.dx-pop'].map(q => document.querySelector(q)).filter(e => e && e.getClientRects().length).map(e => e.getBoundingClientRect()).filter(r => r.width && r.top < c.bottom && r.bottom > c.top), over = document.querySelector('.ohlc-bar'), oh = over && over.getClientRects().length ? over.getBoundingClientRect() : null, top = Math.max(c.top + 8, oh && oh.bottom < c.top + 130 ? oh.bottom + 8 : 0), left = c.left + 10;
    const Y = p => { const y = CH.candle.priceToCoordinate(p); return y == null ? null : c.top + y; }, L = S.candles, gap = safe(() => ts.options().barSpacing, 6), marks = v.spec.market.map(r => (v.checks[r.id] || {}).mark).filter(m => m && m.type === 'box').map(m => [Y(m.top), Y(m.bottom)]).concat([[Y(v.setup.stop), Y(v.setup.stop)]]).filter(m => m[0] != null && m[1] != null);
    const spots = []; for (const x of [left, right - w, (left + right - w) / 2]) for (const y of [top, bottom - h, bottom - h - 44, top + 44]) spots.push([x, y]);
    const held = st.at && st.at.key === v.setup.key && st.at.w === w ? st.at.i : -1; let best = null;
    spots.forEach(([x, y], i) => {
      let cost = i === held ? 0 : 30; const hit = (a, b, p, q) => x < b && x + w > a && y < q && y + h > p;
      if (x < c.left || y < top - 1 || y + h > bottom + 1) cost += 9000; if (hit(c.left, c.left + 58, c.bottom - ts.height() - 44, c.bottom - ts.height())) cost += 4000;       // the TradingView mark stays readable
      for (const r of seen) if (hit(r.left, r.right, r.top, r.bottom)) cost += 6000;
      for (const m of marks) if (y < Math.max(...m) + 4 && y + h > Math.min(...m) - 4 && x + w > c.left + (c.width * .45)) cost += 700;
      for (let j = L.length - 1, n = 0; j >= 0 && n < 260; j--, n++) { const bx = ts.timeToCoordinate(L[j].time); if (bx == null) continue; const q = c.left + bx; if (q < c.left) break; if (q > x - gap && q < x + w + gap) { const a = Y(L[j].high), b = Y(L[j].low); if (a != null && b != null) cost += Math.max(0, Math.min(b, y + h) - Math.max(a, y)) * (n < 20 ? 3 : 1); } }
      if (!best || cost < best.cost) best = {i, x, y, cost};
    });
    st.at = {key: v.setup.key, w, i: best.i}; g.style.left = `${Math.round(best.x - host.left)}px`; g.style.top = `${Math.round(best.y - host.top)}px`;
    return {x: Math.round(best.x - c.left), y: Math.round(best.y - c.top), w, h};
  }
  const goShown = sym => sym === safe(() => S.sym) && !!goHtml();
  function box(id, host, before, cls) { let e = document.getElementById(id); if (!e) { const h = document.getElementById(host); if (!h) return null; e = document.createElement('div'); e.id = id; e.className = cls; e.setAttribute('role', 'status'); ['pointerdown', 'touchstart', 'wheel'].forEach(t => e.addEventListener(t, x => x.stopPropagation(), {passive: true})); h.insertBefore(e, before ? h.firstElementChild : null); } return e; }
  const put = (e, h) => { if (!e || e._h === h) return; e._h = h; e.innerHTML = h; e.hidden = !h; };
  function nums() {
    const pb = book(), M = new Map(), get = sym => { if (!M.has(sym)) { const v = pb && read(pb, sym), O = v && offer(pb, v); M.set(sym, O ? {v, O, L: O.L, z: O.L ? sizeOf(sym, O.L) : null} : null); } return M.get(sym); }, set = (e, t) => { if (e.textContent !== t) e.textContent = t; };
    document.querySelectorAll('[data-pwn]').forEach(e => {
      const [k, sym] = e.dataset.pwn.split('|'), g = get(sym); if (!g) return; const {v, O, L, z} = g;
      set(e, k === 'moved' ? (O.moved != null ? pct(Math.max(0, O.moved)) : '') : k === 'left' ? `${secsLeft(v)} s` : k === 'cost' ? (L && L.cost != null ? pct(L.cost) : '') : !L ? '' : k === 'at' ? px(sym, L.at) : k === 'sl' ? px(sym, L.sl) : k === 'tp' ? `${px(sym, L.tp)} · ${L.r.toFixed(1)}R` : k === 'size' ? sizeText(z) + (z && z.money && !z.small ? ` · ${safe(() => otMoney(z.money), '')} at risk${z.cut === 'margin' ? ', most your margin allows' : z.cut === 'max' ? ', the biggest this market allows' : ''}` : '') : `${L.r.toFixed(1)}R · ${L.cost == null ? sizeText(z) : `cost ${pct(L.cost)}${L.cost > W.COST ? ', high' : ''}`}`);
    });
    document.querySelectorAll('[data-pwcost]').forEach(e => { const g = get(e.dataset.pwcost), c = g && g.L ? costLine(g.L.cost) : {cls: '', text: ''}; set(e, c.text); e.classList.toggle('ok', c.cls === 'ok'); e.classList.toggle('warn', c.cls === 'warn'); });
  }
  function live() {
    const tk = box('pwTicket', 'otBefore', true, 'pw-tkbox'), th = safe(ticketHtml, ''); put(tk, th); if (tk) tk.parentNode.classList.toggle('pw-on', !!th); const g = box('pwGo', 'chartWrap', false, 'pw-go'), h = safe(goHtml, ''), was = st.box; put(g, h); nums();
    st.box = g && h ? safe(() => corner(g), null) : null; if (JSON.stringify(was) !== JSON.stringify(st.box)) draw();
    // a card about a setup that can no longer be taken goes away by itself
    const C = st.card; if (C && safe(() => window.TDAY.saying(), null) === C.id) { const pb = book(), v = pb && read(pb, C.sym), O = v && v.setup && v.setup.key === C.key ? offer(pb, v) : null; if (!v || !v.loading && (!O || O.state !== 'go')) { st.card = null; safe(() => window.TDAY.hush()); } }
  }
  const toTop = () => { for (let e = document.getElementById('planPane'); e && e !== document.body; e = e.parentElement) if (e.scrollTop) e.scrollTop = 0; };
  const TOUR = () => window.TDAY && window.TDAY.paint && window.TDAY.paint();
  const act = {
    pwon: () => { P.on = !P.on; keep(); tick(); TOUR(); },
    pwmarks: () => { P.marks = !P.marks; keep(); draw(); TOUR(); },
    pwtf: v => { const pb = book(); if (!pb) return; if (v === planTf(pb)) delete P.tf[pb.id]; else P.tf[pb.id] = v; keep(); tick(); TOUR(); },
    pwgo: v => { if (safe(() => PAIR_MAP[v])) { selectPair(v); setTimeout(() => { tick(); TOUR(); toTop(); }, 60); } },
    pwapply: v => { const sym = v ? String(v).split('|')[0] : S.sym; safe(() => window.TDAY.hush()); if (S.sym === sym) return applyNow(sym, 0); if (!safe(() => PAIR_MAP[sym])) return; selectPair(sym); setTimeout(() => applyNow(sym, 24), 80); },
    pwforce: () => { safe(() => window.TDAY.hush()); applyNow(S.sym, 0, true); },
    pwbest: () => { P.all = !P.all; keep(); live(); TOUR(); },
    pwhide: () => { const pb = book(), v = pb && read(pb, S.sym); st.mute = v && v.setup ? v.setup.key : null; live(); },
    pwclear: () => { st.filled = null; OT.consumeLevels(); live(); TOUR(); },
    pwticket: openTicket,
    pwauto: v => { const pb = book(); if (!pb) return; const hand = Object.assign({}, window.JPRO.ticketHand(pb.id)); delete hand[v]; window.JPRO.setTicketSelection({playbookId: pb.id, hand}); safe(() => window.JPRO.renderTicketPlaybook()); TOUR(); },
    pwshow: id => show(id),
    pwterm: id => { st.term = st.term === id ? null : id; TOUR(); },
    pwopen: v => { safe(() => window.TDAY.hush()); const [sym, tf] = String(v).split('|'); if (S.sym !== sym) selectPair(sym); if (S.tf !== tf) safe(() => setTF(tf, [...document.querySelectorAll('.tf-btn')].find(b => b.textContent.trim().toLowerCase() === tf))); if (safe(() => isMobile(), false)) openMobilePanel('plan'); else { if (safe(() => !WS.st.analysis)) WS.toggle('analysis'); setRTab('plan', document.querySelector('.rtab[data-tab=plan]')); } setTimeout(() => { TOUR(); toTop(); }, 80); },
  };

  /* ── on the chart ── */
  const COL = {bos: 'Break', choch: 'Change of direction', sweep: 'Sweep', block: 'Order block', zone: 'Entry zone', gap: 'Gap', gapback: 'Gap', blockback: 'Order block'};
  function draw() { try { if (st.redraw) st.redraw(); } catch (_) {} }
  function xAt(ts, t) {
    const L = S.candles; if (!L.length) return null; let a = 0, b = L.length - 1; if (t <= L[0].time) return ts.timeToCoordinate(L[0].time); while (a < b) { const m = (a + b + 1) >> 1; if (L[m].time <= t) a = m; else b = m - 1; } return ts.timeToCoordinate(L[a].time);
  }
  /* Where a label may go. spots: [x, y, how far that is from the thing it names]. The best one covers the fewest candles
     (the newest count most), no other label, and is close by. It keeps its place unless another is clearly better. */
  function place(spots, w, h, bars, used, area, was) {
    let best = null;
    spots.forEach(([x0, y, far], i) => {
      const x = Math.max(area.left, Math.min(x0, area.right - w)); let cost = far + Math.abs(x - x0) - (i === was ? 14 : 0);
      if (y - h / 2 < area.top || y + h / 2 > area.bottom) cost += 5000;
      for (const u of used) if (x < u.x + u.w + 2 && x + w + 2 > u.x && Math.abs(y - u.y) < h + 1) cost += 3000;
      for (const b of bars) if (b.x > x - b.r && b.x < x + w + b.r) cost += Math.max(0, Math.min(b.low, y + h / 2 + 1) - Math.max(b.high, y - h / 2 - 1)) * b.k;
      if (!best || cost < best.cost) best = {x, y, i, cost};
    });
    return best;
  }
  /* Words on a coloured label: white on a dark colour, dark on a pale one (the green theme's accent is pale). */
  const INKS = new Map();
  function ink(col) {
    if (INKS.has(col)) return INKS.get(col); const m = /^#([0-9a-f]{6})$/i.exec(col), c = m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(x => x <= .03928 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4)) : [0, 0, 0];
    const v = .2126 * c[0] + .7152 * c[1] + .0722 * c[2] > .36 ? '#0b1f1a' : '#fff'; INKS.set(col, v); return v;
  }
  function paint(target) {
    const pb = book(); if (!pb || !P.on || !P.marks || !safe(() => CH.ready && CH.chart, false) || !watchable(pb) || safe(() => REPLAY.active, false)) return;
    const v = read(pb, S.sym); if (!v.setup) return;
    const T = safe(() => CHART_THEME.get(), {}), blue = safe(() => getComputedStyle(document.documentElement).getPropertyValue('--blue').trim(), '') || '#3B82F6', amber = '#D97706', red = T.positionStop || '#DC2626', green = T.positionTarget || '#059669', ts = CH.chart.timeScale(), Y = p => CH.candle.priceToCoordinate(p);
    target.useMediaCoordinateSpace(({context: g, mediaSize: {width, height}}) => {
      const right = width - 4, H = 17, tags = []; g.save(); g.font = '600 11px Geist, system-ui, sans-serif'; g.textBaseline = 'middle';
      const tag = (id, txt, col, spots, to) => tags.push({id, txt, col, spots, to, w: g.measureText(txt).width + 12});
      const line = (x0, x1, y, col, dash, w) => { g.strokeStyle = col; g.lineWidth = w || 1.5; g.setLineDash(dash || []); g.beginPath(); g.moveTo(x0, Math.round(y) + .5); g.lineTo(x1, Math.round(y) + .5); g.stroke(); g.setLineDash([]); };
      const lit = id => st.flash && st.flash.id === id && Date.now() < st.flash.until; st.tags = [];
      v.spec.market.forEach(r => {
        const c = v.checks[r.id], m = c && c.mark; if (!m || (r.kind === 'blockback' && v.spec.market.some(q => q.kind === 'block')) || (r.kind === 'gapback' && v.spec.market.some(q => q.kind === 'gap'))) return;
        const hot = lit(r.id), x0 = xAt(ts, m.t0); if (x0 == null) return;
        if (m.type === 'box') {
          const a = Y(m.top), b = Y(m.bottom); if (a == null || b == null) return; const col = m.soft ? amber : r.kind === 'gap' || r.kind === 'gapback' ? '#7C3AED' : blue, xs = Math.max(0, x0), y = Math.min(a, b), h = Math.max(3, Math.abs(b - a));
          g.globalAlpha = hot ? .28 : m.soft ? .07 : .13; g.fillStyle = col; g.fillRect(xs, y, right - xs, h); g.globalAlpha = c.ok || hot ? 1 : .55; g.strokeStyle = col; g.lineWidth = hot ? 2.5 : 1; g.setLineDash(m.soft ? [5, 4] : []); g.strokeRect(xs + .5, Math.round(y) + .5, right - xs, h); g.setLineDash([]);
          const name = COL[r.kind] + (c.ok ? ' ✓' : ''), w = g.measureText(name).width + 12, spots = [];
          for (const x of [right - w, xs + 3, xs - w - 5]) { spots.push([x, y + (m.soft ? 11 : h - 11 > 10 ? h - 11 : h / 2), 0], [x, y + (m.soft && h > 22 ? h - 11 : 11), 2]); for (let k = 0; k < 6; k++) spots.push([x, y - 11 - k * 19, 6 + k * 19], [x, y + h + 11 + k * 19, 6 + k * 19]); }
          tag(r.id, name, col, spots, {x0: xs, x1: right, y0: y, y1: y + h});
        } else {
          const y = Y(m.price), x1 = xAt(ts, m.t1); if (y == null || x1 == null) return; const e = m.extreme != null ? Y(m.extreme) : null; g.globalAlpha = 1; line(Math.max(0, x0), Math.max(x1, x0 + 24), y, blue, hot ? [] : [2, 3], hot ? 3 : 1.6);
          if (e != null) { g.fillStyle = blue; g.beginPath(); g.arc(x1, e, hot ? 6 : 4, 0, 7); g.fill(); }
          const name = COL[r.kind] + ' ✓', w = g.measureText(name).width + 12, s = m.dir > 0 ? -1 : 1, spots = [], xa = Math.max(0, Math.min(x0, x1));
          for (const x of [xa + 4, xa - w - 5, (xa + x1 - w) / 2, x1 + 6]) for (let k = 0; k < 6; k++) spots.push([x, y + s * (13 + k * 19), k * 19], [x, y - s * (13 + k * 19), 5 + k * 19]);
          tag(r.id, name, blue, spots, {x0: xa, x1: Math.max(x1, x0 + 24), y0: y, y1: y});
        }
      });
      const mine = ticketStop(), set = mine != null && !leftOver(v) && W.stopCheck(v.setup, side(), mine, String).ok;
      if ((v.setup.complete || lit((v.spec.stop || {}).id)) && !(set && safe(() => OT.ticketVisible(), false))) {          // an open ticket draws its own stop and target
        const y = Y(set ? mine : v.setup.stop), x = xAt(ts, v.setup.since);
        const onLine = (id, txt, x, y, col, away) => { const w = g.measureText(txt).width + 12, spots = []; for (const q of [right - w, x + 6, x - w - 5]) { spots.push([q, y, 0]); for (let k = 0; k < 5; k++) spots.push([q, y + away * (13 + k * 19), 6 + k * 19], [q, y - away * (13 + k * 19), 9 + k * 19]); } tag(id, txt, col, spots, {x0: Math.max(0, x), x1: right, y0: y, y1: y}); };
        if (y != null && x != null) { g.globalAlpha = .9; line(Math.max(0, x), right, y, red, [6, 4], 1.4); onLine('stop', set ? 'Your stop' : 'Stop goes here', x, y, red, v.setup.dir > 0 ? 1 : -1); }
        const t = set ? safe(() => TK.tpOn && Number.isFinite(TK.tp) && v.setup.dir * (TK.tp - v.price) > 0 ? Y(TK.tp) : null, null) : null; if (t != null && x != null) { g.globalAlpha = .9; line(Math.max(0, x), right, t, green, [6, 4], 1.4); onLine('target', 'Your target', x, t, green, v.setup.dir > 0 ? -1 : 1); }
      }
      if (tags.length) {
        const L = S.candles, gap = safe(() => ts.options().barSpacing, 6), bars = [], used = [], area = {left: 4, right, top: 48, bottom: height - 4}, held = st.spots && st.spots.key === v.setup.key ? st.spots.at : {}, at = {};
        for (let i = L.length - 1, n = 0; i >= 0 && n < 400; i--, n++) { const x = ts.timeToCoordinate(L[i].time); if (x == null) continue; if (x < -gap) break; if (x > right + gap) continue; bars.push({x, r: gap * .45, high: Y(L[i].high), low: Y(L[i].low), k: n < 14 ? 2.5 : 1}); }
        tags.sort((a, b) => (b.id === 'stop') - (a.id === 'stop') || (b.id === 'target') - (a.id === 'target'));      // the levels that cost money get the first pick
        if (st.box) for (let y = st.box.y + H / 2; y < st.box.y + st.box.h + H / 2; y += H) used.push({x: st.box.x, y: Math.min(y, st.box.y + st.box.h - H / 2), w: st.box.w});       // the labels keep clear of the pill
        tags.forEach(q => { const p = place(q.spots, q.w, H, bars, used, area, held[q.id]); at[q.id] = p.i; used.push({x: p.x, y: p.y, w: q.w}); q.x = p.x; q.y = p.y; });
        st.spots = {key: v.setup.key, at}; st.tags = tags.map(q => ({id: q.id, txt: q.txt, x: q.x, y: q.y, w: q.w, h: H}));
        g.font = '600 11px Geist, system-ui, sans-serif'; g.globalAlpha = 1;
        tags.forEach(q => {      // a label that had to step away points back at what it names
          const t = q.to, ny = Math.max(t.y0, Math.min(q.y, t.y1)), nx = Math.max(t.x0, Math.min(q.x + q.w / 2, t.x1)); if (Math.abs(ny - q.y) < H && nx > q.x - 9 && nx < q.x + q.w + 9) return;
          g.strokeStyle = q.col; g.lineWidth = 1; g.beginPath(); g.moveTo(Math.max(q.x, Math.min(nx, q.x + q.w)), q.y); g.lineTo(nx, ny); g.stroke();
        });
        tags.forEach(q => { g.fillStyle = q.col; g.beginPath(); if (g.roundRect) g.roundRect(q.x, q.y - H / 2, q.w, H, 5); else g.rect(q.x, q.y - H / 2, q.w, H); g.fill(); g.fillStyle = ink(q.col); g.fillText(q.txt, q.x + 6, q.y + .5); });
      }
      g.restore();
    });
  }
  const primitive = {attached: p => { st.redraw = p.requestUpdate; }, detached: () => { st.redraw = null; }, updateAllViews() {}, paneViews() { return [this._v]; }, _v: {zOrder: () => 'top', renderer: () => ({draw: t => { try { paint(t); } catch (_) {} }})}};
  function attach() { if (st.attached || !safe(() => CH.ready && CH.candle && CH.candle.attachPrimitive, false)) return; try { CH.candle.attachPrimitive(primitive); st.attached = true; } catch (_) {} }
  function show(id) {
    const pb = book(), v = pb && read(pb, S.sym); if (!v || !v.setup) return;
    const c = v.checks[id], m = c && c.mark, stop = v.spec.stop && v.spec.stop.id === id; if (!m && !stop) return;
    P.marks = true; keep(); st.flash = {id, until: Date.now() + 2600};
    if (safe(() => isMobile(), false)) mobileSetView('chart');
    const L = S.candles, t0 = m ? m.t0 : v.setup.since; let i = L.findIndex(x => x.time >= t0); if (i < 0) i = L.length - 60;
    safe(() => { const ts = CH.chart.timeScale(), r = ts.getVisibleLogicalRange(); if (!r || i < r.from + 2 || r.to < L.length - 1) ts.setVisibleLogicalRange({from: Math.min(i - 8, L.length - 60), to: L.length + 6}); });
    draw(); setTimeout(draw, 2700);
  }

  /* ── speaking up ── */
  function told(k) { const o = load(TOLD, []); if (o.includes(k)) return true; o.push(k); try { localStorage.setItem(TOLD, JSON.stringify(o.slice(-80))); } catch (_) {} return false; }
  /* Already reading this market's plan: the panel says it, a card would only cover it. */
  const looking = sym => S.sym === sym && !document.hidden && safe(() => { const p = document.getElementById('planPane'), r = p.getBoundingClientRect(); return p.classList.contains('active') && r.width > 40 && r.left < innerWidth && (!isMobile() || document.getElementById('rightPanel').classList.contains('open')); }, false);
  function speak(pb, v) {
    const s = v.setup; if (!s || v.total < 2 || !safe(() => window.TDAY.wantsSetup(v.sym), true)) return;
    const name = `${label(v.sym)} ${v.tf.toUpperCase()}`, base = `${pb.id}|${v.sym}|${v.tf}|${s.key}`, n = v.bars.length;
    if (s.complete && s.fresh) {
      const O = offer(pb, v), L = O && O.L; if (O && O.state === 'wait' || L && L.cost == null && Date.now() / 1000 - s.completedAt < 12) return;      // the price or its spread is a moment away: ask again on the next look
      if (told(base) || !L || O.state !== 'go') return;      // price has already left, or it costs too much: nothing to shout about
      const text = `${facts(v, L)} ${costLine(L.cost).text}`, head = `${O.grade === 'strong' ? 'Strong setup' : 'Your setup is here'}: ${name}`;
      if (goShown(v.sym) && ['hello', 'wrap'].includes(safe(() => window.TDAY.saying(), ''))) safe(() => window.TDAY.hush());      // a greeting makes way for a setup
      const shown = looking(v.sym) || goShown(v.sym) || safe(() => window.TDAY.tell(`pw:${base}`, {t: head, s: `${text} ${O.grade === 'strong' ? 'One of the better ones, not a sure one.' : 'It means this is your setup, not that it will win.'}`, act: ['Apply to trade', 'pwapply', `${v.sym}|${v.tf}`], act2: ['Show me', 'pwopen', `${v.sym}|${v.tf}`], ms: 30000, now: true}), false); if (shown) st.card = {sym: v.sym, key: s.key, id: `pw:${base}`}; if (!shown) safe(() => showToast(`Your setup is here: ${name}, a ${way(s.dir)}. All ${v.total} chart checks are in.`, 6000));
      safe(() => window.ALERT_ENGINE.fire({category: 'price', tag: 'plan:' + base, title: head, body: text, sym: v.sym, noBanner: true, noOsNotify: !document.hidden}));
    } else if (!s.complete && v.total > 2 && v.met === v.total - 1) {
      const lastOn = Math.max(...v.spec.market.map(r => (v.checks[r.id] || {}).ok ? v.checks[r.id].at : 0)); if (lastOn < v.bars[n - 1].time + W.TF[v.tf] || looking(v.sym)) return;
      const left = v.spec.market.find(r => r.required && !(v.checks[r.id] || {}).ok); if (left && (v.checks[left.id] || {}).never || standing(v) || told(base + ':a')) return;      // a check that can no longer come in is not "one to go"
      safe(() => showToast(`${name}: one chart check to go. ${left ? (v.checks[left.id] || {}).wait || left.text : ''}`, 5200));
    }
  }

  function tick() {
    const pb = book(); if (!pb || !P.on || !watchable(pb)) { WATCH.clear(); if (st.sig) { st.sig = ''; draw(); TOUR(); } return; }
    attach(); const M = markets(pb); if (M.join() !== [...WATCH].join()) { WATCH.clear(); M.forEach(m => WATCH.add(m)); }
    if (safe(() => S.wsConnected, false)) M.forEach(m => { if (!safe(() => otQuote(m).ok, true)) safe(() => subscribeTick(m)); });      // no price yet: ask for it (the app's own queue sends it once)
    const L = M.map(m => read(pb, m)); safe(() => freshHand(pb)); L.forEach(v => { if (!v.loading && !v.err && scored(v)) safe(() => { loadModel(); minutes(v); ['15m', '1h', '4h', '1d'].forEach(t => trend(v.sym, t)); }); });      // everything the score needs is there before a setup is
    L.forEach(v => safe(() => speak(pb, v)));
    const sig = pb.id + L.map(v => [v.sym, v.tf, v.sig, v.loading, v.err].join()).join('/'); if (sig !== st.sig) { st.sig = sig; draw(); TOUR(); live(); }
  }
  /* A 1-minute setup is a quarter of its stop away a minute later, so a closed candle is read when the next one starts, not on the
     next round of a slow clock. Markets off the chart are asked for as soon as their candle can be there. */
  function edge() {
    if (document.hidden) return; const L = safe(() => S.candles, []), t = `${safe(() => S.sym)}|${L && L.length ? L[L.length - 1].time : 0}`, m = Math.floor((Date.now() / 1000 - 2.1) / 60);
    if (t !== st.edge || m !== st.min) { st.edge = t; st.min = m; tick(); }
  }
  setInterval(tick, 2000); setInterval(() => { pulse(); live(); }, 1000); setInterval(edge, 250);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); pulse(); live(); } });      // back from another app: catch up at once
  /* What goes into the journal with a trade sent from an applied setup: its timeframe, what the spread cost, how late it was sent. */
  const applied = pbId => { const F = filledHere(); return F && F.pb === pbId ? Object.assign({tf: F.tf, lag: Math.max(0, Math.round(Date.now() / 1000 - F.done))}, F.cost != null ? {cost: +F.cost.toFixed(3)} : {}, F.grade ? {grade: F.grade} : {}) : null; };
  window.PLANW = {watching: WATCH, act, tick, pulse, live, nums, offer: sym => { const pb = book(); return pb && P.on && watchable(pb) ? offer(pb, read(pb, sym || S.sym)) : null; }, applied, ctx, data, markets, place, ink, watchable, headline, headHtml, fillHtml, rowHtml, termHtml, moreHtml, noteHand, state: pb => P.on && watchable(pb) ? read(pb, S.sym) : null, _state: () => ({P, DB, RES, st, read, levels, spec, model, long, SC, gradeOf, minutes})};
})();
