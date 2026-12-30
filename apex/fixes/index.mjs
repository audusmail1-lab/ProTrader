/* Repairs to the APEX engine, kept outside its build.

   APEX is delivered as built files (apex/server/dist), so a repair made in them is lost at the next build. These are put
   on when the engine starts (apex/run.mjs), on its classes, by name. If a new build renames something, that repair is
   reported as "not on" and the engine still runs as built: `report` says which ones are on, and tests/apex-fixes.test.cjs
   checks each one against the build in the repository.

   1 prices          a trade is judged on prices that came after it, not on the whole candle it was opened in
   2 limits          on a broker account a limit order is sent when price gets there (it was kept inside APEX and never sent)
   3 spread          practice trades pay the spread, as real ones do
   4 day             the automatic daily stop ends with the day; a kill switch pressed by hand stays
   5 examples        the example trades APEX ships with are not counted as results
   6 news            the news pause uses the real calendar, not fixed daily hours
   7 markets         on a broker account APEX does not set trades on markets that account cannot trade
   8 account_lock    opening APEX from ProTrader never switches away from the account locked inside APEX
   9 account_state   persists active/locked account, all account ledgers & starting baselines to APEX_DATA_DIR
   10 account_journal tags, isolates & persists per-account trade history, syncs real cTrader closed deals & builds progressReport */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const report = { on: [], off: [] };

const isLive = (engine) => engine.portfolio?.feedSource === 'DERIV_LIVE';
const isBroker = (engine) => Boolean(engine.portfolio?.activeAccountKind) && engine.portfolio.activeAccountKind !== 'paper';
const isExample = (e) => String(e?.id ?? '').startsWith('jrn-seed-');
const AUTO_STOP = 'Auto Circuit Breaker';
const GAP_MS = 90_000;
const FIX_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEAL_SYNC_MIN_MS = 45_000;

function getAccountsStateFile(brain) {
  const dir = brain?.storagePath
    ? path.dirname(brain.storagePath)
    : (process.env.APEX_DATA_DIR || path.resolve(FIX_DIR, '..', 'data'));
  return path.join(dir, 'apex-accounts-state.json');
}

function defaultStartingBalance(acc) {
  if (typeof acc?.startingBalance === 'number' && Number.isFinite(acc.startingBalance) && acc.startingBalance > 0) {
    return acc.startingBalance;
  }
  if (acc?.id === 'paper-prop-50k') return 50000;
  if (acc?.id === 'ctrader-live') return acc.balance > 0 ? acc.balance : 5000;
  return acc?.balance > 0 ? acc.balance : 10000;
}

function matchesAccount(entry, ledger) {
  if (!entry || !ledger || isExample(entry)) return false;
  if (entry.accountId) return String(entry.accountId) === String(ledger.id);
  if (entry.ctraderAccountId && ledger.ctraderAccountId) {
    return String(entry.ctraderAccountId) === String(ledger.ctraderAccountId);
  }
  const looksCtrader = Boolean(entry.brokerPositionId) || String(entry.notes ?? '').includes('cTrader');
  if (looksCtrader) return ledger.id === 'ctrader-demo';
  return ledger.id === 'paper-primary';
}

function isDuplicateEntry(existing, candidate) {
  if (!existing || !candidate) return false;
  if (existing.id && candidate.id && String(existing.id) === String(candidate.id)) return true;
  if (existing.accountId && candidate.accountId && String(existing.accountId) !== String(candidate.accountId)) {
    return false;
  }
  if (existing.dealId && candidate.dealId && String(existing.dealId) === String(candidate.dealId)) return true;
  if (existing.brokerPositionId && candidate.brokerPositionId
      && String(existing.brokerPositionId) === String(candidate.brokerPositionId)
      && candidate.source === 'CTRADER' && existing.source === 'CTRADER'
      && (!existing.dealId || !candidate.dealId || String(existing.dealId) === String(candidate.dealId))) {
    return true;
  }
  return false;
}

function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function serializeAccountsState(engine, journal, brain) {
  if (!engine || !engine.accounts) return null;
  engine.saveCurrentToLedger?.();
  const accountsObj = {};
  for (const [id, acc] of engine.accounts.entries()) {
    const startBal = defaultStartingBalance(acc);
    acc.startingBalance = startBal;
    const isPaper = acc.kind === 'paper';
    accountsObj[id] = {
      id: acc.id,
      label: acc.label,
      kind: acc.kind,
      brokerLabel: acc.brokerLabel,
      startingBalance: Number(startBal.toFixed(2)),
      balance: Number((acc.balance ?? 0).toFixed(2)),
      todayPnl: Number((acc.todayPnl ?? 0).toFixed(2)),
      todayTrades: Number(acc.todayTrades ?? 0),
      tradingDayUtc: acc.tradingDayUtc ?? new Date().toISOString().slice(0, 10),
      positions: isPaper && Array.isArray(acc.positions) ? acc.positions.filter((p) => !p.brokerPositionId) : [],
      pendingOrders: isPaper && Array.isArray(acc.pendingOrders) ? acc.pendingOrders : [],
      rights: acc.rights ? { ...acc.rights } : undefined,
      syncedFromProTrader: Boolean(acc.syncedFromProTrader),
      ctraderAccountId: acc.ctraderAccountId ?? null,
      ctraderAccountNumber: acc.ctraderAccountNumber ?? null,
      ctraderBrokerName: acc.ctraderBrokerName ?? null,
      brokerAuthorized: Boolean(acc.brokerAuthorized),
      maxLots: acc.maxLots ?? null,
      lastVisitedAt: acc.lastVisitedAt ?? 0,
      baselineSetAt: acc.baselineSetAt ?? 0,
    };
  }
  const rawEntries = Array.isArray(journal?.entries) ? journal.entries : [];
  const entries = rawEntries.filter((e) => !isExample(e)).slice(0, 500);
  return {
    version: 1,
    savedAt: Date.now(),
    activeAccountId: engine.activeAccountId,
    lockedAccountId: engine.__lockedAccountId ?? engine.activeAccountId,
    accounts: accountsObj,
    journalEntries: entries,
    brainStorageDir: brain?.storagePath ? path.dirname(brain.storagePath) : null,
  };
}

