import { analyzeSmc } from './smcEngine.js';
import { evaluateAriaChecklist, evaluateOracle, evaluateSentinel } from './protraderTools.js';
import { DEFAULT_RISK_CONFIG, getContractMultiplier, RISK_PROFILES, } from './riskFirewall.js';
import { JournalLearner } from './journalLearner.js';
import { MultiAgentTradingDesk } from '../agents/tradingDesk.js';
import { generateScenarioSeries, SCENARIO_PRESETS } from './replayEngine.js';
export class ExecutionEngine {
    riskConfig;
    portfolio;
    accounts = new Map();
    activeAccountId = 'paper-primary';
    positions = [];
    pendingOrders = [];
    journal;
    constructor(journal, initialConfig) {
        this.journal = journal;
        this.riskConfig = { ...DEFAULT_RISK_CONFIG, ...initialConfig };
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
        ledger.positions = this.positions;
        ledger.pendingOrders = this.pendingOrders;
        ledger.rights.executionMode = this.portfolio.executionMode;
        ledger.rights.maxDailyLossDollars = this.riskConfig.maxDailyLossDollars;
        ledger.rights.maxDailyTrades = this.riskConfig.maxDailyTrades;
        ledger.rights.riskPerTradePct = this.riskConfig.riskPerTradePct;
        ledger.rights.managementAuthorized = this.portfolio.managementAuthorized;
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
                bridgeConnected: a.kind === 'paper' ? true : Boolean(a.syncedFromProTrader),
            };
        });
    }
    selectAccount(accountId) {
        const next = this.accounts.get(accountId);
        if (!next)
            return false;
        this.saveCurrentToLedger();
        this.activeAccountId = next.id;
        this.positions = next.positions;
        this.pendingOrders = next.pendingOrders;
        this.portfolio.activeAccountId = next.id;
        this.portfolio.activeAccountLabel = next.label;
        this.portfolio.activeAccountKind = next.kind;
        this.portfolio.managementAuthorized = next.rights.managementAuthorized;
        this.portfolio.balance = next.balance;
        this.portfolio.todayPnl = next.todayPnl;
        this.portfolio.todayTrades = next.todayTrades;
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
            target.positions.length === 0) {
            target.balance = Number(params.balance.toFixed(2));
        }
        target.syncedFromProTrader = true;
        this.selectAccount(id);
        return this.getAccounts().find((a) => a.id === id);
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
    }
    resetSessionPaper() {
        this.positions = [];
        this.portfolio.balance = this.riskConfig.startingEquity;
        this.portfolio.equity = this.riskConfig.startingEquity;
        this.portfolio.floatingPnl = 0;
        this.portfolio.todayPnl = 0;
        this.portfolio.todayTrades = 0;
        this.portfolio.dailyLossRemaining = this.riskConfig.maxDailyLossDollars;
        this.portfolio.killSwitchEngaged = false;
        this.portfolio.killSwitchReason = null;
    }
    hydrateState(params) {
        if (Array.isArray(params.positions) && params.positions.length > 0) {
            this.positions = params.positions.map((p) => ({ ...p }));
        }
        if (typeof params.balance === 'number' &&
            Number.isFinite(params.balance)) {
            this.portfolio.balance = Number(params.balance.toFixed(2));
        }
        if (typeof params.todayPnl === 'number' && Number.isFinite(params.todayPnl)) {
            this.portfolio.todayPnl = Number(params.todayPnl.toFixed(2));
        }
        if (typeof params.todayTrades === 'number' && Number.isFinite(params.todayTrades)) {
            this.portfolio.todayTrades = params.todayTrades;
        }
        this.saveCurrentToLedger();
        this.recomputePortfolio();
    }
    executeApprovedPlan(params) {
        const { plan, decision, ariaScore, session, oracleAgreed, candleTime } = params;
        const pos = {
            id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            symbol: plan.symbol,
            direction: plan.direction,
            status: 'OPEN',
            entryPrice: plan.entryPrice,
            currentPrice: plan.entryPrice,
            stopLoss: plan.stopLoss,
            originalStopLoss: plan.stopLoss,
            takeProfit1: plan.takeProfit1,
            takeProfit2: plan.takeProfit2,
            tp1Hit: false,
            lotSize: plan.lotSize,
            remainingSize: plan.lotSize,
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
        };
        const activeLedger = this.accounts.get(this.activeAccountId);
        // If this account is wired to ProTrader's cTrader bridge, dispatch an audited order review request
        if (activeLedger?.rights.brokerRoute === 'PROTRADER_CTRADER_BRIDGE') {
            const ptBase = (process.env.PROTRADER_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
            void fetch(`${ptBase}/api/apex/route-order`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    accountId: activeLedger.id,
                    accountKind: activeLedger.kind,
                    symbol: plan.symbol,
                    direction: plan.direction,
                    lotSize: plan.lotSize,
                    entryPrice: plan.entryPrice,
                    stopLoss: plan.stopLoss,
                    takeProfit1: plan.takeProfit1,
                    takeProfit2: plan.takeProfit2,
                    decisionId: decision.id,
                }),
            }).catch(() => {
                // Non-fatal if ProTrader bridge is offline; tracked in paper shadow ledger
            });
        }
        this.positions.push(pos);
        this.portfolio.todayTrades += 1;
        this.saveCurrentToLedger();
        this.recomputePortfolio();
        return pos;
    }
    /**
     * Mark-to-market all open positions on a candle update, triggering TP1 (50% partial + BE),
     * Early 1.0R Breakeven Shield, Monotonic Dynamic ATR Trailing Stop after Breakeven,
     * TP2 (full exit), or Stop Loss, and recording closed trades to the Journal Learner.
     */
    processMarketCandle(symbol, candle, atr14, techContext, isBarClose = false) {
        const closedEntries = [];
        const remaining = [];
        const mult = getContractMultiplier(symbol);
        const decimals = symbol.includes('JPY')
            ? 3
            : symbol === 'EUR/USD' || symbol === 'GBP/USD'
                ? 5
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
            // Track MAE & MFE in R-multiples
            const worstPrice = isSell ? candle.high : candle.low;
            const bestPrice = isSell ? candle.low : candle.high;
            const adverseR = isSell
                ? (pos.entryPrice - worstPrice) / initialRiskDist
                : (worstPrice - pos.entryPrice) / initialRiskDist;
            const favorableR = isSell
                ? (pos.entryPrice - bestPrice) / initialRiskDist
                : (bestPrice - pos.entryPrice) / initialRiskDist;
            pos.mae = Number(Math.min(pos.mae, adverseR).toFixed(2));
            pos.mfe = Number(Math.max(pos.mfe, favorableR).toFixed(2));
            // Check SL first (conservative institutional assumption)
            const hitSl = isSell ? candle.high >= pos.stopLoss : candle.low <= pos.stopLoss;
            const hitTp1 = !pos.tp1Hit && (isSell ? candle.low <= pos.takeProfit1 : candle.high >= pos.takeProfit1);
            const hitTp2 = isSell ? candle.low <= pos.takeProfit2 : candle.high >= pos.takeProfit2;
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
            // Check TP1 partial + Breakeven shift
            if (hitTp1) {
                pos.tp1Hit = true;
                const partialLots = Number((pos.remainingSize * 0.5).toFixed(2));
                const move1 = isSell ? pos.entryPrice - pos.takeProfit1 : pos.takeProfit1 - pos.entryPrice;
                const partialPnl = Number((move1 * partialLots * mult).toFixed(2));
                pos.realizedPnl = Number((pos.realizedPnl + partialPnl).toFixed(2));
                pos.remainingSize = Number((pos.remainingSize - partialLots).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + partialPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + partialPnl).toFixed(2));
                if (this.riskConfig.autoBreakevenAtTp1) {
                    pos.stopLoss = pos.entryPrice;
                }
            }
            if (hitTp2 || pos.remainingSize <= 0) {
                const exitPrice = pos.takeProfit2;
                const move2 = isSell ? pos.entryPrice - exitPrice : exitPrice - pos.entryPrice;
                const legPnl = move2 * pos.remainingSize * mult;
                const totalPnl = Number((pos.realizedPnl + legPnl).toFixed(2));
                const rMult = Number((totalPnl / Math.max(pos.riskDollars, 1)).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + legPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + legPnl).toFixed(2));
                const entry = {
                    id: `jrn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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
            // Step 1: Early 1.0R Breakeven Profit-Shield
            if (this.riskConfig.earlyBreakevenAt1R && pos.mfe >= 1.0) {
                const alreadyProtected = isSell
                    ? pos.stopLoss <= pos.entryPrice
                    : pos.stopLoss >= pos.entryPrice;
                if (!alreadyProtected) {
                    pos.stopLoss = pos.entryPrice;
                }
            }
            // Step 2: Monotonic Dynamic ATR Trailing Stop (activates once stop is at/past Breakeven!)
            const isAtOrPastBe = isSell
                ? pos.stopLoss <= pos.entryPrice
                : pos.stopLoss >= pos.entryPrice;
            if (this.riskConfig.trailingStopEnabled && isAtOrPastBe) {
                const trailMult = Math.max(0.4, Math.min(2.5, this.riskConfig.trailingAtrMultiple || 1.0));
                const trailDist = atr14 && atr14 > 0 ? atr14 * trailMult : initialRiskDist * 0.65;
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
            // Still open -> update mark-to-market & Active In-Trade AI Management
            pos.currentPrice = candle.close;
            if (isBarClose) {
                pos.barsHeld = (pos.barsHeld ?? 0) + 1;
            }
            const openMove = isSell ? pos.entryPrice - candle.close : candle.close - pos.entryPrice;
            pos.unrealizedPnl = Number((openMove * pos.remainingSize * mult).toFixed(2));
            pos.rMultiple = Number(((pos.realizedPnl + pos.unrealizedPnl) / Math.max(pos.riskDollars, 1)).toFixed(2));
            // Active In-Trade AI Management #1: Structure Invalidation Early Exit (cuts doomed losers at ~-0.4R instead of -1.0R!)
            const notAtBeYet = isSell ? pos.stopLoss > pos.entryPrice : pos.stopLoss < pos.entryPrice;
            if (isBarClose &&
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
                    const totalPnl = Number((pos.realizedPnl + pos.unrealizedPnl).toFixed(2));
                    this.portfolio.balance = Number((this.portfolio.balance + pos.unrealizedPnl).toFixed(2));
                    this.portfolio.todayPnl = Number((this.portfolio.todayPnl + pos.unrealizedPnl).toFixed(2));
                    const entry = {
                        id: `jrn-cut-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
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
                const totalPnl = Number((pos.realizedPnl + pos.unrealizedPnl).toFixed(2));
                this.portfolio.balance = Number((this.portfolio.balance + pos.unrealizedPnl).toFixed(2));
                this.portfolio.todayPnl = Number((this.portfolio.todayPnl + pos.unrealizedPnl).toFixed(2));
                const entry = {
                    id: `jrn-time-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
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