/* Decision DNA Frontend Module (Tasks 3.4, 3.6, 3.8, 3.9, 1.3).
 * Exposes window.ProTraderDNA (and CommonJS module.exports):
 *  - Pre-trade <20s chip sheet (prefilled ARIA/Oracle/Sentinel context,
 *    reason chips, confidence 1-5, consent-gated emotion chips)
 *  - Unified Post-Trade Process Review modal (event timeline, detector badges,
 *    Process Rating separate from P/L, reflection, "View on Chart" 90-day snapshot)
 *  - Decision DNA v0 Dashboard (6-dimension bars, 20/50/100 trends, <20-trade
 *    honest insufficient-data state, Paper|Demo|Live|Replay tabs, toggleable
 *    deterministic advisory intervention banners)
 *  - Graceful guest/offline fallback to local store when signed out (401/offline).
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ProTraderDNA = api;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  'use strict';

  const LOCAL_KEY = 'protrader.dna.local.v1';
  const MAX_BARS = 250;
  const MIN_SAMPLE = 20;
  const MODES = ['paper', 'demo', 'live', 'replay'];
  const MODE_LABELS = { paper: 'Paper', demo: 'Demo', live: 'Live', replay: 'Replay' };
  const REASONS = ['With the trend', 'Break of structure', 'Zone bounce', 'Liquidity sweep', 'Pullback', 'Other'];
  const EMOTIONS = ['Calm', 'Focused', 'Cautious', 'Anxious', 'FOMO', 'Frustrated'];
  const DIMENSIONS = [
    ['risk_discipline', 'Risk Discipline', 25],
    ['strategy_adherence', 'Strategy Adherence', 25],
    ['entry_patience', 'Entry Patience', 15],
    ['emotional_control', 'Emotional Control', 15],
    ['trade_management', 'Trade Management', 15],
    ['quality_of_reflection', 'Quality of Reflection', 5],
  ];
  const SERIOUS_FLAGS = new Set(['stop_widened', 'exposure_over_cap', 'no_stop_loss', 'revenge_pattern']);
  const INTERVENTION_DEFAULTS = {
    revenge_trading: {
      key: 'revenge_trading',
      title: 'Post-loss cooldown reminder',
      recommendation: 'Pause for at least 15 minutes after a losing trade and keep risk at or below your baseline before planning another setup.',
      enabled: true,
      advisory_only: true,
      blocks_orders: false,
    },
    premature_entries: {
      key: 'premature_entries',
      title: 'Entry patience & trigger check',
      recommendation: 'Wait for candle-close confirmation and your written trigger before entering, and let price reach your stated target or invalidation.',
      enabled: true,
      advisory_only: true,
      blocks_orders: false,
    },
    excessive_risk: {
      key: 'excessive_risk',
      title: 'Risk cap & iron-stop reminder',
      recommendation: 'Lock your stop loss before entry, keep single-trade risk <= 1% and open risk <= 2%, and never widen a stop against the trade.',
      enabled: true,
      advisory_only: true,
      blocks_orders: false,
    },
  };

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => { const n = Number(v); return v !== '' && v != null && typeof v !== 'boolean' && Number.isFinite(n) ? n : null; };
  const clone = v => JSON.parse(JSON.stringify(v));

  let emotionalConsent = false;
  let chartCallback = null;
  let preTradeEnabled = false; // opt-in for interactive pre-trade gate unless explicitly enabled or called directly
  let activeMode = 'paper';
  let activeBrokerAccountId = '';
  let activeAccountLabel = '';
  let scopeToAccount = true;
  let lastDashContainer = null;
  let lastDashOpts = null;
  let lastBackendMode = 'auto'; // 'server' | 'local' | 'auto'

  function getDoc() { return root && root.document ? root.document : null; }
  function getFetch() { return typeof root?.fetch === 'function' ? root.fetch.bind(root) : null; }

  function compactBars(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const b of raw.slice(-MAX_BARS)) {
      if (Array.isArray(b) && b.length >= 5) {
        const arr = b.slice(0, 5).map(Number);
        if (arr.every(Number.isFinite) && arr[0] > 0 && arr[3] > 0) out.push(arr);
      } else if (b && typeof b === 'object') {
        const arr = [b.t ?? b.time, b.o ?? b.open, b.h ?? b.high, b.l ?? b.low, b.c ?? b.close].map(Number);
        if (arr.every(Number.isFinite) && arr[0] > 0 && arr[3] > 0) out.push(arr);
      }
    }
    return out.slice(-MAX_BARS);
  }

  /* ── Local offline/guest store ── */
  const memStore = { decisions: [], events: [], reviews: {}, flags: { revenge_trading: true, premature_entries: true, excessive_risk: true } };

  function loadLocal() {
    try {
      const raw = root?.localStorage?.getItem?.(LOCAL_KEY);
      if (!raw) return clone(memStore);
      const parsed = JSON.parse(raw);
      return {
        decisions: Array.isArray(parsed.decisions) ? parsed.decisions : [],
        events: Array.isArray(parsed.events) ? parsed.events : [],
        reviews: parsed.reviews && typeof parsed.reviews === 'object' ? parsed.reviews : {},
        flags: { ...memStore.flags, ...(parsed.flags || {}) },
      };
    } catch (_) {
      return clone(memStore);
    }
  }

  function saveLocal(state) {
    memStore.decisions = state.decisions;
    memStore.events = state.events;
    memStore.reviews = state.reviews;
    memStore.flags = state.flags;
    try { root?.localStorage?.setItem?.(LOCAL_KEY, JSON.stringify(state)); } catch (_) {}
  }

  /* ── Local deterministic scoring fallback (mirrors server v0.1 rubric) ── */
  function scoreLocal(decision, events, reviewInput = {}) {
    const pre = decision.pre_trade || {};
    const trade = decision.trade_snapshot || {};
    const flags = [];
    const serious = [];
    const side = String(decision.side || '').toLowerCase();
    const isWait = decision.status === 'wait' || side === 'wait';

    for (const ev of events || []) {
      const et = String(ev.event_type || '').toLowerCase();
      const p = ev.payload || {};
      if (et === 'stop_widened' || et === 'sl_widen_blocked' || p.widened === true) {
        if (!flags.includes('stop_widened')) flags.push('stop_widened');
        if (!serious.includes('stop_widened')) serious.push('stop_widened');
      }
      if (et === 'early_exit' || p.early_exit === true) {
        if (!flags.includes('early_exit')) flags.push('early_exit');
      }
      if (et === 'unplanned_add' || (et === 'scale_in' && !pre.scale_in_planned)) {
        if (!flags.includes('unplanned_add')) flags.push('unplanned_add');
      }
      if (et === 'revenge_pattern' || p.revenge_pattern === true) {
        if (!flags.includes('revenge_pattern')) flags.push('revenge_pattern');
        if (!serious.includes('revenge_pattern')) serious.push('revenge_pattern');
      }
    }
    const rPct = num(reviewInput.risk_pct) ?? num(trade.risk_pct) ?? num(pre.risk_pct);
    const oPct = num(reviewInput.open_risk_pct) ?? num(trade.open_risk_pct) ?? num(pre.open_risk_pct);
    if ((rPct != null && rPct > 1.0 + 1e-6) || (oPct != null && oPct > 2.0 + 1e-6)) {
      if (!flags.includes('exposure_over_cap')) flags.push('exposure_over_cap');
      if (!serious.includes('exposure_over_cap')) serious.push('exposure_over_cap');
    }
    const hasSl = num(trade.sl0) != null || num(pre.sl) != null || num(pre.sl0) != null;
    if (!isWait && (side === 'buy' || side === 'sell') && !hasSl) {
      if (!flags.includes('plan_deviation')) flags.push('plan_deviation');
      if (!serious.includes('no_stop_loss')) serious.push('no_stop_loss');
    }
    if (!isWait && !(pre.reason || (Array.isArray(pre.reasons) && pre.reasons.length) || pre.thesis)) {
      if (!flags.includes('plan_deviation')) flags.push('plan_deviation');
    }

    const clamp = v => Math.round(Math.max(0, Math.min(100, v)) * 100) / 100;
    const risk = clamp(100 - (serious.includes('no_stop_loss') ? 70 : 0) - (flags.includes('stop_widened') ? 60 : 0) - (flags.includes('exposure_over_cap') ? 55 : 0) - (flags.includes('unplanned_add') ? 25 : 0));
    const strat = clamp(100 - (flags.includes('plan_deviation') ? 35 : 0) - (flags.includes('bias_abandonment') ? 35 : 0));
    const patience = clamp(100 - (flags.includes('revenge_pattern') ? 45 : 0) - (flags.includes('repeated_entries') ? 40 : 0));
    const emo = clamp(100 - (flags.includes('revenge_pattern') ? 60 : 0) - (flags.includes('stop_widened') ? 35 : 0) - (flags.includes('early_exit') ? 25 : 0));
    const mgmt = clamp(100 - (flags.includes('stop_widened') ? 50 : 0) - (flags.includes('early_exit') ? 30 : 0) - (flags.includes('unplanned_add') ? 35 : 0) - (serious.includes('no_stop_loss') ? 50 : 0));
    const reflTxt = String(reviewInput.reflection || '').trim();
    const refl = clamp((reflTxt.length >= 80 ? 100 : reflTxt.length >= 30 ? 80 : reflTxt.length >= 10 ? 55 : reflTxt.length > 0 ? 30 : 20) + (pre.invalidation || pre.thesis ? 10 : 0));

    const dims = {
      risk_discipline: risk,
      strategy_adherence: strat,
      entry_patience: patience,
      emotional_control: emo,
      trade_management: mgmt,
      quality_of_reflection: refl,
    };
    const rawScore = risk * 0.25 + strat * 0.25 + patience * 0.15 + emo * 0.15 + mgmt * 0.15 + refl * 0.05;
    const cappedScore = serious.length >= 2 ? Math.min(rawScore, 30) : serious.length === 1 ? Math.min(rawScore, 45) : rawScore;
    return {
      decision_id: decision.id,
      account_mode: decision.account_mode,
      process_score: clamp(cappedScore),
      dimension_scores: dims,
      detector_flags: flags,
      serious_violations: serious,
      rubric_version: 'v0.1',
      pnl: num(reviewInput.pnl) ?? num(trade.pnl),
      r_multiple: num(reviewInput.r_multiple) ?? num(trade.r_multiple),
      reflection: reflTxt,
      reviewed_at: Date.now() / 1000,
    };
  }

  function computeLocalDNA(mode = 'paper', brokerAccountId = '') {
    const st = loadLocal();
    const m = mode === 'all' ? 'all' : (MODES.includes(mode) ? mode : 'paper');
    const acctFilter = String(brokerAccountId || '').trim();
    const reviews = st.decisions
      .filter(d => (m === 'all' || d.account_mode === m)
        && (!acctFilter || String(d.broker_account_id || '') === acctFilter)
        && d.status === 'closed'
        && st.reviews[d.id])
      .map(d => st.reviews[d.id])
      .sort((a, b) => (b.reviewed_at || 0) - (a.reviewed_at || 0));

    const n = reviews.length;
    const avgDims = list => {
      const out = {};
      for (const [k] of DIMENSIONS) {
        const vals = list.map(r => num(r.dimension_scores?.[k])).filter(v => v != null);
        out[k] = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
      }
      return out;
    };
    const trends = {};
    for (const win of [20, 50, 100]) {
      const cur = reviews.slice(0, win), prev = reviews.slice(win, win * 2);
      const aCur = cur.length ? Math.round((cur.reduce((a, r) => a + r.process_score, 0) / cur.length) * 100) / 100 : null;
      const aPrev = prev.length ? Math.round((prev.reduce((a, r) => a + r.process_score, 0) / prev.length) * 100) / 100 : null;
      trends[String(win)] = { window: win, count: cur.length, available: cur.length >= win, avg_process_score: aCur, delta_vs_prior: aCur != null && aPrev != null ? Math.round((aCur - aPrev) * 100) / 100 : null, dimension_averages: avgDims(cur) };
    }
    const counts = {};
    let seriousTotal = 0;
    for (const r of reviews) {
      for (const fl of r.detector_flags || []) counts[fl] = (counts[fl] || 0) + 1;
      seriousTotal += (r.serious_violations || []).length;
    }
    const recent = reviews.slice(0, 20);
    const rCounts = {};
    for (const r of recent) {
      for (const fl of [...(r.detector_flags || []), ...(r.serious_violations || [])]) rCounts[fl] = (rCounts[fl] || 0) + 1;
    }
    const interventions = Object.values(INTERVENTION_DEFAULTS).map(item => {
      const enabled = st.flags[item.key] !== false;
      const hits = item.key === 'revenge_trading' ? (rCounts.revenge_pattern || 0)
        : item.key === 'premature_entries' ? ((rCounts.early_exit || 0) + (rCounts.plan_deviation || 0) + (rCounts.repeated_entries || 0))
          : ((rCounts.exposure_over_cap || 0) + (rCounts.stop_widened || 0) + (rCounts.no_stop_loss || 0));
      const triggered = item.key === 'premature_entries' ? hits >= 2 : hits >= 1;
      return { ...item, enabled, triggered, active: Boolean(triggered && enabled), recent_hits: hits, recent_window: recent.length };
    });
    return {
      account_mode: m,
      broker_account_id: acctFilter,
      rubric_version: 'v0.1',
      sample_size: n,
      min_sample_size: MIN_SAMPLE,
      insufficient_data: n < MIN_SAMPLE,
      remaining_for_profile: Math.max(0, MIN_SAMPLE - n),
      notice: n < MIN_SAMPLE
        ? `Decision DNA needs at least ${MIN_SAMPLE} closed reviewed ${m === 'all' ? 'combined' : m} trades (${n}/${MIN_SAMPLE} so far). Per-trade process reviews remain visible.`
        : `Decision DNA computed from ${n} closed reviewed ${m === 'all' ? 'combined' : m} trades.`,
      process_score: n ? Math.round((reviews.reduce((a, r) => a + r.process_score, 0) / n) * 100) / 100 : null,
      dimensions: avgDims(reviews),
      trends,
      detector_counts: counts,
      serious_violation_count: seriousTotal,
      interventions,
      source: 'local',
    };
  }

  /* ── API layer with graceful offline/guest fallback ── */
  async function apiCall(path, method = 'GET', body) {
    const f = getFetch();
    if (!f) throw Object.assign(new Error('offline'), { offline: true });
    const opt = { method, credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      opt.headers = { 'Content-Type': 'application/json' };
      opt.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await f('/api/decisions' + path, opt);
    } catch (netErr) {
      throw Object.assign(new Error(netErr?.message || 'offline'), { offline: true });
    }
    if (res.status === 401 || res.status === 404 || res.status >= 500) {
      throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, fallback: true });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.detail || data.error || 'Request failed'), { status: res.status });
    lastBackendMode = 'server';
    return data;
  }

  async function createDecision(payload) {
    const cleanPre = { ...(payload.pre_trade || {}) };
    if (!emotionalConsent) {
      delete cleanPre.emotion;
      delete cleanPre.emotions;
      delete cleanPre.emotional_state;
    }
    const body = {
      account_mode: MODES.includes(payload.account_mode) ? payload.account_mode : 'paper',
      broker_account_id: String(payload.broker_account_id || payload.brokerAccountId || '').trim().slice(0, 64),
      symbol: String(payload.symbol || 'UNKNOWN'),
      timeframe: String(payload.timeframe || ''),
      side: String(payload.side || 'buy').toLowerCase(),
      status: payload.status || (String(payload.side || '').toLowerCase() === 'wait' ? 'wait' : 'planned'),
      pre_trade: cleanPre,
      oracle_snapshot: payload.oracle_snapshot || {},
      aria_snapshot: payload.aria_snapshot || {},
      trade_snapshot: {
        ...(payload.trade_snapshot || {}),
        ...(Array.isArray(payload.trade_snapshot?.bars) ? { bars: compactBars(payload.trade_snapshot.bars) } : {}),
      },
      consentGranted: emotionalConsent,
    };
    try {
      return await apiCall('', 'POST', body);
    } catch (e) {
      if (!e.offline && !e.fallback) throw e;
      lastBackendMode = 'local';
      const st = loadLocal();
      const id = 'dec_local_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      const rec = { ...body, id, created_at: Date.now() / 1000, closed_at: body.status === 'closed' ? Date.now() / 1000 : null };
      st.decisions.unshift(rec);
      st.decisions = st.decisions.slice(0, 500);
      saveLocal(st);
      return { ok: true, id, decision: rec, emotion_stored: emotionalConsent, source: 'local' };
    }
  }

  async function listDecisions({ mode = null, brokerAccountId = '', limit = 50, days = 90 } = {}) {
    const q = new URLSearchParams();
    if (mode === 'all' || (mode && MODES.includes(mode))) q.set('mode', mode);
    const acctFilter = String(brokerAccountId || '').trim();
    if (acctFilter) q.set('broker_account_id', acctFilter);
    q.set('limit', String(limit));
    q.set('days', String(days));
    try {
      return await apiCall('?' + q.toString(), 'GET');
    } catch (_) {
      lastBackendMode = 'local';
      const st = loadLocal();
      const cutoff = Date.now() / 1000 - days * 86400;
      const items = st.decisions
        .filter(d => (!mode || mode === 'all' || d.account_mode === mode)
          && (!acctFilter || String(d.broker_account_id || '') === acctFilter)
          && (d.created_at || 0) >= cutoff)
        .slice(0, limit)
        .map(d => ({ ...d, review_summary: st.reviews[d.id] || null }));
      return { decisions: items, count: items.length, days, source: 'local' };
    }
  }

  async function getDecision(id) {
    try {
      return await apiCall('/' + encodeURIComponent(id), 'GET');
    } catch (_) {
      const st = loadLocal();
      const decision = st.decisions.find(d => d.id === id) || null;
      if (!decision) return null;
      return {
        decision,
        events: st.events.filter(e => e.decision_id === id),
        review: st.reviews[id] || null,
        source: 'local',
      };
    }
  }

  async function addEvent(decisionId, eventType, payload = {}) {
    try {
      return await apiCall('/' + encodeURIComponent(decisionId) + '/events', 'POST', { event_type: eventType, payload });
    } catch (_) {
      const st = loadLocal();
      const ev = { id: st.events.length + 1, decision_id: decisionId, event_type: eventType, payload, ts: Date.now() / 1000 };
      st.events.push(ev);
      saveLocal(st);
      return { ok: true, event: ev, source: 'local' };
    }
  }

  async function submitReview(decisionId, body = {}) {
    try {
      return await apiCall('/' + encodeURIComponent(decisionId) + '/review', 'POST', body);
    } catch (_) {
      const st = loadLocal();
      const dec = st.decisions.find(d => d.id === decisionId);
      if (!dec) throw new Error('Decision not found');
      if (dec.status !== 'wait') {
        dec.status = body.status || 'closed';
        dec.closed_at = dec.closed_at || Date.now() / 1000;
      }
      if (body.exit != null) dec.trade_snapshot = { ...(dec.trade_snapshot || {}), exit: num(body.exit) };
      if (body.pnl != null) dec.trade_snapshot = { ...(dec.trade_snapshot || {}), pnl: num(body.pnl) };
      if (body.r_multiple != null) dec.trade_snapshot = { ...(dec.trade_snapshot || {}), r_multiple: num(body.r_multiple) };
      const events = st.events.filter(e => e.decision_id === decisionId);
      const rev = scoreLocal(dec, events, body);
      st.reviews[decisionId] = rev;
      saveLocal(st);
      return { ok: true, review: rev, score: rev, source: 'local' };
    }
  }

  async function getDnaProfile(mode = 'paper', brokerAccountId = '') {
    const m = mode === 'all' ? 'all' : (MODES.includes(mode) ? mode : 'paper');
    const acctFilter = String(brokerAccountId || '').trim();
    const qs = '?mode=' + encodeURIComponent(m) + (acctFilter ? '&broker_account_id=' + encodeURIComponent(acctFilter) : '');
    try {
      return await apiCall('/dna' + qs, 'GET');
    } catch (_) {
      return computeLocalDNA(m, acctFilter);
    }
  }

  async function getInterventions() {
    try {
      return await apiCall('/interventions', 'GET');
    } catch (_) {
      const st = loadLocal();
      const interventions = Object.values(INTERVENTION_DEFAULTS).map(i => ({ ...i, enabled: st.flags[i.key] !== false }));
      return { flags: { ...st.flags }, interventions, source: 'local' };
    }
  }

  async function setInterventionFlag(flagKey, enabled) {
    try {
      return await apiCall('/interventions', 'POST', { flag_key: flagKey, enabled: Boolean(enabled) });
    } catch (_) {
      const st = loadLocal();
      st.flags[flagKey] = Boolean(enabled);
      saveLocal(st);
      return { ok: true, flags: { ...st.flags }, source: 'local' };
    }
  }

  /* ── Styles ── */
  function injectStyle() {
    const doc = getDoc();
    if (!doc || !doc.head || doc.getElementById('ptDnaStyle')) return;
    const s = doc.createElement('style');
    s.id = 'ptDnaStyle';
    s.textContent = `
      .dna-backdrop{position:fixed;inset:0;z-index:9900;background:rgba(2,6,23,.72);display:flex;align-items:center;justify-content:center;padding:12px}
      .dna-modal{width:100%;max-width:480px;max-height:90vh;overflow-y:auto;background:var(--bg-1,#0f172a);color:var(--tx-1,#f8fafc);border:1px solid var(--bd,rgba(148,163,184,.25));border-radius:14px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,.45)}
      .dna-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
      .dna-title{font-size:16px;font-weight:800;margin:0}
      .dna-sub{font-size:12px;color:var(--tx-3,#94a3b8);margin:0 0 10px;line-height:1.45}
      .dna-close{border:0;background:transparent;color:inherit;font-size:20px;cursor:pointer;padding:2px 6px}
      .dna-ctx{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px}
      .dna-pill{font-size:11px;padding:3px 8px;border-radius:999px;background:rgba(59,130,246,.15);border:1px solid rgba(59,130,246,.35);color:inherit}
      .dna-pill.warn{background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.45)}
      .dna-pill.bad{background:rgba(239,68,68,.18);border-color:rgba(239,68,68,.5);color:#fca5a5}
      .dna-pill.ok{background:rgba(34,197,94,.16);border-color:rgba(34,197,94,.45)}
      .dna-lbl{display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--tx-2,#cbd5e1);margin:10px 0 6px}
      .dna-chips{display:flex;flex-wrap:wrap;gap:6px}
      .dna-chip{border:1px solid var(--bd,rgba(148,163,184,.35));background:transparent;color:inherit;border-radius:999px;padding:6px 11px;font-size:12px;font-weight:600;cursor:pointer}
      .dna-chip.on{background:#2563eb;border-color:#2563eb;color:#fff}
      .dna-input,.dna-textarea{width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.3));background:var(--bg-2,rgba(15,23,42,.5));color:inherit;font-size:13px}
      .dna-acts{display:flex;gap:8px;margin-top:14px}
      .dna-btn{flex:1;border:0;border-radius:10px;padding:10px 14px;font-weight:700;font-size:13px;cursor:pointer;background:#2563eb;color:#fff}
      .dna-btn.sec{background:transparent;color:inherit;border:1px solid var(--bd,rgba(148,163,184,.35))}
      .dna-dash{display:grid;gap:12px;font-size:13px}
      .dna-tabs{display:flex;gap:6px;flex-wrap:wrap}
      .dna-tab{border:1px solid var(--bd,rgba(148,163,184,.3));background:transparent;color:inherit;border-radius:8px;padding:6px 11px;font-size:12px;font-weight:700;cursor:pointer}
      .dna-tab.active{background:#2563eb;border-color:#2563eb;color:#fff}
      .dna-card{border:1px solid var(--bd,rgba(148,163,184,.22));border-radius:12px;padding:12px;background:var(--bg-2,rgba(15,23,42,.35))}
      .dna-bar-row{display:grid;gap:4px;margin:7px 0}
      .dna-bar-head{display:flex;justify-content:space-between;font-size:12px}
      .dna-bar-track{height:7px;border-radius:999px;background:rgba(148,163,184,.2);overflow:hidden}
      .dna-bar-fill{height:100%;border-radius:999px;background:#3b82f6}
      .dna-split{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0}
      .dna-metric{padding:10px;border-radius:10px;border:1px solid var(--bd,rgba(148,163,184,.22));text-align:center}
      .dna-metric small{display:block;font-size:11px;opacity:.72}
      .dna-metric b{font-size:20px}
      .dna-banner{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:10px;border-radius:10px;border:1px solid rgba(245,158,11,.4);background:rgba(245,158,11,.1);margin-top:8px}
      .dna-tl{list-style:none;padding:0;margin:6px 0;display:grid;gap:5px;font-size:12px}
      .dna-tl li{padding:6px 8px;border-radius:8px;background:rgba(148,163,184,.08);display:flex;justify-content:space-between;gap:8px}
      .dna-list-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.18));cursor:pointer;margin-top:6px}
    `;
    doc.head.appendChild(s);
  }

  /* ── Task 3.4: <20s Pre-Trade Assessment Chip Sheet ── */
  function openPreTradeSheet(ctx = {}) {
    const doc = getDoc();
    if (!doc) return Promise.resolve({ cancelled: false, decisionId: null });
    injectStyle();

    const oracle = ctx.oracle || (typeof root?.OracleAnalyst?.getHandoffContext === 'function' ? root.OracleAnalyst.getHandoffContext() : null);
    const aria = ctx.aria || null;
    const sentinel = ctx.sentinel || null;
    const mode = MODES.includes(ctx.accountMode || ctx.account_mode) ? (ctx.accountMode || ctx.account_mode) : 'paper';

    return new Promise(resolve => {
      const existing = doc.getElementById('dnaPreTradeSheet');
      if (existing) existing.remove();

      const selectedReasons = new Set();
      let confidence = 3;
      let emotion = '';

      const wrap = doc.createElement('div');
      wrap.className = 'dna-backdrop';
      wrap.id = 'dnaPreTradeSheet';
      wrap.innerHTML = `<div class="dna-modal" role="dialog" aria-label="Pre-trade decision check">
        <div class="dna-head">
          <h3 class="dna-title">Pre-trade check · ${esc(ctx.label || ctx.symbol || 'Trade')} (${esc(String(ctx.side || '').toUpperCase())})</h3>
          <button type="button" class="dna-close" data-dna-close aria-label="Cancel">×</button>
        </div>
        <p class="dna-sub">Quick &lt;20s process record (${esc(MODE_LABELS[mode] || mode)} mode). Logged before review so broker TTL never expires.</p>
        <div class="dna-ctx">
          <span class="dna-pill">Mode: ${esc(MODE_LABELS[mode] || mode)}</span>
          ${ctx.timeframe ? `<span class="dna-pill">TF: ${esc(ctx.timeframe)}</span>` : ''}
          ${ctx.riskPct != null ? `<span class="dna-pill">Risk: ${esc(ctx.riskPct)}%</span>` : ''}
          ${oracle ? `<span class="dna-pill ok">Oracle: ${esc(oracle.bias || 'n/a')} · ${esc(oracle.regime || 'Uncertain')}</span>` : ''}
          ${aria ? `<span class="dna-pill">ARIA: ${esc(aria.score ?? aria.gatesPassed ?? '?')}/10 ${esc(aria.verdict || '')}</span>` : ''}
          ${sentinel ? `<span class="dna-pill">Sentinel: ${esc(sentinel.status || sentinel.verdict || 'observed')}</span>` : ''}
        </div>
        <span class="dna-lbl">Setup reason (tap 1+)</span>
        <div class="dna-chips" data-dna-reasons>${REASONS.map(r => `<button type="button" class="dna-chip" data-dna-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <span class="dna-lbl">Confidence (1–5)</span>
        <div class="dna-chips" data-dna-conf>${[1, 2, 3, 4, 5].map(n => `<button type="button" class="dna-chip${n === 3 ? ' on' : ''}" data-dna-conf-val="${n}">${n}</button>`).join('')}</div>
        ${emotionalConsent ? `
          <span class="dna-lbl">Emotional state (opt-in consent active)</span>
          <div class="dna-chips" data-dna-emotions>${EMOTIONS.map(em => `<button type="button" class="dna-chip" data-dna-emo="${esc(em)}">${esc(em)}</button>`).join('')}</div>
        ` : '<p class="dna-sub" style="margin-top:10px">Emotional-state tagging is off. Enable consent in Privacy Controls to log feelings.</p>'}
        <label class="dna-lbl" for="dnaPreNote">Invalidation / short note (optional)</label>
        <input id="dnaPreNote" class="dna-input" maxlength="280" placeholder="What proves this idea wrong?" />
        <div class="dna-acts">
          <button type="button" class="dna-btn" data-dna-submit>Log &amp; continue</button>
          <button type="button" class="dna-btn sec" data-dna-cancel>Cancel</button>
        </div>
      </div>`;
      doc.body.appendChild(wrap);

      const cleanup = result => { wrap.remove(); resolve(result); };
      wrap.addEventListener('click', async ev => {
        if (ev.target === wrap) return cleanup({ cancelled: true, decisionId: null });
        const btn = ev.target?.closest?.('button');
        if (!btn) return;
        if (btn.hasAttribute('data-dna-close') || btn.hasAttribute('data-dna-cancel')) {
          return cleanup({ cancelled: true, decisionId: null });
        }
        if (btn.dataset.dnaReason) {
          const r = btn.dataset.dnaReason;
          if (selectedReasons.has(r)) selectedReasons.delete(r); else selectedReasons.add(r);
          btn.classList.toggle('on', selectedReasons.has(r));
          return;
        }
        if (btn.dataset.dnaConfVal) {
          confidence = Number(btn.dataset.dnaConfVal) || 3;
          wrap.querySelectorAll('[data-dna-conf-val]').forEach(b => b.classList.toggle('on', Number(b.dataset.dnaConfVal) === confidence));
          return;
        }
        if (btn.dataset.dnaEmo) {
          emotion = emotion === btn.dataset.dnaEmo ? '' : btn.dataset.dnaEmo;
          wrap.querySelectorAll('[data-dna-emo]').forEach(b => b.classList.toggle('on', b.dataset.dnaEmo === emotion));
          return;
        }
        if (btn.hasAttribute('data-dna-submit')) {
          btn.disabled = true;
          btn.textContent = 'Saving…';
          const note = (wrap.querySelector('#dnaPreNote')?.value || '').trim();
          const reasons = [...selectedReasons];
          const preTrade = {
            reasons,
            reason: reasons.join(', ') || 'Manual plan',
            confidence,
            invalidation: note || (oracle?.invalidation || ''),
            sl: num(ctx.sl),
            tp: num(ctx.tp),
            planned_entry: num(ctx.entry),
            risk_pct: num(ctx.riskPct),
            ...(emotionalConsent && emotion ? { emotion } : {}),
          };
          const tradeSnap = {
            entry: num(ctx.entry),
            sl0: num(ctx.sl),
            tp0: num(ctx.tp),
            tf: ctx.timeframe || '',
            symbol: ctx.symbol || '',
            side: ctx.side || '',
            fromApp: true,
            bars: compactBars(ctx.candles || (typeof ctx.getCandles === 'function' ? ctx.getCandles() : [])),
          };
          try {
            const created = await createDecision({
              account_mode: mode,
              broker_account_id: String(ctx.brokerAccountId || ctx.broker_account_id || '').trim().slice(0, 64),
              symbol: ctx.symbol || 'UNKNOWN',
              timeframe: ctx.timeframe || '',
              side: ctx.side || 'buy',
              status: 'planned',
              pre_trade: preTrade,
              oracle_snapshot: oracle || {},
              aria_snapshot: aria || {},
              trade_snapshot: tradeSnap,
            });
            cleanup({ cancelled: false, decisionId: created.id, record: created.decision });
          } catch (_) {
            cleanup({ cancelled: false, decisionId: null });
          }
        }
      });
    });
  }

  /* Hook called by ctrader-trade.js BEFORE /review (so 60s REVIEW_TTL never expires). */
  async function beforeOrder(ctx = {}) {
    if (!preTradeEnabled) return { cancelled: false, decisionId: null };
    return openPreTradeSheet(ctx);
  }

  /* ── Task 3.6: Unified Post-Trade Process Review Modal ── */
  async function openReviewModal(decisionId, opts = {}) {
    const doc = getDoc();
    if (!doc) return null;
    injectStyle();
    const data = await getDecision(decisionId);
    if (!data || !data.decision) return null;

    const existing = doc.getElementById('dnaReviewModal');
    if (existing) existing.remove();

    const dec = data.decision;
    let rev = data.review;
    const events = data.events || [];
    const snap = dec.trade_snapshot || {};

    const wrap = doc.createElement('div');
    wrap.className = 'dna-backdrop';
    wrap.id = 'dnaReviewModal';

    function paint() {
      const dims = rev?.dimension_scores || {};
      const flags = rev?.detector_flags || [];
      const serious = rev?.serious_violations || [];
      const pnlVal = rev?.pnl ?? snap.pnl;
      const rVal = rev?.r_multiple ?? snap.r_multiple;
      const hasBars = Array.isArray(snap.bars) && snap.bars.length > 0;
      wrap.innerHTML = `<div class="dna-modal" role="dialog" aria-label="Post-trade process review">
        <div class="dna-head">
          <h3 class="dna-title">${esc(dec.symbol)} · ${esc(String(dec.side || '').toUpperCase())} (${esc(MODE_LABELS[dec.account_mode] || dec.account_mode)})</h3>
          <button type="button" class="dna-close" data-dna-rclose aria-label="Close">×</button>
        </div>
        <p class="dna-sub">Process quality is judged separately from trade outcome. A profitable rule-break scores low; a disciplined loss scores high.</p>
        <div class="dna-split">
          <div class="dna-metric" data-dna-process-box>
            <small>Process Quality (${esc(rev?.rubric_version || 'v0.1')})</small>
            <b>${rev ? `${Math.round(rev.process_score)}/100` : 'Unreviewed'}</b>
          </div>
          <div class="dna-metric" data-dna-pnl-box>
            <small>Trade Outcome (Separate)</small>
            <b>${pnlVal != null ? esc(pnlVal >= 0 ? `+$${Number(pnlVal).toFixed(2)}` : `-$${Math.abs(Number(pnlVal)).toFixed(2)}`) : '—'}${rVal != null ? ` (${Number(rVal).toFixed(2)}R)` : ''}</b>
          </div>
        </div>
        ${serious.length ? `<div class="dna-ctx">${serious.map(f => `<span class="dna-pill bad">Serious risk violation: ${esc(f.replace(/_/g, ' '))}</span>`).join('')}</div>` : ''}
        ${flags.length ? `<div class="dna-ctx">${flags.filter(f => !serious.includes(f)).map(f => `<span class="dna-pill warn">${esc(f.replace(/_/g, ' '))}</span>`).join('')}</div>` : (rev ? '<div class="dna-ctx"><span class="dna-pill ok">No rule violations detected</span></div>' : '')}
        ${rev ? DIMENSIONS.map(([k, lbl]) => {
          const val = num(dims[k]) ?? 0;
          return `<div class="dna-bar-row"><div class="dna-bar-head"><span>${esc(lbl)}</span><span>${Math.round(val)}</span></div><div class="dna-bar-track"><div class="dna-bar-fill" style="width:${Math.max(0, Math.min(100, val))}%"></div></div></div>`;
        }).join('') : ''}
        <span class="dna-lbl">Event timeline (${events.length})</span>
        <ul class="dna-tl">${events.length ? events.map(e => `<li><span>${esc(e.event_type)}</span><span>${esc(new Date((e.ts || 0) * 1000).toLocaleTimeString())}</span></li>`).join('') : '<li><span>Planned decision recorded</span><span>—</span></li>'}</ul>
        <label class="dna-lbl" for="dnaReflectInput">Reflection</label>
        <textarea id="dnaReflectInput" class="dna-textarea" rows="3" maxlength="4000" placeholder="Did you follow your entry, stop, and exit rules? What will you keep or adjust next time?">${esc(rev?.reflection || '')}</textarea>
        <div class="dna-acts">
          <button type="button" class="dna-btn" data-dna-rsave>${rev ? 'Update review' : 'Score &amp; save review'}</button>
          ${hasBars || snap.entry != null ? '<button type="button" class="dna-btn sec" data-dna-view-chart>View on Chart</button>' : ''}
        </div>
      </div>`;
    }

    paint();
    doc.body.appendChild(wrap);

    wrap.addEventListener('click', async ev => {
      if (ev.target === wrap) { wrap.remove(); return; }
      const btn = ev.target?.closest?.('button');
      if (!btn) return;
      if (btn.hasAttribute('data-dna-rclose')) { wrap.remove(); return; }
      if (btn.hasAttribute('data-dna-view-chart')) {
        const detail = clone({ decisionId: dec.id, symbol: dec.symbol, timeframe: dec.timeframe || snap.tf, side: dec.side, ...snap });
        if (typeof opts.onViewOnChart === 'function') opts.onViewOnChart(detail);
        else if (typeof chartCallback === 'function') chartCallback(detail);
        try {
          if (typeof root.CustomEvent === 'function') {
            doc.dispatchEvent(new root.CustomEvent('protrader:dna-view-chart', { detail }));
          }
        } catch (_) {}
        return;
      }
      if (btn.hasAttribute('data-dna-rsave')) {
        btn.disabled = true;
        btn.textContent = 'Scoring…';
        const reflection = (wrap.querySelector('#dnaReflectInput')?.value || '').trim();
        try {
          const res = await submitReview(dec.id, { reflection });
          rev = res.review || rev;
          paint();
          if (typeof opts.onSaved === 'function') opts.onSaved(rev);
        } catch (_) {
          btn.disabled = false;
          btn.textContent = 'Retry save';
        }
      }
    });
    return data;
  }

  /* ── Task 3.8 & 3.9: Decision DNA v0 Dashboard ── */
  async function renderDashboard(container, opts = {}) {
    const doc = getDoc();
    const el = typeof container === 'string' ? doc?.getElementById(container) || doc?.querySelector(container) : container;
    if (!el) return null;
    injectStyle();
    lastDashContainer = el;
    lastDashOpts = { ...(lastDashOpts || {}), ...opts };
    delete lastDashOpts._preserveManual;
    if (!opts._preserveManual) {
      if (opts.mode === 'all' || (opts.mode && MODES.includes(opts.mode))) activeMode = opts.mode;
      if (opts.brokerAccountId !== undefined) {
        activeBrokerAccountId = String(opts.brokerAccountId || '').trim();
        scopeToAccount = true;
      }
      if (opts.accountLabel !== undefined) activeAccountLabel = String(opts.accountLabel || '').trim();
    }

    const queryAcctId = (activeMode !== 'all' && scopeToAccount && activeBrokerAccountId) ? activeBrokerAccountId : '';
    // decisions not to trade (stand-aside-v1.js) are shown beside the score and never in it
    const paperView = activeMode === 'paper' || activeMode === 'all', SA = paperView && root.StandAside, SP = root.StandAsidePatterns;
    const [profile, listRes, asides] = await Promise.all([
      getDnaProfile(activeMode, queryAcctId),
      listDecisions({ mode: activeMode, brokerAccountId: queryAcctId, limit: 25, days: 90 }),
      SA && SP ? SA.list().catch(() => null) : [],
    ]);
    const decisions = listRes.decisions || [];
    const interventions = profile.interventions || [];
    const TAB_MODES = [...MODES, 'all'];
    const TAB_LABELS = { ...MODE_LABELS, all: 'All accounts' };
    const modeTitle = (queryAcctId && activeAccountLabel) ? activeAccountLabel : (TAB_LABELS[activeMode] || activeMode);

    const tabsHtml = `<div class="dna-tabs" role="tablist" aria-label="Account mode">${TAB_MODES.map(m =>
      `<button type="button" class="dna-tab${m === activeMode ? ' active' : ''}" role="tab" aria-selected="${m === activeMode}" data-dna-mode="${m}">${esc(TAB_LABELS[m])}</button>`
    ).join('')}</div>`;

    const acctScopeHtml = (activeBrokerAccountId && (activeMode === 'demo' || activeMode === 'live'))
      ? `<div class="dna-ctx" style="margin-bottom:8px" role="group" aria-label="Account scope">
          <button type="button" class="dna-chip${scopeToAccount ? ' on' : ''}" data-dna-scope="exact">${esc(activeAccountLabel || ('Account #' + activeBrokerAccountId))}</button>
          <button type="button" class="dna-chip${!scopeToAccount ? ' on' : ''}" data-dna-scope="mode">All ${esc(MODE_LABELS[activeMode])} accounts</button>
        </div>`
      : '';

    const sampleBanner = profile.insufficient_data
      ? `<div class="dna-card" data-dna-insufficient="1"><strong>Building your ${esc(modeTitle)} Decision DNA (${profile.sample_size}/${profile.min_sample_size})</strong><p class="dna-sub" style="margin:4px 0 0">${esc(profile.notice)}</p></div>`
      : `<div class="dna-card" data-dna-ready="1"><strong>${esc(modeTitle)} Decision DNA · ${profile.process_score != null ? Math.round(profile.process_score) : '—'}/100</strong><p class="dna-sub" style="margin:4px 0 0">${esc(profile.notice)} Rubric ${esc(profile.rubric_version)}.</p></div>`;

    const dimsHtml = `<div class="dna-card"><strong>6 Process Dimensions</strong>${DIMENSIONS.map(([k, lbl, wt]) => {
      const val = num(profile.dimensions?.[k]);
      return `<div class="dna-bar-row"><div class="dna-bar-head"><span>${esc(lbl)} <small>(${wt}%)</small></span><span>${val != null ? `${Math.round(val)}/100` : '—'}</span></div><div class="dna-bar-track"><div class="dna-bar-fill" style="width:${val != null ? Math.max(0, Math.min(100, val)) : 0}%"></div></div></div>`;
    }).join('')}</div>`;

    const trendsHtml = `<div class="dna-card"><strong>Rolling Process Trends (20 / 50 / 100 trades)</strong><div class="dna-ctx" style="margin-top:8px">${[20, 50, 100].map(w => {
      const t = profile.trends?.[String(w)] || {};
      const delta = t.delta_vs_prior != null ? ` (${t.delta_vs_prior >= 0 ? '+' : ''}${t.delta_vs_prior})` : '';
      return `<span class="dna-pill${t.available ? ' ok' : ''}">${w}T: ${t.avg_process_score != null ? `${Math.round(t.avg_process_score)}${delta}` : `0/${w}`}</span>`;
    }).join('')}</div></div>`;

    const intHtml = `<div class="dna-card"><strong>Advisory Behaviour Interventions</strong><p class="dna-sub" style="margin:4px 0">Deterministic reminders only — never blocks orders and never sent to AI.</p>${interventions.map(iv => `
      <div class="dna-banner" data-dna-intervention="${esc(iv.key)}" style="opacity:${iv.enabled ? 1 : 0.55}">
        <div><strong>${esc(iv.title)}</strong> ${iv.active ? '<span class="dna-pill warn">Active</span>' : ''}<div class="dna-sub" style="margin:4px 0 0">${esc(iv.recommendation)}</div></div>
        <button type="button" class="dna-chip${iv.enabled ? ' on' : ''}" data-dna-toggle-iv="${esc(iv.key)}" data-dna-iv-next="${iv.enabled ? '0' : '1'}">${iv.enabled ? 'On' : 'Off'}</button>
      </div>
    `).join('')}</div>`;

    const recentHtml = `<div class="dna-card"><strong>Recent ${esc(modeTitle)} Decisions (${decisions.length})</strong>${decisions.length ? decisions.map(d => {
      const rev = d.review_summary;
      return `<div class="dna-list-row" data-dna-open-review="${esc(d.id)}">
        <span><b>${esc(d.symbol)}</b> ${esc(String(d.side || '').toUpperCase())}${d.timeframe ? ` <span class="dna-pill">${esc(String(d.timeframe).toUpperCase())}</span>` : ''} · <small>${esc(d.status)}</small></span>
        <span>${rev ? `<b>${Math.round(rev.process_score)}/100</b>` : '<small>Review →</small>'}</span>
      </div>`;
    }).join('') : '<p class="dna-sub" style="margin:6px 0 0">No decisions recorded for this account yet.</p>'}</div>`;

    const sn = asides && asides.length ? SP.summarize(asides, [], () => '').n : null;
    const asideHtml = asides && !asides.length ? '' : `<div class="dna-card" data-dna-asides><strong>When you stood aside${activeMode === 'all' ? ' · Paper' : ''}</strong><p class="dna-sub" style="margin:4px 0 8px">${sn
      ? `${sn.all} decision${sn.all === 1 ? '' : 's'} not to trade. ${sn.checked ? `The checks supported ${sn.supported} of the ${sn.checked} reasons they could test.` : 'None could be checked yet.'} Not part of the score above.`
      : 'Your Stand Aside entries could not be loaded.'}</p>${sn ? '<button type="button" class="dna-btn sec" data-dna-asides-open>See the patterns</button>' : ''}</div>`;

    el.innerHTML = `<div class="dna-dash" data-dna-dashboard="${esc(activeMode)}">${tabsHtml}${acctScopeHtml}${sampleBanner}${dimsHtml}${trendsHtml}${asideHtml}${intHtml}${recentHtml}</div>`;

    if (!el._dnaBound) {
      el._dnaBound = true;
      el.addEventListener('click', async ev => {
        if (ev.target?.closest?.('[data-dna-asides-open]')) { root.JV3?.open({ patterns: true }); return; }
        const scopeBtn = ev.target?.closest?.('[data-dna-scope]');
        if (scopeBtn) {
          scopeToAccount = scopeBtn.dataset.dnaScope === 'exact';
          await renderDashboard(el, { ...(lastDashOpts || opts), _preserveManual: true });
          return;
        }
        const modeBtn = ev.target?.closest?.('[data-dna-mode]');
        if (modeBtn) {
          activeMode = modeBtn.dataset.dnaMode;
          await renderDashboard(el, { ...(lastDashOpts || opts), _preserveManual: true });
          return;
        }
        const ivBtn = ev.target?.closest?.('[data-dna-toggle-iv]');
        if (ivBtn) {
          await setInterventionFlag(ivBtn.dataset.dnaToggleIv, ivBtn.dataset.dnaIvNext === '1');
          await renderDashboard(el, { ...(lastDashOpts || opts), _preserveManual: true });
          return;
        }
        const row = ev.target?.closest?.('[data-dna-open-review]');
        if (row) {
          await openReviewModal(row.dataset.dnaOpenReview, {
            onViewOnChart: opts.onViewOnChart,
            onSaved: () => renderDashboard(el, { ...(lastDashOpts || opts), _preserveManual: true }),
          });
        }
      });
    }
    return profile;
  }

  async function syncActiveAccount(ctx = {}) {
    if (ctx.mode === 'all' || (ctx.mode && MODES.includes(ctx.mode))) activeMode = ctx.mode;
    if (ctx.brokerAccountId !== undefined) activeBrokerAccountId = String(ctx.brokerAccountId || '').trim();
    if (ctx.accountLabel !== undefined) activeAccountLabel = String(ctx.accountLabel || '').trim();
    scopeToAccount = true;
    if (lastDashContainer && lastDashContainer.isConnected) {
      return await renderDashboard(lastDashContainer, {
        ...(lastDashOpts || {}),
        mode: activeMode,
        brokerAccountId: activeBrokerAccountId,
        accountLabel: activeAccountLabel,
      });
    }
    return null;
  }

  return {
    MODES,
    DIMENSIONS,
    REASONS,
    EMOTIONS,
    MIN_SAMPLE_SIZE: MIN_SAMPLE,
    compactBars,
    injectStyle,
    createDecision,
    listDecisions,
    getDecision,
    addEvent,
    submitReview,
    getDnaProfile,
    getInterventions,
    setInterventionFlag,
    beforeOrder,
    openPreTradeSheet,
    openReviewModal,
    renderDashboard,
    syncActiveAccount,
    setChartCallback: fn => { chartCallback = typeof fn === 'function' ? fn : null; },
    setEmotionalConsent: val => { emotionalConsent = Boolean(val); },
    getEmotionalConsent: () => emotionalConsent,
    setPreTradePromptEnabled: val => { preTradeEnabled = Boolean(val); },
    getBackendMode: () => lastBackendMode,
    _resetLocalForTest: () => saveLocal({ decisions: [], events: [], reviews: {}, flags: { revenge_trading: true, premature_entries: true, excessive_risk: true } }),
  };
});
