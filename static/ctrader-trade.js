/* cTrader in the workspace: each user trades their own cTrader demo account.
   The one exception is the owner's own real-money account, which the server
   allows only for the PROTrader login named in CTRADER_TRADE_LIVE_OWNER. A
   real-money account is never chosen again after a reload, is marked REAL in
   red everywhere, and every order needs an extra tick before Send.
   PROTrader builds and checks the trade; the user's broker fills it and holds
   the money. The server (ctrader_trade.py) sizes every order from its stop,
   enforces the risk limits and sends nothing without the user's Send tap.
   This file only asks the server and draws the answers. It never invents a
   fill, a price or a balance. */
(function () {
  'use strict';
  const API = '/api/brokers/ctrader/trade';
  const KEY = 'protrader.ctrader.trade.on';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (msg, ms) => { if (typeof showToast === 'function') showToast(msg, ms || 4000); };

  const CTR = {
    enabled: false, signedOut: false, status: null, mode: false,
    state: null, deals: null, err: '', lastUpdatedAt: null, poll: null, hpoll: null, inflight: false, _queuedRefresh: false, _queuedDay: false, _refreshSeq: 0, _bound: false, pending: null, closing: new Set(),

    newActionId(prefix) {
      const p = String(prefix || 'act').replace(/[^a-z0-9_-]/gi, '').slice(0, 12) || 'act';
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return `${p}-${crypto.randomUUID()}`;
        }
      } catch (_) {}
      return `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    },

    /* ── connection ── */
    bindActions() {
      if (this._bound) return;
      this._bound = true;
      document.addEventListener('click', ev => {
        const el = ev.target && ev.target.closest ? ev.target.closest('[data-ctr-action]') : null;
        if (!el) return;
        const act = el.dataset.ctrAction;
        if (act === 'focus') this.focus(el.dataset.ctrApp || '');
        else if (act === 'editStops') this.editStops(el.dataset.ctrId || '');
        else if (act === 'close') this.close(el.dataset.ctrId || '');
        else if (act === 'cancel') this.cancel(el.dataset.ctrId || '');
        else if (act === 'signin') location.href = '/auth/academy/start';
        else if (act === 'connect') this.connect();
        else if (act === 'choose') this.choose(el.dataset.ctrId || '');
        else if (act === 'on') { if (typeof closeDeposit === 'function') closeDeposit(); this.start(); }
        else if (act === 'disconnect') this.disconnect();
      });
    },
    async init() {
      injectStyle();
      this.bindActions();
      const params = new URLSearchParams(location.search);
      const ret = params.get('ctrader');
      if (ret) {
        params.delete('ctrader');
        const q = params.toString();
        history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
      }
      await this.loadStatus();
      let on = false;
      try { on = sessionStorage.getItem(KEY) === '1'; } catch (_) {}
      if (ret) this.afterReturn(ret);
      if ((on || ret === 'connected') && this.ready() && !this.isLive()) this.on(true);
      this.renderOption();
    },
    ready() { return !!(this.enabled && this.status && this.status.connected && this.status.selected); },
    routing() { return !!(this.mode && this.ready()); },
    account() { const st = this.status || {}; return (st.accounts || []).find(x => x.id === st.selected) || null; },
    isLive() { const a = this.account(); return !!(a && a.live); },
    label() { return this.isLive() ? 'cTrader REAL' : 'cTrader demo'; },
    acctName() {
      const a = this.account();
      return a ? `${this.label()} ${a.login || a.id}` : this.label();
    },

    async api(path, body) {
      const opt = body === undefined
        ? { cache: 'no-store', credentials: 'same-origin' }
        : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      let r;
      try { r = await fetch(API + path, opt); }
      catch (_) { const e = new Error('PROTrader could not be reached. Check your connection.'); e.status = 0; throw e; }
      let j = {};
      try { j = await r.json(); } catch (_) {}
      if (!r.ok) {
        const e = new Error(j.error || (r.status === 401 ? 'Sign in to PROTrader first.' : 'The cTrader request did not complete.'));
        e.status = r.status; e.reconnect = !!j.reconnect;
        throw e;
      }
      return j;
    },

    async loadStatus() {
      // Avoid a 404 console error on servers where cTrader workspace trading is not enabled.
      try {
        const sr = await fetch('/api/status', { cache: 'no-store', credentials: 'same-origin' });
        if (sr.ok) {
          const sj = await sr.json().catch(() => null);
          if (sj && sj.ctrader === false) { this.enabled = false; this.signedOut = false; this.status = null; return; }
        }
      } catch (_) {}
      try { this.status = await this.api('/status'); this.enabled = true; this.signedOut = false; }
      catch (e) { this.enabled = e.status === 401; this.signedOut = e.status === 401; this.status = null; }
    },

    afterReturn(ret) {
      const say = {
        connected: this.status && this.status.selected
          ? 'cTrader is connected. Your orders now go to your cTrader demo account after you check and send them.'
          : 'cTrader is connected. Choose which cTrader account PROTrader should trade.',
        declined: 'cTrader connection cancelled. Nothing was changed.',
        viewonly: 'cTrader gave view-only permission. Connect again and allow trading so PROTrader can send the orders you confirm.',
        nodemo: 'That cTrader ID has no demo account. Open a free demo account in cTrader, then connect again.',
        retry: 'The cTrader connection did not finish in this browser. Start it again from Trading account.',
        signin: 'Sign in to PROTrader, then connect cTrader again.',
        failed: 'cTrader did not complete the connection. Try again in a minute.',
      }[ret];
      if (say) toast(say, 6500);
      if (ret === 'connected' && this.status && !this.status.selected && (this.status.accounts || []).length > 1) {
        if (typeof openDeposit === 'function') setTimeout(openDeposit, 300);
      }
      if (ret === 'retry' && /iPhone|iPad/.test(navigator.userAgent) && window.navigator.standalone) {
        setTimeout(() => toast('On iPhone, the Home Screen app and Safari keep separate sign-ins. Connect once in Safari while signed in to PROTrader, then come back here.', 8000), 6600);
      }
    },

    async connect() {
      try {
        const back = ['/mobile', '/', '/app'].includes(location.pathname) ? location.pathname : '/mobile';
        const j = await this.api('/connect', { back });
        location.href = j.url;
      } catch (e) { toast('✕ ' + e.message, 5000); }
    },
    async choose(id) {
      const a = ((this.status || {}).accounts || []).find(x => x.id === String(id));
      if (a && a.live) return this.realWarning(a, async () => { this.closeSheet(); await this.select(id); });
      await this.select(id);
    },
    async select(id) {
      try { await this.api('/select', { account: String(id) }); await this.loadStatus(); this.on(); }
      catch (e) { toast('✕ ' + e.message, 5000); }
      this.renderOption();
    },
    /* Choosing the real-money account always asks first, every time. */
    start() {
      if (!this.isLive()) return this.on();
      this.realWarning(this.account(), async () => { this.closeSheet(); this.on(); });
    },
    realWarning(a, go) {
      if (typeof closeDeposit === 'function') closeDeposit();
      this.confirmBox('Trade with real money?',
        `${a.name || 'cTrader'} ${a.login || a.id} is your real-money cTrader account. Orders you send from here open real trades at your broker, and losses are real.`,
        'Use my real-money account', go,
        '<div class="ctr-real-banner">REAL MONEY · the same limits apply: a stop on every trade, at most 1% risk per trade and 2% open, and a stop for the day after three losses or a 3% loss.</div>', 'Switching…');
      const ok = document.getElementById('ctrOk'); if (ok) ok.classList.add('real');
    },
    async disconnect() {
      try { await this.api('/disconnect', {}); } catch (_) {}
      this.off(); await this.loadStatus(); this.renderOption();
      toast('cTrader disconnected from PROTrader. To complete revocation, also revoke PROTrader access in your cTrader ID account settings (id.ctrader.com).', 6500);
    },

    on(quiet) {
      if (!this.ready()) return;
      if (typeof CT_CHART !== 'undefined' && CT_CHART.mode) CT_CHART.route('');
      if (typeof LIVE !== 'undefined' && LIVE.routing && LIVE.routing()) LIVE.goDemo();
      this.mode = true;
      // A real-money account is never chosen again by itself after a reload.
      try { if (this.isLive()) sessionStorage.removeItem(KEY); else sessionStorage.setItem(KEY, '1'); } catch (_) {}
      this.state = null; this.deals = null; this.err = ''; this.lastUpdatedAt = null;
      clearInterval(this.poll); clearInterval(this.hpoll);
      this.poll = setInterval(() => { if (!document.hidden) this.refresh(false); }, 6000);
      this.hpoll = setInterval(() => { if (!document.hidden) { this.refresh(true); this.loadHistory(); } }, 60000);
      this.refresh(true); this.loadHistory();
      if (!quiet) toast(this.isLive()
        ? `REAL MONEY: orders now go to ${this.acctName()}. Every order is checked and needs your tick and Send tap.`
        : `Orders now go to ${this.acctName()}. Every order is checked by cTrader's numbers and needs your Send tap.`, 5500);
      this.renderAll();
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
    },
    off() {
      this.mode = false;
      this.lastUpdatedAt = null;
      this._queuedRefresh = false; this._queuedDay = false;
      this.closing.clear();
      try { sessionStorage.removeItem(KEY); } catch (_) {}
      clearInterval(this.poll); clearInterval(this.hpoll); this.poll = this.hpoll = null;
      const jBox = document.getElementById('ctrJournalDeals');
      if (jBox) { jBox.innerHTML = ''; jBox.hidden = true; }
      this.closeSheet();
      this.renderAll();
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
    },
    lost(msg) {
      toast('✕ ' + (msg || 'Connect your cTrader account again.'), 6000);
      if (this.status) this.status.connected = false;
      this.off(); this.loadStatus().then(() => this.renderOption());
    },

    /* ── watching ── */
    async refresh(day) {
      if (!this.routing()) return;
      if (this.inflight) {
        this._queuedRefresh = true;
        if (day) this._queuedDay = true;
        return;
      }
      this.inflight = true;
      const seq = ++this._refreshSeq;
      try {
        const st = await this.api('/state' + (day ? '?day=1' : ''));
        if (!this.routing() || seq !== this._refreshSeq) return;
        if (!day && this.state) { st.lossesToday = this.state.lossesToday; st.realizedToday = this.state.realizedToday; st.startBalance = this.state.startBalance; st.limits = this.state.limits; }
        const before = this.state;
        this.state = st; this.err = ''; this.lastUpdatedAt = Date.now();
        if (before) this.announce(before, st);
      } catch (e) {
        if (e.reconnect) { this.inflight = false; this._queuedRefresh = false; this._queuedDay = false; return this.lost(e.message); }
        this.err = e.message;
      } finally { this.inflight = false; }
      this.renderAll();
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      if (this._queuedRefresh && this.routing()) {
        const nextDay = this._queuedDay;
        this._queuedRefresh = false; this._queuedDay = false;
        this.refresh(nextDay);
      }
    },
    announce(a, b) {
      const openIds = new Set((b.positions || []).map(q => q.id));
      const gone = (a.positions || []).filter(p => !openIds.has(p.id) && !this.closing.has(p.id));
      for (const id of [...this.closing]) { if (!openIds.has(id)) this.closing.delete(id); }
      gone.forEach(p => toast(`cTrader closed your ${p.symbol} ${p.side}.`, 4500));
      if (gone.length) this.loadHistory();
      const filled = (a.orders || []).filter(o => !(b.orders || []).some(q => q.id === o.id));
      if (filled.length && (b.positions || []).length > (a.positions || []).length) toast('A cTrader order filled.', 4000);
    },
    async loadHistory() {
      if (!this.routing()) return;
      try { this.deals = (await this.api('/history?days=7')).deals; }
      catch (e) { if (e.reconnect) return this.lost(e.message); }
      if (typeof OT !== 'undefined') OT.renderHistory();
    },

    renderAll() {
      try {
        if (typeof renderAcctChip === 'function') renderAcctChip();
        if (typeof OT !== 'undefined') { OT.render(); OT.renderBook(); OT.renderHistory(); }
        if (typeof CH !== 'undefined' && CH.ready) { CH._levelSig = ''; CH.refreshLevels(); }
      } catch (_) {}
      this.renderOption();
    },

    /* ── formatting ── */
    money(v) {
      const c = (this.state && this.state.currency) || 'USD';
      if (v == null || !Number.isFinite(+v)) return '—';
      const n = Math.abs(+v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return (+v < 0 ? '−' : '') + (c === 'USD' ? '$' + n : n + ' ' + c);
    },
    px(app, v) {
      if (v == null || !Number.isFinite(+v)) return '—';
      try { if (app && typeof PAIR_MAP !== 'undefined' && PAIR_MAP[app]) return otFmtPx(app, +v); } catch (_) {}
      return String(+v);
    },
    lots(x) { return x.lots != null ? x.lots : (x.volume / 100) + ' units'; },

    /* ── the ticket ── */
    validate() {
      const e = {}, id = S.sym, q = otQuote(id);
      if (TK.type !== 'market' && !Number.isFinite(TK.price)) e.price = 'Enter an order price.';
      const entry = TK.type === 'market' ? OT.entryRef() : TK.price;
      if (!TK.slOn || !Number.isFinite(TK.sl)) e.sl = 'Every cTrader order needs a stop loss. PROTrader sizes the order from it.';
      else if (Number.isFinite(entry) && (TK.side === 'buy' ? TK.sl >= entry : TK.sl <= entry))
        e.sl = TK.side === 'buy' ? 'For a Buy, the stop loss goes below the entry.' : 'For a Sell, the stop loss goes above the entry.';
      if (TK.tpOn) {
        if (!Number.isFinite(TK.tp)) e.tp = 'Enter a take-profit price, or switch it off.';
        else if (Number.isFinite(entry) && (TK.side === 'buy' ? TK.tp <= entry : TK.tp >= entry)) e.tp = 'The take profit goes on the profit side of the entry.';
      }
      if (!q.ok) e.general = 'No price for this market yet.';
      else if (q.stale) e.general = 'The price feed is disconnected.';
      else if (this.state && (this.state.checking || []).length) e.general = 'cTrader is still confirming your last order. One moment.';
      return e;
    },

    async place(opts) {
      let decisionId = (opts && opts.decisionId) ? String(opts.decisionId) : null;
      if (!decisionId && typeof window !== 'undefined' && window.ProTraderDNA && typeof window.ProTraderDNA.beforeOrder === 'function') {
        try {
          const preRes = await window.ProTraderDNA.beforeOrder({
            accountMode: this.isLive() ? 'live' : 'demo',
            brokerAccountId: String((this.account() && this.account().id) || ''),
            broker: 'ctrader',
            symbol: S.sym,
            label: (otSpec(S.sym) || {}).label || S.symLabel || '',
            timeframe: S.tf || '',
            side: TK.side,
            type: TK.type,
            entry: TK.type === 'market' ? OT.entryRef() : TK.price,
            sl: TK.sl,
            tp: TK.tpOn && Number.isFinite(TK.tp) ? TK.tp : null,
            riskPct: Math.min(1, +S.riskPct || 1),
          });
          if (preRes && preRes.cancelled) {
            if (typeof OT !== 'undefined') OT.status('Not sent.', '');
            return;
          }
          if (preRes && preRes.decisionId) decisionId = String(preRes.decisionId);
        } catch (_) {}
      }
      const propCap = (typeof window !== 'undefined' && window.PROP && window.PROP.active && window.PROP.active() && window.PROP.maxRiskPct) ? window.PROP.maxRiskPct() : 1;
      const body = {
        symbol: S.sym, label: (otSpec(S.sym) || {}).label || S.symLabel || '', side: TK.side, type: TK.type,
        tf: (typeof S !== 'undefined' && S.tf) ? String(S.tf) : '',
        riskPct: String(Math.min(propCap, +S.riskPct || propCap)), sl: String(TK.sl),
        tp: TK.tpOn && Number.isFinite(TK.tp) ? String(TK.tp) : '',
        price: TK.type === 'market' ? '' : String(TK.price), entryRef: String(OT.entryRef()),
        ...(decisionId ? { decisionId } : {}),
      };
      if (typeof OT !== 'undefined') OT.status('cTrader is checking the order…', 'pend');
      let rv;
      try { rv = await this.api('/review', body); }
      catch (e) {
        if (e.reconnect) return this.lost(e.message);
        if (typeof OT !== 'undefined') OT.status(e.message, 'bad');
        toast('✕ ' + e.message, 5200);
        return;
      }
      if (typeof OT !== 'undefined') OT.status('Check the order, then tap Send.', 'pend');
      this.sheet(rv, body, decisionId);
    },

    sheet(rv, body, decisionId) {
      this.closeSheet();
      const buy = body.side === 'buy', kind = body.type;
      const verb = (buy ? 'Buy' : 'Sell') + (kind === 'market' ? '' : ' ' + kind[0].toUpperCase() + kind.slice(1));
      const real = this.isLive() || !!rv.live;
      const rows = [
        ['Account', this.acctName()],
        ['Market', rv.broker_symbol],
        ['Order', kind === 'market' ? `${verb} at market` : `${verb} at ${rv.entry}`],
        ['Size', rv.lots != null ? `${rv.lots} lots` : `${rv.units} units`],
        ['cTrader price', `${rv.bid} / ${rv.ask}`],
        ['Stop loss', kind === 'market' ? `${rv.distance} from the fill (≈ ${rv.stop})` : rv.stop],
        ['Take profit', rv.target == null ? 'none' : (kind === 'market' ? `${rv.reward} from the fill (≈ ${rv.target})` : rv.target)],
        ['Loss at the stop', `${this.money(rv.risk)} · ${rv.risk_pct}% of equity`],
        ['Open risk after', `${rv.open_risk_after_pct}% of equity (limit 2%)`],
      ];
      if (rv.prop && typeof rv.prop === 'object') {
        const pStatus = rv.prop.decision || rv.prop.status || 'Checked';
        rows.push(['Prop guardrail', `${pStatus}${rv.prop.firm ? ' · ' + rv.prop.firm : ''}`]);
        if (rv.prop.remaining_buffer_after_loss != null) {
          rows.push(['Prop buffer after', this.money(rv.prop.remaining_buffer_after_loss)]);
        }
        if (rv.prop.daily_loss_room != null) {
          rows.push(['Prop daily room', this.money(rv.prop.daily_loss_room)]);
        }
      }
      const el = document.createElement('div');
      el.className = 'modal-backdrop open ctr-sheet' + (real ? ' real' : '');
      el.id = 'ctrSheet';
      el.innerHTML = `<div class="modal" role="dialog" aria-label="Send to cTrader">
        ${real ? '<div class="ctr-real-banner">REAL MONEY</div>' : ''}
        <div class="modal-title">${esc(verb)} ${esc(rv.broker_symbol)}</div>
        <div class="modal-sub">${real
          ? 'cTrader will fill this on your real-money account. Nothing is sent until you tick the box and tap Send.'
          : 'cTrader will fill this on your own demo account. Nothing is sent until you tap Send.'}</div>
        <div class="ctr-rows">${rows.map(([k, v]) => `<div class="ctr-r"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
        ${rv.prop && rv.prop.message ? `<div class="ctr-note">Prop Mode: ${esc(rv.prop.message)}</div>` : ''}
        ${kind === 'market' ? '<div class="ctr-note">The stop and target keep the distances you drew; cTrader places them from its fill price.</div>' : ''}
        ${real ? `<label class="ctr-confirm"><input type="checkbox" id="ctrReal"> I've checked the size and the stop. This trade uses real money and can lose ${esc(this.money(rv.risk))}.</label>` : ''}
        <div class="ctr-acts">
          <button type="button" class="ctr-send ${buy ? 'buy' : 'sell'}" id="ctrSend"${real ? ' disabled' : ''}>${real ? 'Send real order' : 'Send to cTrader'}</button>
          <button type="button" class="ctr-cancel" id="ctrCancel">Cancel</button>
        </div>
        <div class="ctr-exp"><i style="animation-duration:${rv.expires || 60}s"></i></div>
      </div>`;
      document.body.appendChild(el);
      el.addEventListener('click', ev => { if (ev.target === el) this.closeSheet(); });
      el.querySelector('#ctrCancel').onclick = () => { this.closeSheet(); if (typeof OT !== 'undefined') OT.status('Not sent.', ''); };
      const send = el.querySelector('#ctrSend'), tick = el.querySelector('#ctrReal');
      const decId = decisionId || body.decisionId || null;
      let expired = false;
      if (tick) tick.onchange = () => { if (!expired) send.disabled = !tick.checked; };
      send.onclick = () => { if (tick && !tick.checked) return; this.send(rv.review, send, body.symbol, !!tick, decId); };
      this.pending = setTimeout(() => {
        expired = true; send.disabled = true; send.textContent = 'Check expired: check the order again';
      }, (rv.expires || 60) * 1000);
    },
    closeSheet() {
      clearTimeout(this.pending); this.pending = null;
      const el = document.getElementById('ctrSheet'); if (el) el.remove();
    },

    async send(review, btn, app, real, decisionId) {
      if (typeof real === 'string' && decisionId === undefined) { decisionId = real; real = false; }
      btn.disabled = true; btn.textContent = 'Sending to cTrader…';
      const cancel = document.getElementById('ctrCancel'); if (cancel) cancel.disabled = true;
      const tick = document.getElementById('ctrReal'); if (tick) tick.disabled = true;
      let r;
      const payload = { review, ...(real ? { confirmReal: true } : {}), ...(decisionId ? { decisionId: String(decisionId) } : {}) };
      try { r = await this.api('/send', payload); }
      catch (e) {
        this.closeSheet();
        if (e.reconnect) return this.lost(e.message);
        toast('✕ ' + e.message, 6000);
        if (typeof OT !== 'undefined') OT.status(e.message, 'bad');
        return;
      }
      this.closeSheet();
      const st = r.state;
      if (st === 'filled') {
        toast(`✓ cTrader filled ${r.lots != null ? r.lots + ' lots of ' : ''}${r.symbol}${r.price ? ' at ' + this.px(app, r.price) : ''}.`, 5000);
        if (r.warning) setTimeout(() => toast('⚠ ' + r.warning, 7000), 5200);
        if (typeof OT !== 'undefined') { OT.status('Filled on cTrader.', 'ok'); OT.consumeLevels(); }
      } else if (st === 'working') {
        toast(`✓ Your order is working on cTrader (${r.symbol}).`, 5000);
        if (typeof OT !== 'undefined') { OT.status('Working on cTrader.', 'pend'); OT.consumeLevels(); }
      } else if (st === 'checking') {
        toast('cTrader has not confirmed yet. PROTrader is looking it up; it is never sent twice.', 6500);
        if (typeof OT !== 'undefined') OT.status('Waiting for cTrader to confirm…', 'pend');
      } else {
        toast('✕ ' + (r.reason || 'cTrader did not accept the order.'), 6500);
        if (typeof OT !== 'undefined') OT.status(r.reason || 'Not filled.', 'bad');
      }
      this.refresh(true);
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
    },

    /* ── managing ── */
    confirmBox(title, text, okText, run, extra, busy) {
      this.closeSheet();
      const el = document.createElement('div');
      el.className = 'modal-backdrop open ctr-sheet'; el.id = 'ctrSheet';
      el.innerHTML = `<div class="modal" role="dialog"><div class="modal-title">${esc(title)}</div>
        <div class="modal-sub">${esc(text)}</div>${extra || ''}
        <div class="ctr-acts"><button type="button" class="ctr-send" id="ctrOk">${esc(okText)}</button>
        <button type="button" class="ctr-cancel" id="ctrCancel">Cancel</button></div></div>`;
      document.body.appendChild(el);
      el.addEventListener('click', ev => { if (ev.target === el) this.closeSheet(); });
      el.querySelector('#ctrCancel').onclick = () => this.closeSheet();
      const ok = el.querySelector('#ctrOk');
      ok.onclick = async () => { ok.disabled = true; ok.textContent = busy || 'Sending to cTrader…'; await run(el); };
    },
    find(kind, id) { return ((this.state || {})[kind] || []).find(x => x.id === String(id)); },

    close(id) {
      const p = this.find('positions', id); if (!p) return;
      const clientActionId = this.newActionId('close');
      this.confirmBox(`Close ${p.symbol} ${p.side}`, `${this.lots(p)} lots at cTrader's market price. Open P&L now ${this.money(p.pnl)}.`, 'Close on cTrader', async () => {
        let r;
        this.closing.add(p.id);
        try { r = await this.api('/close', { position: p.id, clientActionId }); }
        catch (e) { this.closing.delete(p.id); this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5000); }
        if (r.state !== 'closed' && r.state !== 'checking') this.closing.delete(p.id);
        this.closeSheet();
        toast(r.state === 'closed' ? `✓ Closed ${p.symbol}${r.pnl != null ? ': ' + this.money(r.pnl) : ''}.` : (r.state === 'checking' ? r.reason : '✕ ' + (r.reason || 'Not closed.')), 5000);
        this.refresh(true); this.loadHistory();
      });
    },
    editStops(id) {
      const p = this.find('positions', id); if (!p) return;
      const clientActionId = this.newActionId('amend');
      const extra = `<div class="ctr-edit"><label>Stop loss<input id="ctrSl" inputmode="decimal" value="${esc(p.sl ?? '')}"></label>
        <label>Take profit <small>(blank = none)</small><input id="ctrTp" inputmode="decimal" value="${esc(p.tp ?? '')}"></label></div>`;
      this.confirmBox(`${p.symbol} ${p.side}: stop and target`, 'A cTrader position keeps a stop. Widening it must stay within 1% of equity for the trade and 2% for everything open.', 'Save on cTrader', async el => {
        const sl = el.querySelector('#ctrSl').value.trim(), tp = el.querySelector('#ctrTp').value.trim();
        let r;
        try { r = await this.api('/amend', { position: p.id, sl, tp, clientActionId }); } catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5500); }
        this.closeSheet();
        toast(r.state === 'amended' ? `✓ ${p.symbol}: stop ${r.sl}${r.tp ? ', target ' + r.tp : ', no target'}.` : (r.reason || 'Not changed.'), 5000);
        this.refresh(false);
      }, extra);
    },
    cancel(id) {
      const o = this.find('orders', id); if (!o) return;
      const clientActionId = this.newActionId('cancel');
      this.confirmBox(`Cancel ${o.symbol} ${o.side} ${o.kind}`, `The order at ${this.px(o.app, o.price)} is removed from cTrader.`, 'Cancel on cTrader', async () => {
        let r;
        try { r = await this.api('/cancel', { order: o.id, clientActionId }); } catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5000); }
        this.closeSheet();
        toast(r.state === 'cancelled' ? '✓ Order cancelled on cTrader.' : (r.reason || 'Not cancelled.'), 5000);
        this.refresh(false);
      });
    },
    focus(app) { if (app && typeof PAIR_MAP !== 'undefined' && PAIR_MAP[app] && S.sym !== app && typeof selectPair === 'function') selectPair(app); },

    /* ── what the book, chart and journal show while cTrader is chosen ── */
    acctLine() {
      const st = this.state;
      const stamp = this.lastUpdatedAt ? new Date(this.lastUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
      const isStale = !!(this.err || (this.lastUpdatedAt && Date.now() - this.lastUpdatedAt > 20000));
      if (!st) return `<div class="ct-acct">${esc(this.acctName())} · ${this.err ? `<span class="ct-stale" data-ctr-stale="1">Stale · ${esc(this.err)}</span>` : 'loading from cTrader…'}</div>`;
      const day = st.realizedToday != null ? ` · today ${this.money(st.realizedToday)}${st.lossesToday ? ` (${st.lossesToday} loss${st.lossesToday === 1 ? '' : 'es'})` : ''}` : '';
      const freshTag = isStale
        ? ` · <span class="ct-stale" data-ctr-stale="1">Stale${stamp ? ` · last updated ${esc(stamp)}` : ''}${this.err ? ` (${esc(this.err)})` : ''}</span>`
        : (stamp ? ` · <span class="ct-updated" data-ctr-updated="${this.lastUpdatedAt}">updated ${esc(stamp)}</span>` : '');
      return `<div class="ct-acct"><b>${esc(this.acctName())}</b> · balance ${this.money(st.balance)} · equity ${this.money(st.equity)}${day}${freshTag}${(st.checking || []).length ? ' · <span class="ct-wait">confirming an order…</span>' : ''}</div>`;
    },
    posHtml() {
      const st = this.state;
      if (!st || !st.positions.length) return this.acctLine() + `<div class="pos-empty">${st ? 'No open positions on cTrader. Trades you send from the ticket appear here.' : ''}</div>`;
      return this.acctLine() + st.positions.map(p => {
        const sideCls = p.side === 'buy' ? 'buy' : p.side === 'sell' ? 'sell' : '';
        return `<div class="pos-row ct-row">
        <span class="pos-side ${sideCls}">${esc(String(p.side || '').toUpperCase())}</span>
        <span class="pos-main" data-ctr-action="focus" data-ctr-app="${esc(p.app)}" style="cursor:pointer">
          <span class="pos-l1"><span class="pos-sym">${esc(p.symbol)}</span><span class="pos-lots">${esc(this.lots(p))} lot</span>${p.fromApp ? '' : '<span class="ord-status">opened in cTrader</span>'}</span>
          <span class="pos-l2">${this.px(p.app, p.entry)} · SL ${p.sl == null ? '<span class="neg">none</span>' : this.px(p.app, p.sl)} · TP ${this.px(p.app, p.tp)}</span>
        </span>
        <span class="pos-pnl ${p.pnl >= 0 ? 'pos' : 'neg'}">${this.money(p.pnl)}</span>
        <span class="pos-acts"><button type="button" class="pos-act" data-ctr-action="editStops" data-ctr-id="${esc(p.id)}">SL·TP</button>
          <button type="button" class="pos-act danger" data-ctr-action="close" data-ctr-id="${esc(p.id)}">Close</button></span></div>`;
      }).join('');
    },
    ordHtml() {
      const st = this.state;
      if (!st || !st.orders.length) return '<div class="pos-empty">No working orders on cTrader.</div>';
      return st.orders.map(o => {
        const sideCls = o.side === 'buy' ? 'buy' : o.side === 'sell' ? 'sell' : '';
        return `<div class="pos-row ct-row">
        <span class="pos-side ${sideCls}">${esc(String(o.side || '').toUpperCase())}</span>
        <span class="pos-main"><span class="pos-l1"><span class="pos-sym">${esc(o.symbol)}</span><span class="pos-lots">${esc(this.lots(o))} lot</span><span class="ord-status">${esc(o.kind)}</span></span>
          <span class="pos-l2">at ${this.px(o.app, o.price)} · SL ${this.px(o.app, o.sl)} · TP ${this.px(o.app, o.tp)}</span></span>
        <span class="pos-acts"><button type="button" class="pos-act danger" data-ctr-action="cancel" data-ctr-id="${esc(o.id)}">Cancel</button></span></div>`;
      }).join('');
    },
    counts() { const st = this.state || {}; return [(st.positions || []).length, (st.orders || []).length]; },
    lines(sym) {
      if (!this.routing() || !this.state) return [];
      const p = (typeof window !== 'undefined' && window.CHART_THEME && window.CHART_THEME.get) ? window.CHART_THEME.get() : null;
      const buyCol = p ? p.buy : 'rgba(47,191,155,.95)';
      const sellCol = p ? p.sell : 'rgba(240,86,79,.95)';
      const slCol = p ? p.sellSoft : 'rgba(240,86,79,.85)';
      const tpCol = p ? p.buySoft : 'rgba(47,191,155,.85)';
      const ordCol = p ? p.pending : 'rgba(245,158,11,.9)';
      const out = [];
      this.state.positions.filter(pos => pos.app === sym).forEach(pos => {
        out.push({ price: pos.entry, color: pos.side === 'buy' ? buyCol : sellCol, title: `cTrader ${pos.side} ${this.lots(pos)}`, style: 'Solid' });
        if (pos.sl != null) out.push({ price: pos.sl, color: slCol, title: 'cTrader SL', style: 'Solid' });
        if (pos.tp != null) out.push({ price: pos.tp, color: tpCol, title: 'cTrader TP', style: 'Solid' });
      });
      this.state.orders.filter(o => o.app === sym && o.price != null).forEach(o => out.push({ price: o.price, color: ordCol, title: `cTrader ${o.side} ${o.kind}`, style: 'Dotted' }));
      return out.filter(l => Number.isFinite(+l.price));
    },
    sig(sym) {
      if (!this.routing()) return '';
      const mode = (typeof window !== 'undefined' && window.CHART_THEME && window.CHART_THEME.name) ? window.CHART_THEME.name() : '';
      return JSON.stringify([mode, this.lines(sym)]);
    },
    historyHtml() {
      const deals = (this.deals || []).filter(d => d.kind === 'close');
      if (!this.deals) return '<div class="pos-empty">Loading your cTrader history…</div>';
      if (!deals.length) return '<div class="pos-empty">No closed cTrader trades in the last 7 days.</div>';
      const net = deals.reduce((a, d) => a + (d.pnl || 0), 0);
      let html = `<div class="hx-sum"><span>${deals.length} closed on cTrader · 7 days</span><span>Net ${this.money(net)}</span></div>`, last = '';
      deals.forEach(d => {
        const day = new Date(d.time).toDateString();
        if (day !== last) { html += `<div class="hx-day">${esc(day)}</div>`; last = day; }
        const cls = (d.pnl || 0) >= 0 ? 'win' : 'loss';
        const tfTag = d.tf ? `<span class="hx-tf">${esc(String(d.tf).toUpperCase())}</span>` : '';
        html += `<div class="hx-row ${cls}"><div class="hx-l1"><span class="hx-sym">${esc(d.symbol)} <span class="hx-side ${esc(d.side)}">${esc(d.side)}</span>${tfTag}</span>
          <span class="hx-pnl ${cls}">${this.money(d.pnl)}</span></div>
          <div class="hx-l2"><span>${this.px(d.app, d.entry)} → ${this.px(d.app, d.price)}</span><span>${new Date(d.time).toLocaleTimeString()}</span></div></div>`;
      });
      return html;
    },
    renderHistory() {
      const html = this.historyHtml();
      const h = document.getElementById('historyList'); if (h) h.innerHTML = html;
      const j = document.getElementById('journalPane');
      if (j) {
        if (typeof j.querySelectorAll === 'function') {
          j.querySelectorAll('.jnl-row,.hx-sum,.hx-day,.hx-row,.pos-empty,.jnl-acct-head').forEach(el => el.remove());
        }
        let box = j.querySelector('#ctrJournalDeals');
        if (!box) {
          box = document.createElement('section');
          box.id = 'ctrJournalDeals';
          box.className = 'ctr-journal-deals';
          box.setAttribute('aria-label', 'cTrader deal history');
          j.appendChild(box);
        }
        box.hidden = false;
        box.innerHTML = `<div class="hx-sum jnl-acct-head"><span>Showing: <b>${esc(this.acctName())}</b></span><span>cTrader history</span></div>` + html;
      }
    },
    chip(chip, lbl, bal) {
      chip.className = 'acct-chip ' + (this.isLive() ? 'real' : 'demo');
      if (lbl) lbl.textContent = this.label();
      if (bal) bal.textContent = this.state ? this.money(this.state.equity) : '—';
      const port = document.getElementById('portBalLbl'); if (port) port.textContent = this.label() + ' equity';
    },

    /* the choice in the Trading account sheet */
    renderOption() {
      const box = document.getElementById('acctOptCtrader'); if (!box) return;
      box.hidden = !this.enabled;
      if (!this.enabled) return;
      const st = this.status || {};
      let head = 'Trade on my cTrader account', tag = '', body = '', acts = '';
      if (this.signedOut) {
        tag = 'Sign in';
        body = 'Sign in to PROTrader first, then connect your own cTrader demo account here.';
        acts = '<button type="button" class="ctr-link" data-ctr-action="signin">Sign in with Pro Trader Academy</button>';
      } else if (!st.connected) {
        tag = st.reconnect ? 'Connect again' : 'Connect';
        body = 'Send the trades you build here to your own cTrader demo account. cTrader holds your money and fills your orders; every order is checked and needs your Send tap.';
        acts = `<button type="button" class="ctr-link" data-ctr-action="connect">${st.reconnect ? 'Connect cTrader again' : 'Connect cTrader'}</button>`;
      } else if (!st.selected) {
        tag = 'Choose account';
        const anyReal = (st.accounts || []).some(a => a.live);
        body = anyReal ? 'Which cTrader account should PROTrader trade?' : 'Which cTrader demo account should PROTrader trade?';
        acts = (st.accounts || []).map(a => `<button type="button" class="ctr-link${a.live ? ' real' : ''}" data-ctr-action="choose" data-ctr-id="${esc(a.id)}">${a.live ? 'REAL MONEY · ' : anyReal ? 'Demo · ' : ''}${esc(a.name)} ${esc(a.login || a.id)}</button>`).join('');
      } else {
        const real = this.isLive();
        tag = this.routing() ? (real ? 'Active · REAL' : 'Active') : 'Connected';
        body = this.routing()
          ? `Orders from the ticket go to ${esc(this.acctName())} after you check and send them.${real ? ' <b class="ctr-real-txt">This is real money.</b>' : ''}`
          : `${esc(this.acctName())} is connected. Choose it to send your orders there.`;
        acts = (this.routing() ? '' : `<button type="button" class="ctr-link${real ? ' real' : ''}" data-ctr-action="on">Trade on ${esc(this.acctName())}</button>`) +
          ((st.accounts || []).length > 1 ? (st.accounts || []).filter(a => a.id !== st.selected).map(a => `<button type="button" class="ctr-link${a.live ? ' real' : ''}" data-ctr-action="choose" data-ctr-id="${esc(a.id)}">Switch to ${a.live ? 'REAL MONEY ' : 'demo '}${esc(a.login || a.id)}</button>`).join('') : '') +
          `<button type="button" class="ctr-link quiet" data-ctr-action="disconnect">Disconnect</button>`;
      }
      box.classList.toggle('current', this.routing());
      box.innerHTML = `<span class="acct-opt-h"><span>${head}</span><span class="acct-opt-tag">${esc(tag)}</span></span>
        <span class="acct-opt-b">${body}</span>${acts ? `<span class="ctr-opt-acts">${acts}</span>` : ''}`;
    },

    /* what ARIA's voice answers say about this account */
    positionsForVoice() {
      return ((this.state || {}).positions || []).map(p => ({ ctrader: true, id: p.id, symbol: p.app || null, label: p.symbol, side: p.side,
        volume: p.lots, entry: p.entry, sl: p.sl, tp: p.tp, pnl: p.pnl }));
    },
    balanceText() {
      const st = this.state;
      return st ? `Your ${this.acctName()}: balance ${this.money(st.balance)}, equity ${this.money(st.equity)}${st.realizedToday != null ? ', closed today ' + this.money(st.realizedToday) : ''}.` : `Your ${this.acctName()} is loading from cTrader.`;
    },
  };

  function injectStyle() {
    if (document.getElementById('ctrStyle')) return;
    const s = document.createElement('style');
    s.id = 'ctrStyle';
    s.textContent = `
      .ctr-sheet .modal{max-width:420px}
      .ctr-rows{display:grid;gap:6px;margin:10px 0}
      .ctr-r{display:flex;justify-content:space-between;gap:12px;font-size:13px}
      .ctr-r span{opacity:.72}
      .ctr-r b{color:inherit;text-align:right;font-weight:700}
      .ctr-note{font-size:12px;color:var(--tx-3,#64748b);margin:4px 0 10px}
      .ctr-acts{display:flex;gap:8px;margin-top:10px}
      .ctr-send{flex:1;border:0;border-radius:10px;padding:12px;font-weight:800;font-size:15px;color:#fff;background:#2563eb;cursor:pointer}
      .ctr-send.buy{background:#16a34a}.ctr-send.sell{background:#dc2626}
      .ctr-send:disabled{opacity:.55;cursor:default}
      .ctr-cancel{border:1px solid var(--bd,rgba(148,163,184,.3));border-radius:10px;padding:12px 16px;background:transparent;color:var(--tx-2,#94a3b8);font-weight:700;cursor:pointer}
      .ctr-exp{height:3px;background:rgba(148,163,184,.2);border-radius:3px;margin-top:10px;overflow:hidden}
      .ctr-exp i{display:block;height:100%;background:#2563eb;animation:ctrExp linear forwards}
      @keyframes ctrExp{from{width:100%}to{width:0}}
      .ctr-edit{display:grid;gap:8px;margin:10px 0}
      .ctr-edit label{display:grid;gap:4px;font-size:12px;color:var(--tx-2,#94a3b8)}
      .ctr-edit input{padding:10px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.3));background:var(--bg-2,transparent);color:var(--tx-1,inherit);font-size:15px}
      .ct-acct{font-size:12px;padding:6px 2px 8px;line-height:1.5;opacity:.85}
      .ct-acct b{color:inherit} .ct-wait{color:#f59e0b}
      .ct-stale{color:#f59e0b;font-weight:600}
      .ct-updated{opacity:.68;font-size:11px}
      .ctr-journal-deals{display:flex;flex-direction:column;gap:3px}
      .hx-tf{display:inline-block;margin-left:5px;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.03em;background:rgba(148,163,184,.18);color:var(--tx-2,#94a3b8)}
      .ctr-opt-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
      .ctr-link{border:1px solid rgba(37,99,235,.5);background:rgba(37,99,235,.12);color:#93c5fd;border-radius:8px;padding:7px 10px;font-weight:700;font-size:12px;cursor:pointer}
      .ctr-link.quiet{border-color:rgba(148,163,184,.3);background:transparent;color:var(--tx-3,#64748b)}
      .ctr-link.real{border-color:rgba(240,86,79,.65);background:rgba(240,86,79,.14);color:#fca5a5}
      .ctr-real-banner{background:#dc2626;color:#fff;font-weight:800;letter-spacing:.6px;font-size:12px;border-radius:8px;padding:7px 10px;margin:0 0 10px;line-height:1.45}
      .ctr-sheet.real .modal{border:2px solid #dc2626}
      .ctr-confirm{display:flex;gap:8px;align-items:flex-start;font-size:13px;line-height:1.45;margin:8px 0 2px;cursor:pointer}
      .ctr-confirm input{width:20px;height:20px;flex:none;margin-top:1px;accent-color:#dc2626}
      .ctr-send.real{background:#dc2626}
      .ctr-real-txt{color:#f87171}
      html[data-theme="light"] .ctr-link{color:#1d4ed8}
      html[data-theme="light"] .ctr-link.real{color:#b91c1c}
      html[data-theme="forest"] .ctr-link.real{background:#ffd0cc;border-color:#ffd0cc;color:#5a0e0e}
      html[data-theme="forest"] .ctr-link{background:#c9f2dc;border-color:#c9f2dc;color:#05443a}
      html[data-theme="forest"] .ctr-link.quiet{background:transparent;border-color:rgba(201,242,220,.35);color:#c9f2dc}
    `;
    document.head.appendChild(s);
  }

  window.CTR = CTR;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => CTR.init());
  else CTR.init();
})();
