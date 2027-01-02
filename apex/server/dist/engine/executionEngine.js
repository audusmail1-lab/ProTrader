import { analyzeSmc } from './smcEngine.js';
import { evaluateAriaChecklist, evaluateOracle, evaluateSentinel } from './protraderTools.js';
import { DEFAULT_RISK_CONFIG, getContractMultiplier, isV204SleeveEngine, RISK_PROFILES, } from './riskFirewall.js';
import { evaluateWinnerPyramidOpportunity, } from './convictionSizer.js';
import { JournalLearner } from './journalLearner.js';
import { MultiAgentTradingDesk } from '../agents/tradingDesk.js';
import { generateScenarioSeries, SCENARIO_PRESETS } from './replayEngine.js';
import { mapCtraderSymbolToApex } from './ctraderBridge.js';
export class ExecutionEngine {
    riskConfig;
    portfolio;
    accounts = new Map();
    activeAccountId = 'paper-primary';
    positions = [];
    pendingOrders = [];
    pendingBrokerActions = [];
    pendingSlSyncByPosId = new Map();
    closingPositionIds = new Set();
    midBarEntryBarTimeByPosId = new Map();
    journal;
    constructor(journal, initialConfig) {
        this.journal = journal;
        this.riskConfig = { ...DEFAULT_RISK_CONFIG, ...initialConfig };
        const todayUtc = new Date().toISOString().slice(0, 10);
        // Initialize default PROTrader Managed Accounts (each isolated with its own balance, trades, & rights)
        const defaultAccounts = [
            {
                id: 'paper-primary',
                label: 'Paper Primary',
                kind: 'paper',
                brokerLabel: 'PROTrader Paper Ledger',
                balance: this.riskConfig.startingEquity,
                todayPnl: 0,
                todayTrades: 0,
                tradingDayUtc: todayUtc,
                killSwitchEngaged: false,
                killSwitchReason: null,
                positions: [],
                pendingOrders: [],
                rights: {
                    managementAuthorized: true,
                    executionMode: 'AUTOPILOT',
                    maxDailyLossDollars: this.riskConfig.maxDailyLossDollars,
                    maxDailyTrades: this.riskConfig.maxDailyTrades,
                    riskPerTradePct: this.riskConfig.riskPerTradePct,
                    allowTrailingStops: true,
                    allowLimitOrders: true,
                    brokerRoute: 'LOCAL_PAPER',
                },
            },
            {
                id: 'paper-prop-50k',
                label: 'Paper Prop $50K',
                kind: 'paper',
                brokerLabel: 'PROTrader Prop Sim',
                balance: 50000,
                todayPnl: 0,
                todayTrades: 0,
                tradingDayUtc: todayUtc,
                killSwitchEngaged: false,
                killSwitchReason: null,
                positions: [],
                pendingOrders: [],
                rights: {
                    managementAuthorized: true,
                    executionMode: 'COPILOT',
                    maxDailyLossDollars: 1000,
                    maxDailyTrades: 3,
                    riskPerTradePct: 0.5,
                    allowTrailingStops: true,
                    allowLimitOrders: true,
                    brokerRoute: 'LOCAL_PAPER',
                },
            },
            {
                id: 'ctrader-demo',
                label: 'cTrader Demo',
                kind: 'ctrader_demo',
                brokerLabel: 'ProTrader → cTrader Demo Bridge',
                balance: 10000,
                todayPnl: 0,
                todayTrades: 0,
                tradingDayUtc: todayUtc,
                killSwitchEngaged: false,
                killSwitchReason: null,
                positions: [],
                pendingOrders: [],
                rights: {
                    managementAuthorized: false, // Explicit operator grant required before APEX trades cTrader!
                    executionMode: 'COPILOT',
                    maxDailyLossDollars: 200,
                    maxDailyTrades: 4,
                    riskPerTradePct: 0.5,
                    allowTrailingStops: true,
                    allowLimitOrders: true,
                    brokerRoute: 'PROTRADER_CTRADER_BRIDGE',
                },
            },
            {
                id: 'ctrader-live',
                label: 'cTrader Live',
                kind: 'ctrader_live',
                brokerLabel: 'ProTrader → cTrader Live Bridge',
                balance: 5000,
                todayPnl: 0,
                todayTrades: 0,
                tradingDayUtc: todayUtc,
                killSwitchEngaged: false,
                killSwitchReason: null,
                positions: [],
                pendingOrders: [],
                rights: {
                    managementAuthorized: false, // Always requires explicit operator authorization!
                    executionMode: 'COPILOT',
                    maxDailyLossDollars: 100,
                    maxDailyTrades: 3,
                    riskPerTradePct: 0.5,
                    allowTrailingStops: true,
                    allowLimitOrders: true,
                    brokerRoute: 'PROTRADER_CTRADER_BRIDGE',
                },
            },
        ];
        for (const acc of defaultAccounts) {
            this.accounts.set(acc.id, acc);
        }
        this.portfolio = {
            activeAccountId: 'paper-primary',
            activeAccountLabel: 'Paper Primary',
            activeAccountKind: 'paper',
            managementAuthorized: true,
            equity: this.riskConfig.startingEquity,
            balance: this.riskConfig.startingEquity,
            floatingPnl: 0,
            todayPnl: 0,
            todayTrades: 0,
            maxDailyTrades: this.riskConfig.maxDailyTrades,
            dailyLossLimit: this.riskConfig.maxDailyLossDollars,
            dailyLossRemaining: this.riskConfig.maxDailyLossDollars,
            killSwitchEngaged: false,
            killSwitchReason: null,
            executionMode: 'AUTOPILOT',
            feedSource: 'REPLAY',
            derivConnected: false,
            derivAuthorized: false,
            geminiEnabled: false,
            geminiModel: 'gemini-4-hydrogen',
            geminiActiveModel: 'QUANT_ENGINE',
            geminiLastError: null,
            derivStatusMessage: null,
            derivLiveSymbolCount: 0,
        };
    }
    saveCurrentToLedger() {
        const ledger = this.accounts.get(this.activeAccountId);
        if (!ledger)
            return;
        ledger.balance = this.portfolio.balance;
        ledger.todayPnl = this.portfolio.todayPnl;
        ledger.todayTrades = this.portfolio.todayTrades;
        ledger.killSwitchEngaged = this.portfolio.killSwitchEngaged;
        ledger.killSwitchReason = this.portfolio.killSwitchReason;
        ledger.positions = this.positions;
        ledger.pendingOrders = this.pendingOrders;
        ledger.rights.executionMode = this.portfolio.executionMode;
        ledger.rights.maxDailyLossDollars = this.riskConfig.maxDailyLossDollars;
        ledger.rights.maxDailyTrades = this.riskConfig.maxDailyTrades;
        ledger.rights.riskPerTradePct = this.riskConfig.riskPerTradePct;
        ledger.rights.managementAuthorized = this.portfolio.managementAuthorized;
    }
    getAccountLedgerPositions(accountId) {
        this.saveCurrentToLedger();
        const ledger = this.accounts.get(accountId);
        return ledger ? ledger.positions.map((p) => ({ ...p })) : [];
    }
    confirmBrokerSlSynced(positionId, sl) {
        this.pendingSlSyncByPosId.delete(positionId);
        const pos = this.positions.find((p) => p.id === positionId);
        if (pos) {
            pos.lastSyncedSl = sl;
        }
    }
    clearPendingBrokerSlSync(positionId) {
        this.pendingSlSyncByPosId.delete(positionId);
    }
    clearClosingPosition(positionId) {
        this.closingPositionIds.delete(positionId);
    }
    getAccounts() {
        this.saveCurrentToLedger();
        return Array.from(this.accounts.values()).map((a) => {
            const floating = a.positions.reduce((s, p) => s + p.unrealizedPnl, 0);
            return {
                id: a.id,
                label: a.label,
                kind: a.kind,
                brokerLabel: a.brokerLabel,
                balance: Number(a.balance.toFixed(2)),
                equity: Number((a.balance + floating).toFixed(2)),
                floatingPnl: Number(floating.toFixed(2)),
                todayPnl: Number(a.todayPnl.toFixed(2)),
                todayTrades: a.todayTrades,
                openPositionsCount: a.positions.length,
                rights: { ...a.rights },
                syncedFromProTrader: a.syncedFromProTrader,
                bridgeConnected: a.kind === 'paper' ? true : Boolean(a.brokerAuthorized || a.syncedFromProTrader),
                ctraderAccountId: a.ctraderAccountId,
                ctraderAccountNumber: a.ctraderAccountNumber,
                ctraderBrokerName: a.ctraderBrokerName,
                brokerAuthorized: Boolean(a.brokerAuthorized),
                maxLots: a.maxLots,
                lastBrokerSyncAt: a.lastBrokerSyncAt,
                lastBrokerError: a.lastBrokerError ?? null,
            };
        });
    }
    getActiveAccount() {
        return this.getAccounts().find((a) => a.id === this.activeAccountId);
    }
    drainBrokerActions() {
        if (this.pendingBrokerActions.length === 0)
            return [];
        const copy = [...this.pendingBrokerActions];
        this.pendingBrokerActions = [];
        return copy;
    }
    selectAccount(accountId, options) {
        const next = this.accounts.get(accountId);
        if (!next)
            return false;
        if (!options?.skipSaveCurrent && this.activeAccountId !== accountId) {
            this.saveCurrentToLedger();
        }
        this.activeAccountId = next.id;
        this.positions = next.positions;
        this.pendingOrders = next.pendingOrders;
        this.portfolio.activeAccountId = next.id;
        this.portfolio.activeAccountLabel = next.label;
        this.portfolio.activeAccountKind = next.kind;
        this.portfolio.managementAuthorized = next.rights.managementAuthorized;
        this.portfolio.brokerAuthorized = Boolean(next.brokerAuthorized);
        this.portfolio.brokerAccountNumber = next.ctraderAccountNumber;
        this.portfolio.maxLots = next.maxLots;
        this.portfolio.balance = next.balance;
        this.portfolio.todayPnl = next.todayPnl;
        this.portfolio.todayTrades = next.todayTrades;
        this.portfolio.killSwitchEngaged = next.killSwitchEngaged;
        this.portfolio.killSwitchReason = next.killSwitchReason;
        this.portfolio.executionMode = next.rights.executionMode;
        this.riskConfig.maxDailyLossDollars = next.rights.maxDailyLossDollars;
        this.riskConfig.maxDailyTrades = next.rights.maxDailyTrades;
        this.riskConfig.riskPerTradePct = next.rights.riskPerTradePct;
        this.portfolio.maxDailyTrades = next.rights.maxDailyTrades;
        this.portfolio.dailyLossLimit = next.rights.maxDailyLossDollars;
        this.recomputePortfolio();
        return true;
    }
    updateAccountRights(accountId, patch) {
        this.saveCurrentToLedger();
        const target = this.accounts.get(accountId);
        if (!target)
            return null;
        target.rights = { ...target.rights, ...patch };
        if (accountId === this.activeAccountId) {
            this.portfolio.managementAuthorized = target.rights.managementAuthorized;
            this.portfolio.executionMode = target.rights.executionMode;
            this.riskConfig.maxDailyLossDollars = target.rights.maxDailyLossDollars;
            this.riskConfig.maxDailyTrades = target.rights.maxDailyTrades;
            this.riskConfig.riskPerTradePct = target.rights.riskPerTradePct;
            this.riskConfig.trailingStopEnabled = target.rights.allowTrailingStops;
            this.portfolio.maxDailyTrades = target.rights.maxDailyTrades;
            this.portfolio.dailyLossLimit = target.rights.maxDailyLossDollars;
            this.recomputePortfolio();
        }
        return this.getAccounts().find((a) => a.id === accountId) ?? null;
    }
    /**
     * Syncs the currently selected account from ProTrader Classic (Paper or cTrader) into APEX.
     */
    syncFromProTraderAccount(params) {
        this.saveCurrentToLedger();
        const id = params.kind === 'ctrader_live'
            ? 'ctrader-live'
            : params.kind === 'ctrader_demo'
                ? 'ctrader-demo'
                : 'paper-primary';
        const target = this.accounts.get(id);
        if (params.label && params.label.trim()) {
            target.label = params.label.trim();
        }
        if (typeof params.balance === 'number' &&
            Number.isFinite(params.balance) &&
            params.balance > 0 &&
            (target.kind === 'paper' || target.positions.length === 0)) {
            target.balance = Number(params.balance.toFixed(2));
        }
        target.syncedFromProTrader = true;
        if (id === this.activeAccountId) {
            this.portfolio.activeAccountLabel = target.label;
            this.portfolio.balance = target.balance;
            this.recomputePortfolio();
        }
        else if (!params.passiveOnly) {
            this.selectAccount(id);
        }
        return this.getAccounts().find((a) => a.id === id);
    }
    /**
     * Links a live authenticated cTrader account (Demo or Live) via ProTrader's ctrader_trade.py bridge,
     * hydrates its real broker balance & open positions, and arms APEX execution on that account.
     */
    linkCtraderAccount(params) {
        this.saveCurrentToLedger();
        const id = params.live ? 'ctrader-live' : 'ctrader-demo';
        const target = this.accounts.get(id);
        target.label = `${params.brokerName} ${params.live ? 'Live' : 'Demo'} #${params.accountNumber}`;
        target.brokerLabel = `cTrader ${params.live ? 'LIVE' : 'DEMO'} · ${params.currency}`;
        target.ctraderAccountId = params.ctraderAccountId;
        target.ctraderAccountNumber = params.accountNumber;
        target.ctraderBrokerName = params.brokerName;
        target.brokerAuthorized = true;
        target.maxLots = params.maxLots;
        target.syncedFromProTrader = true;
        target.lastBrokerSyncAt = Date.now();
        target.lastBrokerError = null;
        if (Number.isFinite(params.balance) && params.balance > 0) {
            target.balance = Number(params.balance.toFixed(2));
        }
        target.rights = {
            ...target.rights,
            managementAuthorized: true,
            executionMode: params.executionMode,
            brokerRoute: 'PROTRADER_CTRADER_BRIDGE',
        };
        this.selectAccount(id);
        this.reconcileBrokerState({
            balance: params.balance,
            equity: params.equity,
            live: params.live,
            positions: params.positions,
        });
        return this.getAccounts().find((a) => a.id === id);
    }
    revokeCtraderAccounts() {
        this.saveCurrentToLedger();
        for (const id of ['ctrader-demo', 'ctrader-live']) {
            const target = this.accounts.get(id);
            if (target) {
                target.brokerAuthorized = false;
                target.rights.managementAuthorized = false;
                target.rights.executionMode = 'SHADOW';
            }
        }
        if (this.activeAccountId === 'ctrader-demo' || this.activeAccountId === 'ctrader-live') {
            this.portfolio.brokerAuthorized = false;
            this.portfolio.managementAuthorized = false;
            this.portfolio.executionMode = 'SHADOW';
        }
    }
    /**
     * Reconciles APEX's cTrader ledger against live broker state from ProTrader (/api/brokers/ctrader/trade/state):
     * - Keeps balance & equity synced to the penny
     * - Imports any externally opened broker positions
     * - Detects positions closed on cTrader's servers (SL/TP fill) and logs them to Journal for APEX CORTEX learning!
     */
    reconcileBrokerState(params) {
        const ledger = this.accounts.get(this.activeAccountId);
        if (!ledger || ledger.kind === 'paper')
            return [];
        if (params.error) {
            ledger.lastBrokerError = params.error;
            return [];
        }
        ledger.lastBrokerSyncAt = Date.now();
        ledger.lastBrokerError = null;
        const prevBalance = this.portfolio.balance;
        const hasNewBalance = typeof params.balance === 'number' && Number.isFinite(params.balance);
        if (hasNewBalance) {
            this.portfolio.balance = Number(params.balance.toFixed(2));
            ledger.balance = this.portfolio.balance;
        }
        const remoteList = Array.isArray(params.positions) ? params.positions : [];
        const remoteById = new Map(remoteList.map((r) => [String(r.id), r]));
        const closedEntries = [];
        const kept = [];
        const settledBrokerPositions = this.positions.filter((p) => Boolean(p.brokerPositionId) && !remoteById.has(p.brokerPositionId));
        const balanceDelta = hasNewBalance ? Number((this.portfolio.balance - prevBalance).toFixed(2)) : 0;
        for (const pos of this.positions) {
            if (!pos.brokerPositionId) {
                kept.push(pos);
                continue;
            }
            const remote = remoteById.get(pos.brokerPositionId);
            if (remote) {
                // Sync live PnL, lot size, and broker SL/TP
                if (remote.lots > 0)
                    pos.remainingSize = remote.lots;
                if (typeof remote.pnl === 'number' && Number.isFinite(remote.pnl)) {
                    pos.unrealizedPnl = Number(remote.pnl.toFixed(2));
                    pos.rMultiple = Number(((pos.realizedPnl + pos.unrealizedPnl) / Math.max(pos.riskDollars, 1)).toFixed(2));
                }
                if (typeof remote.sl === 'number' && remote.sl > 0) {
                    pos.lastSyncedSl = remote.sl;
                }
                kept.push(pos);
                remoteById.delete(pos.brokerPositionId);
            }
            else {
                // Position closed on cTrader servers (SL, TP, or manual broker close)!
                this.closingPositionIds.delete(pos.id);
                this.pendingSlSyncByPosId.delete(pos.id);
                this.midBarEntryBarTimeByPosId.delete(pos.id);
                const estPnl = Number((pos.realizedPnl + pos.unrealizedPnl).toFixed(2));
                // Prefer exact real broker balance delta when a single position settled and local PnL was stale/zero
                const totalPnl = settledBrokerPositions.length === 1 && hasNewBalance && balanceDelta !== 0
                    ? balanceDelta
                    : estPnl;
                const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
                const outcome = Math.abs(rMult) <= 0.1 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS';
                // CRITICAL (#6 Finding #2): Update todayPnl on cTrader settlement so Daily Loss Circuit Breaker trips on real cTrader losses!
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + totalPnl).toFixed(2));
                ledger.todayPnl = this.portfolio.todayPnl;
                const entry = {
                    id: `jrn-ct-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                    accountId: this.activeAccountId,
                    timestamp: pos.openedAt,
                    closedAt: Math.floor(Date.now() / 1000),
                    symbol: pos.symbol,
                    action: 'EXECUTED',
                    direction: pos.direction,
                    setupName: pos.setupName,
                    session: pos.sessionAtEntry,
                    ariaScore: pos.ariaScoreAtEntry,
                    oracleAgreed: pos.oracleAgreedAtEntry,
                    sentinelRegime: 'PULLBACK_IN_TREND',
                    entryPrice: pos.entryPrice,
                    exitPrice: pos.currentPrice,
                    stopLoss: pos.originalStopLoss,
                    takeProfit: pos.takeProfit2,
                    pnlDollars: totalPnl,
                    rMultiple: rMult,
                    mae: pos.mae,
                    mfe: pos.mfe,
                    outcome,
                    notes: `cTrader broker position #${pos.brokerPositionId} settled (${rMult >= 0 ? '+' : ''}${rMult}R / $${totalPnl}). Reconciled from live broker state.`,
                    lessons: ['Real cTrader broker outcome recorded for APEX CORTEX post-mortem learning.'],
                };
                this.journal.addEntry(entry);
                closedEntries.push(entry);
            }
        }
        // Import any external cTrader positions not yet tracked by APEX
        for (const remote of remoteById.values()) {
            const sym = mapCtraderSymbolToApex(remote.symbol);
            if (!sym)
                continue;
            const isSell = remote.side === 'sell';
            const sl = remote.sl && remote.sl > 0 ? remote.sl : isSell ? remote.entry * 1.005 : remote.entry * 0.995;
            const dist = Math.max(Math.abs(remote.entry - sl), 1e-4);
            const tp1 = isSell ? remote.entry - dist * 1.4 : remote.entry + dist * 1.4;
            const tp2 = remote.tp && remote.tp > 0 ? remote.tp : isSell ? remote.entry - dist * 2.4 : remote.entry + dist * 2.4;
            kept.push({
                id: `pos-ct-${remote.id}`,
                symbol: sym,
                direction: isSell ? 'SELL' : 'BUY',
                status: 'OPEN',
                entryPrice: remote.entry,
                currentPrice: remote.entry,
                stopLoss: sl,
                originalStopLoss: sl,
                takeProfit1: tp1,
                takeProfit2: tp2,
                tp1Hit: false,
                lotSize: remote.lots,
                remainingSize: remote.lots,
                riskDollars: Math.max(10, Number((this.portfolio.balance * 0.0075).toFixed(2))),
                unrealizedPnl: Number((remote.pnl ?? 0).toFixed(2)),
                realizedPnl: 0,
                rMultiple: 0,
                mae: 0,
                mfe: 0,
                openedAt: Math.floor(Date.now() / 1000),
                setupName: `cTrader #${remote.id}`,
                ariaScoreAtEntry: 80,
                sessionAtEntry: 'LDN',
                oracleAgreedAtEntry: true,
                decisionId: `external-${remote.id}`,
                brokerPositionId: String(remote.id),
                brokerLive: Boolean(params.live),
                brokerAccountNumber: ledger.ctraderAccountNumber,
                lastSyncedSl: sl,
            });
        }
        this.positions = kept;
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        if (typeof params.equity === 'number' && Number.isFinite(params.equity) && params.equity > 0) {
            this.portfolio.equity = Number(params.equity.toFixed(2));
            this.portfolio.floatingPnl = Number((this.portfolio.equity - this.portfolio.balance).toFixed(2));
        }
        return closedEntries;
    }
    getPortfolio() {
        return { ...this.portfolio };
    }
    getRiskConfig() {
        return { ...this.riskConfig };
    }
    getPositions() {
        return this.positions.map((p) => ({ ...p }));
    }
    getPendingOrders() {
        return this.pendingOrders.map((o) => ({ ...o }));
    }
    placeLimitOrder(params) {
        // Replace any stale limit order on the same symbol
        this.pendingOrders = this.pendingOrders.filter((o) => o.symbol !== params.plan.symbol);
        const order = {
            id: `lim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            symbol: params.plan.symbol,
            direction: params.plan.direction,
            setupName: params.plan.setupName,
            limitPrice: params.plan.entryPrice,
            stopLoss: params.plan.stopLoss,
            takeProfit1: params.plan.takeProfit1,
            takeProfit2: params.plan.takeProfit2,
            lotSize: params.plan.lotSize,
            riskDollars: params.plan.riskDollars,
            createdAt: params.candleTime,
            expiresInBars: 8,
            ariaScore: params.ariaScore,
            session: params.session,
            oracleAgreed: params.oracleAgreed,
            decisionId: params.decision.id,
        };
        this.pendingOrders.push(order);
        return order;
    }
    cancelLimitOrder(orderId) {
        const before = this.pendingOrders.length;
        this.pendingOrders = this.pendingOrders.filter((o) => o.id !== orderId);
        return this.pendingOrders.length < before;
    }
    updateRiskConfig(patch) {
        const profileDefaults = patch.riskProfile && patch.riskProfile !== this.riskConfig.riskProfile
            ? RISK_PROFILES[patch.riskProfile]
            : {};
        this.riskConfig = { ...this.riskConfig, ...profileDefaults, ...patch };
        this.portfolio.maxDailyTrades = this.riskConfig.maxDailyTrades;
        this.portfolio.dailyLossLimit = this.riskConfig.maxDailyLossDollars;
        this.recomputePortfolio();
        return this.getRiskConfig();
    }
    setExecutionMode(mode) {
        this.portfolio.executionMode = mode;
    }
    setFeedStatus(feedSource, derivConnected, derivAuthorized, statusMessage, liveSymbolCount) {
        this.portfolio.feedSource = feedSource;
        this.portfolio.derivConnected = derivConnected;
        this.portfolio.derivAuthorized = derivAuthorized;
        if (statusMessage !== undefined) {
            this.portfolio.derivStatusMessage = statusMessage;
        }
        if (liveSymbolCount !== undefined) {
            this.portfolio.derivLiveSymbolCount = liveSymbolCount;
        }
    }
    setGeminiStatus(enabled, model, lastError, activeModel) {
        this.portfolio.geminiEnabled = enabled;
        this.portfolio.geminiModel = model;
        if (activeModel !== undefined) {
            this.portfolio.geminiActiveModel = activeModel;
        }
        if (lastError !== undefined) {
            this.portfolio.geminiLastError = lastError;
        }
    }
    setKillSwitch(engaged, reason = null) {
        this.portfolio.killSwitchEngaged = engaged;
        this.portfolio.killSwitchReason = engaged ? reason ?? 'Manual Operator Kill Switch' : null;
        const ledger = this.accounts.get(this.activeAccountId);
        if (ledger) {
            ledger.killSwitchEngaged = this.portfolio.killSwitchEngaged;
            ledger.killSwitchReason = this.portfolio.killSwitchReason;
        }
    }
    resetSessionPaper() {
        // CRITICAL (#6 Finding #6): Strictly Paper-only! Never wipe a cTrader account's positions or balance.
        if (this.portfolio.activeAccountKind !== 'paper') {
            return false;
        }
        this.positions = [];
        this.pendingOrders = [];
        this.closingPositionIds.clear();
        this.pendingSlSyncByPosId.clear();
        this.midBarEntryBarTimeByPosId.clear();
        this.portfolio.balance = this.riskConfig.startingEquity;
        this.portfolio.equity = this.riskConfig.startingEquity;
        this.portfolio.floatingPnl = 0;
        this.portfolio.todayPnl = 0;
        this.portfolio.todayTrades = 0;
        this.portfolio.dailyLossRemaining = this.riskConfig.maxDailyLossDollars;
        this.portfolio.killSwitchEngaged = false;
        this.portfolio.killSwitchReason = null;
        this.saveCurrentToLedger();
        return true;
    }
    getTradingDayUtc() {
        return this.accounts.get(this.activeAccountId)?.tradingDayUtc ?? new Date().toISOString().slice(0, 10);
    }
    /**
     * Computes todayTrades & todayPnl directly from real timestamped trades (>= 00:00 UTC today)
     * so yesterday's trade cap (e.g. 5/5) can MATHEMATICALLY NEVER carry over or lock out a new day!
     */
    syncDailyStatsFromJournal(nowMs = Date.now()) {
        const todayStartSec = Math.floor(Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate()) / 1000);
        const entries = this.journal.getEntries();
        let closedTodayCount = 0;
        let closedTodayPnl = 0;
        for (const e of entries) {
            if (e.id.startsWith('jrn-seed-'))
                continue;
            if (e.action !== 'EXECUTED')
                continue;
            // CRITICAL (#6 Finding #6): Scope strictly to activeAccountId (legacy non-ct entries map to paper-primary)
            const entryAccountId = e.accountId ?? (e.id.startsWith('jrn-ct-') ? 'ctrader-demo' : 'paper-primary');
            if (entryAccountId !== this.activeAccountId)
                continue;
            const t = e.closedAt ?? e.timestamp;
            const tSec = t > 1e12 ? Math.floor(t / 1000) : t;
            if (tSec >= todayStartSec) {
                closedTodayCount += 1;
                closedTodayPnl += e.pnlDollars ?? 0;
            }
        }
        const openTodayCount = this.positions.filter((p) => {
            const tSec = p.openedAt > 1e12 ? Math.floor(p.openedAt / 1000) : p.openedAt;
            return tSec >= todayStartSec;
        }).length;
        const openRealizedToday = this.positions.reduce((acc, p) => {
            const tSec = p.openedAt > 1e12 ? Math.floor(p.openedAt / 1000) : p.openedAt;
            return acc + (tSec >= todayStartSec ? p.realizedPnl : 0);
        }, 0);
        this.portfolio.todayTrades = closedTodayCount + openTodayCount;
        this.portfolio.todayPnl = Number((closedTodayPnl + openRealizedToday).toFixed(2));
        const ledger = this.accounts.get(this.activeAccountId);
        if (ledger) {
            ledger.todayTrades = this.portfolio.todayTrades;
            ledger.todayPnl = this.portfolio.todayPnl;
            ledger.tradingDayUtc = new Date(nowMs).toISOString().slice(0, 10);
        }
        // CRITICAL: Auto-disarm yesterday's expired Daily Loss Auto Circuit Breaker once a fresh UTC day resets todayPnl!
        // Never touch a manual operator Kill Switch — ONLY clear an auto daily cap that is no longer breached today!
        if (this.portfolio.killSwitchEngaged &&
            this.portfolio.killSwitchReason?.startsWith('Auto Circuit Breaker:') &&
            this.portfolio.todayPnl > -this.riskConfig.maxDailyLossDollars) {
            this.portfolio.killSwitchEngaged = false;
            this.portfolio.killSwitchReason = null;
            if (ledger) {
                ledger.killSwitchEngaged = false;
                ledger.killSwitchReason = null;
            }
        }
        this.recomputePortfolio();
    }
    ensureUtcDayFresh(nowMs = Date.now()) {
        const curUtc = new Date(nowMs).toISOString().slice(0, 10);
        let rolled = false;
        for (const acc of this.accounts.values()) {
            if (acc.tradingDayUtc !== curUtc) {
                acc.tradingDayUtc = curUtc;
                acc.todayTrades = 0;
                acc.todayPnl = 0;
                if (acc.killSwitchEngaged && acc.killSwitchReason?.startsWith('Auto Circuit Breaker:')) {
                    acc.killSwitchEngaged = false;
                    acc.killSwitchReason = null;
                }
                rolled = true;
            }
        }
        if (rolled) {
            this.syncDailyStatsFromJournal(nowMs);
        }
        return rolled;
    }
    hydrateState(params) {
        // CRITICAL: Never hydrate broker-tagged cTrader positions into paper-primary fallback storage!
        if (Array.isArray(params.positions) && params.positions.length > 0) {
            this.positions = params.positions
                .filter((p) => !p.brokerPositionId)
                .map((p) => ({ ...p }));
        }
        if (typeof params.balance === 'number' &&
            Number.isFinite(params.balance)) {
            this.portfolio.balance = Number(params.balance.toFixed(2));
        }
        // Always derive todayTrades & todayPnl from real >= 00:00 UTC trades — never trust stale persisted counts!
        this.syncDailyStatsFromJournal();
        this.saveCurrentToLedger();
        this.recomputePortfolio();
    }
    executeApprovedPlan(params) {
        const { plan, decision, ariaScore, session, oracleAgreed, candleTime, entryDailyBarEpoch, openedMidBar15mTime, brokerFill, } = params;
        const actualEntry = brokerFill?.entryPrice ?? plan.entryPrice;
        const actualSl = brokerFill?.stopLoss ?? plan.stopLoss;
        const actualTp2 = brokerFill?.takeProfit ?? plan.takeProfit2;
        const actualLots = brokerFill?.lots ?? plan.lotSize;
        const pos = {
            id: brokerFill ? `pos-ct-${brokerFill.brokerPositionId}` : `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            symbol: plan.symbol,
            direction: plan.direction,
            status: 'OPEN',
            entryPrice: actualEntry,
            currentPrice: actualEntry,
            stopLoss: actualSl,
            originalStopLoss: actualSl,
            takeProfit1: plan.takeProfit1,
            takeProfit2: actualTp2,
            tp1Hit: false,
            lotSize: actualLots,
            remainingSize: actualLots,
            riskDollars: plan.riskDollars,
            unrealizedPnl: 0,
            realizedPnl: 0,
            rMultiple: 0,
            mae: 0,
            mfe: 0,
            openedAt: candleTime,
            setupName: plan.setupName,
            ariaScoreAtEntry: ariaScore,
            sessionAtEntry: session,
            oracleAgreedAtEntry: oracleAgreed,
            decisionId: decision.id,
            convictionTier: plan.convictionTier,
            strategyEngine: plan.strategyEngine,
            lastDailyEvalEpoch: entryDailyBarEpoch,
            daysHeld: entryDailyBarEpoch !== undefined ? 0 : undefined,
            pyramidLegs: 0,
            maxPyramidLegs: 1,
            isPyramidLeg: false,
            houseMoneyLocked: false,
            brokerPositionId: brokerFill?.brokerPositionId,
            brokerLive: brokerFill?.live,
            brokerAccountNumber: brokerFill?.accountNumber,
            lastSyncedSl: brokerFill ? actualSl : undefined,
        };
        if (openedMidBar15mTime !== undefined) {
            this.midBarEntryBarTimeByPosId.set(pos.id, openedMidBar15mTime);
        }
        this.positions.push(pos);
        this.portfolio.todayTrades += 1;
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        return pos;
    }
    /**
     * STRICT WINNER-ONLY HOUSE-MONEY PYRAMID ADD-ON (0.50x).
     * Gated 100% by `evaluateWinnerPyramidOpportunity`:
     *  - NEVER averages down on losing or un-breakevened positions!
     *  - Max 1 pyramid leg per base position, only when SL is locked risk-free at BE+ and unrealizedR >= 1.15R.
     */
    openWinnerPyramidLeg(params) {
        const basePos = this.positions.find((p) => p.symbol === params.symbol && p.status === 'OPEN' && !p.isPyramidLeg);
        const existingLegs = Math.max(basePos?.pyramidLegs ?? 0, this.positions.filter((p) => p.symbol === params.symbol && Boolean(p.isPyramidLeg)).length);
        const decision = evaluateWinnerPyramidOpportunity({
            symbol: params.symbol,
            direction: params.direction,
            position: basePos,
            currentPrice: params.currentPrice,
            existingPyramidLegs: existingLegs,
            portfolio: this.portfolio,
            riskConfig: this.riskConfig,
            lookahead: params.lookahead ?? null,
            tech: params.tech ?? null,
            fresh5mConfirmation: params.fresh5mConfirmation,
            fresh15mConfirmation: params.fresh15mConfirmation,
            proposedStopLoss: params.proposedStopLoss,
            maxPyramidLegs: 1,
        });
        if (!decision.approved || !basePos || decision.proposedStopLoss === null) {
            return { decision, position: null };
        }
        const addOnPos = {
            id: `pos-pyr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            symbol: basePos.symbol,
            direction: basePos.direction,
            status: 'OPEN',
            entryPrice: params.currentPrice,
            currentPrice: params.currentPrice,
            stopLoss: decision.proposedStopLoss,
            originalStopLoss: decision.proposedStopLoss,
            takeProfit1: basePos.takeProfit2,
            takeProfit2: basePos.takeProfit2,
            tp1Hit: true, // Pyramid add-on rides directly with base runner's TP2 / trailing stop
            lotSize: decision.proposedLotSize,
            remainingSize: decision.proposedLotSize,
            riskDollars: decision.riskDollars,
            unrealizedPnl: 0,
            realizedPnl: 0,
            rMultiple: 0,
            mae: 0,
            mfe: 0,
            openedAt: params.candleTime,
            setupName: `${basePos.setupName} [0.50x Winner Pyramid]`,
            ariaScoreAtEntry: basePos.ariaScoreAtEntry,
            sessionAtEntry: basePos.sessionAtEntry,
            oracleAgreedAtEntry: basePos.oracleAgreedAtEntry,
            decisionId: params.decisionId,
            convictionTier: basePos.convictionTier,
            strategyEngine: basePos.strategyEngine,
            pyramidLegs: 1,
            maxPyramidLegs: 1,
            isPyramidLeg: true,
            houseMoneyLocked: true,
        };
        basePos.pyramidLegs = existingLegs + 1;
        basePos.maxPyramidLegs = 1;
        basePos.houseMoneyLocked = true;
        this.positions.push(addOnPos);
        this.portfolio.todayTrades += 1;
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        return { decision, position: addOnPos };
    }
    /**
     * v180-friday-super-fusion: Non-Choking Friday Stage-1 Risk-Cut Shield evaluated strictly on CLOSED 5m bars.
     * When !pos.tp1Hit && MFE >= +0.85R, slides SL monotonically to -0.35R (cutting reversal losses by 65%)
     * while keeping ZERO pre-TP1 BE and ZERO pre-TP1 trailing so winners smash TP1 = +2.0R freely!
     */
    processClosed5mRiskCut(symbol, closed5mBar) {
        if (!closed5mBar.isClosed)
            return [];
        const decimals = symbol.includes('JPY') || symbol === 'BOOM1000' || symbol === 'XAG/USD'
            ? 3
            : symbol === 'EUR/USD' || symbol === 'GBP/USD'
                ? 5
                : symbol === 'R_50'
                    ? 4
                    : 2;
        const roundP = (v) => Number(v.toFixed(decimals));
        const updated = [];
        for (const pos of this.positions) {
            if (pos.symbol !== symbol || pos.status !== 'OPEN' || pos.tp1Hit)
                continue;
            // v200/v204: Never choke multi-day Quant Core or V204 alpha sleeve positions with 5m intraday risk cuts
            if (pos.strategyEngine === 'QUANT_IBS' ||
                pos.strategyEngine === 'QUANT_CTA' ||
                isV204SleeveEngine(pos.strategyEngine)) {
                continue;
            }
            // v200 Bug Fix: Never evaluate pre-entry 5m bars closing at or before the entry 15m candle
            if (closed5mBar.time < pos.openedAt + 900)
                continue;
            const isSell = pos.direction === 'SELL';
            const initialRiskDist = Math.max(Math.abs(pos.entryPrice - pos.originalStopLoss), 1e-6);
            const bestPrice = isSell ? closed5mBar.low : closed5mBar.high;
            const favorableR = isSell
                ? (pos.entryPrice - bestPrice) / initialRiskDist
                : (bestPrice - pos.entryPrice) / initialRiskDist;
            pos.mfe = Number(Math.max(pos.mfe, favorableR).toFixed(2));
            if (pos.mfe >= 0.85) {
                const reducedSl = roundP(isSell
                    ? pos.entryPrice + initialRiskDist * 0.35
                    : pos.entryPrice - initialRiskDist * 0.35);
                const improves = isSell ? reducedSl < pos.stopLoss : reducedSl > pos.stopLoss;
                if (improves) {
                    pos.stopLoss = reducedSl;
                    updated.push({ ...pos });
                    if (pos.brokerPositionId) {
                        const prevSynced = pos.lastSyncedSl ?? pos.originalStopLoss;
                        const pendingTarget = this.pendingSlSyncByPosId.get(pos.id);
                        const brokerImproves = isSell ? reducedSl < prevSynced : reducedSl > prevSynced;
                        if (brokerImproves && pendingTarget !== reducedSl) {
                            this.pendingSlSyncByPosId.set(pos.id, reducedSl);
                            this.pendingBrokerActions.push({
                                kind: 'AMEND_SL',
                                symbol: pos.symbol,
                                positionId: pos.id,
                                brokerPositionId: pos.brokerPositionId,
                                sl: reducedSl,
                                tp: pos.takeProfit2,
                                reason: `Friday Stage-1 Risk-Cut Shield (+${pos.mfe.toFixed(2)}R MFE) → cTrader SL ${reducedSl} (-0.35R cap)`,
                                actionId: `stg1-${pos.brokerPositionId}-${Math.round(reducedSl * 100000)}`,
                            });
                        }
                    }
                }
            }
        }
        if (updated.length > 0) {
            this.saveCurrentToLedger();
        }
        return updated;
    }
    applyQuantCoreDailyAction(positionId, action) {
        const idx = this.positions.findIndex((p) => p.id === positionId);
        if (idx === -1)
            return { closedEntry: null, trailedPosition: null };
        const pos = this.positions[idx];
        pos.daysHeld = action.daysHeld;
        if (action.dailyEpoch !== null) {
            pos.lastDailyEvalEpoch = action.dailyEpoch;
        }
        if (action.action === 'HOLD') {
            this.saveCurrentToLedger();
            return { closedEntry: null, trailedPosition: null };
        }
        if (action.action === 'TRAIL_SL') {
            const initialRiskDist = Math.max(Math.abs(pos.entryPrice - pos.originalStopLoss), 1e-6);
            if (action.newStopLoss > pos.stopLoss) {
                pos.stopLoss = action.newStopLoss;
                pos.trailingActive = action.newStopLoss >= pos.entryPrice;
                pos.houseMoneyLocked = pos.trailingActive;
                pos.lockedProfitR = Number(Math.max(0, (pos.stopLoss - pos.entryPrice) / initialRiskDist).toFixed(2));
                if (pos.brokerPositionId) {
                    this.pendingSlSyncByPosId.set(pos.id, pos.stopLoss);
                    this.pendingBrokerActions.push({
                        kind: 'AMEND_SL',
                        symbol: pos.symbol,
                        positionId: pos.id,
                        brokerPositionId: pos.brokerPositionId,
                        sl: pos.stopLoss,
                        tp: pos.takeProfit2,
                        reason: action.reason,
                        actionId: `qcsl-${pos.brokerPositionId}-${Math.round(pos.stopLoss * 1000)}`,
                    });
                }
            }
            this.saveCurrentToLedger();
            this.recomputePortfolio();
            return { closedEntry: null, trailedPosition: { ...pos } };
        }
        // EXIT action
        const activeLedger = this.accounts.get(this.activeAccountId);
        const isBrokerPos = Boolean(pos.brokerPositionId && activeLedger?.brokerAuthorized);
        if (isBrokerPos && pos.brokerPositionId) {
            if (!this.closingPositionIds.has(pos.id)) {
                this.closingPositionIds.add(pos.id);
                this.pendingBrokerActions.push({
                    kind: 'FULL_CLOSE',
                    symbol: pos.symbol,
                    positionId: pos.id,
                    brokerPositionId: pos.brokerPositionId,
                    reason: action.reason,
                    actionId: `qcexit-${pos.brokerPositionId}-${action.dailyEpoch}`,
                });
            }
            this.saveCurrentToLedger();
            return { closedEntry: null, trailedPosition: null };
        }
        const mult = getContractMultiplier(pos.symbol);
        const move = pos.direction === 'SELL' ? pos.entryPrice - action.exitPrice : action.exitPrice - pos.entryPrice;
        const legPnl = move * pos.remainingSize * mult;
        const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
        const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
        this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
        this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
        this.positions.splice(idx, 1);
        const outcome = Math.abs(rMult) <= 0.08 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS';
        const entry = {
            id: `jrn-qc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            accountId: this.activeAccountId,
            timestamp: pos.openedAt,
            closedAt: action.dailyEpoch + 86400,
            symbol: pos.symbol,
            action: 'EXECUTED',
            direction: pos.direction,
            setupName: pos.setupName,
            session: pos.sessionAtEntry,
            ariaScore: pos.ariaScoreAtEntry,
            oracleAgreed: pos.oracleAgreedAtEntry,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: pos.entryPrice,
            exitPrice: action.exitPrice,
            stopLoss: pos.originalStopLoss,
            takeProfit: pos.takeProfit2,
            lotSize: pos.lotSize,
            riskDollars: pos.riskDollars,
            pnlDollars: totalPnl,
            rMultiple: rMult,
            mae: pos.mae,
            mfe: pos.mfe,
            outcome,
            notes: `${action.reason} (${rMult >= 0 ? '+' : ''}${rMult}R / $${totalPnl}).`,
            lessons: [`Quant Core ${pos.strategyEngine} completed in ${action.daysHeld} daily bar(s).`],
        };
        this.journal.addEntry(entry);
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        return { closedEntry: entry, trailedPosition: null };
    }
    closeV204Position(positionId, exitPrice, exitEpoch, reason) {
        const idx = this.positions.findIndex((p) => p.id === positionId);
        if (idx === -1)
            return null;
        const pos = this.positions[idx];
        const activeLedger = this.accounts.get(this.activeAccountId);
        const isBrokerPos = Boolean(pos.brokerPositionId && activeLedger?.brokerAuthorized);
        if (isBrokerPos && pos.brokerPositionId) {
            if (!this.closingPositionIds.has(pos.id)) {
                this.closingPositionIds.add(pos.id);
                this.pendingBrokerActions.push({
                    kind: 'FULL_CLOSE',
                    symbol: pos.symbol,
                    positionId: pos.id,
                    brokerPositionId: pos.brokerPositionId,
                    reason,
                    actionId: `v204ex-${pos.brokerPositionId}-${exitEpoch}`,
                });
            }
            this.saveCurrentToLedger();
            return null;
        }
        const mult = getContractMultiplier(pos.symbol);
        const move = pos.direction === 'SELL' ? pos.entryPrice - exitPrice : exitPrice - pos.entryPrice;
        const legPnl = move * pos.remainingSize * mult;
        const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
        const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
        this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
        this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
        this.positions.splice(idx, 1);
        const outcome = Math.abs(rMult) <= 0.08 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS';
        const entry = {
            id: `jrn-v204-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            accountId: this.activeAccountId,
            timestamp: pos.openedAt,
            closedAt: exitEpoch,
            symbol: pos.symbol,
            action: 'EXECUTED',
            direction: pos.direction,
            setupName: pos.setupName,
            session: pos.sessionAtEntry,
            ariaScore: pos.ariaScoreAtEntry,
            oracleAgreed: pos.oracleAgreedAtEntry,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: pos.entryPrice,
            exitPrice,
            stopLoss: pos.originalStopLoss,
            takeProfit: pos.takeProfit2,
            lotSize: pos.lotSize,
            riskDollars: pos.riskDollars,
            pnlDollars: totalPnl,
            rMultiple: rMult,
            mae: pos.mae,
            mfe: pos.mfe,
            outcome,
            notes: `${reason} (${rMult >= 0 ? '+' : ''}${rMult}R / $${totalPnl}).`,
            lessons: [`APEX v204 ${pos.strategyEngine} exited cleanly via deterministic rule.`],
        };
        this.journal.addEntry(entry);
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        return entry;
    }
    /**
     * Mark-to-market all open positions on a candle update, triggering TP1 (50% partial + BE or Fixed 2.0R full exit),
     * Early 1.0R Breakeven Shield, Monotonic Dynamic ATR Trailing Stop after Breakeven,
     * TP2 (full exit), or Stop Loss, and recording closed trades to the Journal Learner.
     */
    processMarketCandle(symbol, candle, atr14, techContext, isBarClose = false, symbolPolicy) {
        const closedEntries = [];
        const remaining = [];
        const mult = getContractMultiplier(symbol);
        const decimals = symbol.includes('JPY') || symbol === 'BOOM1000' || symbol === 'XAG/USD'
            ? 3
            : symbol === 'EUR/USD' || symbol === 'GBP/USD'
                ? 5
                : symbol === 'R_50'
                    ? 4
                    : 2;
        const roundP = (v) => Number(v.toFixed(decimals));
        // Process resting Institutional OB/FVG Equilibrium Limit Orders first
        const keptOrders = [];
        for (const ord of this.pendingOrders) {
            if (ord.symbol !== symbol) {
                keptOrders.push(ord);
                continue;
            }
            const tapped = ord.direction === 'SELL'
                ? candle.high >= ord.limitPrice && candle.low <= ord.limitPrice
                : candle.low <= ord.limitPrice && candle.high >= ord.limitPrice;
            const alreadyOpen = this.positions.some((p) => p.symbol === symbol);
            if (tapped &&
                !alreadyOpen &&
                !this.portfolio.killSwitchEngaged &&
                this.positions.length < this.riskConfig.maxConcurrentPositions) {
                const pos = {
                    id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    symbol: ord.symbol,
                    direction: ord.direction,
                    status: 'OPEN',
                    entryPrice: ord.limitPrice,
                    currentPrice: candle.close,
                    stopLoss: ord.stopLoss,
                    originalStopLoss: ord.stopLoss,
                    takeProfit1: ord.takeProfit1,
                    takeProfit2: ord.takeProfit2,
                    tp1Hit: false,
                    barsHeld: 0,
                    lotSize: ord.lotSize,
                    remainingSize: ord.lotSize,
                    riskDollars: ord.riskDollars,
                    unrealizedPnl: 0,
                    realizedPnl: 0,
                    rMultiple: 0,
                    mae: 0,
                    mfe: 0,
                    openedAt: candle.time,
                    setupName: `${ord.setupName} (Limit Fill)`,
                    ariaScoreAtEntry: ord.ariaScore,
                    sessionAtEntry: ord.session,
                    oracleAgreedAtEntry: ord.oracleAgreed,
                    decisionId: ord.decisionId,
                };
                this.positions.push(pos);
                this.portfolio.todayTrades += 1;
                continue;
            }
            if (isBarClose) {
                ord.expiresInBars -= 1;
            }
            if (ord.expiresInBars > 0) {
                keptOrders.push(ord);
            }
        }
        this.pendingOrders = keptOrders;
        for (const pos of this.positions) {
            if (pos.symbol !== symbol) {
                remaining.push(pos);
                continue;
            }
            const isSell = pos.direction === 'SELL';
            const initialRiskDist = Math.max(Math.abs(pos.entryPrice - pos.originalStopLoss), 1e-6);
            // Protect mid-bar 5m entries from pre-entry 15m bar wicks (#6 Finding #5):
            // While still on the exact 15m candle where a mid-bar 5m trade opened, evaluate post-entry close price only!
            const midBarTime = this.midBarEntryBarTimeByPosId.get(pos.id);
            const useCloseOnly = midBarTime !== undefined && candle.time === midBarTime;
            if (midBarTime !== undefined && (candle.time > midBarTime || isBarClose)) {
                this.midBarEntryBarTimeByPosId.delete(pos.id);
            }
            const evalHigh = useCloseOnly ? candle.close : candle.high;
            const evalLow = useCloseOnly ? candle.close : candle.low;
            // Track MAE & MFE in R-multiples
            const worstPrice = isSell ? evalHigh : evalLow;
            const bestPrice = isSell ? evalLow : evalHigh;
            const adverseR = isSell
                ? (pos.entryPrice - worstPrice) / initialRiskDist
                : (worstPrice - pos.entryPrice) / initialRiskDist;
            const favorableR = isSell
                ? (pos.entryPrice - bestPrice) / initialRiskDist
                : (bestPrice - pos.entryPrice) / initialRiskDist;
            pos.mae = Number(Math.min(pos.mae, adverseR).toFixed(2));
            pos.mfe = Number(Math.max(pos.mfe, favorableR).toFixed(2));
            // Only defer SL/TP settlement to cTrader when broker reconciliation is actively authorized!
            const activeLedger = this.accounts.get(this.activeAccountId);
            const isBrokerPos = Boolean(pos.brokerPositionId && activeLedger?.brokerAuthorized);
            const hitSl = !isBrokerPos && (isSell ? evalHigh >= pos.stopLoss : evalLow <= pos.stopLoss);
            const hitTp1 = !pos.tp1Hit && (isSell ? evalLow <= pos.takeProfit1 : evalHigh >= pos.takeProfit1);
            const hitTp2 = !isBrokerPos && (isSell ? evalLow <= pos.takeProfit2 : evalHigh >= pos.takeProfit2);
            if (hitSl) {
                const exitPrice = pos.stopLoss;
                const move = isSell ? pos.entryPrice - exitPrice : exitPrice - pos.entryPrice;
                const legPnl = move * pos.remainingSize * mult;
                const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
                const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
                const outcome = Math.abs(rMult) <= 0.12 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS';
                const entry = {
                    id: `jrn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    accountId: this.activeAccountId,
                    timestamp: pos.openedAt,
                    closedAt: candle.time,
                    symbol: pos.symbol,
                    action: 'EXECUTED',
                    direction: pos.direction,
                    setupName: pos.setupName,
                    session: pos.sessionAtEntry,
                    ariaScore: pos.ariaScoreAtEntry,
                    oracleAgreed: pos.oracleAgreedAtEntry,
                    sentinelRegime: 'PULLBACK_IN_TREND',
                    entryPrice: pos.entryPrice,
                    exitPrice,
                    stopLoss: pos.originalStopLoss,
                    takeProfit: pos.takeProfit2,
                    lotSize: pos.lotSize,
                    riskDollars: pos.riskDollars,
                    pnlDollars: totalPnl,
                    rMultiple: rMult,
                    mae: pos.mae,
                    mfe: pos.mfe,
                    outcome,
                    notes: pos.trailingActive
                        ? `Dynamic ATR Trailing Stop banked +${rMult}R ($${totalPnl}) at ${exitPrice} (locked runner profit after MFE +${pos.mfe}R).`
                        : pos.tp1Hit
                            ? `TP1 partial banked + runner closed at breakeven stop (${exitPrice}).`
                            : `Stop-loss hit at ${exitPrice} (${rMult}R). Risk firewall capped exposure.`,
                    lessons: [
                        pos.trailingActive
                            ? 'Post-BE ATR trailing stop captured extended trend profit without giving back gains.'
                            : pos.tp1Hit
                                ? 'Auto-BE after TP1 protected realized gains during retracement.'
                                : `MAE reached ${pos.mae}R; inspect sweep depth around entry zone.`,
                    ],
                };
                this.journal.addEntry(entry);
                closedEntries.push(entry);
                continue;
            }
            // Check TP1: Engine B Fixed 2.0R closes 100% cleanly; Engine A/C Runner V3 banks 50% + locks BE!
            if (hitTp1) {
                const isFixedFullTarget = pos.strategyEngine === 'SWEEP_RECLAIM' ||
                    Math.abs(pos.takeProfit2 - pos.takeProfit1) <= 1e-6;
                pos.tp1Hit = true;
                if (isFixedFullTarget) {
                    if (isBrokerPos && pos.brokerPositionId) {
                        if (!this.closingPositionIds.has(pos.id)) {
                            this.closingPositionIds.add(pos.id);
                            this.pendingBrokerActions.push({
                                kind: 'FULL_CLOSE',
                                symbol: pos.symbol,
                                positionId: pos.id,
                                brokerPositionId: pos.brokerPositionId,
                                reason: `Fixed +2.0R target hit @ ${pos.takeProfit1} (Engine B Sweep & Reclaim)`,
                                actionId: `tpfix-${pos.brokerPositionId}`,
                            });
                        }
                        remaining.push(pos);
                        continue;
                    }
                    const exitPrice = pos.takeProfit1;
                    const moveFix = isSell ? pos.entryPrice - exitPrice : exitPrice - pos.entryPrice;
                    const legPnl = moveFix * pos.remainingSize * mult;
                    const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
                    const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
                    this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
                    this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
                    const entry = {
                        id: `jrn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        accountId: this.activeAccountId,
                        timestamp: pos.openedAt,
                        closedAt: candle.time,
                        symbol: pos.symbol,
                        action: 'EXECUTED',
                        direction: pos.direction,
                        setupName: pos.setupName,
                        session: pos.sessionAtEntry,
                        ariaScore: pos.ariaScoreAtEntry,
                        oracleAgreed: pos.oracleAgreedAtEntry,
                        sentinelRegime: 'PULLBACK_IN_TREND',
                        entryPrice: pos.entryPrice,
                        exitPrice,
                        stopLoss: pos.originalStopLoss,
                        takeProfit: pos.takeProfit1,
                        lotSize: pos.lotSize,
                        riskDollars: pos.riskDollars,
                        pnlDollars: totalPnl,
                        rMultiple: rMult,
                        mae: pos.mae,
                        mfe: pos.mfe,
                        outcome: 'WIN',
                        notes: pos.strategyEngine === 'QUANT_IBS' || pos.strategyEngine === 'QUANT_CTA'
                            ? `Quant Core ${pos.strategyEngine} intraday profit ceiling hit @ ${exitPrice} for +${rMult}R ($${totalPnl})`
                            : pos.strategyEngine === 'SWEEP_RECLAIM'
                                ? `Engine B Fixed +2.0R target hit @ ${exitPrice} for +${rMult}R ($${totalPnl}) — 100% banked cleanly.`
                                : `v180-E Fixed +2.0R target hit @ ${exitPrice} for +${rMult}R ($${totalPnl}) — 100% banked cleanly.`,
                        lessons: [
                            pos.strategyEngine === 'QUANT_IBS' || pos.strategyEngine === 'QUANT_CTA'
                                ? `Quant Core ${pos.strategyEngine} intraday profit ceiling captured +${rMult}R.`
                                : pos.strategyEngine === 'SWEEP_RECLAIM'
                                    ? `Failed-Auction Sweep & Reclaim delivered clean full +${rMult}R payoff.`
                                    : `v180-E Pullback-Into-Value banked clean full +${rMult}R target.`,
                        ],
                    };
                    this.journal.addEntry(entry);
                    closedEntries.push(entry);
                    continue;
                }
                const canPartial = pos.remainingSize >= 0.02;
                if (!isBrokerPos && canPartial) {
                    const partialLots = Number((pos.remainingSize * 0.5).toFixed(2));
                    if (partialLots > 0 && pos.remainingSize - partialLots >= 0.01) {
                        const move1 = isSell ? pos.entryPrice - pos.takeProfit1 : pos.takeProfit1 - pos.entryPrice;
                        const partialPnl = Number((move1 * partialLots * mult).toFixed(2));
                        pos.realizedPnl = Number((pos.realizedPnl + partialPnl).toFixed(2));
                        pos.remainingSize = Number((pos.remainingSize - partialLots).toFixed(2));
                        this.portfolio.balance = Number((this.portfolio.balance + partialPnl).toFixed(2));
                        this.portfolio.todayPnl = Number((this.portfolio.todayPnl + partialPnl).toFixed(2));
                    }
                }
                if (this.riskConfig.autoBreakevenAtTp1) {
                    pos.stopLoss = pos.entryPrice;
                    pos.houseMoneyLocked = true;
                }
                if (pos.brokerPositionId) {
                    if (canPartial) {
                        this.pendingBrokerActions.push({
                            kind: 'PARTIAL_CLOSE',
                            symbol: pos.symbol,
                            positionId: pos.id,
                            brokerPositionId: pos.brokerPositionId,
                            fraction: 0.5,
                            reason: `TP1 hit @ ${pos.takeProfit1} — banking 50% real broker profit`,
                            actionId: `tp1-${pos.brokerPositionId}`,
                        });
                    }
                    if (this.riskConfig.autoBreakevenAtTp1) {
                        // Do NOT set pos.lastSyncedSl yet (#6 Finding #11) — confirmed only after ctrader.amendStopLoss returns ok!
                        this.pendingSlSyncByPosId.set(pos.id, pos.entryPrice);
                        this.pendingBrokerActions.push({
                            kind: 'AMEND_SL',
                            symbol: pos.symbol,
                            positionId: pos.id,
                            brokerPositionId: pos.brokerPositionId,
                            sl: pos.entryPrice,
                            tp: pos.takeProfit2,
                            reason: `TP1 Breakeven Shield → moving cTrader SL to ${pos.entryPrice}`,
                            actionId: `tp1be-${pos.brokerPositionId}`,
                        });
                    }
                }
            }
            if (!isBrokerPos && (hitTp2 || pos.remainingSize <= 0)) {
                const exitPrice = pos.takeProfit2;
                const move2 = isSell ? pos.entryPrice - exitPrice : exitPrice - pos.entryPrice;
                const legPnl = move2 * pos.remainingSize * mult;
                const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
                const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
                const entry = {
                    id: `jrn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    accountId: this.activeAccountId,
                    timestamp: pos.openedAt,
                    closedAt: candle.time,
                    symbol: pos.symbol,
                    action: 'EXECUTED',
                    direction: pos.direction,
                    setupName: pos.setupName,
                    session: pos.sessionAtEntry,
                    ariaScore: pos.ariaScoreAtEntry,
                    oracleAgreed: pos.oracleAgreedAtEntry,
                    sentinelRegime: 'PULLBACK_IN_TREND',
                    entryPrice: pos.entryPrice,
                    exitPrice,
                    stopLoss: pos.originalStopLoss,
                    takeProfit: pos.takeProfit2,
                    lotSize: pos.lotSize,
                    riskDollars: pos.riskDollars,
                    pnlDollars: totalPnl,
                    rMultiple: rMult,
                    mae: pos.mae,
                    mfe: pos.mfe,
                    outcome: 'WIN',
                    notes: `Full target cascade hit! TP1 (${pos.takeProfit1}) + TP2 (${pos.takeProfit2}) cleared for +${rMult}R ($${totalPnl}).`,
                    lessons: [
                        `Clean ${pos.sessionAtEntry} continuation with ARIA ${pos.ariaScoreAtEntry}% and MFE ${pos.mfe}R.`,
                    ],
                };
                this.journal.addEntry(entry);
                closedEntries.push(entry);
                continue;
            }
            const isQuantCorePos = pos.strategyEngine === 'QUANT_IBS' ||
                pos.strategyEngine === 'QUANT_CTA' ||
                isV204SleeveEngine(pos.strategyEngine);
            // Step 1A: Non-Choking Friday Stage-1 Risk-Cut Shield (v180-friday-super-fusion; skipped for Daily Quant Core)
            // Safety net on closed 15m bars (primary fires on closed 5m bars via processClosed5mRiskCut):
            // At >= +0.85R MFE before TP1, slides SL monotonically to -0.35R WITHOUT locking BE or trailing!
            const prevSlBeforeShield = pos.stopLoss;
            if (!isQuantCorePos && isBarClose && !pos.tp1Hit && pos.mfe >= 0.85) {
                const reducedSl = roundP(isSell
                    ? pos.entryPrice + initialRiskDist * 0.35
                    : pos.entryPrice - initialRiskDist * 0.35);
                const improves = isSell ? reducedSl < pos.stopLoss : reducedSl > pos.stopLoss;
                if (improves) {
                    pos.stopLoss = reducedSl;
                }
            }
            // Optional legacy early BE (off by default in v175/v180!)
            const riskCutTrigger = symbolPolicy?.riskCutMfeR ?? 0.6;
            const earlyBeTrigger = symbolPolicy?.earlyBeMfeR ?? 1.0;
            if (this.riskConfig.earlyBreakevenAt1R && !isQuantCorePos && pos.mfe >= riskCutTrigger && pos.mfe < earlyBeTrigger) {
                const reducedSl = roundP(isSell
                    ? pos.entryPrice + initialRiskDist * 0.35
                    : pos.entryPrice - initialRiskDist * 0.35);
                const improves = isSell ? reducedSl < pos.stopLoss : reducedSl > pos.stopLoss;
                if (improves) {
                    pos.stopLoss = reducedSl;
                }
            }
            // Step 1B: Stage-2 Adaptive Early Breakeven Profit-Shield (0.80R on give-back pairs, 1.0R default!)
            if (this.riskConfig.earlyBreakevenAt1R && !isQuantCorePos && pos.mfe >= earlyBeTrigger) {
                const alreadyProtected = isSell
                    ? pos.stopLoss <= pos.entryPrice
                    : pos.stopLoss >= pos.entryPrice;
                if (!alreadyProtected) {
                    pos.stopLoss = pos.entryPrice;
                }
                pos.houseMoneyLocked = true;
            }
            // Step 2: Monotonic Dynamic ATR Trailing Stop (Phase 2 #30/#31: STRICTLY post-TP1 AND closed 15m bars only!)
            // Never chokes winners at +0.71R on transient 1s ticks before TP1 (+2.0R) is banked!
            const isAtOrPastBe = isSell
                ? pos.stopLoss <= pos.entryPrice
                : pos.stopLoss >= pos.entryPrice;
            if (isAtOrPastBe) {
                pos.houseMoneyLocked = true;
            }
            if (this.riskConfig.trailingStopEnabled && !isQuantCorePos && pos.tp1Hit && isBarClose && isAtOrPastBe) {
                const trailMult = Math.max(0.8, Math.min(3.5, this.riskConfig.trailingAtrMultiple || 2.4));
                const trailDist = atr14 && atr14 > 0 ? atr14 * trailMult : initialRiskDist * 1.1;
                if (isSell) {
                    const candidateSl = roundP(candle.close + trailDist);
                    // Strictly monotonic: ONLY ratchet SL lower into profit, never wider!
                    if (candidateSl < pos.stopLoss && candidateSl < pos.entryPrice) {
                        pos.stopLoss = candidateSl;
                    }
                    const lockedDist = pos.entryPrice - pos.stopLoss;
                    pos.trailingActive = lockedDist > initialRiskDist * 0.03;
                    pos.lockedProfitR = Number(Math.max(0, lockedDist / initialRiskDist).toFixed(2));
                }
                else {
                    const candidateSl = roundP(candle.close - trailDist);
                    // Strictly monotonic: ONLY ratchet SL higher into profit, never wider!
                    if (candidateSl > pos.stopLoss && candidateSl > pos.entryPrice) {
                        pos.stopLoss = candidateSl;
                    }
                    const lockedDist = pos.stopLoss - pos.entryPrice;
                    pos.trailingActive = lockedDist > initialRiskDist * 0.03;
                    pos.lockedProfitR = Number(Math.max(0, lockedDist / initialRiskDist).toFixed(2));
                }
            }
            // Sync real cTrader SL whenever Early 1R BE or Monotonic ATR Trail tightens SL meaningfully
            // (#6 Finding #11: NEVER optimistically overwrite pos.lastSyncedSl before broker confirms ok!)
            if (pos.brokerPositionId) {
                const prevSynced = pos.lastSyncedSl ?? pos.originalStopLoss;
                const pendingTarget = this.pendingSlSyncByPosId.get(pos.id);
                const minStep = atr14 && atr14 > 0 ? atr14 * 0.12 : initialRiskDist * 0.08;
                const improved = isSell ? pos.stopLoss < prevSynced : pos.stopLoss > prevSynced;
                const notAlreadyQueued = pendingTarget === undefined || Math.abs(pendingTarget - pos.stopLoss) >= minStep * 0.5;
                if (improved &&
                    notAlreadyQueued &&
                    (Math.abs(pos.stopLoss - prevSynced) >= minStep || pos.stopLoss !== prevSlBeforeShield)) {
                    this.pendingSlSyncByPosId.set(pos.id, pos.stopLoss);
                    this.pendingBrokerActions.push({
                        kind: 'AMEND_SL',
                        symbol: pos.symbol,
                        positionId: pos.id,
                        brokerPositionId: pos.brokerPositionId,
                        sl: pos.stopLoss,
                        tp: pos.takeProfit2,
                        reason: pos.trailingActive
                            ? `Monotonic ATR Trail → cTrader SL ${pos.stopLoss} (+${pos.lockedProfitR ?? 0}R locked)`
                            : `Early 1.0R Breakeven Shield → cTrader SL ${pos.stopLoss}`,
                        actionId: `sl-${pos.brokerPositionId}-${Math.round(pos.stopLoss * 100000)}`,
                    });
                }
            }
            // Still open -> update mark-to-market & Active In-Trade AI Management
            pos.currentPrice = candle.close;
            if (isBarClose) {
                pos.barsHeld = (pos.barsHeld ?? 0) + 1;
            }
            const openMove = isSell ? pos.entryPrice - candle.close : candle.close - pos.entryPrice;
            pos.unrealizedPnl = Number((openMove * pos.remainingSize * mult).toFixed(2));
            pos.rMultiple = Number(((pos.realizedPnl + pos.unrealizedPnl) / Math.max(pos.riskDollars, 1)).toFixed(2));
            // Active In-Trade AI Management #1: Structure Invalidation Early Exit (cuts doomed losers at ~-0.4R instead of -1.0R!)
            // v200 Bug Fix: Exempt counter-trend SWEEP_RECLAIM and Daily Quant Core (QUANT_IBS / QUANT_CTA) positions!
            const exemptFromStructCut = isQuantCorePos || pos.strategyEngine === 'SWEEP_RECLAIM';
            const notAtBeYet = isSell ? pos.stopLoss > pos.entryPrice : pos.stopLoss < pos.entryPrice;
            if (!exemptFromStructCut &&
                isBarClose &&
                this.riskConfig.structureEarlyExitEnabled &&
                notAtBeYet &&
                techContext &&
                pos.rMultiple < -0.25 &&
                pos.rMultiple > -0.82) {
                const latestStruct = techContext.structureEvents[techContext.structureEvents.length - 1];
                const opposingFlip = isSell
                    ? techContext.emaStack === 'BULLISH' &&
                        latestStruct?.type === 'CHoCH' &&
                        latestStruct.direction === 'BULLISH' &&
                        latestStruct.time >= pos.openedAt
                    : techContext.emaStack === 'BEARISH' &&
                        latestStruct?.type === 'CHoCH' &&
                        latestStruct.direction === 'BEARISH' &&
                        latestStruct.time >= pos.openedAt;
                if (opposingFlip) {
                    if (isBrokerPos && pos.brokerPositionId) {
                        // CRITICAL (#6 Finding #3): Do not locally delete or mutate balance on broker positions before broker confirmation!
                        if (!this.closingPositionIds.has(pos.id)) {
                            this.closingPositionIds.add(pos.id);
                            this.pendingBrokerActions.push({
                                kind: 'FULL_CLOSE',
                                symbol: pos.symbol,
                                positionId: pos.id,
                                brokerPositionId: pos.brokerPositionId,
                                reason: `Structure-Invalidation Early Cut on cTrader #${pos.brokerPositionId}`,
                                actionId: `cut-${pos.brokerPositionId}`,
                            });
                        }
                        remaining.push(pos);
                        continue;
                    }
                    const totalPnl = Number((pos.realizedPnl + pos.unrealizedPnl).toFixed(2));
                    this.portfolio.balance = Number((this.portfolio.balance + pos.unrealizedPnl).toFixed(2));
                    this.portfolio.todayPnl = Number((this.portfolio.todayPnl + pos.unrealizedPnl).toFixed(2));
                    const entry = {
                        id: `jrn-cut-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                        accountId: this.activeAccountId,
                        timestamp: pos.openedAt,
                        closedAt: candle.time,
                        symbol: pos.symbol,
                        action: 'EXECUTED',
                        direction: pos.direction,
                        setupName: pos.setupName,
                        session: pos.sessionAtEntry,
                        ariaScore: pos.ariaScoreAtEntry,
                        oracleAgreed: pos.oracleAgreedAtEntry,
                        sentinelRegime: 'PULLBACK_IN_TREND',
                        entryPrice: pos.entryPrice,
                        exitPrice: candle.close,
                        stopLoss: pos.originalStopLoss,
                        takeProfit: pos.takeProfit2,
                        pnlDollars: totalPnl,
                        rMultiple: pos.rMultiple,
                        mae: pos.mae,
                        mfe: pos.mfe,
                        outcome: 'LOSS',
                        notes: `Active Structure-Invalidation Early Cut @ ${candle.close} (${pos.rMultiple}R saved vs -1.0R full SL) after opposing CHoCH + EMA flip.`,
                        lessons: ['Active early invalidation cut reduced drawdown vs full stop loss.'],
                    };
                    this.journal.addEntry(entry);
                    closedEntries.push(entry);
                    continue;
                }
            }
            // Active In-Trade AI Management #2: Dead-Trade Time Stop (recycles stagnant capital)
            if (isBarClose &&
                this.riskConfig.deadTradeTimeStopBars > 0 &&
                (pos.barsHeld ?? 0) >= this.riskConfig.deadTradeTimeStopBars &&
                Math.abs(pos.rMultiple) < 0.25 &&
                !pos.tp1Hit) {
                if (isBrokerPos && pos.brokerPositionId) {
                    if (!this.closingPositionIds.has(pos.id)) {
                        this.closingPositionIds.add(pos.id);
                        this.pendingBrokerActions.push({
                            kind: 'FULL_CLOSE',
                            symbol: pos.symbol,
                            positionId: pos.id,
                            brokerPositionId: pos.brokerPositionId,
                            reason: `Dead-Trade Time Stop exit on cTrader #${pos.brokerPositionId}`,
                            actionId: `time-${pos.brokerPositionId}`,
                        });
                    }
                    remaining.push(pos);
                    continue;
                }
                const totalPnl = Number((pos.realizedPnl + pos.unrealizedPnl).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + pos.unrealizedPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + pos.unrealizedPnl).toFixed(2));
                const entry = {
                    id: `jrn-time-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                    accountId: this.activeAccountId,
                    timestamp: pos.openedAt,
                    closedAt: candle.time,
                    symbol: pos.symbol,
                    action: 'EXECUTED',
                    direction: pos.direction,
                    setupName: pos.setupName,
                    session: pos.sessionAtEntry,
                    ariaScore: pos.ariaScoreAtEntry,
                    oracleAgreed: pos.oracleAgreedAtEntry,
                    sentinelRegime: 'CHOP_RANGE',
                    entryPrice: pos.entryPrice,
                    exitPrice: candle.close,
                    stopLoss: pos.originalStopLoss,
                    takeProfit: pos.takeProfit2,
                    pnlDollars: totalPnl,
                    rMultiple: pos.rMultiple,
                    mae: pos.mae,
                    mfe: pos.mfe,
                    outcome: Math.abs(pos.rMultiple) <= 0.12 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS',
                    notes: `Dead-Trade Time Stop exited stagnant position after ${pos.barsHeld} bars (${pos.rMultiple}R) to recycle risk slot.`,
                    lessons: ['Time stop freed capital from sideways consolidation.'],
                };
                this.journal.addEntry(entry);
                closedEntries.push(entry);
                continue;
            }
            remaining.push(pos);
        }
        this.positions = remaining;
        this.recomputePortfolio();
        return closedEntries;
    }
    closePositionManual(positionId) {
        const idx = this.positions.findIndex((p) => p.id === positionId);
        if (idx === -1)
            return null;
        const pos = this.positions[idx];
        const mult = getContractMultiplier(pos.symbol);
        const isSell = pos.direction === 'SELL';
        const move = isSell ? pos.entryPrice - pos.currentPrice : pos.currentPrice - pos.entryPrice;
        const legPnl = move * pos.remainingSize * mult;
        const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
        const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
        this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
        this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
        this.positions.splice(idx, 1);
        this.recomputePortfolio();
        const entry = {
            id: `jrn-man-${Date.now()}`,
            accountId: this.activeAccountId,
            timestamp: pos.openedAt,
            closedAt: Math.floor(Date.now() / 1000),
            symbol: pos.symbol,
            action: 'EXECUTED',
            direction: pos.direction,
            setupName: pos.setupName,
            session: pos.sessionAtEntry,
            ariaScore: pos.ariaScoreAtEntry,
            oracleAgreed: pos.oracleAgreedAtEntry,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: pos.entryPrice,
            exitPrice: pos.currentPrice,
            stopLoss: pos.originalStopLoss,
            takeProfit: pos.takeProfit2,
            lotSize: pos.lotSize,
            riskDollars: pos.riskDollars,
            pnlDollars: totalPnl,
            rMultiple: rMult,
            mae: pos.mae,
            mfe: pos.mfe,
            outcome: Math.abs(rMult) <= 0.08 ? 'BREAKEVEN' : totalPnl > 0 ? 'WIN' : 'LOSS',
            notes: `Manually closed at ${pos.currentPrice} (${rMult}R / $${totalPnl}).`,
            lessons: ['Operator manual close recorded.'],
        };
        this.journal.addEntry(entry);
        return entry;
    }
    recomputePortfolio() {
        const floating = this.positions.reduce((acc, p) => acc + p.unrealizedPnl, 0);
        this.portfolio.floatingPnl = Number(floating.toFixed(2));
        this.portfolio.equity = Number((this.portfolio.balance + floating).toFixed(2));
        const realizedLoss = Math.abs(Math.min(0, this.portfolio.todayPnl));
        this.portfolio.dailyLossRemaining = Number(Math.max(0, this.riskConfig.maxDailyLossDollars - realizedLoss).toFixed(2));
        if (!this.portfolio.killSwitchEngaged &&
            this.portfolio.todayPnl <= -this.riskConfig.maxDailyLossDollars) {
            this.portfolio.killSwitchEngaged = true;
            this.portfolio.killSwitchReason = `Auto Circuit Breaker: Daily loss cap (-$${this.riskConfig.maxDailyLossDollars.toFixed(2)}) reached`;
            const ledger = this.accounts.get(this.activeAccountId);
            if (ledger) {
                ledger.killSwitchEngaged = true;
                ledger.killSwitchReason = this.portfolio.killSwitchReason;
            }
        }
    }
}
/**
 * Deterministic Institutional Quantitative Backtester.
 * Runs the exact SMC + ARIA + Sentinel + Oracle + Trading Desk + Hard-Coded Risk Firewall
 * across an entire historical scenario series.
 */
export async function runScenarioBacktest(scenarioId, riskOverride) {
    const preset = SCENARIO_PRESETS.find((s) => s.id === scenarioId) ?? SCENARIO_PRESETS[0];
    const { symbol, candles } = generateScenarioSeries(preset.id);
    const btJournal = new JournalLearner(false);
    const btConfig = {
        ...DEFAULT_RISK_CONFIG,
        maxDailyTrades: 12, // multi-day backtest allowance
        ...riskOverride,
    };
    const btExec = new ExecutionEngine(btJournal, btConfig);
    const btDesk = new MultiAgentTradingDesk(''); // pure deterministic speed
    const equityCurve = [];
    let skippedSetups = 0;
    for (let i = 55; i < candles.length; i++) {
        const slice = candles.slice(0, i + 1).map((c) => ({ ...c, isClosed: true }));
        const currCandle = slice[slice.length - 1];
        btExec.processMarketCandle(symbol, currCandle);
        const tech = analyzeSmc(symbol, slice);
        const aria = evaluateAriaChecklist(tech);
        const sentinel = evaluateSentinel(tech);
        const oracle = evaluateOracle(tech, aria, sentinel);
        const decision = await btDesk.conveneDesk({
            tech,
            aria,
            sentinel,
            oracle,
            portfolio: btExec.getPortfolio(),
            openPositions: btExec.getPositions(),
            riskConfig: btExec.getRiskConfig(),
            journal: btJournal,
            allowLlm: false,
        });
        if (decision.verdict === 'EXECUTE' && decision.plan && decision.firewallResult?.approved) {
            btExec.executeApprovedPlan({
                plan: decision.plan,
                decision,
                ariaScore: aria.scorePct,
                session: tech.session,
                oracleAgreed: oracle.agreesWithAria,
                candleTime: currCandle.time,
            });
        }
        else if (aria.scorePct >= 65 && decision.verdict !== 'EXECUTE') {
            skippedSetups += 1;
        }
        equityCurve.push({
            index: i,
            time: currCandle.time,
            equity: btExec.getPortfolio().equity,
        });
    }
    // Close any open position at end of window
    for (const open of btExec.getPositions()) {
        btExec.closePositionManual(open.id);
    }
    const trades = btJournal.getEntries().filter((e) => e.action === 'EXECUTED');
    const wins = trades.filter((t) => t.outcome === 'WIN').length;
    const losses = trades.filter((t) => t.outcome === 'LOSS').length;
    const breakevens = trades.filter((t) => t.outcome === 'BREAKEVEN').length;
    const totalTrades = trades.length;
    const winRate = totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(1)) : 0;
    const rList = trades.map((t) => t.rMultiple ?? 0);
    const expectancyR = totalTrades > 0 ? Number((rList.reduce((a, b) => a + b, 0) / totalTrades).toFixed(2)) : 0;
    const grossWin = trades
        .filter((t) => (t.pnlDollars ?? 0) > 0)
        .reduce((a, t) => a + (t.pnlDollars ?? 0), 0);
    const grossLoss = Math.abs(trades
        .filter((t) => (t.pnlDollars ?? 0) < 0)
        .reduce((a, t) => a + (t.pnlDollars ?? 0), 0));
    const profitFactor = grossLoss === 0 ? (grossWin > 0 ? 4.0 : 0) : Number((grossWin / grossLoss).toFixed(2));
    const finalEquity = btExec.getPortfolio().equity;
    const netPnlDollars = Number((finalEquity - btConfig.startingEquity).toFixed(2));
    const returnPct = Number(((netPnlDollars / btConfig.startingEquity) * 100).toFixed(2));
    let peak = btConfig.startingEquity;
    let maxDd = 0;
    for (const pt of equityCurve) {
        if (pt.equity > peak)
            peak = pt.equity;
        const dd = ((peak - pt.equity) / peak) * 100;
        if (dd > maxDd)
            maxDd = dd;
    }
    // Compute trade-level Sharpe approximation
    const meanR = expectancyR;
    const variance = rList.length > 1
        ? rList.reduce((acc, r) => acc + Math.pow(r - meanR, 2), 0) / (rList.length - 1)
        : 0;
    const stdR = Math.sqrt(variance);
    const sharpeRatio = stdR > 0 ? Number(((meanR / stdR) * Math.sqrt(rList.length)).toFixed(2)) : 0;
    return {
        scenarioId: preset.id,
        scenarioName: preset.name,
        symbol,
        candlesProcessed: candles.length,
        totalTrades,
        wins,
        losses,
        breakevens,
        skippedSetups,
        winRate,
        profitFactor,
        expectancyR,
        netPnlDollars,
        returnPct,
        maxDrawdownPct: Number(maxDd.toFixed(2)),
        sharpeRatio,
        equityCurve,
        trades,
    };
}
//# sourceMappingURL=executionEngine.js.map