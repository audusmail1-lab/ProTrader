/* PLAN WATCH on the page (window.PLANW): feeds closed candles to plan-watch.js for the active playbook, on its own
   timeframe and in every market it names; hands the ticks to the Plan tab, the Today card and the ticket; draws what it
   found on the chart; speaks up when a setup is one check away and when it is complete.
   It never places, changes or blocks an order. "Put it on my ticket" fills in a stop and a target for the trader to read. */
(function () {
  'use strict';
  const W = window.PLAN_WATCH, C = window.DAYCORE;
  if (window.PLANW || !W || !C) return;
  const KEY = 'protrader.planwatch.v1', TOLD = 'protrader.planwatch.told.v1', APPLIED = 'protrader.planwatch.applied.v1', BARS = 1000, MAXM = 6;
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const load = (k, d) => safe(() => JSON.parse(localStorage.getItem(k)), null) || d;
  let P = Object.assign({on: true, marks: true, aPlusOnly: false, tf: {}, hand: {}}, load(KEY, {}));
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (_) {} };
  const DB = new Map(), RES = new Map(), SPEC = new Map(), LINE = new Map();
  const st = {flash: null, redraw: null, attached: false, sig: '', ctaDismissed: '', ctaSig: ''};
  const htfFor = tf => ({'1m': '1h', '5m': '1h', '15m': '4h', '30m': '4h', '1h': '4h', '2h': '1d', '4h': '1d'}[tf] || null);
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
    const htf = {}; const autoHtf = htfFor(tf);
    s.htf.forEach(t => { const v = trend(sym, t); if (v) htf[t] = v; });
    if (autoHtf && !htf[autoHtf]) { const v = trend(sym, autoHtf); if (v) htf[autoHtf] = v; }
    const dir = safe(() => TK.side, 'buy') === 'sell' ? -1 : 1, last = d.bars[d.bars.length - 1], htfKey = [...new Set([...s.htf, ...(autoHtf ? [autoHtf] : [])])].map(t => (LINE.get(sym + '|' + t) || {}).at).join(), sig = [s.sig, last.time, last.close, d.bars.length, htfKey, s.anchor ? '' : dir].join('|'), hit = RES.get(k);
    if (hit && hit.sig === sig) return hit;
    const v = W.follow(s, d.bars, {tfSec: W.TF[tf], htf, fmt: x => px(sym, x), dir}); Object.assign(v, {sig, sym, tf, bars: d.bars, autoHtf, htfMap: htf}); RES.set(k, v); return v;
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
  function pulse() {
    safe(renderChartCta);
    const e = document.querySelector('#planPane [data-pwbeat]'); if (!e || !e.offsetParent) return;
    safe(() => e.previousElementSibling.classList.toggle('lost', P.on && behind()));
    const pb = book(), t = pb && P.on && watchable(pb) ? beatText(pb) : ''; if (e.textContent !== t) e.textContent = t;
  }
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
    if (v.setup.complete) return ['Your setup is here', `The chart part is complete for a ${way(v.setup.dir)}.${p.left ? ` Left: ${p.left}` : ''}`];
    const w = v.spec.market.find(r => r.required && !(v.checks[r.id] || {}).ok), c = w && v.checks[w.id]; return [`A ${way(v.setup.dir)} setup is forming`, c && c.wait || `Missing: ${p.left}`];
  }
  function short(v, n) { return v.loading ? '…' : v.err ? '!' : v.setup && v.setup.complete ? 'Ready' : `${v.met}/${n}`; }
  function headHtml(pb) {
    if (!watchable(pb)) return '';
    const tf = tfFor(pb), own = planTf(pb), ct = chartTf(), opts = [...new Set([own, ct, W.TF[P.tf[pb.id]] ? P.tf[pb.id] : null].filter(Boolean))], M = markets(pb), here = S.sym;
    const n = (pb.rules || []).filter(r => r.required !== false).length, chips = P.on && M.length > 1 ? `<div class="pw-mk" role="group" aria-label="Markets in this plan">${M.map(m => { const v = read(pb, m), c = v.setup && v.setup.complete ? 'ok' : v.setup ? 'go' : ''; return `<button type="button" class="${c} ${m === here ? 'here' : ''}" data-dx="pwgo" data-v="${esc(m)}" aria-pressed="${m === here}"><i aria-hidden="true"></i>${esc(label(m))}<b>${short(v, n)}</b></button>`; }).join('')}</div>` : '';
    return `<div class="pw-bar ${P.on ? '' : 'off'}"><span class="pw-live"><i aria-hidden="true"></i>${P.on ? 'Watching' : 'Not watching'}</span>${P.on ? `${opts.length > 1 ? `<select data-dxc="pwtf" aria-label="Timeframe to watch">${opts.map(t => `<option value="${t}" ${t === tf ? 'selected' : ''}>${t.toUpperCase()}${t === tf ? '' : t === own ? ', the plan’s' : t === ct ? ', like the chart' : ''}</option>`).join('')}</select>` : `<b class="pw-tf">${tf.toUpperCase()}</b>`}
      <button type="button" class="pw-t pw-aplus-tog" data-dx="pwaplus" aria-pressed="${!!P.aPlusOnly}" title="When ON, only alert and show the chart button for A+ setups (80+/100)">A+ only</button>
      <button type="button" class="pw-t ico" data-dx="pwmarks" aria-pressed="${P.marks}" aria-label="Marks on the chart" title="${P.marks ? 'Hide' : 'Show'} the marks on the chart">${EYE}</button>` : ''}<button type="button" class="pw-t" data-dx="pwon" aria-pressed="${P.on}">${P.on ? 'Stop' : 'Watch my plan'}</button></div>${P.on ? '<p class="pw-beat" data-pwbeat></p>' : ''}${chips}${P.on && !inPlan(pb, here) ? `<p class="pw-out">${esc(label(here))} is not one of this plan’s markets.</p>` : ''}`;
  }
  /* Levels this panel put on the ticket belong to one setup. When that setup is gone they are the wrong levels. */
  const leftOver = v => { const F = st.filled; return !!F && F.sym === v.sym && ticketStop() === F.sl && !v.loading && !v.err && (!v.setup || v.setup.key !== F.key); };
  const livePxOf = v => { const q = safe(() => otQuote(v.sym), null); return q && q.ok ? (v.setup && v.setup.dir > 0 ? q.ask : q.bid) : v.price; };
  const freshnessOf = v => v && v.setup ? W.freshness(v.setup, livePxOf(v)) : {ok: false, reason: 'gone', label: 'Setup is over'};
  const gradeCls = g => g === 'A+' ? 'aplus' : g === 'B' ? 'b' : 'c';
  function qualityOf(v) {
    if (!v || !v.setup) return null;
    const L = levels(v), spreadShare = L ? L.spreadShare : null;
    const bar = v.bars && v.bars.length ? v.bars[v.bars.length - 1] : null;
    const htfDirs = v.htfMap ? Object.keys(v.htfMap).map(k => W.dirAt(v.htfMap[k], v.at)).filter(Boolean) : [];
    const htfDir = htfDirs.length ? (htfDirs.every(x => x === v.setup.dir) ? v.setup.dir : htfDirs.every(x => x === -v.setup.dir) ? -v.setup.dir : 0) : null;
    return typeof W.scoreSetup === 'function'
      ? W.scoreSetup(v.setup, bar, v.atr, {htfDir, needRR: v.spec.need, spreadShare, obMitigated: !!v.setup.obMitigated})
      : v.setup.quality || null;
  }
  function estLots(sym, entry, sl) {
    const risk = Math.abs(entry - sl); if (!(risk > 0)) return null;
    const eq = safe(() => (typeof otAccount === 'function' ? otAccount().equity : S.balance), 0);
    const pct = safe(() => Number(S.riskPct) || 1, 1);
    const budget = eq > 0 ? eq * pct / 100 : 0; if (!(budget > 0)) return null;
    const sp = safe(() => otSpec(sym), null) || {minLot: 0.01, lotStep: 0.01};
    const oneLoss = safe(() => Math.abs(otPnl(entry > sl ? 'buy' : 'sell', entry, sl, 1, sym)), 0);
    if (!(oneLoss > 0)) return null;
    const raw = budget / oneLoss, step = sp.lotStep || 0.01;
    const snapped = Math.max(sp.minLot || 0.01, Math.floor(raw / step + 1e-9) * step);
    return +snapped.toFixed(6);
  }
  function previewLevels(v) {
    if (!v || !v.setup || v.setup.complete || v.total < 2 || v.met !== v.total - 1) return null;
    const left = v.spec.market.find(r => r.required && !(v.checks[r.id] || {}).ok);
    const c = left && v.checks[left.id];
    const d = v.setup.dir, entry = (c && Number.isFinite(+c.to) && +c.to > 0) ? +c.to : livePxOf(v);
    const risk = d * (entry - v.setup.stop); if (!(risk > 0) || !(entry > 0)) return null;
    const dp = safe(() => otSpec(v.sym).dp, 5), rnd = x => +x.toFixed(dp), R = v.spec.need + .1;
    const q = safe(() => otQuote(v.sym), null), sp = q && q.ok && q.ask > q.bid ? q.ask - q.bid : null;
    return {dir: d > 0 ? 'buy' : 'sell', entry: rnd(entry), sl: rnd(v.setup.stop), tp: rnd(entry + d * R * risk), r: R, lots: estLots(v.sym, entry, v.setup.stop), spreadShare: sp != null ? sp / risk : null, waiting: c && c.wait || left && left.text || ''};
  }
  /* Applied setup ledger: remembers every setup applied to the ticket so results show by Market & TF. */
  const appliedList = () => load(APPLIED, []);
  function recordApplied(entry) {
    const L = appliedList();
    if (L.some(x => x.setupKey === entry.setupKey && x.sym === entry.sym && x.playbookId === entry.playbookId)) return;
    L.unshift(entry);
    try { localStorage.setItem(APPLIED, JSON.stringify(L.slice(0, 200))); } catch (_) {}
  }
  function appliedStats(pb) {
    const mine = appliedList().filter(x => x.playbookId === pb.id);
    const pos = safe(() => window.JV3.dayEngine().POS, []) || [];
    const groups = new Map();
    for (const a of mine) {
      const key = `${a.label || label(a.sym)} · ${String(a.tf || '').toUpperCase()}`;
      let g = groups.get(key); if (!g) groups.set(key, g = {key, applied: 0, traded: 0, wins: 0, rSum: 0, rN: 0});
      g.applied++;
      const m = pos.find(p => p.openTime >= a.at - 60000 && p.openTime <= a.at + 20 * 60000 && p.sym === a.sym && p.side === a.dir);
      if (m) {
        g.traded++;
        if (m.c > 0) g.wins++;
        if (m.r != null && Number.isFinite(m.r)) { g.rSum += m.r; g.rN++; }
      }
    }
    return {total: mine.length, rows: [...groups.values()].sort((a, b) => b.applied - a.applied)};
  }
  function spreadWarnHtml(spreadShare) {
    if (spreadShare == null || spreadShare <= 0.12) return '';
    return `<p class="pw-spread-warn" role="note">Spread is ${Math.round(spreadShare * 100)}% of this stop — check fill cost before sending.</p>`;
  }
  function gradeHtml(q) {
    if (!q) return '';
    const extra = q.cautions && q.cautions.length ? q.cautions[0] : (q.reasons && q.reasons[0]) || '';
    return `<div class="pw-grade-row"><span class="pw-grade ${gradeCls(q.grade)}">${esc(q.grade)} · ${q.score}/100</span><span class="pw-grade-txt">${esc(extra)}</span></div>`;
  }
  function fillHtml(pb, p) {
    if (!P.on || p.inIt || !watchable(pb)) return '';
    const v = read(pb, S.sym);
    const old = leftOver(v); if (old && !(v.setup && v.setup.complete)) return '<div class="pw-fill"><button type="button" class="dx-btn" data-dx="pwclear">Take the old stop and target off</button><small>The stop and target on your ticket belong to a setup that is over.</small></div>';
    if (!v.setup) return '';
    if (!v.setup.complete) {
      const pv = previewLevels(v);
      if (!pv) return '';
      return `<div class="pw-ready-box"><b>Get ready — 1 check left</b><span>Likely ${pv.dir.toUpperCase()} · SL ${px(v.sym, pv.sl)} · TP ${px(v.sym, pv.tp)}${pv.lots ? ` · ~${pv.lots} lots` : ''}</span>${spreadWarnHtml(pv.spreadShare)}</div>`;
    }
    const L = levels(v); if (!L) return `<p class="pw-note">Price has already passed the level that proves this setup wrong. Wait for the next one.</p>`;
    const fr = freshnessOf(v), q = qualityOf(v);
    const sl = ticketStop(), rr = safe(() => TK.tpOn && Number.isFinite(TK.tp) && sl != null ? Math.abs(TK.tp - L.at) / Math.abs(L.at - sl) : 0, 0), on = !old && W.stopCheck(v.setup, side(), sl, String).ok && rr >= v.spec.need - .05;
    if (!fr.ok) {
      return `<div class="pw-fill">${gradeHtml(q)}<button type="button" class="dx-btn pw-late" disabled>${esc(fr.label || 'Too late, price has moved')}</button><small>Wait for the next pullback or setup so your risk-to-reward stays intact.</small></div>`;
    }
    if (on) return `${gradeHtml(q)}<p class="pw-note">Your stop and target are on the ticket. Nothing has been sent.</p>${spreadWarnHtml(L.spreadShare)}`;
    return `<div class="pw-fill">${gradeHtml(q)}<button type="button" class="dx-btn pri" data-dx="pwfill">Apply to trade</button>${spreadWarnHtml(L.spreadShare)}
      <small>${v.setup.dir > 0 ? 'Buy' : 'Sell'}, stop ${px(v.sym, L.sl)}, target ${px(v.sym, L.tp)} (${L.r.toFixed(1)}R${L.lots ? ` · ~${L.lots} lots` : ''}).${v.setup.room < v.spec.need ? ` The last ${v.setup.dir > 0 ? 'high' : 'low'} is ${v.setup.room.toFixed(1)}R away, so this target needs a new ${v.setup.dir > 0 ? 'high' : 'low'}.` : ''} Fills your ticket and opens Trade — never sends automatically.</small></div>`;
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
    const ap = appliedStats(pb);
    const appliedHtml = ap.total ? part('applied', 'Applied setups', String(ap.total), `<div class="pw-applied-tbl">${ap.rows.map(r => `<div class="pw-ap-row"><b>${esc(r.key)}</b><span>${r.applied} applied · ${r.traded ? `${r.traded} traded · ${Math.round(r.wins / r.traded * 100)}% WR${r.rN ? ` · ${(r.rSum / r.rN >= 0 ? '+' : '')}${(r.rSum / r.rN).toFixed(2)}R` : ''}` : 'no closed trades yet'}</span></div>`).join('')}</div>`, false) : '';
    return logs + appliedHtml + (v.spec.anchor ? part('past', 'How this plan did here', '', pastHtml(pb, v), false) : '');
  }
  function pastHtml(pb, v) {
    const q = safe(() => otQuote(v.sym), null), sp = q && q.ok && q.ask > q.bid ? q.ask - q.bid : 0, o = v.past && v.past.sp === sp ? v.past : (v.past = Object.assign(W.outcomes(v.done, v.bars, v.spec.need, sp), {sp})), days = Math.max(1, Math.round((v.bars[v.bars.length - 1].time - v.bars[0].time) / 86400));
    const span = `${label(v.sym)} ${v.tf.toUpperCase()}, last ${days} day${days === 1 ? '' : 's'}`;
    const me = safe(() => window.TDAY.bookScore(pb), null), mine = me && me.count ? `<p class="dxp-hint"><b>Your own trades with this plan:</b> ${me.count}, ${me.winRate}% won${me.avgR == null ? '' : `, ${me.avgR >= 0 ? '+' : '−'}${Math.abs(me.avgR).toFixed(2)}R on average`}.${me.count < 30 ? ` ${30 - me.count} more before that means much.` : ''}</p>` : '';
    const apTxt = o.aPlus && o.aPlus.n > 0 ? ` <b>A+ subset (${o.aPlus.n}):</b> ${o.aPlus.won} won (${Math.round(o.aPlus.won / o.aPlus.n * 100)}%, ${o.aPlus.avg >= 0 ? '+' : '−'}${Math.abs(o.aPlus.avg).toFixed(2)}R avg).` : '';
    if (!o.n) return `<p class="dxp-hint">${esc(span)}: it never completed and finished, so there is nothing to measure yet.</p>${mine}`;
    return `<div class="pw-dots" role="img" aria-label="${o.won} reached the target, ${o.n - o.won} hit the stop">${o.list.filter(x => x.r != null).slice(-40).map(x => `<i class="${x.r > 0 ? 'w' : 'l'}"></i>`).join('')}</div>
      <p class="dxp-hint"><b>${esc(span)}:</b> the chart part completed ${o.list.length} time${o.list.length === 1 ? '' : 's'}. ${o.won} reached ${v.spec.need}R first and ${o.n - o.won} hit the stop first${o.open ? `, ${o.open} still open` : ''}. That is ${o.avg >= 0 ? '+' : '−'}${Math.abs(o.avg).toFixed(2)}R a trade${sp ? ' after today’s spread' : ' before costs'}.${apTxt} ${o.n < 100 ? 'Too few to prove anything either way.' : ''} The past does not promise the next one.</p>${mine}`;
  }

  /* ── the ticket: filled in, never sent ── */
  function levels(v) {
    const q = safe(() => otQuote(v.sym), null), d = v.setup.dir, e = q && q.ok ? (d > 0 ? q.ask : q.bid) : v.price, risk = d * (e - v.setup.stop); if (!(risk > 0) || !(e > 0)) return null;
    const dp = safe(() => otSpec(v.sym).dp, 5), r = x => +x.toFixed(dp), R = v.spec.need + .1;      // a little over what the plan asks, so a tick of movement does not undo it
    const sp = q && q.ok && q.ask > q.bid ? q.ask - q.bid : null;
    return {sl: r(v.setup.stop), tp: r(e + d * R * risk), dir: d > 0 ? 'buy' : 'sell', at: e, r: R, spreadShare: sp != null ? sp / risk : null, lots: estLots(v.sym, e, v.setup.stop)};
  }
  function applySetup(target) {
    const pb = book(); if (!pb) return false;
    let sym = S.sym, tf = tfFor(pb);
    if (target && String(target).includes('|')) { const parts = String(target).split('|'); sym = parts[0]; tf = parts[1] || tf; }
    if (sym !== S.sym && safe(() => PAIR_MAP[sym])) selectPair(sym);
    if (tf && W.TF[tf] && tf !== S.tf && target) safe(() => setTF(tf, [...document.querySelectorAll('.tf-btn')].find(b => b.textContent.trim().toLowerCase() === tf)));
    const v = read(pb, sym);
    if (!v || !v.setup || !v.setup.complete) { showToast('That setup is no longer active.', 3200); return false; }
    const fr = freshnessOf(v);
    if (!fr.ok) { showToast(`${fr.label || 'Too late, price has moved'} — wait for the next setup.`, 4200); renderChartCta(); TOUR(); return false; }
    const L = levels(v); if (!L) { showToast('Price has already passed the stop level.', 3600); return false; }
    const q = qualityOf(v);
    safe(() => window.TDAY.hush());
    fillLevels(L.sl, L.tp, L.dir);
    st.filled = {sym, key: v.setup.key, sl: TK.sl};
    safe(() => { window.JPRO.setTicketSelection({playbookId: pb.id, hand: window.JPRO.ticketHand(pb.id)}); window.JPRO.renderTicketPlaybook(); });
    safe(() => window.TDAY.markPlanRead && window.TDAY.markPlanRead());
    recordApplied({id: `ap-${Date.now().toString(36)}`, at: Date.now(), playbookId: pb.id, playbookName: pb.name, sym, label: label(sym), tf: v.tf, dir: L.dir, entry: L.at, sl: L.sl, tp: L.tp, r: L.r, grade: q ? q.grade : null, score: q ? q.score : null, spreadShare: L.spreadShare, setupKey: v.setup.key});
    if (safe(() => isMobile(), false)) openMobilePanel('trade'); else setRTab('trade', null);
    const spMsg = L.spreadShare != null && L.spreadShare > 0.12 ? ` · Spread is ${Math.round(L.spreadShare * 100)}% of stop!` : '';
    showToast(`Applied to ticket · ${L.dir.toUpperCase()} SL ${px(sym, L.sl)} · TP ${px(sym, L.tp)}${spMsg} — review and press Send.`, 4800);
    renderChartCta();
    TOUR();
    return true;
  }
  const toTop = () => { for (let e = document.getElementById('planPane'); e && e !== document.body; e = e.parentElement) if (e.scrollTop) e.scrollTop = 0; };
  const TOUR = () => window.TDAY && window.TDAY.paint && window.TDAY.paint();
  const act = {
    pwon: () => { P.on = !P.on; keep(); tick(); TOUR(); },
    pwaplus: () => { P.aPlusOnly = !P.aPlusOnly; keep(); renderChartCta(); TOUR(); },
    pwmarks: () => { P.marks = !P.marks; keep(); draw(); TOUR(); },
    pwtf: v => { const pb = book(); if (!pb) return; if (v === planTf(pb)) delete P.tf[pb.id]; else P.tf[pb.id] = v; keep(); tick(); TOUR(); },
    pwgo: v => { if (safe(() => PAIR_MAP[v])) { selectPair(v); setTimeout(() => { tick(); renderChartCta(); TOUR(); toTop(); }, 60); } },
    pwfill: () => { applySetup(); },
    pwapply: v => { applySetup(v); },
    pwctax: () => { const pb = book(), v = pb && read(pb, S.sym); if (v && v.setup) st.ctaDismissed = `${S.sym}|${v.setup.key}`; renderChartCta(); },
    pwclear: () => { st.filled = null; OT.consumeLevels(); renderChartCta(); TOUR(); },
    pwticket: () => { if (safe(() => isMobile(), false)) openMobilePanel('trade'); else setRTab('trade', null); },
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

  /* ── floating chart "Apply to trade" pill (#pwChartCta) ── */
  function renderChartCta() {
    const wrap = document.getElementById('chartWrap') || document.getElementById('chartBox');
    let pill = document.getElementById('pwChartCta');
    const pb = book();
    const showIt = pb && P.on && watchable(pb) && !safe(() => REPLAY.active, false) && !safe(() => QX.active(), false);
    const v = showIt ? read(pb, S.sym) : null;
    const s = v && v.setup;
    if (!showIt || !s || !s.complete || !wrap) { if (pill) pill.remove(); st.ctaSig = ''; return; }
    if (st.ctaDismissed === `${S.sym}|${s.key}`) { if (pill) pill.remove(); return; }
    const q = qualityOf(v);
    if (P.aPlusOnly && q && q.grade !== 'A+') { if (pill) pill.remove(); return; }
    const alreadyFilled = st.filled && st.filled.sym === S.sym && st.filled.key === s.key && ticketStop() === st.filled.sl;
    if (alreadyFilled) { if (pill) pill.remove(); return; }
    const L = levels(v); if (!L) { if (pill) pill.remove(); return; }
    const fr = freshnessOf(v);
    const sig = [S.sym, s.key, fr.ok, fr.label, q && q.grade, q && q.score, L.sl, L.tp].join('|');
    if (pill && st.ctaSig === sig) return;
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'pwChartCta';
      pill.className = 'pw-chart-cta';
      pill.setAttribute('role', 'region');
      pill.setAttribute('aria-label', 'Playbook setup ready');
      wrap.appendChild(pill);
    }
    st.ctaSig = sig;
    const dirTxt = L.dir === 'buy' ? 'BUY' : 'SELL';
    pill.innerHTML = `${q ? `<span class="pw-grade ${gradeCls(q.grade)}">${esc(q.grade)}</span>` : ''}<span class="pw-cta-txt"><b>${dirTxt} ${esc(label(v.sym))}</b><small>SL ${px(v.sym, L.sl)} · TP ${px(v.sym, L.tp)}</small></span>${fr.ok ? `<button type="button" class="dx-btn pri pw-cta-btn" data-dx="pwapply" data-v="${esc(v.sym)}|${esc(v.tf)}">Apply to trade</button>` : `<button type="button" class="dx-btn pw-late pw-cta-btn" disabled>${esc(fr.label || 'Too late, price has moved')}</button>`}<button type="button" class="pw-cta-x" data-dx="pwctax" aria-label="Dismiss">✕</button>`;
  }

  /* ── speaking up ── */
  function told(k) { const o = load(TOLD, []); if (o.includes(k)) return true; o.push(k); try { localStorage.setItem(TOLD, JSON.stringify(o.slice(-80))); } catch (_) {} return false; }
  /* Already reading this market's plan: the panel says it, a card would only cover it. */
  const looking = sym => S.sym === sym && !document.hidden && safe(() => { const p = document.getElementById('planPane'), r = p.getBoundingClientRect(); return p.classList.contains('active') && r.width > 40 && r.left < innerWidth && (!isMobile() || document.getElementById('rightPanel').classList.contains('open')); }, false);
  function speak(pb, v) {
    const s = v.setup; if (!s || v.total < 2 || !safe(() => window.TDAY.wantsSetup(v.sym), true)) return;
    const name = `${label(v.sym)} ${v.tf.toUpperCase()}`, base = `${pb.id}|${v.sym}|${v.tf}|${s.key}`, n = v.bars.length;
    if (s.complete && s.fresh) {
      const q = qualityOf(v);
      if (P.aPlusOnly && q && q.grade !== 'A+') return;
      if (told(base)) return;
      const gTxt = q ? `${q.grade} (${q.score}/100) · ` : '';
      const text = `${gTxt}All ${v.total} chart checks are in, for a ${way(s.dir)}. Read your plan first. It means this is your setup, not that it will win.`;
      const shown = looking(v.sym) || safe(() => window.TDAY.tell(`pw:${base}`, {t: `Your setup is here: ${name}`, s: text, act: ['Apply to trade', 'pwapply', `${v.sym}|${v.tf}`], act2: ['Show me', 'pwopen', `${v.sym}|${v.tf}`], ms: 30000, now: true}), false); if (!shown) safe(() => showToast(`Your setup is here: ${name}, a ${way(s.dir)}. All ${v.total} chart checks are in.`, 6000));
      safe(() => window.ALERT_ENGINE.fire({category: 'price', tag: 'plan:' + base, title: `Your setup is here: ${name}`, body: text, sym: v.sym, noBanner: true, noOsNotify: !document.hidden}));
    } else if (!s.complete && v.total > 2 && v.met === v.total - 1) {
      const lastOn = Math.max(...v.spec.market.map(r => (v.checks[r.id] || {}).ok ? v.checks[r.id].at : 0)); if (lastOn < v.bars[n - 1].time + W.TF[v.tf] || told(base + ':a') || looking(v.sym)) return;
      const left = v.spec.market.find(r => r.required && !(v.checks[r.id] || {}).ok);
      const pv = previewLevels(v);
      const pvTxt = pv ? ` Get ready: likely ${pv.dir.toUpperCase()} SL ${px(v.sym, pv.sl)} · TP ${px(v.sym, pv.tp)}${pv.lots ? ` · ~${pv.lots} lots` : ''}.` : '';
      safe(() => showToast(`${name}: one chart check to go. ${left ? (v.checks[left.id] || {}).wait || left.text : ''}${pvTxt}`, 6000));
    }
  }

  function tick() {
    const pb = book(); if (!pb || !P.on || !watchable(pb)) { if (st.sig) { st.sig = ''; draw(); renderChartCta(); TOUR(); } return; }
    attach();
    const L = markets(pb).map(m => read(pb, m)); safe(() => freshHand(pb)); L.forEach(v => safe(() => speak(pb, v)));
    renderChartCta();
    const sig = pb.id + L.map(v => [v.sym, v.tf, v.sig, v.loading, v.err].join()).join('/'); if (sig !== st.sig) { st.sig = sig; draw(); TOUR(); }
  }
  setInterval(tick, 2000); setInterval(pulse, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); pulse(); } });      // back from another app: catch up at once
  window.PLANW = {act, tick, pulse, ctx, data, markets, place, ink, watchable, headline, headHtml, fillHtml, rowHtml, termHtml, moreHtml, noteHand, applySetup, appliedStats, qualityOf, freshnessOf, renderChartCta, state: pb => P.on && watchable(pb) ? read(pb, S.sym) : null, _state: () => ({P, DB, RES, st, read, levels, spec, previewLevels})};
})();