function saveAccountsState(engine, journal, brain) {
  try {
    if (brain && brain.persistToDisk === false) return;
    const filePath = getAccountsStateFile(brain);
    const payload = serializeAccountsState(engine, journal, brain);
    if (!payload) return;
    atomicWriteJson(filePath, payload);
  } catch {
    // ignore read-only fs errors
  }
}

function restoreAccountsState(engine, journal, brain) {
  if (engine.__accountsStateLoaded) return false;
  engine.__accountsStateLoaded = true;
  if (brain && brain.persistToDisk === false) return false;
  try {
    const filePath = getAccountsStateFile(brain);
    if (!fs.existsSync(filePath)) return false;
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!saved || typeof saved !== 'object' || !saved.accounts) return false;

    for (const [id, s] of Object.entries(saved.accounts)) {
      const target = engine.accounts.get(id);
      if (!target || !s || typeof s !== 'object') continue;
      if (typeof s.label === 'string' && s.label.trim()) target.label = s.label;
      if (typeof s.brokerLabel === 'string' && s.brokerLabel.trim()) target.brokerLabel = s.brokerLabel;
      if (typeof s.startingBalance === 'number' && Number.isFinite(s.startingBalance) && s.startingBalance > 0) {
        target.startingBalance = Number(s.startingBalance.toFixed(2));
      }
      if (typeof s.balance === 'number' && Number.isFinite(s.balance)) {
        target.balance = Number(s.balance.toFixed(2));
      }
      if (typeof s.todayPnl === 'number' && Number.isFinite(s.todayPnl)) {
        target.todayPnl = Number(s.todayPnl.toFixed(2));
      }
      if (typeof s.todayTrades === 'number' && Number.isFinite(s.todayTrades)) {
        target.todayTrades = s.todayTrades;
      }
      if (typeof s.tradingDayUtc === 'string') target.tradingDayUtc = s.tradingDayUtc;
      if (s.rights && typeof s.rights === 'object') {
        target.rights = { ...target.rights, ...s.rights };
      }
      target.syncedFromProTrader = Boolean(s.syncedFromProTrader);
      if (s.ctraderAccountId) target.ctraderAccountId = String(s.ctraderAccountId);
      if (s.ctraderAccountNumber) target.ctraderAccountNumber = String(s.ctraderAccountNumber);
      if (s.ctraderBrokerName) target.ctraderBrokerName = String(s.ctraderBrokerName);
      if (typeof s.maxLots === 'number' && Number.isFinite(s.maxLots)) target.maxLots = s.maxLots;
      if (typeof s.lastVisitedAt === 'number') target.lastVisitedAt = s.lastVisitedAt;
      if (typeof s.baselineSetAt === 'number') target.baselineSetAt = s.baselineSetAt;
      if (target.kind === 'paper') {
        if (Array.isArray(s.positions)) {
          target.positions = s.positions.filter((p) => !p.brokerPositionId).map((p) => ({ ...p }));
        }
        if (Array.isArray(s.pendingOrders)) {
          target.pendingOrders = s.pendingOrders.map((o) => ({ ...o }));
        }
      }
    }

    if (Array.isArray(saved.journalEntries) && journal && Array.isArray(journal.entries)) {
      const merged = [];
      for (const e of [...saved.journalEntries, ...journal.entries]) {
        if (isExample(e)) continue;
        if (merged.some((x) => isDuplicateEntry(x, e))) continue;
        merged.push(e);
      }
      merged.sort((a, b) => Number(b.closedAt ?? b.timestamp ?? 0) - Number(a.closedAt ?? a.timestamp ?? 0));
      journal.entries = merged.slice(0, 500);
    }

    const desiredId =
      saved.lockedAccountId && engine.accounts.has(saved.lockedAccountId)
        ? saved.lockedAccountId
        : saved.activeAccountId && engine.accounts.has(saved.activeAccountId)
          ? saved.activeAccountId
          : engine.activeAccountId;
    if (desiredId && engine.accounts.has(desiredId)) {
      engine.__lockedAccountId = desiredId;
      engine.__restoringAccountState = true;
      const origSave = engine.saveCurrentToLedger;
      engine.saveCurrentToLedger = () => {};
      try {
        engine.selectAccount(desiredId, { skipSaveCurrent: true });
      } finally {
        engine.saveCurrentToLedger = origSave;
        engine.__restoringAccountState = false;
      }
      engine.syncDailyStatsFromJournal?.();
    }
    return true;
  } catch {
    return false;
  }
}

