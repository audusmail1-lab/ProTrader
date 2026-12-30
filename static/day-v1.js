/* PROTrader trading day (window.TDAY): the Today card, a morning routine the app checks for itself, the
   trader's own limits, one active playbook, a ten-second review after each close, self-filling
   reviews and a connections page. Rules and sums live in day-core.js; the server copy of the limits is
   trading_day.py.

   What it may do to trading: hold a NEW order from the order ticket (or Quick's Protected mode) when a
   limit the trader set is reached and they chose to be held. It never places, changes or closes an
   order, never holds a close or a protective change, and never stands in front of Quick's Direct
   mode: a Direct trade past a limit is only written down. */
(function () {
  'use strict';
  if (window.TDAY) return;
  const C = window.DAYCORE;
  if (!C) return;
  const LS = 'protrader.day.v1', HTF = ['1h', '2h', '4h', '1d', '1w'], WD = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WHY = ['Target too far', 'News', 'Structure changed', 'Fear', 'Other'];
  const TABS = [['today', 'Today'], ['limits', 'My limits'], ['playbook', 'Playbook'], ['reviews', 'Reviews'], ['links', 'Connections']];
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const say = (t, ms) => { if (typeof showToast === 'function') showToast(t, ms || 3600); };
  const $ = id => document.getElementById(id);
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const user = () => safe(() => ACCOUNT.user(), null);

  let TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let P = {limits: C.OFF(), pending: null, held: [], prev: null, routine: C.ROUTINE(), active: null, prompt: true, bar: true, talk: true, feel: false};
  let signed = false, ready = false, uid = null;
  const DAYS = new Map();
  const st = {tab: 'today', step: null, draft: null, saving: '', rv: {kind: 'd', key: null, acct: 'all'}, edit: null, routineEdit: false, why: '', ask: [], askAt: 0, fact: {}, say: null, htfAt: 0, back: false, startAt: Date.now(), breath: null, sumSig: ''};

  /* ── storage: the account when signed in, this device otherwise ── */
  const today = () => C.dayKey(Date.now(), TZ);
  const rec = (acct, date) => DAYS.get(acct + '|' + date) || {};
  function saveLocal() {
    if (signed) return;
    try { localStorage.setItem(LS, JSON.stringify({P, days: [...DAYS.entries()].slice(-400)})); } catch (_) {}
  }
  async function api(path, body) {
    const r = await fetch('/api/day/' + path, body ? {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {credentials: 'same-origin', cache: 'no-store'});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || j.detail || 'Could not save.'); e.status = r.status; throw e; }
    return j;
  }
  function take(j) {
    P = Object.assign({}, P, j.prefs, {limits: C.cleanLimits(j.prefs.limits)});
    if (j.tz) TZ = j.tz;
    if (j.days) { DAYS.clear(); j.days.forEach(d => DAYS.set(d.acct + '|' + d.date, d)); }
  }
  async function load() {
    const guest = safe(() => ACCOUNT.booted(), false) && !user();
    let got = null;
    if (!guest) got = await api('state?tz=' + encodeURIComponent(TZ)).catch(() => null);
    if (got) {
      signed = true;
      take(got);
      const kept = safe(() => JSON.parse(localStorage.getItem(LS)), null);          // limits set before signing in come along once
      if (kept && kept.P) {
        localStorage.removeItem(LS);
        if (!C.anyLimit(P.limits) && !P.pending && C.anyLimit(C.cleanLimits(kept.P.limits))) await savePrefs({limits: kept.P.limits}).catch(() => {});
      }
    } else if (guest || !ready) {
      signed = false;
      const kept = safe(() => JSON.parse(localStorage.getItem(LS)), null);
      if (kept && kept.P) { P = Object.assign({}, P, kept.P, {limits: C.cleanLimits(kept.P.limits)}); DAYS.clear(); (kept.days || []).forEach(([k, v]) => DAYS.set(k, v)); }
    }
    ready = true;
    paint();
  }
  /* One change to a day's record: shown at once, saved a moment later. */
  const outbox = new Map();
  function patch(acct, date, p) {
    const k = acct + '|' + date, r = Object.assign({}, DAYS.get(k) || {acct, date});
    if (p.done) { r.done = Object.assign({}, r.done); Object.entries(p.done).forEach(([i, t]) => { if (t) { if (!r.done[i]) r.done[i] = t; } else delete r.done[i]; }); }
    if (p.hit) { r.hits = Object.assign({}, r.hits); if (!r.hits[p.hit]) r.hits[p.hit] = Date.now(); }
    if (p.override) r.overrides = (r.overrides || []).concat([p.override]).slice(-50);
    ['start', 'end', 'focus', 'noTrade'].forEach(f => { if (f in p) { if (p[f] == null || p[f] === '') delete r[f]; else r[f] = p[f]; } });
    if ('auto' in p) r.auto = p.auto; if (p.sum) r.sum = p.sum;
    DAYS.set(k, r);
    if (!signed) return saveLocal();
    if (p.hit || p.override) return void api('record', {acct, date, patch: p}).catch(() => {});       // one of a kind: never merged with the next
    const o = outbox.get(k) || {acct, date, patch: {}};
    o.patch = Object.assign({}, o.patch, p, p.done ? {done: Object.assign({}, o.patch.done, p.done)} : {});
    clearTimeout(o.t); o.t = setTimeout(() => { outbox.delete(k); api('record', {acct, date, patch: o.patch}).catch(() => {}); }, 900);
    outbox.set(k, o);
  }
  async function savePrefs(body) {
    const reached = hits().some(h => h.id !== 'hours');
    if (signed) { const j = await api('prefs', Object.assign({reached, tz: TZ}, body)); take(j); }
    else {
      ['routine', 'active', 'prompt', 'bar'].forEach(k => { if (k in body) P[k] = body[k]; });
      if (body.limits) P = C.changeLimits(C.settle(P, Date.now(), TZ), body.limits, Date.now(), TZ, reached);
      saveLocal();
    }
    paint();
  }

  /* ── what the accounts show today ── */
  function acctKey() {
    const r = safe(() => acctRoute(), null);
    if (!r || r.kind === 'paper') return 'paper';
    if (r.kind === 'ctr') { const a = safe(() => CTR.account(), null); return a ? 'ctrader:' + a.id : null; }
    return r.kind === 'mt5' ? 'mt5' : null;
  }
  let fc = null, fcAt = 0;
  function facts() {
    if (fc && Date.now() - fcAt < 400) return fc;
    const now = Date.now(), t0 = C.dayStart(now, TZ), key = acctKey(), f = {key, known: false, trades: null, open: 0, start: null, net: null, realized: null};
    if (key === 'paper') {
      const fills = safe(() => S.trades, []) || [], pos = safe(() => TR.positions, []) || [], a = safe(() => otAccount(), null), ids = new Set();
      fills.forEach(t => { if ((t.openTime || 0) >= t0) ids.add(t.id + '@' + t.entry); });
      pos.forEach(p => { if ((p.openTime || 0) >= t0) ids.add(p.id + '@' + p.entry); });
      f.realized = fills.filter(t => (t.closeTime || 0) >= t0).reduce((s, t) => s + (t.pnl || 0), 0);
      f.net = f.realized + (a && Number.isFinite(a.upl) ? a.upl : 0);
      f.start = safe(() => S.balance, 0) - f.realized; f.trades = ids.size; f.open = pos.filter(p => (p.openTime || 0) >= t0).length; f.known = true;
    } else if (key === 'mt5') {
      const a = safe(() => LIVE.acct(), null), snap = safe(() => LIVE.snap(), null) || {}, ids = new Set();
      if (a) {
        (safe(() => LIVE.state.history.deals, []) || []).filter(d => d.kind === 'trade' && d.openTime * 1000 >= t0).forEach(d => ids.add(String(d.ticket)));
        const open = (snap.positions || []).filter(p => p.time * 1000 >= t0); open.forEach(p => ids.add(String(p.ticket)));
        f.realized = Number.isFinite(+a.dailyPnl) ? +a.dailyPnl : 0; f.net = f.realized + (+a.equity - +a.balance || 0);
        f.start = safe(() => +LIVE.limits().startEquity, 0) || +a.balance - f.realized; f.trades = ids.size; f.known = true;
      }
    } else if (key) {
      const s = safe(() => CTR.state, null);
      if (s) {
        const times = (s.openedToday || []).filter(t => t >= t0), open = (s.positions || []).filter(p => (p.opened || 0) >= t0);
        f.realized = Number.isFinite(+s.realizedToday) ? +s.realizedToday : 0; f.net = f.realized + (+s.equity - +s.balance || 0);
        f.start = Number.isFinite(+s.startBalance) ? +s.startBalance : +s.balance - f.realized;
        f.trades = C.countOpened(times, open.map(p => p.opened)); f.open = open.length; f.known = true;
      }
    }
    f.hits = key ? Object.keys(rec(key, today()).hits || {}) : [];
    fc = f; fcAt = now;
    return f;
  }
  const limits = () => { const p = C.settle(P, Date.now(), TZ); if (p !== P) { P = p; saveLocal(); } return P.limits; };
  function hits() {
    const l = limits();
    return C.anyLimit(l) ? C.reachedLimits(l, facts(), Date.now(), TZ) : [];
  }
  const cash = v => { const s = safe(() => acctRoute().kind === 'ctr' ? CTR.money(Math.abs(v)) : otMoney(Math.abs(v)), '$' + Math.abs(v).toFixed(2)); return (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + String(s).replace(/^[-−+]/, ''); };
  const plain = v => cash(Math.abs(v)).replace(/^\+/, '');

  /* ── each day's trades, from the journal's own engine (isolated to the active account; APEX bot trades excluded) ── */
  const isManual = p => !!p && p.mode !== 'apex' && !String(p.ref || '').startsWith('#apex-') && !String(p.reason || '').startsWith('APEX');
  let byDay = null, byEng = null, byAcct = null;
  function trades() {
    const E = safe(() => window.JV3.dayEngine(), null);
    if (!E) return new Map();
    const curAcct = acctKey();
    if (byEng === E && byAcct === curAcct && byDay) return byDay;
    byDay = new Map(); byEng = E; byAcct = curAcct;
    E.POS.forEach(p => {
      if (!isManual(p) || (curAcct && p.account !== curAcct)) return;
      const k = C.dayKey(p.closeTime, TZ);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(p);
    });
    return byDay;
  }
  /* A cTrader trade opened outside the app has no recorded stop, so "no stop" is unknown there, not a break. */
  const rulesOf = p => { const ids = safe(() => byEng.RULE_IDS, []) || []; return ids.filter(id => p.flags && p.flags.has(id) && (p.fromApp || p.fromImport || (id !== 'nostop' && id !== 'outside'))); };
  const broke = p => rulesOf(p).length > 0;
  const ruleName = id => safe(() => byEng.CK[id].name, id);
  function dayFacts(date) {
    const curAcct = acctKey();
    const list = trades().get(date) || [], isToday = date === today(), open = isToday ? facts().open : 0;
    const over = curAcct ? (rec(curAcct, date).overrides || []).length : 0;
    const s = curAcct ? rec(curAcct, date).sum : null;
    let trd = list.length, ans = list.filter(p => p.follow).length, br = list.filter(broke).length;
    if (!isToday && s && s.trades > trd) { trd = s.trades; ans = Math.max(ans, s.answered || 0); br = Math.max(br, (s.breaks || 0) - over); }
    return {trades: trd + open, open, answered: ans, breaks: br + over, over, list};
  }
  const view = date => { const f = dayFacts(date), t = today(); return Object.assign(C.dayView(rec('me', date), f, P.routine, date === t), {f, date}); };
  /* Days count from the first one the trader used this on; older trades are history, not failures. */
  const firstDay = () => [...DAYS.keys()].filter(k => k.startsWith('me|')).map(k => k.slice(3)).sort()[0] || today();
  function history(n) {
    const t = today(), curAcct = acctKey(), out = [], from = firstDay();
    for (let i = n - 1; i >= 0; i--) { const d = C.addDays(t, -i), has = d >= from && (DAYS.has('me|' + d) || (curAcct && DAYS.has(curAcct + '|' + d)) || trades().has(d)); out.push(has || d === t ? view(d) : {date: d, result: 'none', why: ''}); }
    return out;
  }
  const streak = () => C.streak(history(90).filter(d => d.result !== 'none' && d.result !== 'open' && d.result !== 'neutral'));

  /* ── the routine: the app ticks what it can see for itself ── */
  function did(kind) {
    const t = today(), r = rec('me', t);
    P.routine.filter(x => x.kind === kind && !(r.done || {})[x.id]).forEach(x => patch('me', t, {done: {[x.id]: Date.now()}}));
    afterStep();
  }
  function afterStep() {
    const t = today(), v = view(t);
    if (v.ready && !rec('me', t).start) { patch('me', t, {start: Date.now()}); say('You are prepared. Trade your plan.'); }
    paint();
  }
  const clock = ms => new Intl.DateTimeFormat('en-GB', {timeZone: TZ, hour: '2-digit', minute: '2-digit'}).format(ms);
  const dateTxt = (k, o) => new Intl.DateTimeFormat('en-GB', Object.assign({timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short'}, o)).format(Date.parse(k + 'T12:00:00Z'));

  /* ── limits at the ticket ── */
  function gate(forQuick) {
    const h = hits(), l = P.limits;
    if (!h.length) return {show: false, block: false, hits: h};
    const text = h.map(x => x.text).join(' '), hours = h.every(x => x.id === 'hours');
    if (l.action === 'lock') return {show: true, block: true, hits: h, msg: `My limits: ${text}${hours ? ' New trades open again in your hours.' : ' Your lock holds until tomorrow.'}`, text};
    if (l.action === 'reason') return {show: true, block: forQuick || st.why.trim().length < 3, hits: h, msg: forQuick ? `My limits: ${text} Your rule asks you to write why, so use the order ticket.` : `My limits: ${text} Write why you are taking this trade first.`, text, reason: true};
    return {show: true, block: false, hits: h, text, warn: true};
  }
  /* mark(): what the limits said just before an order was sent. onOrder(): it went out. An order past a
     limit is recorded, and the first trade starts the day. The limits are read before the send because
     the last allowed trade reaches the count itself. */
  function mark(via) { fcAt = 0; st.mark = {via, hits: hits(), why: st.why.trim(), at: Date.now()}; }
  function onOrder() {
    const o = st.mark || {via: 'ticket', hits: [], why: ''}, h = o.hits, key = acctKey(), t = today();
    st.mark = null; fcAt = 0;
    if (h.length && key && !(o.via === 'ticket' && key.startsWith('ctrader:'))) patch(key, t, {override: {t: Date.now(), ids: h.map(x => x.id), why: o.why, via: o.via === 'direct' ? 'direct' : 'ticket'}});
    if (h.length && o.via === 'direct') setTimeout(() => say('⚡ Past your own limit: sent, and written down for your review.', 3600), 2200);
    if (!rec('me', t).start) patch('me', t, {start: Date.now(), auto: true});
    st.why = ''; { const pb = active(); if (pb) planSet(x => { delete x.steps[pb.id + '|' + safe(() => S.sym, '')]; }); }
    setTimeout(() => { fcAt = 0; paint(); if (signed && key && key.startsWith('ctrader:')) load(); }, 1500);
    if (o.via === 'ticket') setTimeout(() => { fcAt = 0; safe(onFilled); }, 3200);
  }

  /* ── one active playbook ── */
  const books = () => safe(() => window.JPRO.getPlaybooksLocal(), []) || [];
  const active = () => (P.active && books().find(b => b.id === P.active)) || null;
  let ariaC = {sym: '', at: 0, v: null};
  /* What the app can measure about the order on the ticket right now. */
  function ticketCtx(pb) {
    return safe(() => {
      const book = pb || active(), watch = book && window.PLANW ? safe(() => window.PLANW.ctx(book, S.sym), null) : null;
      const sym = S.sym, q = otQuote(sym), entry = OT.entryRef(), stop = TK.slOn && Number.isFinite(TK.sl), d = stop && Number.isFinite(entry) ? Math.abs(entry - TK.sl) : 0;
      const eq = acctKey() === 'paper' ? otAccount().equity : safe(() => +(CTR.routing() ? CTR.state.equity : LIVE.acct().equity), 0);
      const loss = d ? otPnl(TK.side, entry, TK.sl, TK.volume, sym) : null, E = window.EVX;
      if (ariaC.sym !== sym || Date.now() - ariaC.at > 4000) ariaC = {sym, at: Date.now(), v: typeof jvAriaNow === 'function' ? jvAriaNow(sym) : null};
      const ev = E && E.on ? E.ticket(sym, null) : null;
      return {rr: d && TK.tpOn && Number.isFinite(TK.tp) ? Math.abs(TK.tp - entry) / d : null, riskPct: loss != null && eq > 0 ? Math.abs(loss) / eq * 100 : null, hasStop: stop,
        spreadShare: d && q.ok ? (q.ask - q.bid) / d : null, news: !ev ? 'unknown' : ev.inWindow ? 'pause' : ev.cls === 'none' ? 'unknown' : ev.show && ev.event ? 'soon' : 'clear',
        open: safe(() => window.SESSIONS.state(Date.now()).open, null), aria: ariaC.v, watch};
    }, {});
  }
  async function saveBook(pb) {
    if (signed) {
      const r = await fetch('/api/journal/playbooks', {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(pb)});
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Could not save.'); pb = j.playbook;
    }
    const all = books(), i = all.findIndex(b => b.id === pb.id);
    if (i >= 0) all[i] = pb; else all.unshift(pb);
    window.JPRO.savePlaybooksLocal(all);
    if (!active()) await savePrefs({active: pb.id});
    return pb;
  }
  let booksIn = 0;      // when they were last fetched: a playbook changed on another device arrives when you come back to the page
  async function loadBooks() {
    if (!signed || Date.now() - booksIn < 30000) return;
    booksIn = Date.now();
    try { const r = await fetch('/api/journal/playbooks', {credentials: 'same-origin', cache: 'no-store'}); if (r.ok) { const j = await r.json(); if (Array.isArray(j.playbooks)) window.JPRO.savePlaybooksLocal(j.playbooks); } } catch (_) { booksIn = 0; }
    paint();
  }

  /* ── after a trade closes: did you follow the plan? ── */
  function closed(key, quick) {
    fcAt = 0;
    if (!P.prompt || quick) return void setTimeout(paint, 300);            // quick traders are not interrupted: it waits in Review
    st.ask = st.ask.filter(k => k !== key).concat([key]).slice(-10); st.askAt = Date.now();
    setTimeout(() => { askCard(); paint(); }, 700);
  }
  function onPaperClose(p) { if (p) closed(`paper|id${p.id}@${p.entry}`, p.mode === 'quick'); }
  /* cTrader reports the money a few seconds after the position is gone. */
  function onCtrClose(gone, quick) {
    const acct = acctKey(); if (!acct || !gone.length) return;
    let n = 0;
    const look = () => window.JV3.dayLoad(true).then(() => {
      trades(); const left = gone.filter(p => !byEng.POS.some(x => x.key === acct + '|' + p.id));
      gone.filter(p => !left.includes(p)).forEach(p => closed(acct + '|' + p.id, quick));
      gone = left; if (gone.length && ++n < 4) setTimeout(look, 4000 * n);
    }).catch(() => {});
    setTimeout(look, 2500);
  }
  const posOf = key => { trades(); return byEng ? byEng.POS.find(p => p.key === key) || null : null; };
  function answer(key, a) {
    const p = posOf(key); if (!p) return;
    Object.assign(p, a.follow !== undefined ? {follow: a.follow} : {}, a.why !== undefined ? {why: a.why} : {}, a.note !== undefined ? {noteTxt: a.note} : {}, a.playbookId !== undefined ? {playbookId: a.playbookId} : {});
    window.JV3.mergeNote('trade:' + key, a, s => { if (s === 'failed') say('Not saved: check your connection and tap again.'); });
  }
  const money = c => safe(() => byEng.money(c), (c / 100).toFixed(2)), rTxt = r => r == null ? '' : (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(2) + 'R';
  const tone = c => c > 0 ? 'pos' : c < 0 ? 'neg' : '';
  /* cTrader does not say what closed a trade: an exit on the stop or target was not closed by hand. */
  const byHand = p => p.reason === 'Manual' || p.reason === 'Quick close' || (p.reason === 'Closed' && ![p.sl0, p.tp0].some(l => l != null && p.sl0 != null && Math.abs(p.exit - l) <= Math.abs(p.entry - p.sl0) * 0.08));
  const segOf = (name, f, key, opts, cur) => `<div class="dx-seg" role="group" aria-label="${name}">${opts.map(o => `<button type="button" data-dx="ans" data-k="${esc(key)}" data-f="${f}" data-v="${o}" aria-pressed="${cur === o}">${o}</button>`).join('')}</div>`;
  function questions(p) {
    const seg = (name, opts, cur) => segOf(name, name === 'Followed plan' ? 'follow' : 'why', p.key, opts, cur);
    const pbs = books(), rb = rulesOf(p);
    return `${rb.length ? `<p class="dx-flag">The app saw: ${rb.map(i => esc(ruleName(i).toLowerCase())).join(', ')}.</p>` : ''}
      <p class="dx-q">Did you follow your plan?</p>${seg('Followed plan', ['Yes', 'Partly', 'No'], p.follow)}
      ${byHand(p) ? `<p class="dx-q">Why did you close it?</p>${seg('Why closed', WHY, p.why)}` : ''}
        <div class="dx-qrow">${pbs.length ? `<label>Playbook<select data-dxc="book" data-k="${esc(p.key)}"><option value="">None</option>${pbs.map(b => `<option value="${esc(b.id)}" ${p.playbookId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>` : ''}
        <label class="grow">One line for next time<input type="text" maxlength="300" data-dxc="note" data-k="${esc(p.key)}" value="${esc(p.noteTxt || '')}" placeholder="What would you do again?"></label></div>`;
  }
  const flagIco = p => safe(() => pairIcon(PAIR_MAP[p.sym] || {label: p.pair}), '');
  const busy = () => isOpen() || !!(window.TREV && TREV.isOpen()) || !!$('dxBreath') || safe(() => !$('evx').hidden, false) || !!$('jv3');
  /* How many losing trades in a row, ending with this one, today and on this account. */
  function losingRun(p) {
    const L = (trades().get(C.dayKey(p.closeTime, TZ)) || []).filter(x => x.account === p.account && x.closeTime <= p.closeTime).sort((a, b) => b.closeTime - a.closeTime); let n = 0;
    while (n < L.length && L[n].c < 0) n++; return n;
  }
  const held = ms => { const m = Math.round(ms / 60000); return m < 1 ? Math.max(1, Math.round(ms / 1000)) + ' seconds' : m < 60 ? plural(m, 'minute') : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h`; };
  /* The card that speaks when a trade closes: the result, one true thing about it, one question. */
  function askCard() {
    let el = $('dxAsk');
    const key = st.ask[0], p = key && !busy() ? posOf(key) : null;
    if (!p) { if (el) el.remove(); return; }
    if (!el) { hush(); el = document.createElement('section'); el.id = 'dxAsk'; el.className = 'dx-pop'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'The trade that just closed'); document.body.appendChild(el); el.addEventListener('pointerenter', () => { st.askAt = Date.now() + 60000; }); }
    if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    if (st.fact[key] === undefined && window.TREV) { st.fact[key] = null; TREV.facts(p).then(f => { st.fact[key] = f && f.story[0] || null; askCard(); }).catch(() => {}); }
    const run = losingRun(p), first = byEng.POS.length === 1, rb = rulesOf(p);
    const line = run >= 2 ? `That is ${run} losses in a row. The next trade can wait a minute.` : first ? 'Your first trade is in the book. A minute looking back at it is worth more than the result.' : st.fact[key] || '';
    const pay = (t, v) => `<div><span>${t}</span><b>${v}</b></div>`, open = el.querySelector('details') && el.querySelector('details').open;
    const h = `<div class="dx-askhd">${flagIco(p)}<div class="grow"><b>${esc(p.pair)}</b><span class="dx-dim">${p.side === 'buy' ? 'Buy' : 'Sell'} closed at ${clock(p.closeTime)}</span></div><button type="button" class="dx-x" data-dx="asklater" aria-label="Review later">✕</button></div>
      <div class="dx-askres"><b class="${tone(p.c)}">${money(p.c)}</b>${p.r != null ? `<span class="${tone(p.c)}">${rTxt(p.r)}</span>` : ''}</div>
      ${line ? `<p class="dx-askln">${esc(line)}</p>` : ''}
      <details ${open ? 'open' : ''}><summary>Breakdown</summary>${pay('Entry to exit', `${esc(String(p.entry))} → ${esc(String(+p.exit.toFixed(5)))}`)}${pay('Held', held(p.closeTime - p.openTime))}${p.account === 'paper' ? '' : pay('Before costs', money(Math.round((p.gross || 0) * 100))) + pay('Commission and swap', money(Math.round(((p.swap || 0) - (p.comm || 0)) * 100)))}</details>
      ${rb.length ? `<p class="dx-flag">The app saw: ${rb.map(i => esc(ruleName(i).toLowerCase())).join(', ')}.</p>` : ''}
      <p class="dx-q">Did you follow your plan?</p>${segOf('Followed plan', 'follow', p.key, ['Yes', 'Partly', 'No'], p.follow)}
      ${p.follow ? `<input type="text" maxlength="300" data-dxc="note" data-k="${esc(p.key)}" value="${esc(p.noteTxt || '')}" placeholder="One line for next time" aria-label="One line for next time">` : ''}
      <div class="dx-askft"><button type="button" class="dx-btn ${run >= 2 ? '' : 'pri'}" data-dx="full" data-v="${esc(p.key)}">Review full trade</button>${p.c < 0 ? `<button type="button" class="dx-btn ${run >= 2 ? 'pri' : 'ghost'}" data-dx="breathe">Take 60 seconds</button>` : ''}<span class="grow"></span><button type="button" class="dx-btn ghost" data-dx="${p.follow ? 'askdone' : 'asklater'}">${p.follow ? st.ask.length > 1 ? `Done, ${st.ask.length - 1} more` : 'Done' : 'Later'}</button></div>`;
    if (el._h !== h) { el.innerHTML = h; el._h = h; }
  }

  /* ── the workspace speaks up: one short message at the moment it helps, never two at once, never in
     Quick mode, never over a page the trader opened, and off with one switch ── */
  const TOLD = 'protrader.day.told.v1';
  const told = () => { const o = safe(() => JSON.parse(localStorage.getItem(TOLD)), null) || {}; return o.d === today() ? o : {d: today(), ids: []}; };
  function hush() { const e = $('dxSay'); if (e) e.remove(); clearTimeout(st.sayT); st.say = null; }
  const quickOn = () => safe(() => QX.active(), false);
  function tell(id, m) {
    const o = told();
    if (!P.talk || quickOn() || busy() || st.ask.length || $('dxAsk') || ($('dxSay') && !(m.now && ['hello', 'wrap'].includes(st.say))) || o.ids.includes(id)) return false;
    hush();      // m.now: a setup is worth more than a greeting
    o.ids.push(id); try { localStorage.setItem(TOLD, JSON.stringify(o)); } catch (_) {}
    const el = document.createElement('section'); el.id = 'dxSay'; el.className = 'dx-pop'; el.setAttribute('role', 'status');
    el.innerHTML = `<div class="dx-askhd">${m.ico || ''}<div class="grow"><b>${esc(m.t)}</b></div><button type="button" class="dx-x" data-dx="hush" aria-label="Close">✕</button></div><p>${esc(m.s)}</p>${m.act ? `<div class="dx-askft"><button type="button" class="dx-btn pri" data-dx="${m.act[1]}" ${m.act[2] ? `data-v="${esc(m.act[2])}"` : ''}>${esc(m.act[0])}</button>${m.act2 ? `<button type="button" class="dx-btn ghost" data-dx="${m.act2[1]}" ${m.act2[2] ? `data-v="${esc(m.act2[2])}"` : ''}>${esc(m.act2[0])}</button>` : ''}<button type="button" class="dx-btn ghost" data-dx="hush">Not now</button></div>` : ''}`;
    document.body.appendChild(el); st.say = id;
    const gone = () => { if (el.matches(':hover') || el.contains(document.activeElement)) st.sayT = setTimeout(gone, 4000); else hush(); }; st.sayT = setTimeout(gone, m.ms || 14000);
    return true;
  }
  /* Open trades on the account in use, the same shape for paper and cTrader. */
  function openTrades() {
    const key = acctKey();
    if (key === 'paper') return (safe(() => TR.positions, []) || []).map(p => ({id: 'p' + p.id, key: `paper|id${p.id}@${p.entry}`, sym: p.symbol, label: p.label, side: p.side, entry: p.entry, stop: p.sl0 ?? p.sl, sl: p.sl, at: p.openTime, risk: p.risk0, lots: p.volume, quick: p.mode === 'quick'}));
    if (key && key.startsWith('ctrader:')) return (safe(() => CTR.state.positions, []) || []).map(p => ({id: 'c' + p.id, key: key + '|' + p.id, sym: p.app, label: safe(() => PAIR_MAP[p.app].label, p.symbol), side: p.side, entry: p.entry, stop: p.sl, sl: p.sl, at: p.opened, risk: null, lots: p.lots}));
    return [];
  }
  const dot = t => String(t).replace(/[.!]?$/, m => m || '.');
  function onFilled() {
    const p = openTrades().filter(x => !x.quick).sort((a, b) => b.at - a.at)[0], pb = active(), l = P.limits, f = facts(); if (!p || Date.now() - p.at > 20000) return;
    const loss = p.risk > 0 ? p.risk : p.sl != null ? safe(() => Math.abs(otPnl(p.side, p.entry, p.sl, +p.lots, p.sym)), null) : null;
    const bits = [p.sl == null ? 'This trade has no stop yet.' : loss ? `${plain(loss)} is at risk if the stop is hit.` : '', l.maxTrades && f.trades >= l.maxTrades ? `That was trade ${f.trades} of ${l.maxTrades} for today.` : '', pb && (pb.manage || [])[0] ? dot(`Your plan now: ${pb.manage[0]}`) : ''].filter(Boolean);
    if (bits.length) tell('in:' + p.id, {ico: flagIco({sym: p.sym, pair: p.label}), t: `You ${p.side === 'buy' ? 'bought' : 'sold'} ${p.label}`, s: bits.join(' '), ms: 11000});
  }
  function moments(f) {
    if (!P.talk || st.say || st.ask.length || quickOn() || busy()) return;
    const v = view(today()), hour = +new Intl.DateTimeFormat('en-GB', {timeZone: TZ, hour: '2-digit', hourCycle: 'h23'}).format(Date.now()), who = String((user() || {}).name || '').trim().split(/\s+/)[0], l = P.limits;
    if (v.next === 'prepare' && !v.trades && !v.ended && Date.now() - st.startAt > 5000 && hour >= 5) { const k = streak(); if (tell('hello', {t: `Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}${who ? ', ' + who : ''}`, s: `${k.cur > 1 ? `${k.cur} kept days in a row. ` : ''}${plural(v.left, 'small step')} before your first trade. The app ticks most of them for you.`, act: ['Get ready', 'go', 'prepare']})) return; }
    const pb = active(), plan = pb && (pb.manage || []).find(x => /\b1\s*r\b/i.test(x));
    for (const p of openTrades()) {
      if (p.quick) continue;
      const q = safe(() => otQuote(p.sym), null), d = p.stop != null ? Math.abs(p.entry - p.stop) : 0, at = q && q.ok ? (p.side === 'buy' ? q.bid : q.ask) : null, ico = flagIco({sym: p.sym, pair: p.label});
      if (plan && d && at != null && (at - p.entry) * (p.side === 'buy' ? 1 : -1) >= d && tell('1r:' + p.id, {ico, t: `${p.label} has reached 1R`, s: dot(`Your plan says: ${plan}`)})) return;
      const e = safe(() => EVX.nextBig(p.sym), null), mins = e ? Math.round((e.at - Date.now()) / 60000) : 99;
      if (e && mins <= 15 && mins >= 1 && tell('news:' + e.id, {ico, t: `${e.name} in ${plural(mins, 'minute')}`, s: `You have ${p.label} open. Spreads can widen and price can jump when it comes out.`, act: ['See the event', 'news']})) return;
    }
    if (l.lossPct && f.known && f.start > 0) { const m = f.start * l.lossPct / 100, used = -(f.net || 0); if (used >= m * 0.7 && used < m && tell('nearloss', {t: 'Close to your loss limit', s: `${plain(used)} of ${plain(m)} used today. ${plain(m - used)} is left.`, act: ['See my limits', 'tab', 'limits']})) return; }
    const last = Math.max(0, ...v.f.list.map(p => p.closeTime));
    if (v.next === 'close' && v.closed && !v.open && Date.now() - last > 45 * 60000) tell('wrap', {t: 'Done for today?', s: `${plural(v.closed, 'trade')}, all reviewed. Closing the day takes one line.`, act: ['Close the day', 'go', 'close']});
  }

  /* ── the full review (static/trade-review-v1.js) ── */
  const flagNames = p => rulesOf(p).map(ruleName);
  function review(key, o) {
    const go = () => {
      const p = posOf(key); if (!p || !window.TREV) return false;
      const d = C.dayKey(p.closeTime, TZ), L = (trades().get(d) || []).filter(x => x.account === p.account || d === today()).sort((a, b) => a.closeTime - b.closeTime), el = $('dxAsk'); if (el) el.remove(); hush();
      TREV.open(p, Object.assign({list: L, onClose: () => { byEng = null; askCard(); paint(); render(true); }}, isOpen() ? {back: 'Back to Today'} : {}, o)); return true;
    };
    if (!go()) safe(() => window.JV3.dayLoad(true)).then(() => { byEng = null; if (!go()) say('That trade is not in the journal yet. Try again in a moment.'); }).catch(() => {});
  }
  /* The five parts of a trading day, each ticked only when it is true. Null for a trade from another day. */
  function process(p) {
    if (C.dayKey(p.closeTime, TZ) !== today()) return null;
    byEng = null; const v = view(today()), L = v.f.list, yes = L.filter(x => x.follow === 'Yes').length, on = C.anyLimit(P.limits), bad = L.filter(broke).length;
    return {left: v.toReview, ended: v.ended || v.open > 0, rows: [
      {t: 'Prepared', ok: v.ready, s: v.ready ? 'Your routine was done' : `${v.prep.length - v.left} of ${plural(v.prep.length, 'step')} done`, act: 'prep', go: 'Finish it'},
      {t: 'Protected', ok: on && !v.f.over, s: !on ? 'No daily limits set' : v.f.over ? `${plural(v.f.over, 'trade')} past your own limit` : 'Your daily limits were on', act: on ? '' : 'limits', go: 'Set limits'},
      {t: 'Traded your plan', ok: L.length > 0 && yes === L.length && !bad, s: `${yes} of ${L.length} followed the plan${bad ? `, ${plural(bad, 'rule break')}` : ''}`},
      {t: 'Journaled', ok: true, s: `${plural(L.length, 'trade')} saved for you`},
      {t: 'Reviewed', ok: !v.toReview, s: v.toReview ? `${v.toReview} still to review` : 'Every closed trade looked at'}]};
  }

  /* ── the trading plan beside the chart: the active playbook, checked against the market on screen ── */
  const PLAN = 'protrader.plan.v1', TFW = [[/\b(?:daily|1\s?d(?:ay)?)\b/i, '1d'], [/\bweekly\b/i, '1w'], [/\b4\s?h(?:r|our)?s?\b/i, '4h'], [/\b2\s?h\b/i, '2h'], [/\b1\s?h(?:r|our)?\b|\bhourly\b/i, '1h'], [/\b30\s?m(?:in)?s?\b/i, '30m'], [/\b15\s?m(?:in)?s?\b/i, '15m'], [/\b5\s?m(?:in)?s?\b/i, '5m'], [/\b1\s?m(?:in)?\b/i, '1m']];
  const tfOf = t => { const m = TFW.find(x => x[0].test(t)); return m ? m[1] : null; };
  const planMem = () => { const o = safe(() => JSON.parse(localStorage.getItem(PLAN)), null) || {}; return o.d === today() ? o : {d: today(), steps: {}, seen: {}, read: null}; };
  const planSet = f => { const o = planMem(); f(o); try { localStorage.setItem(PLAN, JSON.stringify(o)); } catch (_) {} };
  function planState() {
    const pb = active(); if (!pb) return null;
    const m = planMem(), sym = safe(() => S.sym, ''), done = m.steps[pb.id + '|' + sym] || [], c = C.checklist(pb, safe(() => window.JPRO.ticketHand(pb.id), {}), ticketCtx()), proc = pb.process || [], inIt = openTrades().filter(p => p.sym === sym && !p.quick).sort((a, b) => b.at - a.at)[0] || null, was = inIt && safe(() => window.JV3.noteOf('trade:' + inIt.key), null), hit = was && was.playbookId === pb.id ? c.rows.filter(r => r.required && (was.checkedRules || []).includes(r.id)).length : null;
    const met = done.filter(i => i < proc.length).length + c.met, total = proc.length + c.total, miss = c.rows.find(r => r.required && !r.on), step = proc.findIndex((_, i) => !done.includes(i)), all = met === total && total > 0;
    if (inIt) return {pb, sym, name: safe(() => PAIR_MAP[sym].label, sym), done, c, proc, met: hit == null ? 0 : hit, total: hit == null ? 0 : c.total, all: hit != null && hit === c.total, inIt, seen: m.seen[sym] || {}, read: m.read, now: 'You are in. Manage it by the plan'};
    const p = {pb, sym, name: safe(() => PAIR_MAP[sym].label, sym), done, c, proc, met, total, all, inIt, seen: m.seen[sym] || {}, read: m.read, step: step >= 0 ? proc[step] : '', left: step >= 0 ? proc[step] : miss ? miss.text : '',
      now: all ? 'This setup matches your plan' : step >= 0 ? `Next: ${esc(proc[step])}` : miss ? `Missing: ${esc(miss.text)}` : 'Read your plan'};
    const w = window.PLANW && safe(() => window.PLANW.state(pb), null); if (w) { const h = window.PLANW.headline(w, p); p.watch = w; p.head = h[0]; p.now = esc(h[1]); }
    return p;
  }
  const ring = (p, n) => { const r = 15.5, len = 2 * Math.PI * r, f = p.total ? p.met / p.total : 0; return `<svg class="dx-ring ${p.all ? 'ok' : ''}" width="${n}" height="${n}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="${r}"/><circle cx="18" cy="18" r="${r}" stroke-dasharray="${(len * f).toFixed(1)} ${len.toFixed(1)}" ${f ? '' : 'style="display:none"'}/></svg>`; };
  const ago = ms => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? plural(m, 'minute') + ' ago' : 'at ' + clock(ms); };
  function planHtml() {
    const p = planState(), all = books();
    if (!p && all.length) return `<div class="dxp-none"><h3>Nothing is being watched yet</h3><p>${all.length > 1 ? 'You have playbooks, but none of them is switched on.' : 'You have a playbook, but it is not switched on.'} Pick one and the app starts ticking its chart checks here.</p><div class="dxp-pick">${all.slice(0, 6).map(b => `<button type="button" class="dx-btn${all.length > 1 ? '' : ' pri'}" data-dx="use" data-v="${esc(b.id)}">${all.length > 1 ? '' : 'Watch '}${esc(b.name)}</button>`).join('')}</div>${btn('See my playbooks', 'tab', 'playbook', 'txt')}</div>`;
    if (!p) return `<div class="dxp-none"><h3>Your plan, beside the chart</h3><p>Write down what must be true before you enter. The app checks what it can against the chart, you tick the rest, and it tells you when a setup matches.</p>${btn('Set up my plan', 'tab', 'playbook', 'pri')}</div>`;
    const {pb, c} = p, tick = (on, no) => `<i class="${on ? 'ok' : no ? 'no' : ''}" aria-hidden="true">${on ? '✓' : no ? '✕' : ''}</i>`;
    const step = (t, i) => { const tf = tfOf(t), on = p.done.includes(i), seen = tf && p.seen[tf], here = tf && safe(() => S.tf, '') === tf; return `<li class="${on ? 'on' : ''}"><button type="button" class="dxp-row" data-dx="planstep" data-v="${i}" aria-pressed="${on}">${on ? tick(true) : `<i aria-hidden="true">${i + 1}</i>`}<span>${esc(t)}${seen ? `<small>${tf.toUpperCase()} looked at ${ago(seen)}</small>` : ''}</span></button>${tf && !here && !on ? `<button type="button" class="dxp-tf" data-dx="plantf" data-v="${tf}" title="Show ${tf.toUpperCase()} on the chart">${tf.toUpperCase()}</button>` : ''}</li>`; };
    const W = p.watch && window.PLANW, next = W && !p.inIt ? c.rows.find(r => r.required && !r.on && r.measured && r.measured.watch) : null;
    const rule = r => { const m = r.measured, no = m && m.ok === false && !r.on; return `<li class="${r.on ? 'on' : no ? 'no' : ''}${r === next ? ' next' : ''}"><button type="button" class="dxp-row" data-dx="planrule" data-v="${esc(r.id)}" aria-pressed="${r.on}">${tick(r.on, no)}<span>${esc(r.text)}${r.required ? '' : ' <em>optional</em>'}${m && !r.byHand ? `<small>${esc(m.why)}${m.at ? ` · ${esc(m.at)}` : ''}</small>` : r.byHand && m ? `<small>${r.on ? 'Ticked' : 'Unticked'} by you. The app reads: ${esc(m.why)}</small>` : W && !m ? '<small>Yours to judge. Tap to tick it.</small>' : ''}${m && m.soon && !r.byHand && !p.inIt ? `<small class="pw-soon ${m.soon[0]}">${m.soon[0] === 'on' ? 'Would tick' : 'Would come off'} if this ${m.soon[1]} candle closed right now</small>` : ''}</span></button>${W ? W.rowHtml(pb, r) : ''}${W ? W.termHtml(pb, r.id) : ''}</li>`; };
    const part = (id, t, note, body, on) => `<details class="dxp-part" data-part="${id}${p.inIt ? '|in' : ''}" ${(st.planOpen || {})[id + (p.inIt ? '|in' : '')] ?? on ? 'open' : ''}><summary><b>${t}</b><span>${note}</span></summary>${body}</details>`, text = L => `<ol class="dxp-txt">${L.map(x => `<li>${esc(x)}</li>`).join('')}</ol>`;
    return `<div class="dxp-hd">${all.length > 1 ? `<select data-dxc="planbook" aria-label="Trading plan">${all.map(b => `<option value="${esc(b.id)}" ${b.id === pb.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>` : `<h3>${esc(pb.name)}</h3>`}<button type="button" class="dx-link" data-dx="planedit" data-v="${esc(pb.id)}">Edit</button></div>${window.PLANW ? window.PLANW.headHtml(pb) : ''}
      <div class="dxp-score ${p.all ? 'ok' : ''}"><div class="dxp-ring">${ring(p, 62)}<b>${p.total ? `${p.met}<small>/${p.total}</small>` : '–'}</b></div><div class="grow">${p.inIt ? `<b>You are in ${esc(p.name)}</b><span>${p.total ? p.all ? 'Every rule was met when you entered. ' : `${p.met} of ${p.total} rules were met when you entered. ` : ''}Now manage it by the plan.</span>` : p.watch ? `<b>${esc(p.head)}</b><span>${p.now}</span>` : `<b>${p.all ? 'Matches your plan' : p.met === 0 ? 'Not checked yet' : 'Not yet'}</b><span>${p.all ? `Every step and rule is met on ${esc(p.name)}.` : `${p.now} on ${esc(p.name)}`}</span>`}</div></div>${W ? W.fillHtml(pb, p) : ''}
      ${p.proc.length ? part('read', 'Read the chart', p.inIt ? 'for the next one' : `${p.done.length} of ${p.proc.length}`, `<ul class="dxp-list">${p.proc.map(step).join('')}</ul>`, !p.inIt) : ''}
      ${part('rules', 'Before you enter', p.inIt ? 'for the next one' : `${c.met} of ${c.total}`, `<ul class="dxp-list">${c.rows.map(rule).join('')}</ul><p class="dxp-hint">${W ? 'Ticks come and go when a candle closes. All of them means “this is my setup”, not “this will win”. Tap a check to correct it.' : 'The app checks what it can measure from the order on your ticket. Tap to correct it.'}</p>`, !p.inIt)}${W ? W.moreHtml(pb, part) : ''}${window.PSTORY && !p.inIt ? part('story', 'How it plays out', '', '<div class="ps-slot" data-pstory="plan"></div>', false) : ''}
      ${(pb.manage || []).length ? part('manage', 'Once you are in', p.inIt ? 'now' : '', text(pb.manage), !!p.inIt) : ''}${(pb.exit || []).length ? part('exit', 'When to get out', '', text(pb.exit), !!p.inIt) : ''}
      <div class="dxp-ft">${p.watch && p.all && p.read ? btn('Open my ticket', 'pwticket', null, 'pri') : ''}${p.read ? `<span class="dxp-read">✓ Plan read ${ago(p.read)}</span>${btn('Read it again', 'planread', null, 'ghost')}` : btn('I have read my plan', 'planread', null, 'pri')}${p.done.length || c.rows.some(r => r.byHand) ? btn('Clear ticks', 'planclear', null, 'ghost') : ''}</div>`;
  }
  function paintPlan() {
    const el = $('planPane'); if (!el || !el.classList.contains('active') || !ready) return;
    const f = document.activeElement; if (f && el.contains(f) && f.tagName === 'SELECT') return;
    const h = planHtml(); if (el._h === h) return;
    const keep = f && el.contains(f) ? [f.dataset.dx, f.dataset.v] : null; el.innerHTML = h; el._h = h; safe(() => window.PLANW.pulse()); safe(() => window.PSTORY.mount());
    if (!el._wired) { el._wired = true; el.addEventListener('click', e => { const m = e.target.closest('summary'), d = m && m.parentNode; if (d) { st.planOpen = Object.assign({}, st.planOpen, {[d.dataset.part]: !d.open}); el._h = ''; } }); }
    if (keep) { const b = [...el.querySelectorAll(`[data-dx="${keep[0]}"]`)].find(x => x.dataset.v === keep[1]); if (b) b.focus({preventScroll: true}); }
  }

  /* ── the Today card: top of the desktop panel, a chip on the phone ── */
  const NEXT = {prepare: v => [`Get ready`, `${v.prep.length - v.left} of ${v.prep.length}`], trade: v => [v.open ? 'In a trade' : 'Ready to trade', v.open ? `${v.open} open` : 'wait for your setup'], review: v => [`Review ${plural(v.toReview, 'trade')}`, 'a minute each'], close: () => ['Close the day', 'one tap']};
  function barHtml() {
    const v = view(today()), f = facts(), l = P.limits, k = streak(), cur = f.known ? f.net : null;
    const n = f.trades == null ? '' : l.maxTrades ? `${f.trades} of ${l.maxTrades} trades` : plural(f.trades, 'trade');
    const lo = l.lossPct && f.start > 0 ? f.start * l.lossPct / 100 : 0, hi = l.profitPct && f.start > 0 ? f.start * l.profitPct / 100 : 0, h = hits();
    let track = '';
    if ((lo || hi) && cur != null) {
      const a = lo || hi, b = hi || lo, at = Math.max(0, Math.min(1, (cur + a) / (a + b))), zero = a / (a + b);
      track = `<div class="dxbar-track" role="img" aria-label="Today ${cash(cur)}${lo ? `, loss limit ${plain(lo)}` : ''}${hi ? `, target ${plain(hi)}` : ''}"><u style="left:${(zero * 100).toFixed(1)}%"></u><i class="${cur < 0 ? 'neg' : 'pos'}" style="left:${(Math.min(at, zero) * 100).toFixed(1)}%;width:${(Math.abs(at - zero) * 100).toFixed(1)}%"></i></div>
        <div class="dxbar-ends"><span>${lo ? '−' + plain(lo) + ' limit' : ''}</span><span>${hi ? '+' + plain(hi) + ' target' : ''}</span></div>`;
    }
    const nx = v.next ? NEXT[v.next](v) : null, pb = active();
    const ps = pb ? planState() : null, list = ps && !safe(() => $('planPane').classList.contains('active'), false) ? `<button type="button" class="dxbar-plan" data-dx="plan">${ring(ps, 26)}<span class="grow"><b>${esc(pb.name)}</b><small>${ps.now}</small></span><em>${ps.total ? `${ps.met}/${ps.total}` : ''}</em></button>` : '';
    return `<div class="dxbar-top"><button type="button" class="dxbar-open" data-dx="open" title="Open your trading day"><b>Today</b>${cur == null ? '' : `<span class="${tone(cur)}">${cash(cur)}</span>`}<span class="dx-dim">${n}</span></button>${k.cur > 1 ? `<span class="dxbar-streak" title="Kept days in a row">${k.cur} kept</span>` : ''}<button type="button" class="dx-x sm" data-dx="hidebar" aria-label="Hide the Today card">✕</button></div>
      ${track}${h.length ? `<p class="dxbar-hit ${l.action === 'lock' ? 'lock' : ''}">${esc(h[0].text)}</p>` : ''}
      ${nx ? `<button type="button" class="dxbar-next" data-dx="go" data-v="${v.next}"><span>${nx[0]}</span><small>${nx[1]}</small></button>` : `<p class="dxbar-done">Day closed${v.result === 'kept' ? ' and kept' : ''}. See you tomorrow.</p>`}
      ${!C.anyLimit(l) && !P.pending ? '<button type="button" class="dx-link" data-dx="tab" data-v="limits">Set your own daily limits</button>' : ''}${list}`;
  }
  function paintBar() {
    let b = $('dxBar'); const tabs = document.querySelector('#rightPanel .rpanel-tabs');
    if (!P.bar || !ready) { if (b) b.remove(); b = null; }
    else if (tabs) {
      if (!b) { b = document.createElement('section'); b.id = 'dxBar'; b.setAttribute('aria-label', 'Your trading day'); tabs.before(b); }
      const h = barHtml(); if (b._h !== h) { b.innerHTML = h; b._h = h; }
    }
    const chip = $('dxChip'), rail = $('dxWsBtn'), v = view(today()), lock = hits().length && P.limits.action === 'lock', txt = v.toReview ? `Review ${v.toReview}` : lock ? 'Limit reached' : `Day ${v.count}/4`, cls = v.toReview ? 'due' : lock ? 'lock' : v.result === 'kept' ? 'ok' : '';
    if (chip && chip._t !== txt + cls) { chip._t = txt + cls; chip.textContent = txt; chip.className = 'dx-chip ' + cls; }
    if (rail) { const dot = v.toReview || lock ? 'due' : v.next === 'prepare' ? 'todo' : v.result === 'kept' ? 'ok' : ''; if (rail.dataset.dot !== dot) rail.dataset.dot = dot; }
  }

  /* ── the page ── */
  const isOpen = () => !!$('dx') && !$('dx').hidden;
  function open(tab, step) {
    if (tab) st.tab = tab; if (step) st.step = step; else if (tab === 'today') st.step = null;
    let r = $('dx');
    if (!r) {
      r = document.createElement('div'); r.id = 'dx'; r.setAttribute('role', 'dialog'); r.setAttribute('aria-modal', 'true'); r.setAttribute('aria-label', 'Your trading day'); r.tabIndex = -1;
      document.body.appendChild(r);
    }
    if (r.hidden || !st.from) st.from = document.activeElement;
    r.hidden = false; document.documentElement.style.overflow = 'hidden'; st.draft = null; st.edit = null;
    render(true); r.focus({preventScroll: true}); r.scrollTop = 0; askCard();
    loadBooks(); safe(() => window.JV3.dayLoad()).then(() => { fcAt = 0; render(); }).catch(() => {});
    if (st.tab === 'playbook') seenBook();
  }
  function close() {
    const r = $('dx'); if (!r) return;
    r.hidden = true; document.documentElement.style.overflow = ''; safe(() => st.from.focus()); st.from = null; askCard(); paintBar();
  }
  function seenBook() { clearTimeout(st.pbT); if (active()) st.pbT = setTimeout(() => { if (isOpen() && st.tab === 'playbook') did('playbook'); }, 2500); }

  const row = (state, title, sub, act) => `<div class="dx-row"><i class="dx-dot ${state}" aria-hidden="true">${state === 'done' ? '✓' : state === 'bad' ? '✕' : ''}</i><div class="grow"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>${act || ''}</div>`;
  const btn = (t, dx, v, cls) => `<button type="button" class="dx-btn ${cls || ''}" data-dx="${dx}" ${v != null ? `data-v="${esc(v)}"` : ''}>${t}</button>`;

  function stepPrepare(v) {
    const ACT = {news: 'Open news', playbook: 'Open playbook', htf: 'Switch to 1H'}, r = rec('me', v.date);
    const rows = v.prep.map(p => {
      const at = p.at && p.at > 1e6 ? `Done at ${clock(p.at)}` : p.at ? 'Done' : '';
      if (p.kind === 'focus') return `<div class="dx-row"><i class="dx-dot ${p.at ? 'done' : ''}" aria-hidden="true">${p.at ? '✓' : ''}</i><label class="grow"><b>${esc(p.text)}</b><input type="text" maxlength="200" id="dxFocus" data-dxc="focus" value="${esc(r.focus || '')}" placeholder="e.g. Only London FVG retests on gold"></label></div>`;
      if (p.kind === 'own') return row(p.at ? 'done' : '', esc(p.text), at || 'Your own step: tick it when it is done', btn(p.at ? 'Undo' : 'Done', 'own', p.id, p.at ? 'ghost' : ''));
      const off = p.kind === 'news' && !(window.EVX && EVX.on), none = p.kind === 'playbook' && !active();
      return row(p.at ? 'done' : '', esc(p.text), at ? at + ', seen by the app' : off ? 'The news calendar is off right now: tick this by hand' : none ? 'Choose your playbook first' : p.kind === 'htf' ? 'Ticks itself after five seconds on 1H or higher' : 'Ticks itself when you open it', p.at ? '' : off ? btn('Done', 'own', p.id) : btn(ACT[p.kind], 'do', p.kind));
    }).join('');
    if (!st.routineEdit) return `${rows}${active() && window.PSTORY ? '<div class="ps-slot" data-pstory="today"></div>' : ''}<div class="dx-foot"><span class="dx-dim">${v.ready ? 'You are prepared.' : 'Nothing here blocks a trade. It only decides whether today counts as prepared.'}</span>${btn('Change steps', 'redit', null, 'ghost')}</div>`;
    return `<div class="dx-edit">${P.routine.map((x, i) => `<div class="dx-row"><input type="text" maxlength="80" data-dxr="${i}" value="${esc(x.text)}" aria-label="Step ${i + 1}">${btn('Remove', 'rdel', i, 'ghost')}</div>`).join('')}
      ${P.routine.length < 6 ? `<div class="dx-row"><input type="text" maxlength="80" id="dxNewStep" placeholder="Add your own step" aria-label="New step">${btn('Add', 'radd')}</div>` : '<p class="dx-dim">Six steps is the most. Short routines get done.</p>'}
      <div class="dx-foot">${btn('Back to the standard four', 'rstd', null, 'ghost')}${btn('Finished', 'redit', null, 'pri')}</div></div>`;
  }
  function meter(name, now, max, txt, bad) { return `<div class="dx-meter"><div><b>${name}</b><span>${txt}</span></div><div class="dx-bar" role="img" aria-label="${name}: ${esc(txt)}"><i class="${bad ? 'bad' : ''}" style="width:${Math.max(0, Math.min(100, max ? now / max * 100 : 0)).toFixed(0)}%"></i></div></div>`; }
  function limitMeters() {
    const l = P.limits, f = facts(), out = [];
    if (l.maxTrades) out.push(meter('Trades', f.trades || 0, l.maxTrades, `${f.trades == null ? '—' : f.trades} of ${l.maxTrades}`, f.trades >= l.maxTrades));
    if (l.lossPct) { const m = f.start * l.lossPct / 100, used = Math.max(0, -(f.net || 0)); out.push(meter('Loss limit', used, m, f.known ? `${plain(used)} of ${plain(m)} used` : 'waiting for the account', used >= m)); }
    if (l.profitPct) { const m = f.start * l.profitPct / 100, got = Math.max(0, f.realized || 0); out.push(meter('Target', got, m, f.known ? `${plain(got)} of ${plain(m)} banked` : 'waiting for the account')); }
    if (l.hours.on) out.push(`<div class="dx-meter"><div><b>Hours</b><span>${l.hours.from}–${l.hours.to}, ${C.inHours(l.hours, Date.now(), TZ) ? 'open now' : 'closed now'}</span></div></div>`);
    return out.join('');
  }
  function stepTrade(v) {
    const h = hits(), m = limitMeters(), key = acctKey(), ov = key ? rec(key, v.date).overrides || [] : [];
    return `${h.length ? `<div class="dx-note ${P.limits.action === 'lock' ? 'bad' : 'warn'}">${h.map(x => esc(x.text)).join(' ')}${P.limits.action === 'lock' ? ' New ticket orders are held. You can still close and protect trades.' : ''}</div>` : ''}
      ${m || '<p class="dx-dim">No limits of your own yet. Three trades and a 2% loss limit is a calm place to start.</p>'}
      ${key && key.startsWith('ctrader:') ? '<p class="dx-dim">cTrader ticket orders also keep the app\'s own limits: 1% a trade, 2% open, 3% a day, three losing trades.</p>' : ''}
      ${v.f.list.filter(broke).map(p => `<div class="dx-row"><i class="dx-dot bad" aria-hidden="true">✕</i><div class="grow"><b>${esc(p.pair)} ${esc(p.side)}, ${clock(p.closeTime)}</b><small>${rulesOf(p).map(i => esc(ruleName(i))).join(', ')}</small></div></div>`).join('')}
      ${ov.length ? `<p class="dx-flag">${plural(ov.length, 'trade')} taken past your limits today${ov.some(o => o.why) ? ': ' + ov.filter(o => o.why).map(o => `“${esc(o.why)}”`).join(', ') : ''}.</p>` : ''}
      <div class="dx-foot">${btn('Take 60 seconds', 'breathe', null, 'ghost')}${btn(m ? 'Change my limits' : 'Set my limits', 'tab', 'limits', m ? 'ghost' : 'pri')}</div>`;
  }
  function stepReview(v) {
    const L = v.f.list.slice().sort((a, b) => (a.follow ? 1 : 0) - (b.follow ? 1 : 0) || a.closeTime - b.closeTime);
    if (!L.length) return '<p class="dx-dim">Closed trades land here with two quick questions each.</p>';
    return L.map(p => `<details class="dx-trade" ${p.follow ? '' : 'open'}><summary><i class="dx-dot ${p.follow ? 'done' : ''}" aria-hidden="true">${p.follow ? '✓' : ''}</i>${flagIco(p)}<span class="grow"><b>${esc(p.pair)}</b> <span class="dx-dim">${esc(p.side)} · ${clock(p.closeTime)}</span></span><span class="${tone(p.c)}">${money(p.c)}${p.r != null ? `<small>${rTxt(p.r)}</small>` : ''}</span></summary><div class="dx-tq">${questions(p)}<div class="dx-foot">${btn(p.done ? 'Open the review' : 'Review and replay', 'full', p.key, p.done ? 'ghost' : 'pri')}</div></div></details>`).join('')
      + `<div class="dx-foot"><span class="dx-dim">Answers are saved in your journal.</span>${btn('Open the journal', 'journal', null, 'ghost')}</div>`;
  }
  function stepClose(v) {
    const r = rec('me', v.date), nk = 'day:paper:' + v.date, key = acctKey(), k = key && key !== 'mt5' ? `day:${key}:${v.date}` : nk, n = safe(() => window.JV3.noteOf(k), null);
    if (r.end) return `<p>${v.result === 'kept' ? 'Kept. ' : ''}${v.trades ? `${plural(v.trades, 'trade')} today` : r.noTrade ? `No trade: ${esc(r.noTrade.toLowerCase())}` : 'No trade today'}, closed at ${clock(r.end)}.</p><div class="dx-foot">${btn('Reopen the day', 'reopen', null, 'ghost')}${btn('See today\'s review', 'tab', 'reviews', 'pri')}</div>`;
    return `<label class="dx-lb">One line on today<input type="text" maxlength="300" data-dxc="daynote" data-k="${esc(k)}" value="${esc(n && n.text || '')}" placeholder="What went well, what to change"></label>
      ${v.trades ? '' : `<p class="dx-q">No trade today?</p><div class="dx-seg wrap" role="group" aria-label="Why no trade">${C.NO_TRADE.map(t => `<button type="button" data-dx="notrade" data-v="${t}" aria-pressed="${r.noTrade === t}">${t}</button>`).join('')}</div><p class="dx-dim">Waiting for a setup that never came is a good day. Prepared and patient counts as kept.</p>`}
      ${v.toReview ? `<p class="dx-dim">Review ${plural(v.toReview, 'trade')} first so the day can count.</p>` : ''}
      <div class="dx-foot">${btn('Close the day', 'endday', null, 'pri')}</div>`;
  }
  function tabToday() {
    const v = view(today()), cur = st.step || v.next || 'close', k = streak(), H = history(28), pad = C.parts(Date.parse(H[0].date + 'T12:00:00Z'), 'UTC').wd - 1, yk = C.addDays(today(), -1), y = yk >= firstDay() ? view(yk) : {toReview: 0};
    const BODY = {prepare: stepPrepare, trade: stepTrade, review: stepReview, close: stepClose};
    const RES = {kept: 'kept', broken: 'not kept', neutral: 'no trading, or not prepared', open: 'in progress', none: 'nothing recorded'};
    return `<div class="dx-grid"><div>
      ${y.toReview ? `<div class="dx-note warn">Yesterday still has ${plural(y.toReview, 'trade')} to review. ${btn('Finish it', 'yday', null, 'sm')}</div>` : ''}
      <ol class="dx-steps">${v.steps.map((s, i) => `<li class="${s.state} ${cur === s.id ? 'cur' : ''}"><button type="button" class="dx-step" data-dx="step" data-v="${s.id}" aria-expanded="${cur === s.id}"><i aria-hidden="true">${s.state === 'done' ? '✓' : s.state === 'broken' ? '✕' : i + 1}</i><b>${s.name}</b><span>${s.note}</span></button>${cur === s.id ? `<div class="dx-body">${BODY[s.id](v)}</div>` : ''}</li>`).join('')}</ol></div>
      <aside><section class="dx-card"><h3>${k.cur ? plural(k.cur, 'kept day') + ' in a row' : 'Kept days'}</h3>
        <div class="dx-cal-hd" aria-hidden="true"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div>
        <div class="dx-cal" role="list">${'<span></span>'.repeat(pad)}${H.map(d => { const sv = k.saved.includes(d.date), t = `${dateTxt(d.date)}: ${sv ? 'not kept, saved by your freeze' : RES[d.result]}`; return `<span role="listitem" class="${sv ? 'saved' : d.result}" title="${t}${d.why ? ' (' + esc(d.why) + ')' : ''}" aria-label="${t}">${d.result === 'kept' ? '✓' : d.result === 'broken' ? '✕' : +d.date.slice(8)}</span>`; }).join('')}</div>
        <p class="dx-dim">${k.best ? `Best run ${k.best}.` : 'Your first kept day starts the count.'}${k.freeze ? ' One freeze saved: the next broken day will not end your run.' : k.saved.length ? ' The amber day was saved by a freeze.' : ''}</p>
        <details><summary>What counts as kept?</summary><p class="dx-dim">You prepared, no rule was broken and every closed trade was reviewed. A prepared day with no setup also counts. Days without trading change nothing. Every seven kept days earns one freeze. Profit is never part of it.</p></details></section>
        <section class="dx-card"><h3>After each trade</h3><label class="dx-sw"><input type="checkbox" data-dxc="prompt" ${P.prompt ? 'checked' : ''}><span>Show me the result card when a ticket trade closes</span></label><label class="dx-sw"><input type="checkbox" data-dxc="talk" ${P.talk ? 'checked' : ''}><span>Speak up at the right moments: the start of the day, 1R, news, my limits</span></label><label class="dx-sw"><input type="checkbox" data-dxc="feel" ${P.feel ? 'checked' : ''}><span>Ask how I felt. Only I can see it</span></label><label class="dx-sw"><input type="checkbox" data-dxc="bar" ${P.bar ? 'checked' : ''}><span>Show the Today card beside the chart</span></label><p class="dx-dim">Quick mode is never interrupted. Its trades wait in Review.</p></section></aside></div>`;
  }

  function tabLimits() {
    const l = limits(), f = facts();
    if (!st.draft) st.draft = JSON.parse(JSON.stringify(P.pending ? C.cleanLimits(P.pending.limits) : l));
    const d = st.draft, reached = hits().some(h => h.id !== 'hours'), next = C.changeLimits(P, d, Date.now(), TZ, reached), dirty = JSON.stringify(C.cleanLimits(d)) !== JSON.stringify(P.pending ? C.cleanLimits(P.pending.limits) : l);
    const eff = k => !dirty ? (P.pending && (P.held || []).includes(k) ? '<em class="wait">from tomorrow</em>' : '') : JSON.stringify(C.cleanLimits(d)[k]) === JSON.stringify(l[k]) ? '' : next.held.includes(k) ? '<em class="wait">waits until tomorrow</em>' : '<em class="now">counts now</em>';
    const step = (k, unit, by, lo, hi, dp, hint, def) => { const on = d[k] != null; return `<div class="dx-lim ${on ? '' : 'off'}"><label class="dx-sw"><input type="checkbox" data-dxl="${k}" data-def="${def}" ${on ? 'checked' : ''}><b>${{maxTrades: 'Trades a day', lossPct: 'Daily loss limit', profitPct: 'Daily target'}[k]}</b></label>${eff(k)}
      ${on ? `<div class="dx-num"><button type="button" data-dx="num" data-v="${k}|${-by}|${lo}|${hi}|${dp}" aria-label="Less">−</button><output>${(+d[k]).toFixed(dp).replace(/\.0$/, '')}${unit}</output><button type="button" data-dx="num" data-v="${k}|${by}|${lo}|${hi}|${dp}" aria-label="More">+</button></div>` : ''}<small>${hint(on)}</small></div>`; };
    const was = hits().map(h => h.id), already = dirty ? C.reachedLimits(next.limits, f, Date.now(), TZ).filter(h => !was.includes(h.id) && h.id !== 'hours') : [];
    const inMoney = p => f.start > 0 && p ? ` (${plain(f.start * p / 100)} today)` : '';
    const undo = P.prev && !reached && Date.now() - P.prev.at < C.UNDO_MS && JSON.stringify(C.cleanLimits(P.prev.limits)) !== JSON.stringify(l);
    return `<div class="dx-grid"><div><section class="dx-card"><h3>My own limits</h3><p class="dx-dim">Set them when you are calm. They work when you are not.</p>
      ${!C.anyLimit(d) ? `<div class="dx-note">Not sure? Start with three trades and a 2% loss limit. ${btn('Use these', 'preset', null, 'sm pri')}</div>` : ''}
      ${step('maxTrades', '', 1, 1, 50, 0, on => on ? 'Counts trades opened today, open ones too.' : 'Stops the fourth and fifth trade of a bad morning.', 3)}
      ${step('lossPct', '%', 0.5, 0.5, 3, 1, on => on ? `Of the day's opening balance${inMoney(d.lossPct)}. Open trades count.` : 'Tighter than the app\'s own 3% limit.', 2)}
      ${step('profitPct', '%', 0.5, 0.5, 100, 1, on => on ? `Closed profit${inMoney(d.profitPct)}. Stops you giving a good day back.` : 'Optional. It also stops you on your best days, so use it only if you tend to give profits back.', 3)}
      <div class="dx-lim ${d.hours.on ? '' : 'off'}"><label class="dx-sw"><input type="checkbox" data-dxl="hours" ${d.hours.on ? 'checked' : ''}><b>Trading hours</b></label>${eff('hours')}
        ${d.hours.on ? `<div class="dx-hours"><label>From<input type="time" data-dxl="from" value="${d.hours.from}"></label><label>To<input type="time" data-dxl="to" value="${d.hours.to}"></label></div><div class="dx-seg wrap" role="group" aria-label="Trading days">${[1, 2, 3, 4, 5, 6, 7].map(x => `<button type="button" data-dx="dayof" data-v="${x}" aria-pressed="${d.hours.days.includes(x)}">${WD[x]}</button>`).join('')}</div>` : ''}<small>${esc(TZ.replace(/_/g, ' '))} time.${d.hours.on ? '' : ' Keeps you in the sessions you know.'}</small></div></section>
      <section class="dx-card"><h3>When a limit is reached ${eff('action')}</h3><div class="dx-opts" role="radiogroup" aria-label="When a limit is reached">${[['lock', 'Hold new trades until tomorrow', 'The one that works. Recommended.'], ['reason', 'Make me write why first', 'The trade goes through and is marked in your review.'], ['warn', 'Only warn me', 'Recorded, never held.']].map(([v, t, s]) => `<label class="${d.action === v ? 'on' : ''}"><input type="radio" name="dxAct" data-dxl="action" value="${v}" ${d.action === v ? 'checked' : ''}><span><b>${t}</b><small>${s}</small></span></label>`).join('')}</div></section>
      <div class="dx-save">${dirty ? `<span class="dx-dim">${already.length ? `Already passed today: ${already.map(h => esc(h.text)).join(' ')}${next.limits.action === 'lock' ? ' Saving this holds new ticket trades until tomorrow.' : ''}` : next.held.length ? 'Tighter changes count now. Looser ones start tomorrow.' : 'This counts as soon as you save.'}</span>${btn('Cancel', 'lcancel', null, 'ghost')}${btn(st.saving === 'limits' ? 'Saving…' : 'Save my limits', 'lsave', null, 'pri')}` : undo ? `<span class="dx-dim">Saved at ${clock(P.prev.at)}. Changed your mind?</span>${btn('Undo the last change', 'lundo', null, 'ghost')}` : `<span class="dx-dim">${signed ? 'Saved to your account.' : 'Saved on this device. Sign in to keep them everywhere.'}</span>`}</div></div>
      <aside><section class="dx-card"><h3>How they work</h3><ul class="dx-ul"><li>They hold new orders from the order ticket and from Quick's Protected mode, on paper, cTrader and MT5.</li><li>On cTrader the server checks them too, so another device cannot get around them.</li><li>Closing a trade or moving a stop closer is never held.</li><li><b>Direct mode is never stopped.</b> A Direct trade past a limit goes straight through and is written down for your review.</li><li>Making a limit tighter counts now. Making it looser waits until tomorrow.</li></ul></section></aside></div>`;
  }

  function tabPlaybook() {
    if (st.edit) return editor(st.edit);
    const all = books(), a = active(), E = (trades(), byEng), sc = E && window.JPRO ? safe(() => window.JPRO.scorePlaybooks(all, E.POS, window.JPRO.getMissedLocal()), []) : [];
    const lines = (t, x) => x && x.length ? `<h4>${t}</h4><ol class="dx-ol">${x.map(i => `<li>${esc(i)}</li>`).join('')}</ol>` : '';
    const card = b => {
      const s = sc.find(x => x.pb.id === b.id) || {count: 0}, on = a && a.id === b.id, c = on ? C.checklist(b, safe(() => window.JPRO.ticketHand(b.id), {}), ticketCtx()) : null;
      return `<section class="dx-card ${on ? 'on' : ''}"><div class="dx-hd"><div class="grow"><h3>${esc(b.name)}</h3><small>${esc(b.timeframe || '')}${b.minRR ? ` · at least ${b.minRR}R` : ''}${(b.sessions || []).length ? ' · ' + esc(b.sessions.join(', ')) : ''}</small></div>${on ? '<span class="dx-tag ok">In use</span>' : btn('Use this one', 'use', b.id)}${btn('Edit', 'edit', b.id, 'ghost')}</div>
        ${b.description && on ? `<p class="dx-dim">${esc(b.description)}</p>` : ''}${on && window.PSTORY ? '<div class="ps-slot" data-pstory="playbook"></div>' : ''}
        ${s.count ? `<div class="dx-tiles"><div><span>Trades</span><b>${s.count}</b></div><div><span>Won</span><b>${s.winRate}%</b></div><div><span>Average</span><b class="${tone(s.avgR)}">${s.avgR == null ? '—' : rTxt(s.avgR)}</b></div><div><span>Rules met</span><b>${s.avgCompliance == null ? '—' : s.avgCompliance + '%'}</b></div></div>${s.count < 30 ? `<p class="dx-dim">${30 - s.count} more trades before these numbers mean much.</p>` : ''}` : on ? '<p class="dx-dim">No trades on it yet. New ticket trades are linked to it for you.</p>' : ''}
        ${on ? `${lines('How to read the chart', b.process)}<h4>Entry rules, against ${esc(safe(() => otSpec(S.sym).label, 'the chart'))} now</h4><ul class="dx-rules">${c.rows.map(r => `<li class="${r.on ? 'ok' : r.measured && r.measured.ok === false ? 'no' : ''}"><i aria-hidden="true">${r.on ? '✓' : r.measured && r.measured.ok === false ? '✕' : '○'}</i><span>${esc(r.text)}<small>${r.measured ? 'Checked by the app: ' + esc(r.measured.why) : 'You tick this one'}</small></span></li>`).join('')}</ul>${lines('Once you are in', b.manage)}${lines('When to get out', b.exit)}` : ''}</section>`;
    };
    const T = safe(() => window.JPRO.TEMPLATES, []).filter(t => !all.some(b => b.name === t.name));
    return `<div class="dx-grid"><div>${a ? card(a) : `<div class="dx-note">${all.length ? 'Choose the one playbook you are trading now. It is ready on every ticket.' : 'A playbook is your setup in writing: what must be true before you enter, and what you do after.'}</div>`}${all.filter(b => !a || b.id !== a.id).map(card).join('')}<div class="dx-foot">${btn('Write a playbook', 'new', null, a ? '' : 'pri')}</div></div>
      <aside>${T.length ? `<section class="dx-card"><h3>Starting points</h3>${T.map(t => `<div class="dx-row"><div class="grow"><b>${esc(t.name)}</b><small>${esc(t.description)}</small></div>${btn('Add', 'adopt', t.id)}</div>`).join('')}<p class="dx-dim">Outlines to make your own. None of them is a promise of profit.</p></section>` : ''}
      <section class="dx-card"><h3>Rules the app can check</h3><ul class="dx-ul"><li>On the chart: break of structure, change of character, liquidity sweep, order block, fair value gap, a retest, a zone like “50–79%”, “4H trend agrees”, “above the 200 EMA”, stop beyond the block</li><li>Reward to risk: “at least 2R”</li><li>Risk: “risk 1% or less”</li><li>News: “no red-folder news”</li><li>Spread, open session, ARIA score, stop is set</li></ul><p class="dx-dim">Write them in those words and they tick themselves in the Plan tab and on the ticket. You can always change the tick.</p></section></aside></div>`;
  }
  function editor(b) {
    const ta = (id, label, v, ph, n) => `<label class="dx-lb">${label}<textarea id="${id}" rows="${n}" placeholder="${ph}">${esc((v || []).join('\n'))}</textarea></label>`;
    return `<section class="dx-card dx-form"><h3>${b.id ? 'Edit playbook' : 'New playbook'}</h3>
      <label class="dx-lb">Name<input type="text" id="dxpName" maxlength="64" value="${esc(b.name || '')}" placeholder="London FVG retest"></label>
      <div class="dx-qrow"><label class="dx-lb">Timeframe<select id="dxpTf">${['1M', '5M', '15M', '30M', '1H', '4H', '1D', 'Any TF'].map(t => `<option ${(b.timeframe || '15M') === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label class="dx-lb">Smallest reward (R)<input type="number" id="dxpRr" step="0.1" min="0.5" max="15" value="${esc(b.minRR || 2)}"></label></div>
      ${ta('dxpProc', 'How to read the chart, in order', b.process, 'Mark the daily bias&#10;Wait for a sweep of the Asian high or low', 3)}
      ${ta('dxpRules', 'Entry rules, one per line', (b.rules || []).map(r => (r.required === false ? '? ' : '') + r.text), 'Displacement candle closed with FVG&#10;Risk 1% or less&#10;Target at least 2R&#10;No red-folder news', 6)}
      <p class="dx-dim">Start a line with ? to make it optional.</p>
      ${ta('dxpMan', 'Once you are in', b.manage, 'Leave the stop alone until 1R', 3)}${ta('dxpExit', 'When to get out', b.exit, 'Opposite side of the range', 2)}
      <p class="dx-err" id="dxpErr" role="alert"></p><div class="dx-foot">${b.id ? btn('Delete', 'pbdel', b.id, 'ghost') : ''}<span class="grow"></span>${btn('Cancel', 'pbcancel', null, 'ghost')}${btn('Save playbook', 'pbsave', null, 'pri')}</div></section>`;
  }
  function readEditor(b) {
    const L = id => $(id).value.split(/\r?\n/).map(s => s.trim()).filter(Boolean), old = b.rules || [], used = new Set();
    const rules = L('dxpRules').slice(0, 20).map(t => { const required = !t.startsWith('?'), text = t.replace(/^\?\s*/, ''), was = old.find(r => r.text === text && !used.has(r.id)); let id = was && was.id; for (let n = 1; !id; n++) if (!used.has('r' + n) && !old.some(r => r.id === 'r' + n)) id = 'r' + n; used.add(id); return Object.assign({id, text, required}, was && was.auto === false ? {auto: false} : {}); });
    return Object.assign({color: 'blue'}, b, {id: b.id || 'pb_' + Date.now().toString(36), name: $('dxpName').value.trim(), timeframe: $('dxpTf').value, minRR: parseFloat($('dxpRr').value) || 2, process: L('dxpProc'), manage: L('dxpMan'), exit: L('dxpExit'), rules});
  }

  function tabReviews() {
    const R = st.rv; if (!R.key) R.key = today();
    const curAcct = acctKey();
    if (!R.picked) R.acct = curAcct || 'all';
    const pr = C.periodOf(R.kind, R.key), all = (trades(), byEng ? byEng.POS.filter(isManual) : []);
    const accts = [...new Set((curAcct ? [curAcct] : []).concat(all.map(p => p.account)))];
    const list = all.filter(p => { const k = C.dayKey(p.closeTime, TZ); return k >= pr.a && k <= pr.b && (R.acct === 'all' || p.account === R.acct); }), s = C.stats(list, broke), nk = `review:${R.acct}:${R.kind}:${pr.a}`, n = safe(() => window.JV3.noteOf(nk), null) || {};
    const last = C.stats(all.filter(p => { const q = C.periodOf(R.kind, C.shift(R.kind, pr.a, -1)), k = C.dayKey(p.closeTime, TZ); return k >= q.a && k <= q.b && (R.acct === 'all' || p.account === R.acct); }), broke);
    const title = R.kind === 'd' ? dateTxt(pr.a, {weekday: 'long', month: 'long'}) : R.kind === 'w' ? `${dateTxt(pr.a, {weekday: undefined})} – ${dateTxt(pr.b, {weekday: undefined})}` : dateTxt(pr.a, {weekday: undefined, day: undefined, month: 'long', year: 'numeric'});
    const tile = (t, v, sub, cls) => `<div><span>${t}</span><b class="${cls || ''}">${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`, pc = (a, b) => b ? Math.round(a / b * 100) + '%' : '—';
    const cnt = {}; list.forEach(p => rulesOf(p).forEach(i => { cnt[i] = (cnt[i] || 0) + 1; })); const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
    const kept = R.kind === 'd' ? null : history(120).filter(d => d.date >= pr.a && d.date <= pr.b);
    const cmp = last.n && s.n && R.kind !== 'd' ? `The ${R.kind === 'w' ? 'week' : 'month'} before: ${money(last.netC)} from ${plural(last.n, 'trade')}, ${pc(last.n - last.breaks, last.n)} clean.` : '';
    const nm = a => safe(() => a === 'paper' ? 'Paper' : a.startsWith('import:') ? 'Imported ' + a.slice(7) : byEng.acctShort(a) || CTR.acctName(), a);
    return `<div class="dx-rvbar"><div class="dx-seg" role="group" aria-label="Review length">${[['d', 'Day'], ['w', 'Week'], ['m', 'Month']].map(([k, t]) => `<button type="button" data-dx="rvkind" data-v="${k}" aria-pressed="${R.kind === k}">${t}</button>`).join('')}</div>
      <div class="dx-pager"><button type="button" data-dx="rvgo" data-v="-1" aria-label="Earlier">‹</button><b>${title}</b><button type="button" data-dx="rvgo" data-v="1" aria-label="Later" ${pr.b >= today() ? 'disabled' : ''}>›</button></div>
      ${accts.length > 1 ? `<select data-dxc="rvacct" aria-label="Account"><option value="all">All accounts</option>${accts.map(a => `<option value="${esc(a)}" ${R.acct === a ? 'selected' : ''}>${esc(nm(a))}</option>`).join('')}</select>` : ''}</div>
      <div class="dx-grid"><div><section class="dx-card"><h3>The numbers</h3>${s.n ? `<div class="dx-tiles">${tile('Net', money(s.netC), s.netR == null ? '' : rTxt(s.netR), tone(s.netC))}${tile('Trades', s.n, `${s.wins} won, ${s.losses} lost${s.flat ? `, ${s.flat} flat` : ''}`)}${tile('Win rate', pc(s.wins, s.n))}${tile('Average win', s.avgWin == null ? '—' : rTxt(s.avgWin))}${tile('Average loss', s.avgLoss == null ? '—' : rTxt(s.avgLoss))}${tile('Profit factor', s.pf == null ? '—' : s.pf.toFixed(2), 'above 1 is profit')}${tile('Deepest dip', s.maxDD >= 0.05 ? '−' + s.maxDD.toFixed(1) + 'R' : '—')}${tile('Followed plan', pc(s.followed, s.answered), s.answered < s.n ? `${s.n - s.answered} not answered` : '')}${tile('Clean trades', pc(s.n - s.breaks, s.n), s.breaks ? plural(s.breaks, 'break') : 'no rule broken')}</div>
        ${s.best && s.best !== s.worst ? `<p class="dx-dim">Best: ${esc(s.best.pair)} ${rTxt(s.best.r)}. Worst: ${esc(s.worst.pair)} ${rTxt(s.worst.r)}. ${cmp}</p>` : cmp ? `<p class="dx-dim">${cmp}</p>` : ''}${s.n < 30 && R.kind !== 'd' ? '<p class="dx-dim">Under 30 trades, luck moves these numbers more than skill does. Judge the clean trades, not the money.</p>' : ''}` : '<p class="dx-dim">No trades closed in this period.</p>'}</section>
      ${top.length ? `<section class="dx-card"><h3>Rules broken</h3>${top.map(([i, c]) => `<div class="dx-row"><i class="dx-dot bad" aria-hidden="true">✕</i><div class="grow"><b>${esc(ruleName(i))}</b><small>${esc(safe(() => byEng.CK[i].rule, ''))}</small></div><b>${c}×</b></div>`).join('')}</section>` : ''}</div>
      <aside><section class="dx-card"><h3>In your words</h3>${[['well', 'What went well?', 'Something to repeat'], ['fix', 'What cost you?', 'One thing, not five'], ['rule', R.kind === 'd' ? 'One rule for tomorrow' : R.kind === 'w' ? 'One rule for next week' : 'One rule for next month', 'e.g. No trade in the first 15 minutes']].map(([k, t, ph]) => `<label class="dx-lb">${t}<textarea rows="2" maxlength="1000" data-dxc="rvtext" data-f="${k}" data-k="${nk}" placeholder="${ph}">${esc(n[k] || '')}</textarea></label>`).join('')}<p class="dx-dim" id="dxSaved" aria-live="polite">Saves as you type.</p></section>
      ${kept ? `<section class="dx-card"><h3>Days</h3><p>${kept.filter(d => d.result === 'kept').length} kept, ${kept.filter(d => d.result === 'broken').length} not kept.</p></section>` : ''}</aside></div>`;
  }

  function tabLinks() {
    const L = [], add = (ok, name, sub, act) => L.push(row(ok ? 'done' : ok === false ? 'bad' : '', name, sub, act)), r = safe(() => acctRoute(), {kind: 'paper', label: 'Paper'});
    const feed = safe(() => S.wsConnected, false), q = safe(() => otQuote(S.sym), {}), c = safe(() => CTR, null), ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'seconds ago' : Math.round(s / 60) + ' min ago'; };
    add(!!feed, 'Prices', feed ? `Live from Deriv${q.stale ? `. ${esc(safe(() => otSpec(S.sym).label, ''))} has no fresh price: its market may be closed` : ''}` : 'Reconnecting. New orders wait until prices are back', feed ? '' : btn('Reload', 'reload'));
    add(true, 'Orders go to', `${esc(r.label)}${r.real ? ': real money' : ''}`, btn('Switch', 'accounts', null, 'ghost'));
    if (c && c.enabled) { const on = safe(() => c.status.connected, false); add(on ? !c.err : null, 'cTrader', !on ? 'Not connected' : c.err ? esc(c.err) : c.lastUpdatedAt && c.routing() ? `${esc(c.acctName())}, checked ${ago(c.lastUpdatedAt)}` : 'Connected, not in use now', btn(on ? 'Manage' : 'Connect', 'accounts', null, on ? 'ghost' : '')); }
    if (safe(() => LIVE.shown && mt5Allowed(), false)) { const on = LIVE.online(); add(on, 'MT5 bridge', on ? 'Online. MT5 trades count toward your limits; reviews cover paper and cTrader' : 'Offline. Open MT5 on your computer with the PROTrader bridge running', btn('Manage', 'accounts', null, 'ghost')); }
    const ev = window.EVX && EVX.on; add(ev ? true : null, 'News calendar', ev ? 'On. It feeds your news pause and your morning check' : 'Off right now. Check a calendar yourself before you trade', ev ? btn('Open', 'do', 'news', 'ghost') : '');
    const perm = safe(() => Notification.permission, 'unsupported'); add(perm === 'granted' ? true : null, 'Alerts on this device', perm === 'granted' ? 'Allowed' : perm === 'denied' ? 'Blocked in your browser settings' : perm === 'default' ? 'Not turned on' : 'Not available in this browser', safe(() => typeof NOTIFY !== 'undefined', false) ? btn('Settings', 'alerts', null, 'ghost') : '');
    add(signed ? true : null, 'Your records', signed ? 'Limits, days, reviews and journal are saved to your account' : 'Saved on this device only', signed ? '' : btn('Sign in', 'signin'));
    return `<div class="dx-grid"><div><section class="dx-card"><h3>Connections</h3>${L.join('')}</section></div><aside><section class="dx-card"><h3>Reading this page</h3><p class="dx-dim">A tick means it is working now. A cross means it needs you. An empty circle is optional or not set up.</p></section></aside></div>`;
  }

  function render(force) {
    const r = $('dx'); if (!r || r.hidden) return;
    const f = document.activeElement;
    if (!force && f && r.contains(f) && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName) && !['checkbox', 'radio'].includes(f.type)) return;       // never redraw under someone typing
    const rt = safe(() => acctRoute(), {label: 'Paper'}), body = {today: tabToday, limits: tabLimits, playbook: tabPlaybook, reviews: tabReviews, links: tabLinks}[st.tab]();
    const h = `<div class="dx-in"><header class="dx-top"><div class="grow"><h2>${st.tab === 'today' ? dateTxt(today(), {weekday: 'long', month: 'long'}) : TABS.find(t => t[0] === st.tab)[1]}</h2><span class="dx-acct ${rt.real ? 'real' : ''}">${esc(rt.label)}</span></div><button type="button" class="dx-x" data-dx="close" aria-label="Back to the chart">✕</button></header>
      <nav class="dx-tabs" role="tablist">${TABS.map(([k, t]) => `<button type="button" role="tab" aria-selected="${st.tab === k}" data-dx="tab" data-v="${k}">${t}</button>`).join('')}</nav><main>${body}</main></div>`;
    if (r._h === h) return;
    const keep = f && r.contains(f) ? (f.dataset.dx || '') + '|' + (f.dataset.v || '') + '|' + (f.dataset.dxl || '') + '|' + (f.value || '') : null;
    const top = r.scrollTop; r.innerHTML = h; r._h = h; safe(() => window.PSTORY.mount()); if (r.scrollTop !== top) r.scrollTop = top;      // the story card moves over whole, so the page keeps its place
    if (keep) { const [dx, v, dl, val] = keep.split('|'), t = [...r.querySelectorAll(dx ? `[data-dx="${dx}"]` : dl ? `[data-dxl="${dl}"]` : 'none')].find(e => dx ? (e.dataset.v || '') === v : e.type !== 'radio' || e.value === val); if (t) t.focus({preventScroll: true}); }
  }

  /* ── a minute to breathe: fused Liquid Horizon waves + Living Petals ── */
  const BREATH_LS = 'protrader.breath.v1';
  const BREATH_PROTOS = {
    calm: {name: '4–6 Calm', cycles: 6, phases: [{id: 'in', label: 'Breathe in', dur: 4, from: 0, to: 1, freq: 396}, {id: 'out', label: 'Breathe out', dur: 6, from: 1, to: 0, freq: 264}]},
    box: {name: '4–4–4–4 Box', cycles: 4, phases: [{id: 'in', label: 'Breathe in', dur: 4, from: 0, to: 1, freq: 396}, {id: 'hold', label: 'Hold', dur: 4, from: 1, to: 1, freq: 440}, {id: 'out', label: 'Breathe out', dur: 4, from: 1, to: 0, freq: 297}, {id: 'hold', label: 'Rest', dur: 4, from: 0, to: 0, freq: 264}]},
    sigh: {name: 'Physiological Sigh', cycles: 6, phases: [{id: 'in', label: 'Inhale deeply', dur: 3, from: 0, to: 0.78, freq: 352}, {id: 'top', label: 'Top-up inhale', dur: 1.5, from: 0.78, to: 1, freq: 440}, {id: 'out', label: 'Long exhale', dur: 5.5, from: 1, to: 0, freq: 264}]},
  };
  const BREATH_CUES = [
    'Drop your shoulders. Unclench your jaw.',
    'One trade never defines your edge.',
    'Let the last candle go.',
    'Slow exhale. Your nervous system resets right here.',
    'Only take the next trade when your mind is quiet.',
    'Patience is a position.',
  ];
  const breathPrefs = () => { const o = safe(() => JSON.parse(localStorage.getItem(BREATH_LS)), null) || {}; return {proto: BREATH_PROTOS[o.proto] ? o.proto : 'calm', sound: !!o.sound}; };
  const saveBreathPrefs = p => { try { localStorage.setItem(BREATH_LS, JSON.stringify({proto: p.proto, sound: !!p.sound})); } catch (_) {} };
  const breathEase = t => -(Math.cos(Math.PI * t) - 1) / 2;
  function breathChime(b, freq) {
    if (!b || !b.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      if (!b.audio) b.audio = new AC();
      if (b.audio.state === 'suspended') b.audio.resume();
      const now = b.audio.currentTime, o1 = b.audio.createOscillator(), o2 = b.audio.createOscillator(), g = b.audio.createGain(), g2 = b.audio.createGain();
      o1.type = 'sine'; o1.frequency.setValueAtTime(freq, now);
      o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 1.5, now);
      g2.gain.setValueAtTime(0.08, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.06, now + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.85);
      o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(b.audio.destination);
      o1.start(now); o2.start(now); o1.stop(now + 1.95); o2.stop(now + 1.95);
    } catch (_) {}
  }
  function breathe() {
    if ($('dxBreath')) return;
    const pref = breathPrefs(), reduced = safe(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, false);
    const el = document.createElement('div');
    el.id = 'dxBreath'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Sixty-second reset');
    el.innerHTML = `<canvas id="dxbWave" class="dxb-wave" aria-hidden="true"></canvas><div id="dxbHalo" class="dxb-halo" aria-hidden="true"></div>
      <div class="dxb-ui">
        <div class="dxb-top">
          <div class="dxb-seg" role="group" aria-label="Breathing protocol">${Object.entries(BREATH_PROTOS).map(([k, p]) => `<button type="button" class="dxb-pill" data-dx="breathproto" data-v="${k}" aria-pressed="${pref.proto === k}">${esc(p.name)}</button>`).join('')}</div>
          <button type="button" id="dxbSnd" class="dxb-pill" data-dx="breathsound" aria-pressed="${pref.sound}">${pref.sound ? 'Sound: Soft Chime' : 'Sound: Off'}</button>
        </div>
        <div class="dxb-meta"><span id="dxbMeta"></span><div id="dxbDots" class="dxb-dots" aria-hidden="true"></div></div>
        <div class="dxb-stage">
          <svg class="dxb-svg" viewBox="0 0 320 320" aria-hidden="true">
            <circle class="dxb-track" cx="160" cy="160" r="144"/>
            <circle id="dxbArc" class="dxb-arc" cx="160" cy="160" r="144" transform="rotate(-90 160 160)"/>
            <g id="dxbP1" transform="translate(160 160)"></g>
            <g id="dxbP2" transform="translate(160 160)"></g>
          </svg>
          <div id="dxbCore" class="dxb-core"><b id="dxbBeat">1</b><small id="dxbL">60s</small></div>
        </div>
        <p id="dxbT" aria-live="polite">Breathe in</p>
        <div id="dxbCue" class="dxb-cue">${esc(BREATH_CUES[0])}</div>
        <div class="dxb-acts" id="dxbActLive">
          <button type="button" id="dxbPause" class="dxb-pill" data-dx="breathpause">Pause</button>
          <button type="button" class="dxb-pill" data-dx="breathagain">Restart</button>
          <button type="button" class="dxb-pill" data-dx="breathend">Back to the chart</button>
        </div>
        <div class="dxb-acts" id="dxbActDone" hidden>
          <button type="button" class="dxb-pill done-pri" data-dx="breathend">Calm &amp; back to chart</button>
          <button type="button" class="dxb-pill" data-dx="breathagain">Another 60 seconds</button>
          <button type="button" class="dxb-pill" data-dx="breathstop">Step away today</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    const ns = 'http://www.w3.org/2000/svg', p1 = $('dxbP1'), p2 = $('dxbP2'), N = 8, outer = [], inner = [];
    for (let i = 0; i < N; i++) {
      const a = document.createElementNS(ns, 'ellipse'), c = document.createElementNS(ns, 'ellipse');
      a.setAttribute('cx', '0'); a.setAttribute('cy', '-42'); a.setAttribute('rx', '34'); a.setAttribute('ry', '52'); a.setAttribute('class', 'dxb-petal-1');
      c.setAttribute('cx', '0'); c.setAttribute('cy', '-30'); c.setAttribute('rx', '24'); c.setAttribute('ry', '38'); c.setAttribute('class', 'dxb-petal-2');
      p1.appendChild(a); p2.appendChild(c); outer.push(a); inner.push(c);
    }
    const arc = $('dxbArc'), arcC = 2 * Math.PI * 144, canvas = $('dxbWave'), ctx = safe(() => canvas.getContext('2d'), null);
    arc.setAttribute('stroke-dasharray', `${arcC.toFixed(2)} ${arcC.toFixed(2)}`);
    arc.setAttribute('stroke-dashoffset', `${arcC.toFixed(2)}`);
    const b = {raf: 0, audio: null, paused: false, elapsed: 0, lastTs: 0, lastKey: '', lastDots: '', proto: pref.proto, sound: pref.sound, reduced, from: document.activeElement, onResize: null};
    st.breath = b;
    const resizeWave = () => {
      if (!ctx) return;
      const r = el.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    b.onResize = resizeWave;
    resizeWave();
    window.addEventListener('resize', resizeWave);
    const drawWave = (expand, tSec, isDone) => {
      if (!ctx) return;
      const r = el.getBoundingClientRect(), w = r.width, h = r.height;
      ctx.clearRect(0, 0, w, h);
      const cs = getComputedStyle(el);
      const cols = isDone
        ? [cs.getPropertyValue('--dxb-wd1').trim(), cs.getPropertyValue('--dxb-wd2').trim(), cs.getPropertyValue('--dxb-wd2').trim()]
        : [cs.getPropertyValue('--dxb-w1').trim(), cs.getPropertyValue('--dxb-w2').trim(), cs.getPropertyValue('--dxb-w3').trim()];
      const baseY = h * (0.80 - expand * 0.34), drift = reduced ? 0 : tSec;
      for (let L = 0; L < 3; L++) {
        ctx.beginPath();
        const amp = (reduced ? 6 : 10 + L * 5 + expand * 7), freq = 0.0055 + L * 0.002, spd = 0.42 + L * 0.2, off = L * 22;
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 8) {
          const y = baseY + off + Math.sin(x * freq + drift * spd + L * 1.4) * amp + Math.cos(x * freq * 1.65 - drift * spd * 0.7) * (amp * 0.35);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h); ctx.closePath(); ctx.fillStyle = cols[L]; ctx.fill();
      }
    };
    const tick = ts => {
      if (st.breath !== b || !$('dxBreath')) return;
      if (!b.lastTs) b.lastTs = ts;
      const dt = Math.min(0.1, (ts - b.lastTs) / 1000); b.lastTs = ts;
      const pr = BREATH_PROTOS[b.proto], cDur = pr.phases.reduce((a, p) => a + p.dur, 0), tot = pr.cycles * cDur;
      if (!b.paused) b.elapsed = Math.min(tot, b.elapsed + dt);
      const done = b.elapsed >= tot, tSec = ts / 1000;
      el.classList.toggle('done', done);
      $('dxbActLive').hidden = done; $('dxbActDone').hidden = !done;
      let expand = 0.48, curC = pr.cycles;
      if (done) {
        expand = reduced ? 0.46 : 0.48 + Math.sin(tSec * 1.1) * 0.04;
        arc.setAttribute('stroke-dashoffset', '0');
        $('dxbMeta').textContent = `${pr.name} · Complete`;
        $('dxbBeat').textContent = '✓'; $('dxbL').textContent = 'steady';
        $('dxbT').textContent = 'You are steady.';
        $('dxbCue').textContent = 'Is the next trade genuinely inside your plan?';
      } else {
        curC = Math.min(pr.cycles - 1, Math.floor(b.elapsed / cDur));
        let pEl = b.elapsed % cDur, ph = pr.phases[0];
        for (const x of pr.phases) { if (pEl < x.dur) { ph = x; break; } pEl -= x.dur; }
        expand = ph.from + (ph.to - ph.from) * breathEase(Math.max(0, Math.min(1, pEl / ph.dur)));
        if (ph.id === 'hold' && !reduced) expand += Math.sin(tSec * 2.1) * 0.018;
        const pk = `${b.proto}:${curC}:${ph.label}`;
        if (pk !== b.lastKey) { if (b.lastKey) breathChime(b, ph.freq); b.lastKey = pk; }
        arc.setAttribute('stroke-dashoffset', (arcC * (1 - b.elapsed / tot)).toFixed(2));
        $('dxbMeta').textContent = `${pr.name} · Cycle ${curC + 1} of ${pr.cycles}`;
        $('dxbBeat').textContent = String(Math.min(Math.ceil(ph.dur), Math.floor(pEl) + 1));
        $('dxbL').textContent = `${Math.max(0, Math.ceil(tot - b.elapsed))}s`;
        $('dxbT').textContent = ph.label;
        $('dxbCue').textContent = BREATH_CUES[curC % BREATH_CUES.length];
      }
      const dSig = `${pr.cycles}:${curC}:${done}`;
      if (dSig !== b.lastDots) {
        b.lastDots = dSig;
        $('dxbDots').innerHTML = Array.from({length: pr.cycles}, (_, i) => `<i class="${done || i < curC ? 'on' : i === curC ? 'cur' : ''}"></i>`).join('');
      }
      const pe = reduced ? 0.5 : expand;
      $('dxbHalo').style.transform = `translate(-50%,-50%) scale(${(0.76 + pe * 0.40).toFixed(3)})`;
      $('dxbHalo').style.opacity = (0.5 + expand * 0.42).toFixed(3);
      $('dxbCore').style.transform = reduced ? 'none' : `scale(${(0.94 + expand * 0.13).toFixed(3)})`;
      const rot = reduced ? 0 : (done ? tSec * 4 : tSec * 7 + pe * 18);
      p1.setAttribute('transform', `translate(160 160) rotate(${rot.toFixed(2)})`);
      p2.setAttribute('transform', `translate(160 160) rotate(${(-rot * 0.7 + 22.5).toFixed(2)})`);
      const cy1 = -18 - pe * 42, rx1 = 24 + pe * 13, ry1 = 30 + pe * 27, cy2 = -12 - pe * 30, rx2 = 18 + pe * 10, ry2 = 22 + pe * 19;
      for (let i = 0; i < N; i++) {
        const deg = (i * 360) / N, op = outer[i], ip = inner[i];
        op.setAttribute('transform', `rotate(${deg})`); op.setAttribute('cy', cy1.toFixed(2)); op.setAttribute('rx', rx1.toFixed(2)); op.setAttribute('ry', ry1.toFixed(2));
        ip.setAttribute('transform', `rotate(${deg})`); ip.setAttribute('cy', cy2.toFixed(2)); ip.setAttribute('rx', rx2.toFixed(2)); ip.setAttribute('ry', ry2.toFixed(2));
      }
      drawWave(pe, tSec, done);
      b.raf = requestAnimationFrame(tick);
    };
    b.raf = requestAnimationFrame(tick);
    const focusBtn = el.querySelector('[data-dx="breathend"]'); if (focusBtn) focusBtn.focus();
  }
  function breathReset() {
    const b = st.breath; if (!b) return;
    b.elapsed = 0; b.lastTs = 0; b.lastKey = ''; b.lastDots = ''; b.paused = false;
    const p = $('dxbPause'); if (p) p.textContent = 'Pause';
  }
  function breathEnd() {
    const b = st.breath; st.breath = null;
    if (b) {
      if (b.raf) cancelAnimationFrame(b.raf);
      if (b.onResize) window.removeEventListener('resize', b.onResize);
      if (b.audio) safe(() => b.audio.close());
    }
    const el = $('dxBreath'); if (el) el.remove();
    if (b && b.from) safe(() => b.from.focus());
  }

  /* ── the order ticket: limits, cost to open, margin at the stop ── */
  function ticketHtml() {
    const g = gate(), l = P.limits, f = facts(), out = [];
    if (g.show) out.push(`<div class="ot-coach dx-tk ${g.block && !g.reason ? 'bad' : ''}"><b class="t">My limits</b><div>${esc(g.text)}</div>${g.reason ? '<input type="text" id="dxWhy" maxlength="200" placeholder="Why take this one anyway?" aria-label="Why take this trade past your limit">' : ''}<div class="hint">${l.action === 'lock' ? 'You asked to be held here. Closing and protecting trades still works.' : g.reason ? 'It goes in your review next to the result.' : 'You can still send it. It is recorded as past your limit.'}</div></div>`);
    else if (l.maxTrades && f.trades === l.maxTrades - 1) out.push(`<div class="dx-line">Last trade of the day: ${l.maxTrades} of ${l.maxTrades}.</div>`);
    safe(() => {
      const sym = S.sym, q = otQuote(sym), v = TK.volume, entry = OT.entryRef(); if (!q.ok || !(v > 0) || !Number.isFinite(entry)) return;
      const key = acctKey(), sp = Math.abs(otPnl('buy', q.ask, q.bid, v, sym) || 0), stop = TK.slOn && Number.isFinite(TK.sl), loss = stop ? Math.abs(otPnl(TK.side, entry, TK.sl, v, sym) || 0) : null;
      if (key && f.known && !g.show && l.lossPct && loss) { const room = f.start * l.lossPct / 100 + Math.min(0, f.net); if (loss > room + 0.01) out.push(`<div class="ot-coach dx-tk"><div>If this stop is hit you pass your daily loss limit: ${plain(Math.max(0, room))} is left and this trade risks ${plain(loss)}.</div></div>`); }
      const ctr = key && key.startsWith('ctrader:'), com = ctr ? C.commissionPerLot(safe(() => window.JV3.dayDeals(key), []), sym) : null, c = C.costs({spreadMoney: sp, commission: com, noCommission: !ctr, lots: v, risk: loss});
      if (c && c.spread > 0) out.push(`<div class="dx-line" title="${ctr ? com ? `Commission is the average of your last ${com.n} closed trades on this market.` : 'Your commission here is not known until you have closed a trade on this market.' : 'The spread is what the trade costs you the moment it opens.'}">Cost to open: <b>${plain(c.total)}</b>${c.share != null ? ` (${(c.share * 100).toFixed(c.share < 0.1 ? 1 : 0)}% of your risk)` : ''}${ctr ? com ? ', commission included' : ', commission not known yet' : ''}</div>`);
      if (key === 'paper' && loss) {
        const a = otAccount(), need = otMarginFor(sym, v, entry), s = otSpec(sym);
        if (need != null && !a.unpriced) {
          const m = C.fitMargin({equity: a.equity, usedOther: a.used, marginPerLot: need / v, lossPerLot: loss / v, stopOut: 50, lots: v, step: s.lotStep || 0.01, min: s.minLot});
          if (m && !m.ok && need <= a.free) out.push(`<div class="ot-coach dx-tk"><div>Too big for its stop: near ${esc(otFmtPx(sym, TK.sl))} your margin level would be about ${Math.max(0, Math.round(m.level))}%, and trades are closed for you at 50%.</div>${m.lots ? `<div class="acts"><button type="button" data-dx="fit" data-v="${m.lots}">Use ${m.lots} lots instead</button></div>` : ''}</div>`);
        }
      }
    });
    return out.join('');
  }
  function renderTicket(box) {
    if (!box) return;
    const h = ready ? ticketHtml() : '';
    if (box._h !== h) { const had = document.activeElement && document.activeElement.id === 'dxWhy'; box.innerHTML = h; box._h = h; const i = box.querySelector('#dxWhy'); if (i) { i.value = st.why; if (had) { i.focus(); i.setSelectionRange(st.why.length, st.why.length); } } }
    box.style.display = h ? '' : 'none';
  }

  /* ── taps ── */
  const ACT = {
    open: () => open('today'), close, go: v => { hush(); open('today', v); }, hidebar: () => { savePrefs({bar: false}); say('Hidden. Turn it back on from Today, under After each trade.'); },
    tab: v => { hush(); st.tab = v; st.step = null; st.draft = null; st.edit = null; if (!isOpen()) return open(v); render(true); $('dx').scrollTop = 0; if (v === 'playbook') seenBook(); },
    step: v => { const cur = st.step || view(today()).next || 'close'; st.step = cur === v ? null : v; render(true); },
    plan: () => { hush(); if (isOpen()) close(); if (safe(() => isMobile(), false)) openMobilePanel('plan'); else setRTab('plan', null); },
    planstep: v => { const p = planState(), k = p.pb.id + '|' + p.sym, i = +v; planSet(o => { const a = o.steps[k] || []; o.steps[k] = a.includes(i) ? a.filter(x => x !== i) : a.concat([i]); }); planSaid(p); },
    planrule: v => { const p = planState(), r = p.c.rows.find(x => x.id === v); if (!r) return; safe(() => window.PLANW.noteHand(p.pb, v)); window.JPRO.setTicketSelection({playbookId: p.pb.id, hand: Object.assign({}, window.JPRO.ticketHand(p.pb.id), {[v]: !r.on})}); safe(() => window.JPRO.renderTicketPlaybook()); planSaid(p); },
    plantf: v => goTF(v), planedit: v => { open('playbook'); ACT.edit(v); },
    planclear: () => { const p = planState(); planSet(o => { delete o.steps[p.pb.id + '|' + p.sym]; }); window.JPRO.clearTicketSelection(); safe(() => window.JPRO.renderTicketPlaybook()); paint(); },
    planread: () => { planSet(o => { o.read = Date.now(); }); did('playbook'); const p = planState(); say(p.total && !p.inIt ? `Plan read. ${p.met} of ${p.total} checks are met on ${p.name} right now.` : 'Plan read.'); paint(); },
    do: v => {
      if (v === 'news') { st.back = isOpen(); close(); window.EVX.open('events'); }
      else if (v === 'playbook') ACT.tab('playbook');
      else if (v === 'htf') { close(); safe(() => setTF('1h', [...document.querySelectorAll('.tf-btn')].find(b => b.textContent.trim() === '1H'))); say('Read the 1H. This step ticks itself in five seconds.'); }
    },
    own: v => { const r = rec('me', today()); patch('me', today(), {done: {[v]: (r.done || {})[v] ? null : Date.now()}}); afterStep(); render(true); },
    redit: () => { if (st.routineEdit) saveRoutine(); st.routineEdit = !st.routineEdit; render(true); },
    radd: () => { const t = $('dxNewStep').value.trim(); if (!t) return; readRoutine(); P.routine = P.routine.concat([{id: 'own' + Date.now().toString(36), kind: 'own', text: t}]).slice(0, 6); saveRoutine(); render(true); },
    rdel: v => { readRoutine(); if (P.routine.length < 2) return say('Keep at least one step.'); P.routine = P.routine.filter((_, i) => i !== +v); saveRoutine(); render(true); },
    rstd: () => { P.routine = C.ROUTINE(); saveRoutine(); st.routineEdit = false; render(true); },
    ans: (v, b) => { const p = posOf(b.dataset.k); if (!p) return; answer(p.key, {[b.dataset.f]: p[b.dataset.f] === v ? null : v}); st.askAt = Date.now() + 30000; if (isOpen()) render(true); askCard(); paintBar(); },
    askdone: () => { st.ask.shift(); st.askAt = Date.now(); askCard(); paint(); }, asklater: () => { st.ask = []; askCard(); say('It waits in Today, under Review.'); },
    hush, news: () => { hush(); safe(() => EVX.open('events')); }, full: v => { st.ask = st.ask.filter(k => k !== v); review(v); },
    breathe: () => { st.ask = []; askCard(); breathe(); }, breathend: breathEnd,
    breathproto: v => { const b = st.breath; if (!b || !BREATH_PROTOS[v]) return; b.proto = v; saveBreathPrefs(b); document.querySelectorAll('#dxBreath [data-dx="breathproto"]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === v))); breathReset(); },
    breathsound: () => { const b = st.breath; if (!b) return; b.sound = !b.sound; saveBreathPrefs(b); const btnS = $('dxbSnd'); if (btnS) { btnS.setAttribute('aria-pressed', String(b.sound)); btnS.textContent = b.sound ? 'Sound: Soft Chime' : 'Sound: Off'; } if (b.sound) breathChime(b, 396); },
    breathpause: () => { const b = st.breath; if (!b) return; b.paused = !b.paused; b.lastTs = 0; const p = $('dxbPause'); if (p) p.textContent = b.paused ? 'Resume' : 'Pause'; },
    breathagain: breathReset,
    breathstop: () => { breathEnd(); open('today', 'close'); },
    journal: () => { close(); window.JV3.open(); },
    notrade: v => { const r = rec('me', today()); patch('me', today(), {noTrade: r.noTrade === v ? null : v}); render(true); },
    endday: () => { patch('me', today(), {end: Date.now()}); st.step = null; const v = view(today()); say(v.result === 'kept' ? 'Day kept. Well done.' : 'Day closed.'); syncSum(true); render(true); paintBar(); },
    reopen: () => { patch('me', today(), {end: null}); render(true); paintBar(); },
    yday: () => { st.tab = 'reviews'; const l = (trades().get(C.addDays(today(), -1)) || []).filter(p => !p.follow); st.ask = l.map(p => p.key).slice(-10); st.askAt = Date.now() + 60000; close(); askCard(); },
    preset: () => { st.draft = Object.assign({}, st.draft, {maxTrades: 3, lossPct: 2, action: 'lock'}); render(true); },
    num: v => { const [k, by, lo, hi, dp] = v.split('|'); st.draft[k] = +Math.max(+lo, Math.min(+hi, (+st.draft[k] || 0) + +by)).toFixed(+dp); render(true); },
    dayof: v => { const h = st.draft.hours, n = +v; h.days = h.days.includes(n) ? h.days.filter(x => x !== n) : h.days.concat([n]).sort(); if (!h.days.length) h.days = [n]; render(true); },
    lcancel: () => { st.draft = null; render(true); },
    lsave: () => saveLimits(st.draft), lundo: () => saveLimits(P.prev.limits),
    use: async v => { await savePrefs({active: v}).catch(e => say(e.message)); render(true); seenBook(); }, edit: v => { st.edit = JSON.parse(JSON.stringify(books().find(b => b.id === v))); render(true); }, new: () => { st.edit = {}; render(true); },
    adopt: async (v, b) => { b.disabled = true; const t = window.JPRO.TEMPLATES.find(x => x.id === v); try { await saveBook(Object.assign({}, JSON.parse(JSON.stringify(t)), {id: t.id + '_' + Date.now().toString(36).slice(-4)})); } catch (e) { say(e.message); } render(true); },
    pbcancel: () => { st.edit = null; render(true); },
    pbsave: async (v, b) => { const p = readEditor(st.edit), e = $('dxpErr'); if (!p.name) { e.textContent = 'Give it a name.'; return $('dxpName').focus(); } if (!p.rules.length) { e.textContent = 'Write at least one entry rule.'; return $('dxpRules').focus(); } b.disabled = true; try { await saveBook(p); st.edit = null; say('Playbook saved.'); render(true); } catch (x) { e.textContent = x.message; b.disabled = false; } },
    pbdel: async (v, b) => { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to delete'; return; } if (signed) await fetch('/api/journal/playbooks/' + encodeURIComponent(v), {method: 'DELETE', credentials: 'same-origin'}).catch(() => {}); window.JPRO.savePlaybooksLocal(books().filter(x => x.id !== v)); if (P.active === v) await savePrefs({active: null}).catch(() => {}); st.edit = null; render(true); },
    rvkind: v => { st.rv.kind = v; render(true); }, rvgo: v => { const p = C.periodOf(st.rv.kind, st.rv.key || today()); st.rv.key = C.shift(st.rv.kind, p.a, +v); render(true); },
    reload: () => location.reload(), accounts: () => { close(); safe(() => openDeposit()); }, alerts: () => { close(); safe(() => NOTIFY.open()); }, signin: () => { close(); safe(() => ACCOUNT.open()); },
    fit: v => { safe(() => { TK.volume = +v; TK.auto = false; OT.render(); }); },
  };
  const goTF = tf => { safe(() => setTF(tf, [...document.querySelectorAll('.tf-btn')].find(b => b.textContent.trim().toLowerCase() === tf))); if (safe(() => isMobile(), false)) safe(() => closeMobilePanel()); setTimeout(paint, 60); };
  /* Say it once, at the tick that completes the plan. */
  function planSaid(was) { const p = planState(); if (p.all && !was.all) say(`${p.name}: every check in your plan is met.`); paint(); }
  function readRoutine() { document.querySelectorAll('#dx [data-dxr]').forEach(i => { const x = P.routine[+i.dataset.dxr], t = i.value.trim(); if (x && t) P.routine[+i.dataset.dxr] = Object.assign({}, x, {text: t}); }); }
  function saveRoutine() { readRoutine(); savePrefs({routine: P.routine}).catch(e => say(e.message)); }
  async function saveLimits(l) {
    st.saving = 'limits'; render(true);
    try { await savePrefs({limits: l}); st.draft = null; say(P.held && P.held.length ? 'Saved. The looser part starts tomorrow.' : 'Your limits are on.'); } catch (e) { say(e.message); }
    st.saving = ''; fcAt = 0; render(true); paint(); safe(() => OT.render());
  }
  let typeT = null;
  function onInput(e) {
    const t = e.target, c = t.dataset.dxc;
    if (t.id === 'dxWhy') { st.why = t.value; clearTimeout(typeT); typeT = setTimeout(() => safe(() => OT.render()), 250); return; }
    if (!c) return;
    if (c === 'focus') { patch('me', today(), {focus: t.value.trim() || null, ...(t.value.trim() ? {done: Object.fromEntries(P.routine.filter(x => x.kind === 'focus').map(x => [x.id, Date.now()]))} : {})}); }
    if (c === 'note') { clearTimeout(typeT); const k = t.dataset.k, v = t.value; typeT = setTimeout(() => answer(k, {note: v.trim() || null}), 500); st.askAt = Date.now() + 60000; }
    if (c === 'daynote') { const v = t.value.trim(); window.JV3.mergeNote(t.dataset.k, {text: v || null}); }
    if (c === 'rvtext') { const s = $('dxSaved'); if (s) s.textContent = 'Saving…'; window.JV3.mergeNote(t.dataset.k, {[t.dataset.f]: t.value.trim() || null}, r => { if (s && s.isConnected) s.textContent = r === 'failed' ? 'Not saved: check your connection, then type again.' : r === 'device' ? 'Saved on this device.' : 'Saved.'; }); }
  }
  function onChange(e) {
    const t = e.target, c = t.dataset.dxc, l = t.dataset.dxl;
    if (c === 'book') { answer(t.dataset.k, {playbookId: t.value || null}); st.askAt = Date.now() + 30000; }
    if (['prompt', 'bar', 'talk', 'feel'].includes(c)) savePrefs({[c]: t.checked}).catch(x => say(x.message));
    if (c === 'pwtf') { t.blur(); window.PLANW.act.pwtf(t.value); }
    if (c === 'planbook') { t.blur(); savePrefs({active: t.value}).then(paint).catch(x => say(x.message)); }
    if (c === 'rvacct') { st.rv.acct = t.value; st.rv.picked = true; t.blur(); render(true); }
    if (c === 'focus') { t.blur(); afterStep(); render(true); }
    if (l && st.draft) {
      const d = st.draft;
      if (l === 'action') d.action = t.value; else if (l === 'hours') d.hours.on = t.checked; else if (l === 'from' || l === 'to') { if (t.value) d.hours[l] = t.value; } else d[l] = t.checked ? +t.dataset.def : null;
      render(true);
    }
  }

  /* ── keeping time ── */
  function syncSum(now) {
    const key = acctKey(); if (!key) return;
    const t = today(), f = dayFacts(t), s = {trades: f.trades - f.open, answered: f.answered, breaks: f.breaks, netC: f.list.reduce((a, p) => a + p.c, 0)}, sig = key + '|' + t + JSON.stringify(s);
    if (!s.trades || sig === st.sumSig || (!now && Date.now() - (st.sumAt || 0) < 20000)) return;
    st.sumSig = sig; st.sumAt = Date.now(); patch(key, t, {sum: s});
  }
  function paint() { if (!ready) return; paintBar(); paintPlan(); render(); }
  function beat() {
    if (document.hidden || !ready) return;
    const u = user() ? String(user().id || user().email || 1) : null;
    if (uid !== u && safe(() => ACCOUNT.booted(), false)) { const was = uid; uid = u; if (was !== null || (u && !signed) || (!u && signed)) { DAYS.clear(); booksIn = false; safe(() => window.JV3.forgetDay()); load(); return; } }
    const t = today(), key = acctKey(), f = facts(), h = hits(), tk = safe(() => S.sym + '|' + S.tf, '');
    if (st.lastAcct && st.lastAcct !== key) { fcAt = 0; byDay = null; byAcct = null; if (!st.rv.picked) st.rv.acct = key || 'all'; }
    st.lastAcct = key;
    if (tk && tk === st.tfKey) { if (Date.now() - st.tfAt >= 5000 && !st.tfDone) { st.tfDone = true; planSet(o => { const [a, b] = tk.split('|'); (o.seen[a] = o.seen[a] || {})[b] = Date.now(); }); } } else { st.tfKey = tk; st.tfAt = Date.now(); st.tfDone = false; }
    if (st.day && st.day !== t) { st.step = null; if (signed) load(); }                       // a new day begins
    st.day = t;
    h.forEach(x => { if ((x.id === 'loss' || x.id === 'profit') && key && !f.hits.includes(x.id)) { patch(key, t, {hit: x.id}); say(x.text, 6000); } });
    if (HTF.includes(safe(() => S.tf, '')) && !isOpen()) { if (!st.htfAt) st.htfAt = Date.now(); if (Date.now() - st.htfAt >= 5000 && P.routine.some(x => x.kind === 'htf' && !(rec('me', t).done || {})[x.id])) did('htf'); } else st.htfAt = 0;
    if (f.trades > 0 && !rec('me', t).start) patch('me', t, {start: Date.now(), auto: true});
    if (st.ask.length && Date.now() - st.askAt > 45000 && !($('dxAsk') && $('dxAsk').contains(document.activeElement))) { st.ask = []; askCard(); }        // unanswered: it waits in Review
    if (key && key.startsWith('ctrader:')) safe(() => window.JV3.dayLoad());
    if (st.ask.length) askCard();                                    // it may have waited behind another page
    safe(() => moments(f)); syncSum(); paint();
  }
  function boot() {
    const dock = $('mDockSum');
    if (dock && !$('dxChip')) { const b = document.createElement('button'); b.type = 'button'; b.id = 'dxChip'; b.className = 'dx-chip'; b.dataset.dx = 'open'; b.textContent = 'Day'; dock.insertBefore(b, dock.querySelector('.m-jnl-btn')); }
    const ws = $('wsBar');
    if (ws && !$('dxWsBtn')) { const b = document.createElement('button'); b.type = 'button'; b.id = 'dxWsBtn'; b.dataset.dx = 'open'; b.title = 'Your trading day'; b.innerHTML = window.PTI.rail('day') + '<span class="ws-lbl">Today</span>'; ws.insertBefore(b, $('evxWsBtn') || ws.querySelector('[data-go=mtf]')); }
    document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-dx]'), f = b && (ACT[b.dataset.dx] || (window.PLANW && window.PLANW.act[b.dataset.dx])); if (!f) return; if (b.tagName === 'BUTTON') e.preventDefault(); f(b.dataset.v, b); });
    document.addEventListener('input', onInput); document.addEventListener('change', onChange);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { if ($('dxBreath')) breathEnd(); else if (isOpen()) { e.stopPropagation(); if (st.edit) ACT.pbcancel(); else close(); } }
      if (e.key === 'Tab' && isOpen()) { const F = [...$('dx').querySelectorAll('button:not([disabled]),input,select,textarea,summary,a[href]')].filter(x => x.offsetParent), a = document.activeElement; if (!F.length) return; if (e.shiftKey && (a === F[0] || a === $('dx'))) { e.preventDefault(); F[F.length - 1].focus(); } else if (!e.shiftKey && a === F[F.length - 1]) { e.preventDefault(); F[0].focus(); } }
    }, true);
    if (window.EVX) { const o = EVX.open, c = EVX.close; EVX.open = function () { const r = o.apply(EVX, arguments); if (EVX.on) did('news'); return r; }; EVX.close = function () { const r = c.apply(EVX, arguments); if (st.back) { st.back = false; open('today'); } return r; }; }
    if (window.JV3) JV3.onNote = () => { byEng = null; setTimeout(paint, 50); };
    load().then(() => { uid = user() ? String(user().id || user().email || 1) : null; safe(() => window.JV3.dayLoad()).then(() => { fcAt = 0; paint(); }).catch(() => {}); loadBooks(); });
    setInterval(beat, 2000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && signed) { load(); if (!st.edit) loadBooks(); } });
  }

  /* A setup is news only while a trade could follow it: not past a limit, and not in a market already open. */
  const wantsSetup = sym => !hits().length && !openTrades().some(p => p.sym === sym);
  const bookScore = pb => { trades(); return byEng && window.JPRO ? safe(() => window.JPRO.scorePlaybooks(books(), byEng.POS.filter(isManual), []).find(x => x.pb.id === pb.id), null) : null; };
  const planTrades = pb => { trades(); return byEng ? byEng.POS.filter(p => isManual(p) && p.playbookId === pb.id && p.plan) : []; };
  const markPlanRead = () => { planSet(o => { o.read = Date.now(); }); did('playbook'); paint(); };
  window.TDAY = {hush, tell, saying: () => st.say || null, planTrades, planRead: markPlanRead, wantsSetup, did, isOpen, bookScore, activeBook: active, markPlanRead, review, process, flagNames, acctName: id => safe(() => byEng.acctShort(id), ''), endDay: () => { ACT.endday(); open('today'); }, open, close, gate, mark, onOrder, onPaperClose, onCtrClose, renderTicket, ticketCtx, reason: () => st.why.trim(), activePlaybook: () => (active() ? P.active : null), paint, reload: load, view: d => view(d || today()), broke, rulesOf,
    _state: () => ({P, DAYS, st, TZ, signed, ready}), _facts: () => { fcAt = 0; return facts(); }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 0)); else setTimeout(boot, 0);
})();
