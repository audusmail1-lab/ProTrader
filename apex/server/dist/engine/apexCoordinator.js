import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeSmc, computeAtr14 } from './smcEngine.js';
import { buildScannerCandidate, evaluateAriaChecklist, evaluateOracle, evaluateSentinel, } from './protraderTools.js';
import { JournalLearner } from './journalLearner.js';
import { ApexCortexBrain } from './apexBrain.js';
import { ExecutionEngine } from './executionEngine.js';
import { computeClusterExposure, evaluateRiskFirewall } from './riskFirewall.js';
import { selectBestPlaybook } from './playbooks.js';
import { MacroNewsShield } from './newsShield.js';
import { MacroIntelEngine } from './macroIntel.js';
import { runNightlyWalkForwardEvolution } from './quantLab.js';
import { MultiAgentTradingDesk } from '../agents/tradingDesk.js';
import { computeConvictionSizing, countRecentConsecutiveLosses, evaluateWinnerPyramidOpportunity, } from './convictionSizer.js';
import { ExternalToolsHub } from './externalTools.js';
import { generateMultiSymbolUniverse, generateScenarioSeries, SCENARIO_PRESETS, } from './replayEngine.js';
import { ALL_SYMBOLS, DerivLiveFeed, INSTITUTIONAL_CORE_SYMBOLS, isSyntheticSymbol, QUANT_CORE_ALL_SYMBOLS, REGULAR_SYMBOLS, SYNTHETIC_SYMBOLS, } from './derivFeed.js';
import { buildQuantCoreSnapshot, evaluateQuantCoreDailyExitAndTrail, evaluateQuantCoreEntry, getClosedDailyBars, getSymbolDecimals, } from './quantCoreEngine.js';
import { isV204SleeveEngine } from './riskFirewall.js';
import { evaluateV204PositionExit, evaluateV204SleevesOn15mClose, V204_SLEEVE_SYMBOLS, V204TelemetryMonitor, } from './v204AlphaSleeves.js';
import { buildPostJumpFadeTradePlan, buildSweepReclaimTradePlan, computePortfolioDrawdownR, computeSyntheticEquityThrottle, evaluateSessionBreakout1hShadow, PAPER_WATCH_JUMP_SYMBOLS, PROVEN_SWEEP_SYMBOLS, SESSION_BREAKOUT_SHADOW_SYMBOLS, } from './marketMechanicsEngine.js';
import { evaluateMarketRegime } from './marketRouter.js';
import { buildLookAheadSignal } from './lookaheadEngine.js';
import { CTraderBridgeClient } from './ctraderBridge.js';
export class ApexCoordinator extends EventEmitter {
    journal;
    brain;
    v204Telemetry = new V204TelemetryMonitor();
    lastV204BarBySymbol = new Map();
    newsShield;
    macroIntel;
    externalTools;
    disableNetworkServices = false;
    evolutionTimer = null;
    lastEvolutionUtcDay = '';
    execution;
    desk;
    derivFeed;
    ctrader = new CTraderBridgeClient();
    reconcileTimer = null;
    activeSymbol = 'XAU/USD';
    activeScenario = 'xau-bos-ob-continuation';
    feedSource = 'REPLAY';
    // Multi-Symbol Simultaneous Autopilot state
    autopilotAllSymbols = true;
    enabledSymbols = new Set(ALL_SYMBOLS);
    autoSwitchFocus = true;
    lastManualSelectAt = 0;
    lastAutoSwitchAt = null;
    lastRegimeMode = null;
    scenarioCandles = [];
    replayCursor = 80;
    replayPlaying = false;
    replaySpeed = 1;
    replayTimer = null;
    universe;
    liveCandlesBySymbol = new Map();
    live5mCandlesBySymbol = new Map();
    liveDailyCandlesBySymbol = new Map();
    lastActedDailyBarBySymbol = new Map();
    lastQuantCoreRetryAtBySymbol = new Map();
    quantCoreWatchTimer = null;
    decisionsBySymbol = new Map();
    pendingApprovals = [];
    recentDecisions = [];
    activityFeed = [];
    lastAnalysisCandleKeyBySymbol = new Map();
    activeEvaluations = new Set();
    symbolEvalQueues = new Map();
    approvingDecisionIds = new Set();
    closingPositionIds = new Set();
    flushingBrokerActions = false;
    alertedRunnerIds = new Set();
    analysisCache = new Map();
    broadcastTimer = null;
    liveHuntTimer = null;
    liveHuntBootTimer = null;
    constructor(options) {
        super();
        this.journal = new JournalLearner(true);
        this.disableNetworkServices = Boolean(options?.disableEnvLoad);
        this.brain = new ApexCortexBrain({ persistToDisk: !options?.disableEnvLoad });
        this.newsShield = new MacroNewsShield();
        this.macroIntel = new MacroIntelEngine();
        this.externalTools = new ExternalToolsHub({
            disableEnvFile: Boolean(options?.disableEnvLoad),
            envFilePath: this.getEnvFilePath(),
        });
        const persisted = this.brain.loadFromDisk();
        if (persisted?.journalEntries && persisted.journalEntries.length > 0) {
            this.journal.hydrate(persisted.journalEntries);
        }
        // Migrate pre-v175 (v<4), pre-v200.4 (v<6), pre-v202 (v<8), & pre-v203 Two-Way Quant Core (v<9) persisted settings
        const isPreV175 = !persisted || (persisted.version ?? 0) < 4;
        const isPreV2004 = !persisted || (persisted.version ?? 0) < 6;
        const isPreV203 = !persisted || (persisted.version ?? 0) < 9;
        const hybridRoster = [
            ...QUANT_CORE_ALL_SYMBOLS,
            ...PROVEN_SWEEP_SYMBOLS,
            ...PAPER_WATCH_JUMP_SYMBOLS,
        ];
        const migratedTrailingAtr = isPreV175
            ? Math.max(2.4, persisted?.preferences?.trailingAtrMultiple ?? 2.4)
            : Math.max(2.0, persisted?.preferences?.trailingAtrMultiple ?? 2.4);
        this.execution = new ExecutionEngine(this.journal, {
            ...(persisted?.preferences?.riskProfile
                ? { riskProfile: persisted.preferences.riskProfile }
                : {}),
            ...(persisted?.preferences?.minAriaScore !== undefined
                ? { minAriaScore: persisted.preferences.minAriaScore }
                : {}),
            ...(persisted?.preferences?.slAtrBuffer !== undefined
                ? { slAtrBuffer: Math.max(1.35, persisted.preferences.slAtrBuffer) }
                : {}),
            ...(persisted?.preferences?.requireOracleAlignment !== undefined
                ? { requireOracleAlignment: persisted.preferences.requireOracleAlignment }
                : {}),
            ...(persisted?.preferences?.earlyBreakevenAt1R !== undefined && !isPreV175
                ? { earlyBreakevenAt1R: persisted.preferences.earlyBreakevenAt1R }
                : { earlyBreakevenAt1R: false }),
            ...(persisted?.preferences?.trailingStopEnabled !== undefined
                ? { trailingStopEnabled: persisted.preferences.trailingStopEnabled }
                : {}),
            trailingAtrMultiple: migratedTrailingAtr,
            ...(isPreV175 ? { deadTradeTimeStopBars: 0 } : {}),
            ...(persisted?.preferences?.autoOptimizeEnabled !== undefined
                ? { autoOptimizeEnabled: persisted.preferences.autoOptimizeEnabled }
                : {}),
            ...(persisted?.preferences?.maxOpenPortfolioRiskPct !== undefined
                ? { maxOpenPortfolioRiskPct: persisted.preferences.maxOpenPortfolioRiskPct }
                : { maxOpenPortfolioRiskPct: 5.0 }),
            ...(persisted?.preferences?.quantCoreMode !== undefined && !isPreV203
                ? { quantCoreMode: persisted.preferences.quantCoreMode }
                : { quantCoreMode: false }),
        });
        if (persisted?.lastActedDailyBarBySymbol) {
            const openSyms = new Set((persisted.openPositions ?? []).map((p) => p.symbol));
            for (const [k, v] of Object.entries(persisted.lastActedDailyBarBySymbol)) {
                if (typeof v === 'number' && Number.isFinite(v)) {
                    // v200.4 recovery: clear any daily bar lockout falsely burned by the 00:00 UTC race on symbols with no open position
                    if (isPreV2004 && !openSyms.has(k))
                        continue;
                    this.lastActedDailyBarBySymbol.set(k, v);
                }
            }
        }
        if (isPreV175 && persisted) {
            // Persist migrated preferences into brain immediately so version:4 reload never resurrects earlyBE/tight-trail!
            this.brain.updatePreferences({
                earlyBreakevenAt1R: false,
                trailingAtrMultiple: migratedTrailingAtr,
            }, this.journal.getEntries());
        }
        if (isPreV203 && persisted && !options?.disableEnvLoad) {
            // v203 Hybrid Two-Way Quant Core migration:
            // 9 Real Markets (CORE6+3FX Two-Way CTA 20/10 + CORE6 IBS>EMA50) + Paper-Watch Synthetics (1HZ50V w/ M1a throttle, JD25)
            this.brain.updatePreferences({
                quantCoreMode: false,
                maxOpenPortfolioRiskPct: 5.0,
                autopilotAllSymbols: true,
                enabledSymbols: hybridRoster,
            }, this.journal.getEntries());
        }
        if (persisted?.openPositions || persisted?.portfolio) {
            this.execution.hydrateState({
                positions: persisted.openPositions,
                balance: persisted.portfolio?.balance,
                todayPnl: persisted.portfolio?.todayPnl,
                todayTrades: persisted.portfolio?.todayTrades,
                tradingDayUtc: persisted.portfolio?.tradingDayUtc,
            });
        }
        if (persisted?.preferences?.autopilotAllSymbols !== undefined && !isPreV203) {
            this.autopilotAllSymbols = persisted.preferences.autopilotAllSymbols;
        }
        if (this.execution.getRiskConfig().quantCoreMode) {
            // Strict Daily Quant Core mode (opt-in): 9 real markets (CORE6 + 3 FX)
            this.enabledSymbols = new Set(QUANT_CORE_ALL_SYMBOLS);
            if (isSyntheticSymbol(this.activeSymbol)) {
                this.activeSymbol = 'XAU/USD';
            }
        }
        else if (!isPreV203 && persisted?.preferences?.enabledSymbols?.length) {
            const merged = new Set(persisted.preferences.enabledSymbols.filter((s) => ALL_SYMBOLS.includes(s)));
            this.enabledSymbols = merged.size > 0 ? merged : new Set(hybridRoster);
        }
        else {
            this.enabledSymbols = new Set(hybridRoster);
        }
        const saved = options?.disableEnvLoad ? {} : this.loadLocalEnv();
        this.desk = new MultiAgentTradingDesk(options?.disableEnvLoad ? '' : saved.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '', saved.GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-4-hydrogen');
        this.execution.setGeminiStatus(this.desk.isGeminiEnabled(), this.desk.getModelName(), null, this.desk.isGeminiEnabled() ? this.desk.getActiveModelName() : 'QUANT_ENGINE');
        this.universe = generateMultiSymbolUniverse();
        this.derivFeed = new DerivLiveFeed({
            onCandlesSnapshot: (sym, candles) => {
                if (candles.length >= 25) {
                    this.liveCandlesBySymbol.set(sym, candles);
                    this.execution.setFeedStatus(this.feedSource, this.derivFeed.isConnected(), this.derivFeed.isAuthorized(), `Live on api.derivws.com · ${this.liveCandlesBySymbol.size}/${ALL_SYMBOLS.length} symbols streaming`, this.liveCandlesBySymbol.size);
                    this.pushActivity(sym, 'FEED', `Live Deriv 15m feed synced (${candles.length} bars)`, `Latest close ${candles[candles.length - 1]?.close}`);
                    this.scheduleBroadcast();
                    // Run initial deterministic/live analysis for each symbol as its snapshot lands
                    if (sym === this.activeSymbol) {
                        void this.evaluateSymbolDesk(sym, false, false, true);
                    }
                    else if (this.autopilotAllSymbols && this.enabledSymbols.has(sym)) {
                        void this.evaluateSymbolDesk(sym, false, false, true);
                    }
                    // If activeSymbol is closed on Deriv (e.g. XAU/USD on holiday/weekend), immediately auto-focus a live 24/7 Synthetic!
                    if (this.liveCandlesBySymbol.size >= 4 &&
                        !this.liveCandlesBySymbol.has(this.activeSymbol)) {
                        this.maybeAutoFocusBestVenue(true);
                    }
                }
            },
            onCandleUpdate: (sym, candle) => {
                // Tick-delta CVD is fed exclusively from the 5m stream (#6 Finding #15) to avoid cross-timeframe tick oscillation
                const list = this.liveCandlesBySymbol.get(sym);
                if (!list || list.length === 0)
                    return;
                const last = list[list.length - 1];
                let closedSnapshot = null;
                if (last.time === candle.time) {
                    list[list.length - 1] = candle;
                }
                else if (candle.time > last.time) {
                    last.isClosed = true;
                    // Capture exact closed-bar snapshot BEFORE pushing the new forming candle!
                    closedSnapshot = list.map((c) => ({ ...c }));
                    list.push(candle);
                    const maxKeep15m = V204_SLEEVE_SYMBOLS.includes(sym) ? 850 : 220;
                    if (list.length > maxKeep15m)
                        list.shift();
                }
                if (this.execution.ensureUtcDayFresh()) {
                    this.pushActivity(sym, 'SCAN', `New UTC Trading Day (${this.execution.getTradingDayUtc()})`, 'Daily trade frequency cap & daily loss circuit breaker automatically refreshed at 00:00 UTC.');
                    this.persistRuntimeState();
                }
                const prevPos = this.execution.getPositions().find((p) => p.symbol === sym);
                const prevSl = prevPos?.stopLoss;
                const prevBeLocked = prevPos
                    ? prevPos.direction === 'BUY'
                        ? prevPos.stopLoss >= prevPos.entryPrice
                        : prevPos.stopLoss <= prevPos.entryPrice
                    : false;
                const liveAtr = computeAtr14(list.slice(-220));
                const techSnap = closedSnapshot ? analyzeSmc(sym, closedSnapshot.slice(-220)) : undefined;
                const symPolicy = this.brain.getSymbolPolicy(sym, this.journal.getEntries(), this.execution.getRiskConfig().minAriaScore);
                const closedTrades = this.execution.processMarketCandle(sym, candle, liveAtr, techSnap, Boolean(closedSnapshot), symPolicy);
                void this.flushBrokerSyncActions();
                const nextPos = this.execution.getPositions().find((p) => p.symbol === sym);
                const nextBeLocked = nextPos
                    ? nextPos.direction === 'BUY'
                        ? nextPos.stopLoss >= nextPos.entryPrice
                        : nextPos.stopLoss <= nextPos.entryPrice
                    : false;
                if (prevPos &&
                    nextPos &&
                    prevSl !== undefined &&
                    Math.abs(nextPos.stopLoss - prevSl) > liveAtr * 0.12) {
                    this.persistRuntimeState();
                    if (nextPos.trailingActive) {
                        this.pushActivity(sym, 'SCAN', `TRAIL SL ratcheted on ${sym} → ${nextPos.stopLoss} (+${nextPos.lockedProfitR ?? 0}R locked)`, `Monotonic ${this.execution.getRiskConfig().trailingAtrMultiple}× ATR trailing stop tightening behind price ${candle.close}.`);
                    }
                }
                if (nextPos && !prevBeLocked && nextBeLocked) {
                    void this.externalTools.dispatchAlert({
                        type: 'BE_LOCK',
                        symbol: sym,
                        direction: nextPos.direction,
                        entryPrice: nextPos.entryPrice,
                        stopLoss: nextPos.stopLoss,
                        rMultiple: nextPos.rMultiple,
                        lockedProfitR: nextPos.lockedProfitR ?? 0,
                        detail: 'Risk-free Breakeven Shield armed — downside risk eliminated.',
                    });
                }
                if (nextPos &&
                    nextPos.rMultiple >= 4.0 &&
                    !this.alertedRunnerIds.has(nextPos.id)) {
                    this.alertedRunnerIds.add(nextPos.id);
                    if (this.alertedRunnerIds.size > 100) {
                        this.alertedRunnerIds.clear();
                    }
                    void this.externalTools.dispatchAlert({
                        type: 'RUNNER_MILESTONE',
                        symbol: sym,
                        direction: nextPos.direction,
                        rMultiple: nextPos.rMultiple,
                        pnlDollars: Number((nextPos.realizedPnl + nextPos.unrealizedPnl).toFixed(2)),
                        stopLoss: nextPos.stopLoss,
                        lockedProfitR: nextPos.lockedProfitR ?? 0,
                        detail: 'Asymmetric +4R runner milestone achieved!',
                    });
                }
                for (const ct of closedTrades) {
                    this.brain.learnFromClosedTrade(ct, this.journal.getEntries());
                    this.pushActivity(sym, 'TRADE_CLOSED', `${sym} ${ct.outcome} (${(ct.pnlDollars ?? 0) >= 0 ? '+' : ''}$${(ct.pnlDollars ?? 0).toFixed(2)} / ${ct.rMultiple}R) · Brain Learned`, ct.notes);
                    if ((ct.rMultiple ?? 0) >= 3.5) {
                        void this.externalTools.dispatchAlert({
                            type: 'RUNNER_MILESTONE',
                            symbol: sym,
                            direction: ct.direction === 'SELL' ? 'SELL' : 'BUY',
                            rMultiple: ct.rMultiple,
                            pnlDollars: ct.pnlDollars,
                            stopLoss: ct.exitPrice,
                            detail: ct.notes,
                        });
                    }
                    this.runAutoOptimizeIfEnabled();
                }
                if (closedTrades.length > 0) {
                    this.persistRuntimeState();
                }
                this.scheduleBroadcast();
                // v204 Multi-Sleeve Quant Core (ORB_GAO, XAU_DON_4H, H4_PB_C1, CRYPTO_DON_4H, IVOL_NYBAR cTrader-only)
                // Runs strictly on closed 15m boundaries in BOTH Hybrid and Quant Core modes!
                if (closedSnapshot && V204_SLEEVE_SYMBOLS.includes(sym)) {
                    void this.evaluateV204Sleeves15mClose(sym, closedSnapshot);
                }
                // v203 Hybrid Market Mechanics & Paper-Shadow telemetry on exact 15m closed candles:
                // - Paper-Watch synthetics (1HZ50V Sweep Reclaim w/ M1a throttle, JD25 Post-Jump Fade Pure 2.0R) are Paper-only.
                // - U1e 1H Trend-Aligned Session Breakout shadow runs on completed 1H boundaries for XAU/USD, BTC/USD, GBP/USD.
                if (closedSnapshot && !this.execution.getRiskConfig().quantCoreMode) {
                    const shouldHunt = (this.autopilotAllSymbols && this.enabledSymbols.has(sym)) || sym === this.activeSymbol;
                    if (shouldHunt) {
                        if (PROVEN_SWEEP_SYMBOLS.includes(sym) || PAPER_WATCH_JUMP_SYMBOLS.includes(sym)) {
                            void this.evaluateMarketMechanics15mClose(sym, closedSnapshot.slice(-220));
                        }
                        const lastClosed15 = closedSnapshot[closedSnapshot.length - 1];
                        if (lastClosed15 &&
                            SESSION_BREAKOUT_SHADOW_SYMBOLS.includes(sym) &&
                            (lastClosed15.time + 900) % 3600 === 0) {
                            const sh = evaluateSessionBreakout1hShadow(sym, closedSnapshot.slice(-220), this.liveDailyCandlesBySymbol.get(sym) ?? []);
                            if (sh?.triggered) {
                                this.pushActivity(sym, 'DESK_VERDICT', `SHADOW U1e 1H Session Breakout: ${sh.direction} ${sym}`, sh.rationale);
                            }
                        }
                        void this.evaluateSymbolDesk(sym, false, false, true, closedSnapshot.slice(-220));
                    }
                }
            },
            on5mCandlesSnapshot: (sym, candles5m) => {
                if (candles5m.length >= 25) {
                    this.live5mCandlesBySymbol.set(sym, candles5m);
                    this.scheduleBroadcast();
                }
            },
            on5mCandleUpdate: (sym, candle5m) => {
                this.macroIntel.recordTick(sym, candle5m.close);
                const list5 = this.live5mCandlesBySymbol.get(sym);
                if (!list5 || list5.length === 0)
                    return;
                const last5 = list5[list5.length - 1];
                let closed5mBar = null;
                let closed5mSeries = null;
                if (last5.time === candle5m.time) {
                    list5[list5.length - 1] = candle5m;
                }
                else if (candle5m.time > last5.time) {
                    last5.isClosed = true;
                    closed5mBar = { ...last5 };
                    closed5mSeries = list5.map((c) => ({ ...c }));
                    list5.push(candle5m);
                    if (list5.length > 160)
                        list5.shift();
                }
                // v180-friday-super-fusion: Closed-5m bars are strictly for:
                // (1) Non-choking Friday Stage-1 Risk-Cut Shield (+0.85R MFE -> -0.35R SL, zero pre-TP1 BE/trail!)
                // (2) Pre-Fire Radar UI + Conviction Sizer Pillar
                // (3) Winner-Only House-Money Pyramid on already BE-locked winners!
                // ZERO mid-15m-bar auto-execution of new entries (all new entries fire strictly on real closed 15m candles!).
                if (closed5mBar && closed5mSeries) {
                    const cutPositions = this.execution.processClosed5mRiskCut(sym, closed5mBar);
                    if (cutPositions.length > 0) {
                        this.persistRuntimeState();
                        for (const cp of cutPositions) {
                            this.pushActivity(sym, 'SCAN', `FRIDAY STAGE-1 RISK-CUT SHIELD on ${sym} → SL ${cp.stopLoss} (-0.35R max loss)`, `Closed 5m bar reached +${cp.mfe.toFixed(2)}R MFE (≥+0.85R) — tightened SL to -0.35R with full breathing room to TP1.`);
                        }
                        void this.flushBrokerSyncActions();
                        this.scheduleBroadcast();
                    }
                    const shouldHunt = (this.autopilotAllSymbols && this.enabledSymbols.has(sym)) || sym === this.activeSymbol;
                    const alreadyOpen = this.execution.getPositions().some((p) => p.symbol === sym);
                    const live15 = this.liveCandlesBySymbol.get(sym);
                    if (!this.execution.getRiskConfig().quantCoreMode &&
                        shouldHunt &&
                        alreadyOpen &&
                        this.execution.getPortfolio().executionMode === 'AUTOPILOT' &&
                        this.execution.getPortfolio().activeAccountKind === 'paper' &&
                        live15 &&
                        live15.length >= 30) {
                        // Winner-Only House-Money Pyramid check on already BE-locked +1.15R+ winners (NEVER averages down!)
                        const openBase = this.execution
                            .getPositions()
                            .find((p) => p.symbol === sym &&
                            p.status === 'OPEN' &&
                            !p.isPyramidLeg &&
                            p.strategyEngine !== 'QUANT_IBS' &&
                            p.strategyEngine !== 'QUANT_CTA');
                        if (openBase) {
                            const la = this.computeLookAheadForSymbol(sym, closed5mSeries);
                            const { technical } = this.analyzeSymbol(sym);
                            const pyr = this.execution.openWinnerPyramidLeg({
                                symbol: sym,
                                direction: openBase.direction,
                                currentPrice: closed5mBar.close,
                                candleTime: closed5mBar.time,
                                decisionId: `pyr-${Date.now()}`,
                                lookahead: la,
                                tech: technical,
                            });
                            if (pyr.decision.approved && pyr.position) {
                                this.persistRuntimeState();
                                this.pushActivity(sym, 'EXECUTED', `HOUSE-MONEY PYRAMID (0.50x) ${pyr.position.direction} ${sym} @ ${pyr.position.entryPrice}`, pyr.decision.rationale);
                                void this.externalTools.dispatchAlert({
                                    type: 'APEX_ENTRY',
                                    symbol: sym,
                                    direction: pyr.position.direction,
                                    isPyramidAddOn: true,
                                    riskPct: pyr.decision.riskPct,
                                    entryPrice: pyr.position.entryPrice,
                                    stopLoss: pyr.position.stopLoss,
                                    takeProfit2: pyr.position.takeProfit2,
                                    pillarsSummary: pyr.decision.rationale,
                                });
                                this.broadcastUpdate();
                            }
                        }
                    }
                }
            },
            onDailyCandlesSnapshot: (sym, candles1d) => {
                if (candles1d.length >= 25) {
                    this.liveDailyCandlesBySymbol.set(sym, candles1d);
                    const closed = getClosedDailyBars(candles1d);
                    const lastClosed = closed[closed.length - 1];
                    const nowSec = Math.floor(Date.now() / 1000);
                    // Catch-up evaluation if latest closed daily bar is within the last 18h and has not been executed yet
                    // (protected by IBS livePx <= prevBar.high and CTA livePx >= low10 stale catch-up guards)
                    if (lastClosed &&
                        nowSec - (lastClosed.time + 86400) <= 18 * 3600 &&
                        this.feedSource === 'DERIV_LIVE') {
                        const forming = candles1d[candles1d.length - 1];
                        const livePx = forming && !forming.isClosed ? forming.close : undefined;
                        void this.evaluateQuantCoreDailyClose(sym, closed, livePx);
                    }
                    this.scheduleBroadcast();
                }
            },
            onDailyCandleUpdate: (sym, candle1d) => {
                const list1d = this.liveDailyCandlesBySymbol.get(sym);
                if (!list1d || list1d.length === 0)
                    return;
                const last1d = list1d[list1d.length - 1];
                if (candle1d.time === last1d.time) {
                    list1d[list1d.length - 1] = candle1d;
                }
                else if (candle1d.time > last1d.time) {
                    last1d.isClosed = true;
                    const closedSnapshot = list1d.map((c) => ({ ...c }));
                    list1d.push(candle1d);
                    if (list1d.length > 320)
                        list1d.shift();
                    if (this.feedSource === 'DERIV_LIVE') {
                        void this.evaluateQuantCoreDailyClose(sym, closedSnapshot, candle1d.close);
                    }
                    this.scheduleBroadcast();
                }
            },
            onStatusChange: (connected, authorized, message) => {
                this.execution.setFeedStatus(this.feedSource, connected, authorized, message ?? null, this.liveCandlesBySymbol.size);
                if (message) {
                    this.pushActivity(this.activeSymbol, 'FEED', 'Deriv Feed Status', message);
                }
                this.broadcastUpdate();
            },
        }, saved.DERIV_APP_ID || '1089', saved.DERIV_TOKEN || '');
        void this.loadScenario('xau-bos-ob-continuation', false, true);
    }
    async init() {
        // Run Autonomous Empirical Self-Optimizer on boot to apply all learned Journal win/loss improvements!
        this.runAutoOptimizeIfEnabled(true);
        await this.evaluateSymbolDesk(this.activeSymbol, false, false, true);
        // Pre-warm deterministic decisions for all other scanner symbols so the War Room starts rich
        for (const sym of ALL_SYMBOLS) {
            if (sym !== this.activeSymbol) {
                await this.evaluateSymbolDesk(sym, false, false, true);
            }
        }
        // Auto-restore live Deriv feed in cloud production (never strand in REPLAY when feedSource is unset)
        if (!this.disableNetworkServices && this.brain.getPreferences().feedSource !== 'REPLAY') {
            this.setFeedSource('DERIV_LIVE');
        }
        // Start Live Macro/Order-Flow Pollers (DXY, US10Y, Binance/Bybit BTC), Live 4-Source Economic News API,
        // Quant Core 5-min retry watchdog, and Automated Nightly Walk-Forward Self-Evolution Scheduler (00:05 UTC)!
        if (!this.disableNetworkServices) {
            this.macroIntel.start();
            this.newsShield.startLiveSync();
            this.quantCoreWatchTimer = setInterval(() => {
                if (this.feedSource !== 'DERIV_LIVE') {
                    return;
                }
                const nowSec = Math.floor(Date.now() / 1000);
                for (const sym of QUANT_CORE_ALL_SYMBOLS) {
                    const raw1d = this.liveDailyCandlesBySymbol.get(sym);
                    if (!raw1d || raw1d.length < 25)
                        continue;
                    const closed = getClosedDailyBars(raw1d);
                    const lastClosed = closed[closed.length - 1];
                    if (!lastClosed)
                        continue;
                    if (nowSec - (lastClosed.time + 86400) > 18 * 3600)
                        continue;
                    const prevActed = this.lastActedDailyBarBySymbol.get(sym) ?? 0;
                    if (lastClosed.time <= prevActed)
                        continue;
                    const lastRetry = this.lastQuantCoreRetryAtBySymbol.get(sym) ?? 0;
                    if (Date.now() - lastRetry < 4 * 60_000)
                        continue;
                    const forming = raw1d[raw1d.length - 1];
                    const livePx = forming && !forming.isClosed ? forming.close : undefined;
                    void this.evaluateQuantCoreDailyClose(sym, closed, livePx);
                }
            }, 5 * 60_000);
            this.quantCoreWatchTimer.unref?.();
            this.evolutionTimer = setInterval(() => {
                if (this.execution.getRiskConfig().quantCoreMode)
                    return;
                const now = new Date();
                const utcDay = now.toISOString().slice(0, 10);
                if (now.getUTCHours() === 0 && now.getUTCMinutes() >= 5 && this.lastEvolutionUtcDay !== utcDay) {
                    this.lastEvolutionUtcDay = utcDay;
                    void this.runNightlyEvolution('NIGHTLY_AUTO');
                }
            }, 15 * 60_000);
            this.evolutionTimer.unref?.();
        }
    }
    async runNightlyEvolution(trigger = 'MANUAL') {
        const report = await runNightlyWalkForwardEvolution({
            currentConfig: this.execution.getRiskConfig(),
            symbols: [...QUANT_CORE_ALL_SYMBOLS],
            useLiveDerivHistory: !this.disableNetworkServices,
            trigger,
        });
        if (report.promoted && report.appliedPatch) {
            const updated = this.execution.updateRiskConfig(report.appliedPatch);
            this.brain.updatePreferences({
                minAriaScore: updated.minAriaScore,
                slAtrBuffer: updated.slAtrBuffer,
                trailingAtrMultiple: updated.trailingAtrMultiple,
                earlyBreakevenAt1R: updated.earlyBreakevenAt1R,
            }, this.journal.getEntries());
        }
        this.brain.setLastEvolution(report, this.journal.getEntries());
        void this.externalTools.dispatchAlert({
            type: 'NIGHTLY_EVOLUTION',
            evolutionReport: report,
        });
        this.pushActivity(this.activeSymbol, 'SCAN', report.promoted
            ? `WALK-FORWARD EVOLVED → ${report.bestCandidateName}`
            : `Nightly Walk-Forward Audit: Held Incumbent`, report.summary);
        this.broadcastUpdate();
        return report;
    }
    runAutoOptimizeIfEnabled(forceRun = false) {
        const cfg = this.execution.getRiskConfig();
        if (!forceRun && !cfg.autoOptimizeEnabled)
            return;
        const result = this.brain.runAutonomousOptimization(this.journal.getEntries(), cfg);
        if (Object.keys(result.configPatch).length > 0) {
            const updated = this.execution.updateRiskConfig(result.configPatch);
            this.brain.updatePreferences({
                minAriaScore: updated.minAriaScore,
                slAtrBuffer: updated.slAtrBuffer,
                requireOracleAlignment: updated.requireOracleAlignment,
                earlyBreakevenAt1R: updated.earlyBreakevenAt1R,
                autoOptimizeEnabled: updated.autoOptimizeEnabled,
            }, this.journal.getEntries());
            for (const act of result.appliedActions) {
                this.pushActivity(this.activeSymbol, 'SCAN', `AUTO-OPTIMIZED ${act.parameter}: ${act.previousValue} → ${act.newValue}`, act.reason);
            }
        }
        this.persistRuntimeState();
        this.broadcastUpdate();
    }
    flushPersistenceNow() {
        this.persistRuntimeState();
    }
    persistRuntimeState() {
        const accounts = this.execution.getAccounts();
        const paperAcc = accounts.find((a) => a.id === 'paper-primary');
        const paperPositions = this.execution
            .getAccountLedgerPositions('paper-primary')
            .filter((p) => !p.brokerPositionId);
        const p = this.execution.getPortfolio();
        const actedMap = {};
        for (const [k, v] of this.lastActedDailyBarBySymbol.entries()) {
            actedMap[k] = v;
        }
        this.brain.setLastActedDailyBars(actedMap);
        this.brain.saveToDisk(this.journal.getEntries(), {
            openPositions: paperPositions,
            portfolio: {
                balance: paperAcc ? paperAcc.balance : p.balance,
                todayPnl: paperAcc ? paperAcc.todayPnl : p.todayPnl,
                todayTrades: paperAcc ? paperAcc.todayTrades : p.todayTrades,
                tradingDayUtc: this.execution.getTradingDayUtc(),
            },
        });
    }
    computeQuantCoreSnapshot() {
        const snap = buildQuantCoreSnapshot({
            active: this.feedSource === 'DERIV_LIVE' || Boolean(this.execution.getRiskConfig().quantCoreMode),
            dailyCandlesBySymbol: this.liveDailyCandlesBySymbol,
            openPositions: this.execution.getPositions(),
            equity: this.execution.getPortfolio().equity,
            maxOpenPortfolioRiskPct: this.execution.getRiskConfig().maxOpenPortfolioRiskPct ?? 5.0,
        });
        return {
            ...snap,
            v204Telemetry: this.v204Telemetry.getSnapshot(),
        };
    }
    async evaluateV204Sleeves15mClose(symbol, closed15m) {
        if (!V204_SLEEVE_SYMBOLS.includes(symbol) || closed15m.length < 4)
            return false;
        const lastClosed = closed15m[closed15m.length - 1];
        if (!lastClosed?.isClosed)
            return false;
        this.execution.ensureUtcDayFresh();
        // 1. Manage any open V204_* position on this symbol first
        const openV204 = this.execution
            .getPositions()
            .find((p) => p.symbol === symbol && p.status === 'OPEN' && isV204SleeveEngine(p.strategyEngine));
        if (openV204) {
            const ex = evaluateV204PositionExit(openV204, closed15m);
            if (ex.action === 'EXIT') {
                const closedEntry = this.execution.closeV204Position(openV204.id, ex.exitPrice, lastClosed.time + 900, ex.reason);
                if (closedEntry) {
                    this.v204Telemetry.recordClose(openV204.strategyEngine ?? 'V204', closedEntry.rMultiple ?? 0);
                    this.brain.learnFromClosedTrade(closedEntry, this.journal.getEntries());
                    this.pushActivity(symbol, 'TRADE_CLOSED', `V204 EXIT ${openV204.strategyEngine} ${symbol} ${closedEntry.outcome} (${closedEntry.rMultiple}R)`, ex.reason);
                    this.runAutoOptimizeIfEnabled();
                }
                await this.flushBrokerSyncActions();
                this.persistRuntimeState();
            }
            return false;
        }
        // 2. Idempotency guard per closed 15m bar
        if ((this.lastV204BarBySymbol.get(symbol) ?? 0) >= lastClosed.time)
            return false;
        this.lastV204BarBySymbol.set(symbol, lastClosed.time);
        const { technical, aria, sentinel, oracle } = this.analyzeSymbol(symbol);
        const portfolio = this.execution.getPortfolio();
        const accountFeedKind = portfolio.activeAccountKind === 'ctrader_live' || portfolio.activeAccountKind === 'ctrader_demo'
            ? 'ctrader'
            : 'paper';
        const ddR = computePortfolioDrawdownR(this.journal.getEntries());
        const ev = evaluateV204SleevesOn15mClose({
            symbol,
            closed15m,
            dailyCandles: this.liveDailyCandlesBySymbol.get(symbol) ?? [],
            spread: technical.spread,
            portfolio,
            openPositions: this.execution.getPositions(),
            riskConfig: this.execution.getRiskConfig(),
            accountFeedKind,
            portfolioDrawdownR: ddR,
        });
        if (!ev.triggered || !ev.plan)
            return false;
        const plan = ev.plan;
        const newsStatus = this.newsShield.evaluateForSymbol(symbol);
        const newsSummary = {
            blackoutActive: newsStatus.blackoutActive,
            preNewsDefense: newsStatus.preNewsDefense,
            minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
            nextEventTitle: newsStatus.nextEvent?.title ?? null,
            nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
            summary: newsStatus.summary,
            upcomingEvents: newsStatus.upcomingEvents,
        };
        const fw = evaluateRiskFirewall(plan, { ...technical, price: plan.entryPrice }, { ...aria, candidateDirection: plan.direction, status: 'CONFIRMED', scorePct: 90, passedCount: 9 }, { ...sentinel, regime: 'PULLBACK_IN_TREND', threatLevel: 'LOW', spreadHealthy: true }, { ...oracle, agreesWithAria: true, convictionScore: 90 }, portfolio, this.execution.getPositions(), this.execution.getRiskConfig(), newsSummary);
        const decision = {
            id: `dec-v204-${Date.now()}-${symbol}`,
            timestamp: Date.now(),
            symbol,
            verdict: fw.approved ? 'EXECUTE' : 'WAIT_CONFIRMATION',
            confidence: 90,
            edgeAdjustment: 10,
            plan,
            debate: [],
            firewallResult: fw,
            summary: plan.rationale,
            poweredBy: 'QUANT_ENGINE',
        };
        this.decisionsBySymbol.set(symbol, decision);
        if (!fw.approved) {
            this.pushActivity(symbol, 'FIREWALL_BLOCK', `V204 ${plan.strategyEngine} Guarded (${symbol})`, `Blocked by: ${fw.blockedBy.join(', ')}`);
            this.broadcastUpdate();
            return false;
        }
        const mode = portfolio.executionMode;
        if (mode === 'AUTOPILOT') {
            const ok = await this.dispatchPlanExecution({
                plan,
                decision,
                ariaScore: 90,
                session: technical.session,
                oracleAgreed: true,
                candleTime: lastClosed.time,
                sourceLabel: 'AUTOPILOT',
                playbookLabel: plan.setupName,
            });
            if (ok) {
                const opened = this.execution.getPositions().find((p) => p.symbol === symbol && p.status === 'OPEN');
                this.v204Telemetry.recordFill({
                    expectedEntry: plan.entryPrice,
                    actualFill: opened?.entryPrice ?? plan.entryPrice,
                    direction: plan.direction,
                    riskDist: Math.max(Math.abs(plan.entryPrice - plan.stopLoss), 1e-6),
                    spread: technical.spread,
                });
                this.persistRuntimeState();
            }
            return ok;
        }
        this.pushActivity(symbol, mode === 'COPILOT' ? 'COPILOT_PROPOSAL' : 'DESK_VERDICT', `V204 ${mode}: ${plan.strategyEngine} ${plan.direction} ${symbol}`, plan.rationale);
        this.broadcastUpdate();
        return false;
    }
    async evaluateMarketMechanics15mClose(symbol, candles15m) {
        const isSweepSym = PROVEN_SWEEP_SYMBOLS.includes(symbol);
        const isJumpSym = PAPER_WATCH_JUMP_SYMBOLS.includes(symbol);
        if (!isSweepSym && !isJumpSym)
            return false;
        if (this.execution.getRiskConfig().quantCoreMode)
            return false;
        if (candles15m.length < 30)
            return false;
        // v203 Real-Account Safety Guard: synthetics are Paper-Watch only — live broker capital runs strictly proven t>=2.0 real markets!
        if (isSyntheticSymbol(symbol) && this.execution.getPortfolio().activeAccountKind !== 'paper') {
            this.pushActivity(symbol, 'DESK_VERDICT', `Synthetic Paper-Watch Only (${symbol})`, 'Blocked on live broker account — v203 restricts real capital to proven 1D Quant Core (t ≥ 2.0).');
            return false;
        }
        // v203 M1a Equity-Curve Feedback Throttle (pause when rolling 20tr < -4.0R; resume 15tr > +2.0R)
        const throttle = computeSyntheticEquityThrottle(this.journal.getEntries(), symbol);
        if (throttle.paused) {
            this.pushActivity(symbol, 'FIREWALL_BLOCK', `M1a Equity Throttle Paused (${symbol})`, throttle.reason);
            return false;
        }
        this.execution.ensureUtcDayFresh();
        const { technical, aria, sentinel, oracle } = this.analyzeSymbol(symbol, candles15m);
        const built = isJumpSym
            ? buildPostJumpFadeTradePlan(symbol, candles15m, technical, this.execution.getPortfolio(), this.execution.getRiskConfig())
            : buildSweepReclaimTradePlan(symbol, candles15m, technical, this.execution.getPortfolio(), this.execution.getRiskConfig());
        if (!built)
            return false;
        const { plan, snapshot: mech } = built;
        const newsStatus = this.newsShield.evaluateForSymbol(symbol);
        const newsSummary = {
            blackoutActive: newsStatus.blackoutActive,
            preNewsDefense: newsStatus.preNewsDefense,
            minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
            nextEventTitle: newsStatus.nextEvent?.title ?? null,
            nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
            summary: newsStatus.summary,
            upcomingEvents: newsStatus.upcomingEvents,
        };
        const fw = evaluateRiskFirewall(plan, technical, { ...aria, candidateDirection: plan.direction, status: 'CONFIRMED', scorePct: Math.max(aria.scorePct, 85) }, { ...sentinel, spreadHealthy: true }, oracle, this.execution.getPortfolio(), this.execution.getPositions(), this.execution.getRiskConfig(), newsSummary);
        const decision = {
            id: `dec-sr-${Date.now()}-${symbol}`,
            timestamp: Date.now(),
            symbol,
            verdict: fw.approved ? 'EXECUTE' : 'WAIT_CONFIRMATION',
            confidence: mech.activeSetup.confidence,
            edgeAdjustment: 10,
            plan,
            debate: [],
            firewallResult: fw,
            summary: mech.summary,
            poweredBy: 'QUANT_ENGINE',
        };
        this.decisionsBySymbol.set(symbol, decision);
        if (!fw.approved) {
            this.pushActivity(symbol, 'FIREWALL_BLOCK', `SWEEP RECLAIM Guarded (${symbol})`, `Blocked by: ${fw.blockedBy.join(', ')}`);
            this.broadcastUpdate();
            return false;
        }
        const mode = this.execution.getPortfolio().executionMode;
        const lastBar = candles15m[candles15m.length - 1];
        if (mode === 'AUTOPILOT') {
            const ok = await this.dispatchPlanExecution({
                plan,
                decision,
                ariaScore: Math.max(aria.scorePct, 85),
                session: technical.session,
                oracleAgreed: oracle.agreesWithAria,
                candleTime: lastBar?.time ?? Math.floor(Date.now() / 1000),
                sourceLabel: 'AUTOPILOT',
                playbookLabel: plan.setupName,
            });
            if (ok)
                this.persistRuntimeState();
            return ok;
        }
        if (mode === 'COPILOT') {
            const filtered = this.pendingApprovals.filter((p) => p.symbol !== symbol);
            this.pendingApprovals = [decision, ...filtered].slice(0, 6);
            this.pushActivity(symbol, 'COPILOT_PROPOSAL', `Sweep Reclaim Proposal: ${plan.direction} ${symbol}`, plan.rationale);
            this.broadcastUpdate();
            return false;
        }
        this.pushActivity(symbol, 'DESK_VERDICT', `SHADOW Sweep Reclaim: ${plan.direction} ${symbol}`, plan.rationale);
        this.broadcastUpdate();
        return false;
    }
    async evaluateQuantCoreDailyClose(symbol, dailyCandles, liveEntryPrice) {
        if (!QUANT_CORE_ALL_SYMBOLS.includes(symbol))
            return;
        const closedBars = getClosedDailyBars(dailyCandles);
        const lastClosed = closedBars[closedBars.length - 1];
        if (!lastClosed || closedBars.length < 25)
            return;
        // 0. Always roll UTC day & disarm any expired yesterday Auto Circuit Breaker BEFORE evaluating 00:00 UTC signals!
        if (this.execution.ensureUtcDayFresh()) {
            this.pushActivity(symbol, 'SCAN', `New UTC Trading Day (${this.execution.getTradingDayUtc()})`, 'Daily trade cap & expired Auto Circuit Breaker refreshed before Quant Core 1D evaluation.');
            this.persistRuntimeState();
        }
        // 1. Manage any open QUANT_IBS / QUANT_CTA position on this symbol first
        const openPos = this.execution
            .getPositions()
            .find((p) => p.symbol === symbol && p.status === 'OPEN');
        if (openPos) {
            if (openPos.strategyEngine === 'QUANT_IBS' || openPos.strategyEngine === 'QUANT_CTA') {
                const action = evaluateQuantCoreDailyExitAndTrail(openPos, closedBars);
                const res = this.execution.applyQuantCoreDailyAction(openPos.id, action);
                if (res.closedEntry) {
                    this.brain.learnFromClosedTrade(res.closedEntry, this.journal.getEntries());
                    this.pushActivity(symbol, 'TRADE_CLOSED', `QUANT CORE EXIT ${symbol} ${res.closedEntry.outcome} (${res.closedEntry.rMultiple}R)`, action.reason);
                    this.runAutoOptimizeIfEnabled();
                }
                else if (res.trailedPosition) {
                    this.pushActivity(symbol, 'SCAN', `QUANT CORE CHANDELIER TRAIL ${symbol} → SL ${res.trailedPosition.stopLoss}`, action.reason);
                }
                await this.flushBrokerSyncActions();
                this.persistRuntimeState();
            }
            this.lastActedDailyBarBySymbol.set(symbol, lastClosed.time);
            this.persistRuntimeState();
            return;
        }
        // 2. Idempotency guard: skip bars already finalized or within retry cooldown (DO NOT burn before approval/execution!)
        const prevActed = this.lastActedDailyBarBySymbol.get(symbol) ?? 0;
        if (lastClosed.time <= prevActed)
            return;
        const lastRetry = this.lastQuantCoreRetryAtBySymbol.get(symbol) ?? 0;
        if (Date.now() - lastRetry < 4 * 60_000)
            return;
        // 3. Evaluate Pillar 2 (Two-Way CTA 20/10) -> Pillar 1 (CORE6 IBS < 0.25 > EMA50) w/ U4 DD Scaling
        const portfolioDrawdownR = computePortfolioDrawdownR(this.journal.getEntries());
        const entryEval = evaluateQuantCoreEntry({
            symbol,
            dailyCandles: closedBars,
            portfolio: this.execution.getPortfolio(),
            openPositions: this.execution.getPositions(),
            riskConfig: this.execution.getRiskConfig(),
            liveEntryPrice,
            portfolioDrawdownR,
        });
        if (entryEval.signal === 'NONE' || !entryEval.plan) {
            this.lastActedDailyBarBySymbol.set(symbol, lastClosed.time);
            this.lastQuantCoreRetryAtBySymbol.delete(symbol);
            this.persistRuntimeState();
            this.pushActivity(symbol, 'SCAN', `1D Close ${symbol} @ ${lastClosed.close} — Standby`, entryEval.reason);
            return;
        }
        const plan = entryEval.plan;
        const { technical, aria, sentinel, oracle } = this.analyzeSymbol(symbol);
        const hasLive15m = this.liveCandlesBySymbol.has(symbol);
        const safeSpread = hasLive15m
            ? technical.spread
            : Number((plan.entryPrice * 0.0004).toFixed(getSymbolDecimals(symbol)));
        const newsStatus = this.newsShield.evaluateForSymbol(symbol);
        const newsSummary = {
            blackoutActive: newsStatus.blackoutActive,
            preNewsDefense: newsStatus.preNewsDefense,
            minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
            nextEventTitle: newsStatus.nextEvent?.title ?? null,
            nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
            summary: newsStatus.summary,
            upcomingEvents: newsStatus.upcomingEvents,
        };
        // Hard safety-rail check (Account Authorized, Kill Switch, Real-Market Mandate, Daily Breaker, <=5% Open Risk, News)
        const fw = evaluateRiskFirewall(plan, { ...technical, price: plan.entryPrice, spread: safeSpread }, { ...aria, candidateDirection: 'BUY', status: 'CONFIRMED', scorePct: 90, passedCount: 9 }, { ...sentinel, regime: 'PULLBACK_IN_TREND', threatLevel: 'LOW', spreadHealthy: true }, { ...oracle, agreesWithAria: true, convictionScore: 90 }, this.execution.getPortfolio(), this.execution.getPositions(), this.execution.getRiskConfig(), newsSummary);
        const decision = {
            id: `dec-qc-${Date.now()}-${symbol}`,
            timestamp: Date.now(),
            symbol,
            verdict: fw.approved ? 'EXECUTE' : 'WAIT_CONFIRMATION',
            confidence: entryEval.signal === 'QUANT_CTA' ? 92 : 90,
            edgeAdjustment: 10,
            plan,
            debate: [],
            firewallResult: fw,
            summary: plan.rationale,
            poweredBy: 'QUANT_ENGINE',
        };
        this.decisionsBySymbol.set(symbol, decision);
        if (!fw.approved) {
            // Transient firewall block (news blackout, temporary cluster/breaker state, etc.) must NOT burn the daily bar for 24h!
            this.lastQuantCoreRetryAtBySymbol.set(symbol, Date.now());
            this.pushActivity(symbol, 'FIREWALL_BLOCK', `QUANT CORE ${entryEval.signal} Guarded (${symbol}) — will retry`, `Blocked by: ${fw.blockedBy.join(', ')}`);
            this.broadcastUpdate();
            return;
        }
        const mode = this.execution.getPortfolio().executionMode;
        if (mode === 'AUTOPILOT') {
            const executed = await this.dispatchPlanExecution({
                plan,
                decision,
                ariaScore: 90,
                session: 'NY',
                oracleAgreed: true,
                candleTime: Math.max(lastClosed.time + 86400, Math.floor(Date.now() / 1000)),
                entryDailyBarEpoch: lastClosed.time,
                sourceLabel: 'AUTOPILOT',
                playbookLabel: plan.setupName,
            });
            if (executed) {
                this.lastActedDailyBarBySymbol.set(symbol, lastClosed.time);
                this.lastQuantCoreRetryAtBySymbol.delete(symbol);
                this.persistRuntimeState();
            }
            else {
                this.lastQuantCoreRetryAtBySymbol.set(symbol, Date.now());
            }
        }
        else if (mode === 'COPILOT') {
            this.lastActedDailyBarBySymbol.set(symbol, lastClosed.time);
            this.lastQuantCoreRetryAtBySymbol.delete(symbol);
            this.persistRuntimeState();
            const filtered = this.pendingApprovals.filter((p) => p.symbol !== symbol);
            this.pendingApprovals = [decision, ...filtered].slice(0, 6);
            this.pushActivity(symbol, 'COPILOT_PROPOSAL', `Quant Core Proposal: BUY ${symbol} (${entryEval.signal})`, plan.rationale);
            this.broadcastUpdate();
        }
        else {
            this.lastActedDailyBarBySymbol.set(symbol, lastClosed.time);
            this.lastQuantCoreRetryAtBySymbol.delete(symbol);
            this.persistRuntimeState();
            this.pushActivity(symbol, 'DESK_VERDICT', `SHADOW Quant Core: BUY ${symbol} (${entryEval.signal})`, plan.rationale);
            this.broadcastUpdate();
        }
    }
    async loadScenario(scenarioId, resetPaper = true, skipLlm = false) {
        this.stopReplay();
        this.feedSource = 'REPLAY';
        this.derivFeed.disconnect();
        this.liveCandlesBySymbol.clear();
        this.live5mCandlesBySymbol.clear();
        this.execution.setFeedStatus('REPLAY', false, false, 'Replay Simulator active', 0);
        const { symbol, candles, initialCursor } = generateScenarioSeries(scenarioId);
        this.activeScenario = scenarioId;
        this.activeSymbol = symbol;
        this.scenarioCandles = candles;
        this.replayCursor = initialCursor;
        this.universe = generateMultiSymbolUniverse();
        this.universe[symbol] = candles;
        this.pendingApprovals = [];
        this.lastAnalysisCandleKeyBySymbol.clear();
        if (resetPaper) {
            this.execution.resetSessionPaper();
        }
        await this.evaluateSymbolDesk(this.activeSymbol, false, false, skipLlm);
        this.broadcastUpdate();
    }
    selectSymbol(symbol, manual = true) {
        this.activeSymbol = symbol;
        if (manual) {
            this.lastManualSelectAt = Date.now();
        }
        // Note: in Deriv Live WS we already stream ALL symbols simultaneously, so switching is instant!
        if (!this.decisionsBySymbol.has(symbol)) {
            void this.evaluateSymbolDesk(symbol, false, false, true);
        }
        this.broadcastUpdate();
    }
    setAutoSwitchFocus(enabled) {
        this.autoSwitchFocus = enabled;
        this.pushActivity(this.activeSymbol, 'SCAN', `Smart Regime Auto-Switch ${enabled ? 'ENABLED' : 'MANUAL ONLY'}`, enabled
            ? 'APEX will automatically rotate chart focus to Deriv Synthetics when regular liquidity is quiet, or to newly executed trades.'
            : 'Chart focus stays pinned to your manual symbol selection while background autopilot still scans all 10 markets.');
        if (enabled) {
            this.maybeAutoFocusBestVenue(true);
        }
        this.broadcastUpdate();
    }
    focusVenueNow(venue) {
        const pool = venue === 'SYNTHETIC' ? SYNTHETIC_SYMBOLS : REGULAR_SYMBOLS;
        const ranked = pool
            .map((sym) => ({ sym, ...this.analyzeSymbol(sym) }))
            .sort((a, b) => b.aria.scorePct - a.aria.scorePct);
        const target = ranked[0]?.sym ?? (venue === 'SYNTHETIC' ? 'R_100' : 'XAU/USD');
        this.activeSymbol = target;
        this.lastManualSelectAt = Date.now();
        this.pushActivity(target, 'SCAN', `Operator Focused ${venue === 'SYNTHETIC' ? 'Deriv Synthetics (24/7)' : 'Regular Markets'} → ${target}`, `Top setup in ${venue === 'SYNTHETIC' ? 'Synthetics' : 'Regular'} suite (${ranked[0]?.aria.scorePct ?? 0}% ARIA).`);
        void this.evaluateSymbolDesk(target, false, false, true);
        this.broadcastUpdate();
    }
    computeMarketRegime() {
        const openPositions = this.execution.getPositions();
        const members = ALL_SYMBOLS.map((symbol) => {
            const a = this.analyzeSymbol(symbol);
            const isLiveFeed = this.feedSource === 'DERIV_LIVE' ? this.liveCandlesBySymbol.has(symbol) : true;
            return {
                symbol,
                candles: a.candles,
                technical: a.technical,
                aria: a.aria,
                sentinel: a.sentinel,
                oracle: a.oracle,
                hasOpenPosition: openPositions.some((p) => p.symbol === symbol),
                isLiveFeed,
            };
        });
        const regularNewsBlackout = this.execution.getRiskConfig().newsBlackoutEnabled &&
            REGULAR_SYMBOLS.some((s) => this.newsShield.evaluateForSymbol(s).blackoutActive);
        return evaluateMarketRegime({
            members,
            activeAccountKind: this.execution.getPortfolio().activeAccountKind,
            newsBlackoutActiveOnRegular: regularNewsBlackout,
            autoSwitchEnabled: this.autoSwitchFocus,
            lastSwitchedAt: this.lastAutoSwitchAt,
            feedSource: this.feedSource,
        });
    }
    maybeAutoFocusBestVenue(force = false, executedSymbol) {
        if (!this.autoSwitchFocus)
            return;
        // v200 Institutional Quant Core: NEVER auto-rotate chart focus into retired PRNG Deriv Synthetics
        if (this.execution.getRiskConfig().quantCoreMode) {
            if (isSyntheticSymbol(this.activeSymbol)) {
                this.activeSymbol = executedSymbol && !isSyntheticSymbol(executedSymbol) ? executedSymbol : 'XAU/USD';
                this.lastAutoSwitchAt = Date.now();
            }
            return;
        }
        const now = Date.now();
        // Respect operator manual chart selection for 60s unless forced or an execution just fired on a dead chart
        if (!force && !executedSymbol && now - this.lastManualSelectAt < 60_000)
            return;
        const regime = this.computeMarketRegime();
        const openPositions = this.execution.getPositions();
        const activeHasPosition = openPositions.some((p) => p.symbol === this.activeSymbol);
        if (executedSymbol && executedSymbol !== this.activeSymbol && !activeHasPosition) {
            const prevSym = this.activeSymbol;
            this.activeSymbol = executedSymbol;
            this.lastAutoSwitchAt = now;
            this.pushActivity(executedSymbol, 'SCAN', `AUTO-FOCUSED CHART → ${executedSymbol} (Active Trade)`, `Switched workspace focus from ${prevSym} so you can monitor the live execution & SMC plan in real time.`);
            return;
        }
        if (regime.mode !== this.lastRegimeMode) {
            const prev = this.lastRegimeMode;
            this.lastRegimeMode = regime.mode;
            if (regime.mode === 'SYNTHETICS_ROTATION') {
                this.pushActivity(regime.recommendedFocusSymbol, 'SCAN', `REGIME ROUTER → DERIV SYNTHETICS (Reg ${regime.regularLiquidityScore} vs Syn ${regime.syntheticsOpportunityScore})`, regime.contextReason);
            }
            else if (prev === 'SYNTHETICS_ROTATION' && regime.mode === 'REGULAR_PRIME') {
                this.pushActivity(regime.recommendedFocusSymbol, 'SCAN', `REGIME ROUTER → REGULAR PRIME (${regime.sessionContext})`, regime.contextReason);
            }
        }
        // Rotate chart focus to top Synthetic when Regular liquidity is quiet & current symbol is non-active regular pair
        if (regime.mode === 'SYNTHETICS_ROTATION' &&
            !isSyntheticSymbol(this.activeSymbol) &&
            !activeHasPosition &&
            regime.recommendedFocusSymbol !== this.activeSymbol) {
            const curAnalysis = this.analyzeSymbol(this.activeSymbol);
            if (force || curAnalysis.aria.scorePct < 75) {
                const fromSym = this.activeSymbol;
                this.activeSymbol = regime.recommendedFocusSymbol;
                this.lastAutoSwitchAt = now;
                this.pushActivity(this.activeSymbol, 'SCAN', `AUTO-SWITCHED TO DERIV SYNTHETIC → ${this.activeSymbol}`, `${fromSym} liquidity quiet (${curAnalysis.aria.scorePct}% ARIA) · ${regime.headline}`);
            }
        }
    }
    setAutopilotConfig(params) {
        if (params.autopilotAllSymbols !== undefined) {
            this.autopilotAllSymbols = params.autopilotAllSymbols;
            this.pushActivity(this.activeSymbol, 'SCAN', `Multi-Symbol Autopilot ${this.autopilotAllSymbols ? 'ENABLED' : 'SINGLE-SYMBOL ONLY'}`, this.autopilotAllSymbols
                ? `Monitoring ${this.enabledSymbols.size} markets simultaneously.`
                : `Restricted to active chart (${this.activeSymbol}) only.`);
        }
        if (Array.isArray(params.enabledSymbols)) {
            this.enabledSymbols = new Set(params.enabledSymbols.filter((s) => ALL_SYMBOLS.includes(s)));
        }
        if (params.toggleSymbol && ALL_SYMBOLS.includes(params.toggleSymbol)) {
            if (this.enabledSymbols.has(params.toggleSymbol)) {
                this.enabledSymbols.delete(params.toggleSymbol);
            }
            else {
                this.enabledSymbols.add(params.toggleSymbol);
            }
            this.pushActivity(params.toggleSymbol, 'SCAN', `${params.toggleSymbol} Autopilot ${this.enabledSymbols.has(params.toggleSymbol) ? 'ARMED' : 'PAUSED'}`, `${this.enabledSymbols.size}/${ALL_SYMBOLS.length} symbols active in simultaneous hunter.`);
        }
        this.brain.updatePreferences({
            autopilotAllSymbols: this.autopilotAllSymbols,
            enabledSymbols: Array.from(this.enabledSymbols),
        }, this.journal.getEntries());
        this.broadcastUpdate();
    }
    setFeedSource(source, derivAppId, derivToken) {
        if (derivAppId || derivToken !== undefined) {
            this.derivFeed.configure(derivAppId, derivToken);
        }
        this.feedSource = source;
        if (source === 'DERIV_LIVE') {
            this.stopReplay();
            this.liveCandlesBySymbol.clear();
            this.live5mCandlesBySymbol.clear();
            this.liveDailyCandlesBySymbol.clear();
            this.decisionsBySymbol.clear();
            this.lastAnalysisCandleKeyBySymbol.clear();
            // v202 Hybrid Market Mechanics: keep enabled roster (default: 6 real 1D Quant Core + 1HZ50V 15m Sweep Reclaim)
            this.execution.updateRiskConfig({ maxOpenPortfolioRiskPct: 5.0 });
            if (this.execution.getRiskConfig().quantCoreMode) {
                this.enabledSymbols = new Set(INSTITUTIONAL_CORE_SYMBOLS);
                if (isSyntheticSymbol(this.activeSymbol)) {
                    this.activeSymbol = 'XAU/USD';
                }
            }
            else if (this.enabledSymbols.size === 0) {
                this.enabledSymbols = new Set([
                    ...INSTITUTIONAL_CORE_SYMBOLS,
                    ...PROVEN_SWEEP_SYMBOLS,
                ]);
            }
            this.execution.setFeedStatus('DERIV_LIVE', false, false, 'Connecting to api.derivws.com (v202 Hybrid · 1HZ50V Sweep Reclaim + 6-Market 1D Quant Core)...', 0);
            this.derivFeed.connect(ALL_SYMBOLS);
            this.startLiveOpportunityHunter();
        }
        else {
            this.stopLiveOpportunityHunter();
            this.derivFeed.disconnect();
            this.liveCandlesBySymbol.clear();
            this.live5mCandlesBySymbol.clear();
            this.decisionsBySymbol.clear();
            this.lastAnalysisCandleKeyBySymbol.clear();
            this.execution.setFeedStatus('REPLAY', false, false, 'Replay Simulator active', 0);
            void this.evaluateSymbolDesk(this.activeSymbol, false, false, true);
        }
        this.brain.updatePreferences({ feedSource: source }, this.journal.getEntries());
        this.broadcastUpdate();
    }
    addBrainRule(params) {
        const created = this.brain.addUserDoctrineRule(params, this.journal.getEntries());
        this.pushActivity(this.activeSymbol, 'SCAN', `Second Brain learned new rule: ${created.title}`, created.rule);
        this.broadcastUpdate();
        return created;
    }
    toggleBrainRule(ruleId) {
        this.brain.toggleRule(ruleId, this.journal.getEntries());
        this.broadcastUpdate();
    }
    deleteBrainRule(ruleId) {
        this.brain.deleteRule(ruleId, this.journal.getEntries());
        this.broadcastUpdate();
    }
    unlockDirectionalLock(lockId) {
        this.brain.unlockDirectionalLock(lockId, this.journal.getEntries());
        this.pushActivity(this.activeSymbol, 'SCAN', 'Operator cleared Forensic Directional Quarantine', `Lock ${lockId} manually unlocked.`);
        this.broadcastUpdate();
    }
    async askSecondBrain(question) {
        const p = this.execution.getPortfolio();
        const reply = await this.brain.askSecondBrain({
            question,
            scanner: this.scanAllMarkets(),
            journalEntries: this.journal.getEntries(),
            activeSymbol: this.activeSymbol,
            openPositionsCount: this.execution.getPositions().length,
            todayPnl: p.todayPnl,
            geminiApiKey: this.desk.getApiKey(),
            geminiModel: this.desk.getModelName(),
        });
        this.broadcastUpdate();
        return reply;
    }
    async configureIntegrations(params) {
        const existing = this.loadLocalEnv();
        const nextEnv = { ...existing };
        if (params.geminiApiKey !== undefined && params.geminiApiKey.trim().length > 0) {
            this.desk.configureGemini(params.geminiApiKey, params.geminiModel);
            nextEnv.GEMINI_API_KEY = params.geminiApiKey.trim();
        }
        else if (params.geminiModel) {
            this.desk.configureGemini(existing.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '', params.geminiModel);
        }
        if (params.geminiModel) {
            nextEnv.GEMINI_MODEL = params.geminiModel;
        }
        if (params.derivAppId)
            nextEnv.DERIV_APP_ID = params.derivAppId.trim();
        if (params.derivToken && params.derivToken.trim().length > 0) {
            nextEnv.DERIV_TOKEN = params.derivToken.trim();
        }
        if (params.twelveDataApiKey !== undefined && params.twelveDataApiKey.trim().length > 0) {
            nextEnv.TWELVEDATA_API_KEY = params.twelveDataApiKey.trim();
        }
        if (params.polygonApiKey !== undefined && params.polygonApiKey.trim().length > 0) {
            nextEnv.POLYGON_API_KEY = params.polygonApiKey.trim();
        }
        if (params.coinglassApiKey !== undefined && params.coinglassApiKey.trim().length > 0) {
            nextEnv.COINGLASS_API_KEY = params.coinglassApiKey.trim();
        }
        if (params.telegramBotToken !== undefined && params.telegramBotToken.trim().length > 0) {
            nextEnv.TELEGRAM_BOT_TOKEN = params.telegramBotToken.trim();
        }
        if (params.telegramChatId !== undefined && params.telegramChatId.trim().length > 0) {
            nextEnv.TELEGRAM_CHAT_ID = params.telegramChatId.trim();
        }
        this.saveLocalEnv(nextEnv);
        this.externalTools.updateConfig({
            ...(params.geminiApiKey?.trim() ? { geminiApiKey: params.geminiApiKey.trim() } : {}),
            ...(params.geminiModel?.trim() ? { geminiModel: params.geminiModel.trim() } : {}),
            ...(params.twelveDataApiKey?.trim() ? { twelveDataApiKey: params.twelveDataApiKey.trim() } : {}),
            ...(params.polygonApiKey?.trim() ? { polygonApiKey: params.polygonApiKey.trim() } : {}),
            ...(params.coinglassApiKey?.trim() ? { coinglassApiKey: params.coinglassApiKey.trim() } : {}),
            ...(params.telegramBotToken?.trim() ? { telegramBotToken: params.telegramBotToken.trim() } : {}),
            ...(params.telegramChatId?.trim() ? { telegramChatId: params.telegramChatId.trim() } : {}),
        });
        this.execution.setGeminiStatus(this.desk.isGeminiEnabled(), this.desk.getModelName(), null, this.desk.isGeminiEnabled() ? this.desk.getActiveModelName() : 'QUANT_ENGINE');
        if (params.derivAppId !== undefined || params.derivToken !== undefined) {
            this.derivFeed.configure(params.derivAppId, params.derivToken);
            if (this.feedSource === 'DERIV_LIVE') {
                this.derivFeed.connect(ALL_SYMBOLS);
            }
        }
        await this.evaluateSymbolDesk(this.activeSymbol, false, true, false);
        this.broadcastUpdate();
    }
    setExecutionMode(mode) {
        this.execution.setExecutionMode(mode);
        this.pushActivity(this.activeSymbol, 'SCAN', `Execution Mode → ${mode}`, mode === 'AUTOPILOT'
            ? 'Guarded autonomous execution armed across enabled symbols.'
            : mode === 'COPILOT'
                ? 'Human 1-click confirmation required before placing trades.'
                : 'Shadow dry-run mode — logging setups without execution.');
        this.broadcastUpdate();
    }
    async setKillSwitch(engaged, reason) {
        this.execution.setKillSwitch(engaged, reason ?? null);
        if (engaged) {
            this.pendingApprovals = [];
            const activeAcc = this.execution.getActiveAccount();
            if (activeAcc?.brokerAuthorized && activeAcc.kind !== 'paper') {
                const res = await this.ctrader.closeAll();
                this.pushActivity(this.activeSymbol, 'FIREWALL_BLOCK', res.ok ? 'CTRADER KILL SWITCH FLATTENED ALL POSITIONS' : 'cTrader Kill Switch Flatten Warning', res.ok ? 'Emergency close-all confirmed by cTrader.' : (res.error || 'Check cTrader positions.'));
                await this.reconcileCtraderNow();
            }
        }
        this.pushActivity(this.activeSymbol, 'FIREWALL_BLOCK', engaged ? 'GLOBAL KILL SWITCH ENGAGED' : 'Global Kill Switch Disarmed', engaged ? reason ?? 'All multi-symbol execution halted immediately.' : 'Execution rails restored.');
        this.broadcastUpdate();
    }
    updateRiskConfig(patch) {
        const updated = this.execution.updateRiskConfig(patch);
        this.brain.updatePreferences({
            riskProfile: updated.riskProfile,
            minAriaScore: updated.minAriaScore,
            slAtrBuffer: updated.slAtrBuffer,
            requireOracleAlignment: updated.requireOracleAlignment,
            earlyBreakevenAt1R: updated.earlyBreakevenAt1R,
            trailingStopEnabled: updated.trailingStopEnabled,
            trailingAtrMultiple: updated.trailingAtrMultiple,
            autoOptimizeEnabled: updated.autoOptimizeEnabled,
        }, this.journal.getEntries());
        this.broadcastUpdate();
        void this.evaluateSymbolDesk(this.activeSymbol, false, false, true);
    }
    resetSession() {
        const didReset = this.execution.resetSessionPaper();
        if (didReset) {
            this.pendingApprovals = [];
        }
        this.broadcastUpdate();
    }
    async closePosition(positionId) {
        if (this.closingPositionIds.has(positionId))
            return;
        this.closingPositionIds.add(positionId);
        try {
            const pos = this.execution.getPositions().find((p) => p.id === positionId);
            if (!pos)
                return;
            if (pos.brokerPositionId) {
                const res = await this.ctrader.closePosition({
                    brokerPositionId: pos.brokerPositionId,
                    actionId: `man-${pos.brokerPositionId}-${Date.now().toString(36)}`,
                });
                if (!res.ok) {
                    this.pushActivity(pos.symbol, 'FIREWALL_BLOCK', `cTrader Close Rejected (#${pos.brokerPositionId})`, res.reason || 'Broker did not confirm close.');
                    this.broadcastUpdate();
                    return;
                }
            }
            const entry = this.execution.closePositionManual(positionId);
            if (entry) {
                this.brain.learnFromClosedTrade(entry, this.journal.getEntries());
                this.pushActivity(entry.symbol, 'TRADE_CLOSED', `Manually closed ${entry.symbol}${pos.brokerPositionId ? ` (cTrader #${pos.brokerPositionId})` : ''} (${(entry.pnlDollars ?? 0) >= 0 ? '+' : ''}$${(entry.pnlDollars ?? 0).toFixed(2)}) · Brain Learned`, entry.notes);
                this.runAutoOptimizeIfEnabled();
            }
            this.persistRuntimeState();
            this.broadcastUpdate();
        }
        finally {
            this.closingPositionIds.delete(positionId);
        }
    }
    setReplayPlayback(playing, speed) {
        if (speed !== undefined) {
            this.replaySpeed = Math.max(1, Math.min(20, speed));
        }
        if (playing) {
            if (this.feedSource !== 'REPLAY') {
                this.setFeedSource('REPLAY');
            }
            this.startReplay();
        }
        else {
            this.stopReplay();
        }
        this.broadcastUpdate();
    }
    /**
     * Advances Replay by N bars across ALL 6 symbols simultaneously,
     * mark-to-marketing every open position and running Multi-Symbol Simultaneous Autopilot!
     */
    async stepReplay(bars = 1) {
        if (this.feedSource !== 'REPLAY') {
            this.setFeedSource('REPLAY');
        }
        for (let s = 0; s < bars; s++) {
            const curr = this.scenarioCandles[this.replayCursor];
            if (curr && !curr.isClosed) {
                curr.isClosed = true;
            }
            else if (this.replayCursor < this.scenarioCandles.length - 1) {
                this.replayCursor += 1;
            }
            else {
                this.stopReplay();
                break;
            }
            // Mark-to-market ALL 6 symbols on this bar advance (with live ATR & SMC context for trailing/early exit)
            for (const sym of ALL_SYMBOLS) {
                const series = this.getActiveCandles(sym);
                const c = series.slice(-1)[0];
                if (c) {
                    const techCtx = analyzeSmc(sym, series);
                    const closed = this.execution.processMarketCandle(sym, c, techCtx.atr14, techCtx, true);
                    for (const ct of closed) {
                        this.brain.learnFromClosedTrade(ct, this.journal.getEntries());
                        this.pushActivity(sym, 'TRADE_CLOSED', `${sym} ${ct.outcome} (${(ct.pnlDollars ?? 0) >= 0 ? '+' : ''}$${(ct.pnlDollars ?? 0).toFixed(2)} / ${ct.rMultiple}R) · Brain Learned`, ct.notes);
                        this.runAutoOptimizeIfEnabled();
                    }
                    if (closed.length > 0) {
                        this.persistRuntimeState();
                    }
                }
            }
        }
        if (this.autopilotAllSymbols) {
            await this.sweepAllSymbols(true, false);
        }
        else {
            await this.evaluateSymbolDesk(this.activeSymbol, true, false, false);
        }
        this.broadcastUpdate();
        return this.getSnapshot();
    }
    /**
     * Multi-Symbol Simultaneous Autopilot Sweep:
     * Scans ALL enabled symbols in parallel, ranks A+/A/B opportunities,
     * convenes the 4-Agent Desk on top candidates, and executes within Risk Firewall guardrails.
     */
    async sweepAllSymbols(allowAutoExecute, forceLlmOnBest = false) {
        const symbolsToHunt = (this.autopilotAllSymbols
            ? ALL_SYMBOLS.filter((s) => this.enabledSymbols.has(s))
            : [this.activeSymbol]).filter((s) => this.feedSource !== 'DERIV_LIVE' || this.liveCandlesBySymbol.has(s));
        const marketRegime = this.computeMarketRegime();
        this.maybeAutoFocusBestVenue(false);
        // Step 1: Regime-aware fast scan of all watched symbols
        // When SYNTHETICS_ROTATION is active, prioritize high-liquidity Deriv Synthetics ahead of flat Regular majors!
        const ranked = symbolsToHunt
            .map((sym) => ({ sym, isSyn: isSyntheticSymbol(sym), ...this.analyzeSymbol(sym) }))
            .sort((a, b) => {
            const aVenueBoost = marketRegime.mode === 'SYNTHETICS_ROTATION'
                ? a.isSyn
                    ? 12
                    : 0
                : marketRegime.mode === 'REGULAR_PRIME'
                    ? !a.isSyn
                        ? 8
                        : 0
                    : 0;
            const bVenueBoost = marketRegime.mode === 'SYNTHETICS_ROTATION'
                ? b.isSyn
                    ? 12
                    : 0
                : marketRegime.mode === 'REGULAR_PRIME'
                    ? !b.isSyn
                        ? 8
                        : 0
                    : 0;
            const aReady = a.aria.status === 'CONFIRMED' ? 1 : 0;
            const bReady = b.aria.status === 'CONFIRMED' ? 1 : 0;
            if (bReady !== aReady)
                return bReady - aReady;
            return b.aria.scorePct + bVenueBoost - (a.aria.scorePct + aVenueBoost);
        });
        const results = [];
        // To protect Gemini free-tier quota, invoke LLM on the single top-ranked actionable symbol or active chart;
        // run zero-latency deterministic Quant Desk on secondary symbols so all 6 stay lightning-fast!
        let llmUsedThisSweep = false;
        for (const item of ranked) {
            const isActionable = item.aria.scorePct >= 65 || item.sym === this.activeSymbol;
            if (!isActionable)
                continue;
            const shouldUseLlm = !llmUsedThisSweep &&
                (forceLlmOnBest ||
                    (this.desk.isGeminiEnabled() &&
                        (item.aria.status === 'CONFIRMED' || item.sym === this.activeSymbol)));
            if (shouldUseLlm)
                llmUsedThisSweep = true;
            const decision = await this.evaluateSymbolDesk(item.sym, allowAutoExecute, forceLlmOnBest && shouldUseLlm, !shouldUseLlm);
            results.push(decision);
        }
        this.broadcastUpdate();
        return results;
    }
    startLiveOpportunityHunter() {
        this.stopLiveOpportunityHunter();
        // Run an initial multi-symbol hunt 5s after live streams connect, then every 45s while live
        const runHunt = () => {
            if (this.feedSource !== 'DERIV_LIVE' || this.liveCandlesBySymbol.size === 0)
                return;
            if (this.execution.getRiskConfig().quantCoreMode)
                return;
            if (this.execution.getRiskConfig().requireClosedCandle)
                return;
            void this.sweepAllSymbols(true, false);
        };
        this.liveHuntBootTimer = setTimeout(() => {
            this.liveHuntBootTimer = null;
            runHunt();
        }, 5000);
        this.liveHuntBootTimer.unref?.();
        this.liveHuntTimer = setInterval(runHunt, 45_000);
        this.liveHuntTimer.unref?.();
    }
    stopLiveOpportunityHunter() {
        if (this.liveHuntBootTimer) {
            clearTimeout(this.liveHuntBootTimer);
            this.liveHuntBootTimer = null;
        }
        if (this.liveHuntTimer) {
            clearInterval(this.liveHuntTimer);
            this.liveHuntTimer = null;
        }
    }
    startReplay() {
        this.stopReplay();
        this.replayPlaying = true;
        const intervalMs = Math.max(240, Math.round(1600 / this.replaySpeed));
        this.replayTimer = setInterval(() => {
            if (this.replayCursor >= this.scenarioCandles.length - 1) {
                this.stopReplay();
                this.broadcastUpdate();
                return;
            }
            void this.stepReplay(1);
        }, intervalMs);
    }
    stopReplay() {
        this.replayPlaying = false;
        if (this.replayTimer) {
            clearInterval(this.replayTimer);
            this.replayTimer = null;
        }
    }
    getActiveCandles(symbol = this.activeSymbol) {
        if (this.feedSource === 'DERIV_LIVE') {
            const live = this.liveCandlesBySymbol.get(symbol);
            if (live && live.length >= 25)
                return live;
        }
        if (symbol === this.activeSymbol &&
            this.scenarioCandles.length > 0 &&
            this.universe[symbol] === this.scenarioCandles) {
            return this.scenarioCandles.slice(0, this.replayCursor + 1);
        }
        const series = this.universe[symbol] ?? this.scenarioCandles;
        const cursor = Math.min(this.replayCursor + 1, series.length);
        return series.slice(0, Math.max(60, cursor));
    }
    analyzeSymbol(symbol, candlesOverride) {
        const candles = candlesOverride ?? this.getActiveCandles(symbol);
        const last = candles[candles.length - 1];
        const cacheKey = last
            ? `${candles.length}:${last.time}:${last.open}:${last.high}:${last.low}:${last.close}:${last.isClosed ? 1 : 0}`
            : 'empty';
        if (!candlesOverride) {
            const cached = this.analysisCache.get(symbol);
            if (cached && cached.key === cacheKey) {
                return cached.result;
            }
        }
        const technical = analyzeSmc(symbol, candles);
        const aria = evaluateAriaChecklist(technical);
        const sentinel = evaluateSentinel(technical);
        const oracle = evaluateOracle(technical, aria, sentinel);
        const result = { candles, technical, aria, sentinel, oracle };
        if (!candlesOverride) {
            this.analysisCache.set(symbol, { key: cacheKey, result });
        }
        return result;
    }
    scanAllMarkets() {
        const openPositions = this.execution.getPositions();
        const order = { 'A+': 4, A: 3, B: 2, WAIT: 1 };
        return ALL_SYMBOLS.map((sym) => {
            const { candles, technical, aria, sentinel, oracle } = this.analyzeSymbol(sym);
            const dec = this.decisionsBySymbol.get(sym);
            const pb = selectBestPlaybook(candles, technical, sentinel, {
                candles5m: this.live5mCandlesBySymbol.get(sym),
                aria,
                oracle,
            });
            const activeEngine = pb.regimeSelection?.engineId && pb.regimeSelection.engineId !== 'NONE'
                ? pb.regimeSelection.engineId
                : 'TREND_CONTINUATION';
            const candidate = buildScannerCandidate(technical, aria, sentinel, oracle, {
                autopilotEnabled: this.enabledSymbols.has(sym),
                isLiveFeed: this.feedSource === 'DERIV_LIVE' && this.liveCandlesBySymbol.has(sym),
                hasOpenPosition: openPositions.some((p) => p.symbol === sym),
                lastVerdict: dec?.verdict,
                lastConfidence: dec?.confidence,
            });
            return {
                ...candidate,
                activeEngine,
                convictionTier: dec?.plan?.convictionTier,
            };
        }).sort((a, b) => order[b.grade] - order[a.grade] || b.ariaScore - a.ariaScore);
    }
    async evaluateDeskOnCurrentState(allowAutoExecute, forceLlm = false, skipLlm = false) {
        return this.evaluateSymbolDesk(this.activeSymbol, allowAutoExecute, forceLlm, skipLlm);
    }
    computeLookAheadForSymbol(symbol, candles5mOverride, allTechOverride) {
        const allTech = allTechOverride ?? new Map();
        if (!allTechOverride) {
            for (const sym of ALL_SYMBOLS) {
                if (this.feedSource === 'DERIV_LIVE' && !this.liveCandlesBySymbol.has(sym) && sym !== symbol) {
                    continue;
                }
                allTech.set(sym, this.analyzeSymbol(sym).technical);
            }
        }
        const { candles, technical, aria, sentinel, oracle } = this.analyzeSymbol(symbol);
        const playbook = selectBestPlaybook(candles, technical, sentinel);
        const dec = this.decisionsBySymbol.get(symbol);
        const candles5m = candles5mOverride ?? this.live5mCandlesBySymbol.get(symbol);
        const macroSnap = this.macroIntel.getSnapshot();
        const macroLead = this.macroIntel.getMacroLeadForSymbol(symbol);
        const tickDelta = this.macroIntel.getTickDelta(symbol, technical.price, technical.atr14, technical.orderBlocks, candles5m);
        const newsStatus = this.newsShield.evaluateForSymbol(symbol);
        return buildLookAheadSignal({
            symbol,
            candles15m: candles,
            candles5m,
            tech15m: technical,
            aria15m: aria,
            sentinel15m: sentinel,
            oracle15m: oracle,
            playbook15m: playbook,
            plan: dec?.plan ?? null,
            allTechBySymbol: allTech,
            macroLead,
            tickDelta,
            btcOrderFlow: macroSnap.btcOrderFlow,
            newsSurprise: {
                bias: newsStatus.macroSurpriseBias,
                note: newsStatus.macroSurpriseNote,
            },
        });
    }
    computePreFireRadar() {
        const allTech = new Map();
        const activeSyms = ALL_SYMBOLS.filter((s) => this.feedSource !== 'DERIV_LIVE' || this.liveCandlesBySymbol.has(s));
        const pool = activeSyms.length > 0 ? activeSyms : ALL_SYMBOLS;
        for (const sym of pool) {
            allTech.set(sym, this.analyzeSymbol(sym).technical);
        }
        return pool
            .map((sym) => this.computeLookAheadForSymbol(sym, undefined, allTech))
            .sort((a, b) => b.preFire.readyScore - a.preFire.readyScore)
            .slice(0, 6);
    }
    evaluateSymbolDesk(symbol, allowAutoExecute, forceLlm = false, skipLlm = false, candlesOverride, is5mLookAhead = false) {
        // CRITICAL (#6 Finding #5): Unconditional per-symbol async serial queue!
        // Never bypasses mutex when decisionsBySymbol is empty (prevents double-entry)
        // and never silently drops an incoming closed-bar 15m evaluation!
        const prev = this.symbolEvalQueues.get(symbol) ?? Promise.resolve(null);
        const next = prev
            .catch(() => null)
            .then(() => this.runEvaluateSymbolDesk(symbol, allowAutoExecute, forceLlm, skipLlm, candlesOverride, is5mLookAhead));
        this.symbolEvalQueues.set(symbol, next);
        void next.finally(() => {
            if (this.symbolEvalQueues.get(symbol) === next) {
                this.symbolEvalQueues.delete(symbol);
            }
        });
        return next;
    }
    async runEvaluateSymbolDesk(symbol, allowAutoExecute, forceLlm = false, skipLlm = false, candlesOverride, is5mLookAhead = false) {
        this.activeEvaluations.add(symbol);
        try {
            // CRITICAL: Never auto-execute on closed markets in DERIV_LIVE (where candles would fall back to replay data!)
            // Also isolate 15m intraday evaluations from executing while Institutional Quant Core v200 is live.
            const isClosedInLive = this.feedSource === 'DERIV_LIVE' && !candlesOverride && !this.liveCandlesBySymbol.has(symbol);
            const effectiveAutoExecute = allowAutoExecute &&
                !isClosedInLive &&
                !(this.execution.getRiskConfig().quantCoreMode && this.feedSource === 'DERIV_LIVE');
            const { technical, aria, sentinel, oracle } = this.analyzeSymbol(symbol, candlesOverride);
            const candles = candlesOverride ?? this.getActiveCandles(symbol);
            // Gate 5m Look-Ahead boost strictly on pre-boost aria >= 70% & non-NEUTRAL BEFORE selectBestPlaybook (#37 #3)
            // so selectRegimeEngine evaluates 5m Look-Ahead entries cleanly while strictly enforcing AT_POC & [0.12..0.90] E20!
            const canBoost5m = is5mLookAhead && aria.scorePct >= 70 && aria.candidateDirection !== 'NEUTRAL';
            const effectiveAria = canBoost5m
                ? {
                    ...aria,
                    scorePct: Math.min(100, Math.max(aria.scorePct, 80)),
                    passedCount: Math.min(10, Math.max(aria.passedCount, 8)),
                    status: 'CONFIRMED',
                    setupName: `${aria.setupName} (5m Look-Ahead)`,
                }
                : aria;
            const playbook = selectBestPlaybook(candles, technical, sentinel, {
                candles5m: this.live5mCandlesBySymbol.get(symbol),
                aria: effectiveAria,
                oracle,
            });
            const newsStatus = this.newsShield.evaluateForSymbol(symbol);
            const newsSummary = {
                blackoutActive: newsStatus.blackoutActive,
                preNewsDefense: newsStatus.preNewsDefense,
                minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
                nextEventTitle: newsStatus.nextEvent?.title ?? null,
                nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
                summary: newsStatus.summary,
                upcomingEvents: newsStatus.upcomingEvents,
            };
            const candleKey = `${symbol}-${technical.latestCandle.time}-${technical.latestCandle.isClosed}`;
            const prevKey = this.lastAnalysisCandleKeyBySymbol.get(symbol);
            const cortexContext = this.brain.getDeskMemoryContext(symbol, technical.session, this.journal.getEntries());
            // Derive effective direction from active Engine B/C when present so counter-trend Engine B checks its OWN directional lockout (#37 #2)
            const effDir = playbook.regimeSelection?.active &&
                (playbook.regimeSelection.direction === 'BUY' ||
                    playbook.regimeSelection.direction === 'SELL')
                ? playbook.regimeSelection.direction
                : effectiveAria.candidateDirection;
            const activeLock = effDir === 'BUY' || effDir === 'SELL'
                ? this.brain.getActiveDirectionalLock(symbol, effDir)
                : null;
            const symbolPolicy = this.brain.getSymbolPolicy(symbol, this.journal.getEntries(), this.execution.getRiskConfig().minAriaScore);
            const marketRegime = this.computeMarketRegime();
            const lookahead = this.computeLookAheadForSymbol(symbol);
            const decision = await this.desk.conveneDesk({
                tech: technical,
                aria: effectiveAria,
                sentinel,
                oracle,
                portfolio: this.execution.getPortfolio(),
                openPositions: this.execution.getPositions(),
                riskConfig: this.execution.getRiskConfig(),
                journal: this.journal,
                cortexContext,
                playbook,
                newsShield: newsSummary,
                activeDirectionalLock: activeLock,
                symbolPolicy,
                marketRegime,
                lookahead,
                allowLlm: !skipLlm && (forceLlm || (this.desk.isGeminiEnabled() && candleKey !== prevKey)),
            });
            const activeGeminiModel = decision.poweredBy === 'GEMINI'
                ? decision.modelUsed || this.desk.getActiveModelName()
                : this.desk.isGeminiEnabled()
                    ? this.desk.getActiveModelName()
                    : 'QUANT_ENGINE';
            this.execution.setGeminiStatus(this.desk.isGeminiEnabled(), this.desk.getModelName(), this.desk.getLastError(), activeGeminiModel);
            this.externalTools.recordGeminiRuntimeObservation({
                configuredModel: this.desk.getModelName(),
                activeModel: activeGeminiModel,
                lastError: this.desk.getLastError(),
            });
            this.lastAnalysisCandleKeyBySymbol.set(symbol, candleKey);
            this.decisionsBySymbol.set(symbol, decision);
            this.recentDecisions.unshift(decision);
            if (this.recentDecisions.length > 30) {
                this.recentDecisions = this.recentDecisions.slice(0, 30);
            }
            const live15Series = this.liveCandlesBySymbol.get(symbol);
            const midBar15mTime = is5mLookAhead && live15Series && live15Series.length > 0
                ? live15Series[live15Series.length - 1].time
                : undefined;
            const mode = this.execution.getPortfolio().executionMode;
            if (effectiveAutoExecute &&
                (decision.verdict === 'EXECUTE' || decision.verdict === 'SET_LIMIT') &&
                decision.plan &&
                decision.firewallResult?.approved) {
                if (mode === 'AUTOPILOT') {
                    if (decision.plan.entryType === 'LIMIT') {
                        const ord = this.execution.placeLimitOrder({
                            plan: decision.plan,
                            decision,
                            ariaScore: aria.scorePct,
                            session: technical.session,
                            oracleAgreed: oracle.agreesWithAria,
                            candleTime: technical.latestCandle.time,
                        });
                        this.pushActivity(symbol, 'EXECUTED', `SNIPER PULLBACK LIMIT SET ${ord.direction} ${symbol} @ ${ord.limitPrice}`, `Waiting for pullback to E20/OB/FVG (${playbook.fractal.alignedCount}/4 TF) · Expires in ${ord.expiresInBars} bars · SL ${ord.stopLoss} · TP2 ${ord.takeProfit2}`);
                        this.maybeAutoFocusBestVenue(false, symbol);
                    }
                    else {
                        const executed = await this.dispatchPlanExecution({
                            plan: decision.plan,
                            decision,
                            ariaScore: aria.scorePct,
                            session: technical.session,
                            oracleAgreed: oracle.agreesWithAria,
                            candleTime: technical.latestCandle.time,
                            openedMidBar15mTime: midBar15mTime,
                            sourceLabel: 'AUTOPILOT',
                            playbookLabel: `${playbook.name} (${playbook.fractal.alignedCount}/4 TF)`,
                        });
                        if (executed) {
                            this.maybeAutoFocusBestVenue(false, symbol);
                        }
                    }
                }
                else if (mode === 'COPILOT') {
                    const filtered = this.pendingApprovals.filter((p) => p.symbol !== symbol);
                    this.pendingApprovals = [decision, ...filtered].slice(0, 6);
                    this.pushActivity(symbol, 'COPILOT_PROPOSAL', `Co-Pilot Proposal: ${decision.plan.direction} ${symbol} @ ${decision.plan.entryPrice}`, `10/10 Firewall PASS · Awaiting 1-click approval (${decision.confidence}% conviction).`);
                }
                else if (mode === 'SHADOW') {
                    this.journal.addEntry({
                        id: `jrn-shadow-${Date.now()}-${symbol}`,
                        timestamp: technical.latestCandle.time,
                        symbol,
                        action: 'SKIPPED',
                        direction: decision.plan.direction,
                        setupName: decision.plan.setupName,
                        session: technical.session,
                        ariaScore: aria.scorePct,
                        oracleAgreed: oracle.agreesWithAria,
                        sentinelRegime: sentinel.regime,
                        entryPrice: decision.plan.entryPrice,
                        stopLoss: decision.plan.stopLoss,
                        takeProfit: decision.plan.takeProfit2,
                        outcome: 'MISSED',
                        notes: `SHADOW MODE: ${symbol} approved by Desk & Firewall (${decision.confidence}%) — archived without execution.`,
                        lessons: ['Multi-symbol shadow dry-run signal logged for validation.'],
                    });
                    this.pushActivity(symbol, 'DESK_VERDICT', `SHADOW Signal: ${decision.plan.direction} ${symbol} @ ${decision.plan.entryPrice}`, `Logged to Journal (${decision.confidence}% conviction, 1:${decision.plan.riskReward2} R:R).`);
                }
            }
            else if (effectiveAutoExecute &&
                aria.scorePct >= 65 &&
                decision.firewallResult &&
                !decision.firewallResult.approved) {
                if (decision.firewallResult.blockedBy.includes('Closed Confirmation Candle Lock')) {
                    this.journal.addEntry({
                        id: `jrn-guard-${Date.now()}-${symbol}`,
                        timestamp: technical.latestCandle.time,
                        symbol,
                        action: 'REJECTED_BY_FIREWALL',
                        direction: aria.candidateDirection,
                        setupName: aria.setupName,
                        session: technical.session,
                        ariaScore: aria.scorePct,
                        oracleAgreed: oracle.agreesWithAria,
                        sentinelRegime: sentinel.regime,
                        entryPrice: decision.plan?.entryPrice,
                        stopLoss: decision.plan?.stopLoss,
                        takeProfit: decision.plan?.takeProfit2,
                        outcome: 'AVOIDED',
                        notes: `Firewall blocked ${symbol}: ${decision.firewallResult.blockedBy.join(', ')}.`,
                        lessons: ['Automated discipline prevented chasing an unconfirmed setup.'],
                    });
                }
                this.pushActivity(symbol, 'FIREWALL_BLOCK', `${symbol} Guarded (${aria.scorePct}% ARIA · ${decision.verdict})`, `Blocked by: ${decision.firewallResult.blockedBy.slice(0, 2).join(', ')}`);
            }
            this.scheduleBroadcast();
            return decision;
        }
        finally {
            this.activeEvaluations.delete(symbol);
        }
    }
    async dispatchPlanExecution(params) {
        const activeAcc = this.execution.getActiveAccount();
        const isCtrader = Boolean(activeAcc && activeAcc.kind !== 'paper');
        if (isCtrader) {
            if (!activeAcc?.brokerAuthorized) {
                this.pushActivity(params.plan.symbol, 'FIREWALL_BLOCK', `cTrader Bridge Not Armed (${params.plan.symbol})`, 'Open Accts → Arm APEX on your connected cTrader Demo/Live account first.');
                return false;
            }
            if (!this.ctrader.isSymbolSupported(params.plan.symbol)) {
                this.pushActivity(params.plan.symbol, 'SCAN', `Skipped ${params.plan.symbol} on cTrader`, `${params.plan.symbol} is a Deriv-only synthetic index; cTrader trades XAU/USD, EUR/USD, GBP/USD, USD/JPY, BTC/USD & US100.`);
                return false;
            }
            const fill = await this.ctrader.placeOrder({
                symbol: params.plan.symbol,
                direction: params.plan.direction,
                lots: params.plan.lotSize,
                sl: params.plan.stopLoss,
                tp: params.plan.takeProfit2,
                live: activeAcc.kind === 'ctrader_live',
                maxLots: activeAcc.maxLots ?? 0.5,
                decisionId: params.decision.id,
                tf: params.plan.strategyEngine === 'QUANT_IBS' ||
                    params.plan.strategyEngine === 'QUANT_CTA'
                    ? '1D'
                    : '15m',
            });
            if (!fill.filled || !fill.brokerPositionId) {
                this.pushActivity(params.plan.symbol, 'FIREWALL_BLOCK', `cTrader Order Rejected (${params.plan.direction} ${params.plan.symbol})`, fill.reason || 'Broker did not fill the order.');
                this.broadcastUpdate();
                return false;
            }
            const pos = this.execution.executeApprovedPlan({
                plan: params.plan,
                decision: params.decision,
                ariaScore: params.ariaScore,
                session: params.session,
                oracleAgreed: params.oracleAgreed,
                candleTime: params.candleTime,
                entryDailyBarEpoch: params.entryDailyBarEpoch,
                openedMidBar15mTime: params.openedMidBar15mTime,
                brokerFill: {
                    brokerPositionId: fill.brokerPositionId,
                    entryPrice: fill.entryPrice,
                    stopLoss: fill.stopLoss,
                    takeProfit: fill.takeProfit,
                    lots: fill.lots,
                    live: fill.live,
                    accountNumber: activeAcc.ctraderAccountNumber,
                },
            });
            this.pendingApprovals = this.pendingApprovals.filter((p) => p.symbol !== params.plan.symbol);
            this.persistRuntimeState();
            this.pushActivity(params.plan.symbol, 'EXECUTED', `CTRADER ${fill.live ? 'LIVE' : 'DEMO'} FILL #${fill.brokerPositionId}: ${pos.direction} ${params.plan.symbol} @ ${pos.entryPrice} (${pos.lotSize} lots)`, `${params.sourceLabel} · ${params.playbookLabel} · SL ${pos.stopLoss} · TP2 ${pos.takeProfit2}`);
            void this.externalTools.dispatchAlert({
                type: 'APEX_ENTRY',
                symbol: params.plan.symbol,
                direction: pos.direction,
                convictionTier: params.plan.convictionTier,
                riskPct: params.plan.convictionRiskPct,
                entryPrice: pos.entryPrice,
                stopLoss: pos.stopLoss,
                takeProfit1: pos.takeProfit1,
                takeProfit2: pos.takeProfit2,
                riskReward: params.plan.riskReward2,
                pillarsSummary: params.plan.convictionPillars?.join(' · '),
            });
            this.broadcastUpdate();
            return true;
        }
        // Local Paper Ledger execution
        const pos = this.execution.executeApprovedPlan({
            plan: params.plan,
            decision: params.decision,
            ariaScore: params.ariaScore,
            session: params.session,
            oracleAgreed: params.oracleAgreed,
            candleTime: params.candleTime,
            entryDailyBarEpoch: params.entryDailyBarEpoch,
            openedMidBar15mTime: params.openedMidBar15mTime,
        });
        this.pendingApprovals = this.pendingApprovals.filter((p) => p.symbol !== params.plan.symbol);
        this.persistRuntimeState();
        this.pushActivity(params.plan.symbol, 'EXECUTED', `${params.sourceLabel} ${pos.direction} ${params.plan.symbol} @ ${pos.entryPrice} (${pos.lotSize} lots)`, `${params.playbookLabel} · ARIA ${params.ariaScore}% · SL ${pos.stopLoss} · TP2 ${pos.takeProfit2}`);
        void this.externalTools.dispatchAlert({
            type: 'APEX_ENTRY',
            symbol: params.plan.symbol,
            direction: pos.direction,
            convictionTier: params.plan.convictionTier,
            riskPct: params.plan.convictionRiskPct,
            entryPrice: pos.entryPrice,
            stopLoss: pos.stopLoss,
            takeProfit1: pos.takeProfit1,
            takeProfit2: pos.takeProfit2,
            riskReward: params.plan.riskReward2,
            pillarsSummary: params.plan.convictionPillars?.join(' · '),
        });
        this.broadcastUpdate();
        return true;
    }
    async flushBrokerSyncActions() {
        if (this.flushingBrokerActions)
            return;
        this.flushingBrokerActions = true;
        try {
            const actions = this.execution.drainBrokerActions();
            for (const act of actions) {
                if (act.kind === 'AMEND_SL' && act.sl !== undefined) {
                    const res = await this.ctrader.amendStopLoss({
                        brokerPositionId: act.brokerPositionId,
                        sl: act.sl,
                        tp: act.tp,
                        actionId: act.actionId,
                    });
                    if (res.ok) {
                        this.execution.confirmBrokerSlSynced(act.positionId, act.sl);
                    }
                    else {
                        this.execution.clearPendingBrokerSlSync(act.positionId);
                    }
                    this.pushActivity(act.symbol, res.ok ? 'SCAN' : 'FIREWALL_BLOCK', res.ok ? `cTrader SL Synced #${act.brokerPositionId} → ${act.sl}` : `cTrader SL Amend Failed #${act.brokerPositionId}`, res.ok ? act.reason : (res.reason || 'Broker rejected SL update'));
                }
                else if (act.kind === 'PARTIAL_CLOSE') {
                    const res = await this.ctrader.closePosition({
                        brokerPositionId: act.brokerPositionId,
                        fraction: act.fraction ?? 0.5,
                        actionId: act.actionId,
                    });
                    this.pushActivity(act.symbol, res.ok ? 'EXECUTED' : 'FIREWALL_BLOCK', res.ok ? `cTrader TP1 50% Partial Banked #${act.brokerPositionId}` : `cTrader Partial Close Warning #${act.brokerPositionId}`, res.ok ? act.reason : (res.reason || 'Broker rejected partial close'));
                }
                else if (act.kind === 'FULL_CLOSE') {
                    const res = await this.ctrader.closePosition({
                        brokerPositionId: act.brokerPositionId,
                        actionId: act.actionId,
                    });
                    if (!res.ok) {
                        this.execution.clearClosingPosition(act.positionId);
                    }
                    this.pushActivity(act.symbol, res.ok ? 'TRADE_CLOSED' : 'FIREWALL_BLOCK', res.ok ? `cTrader Position Closed #${act.brokerPositionId}` : `cTrader Close Warning #${act.brokerPositionId}`, res.ok ? act.reason : (res.reason || 'Broker rejected close'));
                }
            }
            if (actions.length > 0)
                this.broadcastUpdate();
        }
        finally {
            this.flushingBrokerActions = false;
        }
    }
    linkCtraderAccount(params) {
        const acc = this.execution.linkCtraderAccount(params);
        this.decisionsBySymbol.clear();
        this.lastAnalysisCandleKeyBySymbol.clear();
        this.startCtraderReconcileLoop();
        this.pushActivity(this.activeSymbol, 'FEED', `CTRADER ${params.live ? 'LIVE' : 'DEMO'} ARMED → #${params.accountNumber} (${acc.rights.executionMode})`, `${params.brokerName} · Equity $${acc.equity.toFixed(2)} ${params.currency} · Max Lots ${params.maxLots} · Real broker dispatch active!`);
        this.broadcastUpdate();
    }
    revokeCtraderAccounts() {
        this.stopCtraderReconcileLoop();
        this.execution.revokeCtraderAccounts();
        this.decisionsBySymbol.clear();
        this.lastAnalysisCandleKeyBySymbol.clear();
        this.pushActivity(this.activeSymbol, 'FIREWALL_BLOCK', 'cTrader Broker Execution REVOKED', 'cTrader accounts returned to Read-Only SHADOW mode.');
        this.broadcastUpdate();
    }
    startCtraderReconcileLoop() {
        this.stopCtraderReconcileLoop();
        this.reconcileTimer = setInterval(() => {
            void this.reconcileCtraderNow();
        }, 15_000);
    }
    stopCtraderReconcileLoop() {
        if (this.reconcileTimer) {
            clearInterval(this.reconcileTimer);
            this.reconcileTimer = null;
        }
    }
    async reconcileCtraderNow() {
        const activeAcc = this.execution.getActiveAccount();
        if (!activeAcc || activeAcc.kind === 'paper' || !activeAcc.brokerAuthorized)
            return;
        const state = await this.ctrader.fetchBrokerState();
        if (!state.ok) {
            this.execution.reconcileBrokerState({ error: state.error });
            return;
        }
        const closed = this.execution.reconcileBrokerState({
            balance: state.balance,
            equity: state.equity,
            live: state.live,
            positions: state.positions,
        });
        for (const ct of closed) {
            this.brain.learnFromClosedTrade(ct, this.journal.getEntries());
            this.pushActivity(ct.symbol, 'TRADE_CLOSED', `cTrader Settled ${ct.symbol} ${ct.outcome} (${(ct.pnlDollars ?? 0) >= 0 ? '+' : ''}$${(ct.pnlDollars ?? 0).toFixed(2)}) · Brain Learned`, ct.notes);
            this.runAutoOptimizeIfEnabled();
        }
        this.broadcastUpdate();
    }
    async approvePendingCoPilot(decisionId) {
        const idx = decisionId
            ? this.pendingApprovals.findIndex((p) => p.id === decisionId)
            : 0;
        const target = idx >= 0 ? this.pendingApprovals[idx] : undefined;
        if (!target || !target.plan || !target.firewallResult?.approved) {
            return false;
        }
        if (this.approvingDecisionIds.has(target.id)) {
            return false;
        }
        this.approvingDecisionIds.add(target.id);
        try {
            // CRITICAL (#6 Finding #5): Re-verify live Risk Firewall before executing Co-Pilot approval!
            const { candles, technical, aria, sentinel, oracle } = this.analyzeSymbol(target.symbol);
            const playbook = selectBestPlaybook(candles, technical, sentinel, {
                candles5m: this.live5mCandlesBySymbol.get(target.symbol),
                aria,
                oracle,
            });
            const newsStatus = this.newsShield.evaluateForSymbol(target.symbol);
            const activeLock = this.brain.getActiveDirectionalLock(target.symbol, target.plan.direction);
            const symbolPolicy = this.brain.getSymbolPolicy(target.symbol, this.journal.getEntries(), this.execution.getRiskConfig().minAriaScore);
            const liveFirewall = evaluateRiskFirewall(target.plan, technical, aria, sentinel, oracle, this.execution.getPortfolio(), this.execution.getPositions(), this.execution.getRiskConfig(), {
                blackoutActive: newsStatus.blackoutActive,
                preNewsDefense: newsStatus.preNewsDefense,
                minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
                nextEventTitle: newsStatus.nextEvent?.title ?? null,
                nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
                summary: newsStatus.summary,
                upcomingEvents: newsStatus.upcomingEvents,
            }, activeLock, symbolPolicy, playbook, this.computeMarketRegime());
            if (!liveFirewall.approved) {
                this.pendingApprovals = this.pendingApprovals.filter((p) => p.id !== target.id);
                this.pushActivity(target.symbol, 'FIREWALL_BLOCK', `Co-Pilot Approval Blocked on Live Firewall Re-Check (${target.symbol})`, `Blocked by: ${liveFirewall.blockedBy.join(', ')}`);
                this.broadcastUpdate();
                return false;
            }
            const ok = await this.dispatchPlanExecution({
                plan: target.plan,
                decision: target,
                ariaScore: aria.scorePct,
                session: technical.session,
                oracleAgreed: oracle.agreesWithAria,
                candleTime: technical.latestCandle.time,
                sourceLabel: 'CO-PILOT APPROVED',
                playbookLabel: target.plan.setupName,
            });
            if (ok) {
                this.pendingApprovals = this.pendingApprovals.filter((p) => p.id !== target.id);
                this.broadcastUpdate();
            }
            return ok;
        }
        finally {
            this.approvingDecisionIds.delete(target.id);
        }
    }
    rejectPendingCoPilot(decisionId) {
        const idx = decisionId
            ? this.pendingApprovals.findIndex((p) => p.id === decisionId)
            : 0;
        const target = idx >= 0 ? this.pendingApprovals[idx] : undefined;
        if (target && target.plan) {
            const { technical, aria, sentinel, oracle } = this.analyzeSymbol(target.symbol);
            this.journal.addEntry({
                id: `jrn-rej-${Date.now()}`,
                timestamp: technical.latestCandle.time,
                symbol: target.symbol,
                action: 'SKIPPED',
                direction: target.plan.direction,
                setupName: target.plan.setupName,
                session: technical.session,
                ariaScore: aria.scorePct,
                oracleAgreed: oracle.agreesWithAria,
                sentinelRegime: sentinel.regime,
                entryPrice: target.plan.entryPrice,
                outcome: 'AVOIDED',
                notes: `Operator manually declined Co-Pilot ${target.symbol} trade proposal.`,
                lessons: ['Human-in-the-loop override logged.'],
            });
            this.pendingApprovals.splice(idx, 1);
        }
        this.broadcastUpdate();
    }
    cancelLimitOrder(orderId) {
        this.execution.cancelLimitOrder(orderId);
        this.broadcastUpdate();
    }
    setManualNewsBlackout(active, minutes = 30) {
        if (active) {
            this.newsShield.triggerManualBlackout(minutes);
            this.pushActivity(this.activeSymbol, 'FIREWALL_BLOCK', `MANUAL NEWS BLACKOUT ARMED (${minutes}m)`, 'All new entries paused for macro event defense.');
        }
        else {
            this.newsShield.clearManualBlackout();
            this.pushActivity(this.activeSymbol, 'SCAN', 'Manual News Blackout Cleared', 'News rails restored.');
        }
        this.broadcastUpdate();
    }
    selectManagedAccount(accountId) {
        const ok = this.execution.selectAccount(accountId);
        if (ok) {
            this.decisionsBySymbol.clear();
            this.lastAnalysisCandleKeyBySymbol.clear();
            const p = this.execution.getPortfolio();
            this.pushActivity(this.activeSymbol, 'SCAN', `Switched Managed Account → ${p.activeAccountLabel} (${p.managementAuthorized ? 'AUTHORIZED' : 'READ-ONLY'})`, `Equity $${p.equity.toFixed(2)} · Mode ${p.executionMode} · Daily Limit -$${p.dailyLossLimit.toFixed(2)}`);
            this.broadcastUpdate();
        }
        return ok;
    }
    updateManagedAccountRights(accountId, patch) {
        const updated = this.execution.updateAccountRights(accountId, patch);
        if (updated) {
            this.decisionsBySymbol.clear();
            this.lastAnalysisCandleKeyBySymbol.clear();
            this.pushActivity(this.activeSymbol, 'SCAN', `Updated Rights for ${updated.label}: ${updated.rights.managementAuthorized ? 'MANAGED BY APEX' : 'READ-ONLY'}`, `Mode ${updated.rights.executionMode} · Max Loss -$${updated.rights.maxDailyLossDollars} · Risk ${updated.rights.riskPerTradePct}%`);
            this.broadcastUpdate();
        }
    }
    syncAccountFromProTrader(params) {
        const prevBal = this.execution.getAccounts().find((a) => a.id === (params.kind === 'ctrader_live' ? 'ctrader-live' : params.kind === 'ctrader_demo' ? 'ctrader-demo' : 'paper-primary'))?.balance ?? 0;
        let effectiveBalance = params.balance;
        if (params.kind === 'paper' &&
            typeof params.balance === 'number' &&
            Number.isFinite(params.balance) &&
            params.balance > 0) {
            const closedPaperTrades = this.journal
                .getEntries()
                .filter((e) => !e.id.startsWith('jrn-seed-') &&
                !e.id.startsWith('jrn-ct-') &&
                (e.accountId === undefined || e.accountId === 'paper-primary') &&
                e.action === 'EXECUTED' &&
                (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
            const toApexFillId = (rawId) => {
                const sfx = rawId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-26);
                return sfx ? `apex-${sfx}` : '';
            };
            let unabsorbedPnl = 0;
            if (Array.isArray(params.syncedApexIds)) {
                const seen = new Set(params.syncedApexIds.map((s) => String(s)));
                for (const e of closedPaperTrades) {
                    const fid = toApexFillId(e.id);
                    if (!fid || !seen.has(fid)) {
                        unabsorbedPnl += Number(e.pnlDollars || 0);
                    }
                }
            }
            else if (typeof params.lastApexClosedMs === 'number' &&
                Number.isFinite(params.lastApexClosedMs) &&
                params.lastApexClosedMs > 0) {
                for (const e of closedPaperTrades) {
                    const ts = e.closedAt ?? e.timestamp;
                    const ms = ts > 1e12 ? ts : ts * 1000;
                    if (ms > params.lastApexClosedMs) {
                        unabsorbedPnl += Number(e.pnlDollars || 0);
                    }
                }
            }
            const computed = Number((params.balance + unabsorbedPnl).toFixed(2));
            effectiveBalance = computed > 0 ? computed : Number(params.balance.toFixed(2));
        }
        const acc = this.execution.syncFromProTraderAccount({
            ...params,
            balance: effectiveBalance,
        });
        this.persistRuntimeState();
        const balChanged = Math.abs(acc.balance - prevBal) >= 0.01;
        if (!params.passiveOnly || balChanged) {
            this.pushActivity(this.activeSymbol, 'FEED', `Synced active ProTrader account → ${acc.label}`, `${acc.brokerLabel} · $${acc.balance.toFixed(2)} · ${acc.rights.managementAuthorized ? 'Authorized' : 'Grant Management Rights to auto-trade'}`);
        }
        this.broadcastUpdate();
    }
    getPaperSyncPayload() {
        const accounts = this.execution.getAccounts();
        const paperAcc = accounts.find((a) => a.id === 'paper-primary');
        const portfolio = this.execution.getPortfolio();
        // CRITICAL (#6 Finding #6): Always read paper-primary ledger positions & closed trades directly!
        const openPositions = this.execution
            .getAccountLedgerPositions('paper-primary')
            .filter((p) => !p.brokerPositionId);
        const closedTrades = this.journal
            .getEntries()
            .filter((e) => !e.id.startsWith('jrn-seed-') &&
            !e.id.startsWith('jrn-ct-') &&
            (e.accountId === undefined || e.accountId === 'paper-primary') &&
            e.action === 'EXECUTED' &&
            (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
        return {
            timestamp: Date.now(),
            activeAccountId: portfolio.activeAccountId,
            activeAccountKind: portfolio.activeAccountKind,
            executionMode: portfolio.executionMode,
            startingEquity: this.execution.getRiskConfig().startingEquity,
            balance: paperAcc ? paperAcc.balance : portfolio.balance,
            equity: paperAcc ? paperAcc.equity : portfolio.equity,
            floatingPnl: paperAcc ? paperAcc.floatingPnl : portfolio.floatingPnl,
            todayPnl: paperAcc ? paperAcc.todayPnl : portfolio.todayPnl,
            todayTrades: paperAcc ? paperAcc.todayTrades : portfolio.todayTrades,
            openPositions,
            closedTrades,
        };
    }
    getExternalToolsSnapshot() {
        const status = this.externalTools.getStatusSnapshot();
        const volAdapter = status.adapters.find((a) => a.id === 'market_volume');
        const cgAdapter = status.adapters.find((a) => a.id === 'coinglass');
        const alertAdapter = status.adapters.find((a) => a.id === 'alerts');
        const gem = status.geminiAudit;
        const mapStatus = (s) => {
            if (s === 'ACTIVE')
                return 'ACTIVE';
            if (s === 'FALLBACK_HYPERLIQUID')
                return 'FALLBACK';
            if (s === 'DEGRADED')
                return 'DEGRADED';
            if (s === 'ERROR')
                return 'OFFLINE';
            return 'READY_NEEDS_KEY';
        };
        const geminiAudit = {
            status: !gem.keyPresent
                ? 'UNCONFIGURED'
                : gem.tierClassification === 'PAID_TIER_HEALTHY'
                    ? 'HEALTHY'
                    : gem.tierClassification === 'FALLBACK_ACTIVE'
                        ? 'FALLBACK_LITE'
                        : gem.tierClassification === 'FREE_TIER_LIMITED' || gem.needsBillingUpgrade
                            ? 'QUOTA_LIMITED'
                            : 'HEALTHY',
            configuredModel: gem.configuredModel,
            activeModel: gem.activeModel,
            tierEstimate: gem.freeTierCapDetected
                ? `Free Tier (${gem.freeTierCapDetected})`
                : gem.tierClassification,
            recommendation: gem.actionableRecommendation,
            lastError: gem.lastObservedError,
        };
        const tools = [
            {
                id: 'twelvedata',
                name: 'TwelveData Real Volume & VWAP',
                category: 'MARKET_DATA',
                status: volAdapter?.configured && volAdapter.provider === 'TwelveData'
                    ? mapStatus(volAdapter.status)
                    : 'READY_NEEDS_KEY',
                configured: Boolean(volAdapter?.configured && volAdapter.provider === 'TwelveData'),
                activeSource: volAdapter?.provider,
                detail: volAdapter?.detail ?? 'Plug in TWELVEDATA_API_KEY for live intraday FX/Gold/US100 volume & VWAP.',
                hint: 'TWELVEDATA_API_KEY',
                lastSyncAt: volAdapter?.lastUpdatedAt ?? undefined,
            },
            {
                id: 'polygon',
                name: 'Polygon.io Institutional Quotes',
                category: 'MARKET_DATA',
                status: volAdapter?.configured && volAdapter.provider === 'Polygon.io'
                    ? mapStatus(volAdapter.status)
                    : 'READY_NEEDS_KEY',
                configured: Boolean(volAdapter?.configured && volAdapter.provider === 'Polygon.io'),
                activeSource: volAdapter?.provider,
                detail: volAdapter?.configured && volAdapter.provider === 'Polygon.io'
                    ? volAdapter.detail
                    : 'Optional Polygon.io adapter ready when POLYGON_API_KEY is configured.',
                hint: 'POLYGON_API_KEY',
                lastSyncAt: volAdapter?.lastUpdatedAt ?? undefined,
            },
            {
                id: 'coinglass',
                name: 'Coinglass BTC Liquidation Heatmap',
                category: 'ORDER_FLOW',
                status: mapStatus(cgAdapter?.status),
                configured: Boolean(cgAdapter?.configured),
                activeSource: cgAdapter?.provider ?? 'Hyperliquid Fallback',
                detail: cgAdapter?.detail ?? 'Active on free Hyperliquid liquidation clusters.',
                hint: 'COINGLASS_API_KEY',
                lastSyncAt: cgAdapter?.lastUpdatedAt ?? undefined,
            },
            {
                id: 'telegram',
                name: 'Telegram & ProTrader Live Alerts',
                category: 'ALERTS',
                status: mapStatus(alertAdapter?.status),
                configured: Boolean(alertAdapter?.configured),
                activeSource: alertAdapter?.provider,
                detail: alertAdapter?.detail ?? 'Add TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID for live alerts.',
                hint: 'TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID',
                lastSyncAt: alertAdapter?.lastUpdatedAt ?? undefined,
            },
            {
                id: 'gemini',
                name: 'Gemini Multi-Agent AI Desk',
                category: 'AI_ENGINE',
                status: mapStatus(gem.status),
                configured: gem.keyPresent,
                activeSource: `${gem.configuredModel} → ${gem.activeModel}`,
                detail: gem.summary,
                hint: 'GEMINI_API_KEY',
                lastSyncAt: gem.timestamp,
            },
        ];
        return {
            tools,
            geminiAudit,
            coinglassSummary: cgAdapter?.detail ?? null,
            realVolumeSource: volAdapter?.configured ? volAdapter.provider : 'Deriv Native Tick-Volume',
            telegramEnabled: Boolean(alertAdapter?.configured),
            updatedAt: status.timestamp,
        };
    }
    getSnapshot() {
        const { candles, technical, aria, sentinel, oracle } = this.analyzeSymbol(this.activeSymbol);
        const latestDecision = this.decisionsBySymbol.get(this.activeSymbol) ?? this.recentDecisions[0] ?? null;
        const candles5m = this.live5mCandlesBySymbol.get(this.activeSymbol);
        const playbook = selectBestPlaybook(candles, technical, sentinel, {
            candles5m,
            aria,
            oracle,
        });
        const newsStatus = this.newsShield.evaluateForSymbol(this.activeSymbol);
        const portfolio = this.execution.getPortfolio();
        const riskConfig = this.execution.getRiskConfig();
        const positions = this.execution.getPositions();
        const clusterExposure = computeClusterExposure(positions, portfolio.equity, riskConfig.maxClusterRiskPct || 1.35);
        const marketRegime = this.computeMarketRegime();
        const preFireRadar = this.computePreFireRadar();
        const lookahead = preFireRadar.find((l) => l.symbol === this.activeSymbol) ??
            this.computeLookAheadForSymbol(this.activeSymbol);
        const macroSnap = this.macroIntel.getSnapshot();
        const macroLead = this.macroIntel.getMacroLeadForSymbol(this.activeSymbol);
        // Attach VWAP / Volume Profile cleanly onto technical & top-level snapshot (#7 parity)
        const vwapProfile = playbook.vwapProfile;
        const enrichedTechnical = vwapProfile
            ? { ...technical, vwapProfile }
            : technical;
        // Multi-Regime Strategy Engine state (#7 parity)
        const reg = playbook.regimeSelection;
        const activeEngineId = reg?.engineId && reg.engineId !== 'NONE'
            ? reg.engineId
            : playbook.id === 'LIQUIDITY_SWEEP_RECLAIM'
                ? 'SWEEP_RECLAIM'
                : playbook.id === 'VOLATILITY_SQUEEZE_IGNITION'
                    ? 'SQUEEZE_IGNITION'
                    : 'TREND_CONTINUATION';
        const strategyEngine = {
            activeEngine: activeEngineId,
            label: activeEngineId === 'SWEEP_RECLAIM'
                ? 'Sweep & Reclaim (Engine B)'
                : activeEngineId === 'SQUEEZE_IGNITION'
                    ? 'Squeeze Ignition (Engine C)'
                    : 'Trend Continuation (Engine A)',
            direction: reg?.direction ?? aria.candidateDirection,
            confidence: reg?.confidence ?? playbook.score,
            vwapConfluence: vwapProfile?.summary,
            rationale: reg?.rationale ?? playbook.rationale,
            sweepReclaim: reg?.sweepSignal,
            squeezeIgnition: reg?.squeezeSignal,
        };
        // Dynamic Conviction Sizing state (#7 + #8 parity)
        const symbolPolicy = this.brain.getSymbolPolicy(this.activeSymbol, this.journal.getEntries(), riskConfig.minAriaScore);
        const convDir = aria.candidateDirection === 'SELL' ? 'SELL' : 'BUY';
        const conv = computeConvictionSizing({
            symbol: this.activeSymbol,
            direction: convDir,
            ariaScore: aria.scorePct,
            portfolio,
            riskConfig,
            playbook,
            lookahead,
            tickDelta: lookahead.tickDelta ?? null,
            macroBias: macroLead?.bias,
            orderFlowBias: lookahead.orderFlow?.active ? lookahead.orderFlow.bias : undefined,
            newsSurpriseBias: newsStatus.macroSurpriseBias,
            newsSurpriseActive: Boolean(newsStatus.macroSurpriseBias && newsStatus.macroSurpriseBias !== 'NEUTRAL'),
            symbolPolicy,
            recentConsecutiveLosses: countRecentConsecutiveLosses(this.journal.getEntries()),
            openPositions: positions,
            vwapAligned: Boolean(vwapProfile && vwapProfile.pricePosition !== 'AT_POC'),
            regimeEngineConfirmed: Boolean(reg?.active),
            strategyEngine: activeEngineId,
        });
        const convictionSizing = {
            tier: conv.tier,
            label: conv.badge,
            riskPct: conv.riskPct,
            multiplier: conv.multiplier,
            score: conv.convictionScore,
            pillarsMatched: conv.pillars.filter((p) => p.aligned).map((p) => p.label),
            throttled: conv.throttled,
            throttleReason: conv.throttleReasons[0] ?? null,
            summary: conv.summary,
        };
        // Winner-Only House-Money Pyramid status (#7 + #8 parity)
        const activeBasePos = positions.find((p) => p.symbol === this.activeSymbol && p.status === 'OPEN' && !p.isPyramidLeg);
        const pyrEval = activeBasePos
            ? evaluateWinnerPyramidOpportunity({
                symbol: this.activeSymbol,
                direction: activeBasePos.direction,
                position: activeBasePos,
                currentPrice: technical.price,
                existingPyramidLegs: activeBasePos.pyramidLegs ?? 0,
                portfolio,
                riskConfig,
                lookahead,
                tech: technical,
            })
            : null;
        const pyramidStatus = activeBasePos && pyrEval
            ? {
                eligible: pyrEval.approved,
                symbol: this.activeSymbol,
                activeLegs: activeBasePos.pyramidLegs ?? 0,
                maxLegs: 1,
                scaleInMultiplier: 0.5,
                riskFreeLocked: pyrEval.houseMoneyLockedR >= 0,
                unrealizedR: pyrEval.unrealizedR,
                statusLabel: pyrEval.approved
                    ? 'HOUSE-MONEY PYRAMID READY (0.50x)'
                    : pyrEval.houseMoneyLockedR >= 0
                        ? `BE LOCKED (+${pyrEval.unrealizedR.toFixed(2)}R) · AWAITING +1.15R / 5M BOS`
                        : 'ZERO AVG DOWN · AWAITING BE LOCK',
                reason: pyrEval.rationale,
            }
            : {
                eligible: false,
                symbol: this.activeSymbol,
                activeLegs: 0,
                maxLegs: 1,
                scaleInMultiplier: 0.5,
                riskFreeLocked: false,
                unrealizedR: 0,
                statusLabel: 'STANDBY · WINNER-ONLY PYRAMID GUARD',
                reason: 'Scale-in activates ONLY after an open winner locks risk-free at Breakeven and reaches ≥ +1.15R.',
            };
        // External Tools + Gemini Quota Audit (#7 + #8 parity)
        const externalTools = this.getExternalToolsSnapshot();
        // AGI Mind Stream executive summary (#7 parity)
        const blockedReason = latestDecision?.firewallResult && !latestDecision.firewallResult.approved
            ? latestDecision.firewallResult.blockedBy.join(' · ')
            : null;
        const agiStance = portfolio.killSwitchEngaged
            ? 'DEFENSIVE_GUARD'
            : activeBasePos
                ? 'IN_POSITION'
                : lookahead.preFire.status === 'FIRING_5M_LOOKAHEAD' ||
                    latestDecision?.verdict === 'EXECUTE'
                    ? 'READY_TO_FIRE'
                    : aria.scorePct >= 70 || lookahead.preFire.readyScore >= 65
                        ? 'STALKING'
                        : 'SCANNING';
        const recentDecisionsNarrative = this.recentDecisions
            .slice(0, 6)
            .map((d) => ({
            id: d.id,
            timestamp: d.timestamp,
            symbol: d.symbol,
            kind: d.verdict === 'EXECUTE'
                ? 'FIRED'
                : d.firewallResult && !d.firewallResult.approved
                    ? 'GUARDED'
                    : d.verdict === 'WAIT_CONFIRMATION'
                        ? 'STALKING'
                        : 'GUARDED',
            headline: `${d.symbol} · ${d.verdict} (${d.confidence}%)`,
            reasoning: d.summary,
            engine: d.plan?.strategyEngine ?? 'TREND_CONTINUATION',
            convictionTier: d.plan?.convictionTier,
        }));
        const agiMind = {
            stance: agiStance,
            stalkingSummary: activeBasePos
                ? `Managing live ${activeBasePos.direction} ${this.activeSymbol} (${activeBasePos.rMultiple >= 0 ? '+' : ''}${activeBasePos.rMultiple}R · SL ${activeBasePos.stopLoss}) under ${strategyEngine.label}.`
                : `${strategyEngine.label} tracking ${this.activeSymbol} (${aria.scorePct}% ARIA · ${conv.badge} ${conv.riskPct.toFixed(2)}% · ${vwapProfile?.pricePosition ?? 'VALUE'}).`,
            nextSingleTrigger: lookahead.preFire.triggerCondition ||
                (aria.candidateDirection !== 'NEUTRAL'
                    ? `Closed 15m/5m ${aria.candidateDirection} displacement with ≥${riskConfig.minAriaScore}% ARIA.`
                    : `Waiting for HTF/LTF structure alignment on ${this.activeSymbol}.`),
            triggerPrice: lookahead.preFire.triggerPrice,
            guardReason: portfolio.killSwitchEngaged
                ? portfolio.killSwitchReason
                : blockedReason,
            recentDecisionsNarrative,
        };
        return {
            timestamp: Date.now(),
            activeSymbol: this.activeSymbol,
            activeScenario: this.activeScenario,
            replayPlaying: this.replayPlaying,
            replaySpeed: this.replaySpeed,
            replayProgress: {
                current: this.replayCursor,
                total: Math.max(1, this.scenarioCandles.length - 1),
            },
            autopilotAllSymbols: this.autopilotAllSymbols,
            enabledSymbols: Array.from(this.enabledSymbols),
            liveSymbols: Array.from(this.liveCandlesBySymbol.keys()),
            marketRegime,
            portfolio,
            accounts: this.execution.getAccounts(),
            riskConfig,
            candles: candles.slice(-110),
            technical: enrichedTechnical,
            playbook,
            strategyEngine,
            quantCore: this.computeQuantCoreSnapshot(),
            vwapProfile,
            convictionSizing,
            pyramidStatus,
            externalTools,
            agiMind,
            lookahead,
            preFireRadar,
            macroIntel: macroSnap,
            newsShield: {
                blackoutActive: newsStatus.blackoutActive,
                preNewsDefense: newsStatus.preNewsDefense,
                minutesToNextHighImpact: newsStatus.minutesToNextHighImpact,
                nextEventTitle: newsStatus.nextEvent?.title ?? null,
                nextEventCurrency: newsStatus.nextEvent?.currency ?? null,
                summary: newsStatus.summary,
                liveSources: newsStatus.liveSources,
                lastLiveSyncAt: newsStatus.lastLiveSyncAt,
                recentSurprises: newsStatus.recentSurprises,
                macroSurpriseBias: newsStatus.macroSurpriseBias,
                macroSurpriseNote: newsStatus.macroSurpriseNote,
                upcomingEvents: newsStatus.upcomingEvents,
            },
            clusterExposure,
            aria,
            sentinel,
            oracle,
            scanner: this.scanAllMarkets(),
            latestDecision,
            pendingApproval: this.pendingApprovals[0] ?? null,
            pendingApprovals: this.pendingApprovals,
            pendingOrders: this.execution.getPendingOrders(),
            recentDecisions: this.recentDecisions.slice(0, 15),
            activityFeed: this.activityFeed.slice(0, 50),
            positions,
            journal: this.journal.getEntries().slice(0, 40),
            analytics: this.journal.computeAnalytics(),
            brain: this.brain.computeBrainState(this.journal.getEntries(), riskConfig.autoOptimizeEnabled),
            brainChat: this.brain.getChatHistory(),
            scenarios: SCENARIO_PRESETS,
        };
    }
    pushActivity(symbol, type, headline, detail) {
        this.activityFeed.unshift({
            id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: Date.now(),
            symbol,
            type,
            headline,
            detail,
        });
        if (this.activityFeed.length > 60) {
            this.activityFeed = this.activityFeed.slice(0, 60);
        }
    }
    scheduleBroadcast() {
        if (this.broadcastTimer)
            return;
        this.broadcastTimer = setTimeout(() => {
            this.broadcastTimer = null;
            this.broadcastUpdate();
        }, 220);
    }
    broadcastUpdate() {
        if (this.broadcastTimer) {
            clearTimeout(this.broadcastTimer);
            this.broadcastTimer = null;
        }
        // CRITICAL (#6 Finding #7): Never run heavy getSnapshot() when zero listeners/clients are connected!
        if (this.listenerCount('update') > 0) {
            this.emit('update');
        }
        if (this.listenerCount('snapshot') > 0) {
            this.emit('snapshot', this.getSnapshot());
        }
    }
    getEnvFilePath() {
        const dir = path.dirname(fileURLToPath(import.meta.url));
        return path.resolve(dir, '../../../.env.local');
    }
    loadLocalEnv() {
        const out = {};
        try {
            const p = this.getEnvFilePath();
            if (!fs.existsSync(p))
                return out;
            const lines = fs.readFileSync(p, 'utf8').split('\n');
            for (const line of lines) {
                const idx = line.indexOf('=');
                if (idx > 0) {
                    const k = line.slice(0, idx).trim();
                    const v = line.slice(idx + 1).trim();
                    if (k)
                        out[k] = v;
                }
            }
        }
        catch {
            // ignore
        }
        return out;
    }
    saveLocalEnv(data) {
        try {
            const p = this.getEnvFilePath();
            const content = Object.entries(data)
                .filter(([, v]) => v.length > 0)
                .map(([k, v]) => `${k}=${v}`)
                .join('\n');
            fs.writeFileSync(p, content + '\n', { mode: 0o600 });
        }
        catch {
            // ignore
        }
    }
}
//# sourceMappingURL=apexCoordinator.js.map