function buildProgressReport(engine, journal) {
  engine.saveCurrentToLedger?.();
  const ledger = engine.accounts.get(engine.activeAccountId);
  if (!ledger) return null;
  const p = engine.getPortfolio();
  const rc = engine.getRiskConfig();
  const positions = engine.getPositions();
  const entries = (journal?.getEntries?.() ?? []).filter((e) => matchesAccount(e, ledger));
  const executed = entries.filter(
    (e) => e.action === 'EXECUTED' && (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'),
  );
  const wins = executed.filter((e) => e.outcome === 'WIN');
  const losses = executed.filter((e) => e.outcome === 'LOSS');
  const breakevens = executed.length - wins.length - losses.length;
  const winRate = executed.length > 0 ? Number(((wins.length / executed.length) * 100).toFixed(1)) : 0;
  const grossProfit = Number(executed.filter((e) => (e.pnlDollars ?? 0) > 0).reduce((s, e) => s + (e.pnlDollars ?? 0), 0).toFixed(2));
  const grossLoss = Number(Math.abs(executed.filter((e) => (e.pnlDollars ?? 0) < 0).reduce((s, e) => s + (e.pnlDollars ?? 0), 0)).toFixed(2));
  const profitFactor = grossLoss === 0 ? (grossProfit > 0 ? 4.0 : 0) : Number((grossProfit / grossLoss).toFixed(2));
  const totalClosedPnl = Number(executed.reduce((s, e) => s + (e.pnlDollars ?? 0), 0).toFixed(2));
  const avgR = executed.length > 0
    ? Number((executed.reduce((s, e) => s + (e.rMultiple ?? 0), 0) / executed.length).toFixed(2))
    : 0;
  const expectancyDollars = executed.length > 0 ? Number((totalClosedPnl / executed.length).toFixed(2)) : 0;
  const pnlVals = executed.map((e) => e.pnlDollars ?? 0);
  const bestTradeDollars = pnlVals.length ? Number(Math.max(...pnlVals).toFixed(2)) : 0;
  const worstTradeDollars = pnlVals.length ? Number(Math.min(...pnlVals).toFixed(2)) : 0;
  const startingBalance = Number(defaultStartingBalance(ledger).toFixed(2));
  const currentBalance = Number((p.balance ?? ledger.balance ?? 0).toFixed(2));
  const currentEquity = Number((p.equity ?? currentBalance).toFixed(2));
  const netPnlDollars = Number((currentEquity - startingBalance).toFixed(2));
  const netPnlPct = startingBalance > 0 ? Number(((netPnlDollars / startingBalance) * 100).toFixed(2)) : 0;
  const lastTradeAt = executed.reduce((m, e) => Math.max(m, Number(e.closedAt ?? e.timestamp ?? 0)), 0);
  const lastVisitedAt = Number(ledger.lastVisitedAt ?? 0);
  const newSince = lastVisitedAt > 0
    ? executed.filter((e) => Number(e.closedAt ?? e.timestamp ?? 0) > lastVisitedAt)
    : [];

  const isBrokerAcc = ledger.kind !== 'paper';
  const authorized = isBrokerAcc ? Boolean(ledger.brokerAuthorized) : Boolean(ledger.rights?.managementAuthorized ?? true);
  let status = 'ARMED_RUNNING';
  let statusReason = `Locked on ${ledger.label} — executing automatically.`;
  if (p.killSwitchEngaged) {
    status = 'PAUSED';
    statusReason = p.killSwitchReason || 'Kill switch engaged — new entries paused.';
  } else if (!authorized) {
    status = 'NOT_AUTHORIZED';
    statusReason = 'Broker account is not armed. Authorize it inside Accts to execute & track trades.';
  } else if (rc.maxDailyTrades > 0 && p.todayTrades >= rc.maxDailyTrades) {
    status = 'PAUSED';
    statusReason = `Daily trade cap reached (${p.todayTrades}/${rc.maxDailyTrades}). Resets at 00:00 UTC.`;
  } else if (p.executionMode === 'SHADOW') {
    status = 'SHADOW_ONLY';
    statusReason = 'SHADOW mode active — logging signals without opening trades.';
  } else if (p.executionMode === 'COPILOT') {
    status = 'COPILOT_READY';
    statusReason = 'Co-Pilot active — awaiting 1-click confirmation on approved setups.';
  }

  return {
    accountId: ledger.id,
    accountLabel: ledger.label,
    kind: ledger.kind,
    ctraderAccountId: ledger.ctraderAccountId ?? null,
    ctraderAccountNumber: ledger.ctraderAccountNumber ?? null,
    brokerName: ledger.ctraderBrokerName ?? ledger.brokerLabel,
    locked: engine.__lockedAccountId === ledger.id,
    status,
    statusReason,
    startingBalance,
    currentBalance,
    currentEquity,
    floatingPnl: Number((currentEquity - currentBalance).toFixed(2)),
    netPnlDollars,
    netPnlPct,
    todayPnl: Number((p.todayPnl ?? 0).toFixed(2)),
    todayTrades: Number(p.todayTrades ?? 0),
    maxDailyTrades: Number(rc.maxDailyTrades ?? 0),
    dailyLossLimit: Number(rc.maxDailyLossDollars ?? 0),
    dailyLossRemaining: Number((p.dailyLossRemaining ?? 0).toFixed(2)),
    totalTrades: executed.length,
    wins: wins.length,
    losses: losses.length,
    breakevens,
    winRate,
    profitFactor,
    avgR,
    expectancyDollars,
    grossProfit,
    grossLoss,
    bestTradeDollars,
    worstTradeDollars,
    openPositionsCount: positions.length,
    lastTradeAt,
    lastBrokerSyncAt: ledger.lastBrokerSyncAt ?? null,
    lastBrokerError: ledger.lastBrokerError ?? null,
    lastVisitedAt,
    baselineSetAt: Number(ledger.baselineSetAt ?? 0),
    sinceLastVisit: {
      tradesCount: newSince.length,
      wins: newSince.filter((e) => e.outcome === 'WIN').length,
      losses: newSince.filter((e) => e.outcome === 'LOSS').length,
      netPnlDollars: Number(newSince.reduce((s, e) => s + (e.pnlDollars ?? 0), 0).toFixed(2)),
    },
  };
}

function computeAnalyticsForEntries(entries) {
  const closed = entries.filter(
    (e) => e.action === 'EXECUTED' && (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'),
  );
  const skipped = entries.filter((e) => e.action !== 'EXECUTED');
  const wins = closed.filter((e) => e.outcome === 'WIN');
  const losses = closed.filter((e) => e.outcome === 'LOSS');
  const winRate = closed.length > 0 ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0;
  const totalR = closed.reduce((acc, e) => acc + (e.rMultiple ?? 0), 0);
  const expectancyR = closed.length > 0 ? Number((totalR / closed.length).toFixed(2)) : 0;
  const grossWin = closed.filter((e) => (e.pnlDollars ?? 0) > 0).reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0);
  const grossLoss = Math.abs(closed.filter((e) => (e.pnlDollars ?? 0) < 0).reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0));
  const profitFactor = grossLoss === 0 ? (grossWin > 0 ? 4.0 : 0) : Number((grossWin / grossLoss).toFixed(2));
  const netPnlDollars = Number(closed.reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0).toFixed(2));
  const avgWinR = wins.length > 0 ? Number((wins.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / wins.length).toFixed(2)) : 0;
  const avgLossR = losses.length > 0 ? Number((losses.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / losses.length).toFixed(2)) : 0;
  let equity = 10000, peak = equity, maxDd = 0;
  for (const t of [...closed].reverse()) {
    equity += t.pnlDollars ?? 0;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }
  return {
    totalClosedTrades: closed.length,
    totalSkippedSetups: skipped.length,
    winRate,
    profitFactor,
    expectancyR,
    netPnlDollars,
    avgWinR,
    avgLossR,
    maxDrawdownPct: Number(maxDd.toFixed(2)),
  };
}

