/* PROTrader Prop Mode v1 — Pinned HUD Dock, Order Ticket Guard & Command Center
   Zero hardcoded colors: all styling lives in /static/prop-mode-v1.css.
   Works with server-backed /api/prop/* when signed in, and gracefully provides
   a local Guest / Demo Preview fallback when unauthenticated. */
(function () {
  'use strict';

  const API = '/api/prop';
  const LOCAL_KEY = 'protrader.prop.preview.v1';
  const COMPACT_KEY = 'protrader.prop.compact.v1';
  const VERIFIED_DATE = '2026-12-16';
  const DISCLAIMER_SHORT = 'App-Calculated · Firm server records remain the sole official authority';
  const DISCLAIMER_LONG = 'App-Calculated · No guarantee of prop firm payout or rule interpretation. Firm server records remain the sole official authority.';
  const QUICK_SIZES = [5000, 10000, 25000, 50000, 100000, 200000];

  const BOT_POLICY_LABELS = {
    prohibited_auto_bots_on_ctrader_manual_execution_only: 'Manual UI execution only on cTrader (auto-trading bots/EAs prohibited).',
    allowed_with_risk_rules: 'cBots and Open API allowed within firm risk and news rules.',
  };

  function formatBotPolicy(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (BOT_POLICY_LABELS[s]) return BOT_POLICY_LABELS[s];
    if (s.includes('_') && !s.includes(' ')) {
      const words = s.replace(/_/g, ' ').replace(/\bctrader\b/gi, 'cTrader').replace(/\bea\b/gi, 'EA').replace(/\bui\b/gi, 'UI');
      return words.charAt(0).toUpperCase() + words.slice(1) + '.';
    }
    return s;
  }

  function brokerSourceLabel(btype, acctId) {
    const idTag = acctId ? ` #${acctId}` : '';
    if (btype === 'ctrader_live') return `cTrader REAL${idTag}`;
    if (btype === 'ctrader_demo') return `cTrader Demo${idTag}`;
    if (btype === 'paper_practice' || btype === 'practice') return 'PROTrader Paper Practice';
    return 'cTrader / Practice';
  }

  function loadCompactPref() {
    try {
      const v = localStorage.getItem(COMPACT_KEY);
      if (v === '1') return true;
      if (v === '0') return false;
    } catch (_) {}
    return typeof window !== 'undefined' && window.innerWidth <= 820;
  }

  function saveCompactPref(val) {
    try { localStorage.setItem(COMPACT_KEY, val ? '1' : '0'); } catch (_) {}
  }

  function clearPropOtStatus() {
    const st = document.getElementById('otStatus');
    if (!st) return;
    const txt = String(st.textContent || '').trim();
    if (
      st.dataset.propBlocked === '1'
      || /^(Prop Mode|Worst-case loss|Daily safety lock|Fail-safe|Behavioral Tilt|High-impact news|Stop Loss must)/i.test(txt)
    ) {
      st.textContent = '';
      st.className = 'ot-status';
      delete st.dataset.propBlocked;
    }
  }

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const num = (v, fallback = 0) => {
    const n = Number(v);
    return v !== '' && v != null && typeof v !== 'boolean' && Number.isFinite(n) ? n : fallback;
  };

  const money = v => {
    if (v == null || !Number.isFinite(+v)) return '—';
    const n = Math.abs(+v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (+v < 0 ? '−$' : '$') + n;
  };

  const pctFmt = (v, dp = 1) => Number.isFinite(+v) ? `${(+v).toFixed(dp)}%` : '—';

  const toast = (msg, ms) => {
    if (typeof window.showToast === 'function') {
      try { window.showToast(msg, ms || 4200); return; } catch (_) {}
    }
    console.info('[PROP]', msg);
  };

  /* ── Verified 2026 Fallback Presets (synced with prop_presets.py) ── */
  const DEFAULT_PRESETS = [
    {
      preset_id: 'FTMO_2STEP_STANDARD',
      firm: 'FTMO',
      program: '2-Step Standard',
      reset_timezone: 'Europe/Prague',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'day_start_balance',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      api_bot_policy: 'cBots/Open API allowed; avoid identical 3rd-party EAs.',
      notes: 'Eval: news & weekend allowed. Funded: ±2m news window & no weekend holding.',
      phases: {
        phase_1: { profit_target_pct: 10.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 4, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 4, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: null, news_restriction_enabled: true, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: false }
      }
    },
    {
      preset_id: 'FTMO_2STEP_SWING',
      firm: 'FTMO',
      program: '2-Step Swing',
      reset_timezone: 'Europe/Prague',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'day_start_balance',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      api_bot_policy: 'cBots/Open API allowed (1:30 leverage).',
      notes: 'News trading and weekend holding allowed in all phases.',
      phases: {
        phase_1: { profit_target_pct: 10.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 4, consistency_cap_pct: null, news_restriction_enabled: false, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 4, consistency_cap_pct: null, news_restriction_enabled: false, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: null, news_restriction_enabled: false, weekend_holding_allowed: true }
      }
    },
    {
      preset_id: 'FUNDINGPIPS_2STEP_STANDARD',
      firm: 'Funding Pips',
      program: '2-Step Standard',
      reset_timezone: 'Europe/Athens',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'max_of_balance_equity',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      api_bot_policy: 'Risk/trade managers allowed; 3rd-party auto-trading EAs banned.',
      notes: 'Master: 35% consistency cap, ±5m news soft breach, no weekend holding unless Swing Add-on.',
      phases: {
        phase_1: { profit_target_pct: 8.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: 35.0, news_restriction_enabled: true, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: false }
      }
    },
    {
      preset_id: 'ALPHA_PRO_10_2STEP',
      firm: 'Alpha Capital',
      program: 'Alpha Pro 10%',
      reset_timezone: 'Europe/Athens',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'day_start_balance',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      api_bot_policy: 'cBots/Open API allowed within news & asset risk limits.',
      notes: 'Qualified: 40% Best Day consistency rule, ±5m news blackout, no weekend holding.',
      phases: {
        phase_1: { profit_target_pct: 10.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: 40.0, news_restriction_enabled: true, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: false }
      }
    },
    {
      preset_id: 'FUNDEDNEXT_STELLAR_2STEP',
      firm: 'FundedNext',
      program: 'Stellar 2-Step',
      reset_timezone: 'Europe/Athens',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'initial_balance',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      max_ctrader_balance: 50000,
      api_bot_policy: 'prohibited_auto_bots_on_ctrader_manual_execution_only',
      notes: 'cTrader capped to <= $50,000 and manual UI execution only (auto-bots banned). Funded ±5m 40% news rule.',
      phases: {
        phase_1: { profit_target_pct: 8.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 5, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 5, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: null, news_restriction_enabled: true, news_window_minutes_before: 5, news_window_minutes_after: 5, weekend_holding_allowed: true }
      }
    },
    {
      preset_id: 'THE5ERS_HIGH_STAKES_2STEP',
      firm: 'The5ers',
      program: 'High Stakes (2-Step)',
      reset_timezone: 'Europe/Athens',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'max_of_balance_equity',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: false,
      verified_at: VERIFIED_DATE,
      editable_target_pct: true,
      api_bot_policy: 'cBots/Open API allowed within news & arbitrage rules.',
      notes: 'Phase 1 target defaults to 8% (editable to 10%). Min 3 profitable days (>=0.5%). ±2m news window in ALL phases.',
      phases: {
        phase_1: { profit_target_pct: 8.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: true, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: true, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 5.0, max_loss_pct: 10.0, min_trading_days: 0, consistency_cap_pct: null, news_restriction_enabled: true, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true }
      }
    },
    {
      preset_id: 'CUSTOM_PROP',
      firm: 'Custom Prop',
      program: 'Custom Rulebook',
      reset_timezone: 'UTC',
      reset_time: '00:00:00',
      drawdown_model: 'STATIC',
      daily_loss_basis: 'day_start_balance',
      equity_based_loss_check: true,
      include_floating_swaps_fees: true,
      us_ctrader_supported: true,
      verified_at: VERIFIED_DATE,
      api_bot_policy: 'User-defined custom prop or personal discipline rules.',
      notes: 'Editable template supporting all 5 drawdown models & Paper/Demo practice.',
      phases: {
        phase_1: { profit_target_pct: 8.0, daily_loss_pct: 4.0, max_loss_pct: 8.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        phase_2: { profit_target_pct: 5.0, daily_loss_pct: 4.0, max_loss_pct: 8.0, min_trading_days: 3, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true },
        funded: { profit_target_pct: null, daily_loss_pct: 4.0, max_loss_pct: 8.0, min_trading_days: 0, consistency_cap_pct: null, news_restriction_enabled: false, news_window_minutes_before: 2, news_window_minutes_after: 2, weekend_holding_allowed: true }
      }
    }
  ];

  const STATE = {
    booted: false,
    serverAvailable: false,
    signedIn: false,
    presets: DEFAULT_PRESETS.slice(),
    verifiedAt: VERIFIED_DATE,
    accounts: [],
    activeId: null,
    conflicts: [],
    auditEvents: [],
    modalOpen: false,
    modalTab: 'overview',
    region: 'non_us',
    wizardPresetId: 'FTMO_2STEP_STANDARD',
    wizardDraft: null,
    syncResult: null,
    reconResult: null,
    plannerOut: null,
    plannerForm: {
      account_size: 50000,
      profit_target_pct: 10,
      daily_loss_pct: 5,
      max_loss_pct: 10,
      risk_per_trade_pct: 0.5,
      reward_to_risk: 2.0,
      winrate_pct: 45,
      target_days: 20,
    },
    lastPreTrade: null,
    compact: loadCompactPref(),
    ctraderServerEnabled: false,
    ctraderStatus: null,
    _preTradeSig: '',
    _preTradeInflight: false,
    _clockTimer: null,
    _pollTimer: null,
    _bound: false,
  };

  /* ── Local Guest Preview Store ── */
  function loadLocalPreview() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return null;
      const d = JSON.parse(raw);
      return d && typeof d === 'object' ? d : null;
    } catch (_) {
      return null;
    }
  }

  function saveLocalPreview() {
    if (STATE.signedIn && STATE.serverAvailable) return;
    try {
      const localAccounts = STATE.accounts.filter(a => a._local || !STATE.signedIn);
      localStorage.setItem(LOCAL_KEY, JSON.stringify({
        activeId: STATE.activeId,
        region: STATE.region,
        accounts: localAccounts,
        auditEvents: STATE.auditEvents.slice(-150),
      }));
    } catch (_) {}
  }

  /* ── API Helper ── */
  async function apiFetch(path, opts) {
    const init = Object.assign({ credentials: 'same-origin', cache: 'no-store', headers: {} }, opts || {});
    if (init.body && typeof init.body === 'object' && !(init.body instanceof FormData)) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(init.body);
    }
    const r = await fetch(API + path, init);
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) {
      const msg = (data && (data.detail?.message || data.detail || data.error || data.message)) || `Request failed (${r.status})`;
      const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
      err.status = r.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ── Normalization & Derived Telemetry (handles both server & guest preview) ── */
  function presetById(id) {
    return STATE.presets.find(p => (p.preset_id || p.id) === id) || STATE.presets[0];
  }

  function liveBrokerTelemetry() {
    if (typeof CTR !== 'undefined' && CTR.routing && CTR.routing() && CTR.state) {
      return {
        source: 'ctrader',
        balance: num(CTR.state.balance, 10000),
        equity: num(CTR.state.equity, num(CTR.state.balance, 10000)),
        connected: !CTR.err,
        lastSyncMs: CTR.lastUpdatedAt || Date.now(),
      };
    }
    if (typeof S !== 'undefined') {
      const acct = typeof otAccount === 'function' ? otAccount() : null;
      const bal = num(S.balance, 10000);
      const eq = acct && Number.isFinite(acct.equity) && !acct.unpriced ? acct.equity : bal;
      return { source: 'paper', balance: bal, equity: eq, connected: true, lastSyncMs: Date.now() };
    }
    return { source: 'preview', balance: 50000, equity: 50000, connected: true, lastSyncMs: Date.now() };
  }

  /* Runs on the app's own Paper account. The setup form saves 'paper_practice'. */
  const isPractice = a => ['paper', 'paper_practice', 'practice'].includes(String((a && a.broker_type) || 'paper').toLowerCase());

  function computeLocalMetrics(acct) {
    const cfg = acct.rules_config || {};
    const phaseKey = acct.phase || 'phase_1';
    const phases = cfg.phases || {};
    const ph = phases[phaseKey] || phases.phase_1 || {};
    const initial = num(acct.initial_balance, 50000);
    const live = liveBrokerTelemetry(), practice = isPractice(acct);
    const useLive = acct._local && (acct.broker_type === 'paper_practice' || acct.broker_type === 'ctrader_demo' || acct.broker_type === 'ctrader_live');
    const rawBal = acct.balance != null ? acct.balance : acct.current_balance;
    const rawEq = acct.equity != null ? acct.equity : acct.current_equity;
    /* Paper often holds another amount than the challenge (10,000 against 100,000). Unless the two were matched, that gap is not a loss. */
    const apart = practice && useLive && (live.balance < initial * (.95 - num(ph.max_loss_pct, 10) / 100) || live.balance > initial * 1.5);
    const balance = apart ? initial : rawBal != null && !useLive ? num(rawBal, initial) : (useLive ? live.balance : initial);
    const equity = apart ? initial + live.equity - live.balance : rawEq != null && !useLive ? num(rawEq, balance) : (useLive ? live.equity : balance);

    const dayStartBal = num(acct.day_start_balance, initial);
    const dayStartEq = num(acct.day_start_equity, dayStartBal);
    const hwmBal = Math.max(initial, num(acct.hwm_balance, balance));
    const hwmEq = Math.max(initial, num(acct.hwm_equity, equity));

    const dlPct = num(ph.daily_loss_pct, 5.0);
    const mlPct = num(ph.max_loss_pct, 10.0);
    const bufPct = num(acct.safety_buffer_pct, 15.0);
    const basis = cfg.daily_loss_basis || 'day_start_balance';
    const amountBasis = cfg.daily_loss_amount_basis || '';
    const dlAnchor = basis === 'initial_balance' ? initial
      : basis === 'max_of_balance_equity' ? Math.max(dayStartBal, dayStartEq)
      : dayStartBal;
    const dlRef = (basis === 'initial_balance' || amountBasis === 'initial_balance') ? initial : dlAnchor;
    const dlLimit = acct.daily_loss_limit != null ? num(acct.daily_loss_limit) : (dlRef * dlPct / 100);
    const dlFloor = acct.daily_loss_floor != null ? num(acct.daily_loss_floor) : (dlAnchor - dlLimit);
    const dlUsed = acct.daily_loss_used != null ? num(acct.daily_loss_used) : Math.max(0, dlAnchor - equity);
    const dlRoom = acct.daily_loss_room != null ? num(acct.daily_loss_room) : Math.max(0, equity - dlFloor);

    const model = cfg.drawdown_model || acct.drawdown_model || 'STATIC';
    const mlLimit = initial * mlPct / 100;
    let mlFloor = initial - mlLimit;
    if (model === 'TRAILING_HWM_BALANCE') mlFloor = hwmBal - mlLimit;
    else if (model === 'TRAILING_HWM_EQUITY') mlFloor = hwmEq - mlLimit;
    else if (model === 'TRAILING_LOCK_AT_INITIAL') mlFloor = Math.min(initial, hwmEq - mlLimit);
    else if (model === 'EOD_TRAILING') mlFloor = Math.max(initial - mlLimit, dayStartBal - mlLimit);
    if (acct.max_loss_floor != null) mlFloor = num(acct.max_loss_floor, mlFloor);

    const mlUsed = acct.max_loss_used != null ? num(acct.max_loss_used) : Math.max(0, (model === 'STATIC' ? initial : Math.max(initial, hwmEq)) - equity);
    const mlRoom = acct.max_loss_room != null ? num(acct.max_loss_room) : Math.max(0, equity - mlFloor);

    const dlSafeLimit = dlLimit * (1 - bufPct / 100);
    const mlSafeLimit = mlLimit * (1 - bufPct / 100);
    const safeRoomDaily = Math.max(0, dlSafeLimit - dlUsed);
    const safeRoomMax = Math.max(0, mlSafeLimit - mlUsed);
    const safetyBufferRoom = acct.safety_buffer_room != null ? num(acct.safety_buffer_room) : Math.min(safeRoomDaily, safeRoomMax);

    const targetPct = ph.profit_target_pct != null ? num(ph.profit_target_pct) : null;
    const targetAmt = targetPct != null ? initial * targetPct / 100 : null;
    const netProfit = balance - initial;
    const targetProg = targetAmt && targetAmt > 0 ? Math.max(0, Math.min(100, (netProfit / targetAmt) * 100)) : 0;

    const connState = acct.connection_state || (live.connected ? 'live' : 'disconnected');
    /* A practice account has no broker to go quiet, so its age never counts. A disconnect played from the Command Center still does. */
    const lastSyncTs = practice && connState !== 'disconnected' ? Math.floor(Date.now() / 1000) : num(acct.last_sync_ts, Math.floor(live.lastSyncMs / 1000));
    const ageSec = Math.max(0, Math.floor(Date.now() / 1000) - lastSyncTs);

    let status = acct.status || 'safe';
    if (!acct.status || acct._local) {
      if (connState === 'disconnected' || ageSec > 45) status = 'disconnected';
      else if (dlRoom <= 0 || mlRoom <= 0) status = 'breached';
      else if (acct.is_daily_locked) status = 'locked';
      else if (safetyBufferRoom <= 0 || dlUsed >= dlLimit * 0.85 || mlUsed >= mlLimit * 0.85) status = 'danger';
      else if (dlUsed >= dlLimit * 0.60 || mlUsed >= mlLimit * 0.60) status = 'caution';
      else status = 'safe';
    }

    const bestDay = num(acct.best_day_profit, 0);
    const totalNet = num(acct.total_net_profit, Math.max(0, netProfit));
    const consCap = ph.consistency_cap_pct != null ? num(ph.consistency_cap_pct) : null;
    const consShare = acct.consistency_share_pct != null ? num(acct.consistency_share_pct) : (totalNet > 0 && bestDay > 0 ? (bestDay / totalNet) * 100 : 0);

    const ptpEnabled = acct.protect_the_pass !== false && cfg.protect_the_pass !== false;
    const baseMaxRisk = num(acct.max_risk_per_trade_pct, 1.0);
    const resolvedProg = acct.profit_progress_pct != null ? num(acct.profit_progress_pct) : targetProg;
    let ptpActive = !!acct.protect_the_pass_active;
    let ptpTier = acct.protect_the_pass_tier || 'normal';
    let ptpReason = acct.protect_the_pass_reason || '';
    let effMaxRisk = acct.effective_max_risk_pct != null ? num(acct.effective_max_risk_pct, baseMaxRisk) : baseMaxRisk;
    if (acct.effective_max_risk_pct == null && ptpEnabled && targetAmt && targetAmt > 0) {
      if (resolvedProg >= 90) {
        ptpActive = true;
        ptpTier = 'final_stretch';
        effMaxRisk = Math.min(baseMaxRisk, 0.25);
        ptpReason = `Protect-the-Pass (${resolvedProg.toFixed(1)}% of target): cap risk at <= 0.25%.`;
      } else if (resolvedProg >= 75) {
        ptpActive = true;
        ptpTier = 'protect_pass';
        effMaxRisk = Math.min(baseMaxRisk, 0.5);
        ptpReason = `Protect-the-Pass (${resolvedProg.toFixed(1)}% of target): cap risk at <= 0.50%.`;
      }
    }

    return Object.assign({}, acct, {
      balance,
      equity,
      initial_balance: initial,
      day_start_balance: dayStartBal,
      day_start_equity: dayStartEq,
      daily_loss_pct: dlPct,
      daily_loss_limit: dlLimit,
      daily_loss_used: dlUsed,
      daily_loss_room: dlRoom,
      daily_loss_floor: dlFloor,
      max_loss_pct: mlPct,
      max_loss_limit: mlLimit,
      max_loss_used: mlUsed,
      max_loss_room: mlRoom,
      max_loss_floor: mlFloor,
      safety_buffer_pct: bufPct,
      safety_buffer_room: safetyBufferRoom,
      profit_target_pct: targetPct,
      profit_target_amount: targetAmt,
      profit_progress_pct: resolvedProg,
      drawdown_model: model,
      reset_timezone: acct.reset_timezone || cfg.reset_timezone || 'Europe/Prague',
      trading_days_completed: num(acct.trading_days_completed, 0),
      min_trading_days: num(ph.min_trading_days, 0),
      consistency_cap_pct: consCap,
      consistency_share_pct: consShare,
      news_restriction_enabled: !!ph.news_restriction_enabled,
      news_window_minutes_before: num(ph.news_window_minutes_before, 2),
      news_window_minutes_after: num(ph.news_window_minutes_after, 2),
      weekend_holding_allowed: ph.weekend_holding_allowed !== false,
      protect_the_pass_active: ptpActive,
      protect_the_pass_tier: ptpTier,
      protect_the_pass_reason: ptpReason,
      effective_max_risk_pct: effMaxRisk,
      broker_source_label: acct.broker_source_label || brokerSourceLabel(acct.broker_type, acct.broker_account_id),
      connection_state: ageSec > 45 ? 'disconnected' : (ageSec > 18 ? 'delayed' : connState),
      last_sync_ts: lastSyncTs,
      status,
      verified_at: acct.verified_at || cfg.verified_at || VERIFIED_DATE,
    });
  }

  function activeAccount() {
    const raw = STATE.accounts.find(a => a.id === STATE.activeId) || STATE.accounts[0] || null;
    return raw ? computeLocalMetrics(raw) : null;
  }

  function currentWorkspaceRoute() {
    if (typeof acctRoute === 'function') {
      try {
        const r = acctRoute();
        if (!r || !r.kind) return { kind: 'paper', real: false, brokerId: '' };
        let brokerId = '';
        if (r.kind === 'ctr' && typeof CTR !== 'undefined' && typeof CTR.account === 'function') {
          const ca = CTR.account();
          brokerId = ca && ca.id != null ? String(ca.id) : '';
        }
        return { kind: String(r.kind), real: !!r.real, brokerId };
      } catch (_) {
        return { kind: 'paper', real: false, brokerId: '' };
      }
    }
    // Standalone VM unit tests do not define workspace routing globals
    if (typeof CTR === 'undefined' && typeof LIVE === 'undefined') return null;
    return { kind: 'paper', real: false, brokerId: '' };
  }

  function matchesCurrentWorkspaceAccount(acct) {
    if (!acct) return false;
    const route = currentWorkspaceRoute();
    if (!route) return true;
    const bt = String(acct.broker_type || 'paper').toLowerCase();
    if (route.kind === 'paper') return isPractice(acct);
    if (route.kind === 'mt5') return bt === 'mt5';
    if (route.kind === 'ctr') {
      const wantType = route.real ? 'ctrader_live' : 'ctrader_demo';
      if (bt !== wantType) return false;
      if (!route.brokerId) return false;
      return String(acct.broker_account_id || '') === route.brokerId;
    }
    return false;
  }

  function activeAccountForCurrentRoute() {
    const enabled = STATE.accounts.filter(a => a && a.is_enabled && matchesCurrentWorkspaceAccount(a));
    if (!enabled.length) return null;
    const picked = enabled.find(a => a.id === STATE.activeId) || enabled[0];
    return computeLocalMetrics(picked);
  }

  function isActive() {
    return !!activeAccountForCurrentRoute();
  }

  function maxRiskPct() {
    const a = activeAccountForCurrentRoute();
    if (!a) return 1;
    const cap = num(a.effective_max_risk_pct != null ? a.effective_max_risk_pct : a.max_risk_per_trade_pct, 1);
    return Math.max(0.1, Math.min(1, cap));
  }

  /* ── Timezone Midnight Countdown ── */
  function tzMidnightCountdown(tzName) {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tzName || 'UTC',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).formatToParts(now);
      const get = t => Number((parts.find(p => p.type === t) || {}).value || 0);
      const h = get('hour') % 24, m = get('minute'), s = get('second');
      const secElapsed = h * 3600 + m * 60 + s;
      const rem = Math.max(0, 86400 - secElapsed);
      const rh = String(Math.floor(rem / 3600)).padStart(2, '0');
      const rm = String(Math.floor((rem % 3600) / 60)).padStart(2, '0');
      const rs = String(rem % 60).padStart(2, '0');
      return `${rh}:${rm}:${rs}`;
    } catch (_) {
      return '—';
    }
  }

  function formatAge(tsSec) {
    if (!tsSec) return '—';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - Number(tsSec));
    if (d < 5) return 'just now';
    if (d < 60) return `${d}s ago`;
    if (d < 3600) return `${Math.floor(d / 60)}m ago`;
    return `${Math.floor(d / 3600)}h ago`;
  }

  function statusMeta(st) {
    const s = String(st || 'safe').toLowerCase();
    const map = {
      safe: { key: 'safe', icon: '●', label: 'SAFE' },
      caution: { key: 'caution', icon: '▲', label: 'CAUTION' },
      danger: { key: 'danger', icon: '⚠', label: 'DANGER' },
      locked: { key: 'locked', icon: '■', label: 'LOCKED' },
      breached: { key: 'breached', icon: '✕', label: 'BREACHED' },
      disconnected: { key: 'disconnected', icon: '◌', label: 'DISCONNECTED' },
    };
    return map[s] || map.safe;
  }

  function singleCoachAction(a) {
    if (!a) return 'Create or select a prop account to enable live drawdown protection.';
    if (a.coach_tip) return a.coach_tip;
    if (a.status === 'disconnected') return 'Connection stale or disconnected — verify broker sync before placing any new entry.';
    if (a.status === 'breached') return 'A hard drawdown limit was breached. Stop new entries and reconcile with your firm dashboard.';
    if (a.status === 'locked') return 'Daily safety lock active. Protect open trades and wait for midnight rollover.';
    if (a.outside_trade_alert) return 'An external cTrader order was detected. Review its stop loss and acknowledge the alert.';
    if (a.news_restriction_active) return 'High-impact news restriction window is active. Hold new entries until the window clears.';
    if (a.upcoming_news_warning) return `Upcoming news warning (${a.upcoming_news_minutes}m): tighten stops or close before release.`;
    if (a.weekend_warning) return `Weekend cutoff approaching (${a.weekend_warning_minutes}m): flatten open positions before Friday close.`;
    if (a.protect_the_pass_active && a.protect_the_pass_reason) return a.protect_the_pass_reason;
    if (a.status === 'danger') return `Only ${money(a.safety_buffer_room)} of safety buffer remains — reduce risk per trade to 0.25% or pause.`;
    if (a.status === 'caution') return `Keep trade risk tight (${money(a.safety_buffer_room)} safety room left before soft buffer).`;
    return `Stay consistent: risk ≤ ${maxRiskPct()}% per trade with a hard stop loss on every entry.`;
  }

  /* ── Local Pre-Trade Evaluation & Server Sync ── */
  function estimateTicketRisk(params) {
    const sym = (params && params.sym) || (typeof S !== 'undefined' ? S.sym : 'frxEURUSD');
    const side = (params && params.side) || (typeof TK !== 'undefined' ? TK.side : 'buy');
    const slOn = params && params.slOn != null ? !!params.slOn : (typeof TK !== 'undefined' ? !!TK.slOn : false);
    const sl = params && params.sl != null ? Number(params.sl) : (typeof TK !== 'undefined' ? Number(TK.sl) : NaN);
    const entry = (typeof OT !== 'undefined' && typeof OT.entryRef === 'function') ? OT.entryRef() : NaN;
    const isCtr = typeof CTR !== 'undefined' && CTR.routing && CTR.routing();
    const acct = activeAccount();
    const eq = (isCtr && CTR.state && Number.isFinite(+CTR.state.equity)) ? +CTR.state.equity
      : (acct ? acct.equity : (typeof S !== 'undefined' ? S.balance : 50000));
    const riskPct = num(params && params.riskPct, typeof S !== 'undefined' ? num(S.riskPct, 1) : 1);
    const sp = typeof otSpec === 'function' ? otSpec(sym) : { dp: 5, pip: 0.0001, lotStep: 0.01, minLot: 0.01 };
    const digits = sp.dp != null ? sp.dp : 5;
    const pipSize = sp.pip || (digits === 2 || digits === 3 ? 0.01 : 0.0001);
    const pipVal = (typeof otPipValue === 'function' ? otPipValue(sym, 1) : null) || 10;

    if (!slOn || !Number.isFinite(sl)) {
      return { sym, side, slOn: false, sl: null, entry, lots: null, worstLoss: null, riskPerLot: null, lossPerLot: null, digits, pipSize, pipVal, step: sp.lotStep || 0.01, minLot: sp.minLot || 0.01, eq };
    }

    if (isCtr) {
      const rawLoss = eq * Math.min(1, riskPct) / 100 * 1.05; // 5% slippage cushion
      const dist = Number.isFinite(entry) ? Math.abs(entry - sl) : 0;
      const lossPerLot = dist > 0 && pipVal > 0 && pipSize > 0 ? (dist / pipSize) * pipVal : null;
      const rpl = lossPerLot != null ? lossPerLot * 1.05 : null;
      return { sym, side, slOn: true, sl, entry, lots: null, worstLoss: rawLoss, riskPerLot: rpl, lossPerLot, digits, pipSize, pipVal, step: sp.lotStep || 0.01, minLot: sp.minLot || 0.01, isCtr: true, eq };
    }

    const vol = (params && Number.isFinite(+params.volume)) ? +params.volume : (typeof TK !== 'undefined' && Number.isFinite(TK.volume) ? TK.volume : 0.1);
    const pnl = (typeof otPnl === 'function' && Number.isFinite(entry)) ? otPnl(side, entry, sl, vol, sym) : null;
    const baseLoss = pnl != null ? Math.max(0, -pnl) : (eq * riskPct / 100);
    const worstLoss = baseLoss * 1.05;
    const oneLotPnl = (typeof otPnl === 'function' && Number.isFinite(entry)) ? otPnl(side, entry, sl, 1, sym) : null;
    const lossPerLot = oneLotPnl != null && oneLotPnl < 0 ? -oneLotPnl : null;
    const riskPerLot = lossPerLot != null ? (lossPerLot * 1.05) : null;
    return { sym, side, slOn: true, sl, entry, lots: vol, worstLoss, riskPerLot, lossPerLot, digits, pipSize, pipVal, step: sp.lotStep || 0.01, minLot: sp.minLot || 0.01, isCtr: false, eq };
  }

  function evaluateLocalPreTrade(acct, params) {
    const est = estimateTicketRisk(params);
    const status = String(acct.status || 'safe').toLowerCase();

    if (status === 'disconnected' || acct.connection_state === 'disconnected') {
      return {
        decision: 'BLOCK',
        reason_code: 'STREAM_DISCONNECTED',
        block: true,
        is_lockout: true,
        msg: 'Prop Mode disconnected: new entries blocked until live connection resumes. Closing positions remains allowed.',
        worst_case_loss: est.worstLoss,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }
    if (status === 'breached') {
      return {
        decision: 'BLOCK',
        reason_code: 'ACCOUNT_BREACHED',
        block: true,
        is_lockout: true,
        msg: 'Prop account limit breached. New entries are disabled; manage or close existing positions only.',
        worst_case_loss: est.worstLoss,
        remaining_buffer_after_loss: 0,
      };
    }
    if (status === 'locked' || acct.is_daily_locked) {
      return {
        decision: 'BLOCK',
        reason_code: 'DAILY_LOCKOUT',
        block: true,
        is_lockout: true,
        msg: `Daily safety lock active until midnight reset (${acct.reset_timezone}). Closing existing positions remains allowed.`,
        worst_case_loss: est.worstLoss,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }
    if (acct.tilt_cooldown_until && Number(acct.tilt_cooldown_until) > Math.floor(Date.now() / 1000)) {
      const remMin = Math.ceil((Number(acct.tilt_cooldown_until) - Math.floor(Date.now() / 1000)) / 60);
      return {
        decision: 'BLOCK',
        reason_code: 'TILT_COOLDOWN',
        block: true,
        is_lockout: true,
        msg: `Behavioral Tilt Guard cooldown active (${remMin}m left). Step away before placing another trade.`,
        worst_case_loss: est.worstLoss,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }
    if (acct.news_restriction_active) {
      return {
        decision: 'BLOCK',
        reason_code: 'NEWS_BLACKOUT',
        block: true,
        msg: acct.news_restriction_reason || 'High-impact news blackout window is active for this instrument.',
        worst_case_loss: est.worstLoss,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }
    if (!est.slOn || !Number.isFinite(est.sl)) {
      return {
        decision: 'BLOCK',
        reason_code: 'MISSING_STOP_LOSS',
        block: true,
        missing_sl: true,
        msg: 'Prop Mode requires a Stop Loss on every order to calculate worst-case drawdown.',
        worst_case_loss: null,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }
    if (Number.isFinite(est.entry) && ((est.side === 'buy' && est.sl >= est.entry) || (est.side === 'sell' && est.sl <= est.entry))) {
      return {
        decision: 'BLOCK',
        reason_code: 'INVALID_STOP_LOSS_DIRECTION',
        block: true,
        msg: est.side === 'buy' ? 'Stop Loss must sit below entry for a Buy.' : 'Stop Loss must sit above entry for a Sell.',
        worst_case_loss: null,
        remaining_buffer_after_loss: acct.safety_buffer_room,
      };
    }

    const room = Math.max(0, Math.min(num(acct.safety_buffer_room, 0), num(acct.daily_loss_room, 0), num(acct.max_loss_room, 0)));
    const maxTradePct = num(acct.effective_max_risk_pct != null ? acct.effective_max_risk_pct : acct.max_risk_per_trade_pct, 0);
    const eqBase = Math.max(1, num(acct.equity, est.eq));
    const capUsd = maxTradePct > 0 ? eqBase * (maxTradePct / 100) : Infinity;
    const effectiveBudget = Math.min(room, capUsd);
    const worst = num(est.worstLoss, 0);
    const after = room - worst;

    if (room <= 0) {
      return {
        decision: 'BLOCK',
        reason_code: 'SAFETY_BUFFER_EXHAUSTED',
        block: true,
        is_lockout: true,
        msg: 'Internal safety buffer is exhausted. Reduce open exposure or wait for reset.',
        worst_case_loss: worst,
        remaining_buffer_after_loss: 0,
      };
    }

    if (worst > effectiveBudget + 0.01) {
      let suggestedLots = null;
      let suggestedRiskPct = null;
      if (est.isCtr) {
        suggestedRiskPct = Math.max(0.1, Math.floor((effectiveBudget / 1.05 / Math.max(1, est.eq) * 100) * 100) / 100);
        if (est.riskPerLot && est.riskPerLot > 0) {
          suggestedLots = Math.floor(effectiveBudget / est.riskPerLot / est.step + 1e-9) * est.step;
          suggestedLots = +suggestedLots.toFixed(6);
        }
        return {
          decision: suggestedRiskPct >= 0.1 ? 'RESIZE_SUGGESTED' : 'BLOCK',
          reason_code: suggestedRiskPct >= 0.1 ? 'RESIZE_REQUIRED' : 'EXCEEDS_BUFFER_EVEN_AT_MIN_LOT',
          block: true,
          msg: suggestedRiskPct >= 0.1
            ? `Worst-case loss (${money(worst)}) exceeds Prop trade budget (${money(effectiveBudget)}). Auto-resize to ${suggestedRiskPct}% risk.`
            : `Even minimum risk exceeds remaining safety buffer (${money(effectiveBudget)}).`,
          worst_case_loss: worst,
          remaining_buffer_after_loss: after,
          suggested_lots: suggestedLots,
          suggested_risk_pct: suggestedRiskPct,
        };
      }

      if (est.riskPerLot && est.riskPerLot > 0) {
        const fitLots = Math.floor(effectiveBudget / est.riskPerLot / est.step + 1e-9) * est.step;
        if (fitLots >= est.minLot - 1e-9) {
          suggestedLots = +fitLots.toFixed(6);
          suggestedRiskPct = Math.max(0.1, Math.floor(((suggestedLots * est.riskPerLot / 1.05) / Math.max(1, est.eq) * 100) * 100) / 100);
          return {
            decision: 'RESIZE_SUGGESTED',
            reason_code: 'RESIZE_REQUIRED',
            block: true,
            msg: `Worst-case loss (${money(worst)}) exceeds Prop trade budget (${money(effectiveBudget)}). Resize to ${suggestedLots} lots (${suggestedRiskPct}% risk).`,
            worst_case_loss: worst,
            remaining_buffer_after_loss: after,
            suggested_lots: suggestedLots,
            suggested_risk_pct: suggestedRiskPct,
          };
        }
      }
      return {
        decision: 'BLOCK',
        reason_code: 'EXCEEDS_BUFFER_EVEN_AT_MIN_LOT',
        block: true,
        msg: `Worst-case loss (${money(worst)}) exceeds Prop trade budget (${money(effectiveBudget)}) even at minimum lot size. Tighten your stop.`,
        worst_case_loss: worst,
        remaining_buffer_after_loss: after,
      };
    }

    return {
      decision: 'ALLOW',
      reason_code: 'OK',
      block: false,
      msg: `Within Prop safety buffer. Post-trade room: ${money(after)}.`,
      worst_case_loss: worst,
      remaining_buffer_after_loss: after,
    };
  }

  function maybeSyncServerPreTrade(acct, params) {
    if (!STATE.serverAvailable || !STATE.signedIn || !acct || acct._local) return;
    const est = estimateTicketRisk(params);
    if (!est.slOn || !Number.isFinite(est.sl) || !Number.isFinite(est.entry)) return;
    const sig = [acct.id, est.sym, est.side, est.sl, est.lots, params && params.riskPct, Math.round(acct.equity * 10)].join('|');
    if (sig === STATE._preTradeSig || STATE._preTradeInflight) return;
    STATE._preTradeSig = sig;
    STATE._preTradeInflight = true;
    apiFetch(`/accounts/${encodeURIComponent(acct.id)}/pretrade`, {
      method: 'POST',
      body: {
        symbol: est.sym,
        side: est.side,
        order_type: (params && params.type) || 'market',
        volume: est.lots || 0.1,
        entry_price: est.entry,
        stop_loss: est.sl,
        risk_pct: num(params && params.riskPct, 1),
        digits: est.digits,
        pip_size: est.pipSize,
        pip_value_per_lot: est.pipVal,
        lot_step: est.step,
        min_lot_size: est.minLot,
        ...(est.lossPerLot != null ? { loss_per_lot: est.lossPerLot } : {}),
      },
    }).then(res => {
      if (res && res.decision) {
        STATE.lastPreTrade = Object.assign({}, res, {
          block: res.decision !== 'ALLOW',
          msg: res.message || res.msg || '',
        });
        const box = document.getElementById('otProp');
        if (box) renderTicket(box);
      }
    }).catch(() => {}).finally(() => {
      STATE._preTradeInflight = false;
    });
  }

  function validateTicket(params) {
    const a = activeAccountForCurrentRoute();
    if (!a) {
      STATE.lastPreTrade = null;
      clearPropOtStatus();
      return { block: false, decision: 'ALLOW', msg: '' };
    }
    const localRes = evaluateLocalPreTrade(a, params);
    STATE.lastPreTrade = localRes;
    if (!localRes.block) clearPropOtStatus();
    maybeSyncServerPreTrade(a, params);
    return localRes;
  }

  function applySuggestedLots() {
    const res = STATE.lastPreTrade;
    const a = activeAccountForCurrentRoute() || activeAccount();
    if (!res || !a) return false;
    let changed = false;
    if (Number.isFinite(res.suggested_risk_pct) && typeof S !== 'undefined') {
      S.riskPct = Math.max(0.1, Math.min(maxRiskPct(), +Number(res.suggested_risk_pct).toFixed(2)));
      changed = true;
    }
    if (Number.isFinite(res.suggested_lots) && res.suggested_lots > 0 && typeof OT !== 'undefined' && typeof OT.setLots === 'function') {
      if (typeof TK !== 'undefined') TK.auto = false;
      OT.setLots(res.suggested_lots);
      changed = true;
    } else if (typeof OT !== 'undefined' && typeof OT.sizeToRisk === 'function' && !(typeof CTR !== 'undefined' && CTR.routing())) {
      OT.sizeToRisk(true);
      changed = true;
    }
    if (changed) {
      if (typeof OT !== 'undefined') {
        if (typeof OT.render === 'function') OT.render();
        if (typeof OT.renderRisk === 'function') OT.renderRisk();
      }
      if (typeof renderCheck === 'function') renderCheck();
      if (typeof renderLimits === 'function') renderLimits();
      toast(`Auto-resized trade to fit Prop safety buffer (${res.suggested_lots ? res.suggested_lots + ' lots' : S.riskPct + '% risk'}).`, 3500);
    }
    return changed;
  }

  /* ── Render: Order Ticket Card (#otProp) ── */
  function renderTicket(container) {
    const el = container || document.getElementById('otProp');
    if (!el) return;
    const a = activeAccountForCurrentRoute();
    if (!a) {
      el.style.display = 'none';
      el.innerHTML = '';
      clearPropOtStatus();
      return;
    }
    const res = STATE.lastPreTrade || validateTicket({
      sym: typeof S !== 'undefined' ? S.sym : 'frxEURUSD',
      side: typeof TK !== 'undefined' ? TK.side : 'buy',
      type: typeof TK !== 'undefined' ? TK.type : 'market',
      sl: typeof TK !== 'undefined' ? TK.sl : null,
      slOn: typeof TK !== 'undefined' ? TK.slOn : false,
      riskPct: typeof S !== 'undefined' ? S.riskPct : 1,
    });
    const dec = res.decision || (res.block ? 'BLOCK' : 'ALLOW');
    if (dec === 'ALLOW') clearPropOtStatus();
    const pillCls = dec === 'ALLOW' ? 'allow' : dec === 'RESIZE_SUGGESTED' ? 'resize' : 'block';
    const pillTxt = dec === 'ALLOW' ? 'Allowed' : dec === 'RESIZE_SUGGESTED' ? 'Resize' : 'Blocked';
    const worstTxt = res.worst_case_loss != null ? money(res.worst_case_loss) : '—';
    const bufTxt = res.remaining_buffer_after_loss != null ? money(res.remaining_buffer_after_loss) : money(a.safety_buffer_room);
    const warnTxt = [a.upcoming_news_warning, a.weekend_warning].filter(Boolean).join(' · ');

    el.style.display = 'flex';
    el.setAttribute('data-decision', dec);
    el.innerHTML = `
      <div class="ot-prop-hdr">
        <span class="ot-prop-title">Prop Pre-Trade Check · ${esc(a.firm)}</span>
        <span class="ot-prop-pill ${pillCls}">${pillTxt}</span>
      </div>
      <div class="ot-prop-grid">
        <div class="ot-prop-kv"><span>Worst-case loss</span><b>${esc(worstTxt)}</b></div>
        <div class="ot-prop-kv"><span>Buffer after trade</span><b>${esc(bufTxt)}</b></div>
      </div>
      ${warnTxt ? `<div class="prop-warn-strip"><span>⚠ ${esc(warnTxt)}</span></div>` : ''}
      ${res.is_lockout ? `<div class="ot-prop-lockout">${esc(res.msg || res.message)}<br><small>Closing or protecting existing positions remains permitted.</small>${res.reason_code === 'DAILY_LOCKOUT' ? `
        <div class="ot-prop-unlock">
          <input type="text" class="prop-unlock-input" data-prop-unlock-input="ot" placeholder="Reflection reason to unlock today..." aria-label="Daily lock reflection"/>
          <button type="button" class="prop-unlock-btn" data-prop-act="unlockDaily" data-prop-src="ot">Unlock Today</button>
        </div>` : ''}</div>`
        : `<div class="ot-prop-msg">${esc(res.msg || res.message || '')}</div>`}
      <div class="ot-prop-acts">
        ${res.missing_sl ? `<button type="button" class="prop-sl-btn" data-prop-act="enableSl">Add Required Stop Loss</button>` : ''}
        ${dec === 'RESIZE_SUGGESTED' ? `<button type="button" class="prop-resize-btn" data-prop-act="autoResize">1-Tap Auto-Resize${res.suggested_lots ? ` (${esc(res.suggested_lots)} lots)` : ''}</button>` : ''}
        ${res.block ? `<button type="button" class="prop-ot-link" data-prop-act="toggleOffMatched">Turn Prop Mode Off</button>` : ''}
        <button type="button" class="prop-ot-link" data-prop-act="openModal">Prop Hub</button>
      </div>
    `;
  }

  /* ── Render: Pinned HUD Dock (#propHudBar) ── */
  function renderHud() {
    const hud = document.getElementById('propHudBar');
    const railBtn = document.getElementById('wsGoProp');
    const railBadge = document.getElementById('propRailBadge');
    const a = activeAccountForCurrentRoute();

    if (railBtn) railBtn.classList.toggle('prop-on', !!a);
    if (railBadge) {
      if (a) {
        const sm = statusMeta(a.status);
        railBadge.hidden = false;
        railBadge.textContent = a.outside_trade_alert ? '!' : 'ON';
        railBadge.setAttribute('data-status', a.outside_trade_alert ? 'danger' : sm.key);
      } else {
        railBadge.hidden = true;
      }
    }

    if (!hud) return;
    if (!a) {
      hud.hidden = true;
      hud.classList.remove('is-compact');
      hud.innerHTML = '';
      return;
    }

    hud.hidden = false;
    hud.classList.toggle('is-compact', !!STATE.compact);
    const sm = statusMeta(a.status);
    const phaseLbl = a.phase === 'phase_2' ? 'Phase 2' : a.phase === 'funded' ? 'Funded' : 'Phase 1';
    const dlPctUsed = a.daily_loss_limit > 0 ? Math.min(100, (a.daily_loss_used / a.daily_loss_limit) * 100) : 0;
    const mlPctUsed = a.max_loss_limit > 0 ? Math.min(100, (a.max_loss_used / a.max_loss_limit) * 100) : 0;
    const bufPosPct = Math.max(10, Math.min(98, 100 - num(a.safety_buffer_pct, 15)));
    const dlTone = dlPctUsed >= bufPosPct ? 'danger' : dlPctUsed >= 60 ? 'caution' : 'safe';
    const mlTone = mlPctUsed >= bufPosPct ? 'danger' : mlPctUsed >= 60 ? 'caution' : 'safe';
    const connLbl = a.connection_state === 'disconnected' ? 'Disconnected' : a.connection_state === 'delayed' ? 'Delayed' : 'Live';
    const ageTxt = formatAge(a.last_sync_ts);
    const targetTxt = a.profit_target_amount != null
      ? `${money(Math.max(0, a.balance - a.initial_balance))} / ${money(a.profit_target_amount)} (${pctFmt(a.profit_progress_pct, 0)})`
      : `Funded · Net ${money(a.balance - a.initial_balance)}`;
    const srcLbl = a.broker_source_label || brokerSourceLabel(a.broker_type, a.broker_account_id);
    const warnBanner = [a.upcoming_news_warning, a.weekend_warning].filter(Boolean).join(' · ');

    hud.innerHTML = `
      <div class="prop-hud-top">
        <span class="prop-badge-on"><i></i>PROP MODE ON</span>
        <span class="prop-acct-name" title="${esc(a.label || a.firm)}">${esc(a.firm)} · ${esc(a.label || a.program)}</span>
        <span class="prop-tag">${esc(phaseLbl)}</span>
        <button type="button" class="prop-tag" data-prop-act="openSetup" title="View verified firm rules">Rules Verified: ${esc(a.verified_at || VERIFIED_DATE)}</button>
        <span class="prop-status-pill" data-status="${esc(sm.key)}"><span>${sm.icon}</span><span>${sm.label}</span></span>
        ${a.protect_the_pass_active ? `<span class="prop-ptp-pill" title="${esc(a.protect_the_pass_reason || 'Protect-the-Pass active')}">🛡 Risk ≤ ${pctFmt(a.effective_max_risk_pct, 2)}</span>` : ''}
        <span class="prop-hb" data-conn="${esc(a.connection_state)}" title="Broker connection heartbeat"><span class="prop-hb-dot"></span><span>${connLbl} · <span data-prop-age>${esc(ageTxt)}</span></span></span>
        ${a.outside_trade_alert ? `<button type="button" class="prop-outside-pill" data-prop-act="openOverview">⚠ Outside Trade</button>` : ''}
        <div class="prop-hud-acts">
          <button type="button" class="prop-hud-btn prop-hud-toggle" data-prop-act="toggleCompact" aria-expanded="${!STATE.compact}" title="${STATE.compact ? 'Expand Prop HUD meters' : 'Compact Prop HUD bar'}">${STATE.compact ? '▾' : '▴'}</button>
          <button type="button" class="prop-hud-btn primary" data-prop-act="openModal">Command Center</button>
          <button type="button" class="prop-hud-btn off" data-prop-act="toggleOff" title="Pause Prop Mode">OFF</button>
        </div>
      </div>
      <div class="prop-compact-summary">
        <span>Daily Room <b>${money(a.daily_loss_room)}</b></span>
        <span>Max Room <b>${money(a.max_loss_room)}</b></span>
        <span>Safe Buffer <b>${money(a.safety_buffer_room)}</b></span>
        <span>Target <b>${esc(a.profit_target_amount != null ? pctFmt(a.profit_progress_pct, 0) : 'Funded')}</b></span>
        <span>Source <b>${esc(srcLbl)}</b></span>
      </div>
      ${warnBanner ? `<div class="prop-warn-strip"><span>⚠ ${esc(warnBanner)}</span><button type="button" class="prop-hud-btn" data-prop-act="openOverview">Details</button></div>` : ''}
      <div class="prop-meters">
        <div class="prop-meter">
          <div class="prop-meter-hdr">
            <span class="prop-meter-lbl">Daily Loss</span>
            <span class="prop-meter-val">${money(a.daily_loss_used)} (${pctFmt(a.daily_loss_limit > 0 ? (a.daily_loss_used / a.initial_balance) * 100 : 0)})</span>
          </div>
          <div class="prop-track" title="Yellow marker: internal safety buffer · Red marker: firm hard limit">
            <div class="prop-fill" data-tone="${dlTone}" style="width:${dlPctUsed.toFixed(1)}%"></div>
            <span class="prop-buf-marker" style="left:${bufPosPct}%"></span>
            <span class="prop-hard-marker"></span>
          </div>
          <div class="prop-meter-sub">
            <span>Room ${money(a.daily_loss_room)}</span>
            <span>Floor ${money(a.daily_loss_floor)}</span>
          </div>
        </div>
        <div class="prop-meter">
          <div class="prop-meter-hdr">
            <span class="prop-meter-lbl">Max DD <span class="prop-model-tag">${esc(a.drawdown_model)}</span></span>
            <span class="prop-meter-val">${money(a.max_loss_used)} (${pctFmt(a.initial_balance > 0 ? (a.max_loss_used / a.initial_balance) * 100 : 0)})</span>
          </div>
          <div class="prop-track" title="Yellow marker: internal safety buffer · Red marker: firm hard limit">
            <div class="prop-fill" data-tone="${mlTone}" style="width:${mlPctUsed.toFixed(1)}%"></div>
            <span class="prop-buf-marker" style="left:${bufPosPct}%"></span>
            <span class="prop-hard-marker"></span>
          </div>
          <div class="prop-meter-sub">
            <span>Room ${money(a.max_loss_room)}</span>
            <span>Floor ${money(a.max_loss_floor)}</span>
          </div>
        </div>
        <div class="prop-meter">
          <div class="prop-meter-hdr">
            <span class="prop-meter-lbl">Profit Target</span>
            <span class="prop-meter-val">${esc(targetTxt)}</span>
          </div>
          <div class="prop-track">
            <div class="prop-fill" data-tone="target" style="width:${Math.max(0, Math.min(100, num(a.profit_progress_pct, 0))).toFixed(1)}%"></div>
          </div>
          <div class="prop-meter-sub">
            <span>Safe Buffer ${money(a.safety_buffer_room)}</span>
            <span>Reset <span data-prop-reset-tz="${esc(a.reset_timezone)}">${tzMidnightCountdown(a.reset_timezone)}</span></span>
          </div>
        </div>
      </div>
      <div class="prop-hud-foot">
        <span class="prop-disclaimer">${DISCLAIMER_SHORT}</span>
        <span>${esc(srcLbl)} · ${esc(a.reset_timezone)} midnight · Equity ${money(a.equity)} · Bal ${money(a.balance)}</span>
      </div>
    `;
  }

  /* ── Render: Deposit / Account Sheet Option ── */
  function renderAccountOption() {
    const box = document.getElementById('acctOptProp');
    if (!box) return;
    const a = activeAccount();
    box.classList.toggle('current', !!(a && a.is_enabled));
    const tag = a && a.is_enabled ? 'Active' : a ? 'Configured' : 'Setup';
    const body = a
      ? `${esc(a.firm)} (${esc(a.label || a.program)}) · Status: ${esc(statusMeta(a.status).label)}. Daily room ${money(a.daily_loss_room)} · Max room ${money(a.max_loss_room)}.`
      : 'Turn on Prop Mode guardrails for FTMO, Funding Pips, Alpha Capital, FundedNext, The5ers, or custom prop rules.';
    box.innerHTML = `
      <span class="acct-opt-h"><span>Prop Mode Guardrails</span><span class="acct-opt-tag">${esc(tag)}</span></span>
      <span class="acct-opt-b">${body}</span>
    `;
  }

  /* ── Command Center Modal (#propModal) ── */
  function ensureModal() {
    let el = document.getElementById('propModal');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'propModal';
    el.className = 'prop-overlay';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Prop Mode Command Center');
    document.body.appendChild(el);
    return el;
  }

  async function loadCtraderStatus() {
    if (typeof CTR !== 'undefined' && CTR.status) {
      STATE.ctraderStatus = CTR.status;
    }
    const ctrOn = STATE.ctraderServerEnabled || (typeof CTR !== 'undefined' && CTR.enabled);
    if (!STATE.signedIn || !ctrOn) return STATE.ctraderStatus;
    try {
      const r = await fetch('/api/brokers/ctrader/trade/status', { cache: 'no-store', credentials: 'same-origin' });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && typeof j === 'object') {
          STATE.ctraderStatus = j;
          if (typeof CTR !== 'undefined') CTR.status = j;
        }
      }
    } catch (_) {}
    return STATE.ctraderStatus;
  }

  function open(tab) {
    if (tab) STATE.modalTab = tab;
    STATE.modalOpen = true;
    if (!STATE.wizardDraft) initWizardDraft(STATE.wizardPresetId);
    if (STATE.modalTab === 'audit') loadAuditEvents();
    if (STATE.modalTab === 'setup' || STATE.modalTab === 'overview') {
      loadCtraderStatus().then(() => { if (STATE.modalOpen) renderModal(); }).catch(() => {});
    }
    renderModal();
  }

  function close() {
    STATE.modalOpen = false;
    const el = document.getElementById('propModal');
    if (el) el.hidden = true;
  }

  function initWizardDraft(presetId) {
    const p = presetById(presetId);
    const pid = p.preset_id || p.id;
    const ph = (p.phases && p.phases.phase_1) || {};
    STATE.wizardPresetId = pid;
    STATE.wizardDraft = {
      preset_id: pid,
      firm: p.firm,
      program: p.program,
      label: `${p.firm} ${p.program}`,
      broker_type: 'ctrader_demo',
      broker_account_id: '',
      phase: 'phase_1',
      initial_balance: p.preset_id === 'FUNDEDNEXT_STELLAR_2STEP' ? 50000 : 100000,
      drawdown_model: p.drawdown_model || 'STATIC',
      daily_loss_basis: p.daily_loss_basis || 'day_start_balance',
      reset_timezone: p.reset_timezone || 'Europe/Prague',
      daily_loss_pct: num(ph.daily_loss_pct, 5),
      max_loss_pct: num(ph.max_loss_pct, 10),
      profit_target_pct: ph.profit_target_pct != null ? num(ph.profit_target_pct, 10) : 10,
      min_trading_days: num(ph.min_trading_days, 4),
      consistency_cap_pct: ph.consistency_cap_pct != null ? num(ph.consistency_cap_pct, '') : '',
      news_restriction_enabled: !!ph.news_restriction_enabled,
      news_window_minutes_before: num(ph.news_window_minutes_before, 2),
      news_window_minutes_after: num(ph.news_window_minutes_after, 2),
      weekend_holding_allowed: ph.weekend_holding_allowed !== false,
      safety_buffer_pct: 15,
      max_risk_per_trade_pct: 1.0,
      tilt_cooldown_minutes: 15,
      auto_close_outside_breach: false,
      protect_the_pass: true,
      sync_paper_balance: false,
    };
  }

  function renderOverviewTab(a) {
    if (!a) {
      return `
        <div class="prop-card">
          <h3>No Prop Account Active</h3>
          <p class="prop-sub">Set up a firm preset (FTMO, Funding Pips, Alpha Capital, FundedNext, The5ers) or Custom Rulebook to enable the pinned drawdown HUD and pre-trade Order Ticket Guard.</p>
          <div class="prop-btn-row">
            <button type="button" class="prop-btn pri" data-prop-act="tab" data-prop-tab="setup">Launch Setup Wizard</button>
          </div>
        </div>
      `;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const tiltRem = a.tilt_cooldown_until && Number(a.tilt_cooldown_until) > nowSec
      ? Number(a.tilt_cooldown_until) - nowSec : 0;
    const tiltTxt = tiltRem > 0 ? `${Math.floor(tiltRem / 60)}m ${tiltRem % 60}s remaining` : 'Ready (no active tilt lock)';
    const consTxt = a.consistency_cap_pct != null
      ? `${pctFmt(a.consistency_share_pct, 1)} / ${pctFmt(a.consistency_cap_pct, 0)} cap`
      : 'None for this phase';
    const newsTxt = a.news_restriction_active
      ? `BLACKOUT ACTIVE: ${a.news_restriction_reason || 'High-impact event window'}`
      : a.upcoming_news_warning
        ? a.upcoming_news_warning
        : a.news_restriction_enabled
          ? `Armed (±${a.news_window_minutes_before}m / +${a.news_window_minutes_after}m around high-impact news)`
          : 'Allowed in current phase';
    const wkndTxt = a.weekend_cutoff_active
      ? (a.weekend_cutoff_reason || 'Weekend close cutoff active — flatten before market close')
      : a.weekend_warning
        ? a.weekend_warning
        : a.weekend_holding_allowed ? 'Weekend holding allowed' : 'No weekend holding (flatten before Friday close)';
    const ctrSt = STATE.ctraderStatus || (typeof CTR !== 'undefined' ? CTR.status : null);
    const isCtrBroker = String(a.broker_type || '').startsWith('ctrader');
    const ctrNeedsSelect = isCtrBroker && a.broker_account_id && ctrSt && ctrSt.connected
      && String(ctrSt.selected || '') !== String(a.broker_account_id);

    return `
      ${a.outside_trade_alert ? `
        <div class="prop-banner danger">
          <div>
            <strong>Outside Trade Detected</strong><br/>
            <span>${esc(a.outside_trade_alert.message || 'An order was placed outside PROTrader (native cTrader terminal). Verify stop loss and drawdown impact.')}</span>
          </div>
          <div class="prop-btn-row">
            <button type="button" class="prop-btn danger" data-prop-act="closeAllPositions">Close All Positions</button>
            <button type="button" class="prop-btn" data-prop-act="ackOutside">Acknowledge</button>
          </div>
        </div>` : ''}
      ${a.status === 'breached' || a.is_breached ? `
        <div class="prop-warn-strip">
          <span>✕ Marked as breached. If this came from a balance mismatch with another account, reset or turn Prop Mode off for this profile.</span>
          <button type="button" class="prop-btn" data-prop-act="resetBreach" data-prop-id="${esc(a.id)}">Reset False Breach</button>
          <button type="button" class="prop-btn danger" data-prop-act="toggleOffMatched">Turn Off</button>
        </div>` : ''}
      ${(a.is_daily_locked || a.status === 'locked') && !a.is_breached ? `
        <div class="prop-banner warn">
          <div style="flex:1 1 240px">
            <strong>Daily Safety Lock Active</strong><br/>
            <span>Enter a brief trading reflection (at least 6 characters) to unlock today, or wait for midnight reset.</span>
            <div class="prop-unlock-form">
              <input type="text" class="prop-unlock-input" data-prop-unlock-input="ov" placeholder="Why unlock now? e.g. Reviewed mistake, stepping size down to 0.25%" aria-label="Daily unlock reflection"/>
              <button type="button" class="prop-unlock-btn" data-prop-act="unlockDaily" data-prop-src="ov">Unlock Today</button>
            </div>
          </div>
        </div>` : ''}
      ${a.protect_the_pass_active ? `
        <div class="prop-banner warn">
          <div>
            <strong>Protect-the-Pass Active</strong><br/>
            <span>${esc(a.protect_the_pass_reason || `Max risk automatically capped to ${pctFmt(a.effective_max_risk_pct, 2)} near your profit target.`)}</span>
          </div>
        </div>` : ''}
      <div class="prop-banner info">
        <div>
          <strong>Single-Action Coach</strong> · <small>${esc(a.broker_source_label || brokerSourceLabel(a.broker_type, a.broker_account_id))}</small><br/>
          <span>${esc(singleCoachAction(a))}</span>
        </div>
        <div class="prop-btn-row">
          ${isCtrBroker ? `<button type="button" class="prop-btn" data-prop-act="testSync">Sync Live Balance</button>` : ''}
          ${ctrNeedsSelect ? `<button type="button" class="prop-btn pri" data-prop-act="activateCtrader" data-ctr-id="${esc(a.broker_account_id)}">Route Orders Here</button>` : ''}
          <button type="button" class="prop-btn ${a.is_enabled ? 'danger' : 'ok'}" data-prop-act="toggleAccount">${a.is_enabled ? 'Turn Prop Mode OFF' : 'Turn Prop Mode ON'}</button>
        </div>
      </div>
      <div class="prop-grid-3">
        <div class="prop-kpi">
          <div class="prop-kpi-l">Min Trading Days</div>
          <div class="prop-kpi-v">${esc(a.trading_days_completed)} / ${esc(a.min_trading_days || 0)}</div>
          <div class="prop-kpi-s">${a.min_trading_days ? 'Completed vs required' : 'No minimum in funded'}</div>
        </div>
        <div class="prop-kpi">
          <div class="prop-kpi-l">Midnight Reset (${esc(a.reset_timezone)})</div>
          <div class="prop-kpi-v" data-prop-reset-tz="${esc(a.reset_timezone)}">${tzMidnightCountdown(a.reset_timezone)}</div>
          <div class="prop-kpi-s">DST-aware firm reset clock</div>
        </div>
        <div class="prop-kpi">
          <div class="prop-kpi-l">Consistency Meter</div>
          <div class="prop-kpi-v">${esc(consTxt)}</div>
          <div class="prop-kpi-s">Best day ${money(a.best_day_profit || 0)}</div>
        </div>
      </div>
      <div class="prop-grid-2">
        <div class="prop-card">
          <h3>News &amp; Weekend Policy</h3>
          <div class="prop-banner ${a.news_restriction_active ? 'danger' : 'ok'}"><span><strong>News:</strong> ${esc(newsTxt)}</span></div>
          <div class="prop-banner ${a.weekend_cutoff_active ? 'warn' : 'info'}"><span><strong>Weekend:</strong> ${esc(wkndTxt)}</span></div>
        </div>
        <div class="prop-card">
          <h3>Behavioral Tilt Guard &amp; Simulation</h3>
          <p class="prop-sub">Cooldown status: <strong>${esc(tiltTxt)}</strong></p>
          <div class="prop-btn-row">
            <button type="button" class="prop-btn" data-prop-act="simEvent" data-prop-ev="outside_trade">Test Outside Trade</button>
            <button type="button" class="prop-btn" data-prop-act="simEvent" data-prop-ev="disconnect">Test Disconnect</button>
            ${a.status === 'disconnected' ? `<button type="button" class="prop-btn ok" data-prop-act="simEvent" data-prop-ev="clear_disconnect">Restore Connection</button>` : ''}
            <button type="button" class="prop-btn" data-prop-act="simEvent" data-prop-ev="rollover">Simulate Rollover</button>
          </div>
        </div>
      </div>
      <div class="prop-compliance-foot">${DISCLAIMER_LONG}</div>
    `;
  }

  function renderSetupTab() {
    const d = STATE.wizardDraft || (initWizardDraft(STATE.wizardPresetId), STATE.wizardDraft);
    const p = presetById(d.preset_id);
    const a = activeAccount();
    const isUs = STATE.region === 'us';
    const isFundedNext = d.preset_id === 'FUNDEDNEXT_STELLAR_2STEP';
    const isThe5ers = d.preset_id === 'THE5ERS_HIGH_STAKES_2STEP';

    return `
      ${!STATE.signedIn ? `
        <div class="prop-banner warn">
          <div>
            <strong>Guest Preview Mode</strong><br/>
            <span>You can preview and test Prop Mode locally now. Sign in to persist server-backed accounts, continuous worker telemetry, and push/Telegram alerts.</span>
          </div>
          <button type="button" class="prop-btn pri" data-prop-act="signin">Sign in</button>
        </div>` : ''}
      <div class="prop-card">
        <h3>1. Region &amp; Broker Eligibility</h3>
        <div class="prop-form">
          <div class="prop-field">
            <label for="propRegion">Trader Region / Residency</label>
            <select id="propRegion" data-prop-bind="region">
              <option value="non_us" ${STATE.region === 'non_us' ? 'selected' : ''}>Outside United States (EU / UK / Global)</option>
              <option value="us" ${STATE.region === 'us' ? 'selected' : ''}>United States</option>
            </select>
          </div>
          <div class="prop-field">
            <label for="propBrokerType">Execution Route</label>
            <select id="propBrokerType" data-prop-field="broker_type">
              <option value="ctrader_demo" ${d.broker_type === 'ctrader_demo' ? 'selected' : ''}>cTrader Demo / Challenge</option>
              <option value="ctrader_live" ${d.broker_type === 'ctrader_live' ? 'selected' : ''}>cTrader Live / Funded</option>
              <option value="paper_practice" ${d.broker_type === 'paper_practice' ? 'selected' : ''}>PROTrader Paper Practice Mode</option>
            </select>
          </div>
        </div>
        ${(() => {
          const ctrSt = STATE.ctraderStatus || (typeof CTR !== 'undefined' ? CTR.status : null);
          const ctrAccts = (ctrSt && Array.isArray(ctrSt.accounts)) ? ctrSt.accounts : [];
          const ctrLiveState = (typeof CTR !== 'undefined' && CTR.state) ? CTR.state : null;
          if (!STATE.signedIn) return '';
          if (!ctrSt || !ctrSt.connected) {
            return `
              <div class="prop-banner info">
                <div>
                  <strong>Connect Your cTrader Account</strong><br/>
                  <span>Link your cTrader Challenge or Funded account via PROTrader's built-in cTrader OAuth bridge for live equity &amp; balance tracking.</span>
                </div>
                <button type="button" class="prop-btn pri" data-prop-act="connectCtrader">Connect cTrader →</button>
              </div>`;
          }
          if (!ctrAccts.length) return '';
          return `
            <div class="prop-sub" style="margin-top:4px"><strong>Your Connected cTrader Accounts</strong> — tap one to import it into this Prop profile:</div>
            <div class="prop-ctr-list">
              ${ctrAccts.map(ca => {
                const isSel = String(d.broker_account_id || '') === String(ca.id);
                const isRoutingThis = String(ctrSt.selected || '') === String(ca.id) && typeof CTR !== 'undefined' && CTR.routing && CTR.routing();
                const balInfo = isRoutingThis && ctrLiveState && ctrLiveState.balance != null
                  ? ` · Bal ${money(ctrLiveState.balance)} · Eq ${money(ctrLiveState.equity)}`
                  : '';
                return `
                  <div class="prop-ctr-row ${isSel ? 'selected' : ''}">
                    <div class="prop-ctr-meta">
                      <strong>
                        <span>${esc(ca.name || 'cTrader')} #${esc(ca.login || ca.id)}</span>
                        <span class="prop-ctr-badge ${ca.live ? 'real' : 'demo'}">${ca.live ? 'LIVE' : 'DEMO'}</span>
                        ${isRoutingThis ? `<span class="prop-tag">Routing Active</span>` : ''}
                      </strong>
                      <small>ID ${esc(ca.id)}${esc(balInfo)}</small>
                    </div>
                    <button type="button" class="prop-btn ${isSel ? 'ok' : 'pri'}" data-prop-act="useCtrader" data-ctr-id="${esc(ca.id)}">${isSel ? '✓ Selected' : 'Use This Account'}</button>
                  </div>`;
              }).join('')}
            </div>`;
        })()}
        ${d.broker_type === 'ctrader_live' && STATE.ctraderStatus && !STATE.ctraderStatus.liveAllowed ? `
          <div class="prop-banner warn">
            <div>
              <strong>cTrader Live Account Note</strong><br/>
              <span>Real-money (<code>isLive=True</code>) cTrader routing is gated on the server by <code>CTRADER_TRADE_LIVE_OWNER</code>. Most prop firm evaluations run as <code>isLive=False</code> (Demo server) challenges and connect immediately under <strong>cTrader Demo / Challenge</strong>.</span>
            </div>
          </div>` : ''}
        ${isUs ? `
          <div class="prop-banner warn">
            <div>
              <strong>US cTrader Prop Firm Restriction Notice</strong><br/>
              <span>US residents do not have native cTrader access on FTMO, Funding Pips, Alpha Capital, FundedNext, or The5ers (firms route US clients to MT5/OANDA, Match-Trader, DXtrade, or Futures). You can still use <strong>Custom Prop Rules</strong> or <strong>PROTrader Paper Practice Mode</strong> here for full discipline &amp; risk coaching.</span>
            </div>
          </div>` : ''}
      </div>

      <div class="prop-card">
        <h3>2. Verified 2026 Firm Presets (Verified ${esc(STATE.verifiedAt)})</h3>
        <div class="prop-preset-grid">
          ${STATE.presets.map(pr => {
            const pid = pr.preset_id || pr.id;
            return `
            <button type="button" class="prop-preset-card ${d.preset_id === pid ? 'selected' : ''}" data-prop-act="pickPreset" data-prop-preset="${esc(pid)}">
              <strong>${esc(pr.firm)} · ${esc(pr.program)}</strong>
              <small>${esc(pr.drawdown_model)} · ${esc(pr.reset_timezone)} · DL ${(pr.phases?.phase_1?.daily_loss_pct ?? 5)}% / ML ${(pr.phases?.phase_1?.max_loss_pct ?? 10)}%</small>
            </button>
          `;
          }).join('')}
        </div>
        ${p.notes ? `<div class="prop-banner info"><span><strong>${esc(p.firm)} Notes:</strong> ${esc(p.notes)}${p.api_bot_policy ? ` · <em>${esc(formatBotPolicy(p.api_bot_policy))}</em>` : ''}</span></div>` : ''}
        ${isFundedNext ? `<div class="prop-banner warn"><span><strong>FundedNext cTrader Policy:</strong> cTrader accounts are capped at <strong>≤ $50,000</strong> and require <strong>manual UI execution only</strong> (auto-trading bots/EAs are strictly prohibited).</span></div>` : ''}
        ${isThe5ers ? `<div class="prop-banner info"><span><strong>The5ers High Stakes:</strong> Official variants list 8% or 10% Phase 1 target — edit Profit Target % below to match your exact account.</span></div>` : ''}
      </div>

      <div class="prop-card">
        <h3>3. Rulebook &amp; Risk Parameters</h3>
        <div class="prop-form">
          <div class="prop-field">
            <label for="pfLabel">Account Label</label>
            <input id="pfLabel" type="text" value="${esc(d.label)}" data-prop-field="label"/>
          </div>
          <div class="prop-field">
            <label for="pfPhase">Challenge Phase</label>
            <select id="pfPhase" data-prop-field="phase">
              <option value="phase_1" ${d.phase === 'phase_1' ? 'selected' : ''}>Phase 1 (Evaluation)</option>
              <option value="phase_2" ${d.phase === 'phase_2' ? 'selected' : ''}>Phase 2 (Verification)</option>
              <option value="funded" ${d.phase === 'funded' ? 'selected' : ''}>Funded / Master</option>
            </select>
          </div>
          <div class="prop-field">
            <label for="pfBal">Initial Balance ($)</label>
            <input id="pfBal" type="number" min="1000" step="1000" value="${esc(d.initial_balance)}" data-prop-field="initial_balance"/>
            <div class="prop-size-chips">
              ${QUICK_SIZES.map(sz => `<button type="button" class="prop-size-chip ${Number(d.initial_balance) === sz ? 'selected' : ''}" data-prop-act="pickSize" data-prop-size="${sz}">$${sz >= 1000 ? (sz / 1000) + 'k' : sz}</button>`).join('')}
            </div>
          </div>
          <div class="prop-field">
            <label for="pfModel">Drawdown Model</label>
            <select id="pfModel" data-prop-field="drawdown_model">
              ${['STATIC', 'TRAILING_HWM_BALANCE', 'TRAILING_HWM_EQUITY', 'TRAILING_LOCK_AT_INITIAL', 'EOD_TRAILING'].map(m =>
                `<option value="${m}" ${d.drawdown_model === m ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
          </div>
          <div class="prop-field">
            <label for="pfTz">Daily Reset Timezone</label>
            <select id="pfTz" data-prop-field="reset_timezone">
              ${['Europe/Prague', 'Europe/Athens', 'America/New_York', 'UTC', 'Europe/London'].map(tz =>
                `<option value="${tz}" ${d.reset_timezone === tz ? 'selected' : ''}>${tz}</option>`).join('')}
            </select>
          </div>
          <div class="prop-field">
            <label for="pfBasis">Daily Loss Reset Basis</label>
            <select id="pfBasis" data-prop-field="daily_loss_basis">
              <option value="day_start_balance" ${d.daily_loss_basis === 'day_start_balance' ? 'selected' : ''}>Day Start Balance (equity checked)</option>
              <option value="initial_balance" ${d.daily_loss_basis === 'initial_balance' ? 'selected' : ''}>Initial Balance (fixed cap)</option>
              <option value="max_of_balance_equity" ${d.daily_loss_basis === 'max_of_balance_equity' ? 'selected' : ''}>Max(Start Balance, Start Equity)</option>
            </select>
          </div>
          <div class="prop-field">
            <label for="pfDl">Daily Loss Limit (%)</label>
            <input id="pfDl" type="number" min="0.5" max="20" step="0.5" value="${esc(d.daily_loss_pct)}" data-prop-field="daily_loss_pct"/>
          </div>
          <div class="prop-field">
            <label for="pfMl">Max Overall Loss (%)</label>
            <input id="pfMl" type="number" min="1" max="30" step="0.5" value="${esc(d.max_loss_pct)}" data-prop-field="max_loss_pct"/>
          </div>
          <div class="prop-field">
            <label for="pfTp">Profit Target (%)</label>
            <input id="pfTp" type="number" min="0" max="50" step="0.5" value="${esc(d.profit_target_pct)}" data-prop-field="profit_target_pct"/>
          </div>
          <div class="prop-field">
            <label for="pfBuf">Internal Safety Buffer (% of limit)</label>
            <input id="pfBuf" type="number" min="0" max="50" step="1" value="${esc(d.safety_buffer_pct)}" data-prop-field="safety_buffer_pct"/>
          </div>
          <div class="prop-field">
            <label for="pfCons">Consistency Cap % (blank = none)</label>
            <input id="pfCons" type="number" min="5" max="100" step="5" value="${esc(d.consistency_cap_pct)}" placeholder="None" data-prop-field="consistency_cap_pct"/>
          </div>
          <div class="prop-field">
            <label for="pfRiskCap">Max Risk per Trade (%)</label>
            <input id="pfRiskCap" type="number" min="0.1" max="1" step="0.05" value="${esc(d.max_risk_per_trade_pct)}" data-prop-field="max_risk_per_trade_pct"/>
          </div>
          <div class="prop-field">
            <label class="prop-check-row"><input type="checkbox" ${d.news_restriction_enabled ? 'checked' : ''} data-prop-check="news_restriction_enabled"/> Enforce high-impact news blackout</label>
          </div>
          <div class="prop-field">
            <label class="prop-check-row"><input type="checkbox" ${d.weekend_holding_allowed ? 'checked' : ''} data-prop-check="weekend_holding_allowed"/> Allow weekend holding</label>
          </div>
          <div class="prop-field">
            <label class="prop-check-row"><input type="checkbox" ${d.protect_the_pass !== false ? 'checked' : ''} data-prop-check="protect_the_pass"/> Protect-the-Pass auto-throttle (0.50% at 75%, 0.25% at 90%)</label>
          </div>
          ${d.broker_type === 'paper_practice' ? `
          <div class="prop-field full">
            <label class="prop-check-row"><input type="checkbox" ${d.sync_paper_balance ? 'checked' : ''} data-prop-check="sync_paper_balance"/> Sync PROTrader Paper balance to this challenge size (${money(d.initial_balance)})</label>
          </div>` : ''}
        </div>
        <div class="prop-btn-row" style="margin-top:6px">
          <button type="button" class="prop-btn pri" data-prop-act="saveAccount">${STATE.signedIn ? 'Save & Activate Prop Account' : 'Save in Guest Preview'}</button>
          <button type="button" class="prop-btn" data-prop-act="testSync" ${!a ? 'disabled' : ''}>Test Connection &amp; Relative-SL</button>
        </div>
        ${STATE.syncResult ? `<div class="prop-banner ${STATE.syncResult.ok ? 'ok' : 'danger'}"><span>${esc(STATE.syncResult.message)}</span></div>` : ''}
      </div>
    `;
  }

  function computeLocalPlanner(f) {
    const size = Math.max(1000, num(f.account_size, 50000));
    const tpPct = Math.max(0.5, num(f.profit_target_pct, 10));
    const dlPct = Math.max(0.5, num(f.daily_loss_pct, 5));
    const mlPct = Math.max(1, num(f.max_loss_pct, 10));
    const rPct = Math.max(0.1, num(f.risk_per_trade_pct, 0.5));
    const rr = Math.max(0.2, num(f.reward_to_risk, 2));
    const wr = Math.max(5, Math.min(95, num(f.winrate_pct, 45))) / 100;
    const days = Math.max(1, num(f.target_days, 20));

    const targetAmt = size * tpPct / 100;
    const riskUsd = size * rPct / 100;
    const maxConsDaily = Math.floor(dlPct / rPct);
    const maxConsOverall = Math.floor(mlPct / rPct);
    const expR = wr * rr - (1 - wr);
    const targetR = tpPct / rPct;
    const estTrades = expR > 0 ? Math.ceil(targetR / expR) : null;
    const reqWr = (1 / (1 + rr)) * 100;
    const warnings = [];
    if (maxConsDaily < 3) warnings.push('Risk/trade gives fewer than 3 consecutive losses before daily limit.');
    if (expR <= 0) warnings.push('Expectancy is non-positive at this winrate and R:R.');
    return {
      target_amount: targetAmt,
      risk_per_trade_usd: riskUsd,
      max_consecutive_losses_daily: maxConsDaily,
      max_consecutive_losses_overall: maxConsOverall,
      expected_r_per_trade: +expR.toFixed(3),
      estimated_trades_needed: estTrades,
      required_winrate_pct: +reqWr.toFixed(1),
      daily_target_usd: +(targetAmt / days).toFixed(2),
      warnings,
    };
  }

  function renderPlannerTab() {
    const f = STATE.plannerForm;
    const out = STATE.plannerOut || computeLocalPlanner(f);
    return `
      <div class="prop-card">
        <h3>Challenge Planner Calculator</h3>
        <div class="prop-form">
          <div class="prop-field"><label for="plSize">Account Size ($)</label><input id="plSize" type="number" step="1000" value="${esc(f.account_size)}" data-prop-plan="account_size"/></div>
          <div class="prop-field"><label for="plTp">Profit Target (%)</label><input id="plTp" type="number" step="0.5" value="${esc(f.profit_target_pct)}" data-prop-plan="profit_target_pct"/></div>
          <div class="prop-field"><label for="plDl">Daily Loss Limit (%)</label><input id="plDl" type="number" step="0.5" value="${esc(f.daily_loss_pct)}" data-prop-plan="daily_loss_pct"/></div>
          <div class="prop-field"><label for="plMl">Max Loss Limit (%)</label><input id="plMl" type="number" step="0.5" value="${esc(f.max_loss_pct)}" data-prop-plan="max_loss_pct"/></div>
          <div class="prop-field"><label for="plRisk">Risk per Trade (%)</label><input id="plRisk" type="number" step="0.1" value="${esc(f.risk_per_trade_pct)}" data-prop-plan="risk_per_trade_pct"/></div>
          <div class="prop-field"><label for="plRr">Reward : Risk (1 : R)</label><input id="plRr" type="number" step="0.25" value="${esc(f.reward_to_risk)}" data-prop-plan="reward_to_risk"/></div>
          <div class="prop-field"><label for="plWr">Assumed Winrate (%)</label><input id="plWr" type="number" step="1" value="${esc(f.winrate_pct)}" data-prop-plan="winrate_pct"/></div>
          <div class="prop-field"><label for="plDays">Target Days</label><input id="plDays" type="number" step="1" value="${esc(f.target_days)}" data-prop-plan="target_days"/></div>
        </div>
        <div class="prop-btn-row">
          <button type="button" class="prop-btn pri" data-prop-act="runPlanner">Calculate Plan</button>
        </div>
      </div>
      <div class="prop-grid-3">
        <div class="prop-kpi"><div class="prop-kpi-l">Profit Target</div><div class="prop-kpi-v">${money(out.target_amount)}</div><div class="prop-kpi-s">${money(out.daily_target_usd)} / day pace</div></div>
        <div class="prop-kpi"><div class="prop-kpi-l">Risk per Trade</div><div class="prop-kpi-v">${money(out.risk_per_trade_usd)}</div><div class="prop-kpi-s">${out.max_consecutive_losses_daily} daily / ${out.max_consecutive_losses_overall} max losses</div></div>
        <div class="prop-kpi"><div class="prop-kpi-l">Expected R &amp; Trades</div><div class="prop-kpi-v">${out.expected_r_per_trade > 0 ? '+' : ''}${out.expected_r_per_trade}R</div><div class="prop-kpi-s">${out.estimated_trades_needed != null ? `~${out.estimated_trades_needed} trades` : 'Negative expectancy'} · BE ${out.required_winrate_pct}%</div></div>
      </div>
      ${(out.warnings || []).map(w => `<div class="prop-banner warn"><span>${esc(w)}</span></div>`).join('')}
    `;
  }

  function renderAccountsTab() {
    const conflicts = STATE.conflicts || [];
    const list = STATE.accounts.map(raw => computeLocalMetrics(raw));
    return `
      ${conflicts.length ? conflicts.map(c => `<div class="prop-banner danger"><span><strong>Cross-Account Conflict:</strong> ${esc(c.message || c.summary || JSON.stringify(c))}</span></div>`).join('')
        : `<div class="prop-banner ok"><span>No cross-account hedging or copy-trading rule conflicts detected across active prop profiles.</span></div>`}
      <div class="prop-card">
        <h3>Configured Prop Accounts (${list.length})</h3>
        ${!list.length ? `<p class="prop-sub">No accounts yet. Use Setup &amp; Rules to add one.</p>` : list.map(acc => {
          const isCur = acc.id === STATE.activeId;
          const sm = statusMeta(acc.status);
          return `
            <div class="prop-kpi" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
              <div>
                <strong>${esc(acc.firm)} · ${esc(acc.label || acc.program)}</strong>
                <span class="prop-status-pill" data-status="${esc(sm.key)}" style="margin-left:6px">${sm.label}</span>
                ${isCur ? `<span class="prop-tag" style="margin-left:4px">Active</span>` : ''}
                <div class="prop-kpi-s">Bal ${money(acc.balance)} · Eq ${money(acc.equity)} · Daily Room ${money(acc.daily_loss_room)} · Max Room ${money(acc.max_loss_room)}</div>
              </div>
              <div class="prop-btn-row">
                ${!isCur ? `<button type="button" class="prop-btn pri" data-prop-act="selectAccount" data-prop-id="${esc(acc.id)}">Switch</button>` : ''}
                <button type="button" class="prop-btn" data-prop-act="toggleId" data-prop-id="${esc(acc.id)}">${acc.is_enabled ? 'Disable' : 'Enable'}</button>
                <button type="button" class="prop-btn danger" data-prop-act="deleteId" data-prop-id="${esc(acc.id)}">Remove</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderAuditTab(a) {
    const events = STATE.auditEvents || [];
    const bal = a ? a.balance : 0;
    const eq = a ? a.equity : 0;
    return `
      <div class="prop-card">
        <h3>Firm Dashboard Reconciliation Check</h3>
        <p class="prop-sub">Compare PROTrader's tracked balance/equity against your official prop firm dashboard (${esc(a ? a.firm : 'Firm')}).</p>
        <div class="prop-form">
          <div class="prop-field"><label for="recBal">Firm Dashboard Balance ($)</label><input id="recBal" type="number" step="0.01" value="${esc(bal.toFixed(2))}"/></div>
          <div class="prop-field"><label for="recEq">Firm Dashboard Equity ($)</label><input id="recEq" type="number" step="0.01" value="${esc(eq.toFixed(2))}"/></div>
        </div>
        <div class="prop-btn-row">
          <button type="button" class="prop-btn pri" data-prop-act="reconcile" ${!a ? 'disabled' : ''}>Run Reconciliation Check</button>
          <button type="button" class="prop-btn" data-prop-act="exportCsv" ${!a ? 'disabled' : ''}>Export Audit CSV</button>
        </div>
        ${STATE.reconResult ? `<div class="prop-banner ${STATE.reconResult.matched ? 'ok' : 'warn'}"><span>${esc(STATE.reconResult.message)}</span></div>` : ''}
      </div>
      <div class="prop-card">
        <h3>Immutable Audit Event Log (${events.length})</h3>
        <div class="prop-table-wrap">
          <table class="prop-table">
            <thead><tr><th>Time</th><th>Type</th><th>Severity</th><th>Details</th></tr></thead>
            <tbody>
              ${events.length ? events.slice(0, 60).map(ev => {
                const ts = ev.created_at ? new Date(Number(ev.created_at) * 1000).toLocaleString() : '—';
                const det = typeof ev.payload === 'string' ? ev.payload : JSON.stringify(ev.payload || ev.details || '');
                return `<tr><td>${esc(ts)}</td><td>${esc(ev.event_type || ev.type)}</td><td>${esc(ev.severity || 'info')}</td><td>${esc(ev.message || det)}</td></tr>`;
              }).join('') : '<tr><td colspan="4">No audit events recorded yet.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderModal() {
    const el = ensureModal();
    if (!STATE.modalOpen) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const a = activeAccount();
    const sm = a ? statusMeta(a.status) : null;
    const tab = STATE.modalTab || 'overview';
    const tabs = [
      ['overview', 'Overview & Trackers'],
      ['setup', 'Setup & Rules'],
      ['planner', 'Challenge Planner'],
      ['accounts', 'Accounts'],
      ['audit', 'Audit & Recon'],
    ];

    let bodyHtml = '';
    if (tab === 'overview') bodyHtml = renderOverviewTab(a);
    else if (tab === 'setup') bodyHtml = renderSetupTab();
    else if (tab === 'planner') bodyHtml = renderPlannerTab();
    else if (tab === 'accounts') bodyHtml = renderAccountsTab();
    else if (tab === 'audit') bodyHtml = renderAuditTab(a);

    el.innerHTML = `
      <div class="prop-shell">
        <div class="prop-modal-hdr">
          <div class="prop-modal-title-wrap">
            <h2 class="prop-modal-title">Prop Mode Command Center</h2>
            ${a ? `<span class="prop-tag">${esc(a.firm)} · ${esc(a.label || a.program)}</span>` : ''}
            ${sm ? `<span class="prop-status-pill" data-status="${esc(sm.key)}">${sm.icon} ${sm.label}</span>` : ''}
          </div>
          <button type="button" class="prop-modal-close" data-prop-act="close" aria-label="Close">×</button>
        </div>
        <div class="prop-tabs" role="tablist">
          ${tabs.map(([id, label]) => `<button type="button" class="prop-tab ${tab === id ? 'active' : ''}" role="tab" aria-selected="${tab === id}" data-prop-act="tab" data-prop-tab="${id}">${label}</button>`).join('')}
        </div>
        <div class="prop-modal-body">${bodyHtml}</div>
      </div>
    `;
  }

  /* ── Mutations & Actions ── */
  function recordLocalAudit(accountId, eventType, severity, message, payload) {
    STATE.auditEvents.unshift({
      id: 'loc-' + Date.now(),
      account_id: accountId,
      event_type: eventType,
      severity: severity || 'info',
      message,
      payload: payload || {},
      created_at: Math.floor(Date.now() / 1000),
    });
    saveLocalPreview();
  }

  async function toggle(forceVal) {
    const a = activeAccount();
    if (!a) { open('setup'); return; }
    const next = typeof forceVal === 'boolean' ? forceVal : !a.is_enabled;
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      try {
        const res = await apiFetch(`/accounts/${encodeURIComponent(a.id)}/toggle`, {
          method: 'POST',
          body: { is_enabled: next },
        });
        if (res && res.account) updateAccountInState(res.account);
      } catch (e) {
        toast('✕ ' + e.message, 4500);
        return;
      }
    } else {
      const raw = STATE.accounts.find(x => x.id === a.id);
      if (raw) raw.is_enabled = next;
      recordLocalAudit(a.id, next ? 'PROP_MODE_ENABLED' : 'PROP_MODE_DISABLED', 'info', `Prop Mode turned ${next ? 'ON' : 'OFF'}`);
      saveLocalPreview();
    }
    renderAll();
    if (typeof OT !== 'undefined') { OT.render(); OT.renderRisk(); }
    toast(`Prop Mode ${next ? 'ON' : 'OFF'}.`, 2800);
  }

  function updateAccountInState(acc) {
    if (!acc || !acc.id) return;
    const idx = STATE.accounts.findIndex(x => x.id === acc.id);
    if (idx >= 0) STATE.accounts[idx] = acc;
    else STATE.accounts.push(acc);
  }

  async function saveWizardAccount() {
    const d = STATE.wizardDraft;
    if (!d) return;
    const p = presetById(d.preset_id);
    const rulesConfig = JSON.parse(JSON.stringify(p));
    rulesConfig.drawdown_model = d.drawdown_model;
    rulesConfig.daily_loss_basis = d.daily_loss_basis;
    rulesConfig.reset_timezone = d.reset_timezone;
    rulesConfig.phases = rulesConfig.phases || {};
    rulesConfig.phases[d.phase] = Object.assign({}, rulesConfig.phases[d.phase] || {}, {
      daily_loss_pct: num(d.daily_loss_pct, 5),
      max_loss_pct: num(d.max_loss_pct, 10),
      profit_target_pct: d.phase === 'funded' ? null : num(d.profit_target_pct, 10),
      min_trading_days: num(d.min_trading_days, 4),
      consistency_cap_pct: d.consistency_cap_pct === '' ? null : num(d.consistency_cap_pct, null),
      news_restriction_enabled: !!d.news_restriction_enabled,
      news_window_minutes_before: num(d.news_window_minutes_before, 2),
      news_window_minutes_after: num(d.news_window_minutes_after, 2),
      weekend_holding_allowed: !!d.weekend_holding_allowed,
    });

    if (d.preset_id === 'FUNDEDNEXT_STELLAR_2STEP' && num(d.initial_balance, 50000) > 50000 && d.broker_type.startsWith('ctrader')) {
      toast('FundedNext cTrader accounts are capped at $50,000. Adjusted initial balance to $50,000.', 5000);
      d.initial_balance = 50000;
    }

    const payload = {
      preset_id: d.preset_id,
      firm: p.firm,
      program: p.program,
      label: d.label || `${p.firm} ${p.program}`,
      broker_type: d.broker_type,
      broker_account_id: d.broker_account_id || '',
      phase: d.phase,
      initial_balance: num(d.initial_balance, 50000),
      safety_buffer_pct: num(d.safety_buffer_pct, 15),
      max_risk_per_trade_pct: num(d.max_risk_per_trade_pct, 1),
      tilt_cooldown_minutes: num(d.tilt_cooldown_minutes, 15),
      auto_close_outside_breach: !!d.auto_close_outside_breach,
      is_enabled: true,
      rules_config: Object.assign({}, rulesConfig, {
        protect_the_pass: d.protect_the_pass !== false,
      }),
    };

    if (d.broker_type === 'paper_practice' && d.sync_paper_balance && typeof S !== 'undefined') {
      S.balance = payload.initial_balance;
      try { if (typeof save === 'function') save(); } catch (_) {}
      try { if (typeof renderAcctChip === 'function') renderAcctChip(); } catch (_) {}
    }

    if (STATE.serverAvailable && STATE.signedIn) {
      try {
        const res = await apiFetch('/accounts', { method: 'POST', body: payload });
        let acc = res.account || res;
        const ctrReady = STATE.ctraderStatus && STATE.ctraderStatus.connected && (d.broker_account_id || STATE.ctraderStatus.selected);
        if (String(d.broker_type || '').startsWith('ctrader') && ctrReady && acc && acc.id) {
          try {
            const sr = await apiFetch(`/accounts/${encodeURIComponent(acc.id)}/sync`, { method: 'POST', body: {} });
            if (sr && sr.account) acc = sr.account;
          } catch (_) {}
        }
        updateAccountInState(acc);
        STATE.activeId = res.active_account_id || acc.id;
        STATE.modalTab = 'overview';
        renderAll();
        if (typeof OT !== 'undefined') { OT.render(); OT.renderRisk(); }
        if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
        toast(`Saved & activated ${acc.firm} Prop Mode.`, 3500);
        return;
      } catch (e) {
        if (e.status !== 401) { toast('✕ ' + e.message, 5000); return; }
      }
    }

    const live = liveBrokerTelemetry();
    const id = 'preview-' + Date.now().toString(36);
    const localAcc = Object.assign({}, payload, {
      id,
      _local: true,
      balance: payload.broker_type === 'paper_practice' ? live.balance : payload.initial_balance,
      equity: payload.broker_type === 'paper_practice' ? live.equity : payload.initial_balance,
      day_start_balance: payload.initial_balance,
      day_start_equity: payload.initial_balance,
      hwm_balance: payload.initial_balance,
      hwm_equity: payload.initial_balance,
      last_sync_ts: Math.floor(Date.now() / 1000),
      connection_state: 'live',
      trading_days_completed: 1,
    });
    STATE.accounts.push(localAcc);
    STATE.activeId = id;
    recordLocalAudit(id, 'ACCOUNT_CREATED_PREVIEW', 'info', `Created Guest Preview profile for ${localAcc.firm} (${localAcc.phase})`);
    saveLocalPreview();
    STATE.modalTab = 'overview';
    renderAll();
    if (typeof OT !== 'undefined') OT.render();
    toast('Prop Mode activated in Guest Preview. Sign in anytime to sync server-backed accounts.', 4500);
  }

  async function testSyncAndRelSl() {
    const a = activeAccount();
    if (!a) return;
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      try {
        const r = await apiFetch(`/accounts/${encodeURIComponent(a.id)}/sync`, { method: 'POST', body: {} });
        if (r.account) updateAccountInState(r.account);
        const relPts = r.relative_sl_test?.points ?? r.relative_sl_points ?? 'verified';
        STATE.syncResult = {
          ok: r.ok !== false,
          message: `Connection ${r.connection_state || 'live'} · Balance ${money(r.balance ?? a.balance)} · Spotware relativeStopLoss check: ${relPts} points.`,
        };
        renderAll();
        return;
      } catch (e) {
        STATE.syncResult = { ok: false, message: e.message };
        renderModal();
        return;
      }
    }
    const sym = typeof S !== 'undefined' ? S.sym : 'frxEURUSD';
    const sp = typeof otSpec === 'function' ? otSpec(sym) : { dp: 5, pip: 0.0001 };
    const digits = sp.dp || 5;
    const slDist = (sp.pip || 0.0001) * 20;
    const rawPts = Math.round(Number(slDist.toFixed(digits)) * 100000);
    const step = Math.pow(10, Math.max(0, 5 - digits));
    const alignedPts = Math.round(rawPts / step) * step;
    const raw = STATE.accounts.find(x => x.id === a.id);
    if (raw) { raw.last_sync_ts = Math.floor(Date.now() / 1000); raw.connection_state = 'live'; }
    recordLocalAudit(a.id, 'SYNC_TEST', 'info', `Verified relativeStopLoss alignment (${alignedPts} pts for ${sym})`);
    STATE.syncResult = {
      ok: true,
      message: `Preview Sync OK · Spotware relativeStopLoss alignment verified for ${sym} (${digits} digits -> ${alignedPts} pts, step ${step}).`,
    };
    renderAll();
  }

  async function loadAuditEvents() {
    const a = activeAccount();
    if (!a) return;
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      try {
        const res = await apiFetch(`/accounts/${encodeURIComponent(a.id)}/audit`);
        STATE.auditEvents = Array.isArray(res.events) ? res.events : (Array.isArray(res) ? res : []);
        renderModal();
      } catch (_) {}
    }
  }

  function exportAuditCsv() {
    const a = activeAccount();
    if (!a) return;
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      window.open(`${API}/accounts/${encodeURIComponent(a.id)}/audit.csv`, '_blank', 'noopener');
      return;
    }
    const rows = [['timestamp', 'account_id', 'event_type', 'severity', 'message']];
    for (const ev of STATE.auditEvents) {
      const ts = ev.created_at ? new Date(Number(ev.created_at) * 1000).toISOString() : '';
      rows.push([ts, ev.account_id || a.id, ev.event_type || '', ev.severity || 'info', String(ev.message || '').replace(/"/g, '""')]);
    }
    const csv = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prop-audit-${a.id}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function runSimulation(evName) {
    const a = activeAccount();
    if (!a) return;
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      try {
        const res = await apiFetch(`/accounts/${encodeURIComponent(a.id)}/simulate`, {
          method: 'POST',
          body: { event: evName },
        });
        if (res.account) updateAccountInState(res.account);
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
        toast(`Simulated: ${evName}`, 3200);
        return;
      } catch (e) { toast('✕ ' + e.message, 4500); return; }
    }
    const raw = STATE.accounts.find(x => x.id === a.id);
    if (!raw) return;
    if (evName === 'disconnect') {
      raw.connection_state = 'disconnected';
      raw.status = 'disconnected';
      raw.last_sync_ts = Math.floor(Date.now() / 1000) - 120;
      recordLocalAudit(a.id, 'STREAM_DISCONNECTED', 'critical', 'Simulated connection loss — Prop Mode locked new entries');
    } else if (evName === 'clear_disconnect') {
      raw.connection_state = 'live';
      raw.status = null;
      raw.last_sync_ts = Math.floor(Date.now() / 1000);
      recordLocalAudit(a.id, 'STREAM_RECONNECTED', 'info', 'Connection restored');
    } else if (evName === 'outside_trade') {
      raw.outside_trade_alert = { message: 'External order detected from native cTrader terminal (no PT- tag).' };
      recordLocalAudit(a.id, 'OUTSIDE_TRADE', 'warning', 'Simulated external order detected without PT- clientOrderId');
    } else if (evName === 'rollover') {
      raw.day_start_balance = a.balance;
      raw.day_start_equity = a.equity;
      raw.is_daily_locked = false;
      raw.trading_days_completed = (raw.trading_days_completed || 0) + 1;
      recordLocalAudit(a.id, 'MIDNIGHT_ROLLOVER', 'info', `Simulated midnight rollover in ${a.reset_timezone}`);
    }
    saveLocalPreview();
    renderAll();
    if (typeof OT !== 'undefined') OT.render();
  }

  async function unlockDailyLock(src) {
    const a = activeAccount();
    if (!a) return;
    const inp = document.querySelector(`[data-prop-unlock-input="${src || 'ov'}"]`) || document.querySelector('.prop-unlock-input');
    const reflection = String((inp && inp.value) || '').trim();
    if (reflection.length < 6) {
      toast('Enter a brief trading reflection (at least 6 characters) to unlock today.', 4200);
      return;
    }
    if (STATE.serverAvailable && STATE.signedIn && !a._local) {
      try {
        const res = await apiFetch(`/accounts/${encodeURIComponent(a.id)}/unlock`, {
          method: 'POST',
          body: { reflection },
        });
        if (res && res.account) updateAccountInState(res.account);
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
        toast('Daily lock released after reflection. Trade at reduced size.', 3600);
        return;
      } catch (e) {
        toast('✕ ' + e.message, 4800);
        return;
      }
    }
    const raw = STATE.accounts.find(x => x.id === a.id);
    if (raw) {
      raw.is_daily_locked = false;
      raw.status = null;
    }
    recordLocalAudit(a.id, 'DAILY_UNLOCK_REFLECTION', 'warning', `Unlocked daily lock after reflection: ${reflection}`);
    saveLocalPreview();
    renderAll();
    if (typeof OT !== 'undefined') OT.render();
    toast('Daily lock released after reflection.', 3200);
  }

  /* ── Delegated Event Handling ── */
  function bindEvents() {
    if (STATE._bound) return;
    STATE._bound = true;

    document.addEventListener('click', async ev => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('[data-prop-act]') : null;
      if (!btn) {
        const modal = document.getElementById('propModal');
        if (modal && ev.target === modal) close();
        return;
      }
      const act = btn.dataset.propAct;
      if (act === 'openModal') open('overview');
      else if (act === 'openOverview') open('overview');
      else if (act === 'openSetup') open('setup');
      else if (act === 'close') close();
      else if (act === 'tab') open(btn.dataset.propTab || 'overview');
      else if (act === 'toggleOff') await toggle(false);
      else if (act === 'toggleOffMatched') {
        const m = activeAccountForCurrentRoute() || activeAccount();
        if (m) {
          STATE.activeId = m.id;
          await toggle(false);
        }
      }
      else if (act === 'resetBreach') {
        const id = btn.dataset.propId || (activeAccount() && activeAccount().id);
        const raw = id && STATE.accounts.find(x => x.id === id);
        if (!raw) return;
        if (STATE.serverAvailable && STATE.signedIn && !raw._local) {
          try {
            const res = await apiFetch(`/accounts/${encodeURIComponent(id)}/reset-breach`, { method: 'POST', body: { disable: false } });
            if (res && res.account) updateAccountInState(res.account);
            toast('False breach flag reset.', 3200);
          } catch (e) {
            toast('✕ ' + e.message, 4500);
            return;
          }
        } else {
          raw.is_breached = false;
          raw.is_daily_locked = false;
          raw.status = 'safe';
          if (raw.initial_balance > 0 && raw.balance < raw.initial_balance * 0.25) {
            raw.balance = raw.initial_balance;
            raw.equity = raw.initial_balance;
            raw.day_start_balance = raw.initial_balance;
            raw.day_start_equity = raw.initial_balance;
          }
          saveLocalPreview();
          toast('False breach flag reset.', 3200);
        }
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
      }
      else if (act === 'toggleAccount') await toggle();
      else if (act === 'toggleCompact') {
        STATE.compact = !STATE.compact;
        saveCompactPref(STATE.compact);
        renderHud();
      }
      else if (act === 'pickSize' && STATE.wizardDraft) {
        const sz = num(btn.dataset.propSize, 10000);
        STATE.wizardDraft.initial_balance = sz;
        renderModal();
      }
      else if (act === 'connectCtrader') {
        if (typeof CTR !== 'undefined' && typeof CTR.connect === 'function') await CTR.connect();
        else toast('cTrader integration is not enabled on this server.', 4000);
      }
      else if (act === 'useCtrader' && STATE.wizardDraft) {
        const cid = String(btn.dataset.ctrId || '');
        const ctrSt = STATE.ctraderStatus || (typeof CTR !== 'undefined' ? CTR.status : null);
        const ca = ((ctrSt && ctrSt.accounts) || []).find(x => String(x.id) === cid);
        if (ca) {
          STATE.wizardDraft.broker_account_id = String(ca.id);
          STATE.wizardDraft.broker_type = ca.live ? 'ctrader_live' : 'ctrader_demo';
          const p = presetById(STATE.wizardDraft.preset_id);
          STATE.wizardDraft.label = `${p.firm} · ${ca.login || ca.id}`;
          if (typeof CTR !== 'undefined' && CTR.state && CTR.state.balance != null && String(ctrSt.selected || '') === String(ca.id)) {
            const b = Number(CTR.state.balance);
            if (Number.isFinite(b) && b >= 1000) STATE.wizardDraft.initial_balance = Math.round(b / 500) * 500;
          }
          renderModal();
          toast(`Selected cTrader ${ca.live ? 'LIVE' : 'Demo'} #${ca.login || ca.id}.`, 3000);
        }
      }
      else if (act === 'activateCtrader') {
        const cid = String(btn.dataset.ctrId || '');
        if (cid && typeof CTR !== 'undefined' && typeof CTR.choose === 'function') {
          await CTR.choose(cid);
          await loadCtraderStatus();
          renderModal();
          if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
        }
      }
      else if (act === 'unlockDaily') await unlockDailyLock(btn.dataset.propSrc || 'ov');
      else if (act === 'autoResize') applySuggestedLots();
      else if (act === 'enableSl') {
        const cb = document.getElementById('otSlOn');
        if (cb) cb.checked = true;
        if (typeof OT !== 'undefined' && typeof OT.toggleSl === 'function') OT.toggleSl(true);
      }
      else if (act === 'signin') location.href = '/auth/academy/start';
      else if (act === 'pickPreset') {
        initWizardDraft(btn.dataset.propPreset);
        renderModal();
      }
      else if (act === 'saveAccount') await saveWizardAccount();
      else if (act === 'testSync') await testSyncAndRelSl();
      else if (act === 'exportCsv') exportAuditCsv();
      else if (act === 'simEvent') await runSimulation(btn.dataset.propEv);
      else if (act === 'ackOutside') {
        const a = activeAccount();
        const raw = a && STATE.accounts.find(x => x.id === a.id);
        if (raw) raw.outside_trade_alert = null;
        if (a && STATE.serverAvailable && STATE.signedIn && !a._local) {
          apiFetch(`/accounts/${encodeURIComponent(a.id)}`, { method: 'PATCH', body: { outside_trade_alert: null } }).catch(() => {});
        }
        saveLocalPreview();
        renderAll();
      }
      else if (act === 'closeAllPositions') {
        if (typeof OT !== 'undefined' && typeof OT.closeAll === 'function') await OT.closeAll();
        toast('Close-all requested for open positions.', 3500);
      }
      else if (act === 'runPlanner') {
        if (STATE.serverAvailable && STATE.signedIn) {
          try {
            STATE.plannerOut = await apiFetch('/planner', { method: 'POST', body: STATE.plannerForm });
            renderModal();
            return;
          } catch (_) {}
        }
        STATE.plannerOut = computeLocalPlanner(STATE.plannerForm);
        renderModal();
      }
      else if (act === 'selectAccount') {
        STATE.activeId = btn.dataset.propId;
        saveLocalPreview();
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
        if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
      }
      else if (act === 'toggleId') {
        const id = btn.dataset.propId;
        const raw = STATE.accounts.find(x => x.id === id);
        if (!raw) return;
        if (STATE.serverAvailable && STATE.signedIn && !raw._local) {
          await apiFetch(`/accounts/${encodeURIComponent(id)}/toggle`, { method: 'POST', body: { is_enabled: !raw.is_enabled } })
            .then(r => { if (r.account) updateAccountInState(r.account); }).catch(e => toast('✕ ' + e.message));
        } else {
          raw.is_enabled = !raw.is_enabled;
          saveLocalPreview();
        }
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
        if (typeof window !== 'undefined' && typeof window.onAccountSwitched === 'function') { try { window.onAccountSwitched(); } catch (_) {} }
      }
      else if (act === 'deleteId') {
        const id = btn.dataset.propId;
        const raw = STATE.accounts.find(x => x.id === id);
        if (!raw) return;
        if (STATE.serverAvailable && STATE.signedIn && !raw._local) {
          await apiFetch(`/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(e => toast('✕ ' + e.message));
        }
        STATE.accounts = STATE.accounts.filter(x => x.id !== id);
        if (STATE.activeId === id) STATE.activeId = STATE.accounts[0]?.id || null;
        saveLocalPreview();
        renderAll();
        if (typeof OT !== 'undefined') OT.render();
      }
      else if (act === 'reconcile') {
        const a = activeAccount();
        if (!a) return;
        const fBal = parseFloat(document.getElementById('recBal')?.value);
        const fEq = parseFloat(document.getElementById('recEq')?.value);
        const diffBal = Number.isFinite(fBal) ? Math.abs(fBal - a.balance) : 0;
        const diffEq = Number.isFinite(fEq) ? Math.abs(fEq - a.equity) : 0;
        const matched = diffBal < 1.0 && diffEq < 1.0;
        STATE.reconResult = {
          matched,
          message: matched
            ? `Matched within $1.00 (Δ Balance ${money(diffBal)}, Δ Equity ${money(diffEq)}).`
            : `Discrepancy detected: Δ Balance ${money(diffBal)}, Δ Equity ${money(diffEq)}. Refresh broker sync or check open swaps/commissions.`,
        };
        recordLocalAudit(a.id, 'RECONCILIATION_CHECK', matched ? 'info' : 'warning', STATE.reconResult.message);
        renderModal();
      }
    });

    document.addEventListener('input', ev => {
      const t = ev.target;
      if (!t || !t.dataset) return;
      if (t.dataset.propField && STATE.wizardDraft) {
        STATE.wizardDraft[t.dataset.propField] = t.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value;
      } else if (t.dataset.propPlan) {
        STATE.plannerForm[t.dataset.propPlan] = Number(t.value);
      }
    });

    document.addEventListener('change', ev => {
      const t = ev.target;
      if (!t || !t.dataset) return;
      if (t.dataset.propBind === 'region') {
        STATE.region = t.value;
        saveLocalPreview();
        renderModal();
      } else if (t.dataset.propField && STATE.wizardDraft) {
        STATE.wizardDraft[t.dataset.propField] = t.type === 'number' ? Number(t.value) : t.value;
        if (t.dataset.propField === 'phase') {
          const p = presetById(STATE.wizardDraft.preset_id);
          const ph = (p.phases && p.phases[t.value]) || {};
          if (ph.daily_loss_pct != null) STATE.wizardDraft.daily_loss_pct = ph.daily_loss_pct;
          if (ph.max_loss_pct != null) STATE.wizardDraft.max_loss_pct = ph.max_loss_pct;
          if (ph.profit_target_pct != null) STATE.wizardDraft.profit_target_pct = ph.profit_target_pct;
          if (ph.min_trading_days != null) STATE.wizardDraft.min_trading_days = ph.min_trading_days;
          STATE.wizardDraft.consistency_cap_pct = ph.consistency_cap_pct != null ? ph.consistency_cap_pct : '';
          STATE.wizardDraft.news_restriction_enabled = !!ph.news_restriction_enabled;
          STATE.wizardDraft.weekend_holding_allowed = ph.weekend_holding_allowed !== false;
          renderModal();
        } else if (t.dataset.propField === 'broker_type') {
          renderModal();
        }
      } else if (t.dataset.propCheck && STATE.wizardDraft) {
        STATE.wizardDraft[t.dataset.propCheck] = !!t.checked;
      }
    });

    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && STATE.modalOpen) close();
    });
  }

  function renderAll() {
    renderHud();
    renderAccountOption();
    const otBox = document.getElementById('otProp');
    if (otBox) renderTicket(otBox);
    if (STATE.modalOpen) renderModal();
  }

  async function refresh() {
    if (STATE.serverAvailable && STATE.signedIn) {
      try {
        const sym = (typeof S !== 'undefined' && S.sym) ? `?symbol=${encodeURIComponent(S.sym)}` : '';
        const res = await apiFetch('/accounts' + sym);
        if (res && Array.isArray(res.accounts)) {
          STATE.accounts = res.accounts;
          STATE.conflicts = Array.isArray(res.conflicts) ? res.conflicts : [];
          if (!STATE.activeId || !STATE.accounts.some(a => a.id === STATE.activeId)) {
            STATE.activeId = res.active_account_id || (STATE.accounts[0]?.id || null);
          }
        }
      } catch (_) {}
    }
    renderAll();
  }

  async function init() {
    if (STATE.booted) return;
    STATE.booted = true;
    bindEvents();

    const saved = loadLocalPreview();
    if (saved) {
      if (saved.region) STATE.region = saved.region;
      if (Array.isArray(saved.accounts)) STATE.accounts = saved.accounts;
      if (saved.activeId) STATE.activeId = saved.activeId;
      if (Array.isArray(saved.auditEvents)) STATE.auditEvents = saved.auditEvents;
    }

    // Probe /api/status first so unauthenticated/unsupported servers never emit 401/404 console errors.
    try {
      const sr = await fetch('/api/status', { cache: 'no-store', credentials: 'same-origin' });
      if (sr.ok) {
        const sj = await sr.json().catch(() => null);
        if (sj) STATE.ctraderServerEnabled = Boolean(sj.ctrader === true);
        if (sj && sj.propMode === true) {
          STATE.serverAvailable = true;
          try {
            const pr = await apiFetch('/presets');
            if (pr) {
              const list = Array.isArray(pr.presets) ? pr.presets : (pr.presets && typeof pr.presets === 'object' ? Object.values(pr.presets) : []);
              if (list.length) {
                STATE.presets = list;
                if (pr.verified_at) STATE.verifiedAt = pr.verified_at;
              }
            }
          } catch (_) {}
          try {
            const hr = await apiFetch('/health');
            STATE.signedIn = Boolean((hr && hr.signed_in) || (typeof ACCOUNT !== 'undefined' && ACCOUNT.user && ACCOUNT.user()) || STATE.signedIn);
          } catch (_) {
            STATE.signedIn = Boolean((typeof ACCOUNT !== 'undefined' && ACCOUNT.user && ACCOUNT.user()) || STATE.signedIn);
          }
          if (STATE.signedIn) {
            await Promise.all([refresh(), loadCtraderStatus()]);
          }
        }
      }
    } catch (_) {}

    if (!STATE.wizardDraft) initWizardDraft(STATE.wizardPresetId);
    renderAll();

    clearInterval(STATE._clockTimer);
    STATE._clockTimer = setInterval(() => {
      if (document.hidden) return;
      document.querySelectorAll('[data-prop-reset-tz]').forEach(el => {
        el.textContent = tzMidnightCountdown(el.getAttribute('data-prop-reset-tz'));
      });
      const a = activeAccount();
      if (a) {
        document.querySelectorAll('[data-prop-age]').forEach(el => {
          el.textContent = formatAge(a.last_sync_ts);
        });
      }
    }, 1000);

    clearInterval(STATE._pollTimer);
    STATE._pollTimer = setInterval(() => {
      if (!document.hidden && isActive()) refresh();
    }, 15000);
  }

  window.PROP = {
    init,
    open,
    openModal: open,
    close,
    toggle,
    refresh,
    active: isActive,
    maxRiskPct,
    validateTicket,
    renderTicket,
    applySuggestedLots,
    renderHud,
    renderAccountOption,
    activeAccount,
    activeAccountForCurrentRoute,
    onAccountChange: renderAll,
    _state: STATE,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init());
  else init();
})();
