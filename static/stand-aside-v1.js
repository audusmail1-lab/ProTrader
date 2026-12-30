/* Stand Aside: the button, the sheet and the saving. The rules are in stand-aside-core.js (and
   stand_aside.py on the server); the entry in the Journal is drawn by journal-v3.js.

   Paper only. It never touches an order: it reads what the screen already knows, once, when the
   trader presses the button. Nothing here runs by itself, so closing the app, a rejected order or a
   lost connection can never be written down as a decision. Signed in, the record is locked on the
   server; signed out, on this device. */
(function () {
  'use strict';
  const LS = 'protrader.standaside.v1', KEEP = 500, API = '/api/decisions', FRESH = 60000;
  const C = window.StandAsideCore, DNA = () => window.ProTraderDNA;
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const guest = () => safe(() => ACCOUNT.booted() && !ACCOUNT.user(), false);
  const label = sym => safe(() => otSpec(sym).label, '') || sym;
  const offered = () => !!C && safe(() => acctRoute().paper, false) && !safe(() => REPLAY.active, false);

  /* ── what is known right now, from the app's own checks. Anything unread stays unknown. ── */
  function readAria() {
    const m = safe(() => checkModel(), null); if (!m || m.unavailableReason || !m.gates) return {known: false};
    if ((m.gates.gates.find(g => g.name === 'EMA Stack') || {}).pass == null) return {known: false};      // no direction because it could not be read is not "mixed"
    const news = m.verdict.v === 'BLOCKED', paused = news || ['DEAD_ZONE', 'FAKE_BREAK'].includes(m.mcc.code), dir = m.gates.dir;
    return {known: true, dir, state: paused ? 'paused' : dir === 'neutral' ? 'neutral' : 'scored', why: news ? 'your news-week rule' : paused ? m.mcc.label : '', gates: m.gates.gates.map(g => ({name: g.name, pass: g.pass}))};
  }
  /* Only what the app measured can fail a rule. "No stop yet" is an unfinished ticket, not a failed setup. */
  function readPlan() {
    const J = window.JPRO, id = (J.getTicketSelection() || {}).playbookId, pb = id && J.getPlaybooksLocal().find(x => x.id === id); if (!pb) return {known: false};
    const L = window.DAYCORE.checklist(pb, J.ticketHand(id), window.TDAY.ticketCtx(pb));
    return {known: true, name: pb.name, total: L.total, met: L.met, failed: L.rows.filter(r => r.required && !r.on && r.measured && r.measured.ok === false && r.measured.why !== 'no stop yet').length};
  }
  function readNews(sym) {
    const E = window.EVX; if (!E || !E.on) return {known: false};
    const D = E._state().D; if (!D.cov[sym] || !D.at || Date.now() - D.at > 7200000) return {known: false};
    const r = E._riskLabel(sym, Date.now() / 1000);
    return {known: !(r.partial && r.cls !== 'win'), cls: r.cls, title: r.ev ? r.ev.short || r.ev.title : ''};
  }
  function readLimits() {
    const hits = window.TDAY.gate().hits.map(h => ({id: h.id, text: h.text})), lock = safe(() => paperLimits().locked, null);
    return {known: true, hits: lock ? hits.concat({id: 'paper', text: lock}) : hits};
  }
  function readRisk() {
    const x = window.TDAY.ticketCtx() || {}, L = paperLimits();
    return {has_stop: !!x.hasStop, side: TK.side, risk_pct: x.riskPct, spread_share: x.spreadShare, open_pct: L.balance > 0 ? L.openRisk / L.balance * 100 : null};
  }
  function capture(source) {
    const sym = S.sym, aria = readAria(), plan = safe(readPlan, {known: false}), q = safe(() => otQuote(sym), null);
    return {at: Date.now(), symbol: sym, timeframe: String(S.tf || ''), source, setup: plan.name || '',
      side: source === 'ticket' ? safe(() => TK.side, '') : aria.known && aria.dir !== 'neutral' ? aria.dir : '',
      evidence: {price: q && q.ok ? q.last : null, session: safe(() => getSession().label, ''), open: safe(() => otMarketOpen(sym), null), aria, plan, news: safe(() => readNews(sym), {known: false}),
        limits: safe(readLimits, {known: false}), risk: source === 'ticket' ? safe(readRisk, {}) : {}}};
  }

  /* ── saving: the server when signed in, this device when not, never a guess in between ── */
  const local = () => { const v = safe(() => JSON.parse(localStorage.getItem(LS)), null); return Array.isArray(v) ? v : []; };
  async function call(path, body) {
    let r; try { r = await fetch(API + path, Object.assign({credentials: 'same-origin', cache: 'no-store'}, body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {})); } catch (_) { throw new Error('No connection. Nothing was saved yet. Try again.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'You are signed out. Sign in again to save this.' : r.status >= 500 || !j.detail || typeof j.detail !== 'string' ? 'The server did not save this. Try again.' : j.detail), {status: r.status});
    return j;
  }
  const known = () => safe(() => !!ACCOUNT.user(), false);      // a signed-in trader's record never lands quietly on the device
  async function save(p) {
    if (!offered()) throw new Error('Stand Aside works on the Paper account only.');
    const body = Object.assign({account_mode: 'paper'}, p);
    if (!guest()) try { return (await call('/stand-aside', body)).stand_aside; } catch (e) { if (e.status !== 401 || known()) throw e; }
    const all = local(), had = all.find(x => x.id === 'local_' + p.client_key); if (had) return had;
    const rec = Object.assign({id: 'local_' + p.client_key, symbol: p.symbol, timeframe: p.timeframe, account_mode: 'paper', created_at: Date.now() / 1000}, C.prepare(p, false), {later: [], device: true});
    try { localStorage.setItem(LS, JSON.stringify([rec].concat(all).slice(0, KEEP))); } catch (_) { throw new Error('This browser is out of space, so nothing was saved.'); }
    return rec;
  }
  /* Newest first. null means they could not be read, which is not the same as none. */
  async function list() {
    if (guest()) return local();
    try { return (await call('/stand-aside?limit=500')).stand_asides || []; } catch (e) { return e.status === 401 && !known() ? local() : null; }
  }
  async function addLater(rec, text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600); if (!t) return rec;
    let note = {text: t, ts: Date.now() / 1000};
    if (rec.device) { const all = local(), at = all.find(x => x.id === rec.id); if (!at) throw new Error('This entry is no longer on this device.'); at.later = (at.later || []).concat(note); localStorage.setItem(LS, JSON.stringify(all)); }
    else { const e = (await call('/' + encodeURIComponent(rec.id) + '/events', {event_type: 'later_note', payload: {text: t}})).event; note = {text: e.payload.text, ts: e.ts}; }
    rec.later = (rec.later || []).concat(note); return rec;
  }

  /* ── the sheet: one reason, one press ── */
  const CSS = `.sa-aside{width:100%;padding:12px;border-radius:10px;border:1px solid var(--bd,rgba(148,163,184,.35));background:transparent;color:var(--tx-1);font-family:inherit;font-weight:600;font-size:13px;line-height:1.3;cursor:pointer}.sa-aside:hover{background:rgba(148,163,184,.1)}.sa-aside[hidden]{display:none}
.sa-sheet .dna-chip{min-height:40px;padding:8px 13px}.sa-sheet .dna-btn{min-height:44px}.sa-sheet .dna-input{font-size:16px}.sa-sheet .dna-close{min-width:40px;min-height:40px}.sa-sheet .dna-btn:disabled{opacity:.5;cursor:default}
.sa-err{color:var(--amber-lt,#fbbf24);font-size:13px;margin:10px 0 0}[data-theme="light"] .sa-err{color:#8a5200}.sa-err:empty{display:none}
.sa-v{font-size:19px;font-weight:700;margin:6px 0 8px;outline:none}.sa-v::before{content:"";display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:9px;vertical-align:2px;background:#94a3b8}.sa-v.supported::before{background:#22c55e}.sa-v.unsupported::before{background:#f59e0b}
.sa-sheet p{font-size:14px;line-height:1.5;margin:0 0 8px}`;
  function style() { if (document.getElementById('saCss')) return; const s = document.createElement('style'); s.id = 'saCss'; s.textContent = CSS; document.head.appendChild(s); }
  const id = () => safe(() => crypto.randomUUID(), '') || 'sa-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  const clock = t => new Date(t * 1000).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});
  const PICK = ['setup', 'confirm', 'news', 'risk', 'state', 'other'];
  const SIDES = [['buy', 'Buy'], ['sell', 'Sell'], ['', 'No direction']];

  /* Practice (stand-aside-exercise.js): the same sheet and the same checks, but nothing is saved. It lasts for one verdict. */
  let sheet = null, trial = null;
  function practice(t) { trial = t && typeof t.done === 'function' ? t : null; }
  function close() { if (!sheet) return; document.removeEventListener('keydown', sheet.key, true); sheet.el.remove(); const b = sheet.back, after = sheet.after; sheet = null; if (after) return void after(); if (b && b.isConnected) safe(() => b.focus()); }
  function open(source) {
    if (sheet || !offered() || !safe(() => S.sym, '')) return;
    safe(() => DNA().injectStyle()); style();
    const st = {snap: capture(source === 'ticket' ? 'ticket' : 'aria'), key: id(), reason: '', emotion: '', consent: false, busy: false, done: null, trial}; st.side = st.snap.side;
    const el = document.createElement('div'); el.className = 'dna-backdrop sa-sheet'; el.id = 'saSheet';
    el.innerHTML = '<div class="dna-modal" role="dialog" aria-modal="true" aria-labelledby="saTitle"></div>';
    document.body.appendChild(el);
    const box = el.firstChild, q = s => box.querySelector(s), tf = st.snap.timeframe.toUpperCase();
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); if (!st.busy) close(); } else if (e.key === 'Tab') { const f = [...box.querySelectorAll('button:not([disabled]),input')], a = document.activeElement, i = f.indexOf(a); if (e.shiftKey ? i <= 0 : i === f.length - 1 || i < 0) { e.preventDefault(); safe(() => f[e.shiftKey ? f.length - 1 : 0].focus()); } } };
    sheet = {el, key, back: document.activeElement}; document.addEventListener('keydown', key, true);
    const chips = (name, items, on) => `<div class="dna-chips" role="group" aria-label="${name}">${items.map(([v, t]) => `<button type="button" class="dna-chip${v === on ? ' on' : ''}" aria-pressed="${v === on}" data-sa-${name}="${esc(v)}">${esc(t)}</button>`).join('')}</div>`;
    const head = t => `<div class="dna-head"><h3 class="dna-title" id="saTitle">${esc(t)}</h3><button type="button" class="dna-close" data-sa-x aria-label="Close">×</button></div>`;

    const press = () => st.trial ? 'Check my reason' : 'Save to Journal';
    function draw() {
      const note = q('#saNote') ? q('#saNote').value : '', re = q('#saRe') ? q('#saRe').value : '', at = document.activeElement && document.activeElement.dataset ? Object.entries(document.activeElement.dataset)[0] : null;
      const quiet = st.reason === 'state' && !st.consent;
      box.innerHTML = head(`${st.trial ? 'Practice' : 'Stand aside'} · ${label(st.snap.symbol)} ${tf}`) + `<p class="dna-sub">${st.trial ? 'Choose a reason and see if the checks support it. Nothing is saved.' : 'Write down a decision not to trade. Paper only. It is saved once and cannot be edited.'}</p>
        <span class="dna-lbl">Main reason</span>${chips('reason', PICK.map(k => [k, C.REASONS[k]]), st.reason)}
        <span class="dna-lbl">Trade you were considering</span>${chips('side', SIDES, st.side)}
        ${st.reason === 'state' && st.consent ? `<span class="dna-lbl">How you feel (optional)</span>${chips('feel', (safe(() => DNA().EMOTIONS, []) || []).map(x => [x, x]), st.emotion)}` : ''}
        ${st.trial ? '' : quiet ? '<p class="dna-sub" style="margin-top:12px">Saved as “Personal reason”, with no feeling and no note. PROTrader keeps feelings only if you allow it in Privacy Controls.</p>'
          : `<label class="dna-lbl" for="saNote">${st.reason === 'other' ? 'Why?' : 'Note (optional)'}</label><input id="saNote" class="dna-input" maxlength="600" autocomplete="off" placeholder="What you see right now">
        <label class="dna-lbl" for="saRe">What would change your mind? (optional)</label><input id="saRe" class="dna-input" maxlength="280" autocomplete="off" placeholder="For example: a close above the zone">`}
        <p class="sa-err" role="alert"></p>
        <div class="dna-acts"><button type="button" class="dna-btn" data-sa-save ${st.reason ? '' : 'disabled'}>${press()}</button><button type="button" class="dna-btn sec" data-sa-x>Cancel</button></div>
        ${guest() && !st.trial ? '<p class="dna-sub" style="margin:10px 0 0">You are signed out, so this stays on this device only.</p>' : ''}`;
      if (q('#saNote')) { q('#saNote').value = note; q('#saRe').value = re; }
      if (at) { const k = at[0].replace(/[A-Z]/g, c => '-' + c.toLowerCase()), b = [...box.querySelectorAll(`[data-${k}]`)].find(x => x.dataset[at[0]] === at[1]); if (b) b.focus(); }
    }
    function result(r) {
      const v = r.verdict;
      box.innerHTML = head(st.trial ? 'Practice result' : 'Saved to your Journal') + `<h4 class="sa-v ${esc(v.code)}" tabindex="-1">${esc(v.label)}</h4>${v.because.map(x => `<p>${esc(x)}</p>`).join('')}
        ${v.also.length ? `<p class="dna-sub" style="margin-top:12px">${v.code === 'supported' ? 'On the other side' : 'Also true at the time'}: ${v.also.map(esc).join(' ')}</p>` : ''}
        ${st.trial ? '<p class="dna-sub" style="margin-top:12px">This was practice, so nothing was saved.</p><div class="dna-acts"><button type="button" class="dna-btn" data-sa-x>Back to the exercise</button></div>' : `<p class="dna-sub" style="margin-top:12px">Locked at ${clock(r.created_at)}. This checks your reason against what was known then. What price does next will not change it.${r.device ? ' Kept on this device only.' : ''}</p>
        <div class="dna-acts"><button type="button" class="dna-btn" data-sa-journal>See it in the Journal</button><button type="button" class="dna-btn sec" data-sa-x>Done</button></div>`}`;
      safe(() => q('.sa-v').focus());
    }
    async function submit() {
      if (st.busy || st.done || !st.reason) return;
      st.busy = true; const b = q('[data-sa-save]'), err = q('.sa-err'); b.disabled = true; b.textContent = 'Saving…'; err.textContent = '';
      try {
        // what counts is what was on screen at the press; after a minute on the sheet, look once more
        if (Date.now() - st.snap.at > FRESH && safe(() => S.sym === st.snap.symbol && S.tf === st.snap.timeframe, false)) st.snap = capture(st.snap.source);
        const {at, ...snap} = st.snap;
        if (st.trial) { st.done = C.prepare(Object.assign(snap, {reason: st.reason, side: st.side, note: 'Practice'}), true); if (trial === st.trial) trial = null; if (sheet && sheet.el === el) sheet.after = st.trial.back; result(st.done); st.trial.done(st.done); }
        else st.done = await save(Object.assign(snap, {client_key: st.key, reason: st.reason, side: st.side, emotion: st.emotion, note: q('#saNote') ? q('#saNote').value : '', reconsider: q('#saRe') ? q('#saRe').value : ''}));
        if (!st.trial && sheet && sheet.el === el) result(st.done);
      } catch (e) { b.disabled = false; b.textContent = press(); err.textContent = e.message || 'Could not save. Try again.'; }
      st.busy = false;
    }
    el.addEventListener('click', e => {
      if (e.target === el) { if (!st.busy) close(); return; }
      const b = e.target.closest('button'); if (!b || st.busy) return; const d = b.dataset;
      if ('saX' in d) close();
      else if ('saReason' in d) { st.reason = d.saReason; draw(); }
      else if ('saSide' in d) { st.side = d.saSide; draw(); }
      else if ('saFeel' in d) { st.emotion = st.emotion === d.saFeel ? '' : d.saFeel; draw(); }
      else if ('saSave' in d) submit();
      else if ('saJournal' in d) { const r = st.done; close(); safe(() => window.JV3.open({aside: r.id})); }
    });
    draw(); safe(() => q('[data-sa-reason]').focus());
    if (known() && !st.trial) fetch('/api/account/privacy-consent', {credentials: 'same-origin', cache: 'no-store'}).then(r => r.ok ? r.json() : null).then(j => { if (j && sheet && sheet.el === el && !st.done && !st.busy) { st.consent = !!j.emotionalConsent; if (st.reason === 'state') draw(); } }).catch(() => {});
  }

  window.StandAside = {offered, open, close, list, addLater, label, practice, _capture: capture, _save: save, _call: call, _guest: guest};
  style();
  const ready = () => safe(() => { renderCheck(); OT.render(); });      // the buttons wait for this file
  if (document.readyState === 'complete') ready(); else document.addEventListener('DOMContentLoaded', ready);
})();
