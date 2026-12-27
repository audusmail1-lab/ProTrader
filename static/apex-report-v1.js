/* PROTrader APEX — Per-Account Progress Report & Complete Trade History UI
   Injected cleanly into /apex/ by apex_bridge.py. Zero inline onclick handlers. */
(function () {
  'use strict';

  if (window.__apexReportInstalled) return;
  window.__apexReportInstalled = true;

  const STATE = {
    open: false,
    loading: false,
    syncing: false,
    report: null,
    filterOutcome: 'ALL',
    filterSymbol: 'ALL',
    statusMsg: '',
    errorMsg: '',
    dockTimer: null,
    modalTimer: null,
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k.startsWith('data-')) node.setAttribute(k, String(v));
        else node.setAttribute(k, String(v));
      }
    }
    if (children) {
      for (const ch of Array.isArray(children) ? children : [children]) {
        if (ch === null || ch === undefined || ch === false) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  function svgLock(size) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', String(size || 13));
    s.setAttribute('height', String(size || 13));
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('x', '4'); r.setAttribute('y', '11'); r.setAttribute('width', '16'); r.setAttribute('height', '10'); r.setAttribute('rx', '2');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M8 11V7a4 4 0 0 1 8 0v4');
    s.appendChild(r); s.appendChild(p);
    return s;
  }

  function fmtMoney(val, showSign) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (n < 0) return `-$${abs}`;
    return `${showSign && n > 0 ? '+' : ''}$${abs}`;
  }

  function fmtPct(val, showSign) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    return `${showSign && n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  }

  function fmtPrice(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n === 0) return '—';
    if (Math.abs(n) >= 1000) return n.toFixed(2);
    if (Math.abs(n) >= 10) return n.toFixed(3);
    return n.toFixed(5);
  }

  function fmtTime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function statusMeta(lockStatus) {
    switch (lockStatus) {
      case 'ARMED_RUNNING': return { cls: 'is-green', label: 'Armed & Running' };
      case 'COPILOT_READY': return { cls: 'is-amber', label: 'Co-Pilot Ready' };
      case 'SHADOW_ONLY': return { cls: 'is-amber', label: 'Shadow Only' };
      case 'PAUSED': return { cls: 'is-red', label: 'Paused' };
      case 'NOT_AUTHORIZED': return { cls: 'is-red', label: 'Not Armed' };
      default: return { cls: 'is-amber', label: String(lockStatus || 'Checking') };
    }
  }

  async function apiJson(url, opts) {
    const res = await fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {}));
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { error: text.slice(0, 200) }; }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }

  async function loadReport(syncFirst) {
    if (syncFirst) STATE.syncing = true;
    else STATE.loading = true;
    STATE.errorMsg = '';
    renderModal();
    try {
      const data = syncFirst
        ? await apiJson('/apex/api/account-report/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        : await apiJson('/apex/api/account-report');
      STATE.report = data;
      if (syncFirst) {
        STATE.statusMsg = `Synced ${(data.trades || []).length} trade(s) for ${(data.account && data.account.label) || 'account'}.`;
      }
      renderDock();
      renderModal();
    } catch (err) {
      STATE.errorMsg = err && err.message ? err.message : 'Could not load account progress report.';
      renderDock();
      renderModal();
    } finally {
      STATE.loading = false;
      STATE.syncing = false;
      if (STATE.open) renderModal();
    }
  }

  async function switchAccount(accountId) {
    if (!accountId || !STATE.report) return;
    const curId = STATE.report.account && STATE.report.account.id;
    if (accountId === curId) return;
    const target = (STATE.report.accounts || []).find((a) => String(a.id) === String(accountId));
    const label = target ? target.label : accountId;
    if (!window.confirm(`Move APEX account lock to "${label}"? APEX will trade and track progress strictly on that account until you change it again.`)) {
      renderModal();
      return;
    }
    STATE.statusMsg = `Switching lock to ${label}…`;
    renderModal();
    try {
      await apiJson('/apex/api/accounts/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      });
      STATE.filterOutcome = 'ALL';
      STATE.filterSymbol = 'ALL';
      await loadReport(false);
      STATE.statusMsg = `Locked to ${label}.`;
      renderModal();
    } catch (err) {
      STATE.errorMsg = err && err.message ? err.message : 'Account switch failed.';
      renderModal();
    }
  }

  async function markVisited() {
    if (!STATE.report || !STATE.report.account) return;
    try {
      await apiJson('/apex/api/account-report/mark-visited', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: STATE.report.account.id }),
      });
      STATE.statusMsg = 'Marked as reviewed.';
      await loadReport(false);
    } catch (err) {
      STATE.errorMsg = err && err.message ? err.message : 'Could not mark reviewed.';
      renderModal();
    }
  }

  async function resetBaseline() {
    if (!STATE.report || !STATE.report.account) return;
    const bal = STATE.report.summary ? STATE.report.summary.currentBalance : 0;
    if (!window.confirm(`Reset starting baseline for "${STATE.report.account.label}" to ${fmtMoney(bal, false)}? Closed trades stay saved; Net Growth % will measure from today.`)) {
      return;
    }
    try {
      await apiJson('/apex/api/account-report/reset-baseline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: STATE.report.account.id }),
      });
      STATE.statusMsg = `Baseline reset to ${fmtMoney(bal, false)}.`;
      await loadReport(false);
    } catch (err) {
      STATE.errorMsg = err && err.message ? err.message : 'Baseline reset failed.';
      renderModal();
    }
  }

  function exportCsv() {
    const r = STATE.report;
    if (!r || !Array.isArray(r.trades)) return;
    const cols = ['ClosedAt', 'Symbol', 'Side', 'Lots', 'Entry', 'Exit', 'PnL_USD', 'R_Multiple', 'Outcome', 'Source', 'Setup', 'BrokerPositionId', 'DealId', 'Notes'];
    const esc = (v) => {
      const s = String(v === null || v === undefined ? '' : v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.join(',')];
    for (const t of r.trades) {
      lines.push([
        t.closedAt ? new Date((t.closedAt > 1e12 ? t.closedAt : t.closedAt * 1000)).toISOString() : '',
        t.symbol,
        t.side,
        t.lots ?? '',
        t.entryPrice ?? '',
        t.exitPrice ?? '',
        t.pnlDollars ?? 0,
        t.rMultiple ?? 0,
        t.outcome,
        t.source,
        t.setupName,
        t.brokerPositionId ?? '',
        t.dealId ?? '',
        t.notes ?? '',
      ].map(esc).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeAcct = String((r.account && r.account.id) || 'account').replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `apex-report-${safeAcct}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openModal() {
    STATE.open = true;
    const bd = document.getElementById('apexReportBackdrop');
    if (bd) bd.hidden = false;
    void loadReport(false);
    clearInterval(STATE.modalTimer);
    STATE.modalTimer = setInterval(() => {
      if (STATE.open && !STATE.syncing) void loadReport(false);
    }, 20000);
  }

  function closeModal() {
    STATE.open = false;
    clearInterval(STATE.modalTimer);
    STATE.modalTimer = null;
    const bd = document.getElementById('apexReportBackdrop');
    if (bd) bd.hidden = true;
  }

  function buildDock() {
    const dock = el('div', { id: 'apexReportDock', className: 'apr-dock', role: 'region', 'aria-label': 'APEX account lock and progress report' });
    document.body.appendChild(dock);
    renderDock();
  }

  function renderDock() {
    const dock = document.getElementById('apexReportDock');
    if (!dock) return;
    dock.textContent = '';
    const r = STATE.report;
    const meta = statusMeta(r && r.lockStatus);
    const acctLabel = r && r.account ? r.account.label : 'APEX Account';
    const net = r && r.summary ? Number(r.summary.netPnlDollars || 0) : 0;
    const netPct = r && r.summary ? Number(r.summary.netPnlPct || 0) : 0;
    const unread = r && r.sinceLastVisit ? Number(r.sinceLastVisit.tradesCount || 0) : 0;

    dock.appendChild(el('span', { className: `apr-dock-dot ${r ? meta.cls : ''}`, title: meta.label }));
    dock.appendChild(el('span', { className: 'apr-dock-acct', title: `Locked to ${acctLabel}` }, [svgLock(12), el('span', { textContent: acctLabel })]));
    if (r && r.summary) {
      const pCls = net > 0 ? 'is-pos' : net < 0 ? 'is-neg' : '';
      dock.appendChild(el('span', { className: `apr-dock-pnl ${pCls}`, textContent: `${fmtMoney(net, true)} · ${fmtPct(netPct, true)}` }));
    }
    const btn = el('button', { type: 'button', className: 'apr-dock-btn', id: 'aprOpenBtn' }, [
      el('span', { textContent: 'Progress Report' }),
      unread > 0 ? el('span', { className: 'apr-badge-new', textContent: String(unread) }) : null,
    ]);
    btn.addEventListener('click', openModal);
    dock.appendChild(btn);
  }

  function buildModal() {
    const bd = el('div', { id: 'apexReportBackdrop', className: 'apr-backdrop', hidden: true });
    bd.addEventListener('click', (ev) => {
      if (ev.target === bd) closeModal();
    });
    const modal = el('div', { id: 'apexReportModal', className: 'apr-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'APEX Account Progress Report' });
    bd.appendChild(modal);
    document.body.appendChild(bd);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && STATE.open) closeModal();
    });
  }

  function filteredTrades() {
    const trades = (STATE.report && STATE.report.trades) || [];
    return trades.filter((t) => {
      if (STATE.filterOutcome !== 'ALL' && t.outcome !== STATE.filterOutcome) return false;
      if (STATE.filterSymbol !== 'ALL' && t.symbol !== STATE.filterSymbol) return false;
      return true;
    });
  }

  function renderModal() {
    const modal = document.getElementById('apexReportModal');
    if (!modal) return;
    modal.textContent = '';

    const r = STATE.report;
    const acct = (r && r.account) || { id: '', label: 'Loading…', kind: 'paper' };
    const s = (r && r.summary) || {};
    const meta = statusMeta(r && r.lockStatus);
    const isBroker = acct.kind && acct.kind !== 'paper';

    // Header
    const acctSelect = el('select', { className: 'apr-select', 'aria-label': 'Select locked APEX account' });
    for (const a of (r && r.accounts) || []) {
      const opt = el('option', { value: a.id, textContent: a.label });
      if (a.id === acct.id) opt.selected = true;
      acctSelect.appendChild(opt);
    }
    acctSelect.addEventListener('change', () => void switchAccount(acctSelect.value));

    const syncBtn = el('button', { type: 'button', className: 'apr-btn is-primary', disabled: STATE.syncing, textContent: STATE.syncing ? 'Syncing…' : (isBroker ? 'Sync cTrader' : 'Refresh') });
    syncBtn.addEventListener('click', () => void loadReport(Boolean(isBroker)));

    const csvBtn = el('button', { type: 'button', className: 'apr-btn', disabled: !r || !(r.trades || []).length, textContent: 'Export CSV' });
    csvBtn.addEventListener('click', exportCsv);

    const closeBtn = el('button', { type: 'button', className: 'apr-btn', 'aria-label': 'Close progress report', textContent: 'Close' });
    closeBtn.addEventListener('click', closeModal);

    modal.appendChild(el('header', { className: 'apr-head' }, [
      el('div', { className: 'apr-head-left' }, [
        el('div', { className: 'apr-title-row' }, [
          el('h2', { className: 'apr-title', textContent: acct.label }),
          el('span', { className: 'apr-pill is-lock' }, [svgLock(11), el('span', { textContent: 'LOCKED TO ACCOUNT' })]),
          r ? el('span', { className: `apr-pill ${meta.cls}`, textContent: meta.label }) : null,
        ]),
        el('p', {
          className: 'apr-sub',
          textContent: r
            ? `Isolated progress & trade history for ${acct.label}${acct.ctraderAccountNumber && !String(acct.label || '').includes(String(acct.ctraderAccountNumber)) ? ` · #${acct.ctraderAccountNumber}` : ''}${s.lastBrokerSyncAt ? ` · Synced ${fmtTime(s.lastBrokerSyncAt)}` : ''}`
            : 'Loading account report…',
        }),
      ]),
      el('div', { className: 'apr-head-actions' }, [
        (r && (r.accounts || []).length) ? acctSelect : null,
        syncBtn,
        csvBtn,
        closeBtn,
      ]),
    ]));

    // Body
    const body = el('div', { className: 'apr-body' });

    if (STATE.errorMsg) {
      body.appendChild(el('div', { className: 'apr-banner is-red' }, [el('span', { textContent: STATE.errorMsg })]));
    }
    if (STATE.statusMsg) {
      body.appendChild(el('div', { className: 'apr-toast', textContent: STATE.statusMsg }));
    }

    if (r) {
      // Diagnostic status banner
      body.appendChild(el('div', { className: `apr-banner ${meta.cls}` }, [
        el('span', {}, [
          el('strong', { textContent: r.lockStatus === 'ARMED_RUNNING' ? 'Execution Status: ' : 'Why APEX isn’t auto-trading right now: ' }),
          el('span', { textContent: r.statusReason || '' }),
        ]),
      ]));

      // While You Were Away banner
      const away = r.sinceLastVisit || {};
      if (away.tradesCount > 0) {
        const markBtn = el('button', { type: 'button', className: 'apr-btn apr-btn-sm', textContent: 'Mark Reviewed' });
        markBtn.addEventListener('click', () => void markVisited());
        body.appendChild(el('div', { className: 'apr-banner is-info' }, [
          el('span', {}, [
            el('strong', { textContent: 'Since your last visit: ' }),
            el('span', { textContent: `${away.tradesCount} closed trade(s) · ${away.wins}W / ${away.losses}L · ${fmtMoney(away.netPnlDollars, true)}` }),
          ]),
          markBtn,
        ]));
      }

      // KPI Grid (6 cards)
      const resetBaseBtn = el('button', { type: 'button', className: 'apr-btn apr-btn-sm', textContent: 'Reset' });
      resetBaseBtn.addEventListener('click', () => void resetBaseline());

      const netCls = (s.netPnlDollars || 0) > 0 ? 'is-pos' : (s.netPnlDollars || 0) < 0 ? 'is-neg' : '';
      const todayCls = (s.todayPnl || 0) > 0 ? 'is-pos' : (s.todayPnl || 0) < 0 ? 'is-neg' : '';
      const flCls = (s.floatingPnl || 0) > 0 ? 'is-pos' : (s.floatingPnl || 0) < 0 ? 'is-neg' : '';

      body.appendChild(el('section', { className: 'apr-kpis' }, [
        el('div', { className: 'apr-kpi' }, [
          el('div', { className: 'apr-kpi-top' }, [
            el('span', { className: 'apr-kpi-lbl', textContent: 'Account Growth' }),
            resetBaseBtn,
          ]),
          el('div', { className: `apr-kpi-val ${netCls}`, textContent: fmtMoney(s.netPnlDollars, true) }),
          el('div', { className: 'apr-kpi-sub', textContent: `${fmtPct(s.netPnlPct, true)} · ${fmtMoney(s.startingBalance)} → ${fmtMoney(s.currentBalance)}` }),
        ]),
        el('div', { className: 'apr-kpi' }, [
          el('span', { className: 'apr-kpi-lbl', textContent: 'Live Equity & Open' }),
          el('div', { className: 'apr-kpi-val', textContent: fmtMoney(s.currentEquity) }),
          el('div', { className: `apr-kpi-sub ${flCls}`, textContent: `Floating ${fmtMoney(s.floatingPnl, true)} · ${s.openPositionsCount || 0} open` }),
        ]),
        el('div', { className: 'apr-kpi' }, [
          el('span', { className: 'apr-kpi-lbl', textContent: "Today's Session" }),
          el('div', { className: `apr-kpi-val ${todayCls}`, textContent: fmtMoney(s.todayPnl, true) }),
          el('div', { className: 'apr-kpi-sub', textContent: `${s.todayTrades || 0}/${s.maxDailyTrades || '∞'} trades · ${fmtMoney(s.dailyLossRemaining)} left` }),
        ]),
        el('div', { className: 'apr-kpi' }, [
          el('span', { className: 'apr-kpi-lbl', textContent: 'Win Rate & Record' }),
          el('div', { className: 'apr-kpi-val', textContent: `${Number(s.winRate || 0).toFixed(1)}%` }),
          el('div', { className: 'apr-kpi-sub', textContent: `${s.wins || 0}W · ${s.losses || 0}L · ${s.breakevens || 0}BE (${s.totalTrades || 0} total)` }),
        ]),
        el('div', { className: 'apr-kpi' }, [
          el('span', { className: 'apr-kpi-lbl', textContent: 'Profit Factor & Avg R' }),
          el('div', { className: 'apr-kpi-val', textContent: `PF ${Number(s.profitFactor || 0).toFixed(2)}` }),
          el('div', { className: 'apr-kpi-sub', textContent: `Avg ${(s.avgR || 0) >= 0 ? '+' : ''}${Number(s.avgR || 0).toFixed(2)}R · Exp ${fmtMoney(s.expectancyDollars, true)}` }),
        ]),
        el('div', { className: 'apr-kpi' }, [
          el('span', { className: 'apr-kpi-lbl', textContent: 'Best / Worst Trade' }),
          el('div', { className: 'apr-kpi-val is-pos', textContent: fmtMoney(s.bestTradeDollars, true) }),
          el('div', { className: 'apr-kpi-sub apr-neg', textContent: `Worst ${fmtMoney(s.worstTradeDollars, true)}` }),
        ]),
      ]));

      // Open Positions Section
      const openPos = r.openPositions || [];
      if (openPos.length > 0) {
        const oBody = el('tbody');
        for (const p of openPos) {
          const pnl = Number(p.unrealizedPnl || 0);
          oBody.appendChild(el('tr', {}, [
            el('td', { textContent: p.symbol }),
            el('td', { className: p.direction === 'BUY' ? 'apr-pos' : 'apr-neg', textContent: p.direction }),
            el('td', { className: 'apr-num-right', textContent: String(p.remainingSize ?? p.lotSize ?? '—') }),
            el('td', { className: 'apr-num-right', textContent: fmtPrice(p.entryPrice) }),
            el('td', { className: 'apr-num-right', textContent: fmtPrice(p.currentPrice) }),
            el('td', { className: 'apr-num-right', textContent: fmtPrice(p.stopLoss) }),
            el('td', { className: 'apr-num-right', textContent: fmtPrice(p.takeProfit2) }),
            el('td', { className: `apr-num-right ${pnl >= 0 ? 'apr-pos' : 'apr-neg'}`, textContent: fmtMoney(pnl, true) }),
            el('td', { className: 'apr-num-right', textContent: `${Number(p.rMultiple || 0) >= 0 ? '+' : ''}${Number(p.rMultiple || 0).toFixed(2)}R` }),
          ]));
        }
        body.appendChild(el('section', { className: 'apr-card' }, [
          el('div', { className: 'apr-card-head' }, [
            el('h3', { className: 'apr-card-title', textContent: `Open Positions (${openPos.length})` }),
          ]),
          el('div', { className: 'apr-table-wrap' }, [
            el('table', { className: 'apr-table' }, [
              el('thead', {}, el('tr', {}, [
                el('th', { textContent: 'Symbol' }),
                el('th', { textContent: 'Side' }),
                el('th', { className: 'apr-num-right', textContent: 'Lots' }),
                el('th', { className: 'apr-num-right', textContent: 'Entry' }),
                el('th', { className: 'apr-num-right', textContent: 'Current' }),
                el('th', { className: 'apr-num-right', textContent: 'SL' }),
                el('th', { className: 'apr-num-right', textContent: 'TP' }),
                el('th', { className: 'apr-num-right', textContent: 'Live P&L' }),
                el('th', { className: 'apr-num-right', textContent: 'R' }),
              ])),
              oBody,
            ]),
          ]),
        ]));
      }

      // Trade History Section
      const allTrades = r.trades || [];
      const symbols = Array.from(new Set(allTrades.map((t) => t.symbol).filter(Boolean))).sort();
      const filterRow = el('div', { className: 'apr-filters' });
      const chips = [
        { k: 'ALL', l: `All (${allTrades.length})` },
        { k: 'WIN', l: `Wins (${s.wins || 0})` },
        { k: 'LOSS', l: `Losses (${s.losses || 0})` },
        { k: 'BREAKEVEN', l: `BE (${s.breakevens || 0})` },
      ];
      for (const ch of chips) {
        const b = el('button', {
          type: 'button',
          className: `apr-chip ${STATE.filterOutcome === ch.k ? 'is-active' : ''}`,
          textContent: ch.l,
        });
        b.addEventListener('click', () => {
          STATE.filterOutcome = ch.k;
          renderModal();
        });
        filterRow.appendChild(b);
      }
      if (symbols.length > 1) {
        const symSel = el('select', { className: 'apr-select', style: 'height:26px;font-size:11px;', 'aria-label': 'Filter by symbol' });
        symSel.appendChild(el('option', { value: 'ALL', textContent: 'All Symbols' }));
        for (const sym of symbols) {
          const o = el('option', { value: sym, textContent: sym });
          if (STATE.filterSymbol === sym) o.selected = true;
          symSel.appendChild(o);
        }
        symSel.addEventListener('change', () => {
          STATE.filterSymbol = symSel.value;
          renderModal();
        });
        filterRow.appendChild(symSel);
      }

      const shown = filteredTrades();
      const histCard = el('section', { className: 'apr-card' }, [
        el('div', { className: 'apr-card-head' }, [
          el('h3', { className: 'apr-card-title', textContent: `Trade History — ${acct.label}` }),
          filterRow,
        ]),
      ]);

      if (shown.length === 0) {
        const emptySync = isBroker
          ? el('button', { type: 'button', className: 'apr-btn is-primary', textContent: 'Sync cTrader History (90 Days)' })
          : null;
        if (emptySync) emptySync.addEventListener('click', () => void loadReport(true));
        histCard.appendChild(el('div', { className: 'apr-empty' }, [
          el('span', {
            textContent: allTrades.length === 0
              ? (isBroker
                ? 'No closed trades recorded for this cTrader account yet. Click sync to import historical cTrader closed deals.'
                : 'No closed trades recorded on this account yet. Once APEX closes a position here, it is saved permanently.')
              : 'No trades match the current filter.',
          }),
          emptySync,
        ]));
      } else {
        const tBody = el('tbody');
        for (const t of shown) {
          const pnl = Number(t.pnlDollars || 0);
          const outCls = t.outcome === 'WIN' ? 'is-green' : t.outcome === 'LOSS' ? 'is-red' : 'is-amber';
          tBody.appendChild(el('tr', {}, [
            el('td', { className: 'apr-mut', textContent: fmtTime(t.closedAt) }),
            el('td', {}, [el('strong', { textContent: t.symbol || '—' })]),
            el('td', { className: t.side === 'BUY' ? 'apr-pos' : 'apr-neg', textContent: t.side || '—' }),
            el('td', { className: 'apr-num-right', textContent: t.lots != null ? String(t.lots) : '—' }),
            el('td', { className: 'apr-num-right', textContent: `${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}` }),
            el('td', { className: `apr-num-right ${pnl >= 0 ? 'apr-pos' : 'apr-neg'}`, textContent: fmtMoney(pnl, true) }),
            el('td', { className: 'apr-num-right', textContent: t.source === 'CTRADER' && !t.rMultiple ? '—' : `${Number(t.rMultiple || 0) >= 0 ? '+' : ''}${Number(t.rMultiple || 0).toFixed(2)}R` }),
            el('td', {}, [el('span', { className: `apr-pill ${outCls}`, textContent: t.outcome })]),
            el('td', { title: t.notes || '' }, [
              el('span', { className: 'apr-pill', textContent: t.source === 'CTRADER' ? 'cTrader' : 'APEX' }),
              el('span', { className: 'apr-mut', style: 'margin-left:6px', textContent: t.setupName || '' }),
            ]),
          ]));
        }
        histCard.appendChild(el('div', { className: 'apr-table-wrap' }, [
          el('table', { className: 'apr-table' }, [
            el('thead', {}, el('tr', {}, [
              el('th', { textContent: 'Closed' }),
              el('th', { textContent: 'Symbol' }),
              el('th', { textContent: 'Side' }),
              el('th', { className: 'apr-num-right', textContent: 'Lots' }),
              el('th', { className: 'apr-num-right', textContent: 'Entry → Exit' }),
              el('th', { className: 'apr-num-right', textContent: 'P&L' }),
              el('th', { className: 'apr-num-right', textContent: 'R' }),
              el('th', { textContent: 'Outcome' }),
              el('th', { textContent: 'Source / Setup' }),
            ])),
            tBody,
          ]),
        ]));
      }
      body.appendChild(histCard);
    } else if (STATE.loading) {
      body.appendChild(el('div', { className: 'apr-empty', textContent: 'Loading progress report…' }));
    }

    modal.appendChild(body);
    modal.appendChild(el('footer', { className: 'apr-foot' }, [
      el('span', { textContent: 'Account lock persists across restarts & ProTrader chart switches.' }),
      el('span', { textContent: r ? `Updated ${fmtTime(r.generatedAt)}` : '' }),
    ]));
  }

  function init() {
    if (!document.body) return;
    buildDock();
    buildModal();
    void loadReport(false);
    clearInterval(STATE.dockTimer);
    STATE.dockTimer = setInterval(() => {
      if (!STATE.open && !STATE.syncing) void loadReport(false);
    }, 30000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
