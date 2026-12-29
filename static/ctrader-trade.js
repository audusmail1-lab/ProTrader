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
  const p2 = n => String(n).padStart(2, '0');
  const fmtStamp = ms => {
    if (!ms || !Number.isFinite(+ms)) return '—';
    const d = new Date(+ms);
    return `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  };

  const CTR = {
    enabled: false, signedOut: false, status: null, mode: false,
    state: null, deals: null, err: '', lastUpdatedAt: null, poll: null, hpoll: null, inflight: false, reconnecting: false, _hadBanner: false, _fastPollTimer: null, _staleGraceMs: 25000, _pollFails: 0, _retryDelayMs: 1200, _queuedRefresh: false, _queuedDay: false, _refreshSeq: 0, _bound: false, pending: null, closing: new Set(),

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
        else if (act === 'breakeven') this.breakeven(el.dataset.ctrId || '');
        else if (act === 'trail') this.toggleTrail(el.dataset.ctrId || '');
        else if (act === 'editStops') this.editStops(el.dataset.ctrId || '');
        else if (act === 'closeHalf') this.closeHalf(el.dataset.ctrId || '');
        else if (act === 'close') this.close(el.dataset.ctrId || '');
        else if (act === 'closeAll') this.closeAll();
        else if (act === 'editOrder') this.editOrder(el.dataset.ctrId || '');
        else if (act === 'cancel') this.cancel(el.dataset.ctrId || '');
        else if (act === 'toggleHistRow') { const row = el.closest('.hx-row'); if (row) row.classList.toggle('open'); }
        else if (act === 'viewDealChart') {
          if (typeof showTradeSnapshotOnChart === 'function') {
            showTradeSnapshotOnChart({
              symbol: el.dataset.ctrSym || '',
              timeframe: el.dataset.ctrTf || '15m',
              side: el.dataset.ctrSide || '',
              entry: el.dataset.ctrEntry ? Number(el.dataset.ctrEntry) : null,
              exit: el.dataset.ctrExit ? Number(el.dataset.ctrExit) : null,
              sl0: el.dataset.ctrSl0 ? Number(el.dataset.ctrSl0) : null,
              tp0: el.dataset.ctrTp0 ? Number(el.dataset.ctrTp0) : null,
            });
          }
        }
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
    get connected() { return !!(this.status && this.status.connected); },
    ready() { return !!(this.enabled && this.status && this.status.connected && this.status.selected); },
    routing() { return !!(this.mode && this.ready()); },
    account() { const st = this.status || {}; return (st.accounts || []).find(x => x.id === st.selected) || null; },
    isLive() { const a = this.account(); return !!(a && a.live); },
    label() { return this.isLive() ? 'cTrader REAL' : 'cTrader demo'; },
    acctName() {
      const a = this.account();
      return a ? `${this.label()} ${a.login || a.id}` : this.label();
    },

    _isTransientStatus(status) {
      return status === 0 || status === 502 || status === 503 || status === 504;
    },

    async api(path, body, opts) {
      const retryTransient = !!(opts && opts.retryTransient);
      const maxRetries = retryTransient ? Math.max(0, Number(opts.retries) || 2) : 0;
      const opt = body === undefined
        ? { cache: 'no-store', credentials: 'same-origin' }
        : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      for (let attempt = 0; ; attempt += 1) {
        let r;
        let lastErr;
        try {
          r = await fetch(API + path, opt);
        } catch (_) {
          lastErr = new Error('PROTrader could not be reached. Check your connection.');
          lastErr.status = 0;
        }
        if (!lastErr) {
          let j = {};
          try { j = await r.json(); } catch (_) {}
          if (r.ok) return j;
          const fallback = r.status === 401
            ? 'Sign in to PROTrader first.'
            : (r.status === 502 || r.status === 503 || r.status === 504
              ? 'Reconnecting to PROTrader server…'
              : 'The cTrader request did not complete.');
          lastErr = new Error(j.error || fallback);
          lastErr.status = r.status; lastErr.reconnect = !!j.reconnect;
        }
        if (attempt < maxRetries && !lastErr.reconnect && this._isTransientStatus(lastErr.status)) {
          if (this._retryDelayMs > 0) await new Promise(res => setTimeout(res, this._retryDelayMs * (attempt + 1)));
          continue;
        }
        throw lastErr;
      }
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
      this.state = null; this.deals = null; this.err = ''; this.lastUpdatedAt = null; this.reconnecting = false; this._hadBanner = false; this._pollFails = 0;
      clearInterval(this.poll); clearInterval(this.hpoll);
      if (this._fastPollTimer) { clearTimeout(this._fastPollTimer); this._fastPollTimer = null; }
      this.poll = setInterval(() => { if (!document.hidden) this.refresh(false); }, 6000);
      this.hpoll = setInterval(() => { if (!document.hidden) { this.refresh(true); this.loadHistory(); } }, 60000);
      this.refresh(true); this.loadHistory();
      if (!quiet) toast(this.isLive()
        ? `REAL MONEY: orders now go to ${this.acctName()}. Every order is checked and needs your tick and Send tap.`
        : `Orders now go to ${this.acctName()}. Every order is checked by cTrader's numbers and needs your Send tap.`, 5500);
      this.renderAll();
      if (typeof QX !== 'undefined' && QX.render) { try { QX.render(); } catch (_) {} }
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
    },
    off() {
      this.mode = false;
      this.lastUpdatedAt = null;
      this.reconnecting = false;
      this._hadBanner = false;
      this._pollFails = 0;
      this._queuedRefresh = false; this._queuedDay = false;
      this.closing.clear();
      try { sessionStorage.removeItem(KEY); } catch (_) {}
      clearInterval(this.poll); clearInterval(this.hpoll); this.poll = this.hpoll = null;
      if (this._fastPollTimer) { clearTimeout(this._fastPollTimer); this._fastPollTimer = null; }
      const jBox = document.getElementById('ctrJournalDeals');
      if (jBox) { jBox.innerHTML = ''; jBox.hidden = true; }
      this.closeSheet();
      this.renderAll();
      if (typeof QX !== 'undefined' && QX.render) { try { QX.render(); } catch (_) {} }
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
        let st;
        const ep = '/state' + (day ? '?day=1' : '');
        try {
          st = await this.api(ep);
        } catch (firstErr) {
          if (!firstErr.reconnect && this._isTransientStatus(firstErr.status)) {
            if (this._retryDelayMs > 0) await new Promise(r => setTimeout(r, this._retryDelayMs));
            if (!this.routing() || seq !== this._refreshSeq) return;
            st = await this.api(ep);
          } else {
            throw firstErr;
          }
        }
        if (!this.routing() || seq !== this._refreshSeq) return;
        if (!day && this.state) { st.lossesToday = this.state.lossesToday; st.realizedToday = this.state.realizedToday; st.startBalance = this.state.startBalance; st.limits = this.state.limits; st.openedToday = this.state.openedToday; }
        const before = this.state;
        const recovered = this._hadBanner;
        this.state = st; this._pollFails = 0; this.reconnecting = false; this._hadBanner = false; this.err = ''; this.lastUpdatedAt = Date.now();
        if (this._fastPollTimer) { clearTimeout(this._fastPollTimer); this._fastPollTimer = null; }
        if (recovered) toast('cTrader feed reconnected.', 3500);
        if (before) {
          this.announce(before, st);
          const left = new Set((st.positions || []).map(q => q.id)), gone = (before.positions || []).filter(q => !left.has(q.id));
          if (gone.length && window.TDAY) try { TDAY.onCtrClose(gone, typeof QX !== 'undefined' && QX.active()); } catch (_) {}
        }
      } catch (e) {
        if (e.reconnect) { this.inflight = false; this._queuedRefresh = false; this._queuedDay = false; return this.lost(e.message); }
        this._pollFails += 1;
        const transient = this._isTransientStatus(e.status);
        const ageMs = this.lastUpdatedAt ? (Date.now() - this.lastUpdatedAt) : Infinity;
        if (transient && this.state) {
          this.reconnecting = true;
          if (!this._fastPollTimer && this.routing() && !document.hidden) {
            this._fastPollTimer = setTimeout(() => {
              this._fastPollTimer = null;
              if (this.routing() && !document.hidden) this.refresh(false);
            }, 3000);
          }
          if (this._pollFails >= 3 && ageMs >= this._staleGraceMs) {
            this.err = e.message;
            this._hadBanner = true;
          }
        } else if (!transient || this._pollFails >= 2) {
          this.err = e.message;
          this._hadBanner = true;
        }
      } finally { this.inflight = false; }
      this.renderAll();
      if (typeof QX !== 'undefined' && QX.render) { try { QX.render(); } catch (_) {} }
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
        if (typeof renderLimits === 'function') renderLimits();
        if (typeof renderPortfolio === 'function') renderPortfolio();
        if (typeof WS !== 'undefined' && WS.summary) WS.summary();
        if (typeof CH !== 'undefined' && CH.ready) { CH._levelSig = ''; CH.refreshLevels(); }
        if (typeof renderChartStatusBanner === 'function') renderChartStatusBanner();
      } catch (_) {}
      this.renderOption();
    },

    /* ── formatting & calculations ── */
    money(v) {
      const c = (this.state && this.state.currency) || 'USD';
      if (v == null || !Number.isFinite(+v)) return '—';
      const n = Math.abs(+v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return (+v < 0 ? '−' : '') + (c === 'USD' ? '$' + n : n + ' ' + c);
    },
    signedMoney(v) {
      if (v == null || !Number.isFinite(+v)) return '—';
      return (+v > 0.004 ? '+' : '') + this.money(v);
    },
    px(app, v, digits) {
      if (v == null || !Number.isFinite(+v)) return '—';
      try { if (app && typeof PAIR_MAP !== 'undefined' && PAIR_MAP[app]) return otFmtPx(app, +v); } catch (_) {}
      if (Number.isFinite(digits) && digits >= 0 && digits <= 8) return (+v).toFixed(digits);
      return String(+v);
    },
    lots(x) { return x.lots != null ? x.lots : (x.volume / 100) + ' units'; },
    livePx(p) {
      if (!p) return NaN;
      if (Number.isFinite(+p.currentPrice) && +p.currentPrice > 0) return +p.currentPrice;
      try {
        if (p.app && typeof otQuote === 'function') {
          const q = otQuote(p.app);
          if (q && q.ok) return p.side === 'buy' ? q.bid : q.ask;
        }
      } catch (_) {}
      return NaN;
    },
    moneyAt(p, targetPx) {
      if (!p || !Number.isFinite(+targetPx) || !Number.isFinite(+p.entry)) return null;
      const sign = p.side === 'buy' ? 1 : -1;
      const dpDist = (+targetPx - +p.entry) * sign;
      if (Math.abs(dpDist) < 1e-12) return 0;
      if (p.sl != null && p.atStop != null && Math.abs(+p.sl - +p.entry) > 1e-9) {
        const refMove = (+p.sl - +p.entry) * sign;
        if (Math.abs(refMove) > 1e-9) return (+p.atStop / refMove) * dpDist;
      }
      if (p.tp != null && p.atTarget != null && Math.abs(+p.tp - +p.entry) > 1e-9) {
        const refMove = (+p.tp - +p.entry) * sign;
        if (Math.abs(refMove) > 1e-9) return (+p.atTarget / refMove) * dpDist;
      }
      const cur = this.livePx(p);
      if (Number.isFinite(cur) && p.grossPnl != null && Math.abs(cur - +p.entry) > 1e-9) {
        const refMove = (cur - +p.entry) * sign;
        if (Math.abs(refMove) > 1e-9) return (+p.grossPnl / refMove) * dpDist;
      }
      try {
        if (p.app && typeof otPnl === 'function' && Number.isFinite(+(p.lots || 0)) && +(p.lots || 0) > 0) {
          return otPnl(p.side, +p.entry, +targetPx, +p.lots, p.app);
        }
      } catch (_) {}
      return null;
    },
    atBreakeven(p) {
      if (!p) return false;
      if (typeof p.atBreakeven === 'boolean') return p.atBreakeven;
      return p.sl != null && Number.isFinite(+p.entry) && (p.side === 'buy' ? +p.sl >= +p.entry - 1e-9 : +p.sl <= +p.entry + 1e-9);
    },
    canBreakeven(p) {
      if (!p || this.atBreakeven(p)) return false;
      if (typeof p.canBreakeven === 'boolean') return p.canBreakeven;
      const cur = this.livePx(p);
      if (!Number.isFinite(cur) || !Number.isFinite(+p.entry)) return false;
      let minDist = 0;
      try { if (p.app && typeof otMinDist === 'function') minDist = otMinDist(p.app) || 0; } catch (_) {}
      return p.side === 'buy' ? cur > +p.entry + minDist : cur < +p.entry - minDist;
    },
    halfCloseSpec(p) {
      if (!p) return null;
      const total = Number(p.volume);
      const minV = Number(p.minVolume), stepV = Number(p.stepVolume), lotSz = Number(p.lotSize);
      if (Number.isFinite(total) && total > 0 && Number.isFinite(minV) && minV > 0 && Number.isFinite(stepV) && stepV > 0) {
        const raw = Math.floor(total / 2);
        if (raw < minV) return null;
        const closeVol = minV + Math.floor((raw - minV) / stepV) * stepV;
        const remVol = total - closeVol;
        if (closeVol < minV || remVol < minV) return null;
        const fmtL = v => lotSz > 0 ? String(Number((v / lotSz).toFixed(4))) : String(v / 100);
        return { closeVol, remVol, closeLots: fmtL(closeVol), remLots: fmtL(remVol) };
      }
      const lots = Number(p.lots);
      if (Number.isFinite(lots) && lots >= 0.02) {
        const half = Math.floor((lots / 2) * 100) / 100;
        const rem = Number((lots - half).toFixed(2));
        if (half >= 0.01 && rem >= 0.01) return { closeVol: null, remVol: null, closeLots: String(half), remLots: String(rem) };
      }
      return null;
    },
    canCloseHalf(p) { return !!this.halfCloseSpec(p); },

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
      const manualLots = (typeof TK !== 'undefined' && !TK.auto && Number.isFinite(TK.volume) && TK.volume > 0) ? String(TK.volume) : '';
      const body = {
        symbol: S.sym, label: (otSpec(S.sym) || {}).label || S.symLabel || '', side: TK.side, type: TK.type,
        tf: (typeof S !== 'undefined' && S.tf) ? String(S.tf) : '',
        riskPct: String(Math.min(propCap, +S.riskPct || propCap)), sl: String(TK.sl),
        tp: TK.tpOn && Number.isFinite(TK.tp) ? String(TK.tp) : '',
        price: TK.type === 'market' ? '' : String(TK.price), entryRef: String(OT.entryRef()),
        ...(manualLots ? { lots: manualLots } : {}),
        ...(decisionId ? { decisionId } : {}),
        ...(window.TDAY && TDAY.reason() ? { dayReason: TDAY.reason() } : {}),     // the trader's own limits: why this one anyway
      };
      try { this.setup = window.JPRO && JPRO.getTicketSelection ? JPRO.getTicketSelection() : null; } catch (_) { this.setup = null; }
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
      // what cTrader's own spread takes out of this stop. A Bitcoin setup the playbook called strong was tested on a spread of 0.003% of price; over 0.008% nothing was left.
      const gap = rv.ask - rv.bid, cost = gap > 0 && rv.distance > 0 ? { pts: gap.toFixed(rv.digits), pct: Math.max(1, Math.round(gap / rv.distance * 100)), wide: gap / rv.bid > 0.00008 } : null;
      const plan = this.setup && this.setup.plan, costNote = !cost ? '' : plan && plan.grade === 'strong' && cost.wide ? 'This setup tested well on Deriv’s small spread. The spread here is big enough to use up that edge.' : cost.pct > 10 ? `The spread is ${cost.pct}% of your stop. Over 10%, costs take more than most setups give back.` : '';
      const rows = [
        ['Account', this.acctName()],
        ['Market', rv.broker_symbol],
        ['Order', kind === 'market' ? `${verb} at market` : `${verb} at ${rv.entry}`],
        ['Size', rv.lots != null ? `${rv.lots} lots` : `${rv.units} units`],
        ['cTrader price', `${rv.bid} / ${rv.ask}`],
        ...(cost ? [['Spread', `${cost.pts} · ${cost.pct}% of your stop`]] : []),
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
        ${costNote ? `<div class="ctr-note">${esc(costNote)}</div>` : ''}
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
        try {      // the playbook on the ticket goes with the trade into the journal
          const acct = this.account && this.account();
          if (this.setup && r.position && acct && window.JV3 && JV3.mergeNote) { JV3.mergeNote(`trade:ctrader:${acct.id}|${r.position}`, { playbookId: this.setup.playbookId, checkedRules: this.setup.checkedRules, ...(this.setup.plan ? { plan: this.setup.plan } : {}) }); JPRO.clearTicketSelection(); }
        } catch (_) {}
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
      if (st === 'filled' || st === 'working') try { window.TDAY?.onOrder(); } catch (_) {}
      this.setup = null;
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
      this.openCloseSheet(id, 1);
    },
    closeHalf(id) {
      const p = this.find('positions', id); if (!p) return;
      if (!this.canCloseHalf(p)) { toast('Partial close needs at least double the minimum lot size.', 3800); return; }
      this.openCloseSheet(id, 0.5);
    },
    openCloseSheet(id, defaultFrac = 1) {
      const p = this.find('positions', id); if (!p) return;
      const fullLots = Number(p.lots) || (Number(p.volume) ? Number(p.volume) / 1e7 : 0);
      const lotStep = Number(p.lotStep) || ((p.stepVolume && p.lotSize) ? Number(p.stepVolume) / Number(p.lotSize) : 0.01);
      const minLot = Number(p.minLot) || ((p.minVolume && p.lotSize) ? Number(p.minVolume) / Number(p.lotSize) : lotStep);
      const dp = Math.max(0, (String(lotStep).split('.')[1] || '').length);
      const roundL = v => Number((Math.round(v / lotStep) * lotStep).toFixed(dp));
      const snapDown = v => Number((Math.floor(v / lotStep + 1e-9) * lotStep).toFixed(dp));
      const canSplit = fullLots >= minLot * 2 - 1e-9;
      let init = defaultFrac < 1 && canSplit ? snapDown(fullLots * defaultFrac) : fullLots;
      if (init < minLot || (init < fullLots - 1e-9 && fullLots - init < minLot - 1e-9)) init = fullLots;
      const clientActionId = this.newActionId(defaultFrac < 1 ? 'half' : 'close');
      const real = this.isLive();
      const pctChips = [0.25, 0.5, 0.75, 1].map(f => `<button type="button" class="ctr-pct-chip" data-ctr-pct="${f}">${Math.round(f * 100)}%</button>`).join('');
      const extra = `${real ? '<div class="ctr-real-banner">REAL MONEY</div>' : ''}
        <div class="ctr-edit">
          <label>Volume to close (lots) <small>(open ${esc(this.lots(p))} lots)</small>
            <div class="ctr-vol-row">
              <button type="button" class="ctr-vol-step" id="ctrVolDown">−</button>
              <input id="ctrCloseLots" type="number" inputmode="decimal" step="${lotStep}" min="${minLot}" max="${fullLots}" value="${init.toFixed(dp)}">
              <button type="button" class="ctr-vol-step" id="ctrVolUp">+</button>
            </div>
          </label>
          <div class="ctr-pct-row" id="ctrPctRow">${pctChips}</div>
          <div class="ctr-rows" id="ctrCloseSummary"></div>
          <div class="ctr-note ctr-close-err" id="ctrCloseErr"></div>
        </div>`;
      const isInitPartial = init < fullLots - 1e-9;
      this.confirmBox(`${isInitPartial ? 'Partial close' : 'Close'} ${p.symbol} ${p.side}`,
        `Choose exact lots to close at cTrader's market price (${this.px(p.app, this.livePx(p), p.digits)}). Open P&L ${this.money(p.pnl)}.`,
        isInitPartial ? `Close ${init.toFixed(dp)} lots (Partial)` : `Close ${init.toFixed(dp)} lots (Full)`,
        async () => {
          const inpEl = document.getElementById('ctrCloseLots');
          const chosen = inpEl ? parseFloat(inpEl.value) : init;
          const sendFull = !Number.isFinite(chosen) || Math.abs(chosen - fullLots) <= lotStep / 2 + 1e-9;
          let r;
          if (sendFull) this.closing.add(p.id);
          try {
            const payload = sendFull
              ? { position: p.id, clientActionId }
              : { position: p.id, lots: String(Number(chosen.toFixed(dp))), clientActionId };
            r = await this.api('/close', payload, { retryTransient: true });
          } catch (e) {
            if (sendFull) this.closing.delete(p.id);
            this.closeSheet();
            if (e.reconnect) return this.lost(e.message);
            return toast('✕ ' + e.message, 5000);
          }
          if (sendFull && r.state !== 'closed' && r.state !== 'checking') this.closing.delete(p.id);
          this.closeSheet();
          if (r.state === 'closed') {
            toast(r.partial
              ? `✓ Closed ${r.closedLots || chosen.toFixed(dp)} lots of ${p.symbol}${r.pnl != null ? ': ' + this.money(r.pnl) : ''} (${r.remainingLots || ''} lots left).`
              : `✓ Closed ${p.symbol}${r.pnl != null ? ': ' + this.money(r.pnl) : ''}.`, 5000);
          } else {
            toast(r.state === 'checking' ? r.reason : '✕ ' + (r.reason || 'Not closed.'), 5000);
          }
          this.refresh(true); this.loadHistory();
        }, extra);
      const inp = document.getElementById('ctrCloseLots'), sum = document.getElementById('ctrCloseSummary'), err = document.getElementById('ctrCloseErr'), ok = document.getElementById('ctrOk');
      const renderPreview = () => {
        if (!inp) return;
        const v = parseFloat(inp.value);
        let msg = '';
        if (!Number.isFinite(v) || v <= 0) msg = 'Enter a lot size above 0.';
        else if (v < minLot - 1e-9) msg = `Minimum lot size is ${minLot}.`;
        else if (v > fullLots + 1e-9) msg = `Cannot exceed open size (${fullLots} lots).`;
        else if (v < fullLots - 1e-9 && fullLots - v < minLot - 1e-9) msg = `Remaining lots (${(fullLots - v).toFixed(dp)}) would fall below ${minLot}. Close full ${fullLots} instead.`;
        const sendFull = !msg && Math.abs(v - fullLots) <= lotStep / 2 + 1e-9;
        const rem = msg ? null : (sendFull ? 0 : Number((fullLots - v).toFixed(dp)));
        const est = msg || !(fullLots > 0) ? null : (+p.pnl || 0) * (v / fullLots);
        if (sum) sum.innerHTML = msg ? '' : `<div class="ctr-r"><span>Closing</span><b>${v.toFixed(dp)} lots (${Math.round(v / fullLots * 100)}%)</b></div>
          <div class="ctr-r"><span>Remaining open</span><b>${sendFull ? '0 lots · Full close' : rem.toFixed(dp) + ' lots'}</b></div>
          <div class="ctr-r"><span>Est. realized P&amp;L</span><b>${esc(this.signedMoney(est))}</b></div>`;
        if (err) { err.textContent = msg; err.style.display = msg ? 'block' : 'none'; }
        if (ok) {
          ok.disabled = !!msg;
          if (!msg) ok.textContent = sendFull ? `Close ${fullLots.toFixed(dp)} lots (Full)` : `Close ${v.toFixed(dp)} lots (Partial)`;
        }
      };
      if (inp) inp.addEventListener('input', renderPreview);
      const dn = document.getElementById('ctrVolDown'), up = document.getElementById('ctrVolUp');
      if (dn && inp) dn.addEventListener('click', () => { inp.value = Math.max(minLot, roundL((parseFloat(inp.value) || init) - lotStep)).toFixed(dp); renderPreview(); });
      if (up && inp) up.addEventListener('click', () => { inp.value = Math.min(fullLots, roundL((parseFloat(inp.value) || init) + lotStep)).toFixed(dp); renderPreview(); });
      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('#ctrPctRow [data-ctr-pct]').forEach(btn => btn.addEventListener('click', () => {
          const f = parseFloat(btn.dataset.ctrPct);
          if (inp) { inp.value = (f >= 1 ? fullLots : Math.max(minLot, snapDown(fullLots * f))).toFixed(dp); renderPreview(); }
        }));
      }
      renderPreview();
    },
    closeAll() {
      const ps = (this.state && this.state.positions) || [];
      if (!ps.length) { toast('No open cTrader positions.', 2500); return; }
      const clientActionId = this.newActionId('closeall');
      const totalPnl = ps.reduce((t, x) => t + (+x.pnl || 0), 0);
      const real = this.isLive();
      const extra = (real ? `<div class="ctr-real-banner">REAL MONEY</div><label class="ctr-confirm"><input type="checkbox" id="ctrReal"> Confirm closing all ${ps.length} real-money positions on cTrader.</label>` : '');
      this.confirmBox(`Close all ${ps.length} positions?`,
        `Closes every open position on ${this.acctName()} at market. Combined floating P&L ${this.signedMoney(totalPnl)}.`,
        real ? 'Close all real positions' : 'Close all on cTrader',
        async () => {
          let r;
          ps.forEach(p => this.closing.add(p.id));
          try { r = await this.api('/close-all', { clientActionId, ...(real ? { confirmReal: true } : {}) }, { retryTransient: true }); }
          catch (e) { ps.forEach(p => this.closing.delete(p.id)); this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5000); }
          if (r.state !== 'closed' && r.state !== 'checking') ps.forEach(p => this.closing.delete(p.id));
          this.closeSheet();
          toast(r.state === 'closed' ? `✓ Closed all ${r.closed} cTrader positions.` : `Closed ${r.closed || 0} of ${r.total || ps.length} positions.`, 5000);
          this.refresh(true); this.loadHistory();
        }, extra);
      if (real) {
        const ok = document.getElementById('ctrOk'), tick = document.getElementById('ctrReal');
        if (ok && tick) {
          ok.disabled = true; ok.classList.add('real');
          tick.addEventListener('change', () => { ok.disabled = !tick.checked; });
        }
      }
    },
    breakeven(id) {
      const p = this.find('positions', id); if (!p) return;
      if (this.atBreakeven(p)) { toast('Stop loss is already at or beyond breakeven.', 3200); return; }
      if (!this.canBreakeven(p)) { toast('Breakeven needs price beyond your entry first — a stop at entry would be hit by the spread.', 4200); return; }
      const clientActionId = this.newActionId('be');
      const rows = `<div class="ctr-rows">
        <div class="ctr-r"><span>Entry → Now</span><b>${esc(this.px(p.app, p.entry, p.digits))} → ${esc(this.px(p.app, this.livePx(p), p.digits))}</b></div>
        <div class="ctr-r"><span>Current stop</span><b>${p.sl != null ? esc(this.px(p.app, p.sl, p.digits)) : 'none'}</b></div>
        <div class="ctr-r"><span>New stop (entry)</span><b>${esc(this.px(p.app, p.entry, p.digits))}</b></div>
        <div class="ctr-r"><span>Take profit</span><b>${p.tp != null ? esc(this.px(p.app, p.tp, p.digits)) : 'none'}</b></div>
      </div>`;
      this.confirmBox(`${p.symbol} ${p.side}: move stop to breakeven`,
        'Moves the stop loss to your entry price so this position cannot lose at the stop (apart from slippage/swaps).',
        'Move to breakeven', async () => {
          let r;
          try { r = await this.api('/breakeven', { position: p.id, clientActionId }, { retryTransient: true }); }
          catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5200); }
          this.closeSheet();
          toast(r.state === 'amended' ? `✓ ${p.symbol}: stop moved to breakeven (${this.px(p.app, r.sl, p.digits)}).` : (r.reason || 'Not moved.'), 5000);
          this.refresh(false);
        }, rows);
    },
    toggleTrail(id) {
      const p = this.find('positions', id); if (!p) return;
      if (p.sl == null) { toast('Set a stop loss first before enabling trailing stop.', 4000); return; }
      const next = !p.trailingStop;
      const clientActionId = this.newActionId('trail');
      this.confirmBox(`${p.symbol} ${p.side}: ${next ? 'enable' : 'disable'} trailing stop`,
        next
          ? `Uses cTrader's native server trailing stop from your current stop (${this.px(p.app, p.sl, p.digits)}). Your stop trails automatically as price moves in profit.`
          : `Stops trailing on ${p.symbol} and keeps your stop fixed at ${this.px(p.app, p.sl, p.digits)}.`,
        next ? 'Enable trailing stop' : 'Turn off trailing', async () => {
          let r;
          try { r = await this.api('/trail', { position: p.id, enabled: next, clientActionId }, { retryTransient: true }); }
          catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5200); }
          this.closeSheet();
          toast(r.state === 'amended' ? `✓ ${p.symbol}: trailing stop ${r.trailingStop ? 'ON ↟' : 'OFF'}.` : (r.reason || 'Not updated.'), 5000);
          this.refresh(false);
        });
    },
    editStops(id, prefill) {
      const p = this.find('positions', id); if (!p) return;
      const clientActionId = this.newActionId('amend');
      const slVal = prefill && prefill.sl != null ? prefill.sl : (p.sl ?? '');
      const tpVal = prefill && prefill.tp !== undefined ? (prefill.tp ?? '') : (p.tp ?? '');
      const extra = `<div class="ctr-edit">
        <label>Stop loss<input id="ctrSl" inputmode="decimal" value="${esc(slVal)}"></label>
        <label>Take profit <small>(blank = none)</small><input id="ctrTp" inputmode="decimal" value="${esc(tpVal)}"></label>
        <label class="ctr-trail-opt"><input type="checkbox" id="ctrTrail"${p.trailingStop ? ' checked' : ''}> Native cTrader trailing stop (↟)</label>
        <div class="ctr-note" id="ctrEditPreview"></div>
      </div>`;
      this.confirmBox(`${p.symbol} ${p.side}: stop and target`,
        'A cTrader position keeps a stop. Widening it must stay within 1% of equity for the trade and 2% for everything open.',
        'Save on cTrader', async el => {
          const sl = el.querySelector('#ctrSl').value.trim(), tp = el.querySelector('#ctrTp').value.trim();
          const trEl = el.querySelector('#ctrTrail');
          const trailingStop = trEl ? !!trEl.checked : undefined;
          let r;
          try { r = await this.api('/amend', { position: p.id, sl, tp, trailingStop, clientActionId }, { retryTransient: true }); }
          catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5500); }
          this.closeSheet();
          toast(r.state === 'amended' ? `✓ ${p.symbol}: stop ${r.sl}${r.tp ? ', target ' + r.tp : ', no target'}${r.trailingStop ? ' · trailing ↟' : ''}.` : (r.reason || 'Not changed.'), 5000);
          this.refresh(false);
        }, extra);
      const slIn = document.getElementById('ctrSl'), tpIn = document.getElementById('ctrTp'), pv = document.getElementById('ctrEditPreview');
      const updatePreview = () => {
        if (!pv) return;
        const slNum = parseFloat(slIn && slIn.value), tpNum = parseFloat(tpIn && tpIn.value);
        const mSl = Number.isFinite(slNum) ? this.moneyAt(p, slNum) : null;
        const mTp = Number.isFinite(tpNum) ? this.moneyAt(p, tpNum) : null;
        const risk = mSl != null ? Math.max(0, -mSl) : null;
        const rr = (risk && risk > 0 && mTp != null && mTp > 0) ? ` · R:R 1:${(mTp / risk).toFixed(2)}` : '';
        pv.textContent = `Entry ${this.px(p.app, p.entry, p.digits)} → Now ${this.px(p.app, this.livePx(p), p.digits)} · SL ${mSl != null ? this.signedMoney(mSl) : '—'} · TP ${mTp != null ? this.signedMoney(mTp) : '—'}${rr}`;
      };
      if (slIn) slIn.addEventListener('input', updatePreview);
      if (tpIn) tpIn.addEventListener('input', updatePreview);
      updatePreview();
    },
    async amendDirect(id, sl, tp, trailingStop) {
      const p = this.find('positions', id);
      if (!p) return { ok: false, error: 'Position no longer open on cTrader.' };
      const clientActionId = this.newActionId('amend');
      try {
        const body = { position: p.id, sl: sl == null ? '' : String(sl), tp: tp == null ? '' : String(tp), clientActionId };
        if (typeof trailingStop === 'boolean') body.trailingStop = trailingStop;
        const r = await this.api('/amend', body, { retryTransient: true });
        if (r.state === 'amended' || r.state === 'checking') {
          this.refresh(false);
          return { ok: true, data: r };
        }
        return { ok: false, error: r.reason || 'cTrader did not apply the change.' };
      } catch (e) {
        if (e.reconnect) { this.lost(e.message); }
        return { ok: false, error: e.message || 'cTrader did not apply the change.' };
      }
    },
    editOrder(id, prefill) {
      const o = this.find('orders', id); if (!o) return;
      const clientActionId = this.newActionId('ordamd');
      const pxVal = prefill && prefill.price != null ? prefill.price : (o.price ?? '');
      const slVal = prefill && prefill.sl != null ? prefill.sl : (o.sl ?? '');
      const tpVal = prefill && prefill.tp !== undefined ? (prefill.tp ?? '') : (o.tp ?? '');
      const extra = `<div class="ctr-edit">
        <label>Trigger price<input id="ctrOrdPx" inputmode="decimal" value="${esc(pxVal)}"></label>
        <label>Stop loss<input id="ctrOrdSl" inputmode="decimal" value="${esc(slVal)}"></label>
        <label>Take profit <small>(blank = none)</small><input id="ctrOrdTp" inputmode="decimal" value="${esc(tpVal)}"></label>
      </div>`;
      this.confirmBox(`Edit ${o.symbol} ${o.side} ${o.kind}`,
        `Updates your working ${o.kind} order on cTrader while keeping the 1% per-trade and 2% open-risk limits.`,
        'Update order', async el => {
          const price = el.querySelector('#ctrOrdPx').value.trim();
          const sl = el.querySelector('#ctrOrdSl').value.trim();
          const tp = el.querySelector('#ctrOrdTp').value.trim();
          let r;
          try { r = await this.api('/amend-order', { order: o.id, price, sl, tp, clientActionId }, { retryTransient: true }); }
          catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5500); }
          this.closeSheet();
          toast(r.state === 'amended' ? `✓ Updated ${o.symbol} ${o.kind} @ ${this.px(o.app, r.price, o.digits)}.` : (r.reason || 'Order not updated.'), 5000);
          this.refresh(false);
        }, extra);
    },
    async amendOrderDirect(id, price, sl, tp) {
      const o = this.find('orders', id);
      if (!o) return { ok: false, error: 'Order no longer open on cTrader.' };
      const clientActionId = this.newActionId('ordamd');
      try {
        const r = await this.api('/amend-order', {
          order: o.id,
          price: price == null ? '' : String(price),
          sl: (sl == null && o.sl != null) ? String(o.sl) : (sl == null ? '' : String(sl)),
          tp: tp === undefined ? (o.tp != null ? String(o.tp) : '') : (tp == null ? '' : String(tp)),
          clientActionId,
        }, { retryTransient: true });
        if (r.state === 'amended' || r.state === 'checking') {
          this.refresh(false);
          return { ok: true, data: r };
        }
        return { ok: false, error: r.reason || 'cTrader did not amend the order.' };
      } catch (e) {
        if (e.reconnect) { this.lost(e.message); }
        return { ok: false, error: e.message || 'cTrader did not amend the order.' };
      }
    },
    cancel(id) {
      const o = this.find('orders', id); if (!o) return;
      const clientActionId = this.newActionId('cancel');
      this.confirmBox(`Cancel ${o.symbol} ${o.side} ${o.kind}`, `The order at ${this.px(o.app, o.price)} is removed from cTrader.`, 'Cancel on cTrader', async () => {
        let r;
        try { r = await this.api('/cancel', { order: o.id, clientActionId }, { retryTransient: true }); } catch (e) { this.closeSheet(); if (e.reconnect) return this.lost(e.message); return toast('✕ ' + e.message, 5000); }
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
      const marginTxt = st.freeMargin != null ? ` · free margin ${this.money(st.freeMargin)}` : '';
      const riskTxt = st.openRisk != null && st.openRisk > 0 ? ` · open risk ${this.money(st.openRisk)}` : '';
      const freshTag = isStale
        ? ` · <span class="ct-stale" data-ctr-stale="1">Stale${stamp ? ` · last updated ${esc(stamp)}` : ''}${this.err ? ` (${esc(this.err)})` : ''}</span>`
        : (this.reconnecting ? ` · <span class="ct-updated">Syncing…</span>` : (stamp ? ` · <span class="ct-updated" data-ctr-updated="${this.lastUpdatedAt}">updated ${esc(stamp)}</span>` : ''));
      const closeAllBtn = (st.positions || []).length > 1
        ? ` <button type="button" class="pos-act danger ct-closeall" data-ctr-action="closeAll">Close all</button>` : '';
      return `<div class="ct-acct"><b>${esc(this.acctName())}</b> · balance ${this.money(st.balance)} · equity ${this.money(st.equity)}${marginTxt}${riskTxt}${day}${freshTag}${(st.checking || []).length ? ' · <span class="ct-wait">confirming an order…</span>' : ''}${closeAllBtn}</div>`;
    },
    posHtml() {
      const st = this.state;
      if (!st || !st.positions.length) return this.acctLine() + `<div class="pos-empty">${st ? 'No open positions on cTrader. Trades you send from the ticket appear here.' : ''}</div>`;
      return this.acctLine() + st.positions.map(p => {
        const sideCls = p.side === 'buy' ? 'buy' : p.side === 'sell' ? 'sell' : '';
        const cur = this.livePx(p);
        const entryTxt = this.px(p.app, p.entry, p.digits);
        const curTxt = Number.isFinite(cur) ? ` → ${this.px(p.app, cur, p.digits)}` : '';
        const slTxt = p.sl == null ? '<span class="neg">none</span>' : `${esc(this.px(p.app, p.sl, p.digits))}${p.trailingStop ? ' <b>↟</b>' : ''}`;
        const tpTxt = p.tp == null ? '—' : esc(this.px(p.app, p.tp, p.digits));
        const marginTxt = p.usedMargin != null ? ` · margin ${this.money(p.usedMargin)}` : '';
        const atStopVal = p.atStop != null ? p.atStop : (p.sl != null ? this.moneyAt(p, p.sl) : null);
        const atTargetVal = p.atTarget != null ? p.atTarget : (p.tp != null ? this.moneyAt(p, p.tp) : null);
        const atStopCls = atStopVal == null ? '' : (atStopVal < 0 ? 'neg' : 'pos');
        const atTpCls = atTargetVal == null ? '' : (atTargetVal > 0 ? 'pos' : 'neg');
        const charges = [];
        if (p.swap) charges.push(`swap ${this.signedMoney(p.swap)}`);
        if (p.commission) charges.push(`comm ${this.money(-Math.abs(p.commission))}`);
        const chargeTxt = charges.length ? ` · ${esc(charges.join(' · '))}` : '';
        const rTxt = p.rMultiple != null ? ` · ${p.rMultiple >= 0 ? '+' : '−'}${Math.abs(p.rMultiple).toFixed(2)}R` : '';
        const tfTag = p.tf ? `<span class="ord-status">${esc(String(p.tf).toUpperCase())}</span>` : '';
        const trailTag = p.trailingStop ? '<span class="ord-status">TRAIL ↟</span>' : '';
        const srcTag = p.fromApp ? '' : '<span class="ord-status">opened in cTrader</span>';
        const isAtBe = this.atBreakeven(p);
        const canBe = this.canBreakeven(p);
        const canHalf = this.canCloseHalf(p);
        return `<div class="pos-row ct-row">
        <span class="pos-side ${sideCls}">${esc(String(p.side || '').toUpperCase())}</span>
        <span class="pos-main" data-ctr-action="focus" data-ctr-app="${esc(p.app)}" style="cursor:pointer" title="Show this trade on the chart">
          <span class="pos-l1"><span class="pos-sym">${esc(p.symbol)}</span><span class="pos-lots">${esc(this.lots(p))} lot</span>${tfTag}${trailTag}${srcTag}</span>
          <span class="pos-l2">${esc(entryTxt)}${esc(curTxt)} · SL ${slTxt} · TP ${tpTxt}${esc(marginTxt)}</span>
          <span class="pos-l2">at stop <span class="${atStopCls}">${esc(atStopVal == null ? '—' : this.signedMoney(atStopVal))}</span> · at target <span class="${atTpCls}">${esc(atTargetVal == null ? '—' : this.signedMoney(atTargetVal))}</span>${rTxt}${chargeTxt} · #${esc(p.id)}</span>
        </span>
        <span class="pos-pnl ${p.pnl >= 0 ? 'pos' : 'neg'}">${this.money(p.pnl)}</span>
        <span class="pos-acts">
          <button type="button" class="pos-act" ${isAtBe || !canBe ? 'disabled' : ''} data-ctr-action="breakeven" data-ctr-id="${esc(p.id)}" title="${isAtBe ? 'Already at breakeven' : canBe ? 'Move stop loss to breakeven' : 'Price is not beyond entry yet'}">${isAtBe ? 'At BE' : 'BE'}</button>
          <button type="button" class="pos-act${p.trailingStop ? ' on' : ''}" ${p.sl == null ? 'disabled' : ''} data-ctr-action="trail" data-ctr-id="${esc(p.id)}" title="${p.sl == null ? 'Set a stop loss first' : p.trailingStop ? 'Stop trailing' : 'Enable native cTrader trailing stop'}">${p.trailingStop ? 'Trailing' : 'Trail'}</button>
          <button type="button" class="pos-act" data-ctr-action="editStops" data-ctr-id="${esc(p.id)}">SL·TP</button>
          <button type="button" class="pos-act" ${!canHalf ? 'disabled' : ''} data-ctr-action="closeHalf" data-ctr-id="${esc(p.id)}" title="${canHalf ? 'Partial close — choose any lot size' : 'Size too small to split'}">½</button>
          <button type="button" class="pos-act danger" data-ctr-action="close" data-ctr-id="${esc(p.id)}">Close</button>
        </span></div>`;
      }).join('');
    },
    ordHtml() {
      const st = this.state;
      if (!st || !st.orders.length) return '<div class="pos-empty">No working orders on cTrader.</div>';
      return st.orders.map(o => {
        const sideCls = o.side === 'buy' ? 'buy' : o.side === 'sell' ? 'sell' : '';
        const mktTxt = Number.isFinite(+o.currentPrice) ? ` · market ${this.px(o.app, o.currentPrice, o.digits)}` : '';
        return `<div class="pos-row ct-row">
        <span class="pos-side ${sideCls}">${esc(String(o.side || '').toUpperCase())}</span>
        <span class="pos-main" data-ctr-action="focus" data-ctr-app="${esc(o.app)}" style="cursor:pointer">
          <span class="pos-l1"><span class="pos-sym">${esc(o.symbol)}</span><span class="pos-lots">${esc(this.lots(o))} lot</span><span class="ord-status">${esc(o.kind)}</span>${o.fromApp ? '' : '<span class="ord-status">opened in cTrader</span>'}</span>
          <span class="pos-l2">trigger ${esc(this.px(o.app, o.price, o.digits))}${esc(mktTxt)} · SL ${o.sl == null ? '<span class="neg">none</span>' : esc(this.px(o.app, o.sl, o.digits))} · TP ${o.tp == null ? '—' : esc(this.px(o.app, o.tp, o.digits))} · #${esc(o.id)}</span>
        </span>
        <span class="pos-acts">
          <button type="button" class="pos-act" data-ctr-action="editOrder" data-ctr-id="${esc(o.id)}">SL/TP</button>
          <button type="button" class="pos-act danger" data-ctr-action="cancel" data-ctr-id="${esc(o.id)}">Cancel</button>
        </span></div>`;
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
      const st = this.state || {};
      const posSig = (st.positions || []).filter(pos => pos.app === sym).map(pos => [pos.id, pos.entry, pos.sl, pos.tp, pos.volume, !!pos.trailingStop, pos.pnl]);
      const ordSig = (st.orders || []).filter(o => o.app === sym).map(o => [o.id, o.price, o.sl, o.tp, o.volume]);
      return JSON.stringify([mode, this.lines(sym), posSig, ordSig]);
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
        const lotsTxt = d.volume ? ` ${(Number(d.volume) >= 100000 ? (Number(d.volume) / 1e7).toFixed(2) : String(d.volume))}` : '';
        html += `<div class="hx-row ${cls}">
          <div class="hx-l1" data-ctr-action="toggleHistRow" style="cursor:pointer"><span class="hx-sym">${esc(d.symbol)} <span class="hx-side ${esc(d.side)}">${esc(d.side)}${esc(lotsTxt)}</span>${tfTag}</span>
            <span class="hx-pnl ${cls}">${this.money(d.pnl)}</span></div>
          <div class="hx-l2" data-ctr-action="toggleHistRow" style="cursor:pointer"><span>${this.px(d.app, d.entry)} → ${this.px(d.app, d.price)}</span><span>${esc(fmtStamp(d.time))}</span></div>
          <div class="hx-det">
            <span>Timeframe <b>${esc(d.tf ? String(d.tf).toUpperCase() : '—')}</b></span>
            <span>Gross <b>${esc(d.gross != null ? this.signedMoney(d.gross) : '—')}</b></span>
            <span>Swap / Comm <b>${esc(d.swap != null ? this.signedMoney(d.swap) : '0')} / ${esc(d.commission != null ? this.money(-Math.abs(d.commission)) : '0')}</b></span>
            <span>Position <b>#${esc(d.position)}</b> · ${d.fromApp ? 'PROTrader' : 'cTrader'}</span>
            ${d.app ? `<span style="grid-column:1/-1;display:flex;gap:6px;margin-top:4px"><button type="button" class="lv-btn" data-ctr-action="viewDealChart" data-ctr-sym="${esc(d.app)}" data-ctr-tf="${esc(d.tf || '15m')}" data-ctr-side="${esc(d.side)}" data-ctr-entry="${esc(d.entry)}" data-ctr-exit="${esc(d.price)}">View on Chart</button></span>` : ''}
          </div></div>`;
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

    /* ── Quick Execution one-tap helpers (no confirmation sheet) ── */
    symLimits(appSym) {
      const pos = ((this.state && this.state.positions) || []).find(p => p.app === appSym);
      if (!pos) return null;
      const rawMin = Number(pos.minVolume), rawStep = Number(pos.stepVolume), rawVol = Number(pos.volume), rawLots = Number(pos.lots);
      if (rawVol > 0 && rawLots > 0 && rawMin > 0) {
        const lotUnits = rawVol / rawLots;
        const minLot = +(rawMin / lotUnits).toFixed(4);
        const lotStep = rawStep > 0 ? +(rawStep / lotUnits).toFixed(4) : minLot;
        if (minLot > 0) return { minLot, lotStep: lotStep > 0 ? lotStep : minLot };
      }
      return null;
    },
    async quickOrder({ symbol, label, side, sl, tp, riskPct, lots, maxLots, entryRef, tf, confirmReal, safetyPct, unrestricted }) {
      const body = {
        symbol, label: label || '', side,
        tf: tf || '',
        lots: lots != null && Number(lots) > 0 ? String(lots) : '0.01',
        ...(maxLots != null && Number(maxLots) > 0 ? { maxLots: String(maxLots) } : {}),
        ...(sl != null && Number.isFinite(Number(sl)) ? { sl: String(sl) } : {}),
        ...(tp != null && Number.isFinite(Number(tp)) ? { tp: String(tp) } : {}),
        ...(confirmReal ? { confirmReal: true } : {}),
        ...(unrestricted ? { unrestricted: true } : {}),
        ...(safetyPct != null && Number(safetyPct) > 0 ? { safetyPct: String(safetyPct) } : {}),
      };
      const r = await this.api('/quick', body);
      this.refresh(true);
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      return r;
    },
    async quickClose(posId) {
      const clientActionId = 'qx_close_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      const r = await this.api('/close', { position: String(posId), clientActionId }, { retryTransient: true });
      this.refresh(true);
      if (typeof window !== 'undefined' && window.PROP && typeof window.PROP.refresh === 'function') window.PROP.refresh();
      return r;
    },

    /* what ARIA's voice answers say about this account */
    positionsForVoice() {
      return ((this.state || {}).positions || []).map(p => ({
        ctrader: true, id: p.id, symbol: p.app || null, label: p.symbol, side: p.side,
        volume: p.lots, rawVolume: p.volume, minVolume: p.minVolume, stepVolume: p.stepVolume,
        entry: p.entry, currentPrice: p.currentPrice, sl: p.sl, tp: p.tp, pnl: p.pnl,
        trailingStop: !!p.trailingStop, atBreakeven: this.atBreakeven(p), canBreakeven: this.canBreakeven(p),
        tf: p.tf || null,
      }));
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
      .ctr-edit input:not([type="checkbox"]){padding:10px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.3));background:var(--bg-2,transparent);color:var(--tx-1,inherit);font-size:15px}
      .ctr-trail-opt{display:flex!important;align-items:center;gap:8px;cursor:pointer;margin-top:2px}
      .ctr-trail-opt input{width:18px;height:18px;margin:0}
      .ctr-vol-row{display:flex;align-items:center;gap:6px}
      .ctr-vol-row input{flex:1;min-width:0;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
      .ctr-vol-step{border:1px solid var(--bd,rgba(148,163,184,.3));background:transparent;color:var(--tx-1,inherit);border-radius:8px;padding:8px 14px;font-weight:800;font-size:16px;cursor:pointer;line-height:1}
      .ctr-pct-row{display:flex;gap:6px}
      .ctr-pct-chip{flex:1;border:1px solid var(--bd,rgba(148,163,184,.3));background:transparent;color:var(--tx-2,#94a3b8);border-radius:8px;padding:6px 0;font-weight:700;font-size:12px;cursor:pointer}
      .ctr-pct-chip:hover{border-color:#2563eb;color:var(--tx-1,inherit)}
      .ctr-close-err{color:#f87171;display:none;margin:0}
      .ct-closeall{margin-left:6px;padding:2px 8px;font-size:11px;vertical-align:middle}
      .ct-row .pos-acts{flex-wrap:wrap;justify-content:flex-end}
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