/** Wraps `proto[name]`, or says that it could not. `make` gets the original and returns the replacement. */
function wrap(fix, proto, names, make) {
  const missing = names.filter((n) => typeof proto?.[n] !== 'function');
  if (missing.length) { report.off.push(`${fix} (${missing.join(', ')} not found)`); return; }
  const next = make(proto);
  for (const n of names) if (next[n]) proto[n] = next[n];
  report.on.push(fix);
}

export function applyFixes({ ExecutionEngine, ApexCoordinator, JournalLearner, MacroNewsShield, CTraderBridgeClient, getTypicalSpread }) {
  if (ExecutionEngine.prototype.__ptFixed) return report;
  Object.defineProperty(ExecutionEngine.prototype, '__ptFixed', { value: true });
  const spreadOf = (s) => { const v = getTypicalSpread?.(s); return Number.isFinite(v) && v > 0 ? v : 0; };

  // 1 + 2: what the market did since the last price, and limit orders
  wrap('prices', ExecutionEngine.prototype, ['processMarketCandle'], (p) => {
    const was = p.processMarketCandle;
    return {
      processMarketCandle(symbol, candle, atr, tech, isBarClose = false, policy) {
        if (!isLive(this)) return was.call(this, symbol, candle, atr, tech, isBarClose, policy);   // replay hands over whole candles
        const seen = (this.__seen ??= new Map()), before = seen.get(symbol), now = Date.now(), at = candle.close;
        const open = this.positions.find((x) => x.symbol === symbol);
        const from = before?.price ?? open?.currentPrice ?? at;
        seen.set(symbol, { price: at, ms: now });
        const step = { ...candle, open: from, high: Math.max(from, at), low: Math.min(from, at), close: at };
        const filled = this.__limits?.(symbol, step, isBarClose);
        if (filled !== undefined) { step.open = filled; step.high = Math.max(filled, at); step.low = Math.min(filled, at); }   // only what came after the fill
        // After a gap a stop fills where the market is, not where the stop was.
        if (open && !open.brokerPositionId && now - (before?.ms ?? 0) > GAP_MS) {
          const past = open.direction === 'SELL' ? at > open.stopLoss : at < open.stopLoss;
          if (past) open.stopLoss = at;
        }
        // The engine's own look at its limit orders is kept out of it: it would fill them again, its own way.
        const resting = this.pendingOrders; this.pendingOrders = [];
        try { return was.call(this, symbol, step, atr, tech, isBarClose, policy); }
        finally { this.pendingOrders = resting.concat(this.pendingOrders); }
      },
    };
  });

  wrap('limits', ExecutionEngine.prototype, ['placeLimitOrder', 'executeApprovedPlan'], (p) => {
    const place = p.placeLimitOrder;
    /** Takes this market's limit orders off the engine's own list before it looks: it fills them on prices from before
        they were set, and on a broker account it fills them without telling the broker. */
    p.__limits = function (symbol, step, isBarClose) {
      const mine = this.pendingOrders.filter((o) => o.symbol === symbol);
      if (!mine.length) return;
      const keep = [], broker = isBroker(this), cost = broker ? 0 : spreadOf(symbol);
      let filled;
      for (const o of mine) {
        const reached = o.direction === 'SELL' ? step.high >= o.limitPrice + cost : step.low <= o.limitPrice - cost;
        const free = !this.positions.some((x) => x.symbol === symbol) && !this.portfolio.killSwitchEngaged
          && this.positions.length < this.riskConfig.maxConcurrentPositions && this.portfolio.todayTrades < this.riskConfig.maxDailyTrades;
        const alive = o.direction === 'SELL' ? step.close < o.stopLoss : step.close > o.stopLoss;
        if (reached && broker && !alive) continue;                         // already past the stop: nothing to send
        if (reached && free) {
          const plan = { ...(o.plan ?? {}), symbol: o.symbol, direction: o.direction, setupName: o.setupName, entryPrice: o.limitPrice,
            stopLoss: o.stopLoss, takeProfit1: o.takeProfit1, takeProfit2: o.takeProfit2, lotSize: o.lotSize, riskDollars: o.riskDollars, entryType: 'LIMIT' };
          const order = { plan: { ...plan, setupName: `${o.setupName} (Limit Fill)` }, decision: { ...(o.decision ?? {}), id: o.decisionId },
            ariaScore: o.ariaScore, session: o.session, oracleAgreed: o.oracleAgreed, candleTime: step.time };
          if (broker) (this.__reached ??= []).push(order);                 // the coordinator sends it, once
          else { this.executeApprovedPlan({ ...order, __limit: true }); this.__opened = true; filled = o.limitPrice; }
          continue;
        }
        if (isBarClose) o.expiresInBars -= 1;
        if (o.expiresInBars > 0) keep.push(o);
      }
      this.pendingOrders = [...this.pendingOrders.filter((o) => o.symbol !== symbol), ...keep];
      return filled;
    };
    return {
      placeLimitOrder(params) {
        const order = place.call(this, params), kept = this.pendingOrders.find((o) => o.id === order.id) ?? order;
        kept.plan = params.plan; kept.decision = { id: params.decision?.id };
        return order;
      },
    };
  });

  wrap('spread', ExecutionEngine.prototype, ['executeApprovedPlan'], (p) => {
    const was = p.executeApprovedPlan;
    return {
      executeApprovedPlan(params) {
        const paid = params.brokerFill || params.__limit || !isLive(this) ? 0 : spreadOf(params.plan.symbol);
        if (!paid) return was.call(this, params);
        const plan = { ...params.plan, entryPrice: params.plan.entryPrice + (params.plan.direction === 'SELL' ? -paid : paid) };
        return was.call(this, { ...params, plan });
      },
    };
  });

  wrap('day', ExecutionEngine.prototype, ['ensureUtcDayFresh', 'setKillSwitch'], (p) => {
    const was = p.ensureUtcDayFresh;
    return {
      ensureUtcDayFresh(nowMs) {
        const rolled = was.call(this, nowMs);
        if (rolled && this.portfolio.killSwitchEngaged && String(this.portfolio.killSwitchReason ?? '').startsWith(AUTO_STOP)) {
          this.setKillSwitch(false);
          this.recomputePortfolio?.();
        }
        return rolled;
      },
    };
  });

  wrap('examples', JournalLearner.prototype, ['getEntries', 'hydrate', 'computeAnalytics'], (p) => {
    const clean = new WeakSet(), out = {};
    const purge = (j) => { if (clean.has(j) || !Array.isArray(j.entries)) return; j.entries = j.entries.filter((e) => !isExample(e)); clean.add(j); };
    for (const n of ['getEntries', 'computeAnalytics']) { const was = p[n]; out[n] = function (...a) { purge(this); return was.apply(this, a); }; }
    const hydrate = p.hydrate; out.hydrate = function (...a) { const r = hydrate.apply(this, a); clean.delete(this); purge(this); return r; };
    return out;
  });

  wrap('news', MacroNewsShield.prototype, ['seedDailyMacroCalendar', 'loadProTraderEconCalendar', 'evaluateForSymbol'], (p) => {
    const load = p.loadProTraderEconCalendar, look = p.evaluateForSymbol;
    const byHand = (e) => String(e?.id ?? '').startsWith('news-man-');
    return {
      seedDailyMacroCalendar() { this.events = []; },                      // those four hours were made up
      loadProTraderEconCalendar() { this.events = (this.events ?? []).filter(byHand); load.call(this); this.__newsDay = new Date().toISOString().slice(0, 10); },
      evaluateForSymbol(symbol, ...rest) {
        if (this.__newsDay !== new Date().toISOString().slice(0, 10)) this.loadProTraderEconCalendar();
        return look.call(this, symbol, ...rest);
      },
    };
  });

  wrap('markets', ApexCoordinator.prototype, ['evaluateSymbolDesk', 'dispatchPlanExecution', 'flushBrokerSyncActions'], (p) => {
    const look = p.evaluateSymbolDesk, send = p.dispatchPlanExecution, flush = p.flushBrokerSyncActions;
    return {
      evaluateSymbolDesk(symbol, allowAutoExecute, ...rest) {
        const canTrade = !isBroker(this.execution) || this.ctrader?.isSymbolSupported?.(symbol) !== false;
        return look.call(this, symbol, Boolean(allowAutoExecute) && canTrade, ...rest);
      },
      /** One order at a time in a market: a second one waits for the first answer, and is dropped, not queued. */
      async dispatchPlanExecution(params) {
        const busy = (this.__sending ??= new Set()), s = params.plan.symbol;
        if (busy.has(s) || this.execution.getPositions().some((x) => x.symbol === s)) return false;
        busy.add(s);
        try { return await send.call(this, params); } finally { busy.delete(s); }
      },
      async flushBrokerSyncActions() {
        if (this.execution.__opened) { this.execution.__opened = false; this.persistRuntimeState?.(); }
        for (const o of (this.execution.__reached ?? []).splice(0)) {
          await this.dispatchPlanExecution({ ...o, sourceLabel: 'LIMIT REACHED', playbookLabel: o.plan.setupName });
        }
        return flush.call(this);
      },
    };
  });

  // 8: Account Lock — opening APEX from ProTrader never switches away from the user's locked APEX account
  wrap('account_lock', ExecutionEngine.prototype, ['selectAccount', 'linkCtraderAccount', 'syncFromProTraderAccount'], (p) => {
    const sel = p.selectAccount, link = p.linkCtraderAccount, sync = p.syncFromProTraderAccount;
    return {
      selectAccount(accountId, options) {
        if (this.journal) this.journal.__engine = this;
        const ok = sel.call(this, accountId, options);
        if (ok && !this.__syncingFromProTrader && !this.__restoringAccountState) {
          this.__lockedAccountId = accountId;
        }
        return ok;
      },
      linkCtraderAccount(params) {
        if (this.journal) this.journal.__engine = this;
        const targetId = params.live ? 'ctrader-live' : 'ctrader-demo';
        const target = this.accounts.get(targetId);
        if (target && (target.ctraderAccountId !== params.ctraderAccountId || !target.startingBalance)) {
          if (Number.isFinite(params.balance) && params.balance > 0) {
            target.startingBalance = Number(params.balance.toFixed(2));
            target.baselineSetAt = Math.floor(Date.now() / 1000);
          }
        }
        const acc = link.call(this, params);
        this.__lockedAccountId = targetId;
        return acc;
      },
      syncFromProTraderAccount(params) {
        if (this.journal) this.journal.__engine = this;
        const incomingId = params.kind === 'ctrader_live'
          ? 'ctrader-live'
          : params.kind === 'ctrader_demo'
            ? 'ctrader-demo'
            : 'paper-primary';
        const activeLedger = this.accounts.get(this.activeAccountId);
        const locked = Boolean(this.__lockedAccountId) && this.accounts.has(this.__lockedAccountId);
        const brokerArmed = Boolean(activeLedger?.brokerAuthorized);
        if ((locked && this.__lockedAccountId !== incomingId) || (brokerArmed && this.activeAccountId !== incomingId)) {
          // Keep metadata on the non-locked ledger fresh without switching away from the user's chosen account.
          const passive = this.accounts.get(incomingId);
          if (passive && !passive.brokerAuthorized && passive.positions.length === 0) {
            if (params.label && params.label.trim()) passive.label = params.label.trim();
            if (typeof params.balance === 'number' && Number.isFinite(params.balance) && params.balance > 0) {
              passive.balance = Number(params.balance.toFixed(2));
              if (!passive.startingBalance) passive.startingBalance = passive.balance;
            }
            passive.syncedFromProTrader = true;
          }
          return this.getActiveAccount();
        }
        this.__syncingFromProTrader = true;
        try {
          return sync.call(this, params);
        } finally {
          this.__syncingFromProTrader = false;
        }
      },
    };
  });

  // 9: Per-Account Persistence — saves & restores active/locked account, all account ledgers, baselines & journal
  wrap('account_state', ExecutionEngine.prototype, ['hydrateState', 'getAccounts', 'resetSessionPaper'], (p) => {
    const hydrate = p.hydrateState, getAcc = p.getAccounts, reset = p.resetSessionPaper;
    return {
      hydrateState(params) {
        if (this.journal) this.journal.__engine = this;
        const restored = restoreAccountsState(this, this.journal, this.__brain);
        if (!restored) {
          return hydrate.call(this, params);
        }
        const paperLedger = this.accounts.get('paper-primary');
        if (
          paperLedger &&
          !Array.isArray(paperLedger.positions) &&
          Array.isArray(params?.positions) &&
          params.positions.length > 0
        ) {
          paperLedger.positions = params.positions
            .filter((x) => !x.brokerPositionId)
            .map((x) => ({ ...x }));
          if (this.activeAccountId === 'paper-primary') {
            this.positions = paperLedger.positions;
          }
        }
        this.syncDailyStatsFromJournal?.();
        this.saveCurrentToLedger?.();
        this.recomputePortfolio?.();
      },
      getAccounts() {
        if (this.journal) this.journal.__engine = this;
        const list = getAcc.call(this);
        return list.map((a) => {
          const ledger = this.accounts.get(a.id);
          const startingBalance = Number(defaultStartingBalance(ledger ?? a).toFixed(2));
          const netPnl = Number(((a.equity ?? a.balance ?? 0) - startingBalance).toFixed(2));
          const netPnlPct = startingBalance > 0 ? Number(((netPnl / startingBalance) * 100).toFixed(2)) : 0;
          return {
            ...a,
            startingBalance,
            netPnl,
            netPnlPct,
            locked: this.__lockedAccountId === a.id,
            lastVisitedAt: Number(ledger?.lastVisitedAt ?? 0),
            baselineSetAt: Number(ledger?.baselineSetAt ?? 0),
          };
        });
      },
      resetSessionPaper() {
        const res = reset.call(this);
        const ledger = this.accounts.get(this.activeAccountId);
        if (ledger && ledger.kind === 'paper') {
          ledger.startingBalance = Number(this.riskConfig.startingEquity.toFixed(2));
          ledger.baselineSetAt = Math.floor(Date.now() / 1000);
        }
        return res;
      },
    };
  });

  wrap('account_state_coord', ApexCoordinator.prototype, [
    'persistRuntimeState', 'selectManagedAccount', 'updateManagedAccountRights',
    'linkCtraderAccount', 'revokeCtraderAccounts', 'setExecutionMode',
    'setKillSwitch', 'closePosition', 'init',
  ], (p) => {
    const persist = p.persistRuntimeState, sel = p.selectManagedAccount, rights = p.updateManagedAccountRights;
    const link = p.linkCtraderAccount, revoke = p.revokeCtraderAccounts, setMode = p.setExecutionMode;
    const setKill = p.setKillSwitch, closePos = p.closePosition, initFn = p.init;
    return {
      async init() {
        if (this.execution) {
          this.execution.__brain = this.brain;
          if (this.journal) this.journal.__engine = this.execution;
          restoreAccountsState(this.execution, this.journal, this.brain);
        }
        return initFn.call(this);
      },
      persistRuntimeState() {
        if (this.execution) {
          this.execution.__brain = this.brain;
          saveAccountsState(this.execution, this.journal, this.brain);
        }
        return persist.call(this);
      },
      selectManagedAccount(accountId) {
        const ok = sel.call(this, accountId);
        if (ok) this.persistRuntimeState();
        return ok;
      },
      updateManagedAccountRights(accountId, patch) {
        const res = rights.call(this, accountId, patch);
        this.persistRuntimeState();
        return res;
      },
      linkCtraderAccount(params) {
        const res = link.call(this, params);
        this.persistRuntimeState();
        return res;
      },
      revokeCtraderAccounts() {
        const res = revoke.call(this);
        this.persistRuntimeState();
        return res;
      },
      setExecutionMode(mode) {
        const res = setMode.call(this, mode);
        this.persistRuntimeState();
        return res;
      },
      async setKillSwitch(engaged, reason) {
        const res = await setKill.call(this, engaged, reason);
        this.persistRuntimeState();
        return res;
      },
      async closePosition(positionId) {
        const res = await closePos.call(this, positionId);
        this.persistRuntimeState();
        return res;
      },
    };
  });
  // Normalize report name list to keep exact 10 top-level fix IDs (`account_state_coord` belongs to `account_state`).
  const coordIdx = report.on.indexOf('account_state_coord');
  if (coordIdx >= 0) report.on.splice(coordIdx, 1);

  // 10: Per-Account Journal Isolation, Accurate cTrader Close P&L, Deal Import & Progress Report
  wrap('account_journal', JournalLearner.prototype, ['addEntry'], (p) => {
    const add = p.addEntry;
    return {
      addEntry(entry) {
        if (!entry || isExample(entry)) return;
        const eng = this.__engine;
        const ledger = eng?.accounts?.get(eng.activeAccountId);
        if (ledger) {
          if (!entry.accountId) entry.accountId = ledger.id;
          if (!entry.accountLabel) entry.accountLabel = ledger.label;
          if (entry.ctraderAccountId === undefined && ledger.ctraderAccountId) {
            entry.ctraderAccountId = String(ledger.ctraderAccountId);
          }
          if (!entry.source) {
            entry.source = (entry.brokerPositionId || ledger.kind !== 'paper') ? 'CTRADER' : 'APEX_PAPER';
          }
        }
        if (Array.isArray(this.entries) && this.entries.some((x) => isDuplicateEntry(x, entry))) {
          return;
        }
        add.call(this, entry);
        if (this.entries.length > 500) this.entries = this.entries.slice(0, 500);
      },
    };
  });

  // Override `syncDailyStatsFromJournal` and `reconcileBrokerState` on ExecutionEngine.prototype
  const origSyncDaily = ExecutionEngine.prototype.syncDailyStatsFromJournal;
  const origReconcile = ExecutionEngine.prototype.reconcileBrokerState;
  if (typeof origSyncDaily === 'function') {
    ExecutionEngine.prototype.syncDailyStatsFromJournal = function (nowMs = Date.now()) {
      if (this.journal) this.journal.__engine = this;
      const ledger = this.accounts.get(this.activeAccountId);
      if (!ledger) return origSyncDaily.call(this, nowMs);
      const todayStartSec = Math.floor(
        Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate()) / 1000,
      );
      const entries = (this.journal?.getEntries?.() ?? []).filter((e) => matchesAccount(e, ledger));
      let closedTodayCount = 0;
      let closedTodayPnl = 0;
      for (const e of entries) {
        if (e.action !== 'EXECUTED') continue;
        const t = e.closedAt ?? e.timestamp;
        const tSec = t > 1e12 ? Math.floor(t / 1000) : t;
        if (tSec >= todayStartSec) {
          closedTodayCount += 1;
          closedTodayPnl += e.pnlDollars ?? 0;
        }
      }
      const openTodayCount = this.positions.filter((pos) => {
        const tSec = pos.openedAt > 1e12 ? Math.floor(pos.openedAt / 1000) : pos.openedAt;
        return tSec >= todayStartSec;
      }).length;
      const openRealizedToday = this.positions.reduce((acc, pos) => {
        const tSec = pos.openedAt > 1e12 ? Math.floor(pos.openedAt / 1000) : pos.openedAt;
        return acc + (tSec >= todayStartSec ? pos.realizedPnl : 0);
      }, 0);
      this.portfolio.todayTrades = closedTodayCount + openTodayCount;
      this.portfolio.todayPnl = Number((closedTodayPnl + openRealizedToday).toFixed(2));
      ledger.todayTrades = this.portfolio.todayTrades;
      ledger.todayPnl = this.portfolio.todayPnl;
      ledger.tradingDayUtc = new Date(nowMs).toISOString().slice(0, 10);
      if (this.portfolio.killSwitchEngaged
          && String(this.portfolio.killSwitchReason ?? '').startsWith('Auto Circuit Breaker:')
          && this.portfolio.todayPnl > -this.riskConfig.maxDailyLossDollars) {
        this.portfolio.killSwitchEngaged = false;
        this.portfolio.killSwitchReason = null;
      }
      this.recomputePortfolio?.();
    };
  }

  if (typeof origReconcile === 'function') {
    ExecutionEngine.prototype.reconcileBrokerState = function (params) {
      if (this.journal) this.journal.__engine = this;
      const ledger = this.accounts.get(this.activeAccountId);
      const prevBalance = Number(this.portfolio.balance ?? 0);
      const prevPositions = new Map(this.positions.filter((x) => x.brokerPositionId).map((x) => [String(x.brokerPositionId), x]));
      const closedEntries = origReconcile.call(this, params);
      if (!ledger || ledger.kind === 'paper' || params?.error) return closedEntries;

      const deals = Array.isArray(params?.closedDeals) ? params.closedDeals : [];
      const dealsByPos = new Map();
      for (const d of deals) {
        const pid = String(d.positionId ?? d.position ?? '').trim();
        if (!pid) continue;
        if (!dealsByPos.has(pid)) dealsByPos.set(pid, []);
        dealsByPos.get(pid).push(d);
      }

      // Enrich newly closed entries with exact cTrader realized P&L (fallback to balance delta when 1 position closed).
      const balDelta = (typeof params.balance === 'number' && Number.isFinite(params.balance))
        ? Number((params.balance - prevBalance).toFixed(2))
        : null;
      for (const entry of closedEntries) {
        entry.accountId = ledger.id;
        entry.accountLabel = ledger.label;
        if (ledger.ctraderAccountId) entry.ctraderAccountId = String(ledger.ctraderAccountId);
        entry.source = 'CTRADER';
        const matchPid = String(entry.notes ?? '').match(/#(\d+)/)?.[1] ?? '';
        const prevPos = matchPid ? prevPositions.get(matchPid) : null;
        if (matchPid) entry.brokerPositionId = matchPid;
        if (prevPos && !entry.lots) entry.lots = prevPos.lotSize;
        const posDeals = matchPid ? (dealsByPos.get(matchPid) ?? []) : [];
        if (posDeals.length > 0) {
          const exactPnl = Number(posDeals.reduce((s, d) => s + Number(d.pnl ?? 0), 0).toFixed(2));
          const latestDeal = [...posDeals].sort((a, b) => Number(b.closedAt ?? 0) - Number(a.closedAt ?? 0))[0];
          const risk = Math.max(prevPos?.riskDollars ?? 1, 1);
          const rMult = Number((exactPnl / risk).toFixed(2));
          entry.pnlDollars = exactPnl;
          entry.rMultiple = rMult;
          entry.outcome = Math.abs(exactPnl) < 0.05 ? 'BREAKEVEN' : exactPnl > 0 ? 'WIN' : 'LOSS';
          if (typeof latestDeal.exitPrice === 'number') entry.exitPrice = latestDeal.exitPrice;
          if (typeof latestDeal.entryPrice === 'number') entry.entryPrice = latestDeal.entryPrice;
          if (latestDeal.closedAt) entry.closedAt = Number(latestDeal.closedAt);
          if (latestDeal.dealId) entry.dealId = String(latestDeal.dealId);
          entry.notes = `cTrader broker position #${matchPid} settled (${rMult >= 0 ? '+' : ''}${rMult}R / ${exactPnl >= 0 ? '+' : ''}$${exactPnl.toFixed(2)}). Verified from cTrader deal history.`;
        } else if (closedEntries.length === 1 && balDelta !== null && Math.abs(balDelta) > 0.001) {
          const risk = Math.max(prevPos?.riskDollars ?? 1, 1);
          const rMult = Number((balDelta / risk).toFixed(2));
          entry.pnlDollars = balDelta;
          entry.rMultiple = rMult;
          entry.outcome = Math.abs(balDelta) < 0.05 ? 'BREAKEVEN' : balDelta > 0 ? 'WIN' : 'LOSS';
          entry.notes = `cTrader broker position #${matchPid || 'unknown'} settled (${rMult >= 0 ? '+' : ''}${rMult}R / ${balDelta >= 0 ? '+' : ''}$${balDelta.toFixed(2)}). Reconciled via account balance delta.`;
        }
      }

      // Import historical closed cTrader deals for this account (deduplicated)
      for (const d of deals) {
        const dealId = String(d.dealId ?? d.deal ?? '').trim();
        const pid = String(d.positionId ?? d.position ?? '').trim();
        if (!dealId && !pid) continue;
        const pnlVal = Number(Number(d.pnl ?? 0).toFixed(2));
        const closedSec = Number(d.closedAt ?? (d.time ? Math.floor(Number(d.time) / 1000) : Math.floor(Date.now() / 1000)));
        const candidate = {
          id: `jrn-ct-deal-${dealId || pid}`,
          accountId: ledger.id,
          accountLabel: ledger.label,
          ctraderAccountId: ledger.ctraderAccountId ? String(ledger.ctraderAccountId) : null,
          source: 'CTRADER',
          dealId: dealId || undefined,
          brokerPositionId: pid || undefined,
          timestamp: closedSec,
          closedAt: closedSec,
          symbol: String(d.appSymbol || d.symbol || ''),
          action: 'EXECUTED',
          direction: String(d.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
          setupName: d.fromApp ? 'PROTrader / APEX' : 'cTrader Broker Deal',
          session: 'LDN',
          ariaScore: 0,
          oracleAgreed: true,
          sentinelRegime: 'PULLBACK_IN_TREND',
          entryPrice: d.entryPrice ?? undefined,
          exitPrice: d.exitPrice ?? d.price ?? undefined,
          lots: d.lots ?? undefined,
          pnlDollars: pnlVal,
          rMultiple: 0,
          mae: 0,
          mfe: 0,
          outcome: Math.abs(pnlVal) < 0.05 ? 'BREAKEVEN' : pnlVal > 0 ? 'WIN' : 'LOSS',
          notes: `Synced cTrader closed deal #${dealId}${pid ? ` (position #${pid})` : ''}: ${pnlVal >= 0 ? '+' : ''}$${pnlVal.toFixed(2)}.`,
          lessons: ['Imported from cTrader closed deal history.'],
        };
        if (this.journal && !this.journal.entries.some((x) => isDuplicateEntry(x, candidate))) {
          this.journal.addEntry(candidate);
        }
      }

      if (this.journal && Array.isArray(this.journal.entries)) {
        this.journal.entries.sort((a, b) => Number(b.closedAt ?? b.timestamp ?? 0) - Number(a.closedAt ?? a.timestamp ?? 0));
      }
      this.syncDailyStatsFromJournal?.();
      return closedEntries;
    };
  }

  if (CTraderBridgeClient?.prototype && typeof CTraderBridgeClient.prototype.fetchClosedDeals !== 'function') {
    CTraderBridgeClient.prototype.fetchClosedDeals = async function (days = 30, cachedOnly = false) {
      try {
        const qs = `days=${encodeURIComponent(String(days))}&cached=${cachedOnly ? '1' : '0'}`;
        const { status, data } = await this.requestJson('GET', `/api/apex/ctrader/internal/deals?${qs}`, undefined, 20000);
        if (status !== 200 || !Array.isArray(data.deals)) {
          return { ok: false, deals: [], error: String(data.error || `cTrader deals HTTP ${status}`) };
        }
        return { ok: true, deals: data.deals, ctraderAccountId: data.ctraderAccountId };
      } catch (err) {
        return { ok: false, deals: [], error: err instanceof Error ? err.message : 'cTrader deals fetch failed' };
      }
    };
  }

  const origCoordReconcile = ApexCoordinator.prototype.reconcileCtraderNow;
  if (typeof origCoordReconcile === 'function') {
    ApexCoordinator.prototype.reconcileCtraderNow = async function () {
      const activeAcc = this.execution.getActiveAccount();
      if (!activeAcc || activeAcc.kind === 'paper' || !activeAcc.brokerAuthorized) return;
      const prevCount = this.execution.getPositions().filter((x) => x.brokerPositionId).length;
      const state = await this.ctrader.fetchBrokerState();
      if (!state.ok) {
        this.execution.reconcileBrokerState({ error: state.error });
        this.broadcastUpdate();
        return;
      }
      const nextCount = (state.positions ?? []).length;
      const now = Date.now();
      const shouldFetchDeals = nextCount < prevCount || !this.__lastDealSyncAt || (now - this.__lastDealSyncAt > DEAL_SYNC_MIN_MS);
      let closedDeals = [];
      if (shouldFetchDeals && typeof this.ctrader.fetchClosedDeals === 'function') {
        const dr = await this.ctrader.fetchClosedDeals(30, false);
        if (dr.ok) {
          closedDeals = dr.deals;
          this.__lastDealSyncAt = now;
        }
      }
      const closed = this.execution.reconcileBrokerState({
        balance: state.balance,
        equity: state.equity,
        live: state.live,
        positions: state.positions,
        closedDeals,
      });
      for (const ct of closed) {
        this.brain.learnFromClosedTrade(ct, this.journal.getEntries());
        this.pushActivity(ct.symbol, 'TRADE_CLOSED', `cTrader Settled ${ct.symbol} ${ct.outcome} (${(ct.pnlDollars ?? 0) >= 0 ? '+' : ''}$${(ct.pnlDollars ?? 0).toFixed(2)}) · Brain Learned`, ct.notes);
        this.runAutoOptimizeIfEnabled();
      }
      this.persistRuntimeState();
      this.broadcastUpdate();
    };
  }

  const origGetSnapshot = ApexCoordinator.prototype.getSnapshot;
  if (typeof origGetSnapshot === 'function') {
    ApexCoordinator.prototype.getSnapshot = function () {
      if (this.execution && this.journal) this.journal.__engine = this.execution;
      const snap = origGetSnapshot.call(this);
      const ledger = this.execution?.accounts?.get(this.execution.activeAccountId);
      if (ledger) {
        const acctEntries = (this.journal?.getEntries?.() ?? []).filter((e) => matchesAccount(e, ledger));
        snap.journal = acctEntries.slice(0, 100);
        snap.analytics = {
          ...(snap.analytics ?? {}),
          ...computeAnalyticsForEntries(acctEntries),
        };
        snap.progressReport = buildProgressReport(this.execution, this.journal);
        snap.allAccountsTradeCount = (this.journal?.getEntries?.() ?? []).filter((e) => e.action === 'EXECUTED' && !isExample(e)).length;
      }
      return snap;
    };
  }

  return report;
}

export async function install() {
  const at = (f) => new URL(`../server/dist/${f}`, import.meta.url).href;
  const [exec, coord, journal, news, smc, ct] = await Promise.all(['engine/executionEngine.js', 'engine/apexCoordinator.js',
    'engine/journalLearner.js', 'engine/newsShield.js', 'engine/smcEngine.js', 'engine/ctraderBridge.js'].map((f) => import(at(f))));
  return applyFixes({ ExecutionEngine: exec.ExecutionEngine, ApexCoordinator: coord.ApexCoordinator, JournalLearner: journal.JournalLearner,
    MacroNewsShield: news.MacroNewsShield, CTraderBridgeClient: ct.CTraderBridgeClient, getTypicalSpread: smc.getTypicalSpread });
}
