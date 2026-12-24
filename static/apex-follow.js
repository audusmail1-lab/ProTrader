/* APEX trades a member's own cTrader demo account: the page where they switch it on, watch it and stop it, and the owner's
   page for it. It shows what /api/apex/follow/* says; apex_follow.py decides and does everything. */
(function () {
  'use strict';
  const page = document.body.dataset.page, root = document.getElementById('ax'), TERMS = '2026-12-24';      // the box a member ticks; same value in apex_follow.py
  const TEST = {build: 'b638c6fa83a5', from: 'July to December 2026', trades: '553', cents: 6};      // six months of real prices, after the spread, with exactly this APEX build (brain.mjs buildId)
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c])), $ = (s, el) => (el || document).querySelector(s);
  const NAME = {'XAU/USD': 'Gold', 'BTC/USD': 'Bitcoin'}, name = s => NAME[s] || s || 'this market', px = (s, v) => v == null ? '–' : Number(v).toLocaleString('en-US', {minimumFractionDigits: /JPY/.test(s) ? 3 : /XAU|BTC/.test(s) ? 2 : 5, maximumFractionDigits: /JPY/.test(s) ? 3 : /XAU|BTC/.test(s) ? 2 : 5});
  const sign = v => v > 0 ? '+' : v < 0 ? '−' : '', tone = v => v > 0.004 ? 'up' : v < -0.004 ? 'dn' : '', cash = (v, c, s = true) => { const n = Math.abs(v).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2}); return `${s ? sign(v) : ''}${c === 'USD' || !c ? '$' + n : n + ' ' + esc(c)}`; };
  const R = v => v == null ? '–' : `${sign(v)}${Math.abs(v).toFixed(2)}R`, date = s => new Date(s * 1000).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});
  const when = s => { const d = new Date(s * 1000), hm = d.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'}); return d.toDateString() === new Date().toDateString() ? hm : `${date(s)}, ${hm}`; };
  async function api(url, body) {
    const r = await fetch(url, body ? {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {credentials: 'same-origin', cache: 'no-store'});
    let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok) throw Object.assign(new Error(j.error || 'That did not work. Try again.'), {status: r.status}); return j;
  }
  const BACK = '<a class="ax-back" href="/mobile"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>PROTrader</a>', LOGO = '<svg class="ax-bolt" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
  const RISK = {'0.25': 'Careful', '0.5': 'Middle', '1': 'Most'}, side = s => s === 'sell' ? '<span class="ax-sell">Sell</span>' : '<span class="ax-buy">Buy</span>';
  /** Redraws a part only when it changed, so nothing under a finger moves. */
  const put = (id, h) => { const e = document.getElementById(id); if (e && e._h !== h) { e._h = h; e.innerHTML = h; } };
  let D = null, busy = false, note = '', timer = 0, late = 0;

  const recordHtml = r => `<h2>APEX’s own record</h2>${!r.n ? '<p class="ax-mut">No finished trades yet. Every one will count, won or lost.</p>' : `<dl class="ax-n"><div><dt>Trades</dt><dd>${r.n}</dd></div><div><dt>Won</dt><dd>${r.won}</dd></div><div><dt>Lost</dt><dd>${r.lost}</dd></div><div><dt>Average</dt><dd class="${tone(r.avgR)}">${R(r.avgR)}</dd></div></dl><p class="ax-mut">Since ${esc(date(r.since))}, after the spread. 1R is what a trade risks.${r.n < 100 ? ' Too few trades to judge it by.' : ''}</p>`}`;
  /** The test speaks only for the build it was made with. APEX changes often; a newer one is untested until somebody tests it. */
  const tested = () => !D.engine.build || D.engine.build === TEST.build, result = `${TEST.trades} trades, about ${TEST.cents} cents lost for every $1 it risked`;
  const testHtml = () => `<p class="ax-note warn"><b>It does not make money yet.</b> ${tested() ? `In our test on real prices, ${TEST.from}: ${result}.` : `APEX has changed since our last test, so this version is not tested yet. The one before: ${result}.`} That is why it is free and for practice money only.</p>`;

  // ── switching it on ──
  function startHtml() {
    const d = D, ct = d.ctrader || {accounts: []}, accounts = ct.accounts || [], m = d.me, picked = m && accounts.some(a => a.id === m.account) ? m.account : accounts[0] && accounts[0].id, risk = m ? m.risk : '0.25';
    const link = `<button type="button" class="ax-btn pri" data-a="link">${ct.reconnect ? 'Connect cTrader again' : 'Connect cTrader'}</button>`;
    let card;
    if (!d.enabled) card = '<p>This is not available right now.</p>';
    else if (!d.signedIn) card = '<h2>Sign in to begin</h2><a class="ax-btn pri wide" data-in href="/auth/academy/start">Sign in</a><p class="ax-mut">With your Pro Trader Academy account.</p>';
    else if (d.full) card = '<h2>All places are taken</h2><p class="ax-mut">We keep the group small while it is tested. Look again later.</p>';
    else if (!d.open) card = '<h2>Closed for now</h2><p class="ax-mut">APEX is not taking new members right now.</p>';
    else card = `<form data-f="start" novalidate><ol class="ax-steps">
      <li class="${accounts.length ? 'done' : ''}"><h2><span>1</span>Your cTrader demo account</h2>${accounts.length ? `<fieldset class="ax-pick" aria-label="Demo account">${accounts.map(a => `<label><input type="radio" name="account" value="${esc(a.id)}" ${a.id === picked ? 'checked' : ''}><span>${esc(a.name || 'cTrader')} demo<small>Account ${esc(a.login || a.id)}</small></span></label>`).join('')}</fieldset>` : `<p class="ax-mut">${ct.reconnect ? 'The connection has run out.' : 'You need a free demo account at a broker that uses cTrader.'}</p><div>${link}</div>`}</li>
      ${accounts.length ? `<li><h2><span>2</span>The most one trade may lose</h2><fieldset class="ax-pick three" aria-label="The most one trade may lose">${d.risks.map(r => `<label><input type="radio" name="risk" value="${r}" ${r === risk ? 'checked' : ''}><span>${r}%<small>${RISK[r] || ''}</small></span></label>`).join('')}</fieldset></li>
      <li><h2><span>3</span>Switch it on</h2><label class="ax-tick"><input type="checkbox" name="terms"><span>APEX may open, change and close trades on this demo account. I know it can lose, and that this is not financial advice.</span></label><p class="ax-err" role="alert" hidden></p><button type="submit" class="ax-btn pri wide">Let APEX trade this account</button></li>` : ''}</ol></form>`;
    return `<header class="ax-top">${BACK}${d.owner ? '<a class="ax-btn sm" href="/apex/members">Members</a>' : ''}</header><div class="ax-start"><section class="ax-lead"><p class="ax-tag">${LOGO}APEX <i>Demo</i></p><h1>APEX trades your demo account for you</h1><p>It finds the trade, places it, moves the stop and closes it. You watch, and can stop it at any time.</p>
      <ul class="ax-list"><li>Practice money only. Real accounts are refused</li><li>Every trade has a stop from the first second</li><li>It rests for the day after 3 losing trades, or when the account is down 3%</li><li>Your own trades are never touched</li></ul>${testHtml()}</section><section class="ax-card">${card}</section></div>`;
  }

  // ── while it runs ──
  function frame() {
    root.innerHTML = `<header class="ax-top">${BACK}<p class="ax-tag">${LOGO}APEX <i>Demo</i></p>${D.owner ? '<a class="ax-btn sm" href="/apex/members">Members</a>' : ''}</header><p class="ax-status" id="axStatus" role="status"></p><div id="axNote"></div>
      <div class="ax-view"><div class="ax-main"><section class="ax-card" id="axOpen"></section><section class="ax-card" id="axLog"></section><section class="ax-card" id="axClosed"></section></div><div class="ax-side"><section class="ax-card" id="axCtl"></section><section class="ax-card" id="axMissed"></section><section class="ax-card" id="axRec"></section></div></div>
      <p class="ax-foot">Practice money only. Not financial advice.</p>`;
  }
  /** Stop, entry, target and where the price is now, on one line. */
  function lineHtml(t) {
    const buy = t.side !== 'sell', one = Math.abs(t.entry - t.stop0); if (!one || t.target == null) return '';
    const r = v => (v - t.entry) / one * (buy ? 1 : -1), top = Math.max(r(t.target), 1), lo = Math.min(-1, r(t.stop0)), at = v => Math.max(0, Math.min(100, (r(v) - lo) / (top - lo) * 100)).toFixed(1), e = at(t.entry), now = t.price != null ? at(t.price) : null, st = t.stop != null ? at(t.stop) : null;
    return `<div class="ax-line" role="img" aria-label="Stop ${px(t.symbol, t.stop)}, entry ${px(t.symbol, t.entry)}, target ${px(t.symbol, t.target)}${t.price != null ? `, price now ${px(t.symbol, t.price)}` : ''}"><i style="left:0;right:0"></i>${now != null ? `<i class="run ${+now < +e ? 'dn' : ''}" style="left:${Math.min(e, now)}%;width:${Math.abs(now - e).toFixed(1)}%"></i>` : ''}<u style="left:${e}%"></u>${st != null ? `<u class="st ${t.safe ? 'safe' : ''}" style="left:${st}%"></u>` : ''}${now != null ? `<s style="left:${now}%"></s>` : ''}
      <small class="l" style="left:0">Stop ${px(t.symbol, t.stop)}</small><small class="r" style="left:100%">Target ${px(t.symbol, t.target)}</small></div>`;
  }
  const doing = t => t.state === 'sending' || t.state === 'checking' ? 'Waiting for cTrader to confirm it.' : t.closing ? 'Closing it now.' : t.safe ? (t.half ? 'Half is closed in profit. The stop is where you got in, so the rest should lose no more than small costs.' : 'The stop is where you got in, so it should lose no more than small costs.') : `It can lose about ${cash(t.risk || 0, D.me.currency, false)}. APEX moves the stop when the trade goes well.`;
  function draw() {
    const d = D, m = d.me, e = d.engine, open = m.openTrades, st = $('#axStatus'), say = (t, c) => { if (st.textContent !== t) st.textContent = t; st.className = 'ax-status ' + c; };
    if (m.note === 'reconnect') say('Paused. cTrader needs connecting again', 'warn');
    else if (m.status === 'off') say(open.length ? 'Off. Closing its trades' : 'Off', '');
    else if (m.status === 'paused') say('Paused. No new trades', '');
    else if (!e.on) say('APEX is not running right now', 'warn');
    else if (d.paused) say('Paused for everyone by PROTrader', 'warn');
    else if (e.stopped) say('Resting until tomorrow', '');
    else if (!e.live) say('Waiting for live prices', 'warn');
    else say(open.length ? 'APEX is trading for you' : 'APEX is looking for a trade', 'on');
    put('axNote', `${note ? `<p class="ax-note bad" role="alert">${esc(note)}</p>` : ''}${m.note === 'reconnect' ? `<p class="ax-note warn">Your open trades keep their stop and target at cTrader. <button type="button" class="ax-btn sm" data-a="${d.ctrader && d.ctrader.connected ? 'resume' : 'link'}">${d.ctrader && d.ctrader.connected ? 'Switch APEX on again' : 'Connect again'}</button></p>` : m.status !== 'off' && !e.on && open.length ? '<p class="ax-note warn">Your open trades keep their stop and target at cTrader.</p>' : ''}`);
    const t = m.total, w = (e.waiting || [])[0];
    put('axOpen', `${t.n ? `<div class="ax-sum"><div><span class="ax-mut">Result so far</span><b class="${tone(t.pnl)}">${cash(t.pnl, m.currency)}</b></div><p class="ax-mut">${t.n} finished: ${t.won} won, ${t.lost} lost</p></div>` : `<h2>${open.length ? 'Open now' : 'Right now'}</h2>`}${!open.length ? `<p class="ax-mut">${m.status === 'on' && e.on && !e.stopped ? (w ? `Next it may ${esc(w.side)} ${esc(name(w.symbol))} if price comes ${w.side === 'buy' ? 'down' : 'up'} to ${px(w.symbol, w.price)}.` : 'No open trade. It can go hours without one.') : 'No open trade.'}</p>` : open.map(x => `<article class="ax-pos"><header><b>${esc(name(x.symbol))}</b>${side(x.side)}${x.pnl != null ? `<em class="${tone(x.pnl)}">${cash(x.pnl, m.currency)}</em>` : ''}</header>${x.entry != null ? lineHtml(x) : ''}<p class="ax-mut">${doing(x)}</p></article>`).join('')}`);
    put('axLog', `<h2>What it did</h2><ul class="ax-log">${m.log.slice(0, 8).map(l => `<li><time>${esc(when(l.at))}</time><span>${esc(l.text)}</span></li>`).join('')}</ul>`);
    const c = $('#axClosed'); c.hidden = !m.closed.length; put('axClosed', `<h2>Finished trades</h2><ol class="ax-tr">${m.closed.map(x => `<li><b>${esc(name(x.symbol))}</b>${side(x.side)}<span>${esc(when(x.closed))}. ${esc(x.why)}</span><em class="${tone(x.pnl)}">${x.pnl != null ? cash(x.pnl, m.currency) : '–'}</em></li>`).join('')}</ol>`);
    const k = $('#axMissed'); k.hidden = !m.skipped.length; put('axMissed', `<h2>Trades it left out</h2><ul class="ax-log">${m.skipped.map(x => `<li><time>${esc(when(x.at))}</time><span>${esc(name(x.symbol))}. ${esc(x.why)}</span></li>`).join('')}</ul>`);
    put('axCtl', `<div><h2>${esc(m.broker)} demo</h2><p class="ax-mut">Account ${esc(m.login || m.account)}</p></div>${m.status === 'off' ? '<button type="button" class="ax-btn pri" data-a="setup">Switch APEX on</button>' : `<fieldset class="ax-pick three" aria-label="The most one trade may lose"><legend class="ax-mut" style="margin-bottom:8px">The most one trade may lose</legend>${d.risks.map(r => `<label><input type="radio" name="live-risk" value="${r}" ${r === m.risk ? 'checked' : ''}><span>${r}%</span></label>`).join('')}</fieldset><div class="ax-row">${m.status === 'paused' ? (m.note === 'reconnect' ? '' : '<button type="button" class="ax-btn pri" data-a="resume">Go on</button>') : '<button type="button" class="ax-btn" data-a="pause">Pause new trades</button>'}<button type="button" class="ax-btn stop" data-a="stop" data-sure="${open.length ? 'Tap again to close its trades' : 'Tap again to switch it off'}">${open.length ? 'Close its trades and stop' : 'Switch it off'}</button></div>`}`);
    put('axRec', recordHtml(d.record) + `<details><summary>How it did in our test</summary><p class="ax-mut">${tested() ? '' : 'APEX has changed since, and this version is not tested yet. '}${TEST.from}, on real prices, after the spread: ${result}.</p></details>`);
  }
  let setup = false;
  function show() {
    const run = D.me && !setup && (D.me.status !== 'off' || D.me.openTrades.length || D.me.total.n);
    if (!run) { const h = startHtml(); if (root._h !== h) { root._h = h; root.innerHTML = h; } return; }
    if (!document.getElementById('axStatus')) { root._h = ''; frame(); } draw();
  }
  async function load() {
    if (busy) return; busy = true;
    try { D = await api('/api/apex/follow/me'); late = 0; show(); }
    catch (e) { if (!D) root.innerHTML = `<header class="ax-top">${BACK}</header><section class="ax-card"><p>${esc(e.message)}</p><div><button type="button" class="ax-btn" data-a="again">Try again</button></div></section>`; else if (++late > 2 && $('#axStatus')) { const s = $('#axStatus'); s.textContent = 'No connection. Your trades keep their stop and target'; s.className = 'ax-status warn'; } }
    finally { busy = false; }
  }
  async function act(url, body, b) {
    if (b) b.disabled = true; note = '';
    try { D = await api(url, body); return true; } catch (e) { note = e.message; return false; } finally { if (b && b.isConnected) b.disabled = false; }
  }

  // ── the owner's page ──
  let M = null;
  async function members() { try { M = await api('/api/apex/follow/members'); drawMembers(); } catch (e) { if (!M) root.innerHTML = `<header class="ax-top">${BACK}</header><section class="ax-card"><p>${esc(e.message)}</p></section>`; } }
  function drawMembers() {
    const m = M, e = m.engine, on = m.members.filter(x => x.status === 'on').length, any = m.members.some(x => x.open), sw = (k, v, a, b) => `<label class="ax-sw"><input type="checkbox" data-sw="${k}" ${v ? 'checked' : ''}><i></i><span><b>${a}</b><span class="ax-mut">${b}</span></span></label>`;
    if (!$('#axHead')) root.innerHTML = `<header class="ax-top">${BACK}<a class="ax-btn sm" href="/apex/follow">Try it</a><a class="ax-btn sm" href="/apex/">My APEX</a></header><h1>APEX for members</h1><p class="ax-mut" id="axHead"></p><div id="axNote"></div><section class="ax-card" id="axSw"></section><section class="ax-card" id="axRec"></section><section class="ax-card" id="axNow"></section><section class="ax-card" id="axMem"></section>`;
    put('axHead', !m.enabled ? 'cTrader is not switched on for this server.' : `${on} of ${m.places} places in use. ${!e.on ? 'APEX is not running right now.' : e.stopped ? 'APEX is resting until tomorrow.' : e.live ? 'APEX is running on live prices.' : 'APEX is waiting for live prices.'}`);
    put('axNote', note ? `<p class="ax-note bad" role="alert" style="margin-top:14px">${esc(note)}</p>` : '');
    put('axSw', sw('open', m.open, 'Open to members', 'Anyone with an Academy account can switch it on, for their own demo account.') + sw('pause', m.paused, 'Pause for everyone', 'No new trades. Open ones are still looked after.') + (any ? '<div><button type="button" class="ax-btn stop" data-m="closeall" data-sure="Tap again to close them all">Close everyone’s APEX trades</button></div>' : ''));
    put('axRec', recordHtml(m.record) + (m.record.last || []).slice(0, 6).map((x, i) => `${i ? '' : '<ol class="ax-tr">'}<li><b>${esc(name(x.symbol))}</b>${side(x.side)}<span>${esc(when(x.closed))}</span><em class="${tone(x.r)}">${R(x.r)}</em></li>${i === Math.min(6, m.record.last.length) - 1 ? '</ol>' : ''}`).join(''));
    put('axNow', `<h2>Open now</h2>${!m.signals.length ? `<p class="ax-mut">${(e.waiting || []).length ? e.waiting.map(w => `Waiting to ${esc(w.side)} ${esc(name(w.symbol))} at ${px(w.symbol, w.price)}.`).join(' ') : 'No open trade.'}</p>` : `<ol class="ax-tr">${m.signals.map(s => `<li><b>${esc(name(s.symbol))}</b>${side(s.side)}<span>In at ${px(s.symbol, s.entry)}, stop ${px(s.symbol, s.stop)}${s.half ? ', half taken' : ''}</span></li>`).join('')}</ol>`}`);
    put('axMem', `<h2>Members</h2>${!m.members.length ? '<p class="ax-mut">Nobody yet.</p>' : `<ul class="ax-mem">${m.members.map(x => `<li><p><b>${esc(x.name || 'Member')}</b><br><span class="ax-mut">${x.note === 'reconnect' ? 'Needs to connect cTrader again' : x.status === 'on' ? `On, ${esc(x.risk)}% a trade` : x.status === 'paused' ? 'Paused' : 'Off'}. ${x.open} open, ${x.closed} finished, ${x.missed} left out</span></p><b class="${tone(x.pnl)}">${x.pnl != null ? cash(x.pnl, x.currency) : '–'}</b>${x.status !== 'off' ? `<button type="button" class="ax-btn sm stop" data-m="remove" data-v="${esc(x.uid)}" data-sure="Tap again">Take off</button>` : ''}</li>`).join('')}</ul>`}`);
  }
  async function admin(a, body) { note = ''; try { M = await api(`/api/apex/follow/members/${a}`, body); } catch (e) { note = e.message; } drawMembers(); }

  /** The first tap asks, the second does it. */
  function sure(b) { if (!b.dataset.sure || b.dataset.armed) return true; const t = b.textContent; b.dataset.armed = 1; b.textContent = b.dataset.sure; b.classList.add('sure'); setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = t; b.classList.remove('sure'); } }, 4000); return false; }
  root.addEventListener('click', async e => {
    if (e.target.closest('[data-in]')) { try { sessionStorage.setItem('pt.return', '/apex/'); } catch (_) {} return; }          // the app brings them back here after signing in
    const o = e.target.closest('[data-m]'); if (o) { if (sure(o)) { o.disabled = true; await admin(o.dataset.m, o.dataset.v ? {uid: o.dataset.v} : {}); } return; }
    const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; const a = b.dataset.a;
    if (a === 'again') return load();
    if (a === 'setup') { setup = true; root._h = ''; return show(); }
    if (!sure(b)) return;
    if (a === 'link') { b.disabled = true; try { location.href = (await api('/api/brokers/ctrader/trade/connect', {back: page === 'follow' && location.pathname === '/apex/follow' ? '/apex/follow' : '/apex/'})).url; } catch (x) { b.disabled = false; note = x.message; const p = document.createElement('p'); p.className = 'ax-err'; p.textContent = x.message; b.after(p); } return; }
    await act(`/api/apex/follow/me/${a}`, {}, b); show();
  });
  root.addEventListener('change', async e => {
    const s = e.target.closest('[data-sw]'); if (s) return admin(s.dataset.sw, {on: s.checked});
    if (e.target.name === 'live-risk') { await act('/api/apex/follow/me/risk', {risk: e.target.value}); show(); }
  });
  root.addEventListener('submit', async e => {
    const f = e.target.closest('[data-f=start]'); if (!f) return; e.preventDefault(); const err = $('.ax-err', f), b = $('button[type=submit]', f);
    if (!f.terms.checked) { err.textContent = 'Tick the box first: it says what APEX can and cannot do.'; err.hidden = false; return f.terms.focus(); }
    const v = n => { const x = f.querySelector(`[name=${n}]:checked`); return x && x.value; };
    if (await act('/api/apex/follow/me/start', {account: v('account'), risk: v('risk'), terms: TERMS}, b)) { setup = false; root._h = ''; show(); scrollTo(0, 0); } else { err.textContent = note; err.hidden = false; note = ''; }
  });

  const go = page === 'members' ? members : load, every = () => { clearInterval(timer); timer = setInterval(() => { if (!document.hidden && !$('[data-armed]')) go(); }, 5000); };
  const back = new URLSearchParams(location.search).get('ctrader'); if (back) history.replaceState(null, '', location.pathname);
  go().then(() => { if (back && back !== 'connected' && page === 'follow') { const c = $('.ax-card'); if (c) { const p = document.createElement('p'); p.className = 'ax-note bad'; p.setAttribute('role', 'alert'); p.textContent = {nodemo: 'That cTrader login has no demo account. Open one at your broker first, then connect again.', declined: 'You did not give permission, so nothing was connected.', viewonly: 'cTrader gave permission to look only. Connect again and allow trading.'}[back] || 'cTrader could not be connected. Try again.'; c.prepend(p); } } every(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) go(); });
})();
