/* PROTrader Guest Usability Beta Sandbox client shim.
 *
 * Security notes:
 *   - Does NOT override window.WebSocket so fresh-browser verification can prove
 *     real WebSocket upgrades to /apex/ws and wss://api.derivws.com are blocked
 *     by the server (403) and CSP (connect-src 'self').
 *   - Provides an HTTP-backed Deriv-protocol adapter via createFeedSocket() that
 *     reads deterministic synthetic candles & quotes from /api/sandbox/market/*.
 *   - Clearly labels simulated market data, Oracle/ARIA AI fixtures, and
 *     Sentinel snapshots inside the UI.
 */
(function () {
  'use strict';
  if (document.documentElement.dataset.usabilitySandbox !== '1') return;

  const OPEN = 1;
  const CLOSED = 3;

  function makeFeedSocket() {
    let subSeq = 0;
    const tickSubs = new Map();     // symbol -> subId
    const candleSubs = new Map();   // key -> { symbol, granularity, subId }
    let tickTimer = null;
    let closed = false;

    const listeners = { open: new Set(), message: new Set(), close: new Set(), error: new Set() };
    function dispatch(type, event) {
      const handler = sock['on' + type];
      if (typeof handler === 'function') {
        try { handler(event); } catch (_) {}
      }
      const set = listeners[type];
      if (set) {
        for (const fn of Array.from(set)) {
          try { fn(event); } catch (_) {}
        }
      }
    }

    const sock = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      _otBookAttached: false,

      addEventListener(type, fn) {
        if (listeners[type] && typeof fn === 'function') listeners[type].add(fn);
      },

      removeEventListener(type, fn) {
        if (listeners[type] && typeof fn === 'function') listeners[type].delete(fn);
      },

      send(raw) {
        if (closed || sock.readyState !== OPEN) return;
        let req;
        try { req = JSON.parse(raw); } catch (_) { return; }
        handleRequest(req);
      },

      close() {
        if (closed) return;
        closed = true;
        sock.readyState = CLOSED;
        if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
        tickSubs.clear();
        candleSubs.clear();
        dispatch('close', { code: 1000, reason: 'sandbox-closed' });
      },
    };

    function emit(payload) {
      if (closed) return;
      dispatch('message', { data: JSON.stringify(payload) });
    }

    async function handleRequest(req) {
      const reqId = req.req_id;
      if (req.ping) {
        emit({ msg_type: 'ping', ping: 'pong', req_id: reqId, echo_req: req });
        return;
      }
      if (req.forget) {
        for (const [k, v] of tickSubs.entries()) if (v === req.forget) tickSubs.delete(k);
        for (const [k, v] of candleSubs.entries()) if (v.subId === req.forget) candleSubs.delete(k);
        emit({ msg_type: 'forget', forget: 1, req_id: reqId, echo_req: req });
        return;
      }
      if (req.forget_all) {
        if (req.forget_all === 'candles') candleSubs.clear();
        if (req.forget_all === 'ticks') tickSubs.clear();
        emit({ msg_type: 'forget_all', forget_all: req.forget_all, req_id: reqId, echo_req: req });
        return;
      }
      if (req.ticks_history) {
        const sym = String(req.ticks_history);
        const gran = Number(req.granularity) || 900;
        const cnt = Math.max(30, Math.min(Number(req.count) || 300, 1000));
        try {
          const url = `/api/sandbox/market/candles?symbol=${encodeURIComponent(sym)}&granularity=${gran}&count=${cnt}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) throw new Error('Simulated feed returned ' + res.status);
          const data = await res.json();
          const candles = Array.isArray(data.candles) ? data.candles : [];
          const msg = {
            msg_type: 'candles',
            candles,
            echo_req: req,
            req_id: reqId,
            simulated: true,
          };
          if (req.subscribe) {
            const subId = 'sbx-c-' + (++subSeq);
            const last = candles.length ? Object.assign({}, candles[candles.length - 1]) : null;
            candleSubs.set(`${sym}:${gran}`, { symbol: sym, granularity: gran, subId, lastBar: last });
            msg.subscription = { id: subId };
          }
          emit(msg);
        } catch (err) {
          emit({ msg_type: 'candles', error: { code: 'SandboxFeedError', message: String(err.message || err) }, echo_req: req, req_id: reqId });
        }
        return;
      }
      if (req.ticks) {
        const sym = String(req.ticks);
        const subId = req.subscribe ? ('sbx-t-' + (++subSeq)) : null;
        if (subId) tickSubs.set(sym, subId);
        try {
          const res = await fetch(`/api/sandbox/market/quotes?symbols=${encodeURIComponent(sym)}`, { cache: 'no-store' });
          if (!res.ok) return;
          const data = await res.json();
          const q = data.quotes && data.quotes[0];
          if (!q) return;
          emit({
            msg_type: 'tick',
            tick: {
              symbol: sym,
              quote: q.quote,
              bid: q.bid,
              ask: q.ask,
              epoch: q.epoch,
              simulated: true,
            },
            ...(subId ? { subscription: { id: subId } } : {}),
            echo_req: req,
            req_id: reqId,
          });
        } catch (_) {}
        return;
      }
      if (req.active_symbols) {
        emit({ msg_type: 'active_symbols', active_symbols: [], echo_req: req, req_id: reqId });
      }
    }

    async function pollTicks() {
      if (closed || sock.readyState !== OPEN) return;
      const syms = Array.from(new Set([
        ...tickSubs.keys(),
        ...Array.from(candleSubs.values()).map(v => v.symbol),
      ])).slice(0, 25);
      if (!syms.length) return;
      try {
        const res = await fetch(`/api/sandbox/market/quotes?symbols=${encodeURIComponent(syms.join(','))}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        for (const q of (data.quotes || [])) {
          const tSub = tickSubs.get(q.symbol);
          if (tSub) {
            emit({
              msg_type: 'tick',
              tick: { symbol: q.symbol, quote: q.quote, bid: q.bid, ask: q.ask, epoch: q.epoch, simulated: true },
              subscription: { id: tSub },
              echo_req: { ticks: q.symbol, subscribe: 1 },
            });
          }
          // Push latest forming bar update preserving open/high/low/close integrity
          for (const cSub of candleSubs.values()) {
            if (cSub.symbol !== q.symbol) continue;
            const g = cSub.granularity;
            const openTime = Math.floor(q.epoch / g) * g;
            let bar = cSub.lastBar;
            if (!bar || bar.epoch !== openTime) {
              bar = { epoch: openTime, open: q.quote, high: q.quote, low: q.quote, close: q.quote };
              cSub.lastBar = bar;
            } else {
              bar.high = Math.max(bar.high, q.quote);
              bar.low = Math.min(bar.low, q.quote);
              bar.close = q.quote;
            }
            emit({
              msg_type: 'ohlc',
              ohlc: {
                symbol: q.symbol,
                open_time: bar.epoch,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                granularity: g,
                simulated: true,
              },
              subscription: { id: cSub.subId },
              echo_req: { ticks_history: q.symbol, granularity: g, subscribe: 1 },
            });
          }
        }
      } catch (_) {}
    }

    setTimeout(() => {
      if (closed) return;
      sock.readyState = OPEN;
      dispatch('open', { type: 'open' });
      tickTimer = setInterval(pollTicks, 2500);
    }, 30);

    return sock;
  }

  function injectBannerAndLabels() {
    if (!document.getElementById('sbxBanner')) {
      const bar = document.createElement('div');
      bar.id = 'sbxBanner';
      bar.className = 'sbx-banner';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.innerHTML =
        '<span class="sbx-pill">Guest Paper Sandbox</span>' +
        '<span>Simulated data &amp; AI fixtures · Planning only (no orders can execute)</span>' +
        '<span class="sbx-extra">· Temporary preview</span>';
      document.body.insertBefore(bar, document.body.firstChild);
    }

    // Label Sentinel and Oracle panes clearly when present.
    const paneNotes = [
      ['sentinelPane', 'sbxSentinelNote', 'Simulated Sentinel fixture — live scanner, real orders, and owner controls are disabled in this Guest Usability Beta.'],
      ['oraclePane', 'sbxOracleNote', 'Simulated Oracle AI fixture — responses use local deterministic logic with no live AI API key.'],
    ];
    for (const [paneId, noteId, text] of paneNotes) {
      const pane = document.getElementById(paneId);
      if (pane && !document.getElementById(noteId)) {
        const note = document.createElement('div');
        note.id = noteId;
        note.className = 'sbx-note';
        note.setAttribute('role', 'note');
        note.textContent = text;
        pane.insertBefore(note, pane.firstChild);
      }
    }

    // Label Account modal clearly.
    const depSub = document.querySelector('#depositModal .modal-sub');
    if (depSub) {
      depSub.textContent = 'Guest Paper Sandbox: practice planning with simulated prices only. Live broker connections are disabled server-side.';
    }
    const depNote = document.querySelector('#depositModal .dep-note');
    if (depNote) {
      depNote.textContent = 'No production account, credentials, or order execution exist in this preview environment.';
    }

    // Relabel the ticket's "DERIV LIVE" quote source pill and notice to clearly say SIMULATED.
    function relabelTicket() {
      const modeTxt = document.getElementById('otModeTxt');
      if (modeTxt && /live bid\/ask/i.test(modeTxt.textContent || '')) {
        modeTxt.textContent = 'Paper planning only — simulated bid/ask prices; order submission is disabled.';
      }
      const tradePane = document.getElementById('tradePane');
      if (tradePane) {
        tradePane.querySelectorAll('span, div, b, small').forEach(el => {
          if (el.children.length === 0 && (el.textContent || '').trim().toUpperCase() === 'DERIV LIVE') {
            el.textContent = 'SIMULATED';
            el.title = 'Simulated market data · Guest Paper Sandbox';
            el.style.color = '#fbbf24';
            el.style.borderColor = 'rgba(245, 158, 11, 0.5)';
            el.style.background = 'rgba(245, 158, 11, 0.16)';
          }
        });
      }
    }
    relabelTicket();
    setInterval(relabelTicket, 800);
  }

  // Ensure Esc closes modals consistently during keyboard testing.
  function installKeyboardEscape() {
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const openDeposit = document.getElementById('depositModal');
      if (openDeposit && openDeposit.classList.contains('open') && typeof window.closeDeposit === 'function') {
        window.closeDeposit();
        document.getElementById('acctChip')?.focus?.({ preventScroll: true });
        return;
      }
      const openHelp = document.getElementById('shortcutsModal');
      if (openHelp && openHelp.classList.contains('open')) {
        openHelp.classList.remove('open');
        const btn = document.querySelector('.topbar-right button[onclick="toggleShortcutsHelp()"]');
        btn?.focus?.({ preventScroll: true });
      }
    });
  }

  window.__PT_SANDBOX__ = Object.freeze({
    active: true,
    mode: 'guest-paper-beta',
    createFeedSocket: makeFeedSocket,
    blockOrderMessage: 'Paper planning only — order submission is disabled in this Guest Usability Beta.',
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      injectBannerAndLabels();
      installKeyboardEscape();
    });
  } else {
    injectBannerAndLabels();
    installKeyboardEscape();
  }
})();
