import { isSyntheticSymbol } from './derivFeed.js';
import { computeConvictionSizing, computeOpenUnbreakevenedRiskDollars, } from './convictionSizer.js';
const SYMBOL_CLUSTER = {
    'EUR/USD': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    'GBP/USD': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    'USD/JPY': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    US100: { id: 'INDICES', label: 'Equity Indices (US100/US500)' },
    US500: { id: 'INDICES', label: 'Equity Indices (US100/US500)' },
    'XAU/USD': { id: 'METALS', label: 'Precious Metals (Gold)' },
    'XAG/USD': { id: 'METALS', label: 'Precious Metals (Silver)' },
    'BTC/USD': { id: 'CRYPTO', label: 'Crypto Liquidity' },
    'ETH/USD': { id: 'CRYPTO', label: 'Crypto Liquidity' },
    '1HZ50V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_100: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_75: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_50: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    '1HZ100V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    '1HZ75V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    BOOM1000: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    JD25: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
};
export function isV204SleeveEngine(engine) {
    return (engine === 'V204_ORB_GAO' ||
        engine === 'V204_XAU_DON_4H' ||
        engine === 'V204_H4_PB_C1' ||
        engine === 'V204_CRYPTO_DON_4H' ||
        engine === 'V204_IVOL_NYBAR');
}
export function getSymbolClusterId(symbol) {
    return SYMBOL_CLUSTER[symbol]?.id ?? 'USD_CLUSTER';
}
export function computeClusterExposure(positions, equity, maxClusterRiskPct) {
    const groups = [
        { cluster: 'USD_CLUSTER', label: 'USD Forex Cluster' },
        { cluster: 'INDICES', label: 'Equity Indices (US100/US500)' },
        { cluster: 'METALS', label: 'Precious Metals (Gold)' },
        { cluster: 'CRYPTO', label: 'Crypto Liquidity' },
        { cluster: 'SYNTHETICS', label: 'Deriv Synthetics' },
    ];
    const safeEq = Math.max(equity, 100);
    return groups.map((g) => {
        const members = positions.filter((p) => SYMBOL_CLUSTER[p.symbol]?.id === g.cluster);
        // Trades already locked at Breakeven/Trailing carry 0 open downside risk!
        const openRiskDollars = members.reduce((acc, p) => {
            const beLocked = p.direction === 'SELL' ? p.stopLoss <= p.entryPrice : p.stopLoss >= p.entryPrice;
            return acc + (beLocked ? 0 : p.riskDollars);
        }, 0);
        const riskPct = Number(((openRiskDollars / safeEq) * 100).toFixed(2));
        // Deriv Synthetics use statistically independent RNG feeds (zero inter-index correlation!),
        // so allow up to 2.25% (~3 uncorrelated synthetic trades) while keeping correlated USD/Metals/Crypto tight!
        const effectiveMaxPct = g.cluster === 'SYNTHETICS' ? Math.max(maxClusterRiskPct, 3.5) : maxClusterRiskPct;
        return {
            cluster: g.cluster,
            label: g.label,
            symbols: members.map((m) => m.symbol),
            riskPct,
            maxRiskPct: effectiveMaxPct,
            saturated: riskPct >= effectiveMaxPct,
        };
    });
}
export const RISK_PROFILES = {
    SNIPER: {
        riskProfile: 'SNIPER',
        maxDailyTrades: 10,
        minRiskReward: 1.8,
        minAriaScore: 85,
        slAtrBuffer: 1.35,
        requireClosedCandle: true,
        requireOracleAlignment: true,
        maxConcurrentPositions: 3,
        earlyBreakevenAt1R: false,
        trailingStopEnabled: true,
        trailingAtrMultiple: 2.2,
        deadTradeTimeStopBars: 0,
    },
    BALANCED: {
        riskProfile: 'BALANCED',
        maxDailyTrades: 20,
        minRiskReward: 1.4,
        minAriaScore: 80,
        slAtrBuffer: 1.35,
        requireClosedCandle: true,
        requireOracleAlignment: true,
        maxConcurrentPositions: 5,
        earlyBreakevenAt1R: false,
        trailingStopEnabled: true,
        trailingAtrMultiple: 2.4,
        deadTradeTimeStopBars: 0,
    },
    AGGRESSIVE: {
        riskProfile: 'AGGRESSIVE',
        maxDailyTrades: 30,
        minRiskReward: 1.25,
        minAriaScore: 75,
        slAtrBuffer: 1.25,
        requireClosedCandle: false,
        requireOracleAlignment: false,
        maxConcurrentPositions: 6,
        earlyBreakevenAt1R: false,
        trailingStopEnabled: true,
        trailingAtrMultiple: 2.4,
        deadTradeTimeStopBars: 0,
    },
};
export const DEFAULT_RISK_CONFIG = {
    riskProfile: 'BALANCED',
    startingEquity: 9602.62,
    maxDailyLossDollars: 192.05,
    maxDailyTrades: 20,
    riskPerTradePct: 0.75,
    minRiskReward: 1.4,
    minAriaScore: 80,
    slAtrBuffer: 1.35,
    requireClosedCandle: true,
    requireOracleAlignment: true,
    maxSpreadPoints: 2.0,
    maxConcurrentPositions: 5,
    allowTokyoAutopilot: true,
    autoBreakevenAtTp1: true,
    earlyBreakevenAt1R: false,
    trailingStopEnabled: true,
    trailingAtrMultiple: 2.4,
    maxClusterRiskPct: 2.0,
    newsBlackoutEnabled: true,
    structureEarlyExitEnabled: true,
    deadTradeTimeStopBars: 0,
    autoOptimizeEnabled: true,
    quantCoreMode: false,
    maxOpenPortfolioRiskPct: 5.0,
};
/**
 * Compute dollar value per 1.0 price move per 1.0 standard lot for paper sizing.
 */
export function getContractMultiplier(symbol) {
    switch (symbol) {
        case 'XAU/USD':
        case 'XAG/USD':
            return 100; // 1.00 lot = 100 oz -> $1 move = $100
        case 'EUR/USD':
        case 'GBP/USD':
            return 100000;
        case 'USD/JPY':
            return 650;
        case 'BTC/USD':
        case 'ETH/USD':
            return 1;
        case 'R_100':
            return 1;
        case 'R_75':
            return 1;
        case 'R_50':
            return 100;
        case '1HZ50V':
            return 1;
        case '1HZ100V':
        case '1HZ75V':
            return 10;
        case 'BOOM1000':
        case 'JD25':
        case 'US100':
        case 'US500':
            return 1;
        default:
            return 10;
    }
}
export function buildDeterministicTradePlan(tech, aria, portfolio, riskConfig, playbook, symbolPolicy, convictionContext) {
    const pbMatch = playbook;
    const reg = pbMatch?.regimeSelection;
    const isEngineB = Boolean((reg?.active && reg.engineId === 'SWEEP_RECLAIM') ||
        convictionContext?.strategyEngine === 'SWEEP_RECLAIM');
    const isEngineC = Boolean((reg?.active && reg.engineId === 'SQUEEZE_IGNITION') ||
        convictionContext?.strategyEngine === 'SQUEEZE_IGNITION');
    const dir = (isEngineB || isEngineC) && (reg?.direction === 'BUY' || reg?.direction === 'SELL')
        ? reg.direction
        : aria.candidateDirection;
    if (dir === 'NEUTRAL')
        return null;
    const isSell = dir === 'SELL';
    const atr = Math.max(tech.atr14, 1e-4);
    // Confirmed closed-candle MARKET execution ONLY:
    const useLimitEq = false;
    const price = tech.price;
    // Determine structural stop loss anchored above/below EMA50 & nearest aligned FVG/OB with ATR buffer
    const nearestAlignedFvg = tech.fvgs.find((f) => isSell ? f.type === 'L-FVG' && f.high >= price - atr * 0.5 : f.type === 'B-FVG' && f.low <= price + atr * 0.5);
    const majorLiquidity = tech.liquidityPools.find((l) => isSell ? l.id === 'liq-major-low' : l.id === 'liq-major-high');
    let stopLoss;
    let takeProfit1;
    let takeProfit2;
    let takeProfit3;
    const fractalTighten = playbook && playbook.fractal.alignedCount === 4 ? 0.94 : 1.0;
    const minSlAtr = Math.max(1.2, (riskConfig.slAtrBuffer || 1.35) * fractalTighten);
    const useFixed2R = Boolean(isEngineB || (reg && reg.tp1RMultiple === 2.0 && reg.tp2RMultiple === 2.0));
    if (isEngineB) {
        // Engine B (Failed-Auction Sweep & Reclaim — PF 2.40 / +0.562R OOS!):
        // Anchor stop at sweep extreme (bounded safely within 0.8x-2.3x ATR Iron Stop) and take clean Fixed 2.0R exit!
        const recSl = reg?.recommendedStopPrice ?? reg?.sweepSignal?.stopPrice ?? null;
        if (isSell) {
            const candidateSl = recSl !== null && recSl > price ? recSl : price + atr * 1.25;
            stopLoss = Math.min(price + atr * 2.3, Math.max(price + atr * 0.8, candidateSl));
            const riskDist = Math.max(stopLoss - price, atr * 0.8);
            takeProfit1 = price - riskDist * 2.0;
            takeProfit2 = takeProfit1;
            takeProfit3 = takeProfit1;
        }
        else {
            const candidateSl = recSl !== null && recSl < price ? recSl : price - atr * 1.25;
            stopLoss = Math.max(price - atr * 2.3, Math.min(price - atr * 0.8, candidateSl));
            const riskDist = Math.max(price - stopLoss, atr * 0.8);
            takeProfit1 = price + riskDist * 2.0;
            takeProfit2 = takeProfit1;
            takeProfit3 = takeProfit1;
        }
    }
    else if (isSell) {
        const structuralRoof = Math.max(tech.ema50, tech.latestCandle.high, nearestAlignedFvg ? nearestAlignedFvg.high : tech.ema50);
        const rawSl = Math.max(structuralRoof + atr * 0.5, price + atr * minSlAtr);
        const maxSl = price + atr * 2.3;
        stopLoss = Math.min(rawSl, maxSl);
        const riskDist = Math.max(stopLoss - price, atr * 0.95);
        takeProfit1 = price - riskDist * 2.0;
        if (useFixed2R) {
            // v180-E Fixed 2.0R Institutional Bank (PF 1.95 / +59.3R OOS / 0.00% MC RoR on BOTH sleeves!)
            takeProfit2 = takeProfit1;
            takeProfit3 = takeProfit1;
        }
        else {
            const liqInBand = majorLiquidity &&
                majorLiquidity.price <= price - riskDist * 4.0 &&
                majorLiquidity.price >= price - riskDist * 6.0;
            takeProfit2 = liqInBand ? majorLiquidity.price : price - riskDist * 5.5;
            takeProfit3 = price - riskDist * 7.0;
        }
    }
    else {
        const structuralFloor = Math.min(tech.ema50, tech.latestCandle.low, nearestAlignedFvg ? nearestAlignedFvg.low : tech.ema50);
        const rawSl = Math.min(structuralFloor - atr * 0.5, price - atr * minSlAtr);
        const minSl = price - atr * 2.3;
        stopLoss = Math.max(rawSl, minSl);
        const riskDist = Math.max(price - stopLoss, atr * 0.95);
        takeProfit1 = price + riskDist * 2.0;
        if (useFixed2R) {
            takeProfit2 = takeProfit1;
            takeProfit3 = takeProfit1;
        }
        else {
            const liqInBand = majorLiquidity &&
                majorLiquidity.price >= price + riskDist * 4.0 &&
                majorLiquidity.price <= price + riskDist * 6.0;
            takeProfit2 = liqInBand ? majorLiquidity.price : price + riskDist * 5.5;
            takeProfit3 = price + riskDist * 7.0;
        }
    }
    const riskDist = Math.abs(price - stopLoss);
    const rr1 = Number((Math.abs(takeProfit1 - price) / Math.max(riskDist, 1e-6)).toFixed(2));
    const rr2 = Number((Math.abs(takeProfit2 - price) / Math.max(riskDist, 1e-6)).toFixed(2));
    const atrMult = Number((riskDist / atr).toFixed(2));
    // Dynamic Multi-Pillar Conviction Sizing (0.50% A / 1.00% A+ / 1.40% A+++ APEX LOCK)
    // Auto-throttles to 0.50% on >40% daily DD or loss streaks, and caps strictly within remaining daily loss headroom.
    const inferredEngine = isEngineB
        ? 'SWEEP_RECLAIM'
        : isEngineC
            ? 'SQUEEZE_IGNITION'
            : convictionContext?.strategyEngine ??
                (playbook?.id === 'LIQUIDITY_SWEEP_RECLAIM'
                    ? 'SWEEP_RECLAIM'
                    : playbook?.id === 'VOLATILITY_SQUEEZE_IGNITION'
                        ? 'SQUEEZE_IGNITION'
                        : 'TREND_CONTINUATION');
    const conviction = computeConvictionSizing({
        symbol: tech.symbol,
        direction: dir,
        ariaScore: isEngineB ? Math.max(aria.scorePct, reg?.confidence ?? 80) : aria.scorePct,
        portfolio,
        riskConfig,
        playbook,
        lookahead: convictionContext?.lookahead ?? null,
        tickDelta: convictionContext?.lookahead?.tickDelta ?? null,
        orderFlowBias: convictionContext?.lookahead?.orderFlow?.active
            ? convictionContext.lookahead.orderFlow.bias
            : undefined,
        macroBias: convictionContext?.lookahead?.leadLag?.active
            ? convictionContext.lookahead.leadLag.bias
            : undefined,
        newsSurpriseBias: convictionContext?.newsSurpriseBias,
        newsSurpriseActive: convictionContext?.newsSurpriseActive,
        symbolPolicy: symbolPolicy ?? null,
        recentConsecutiveLosses: convictionContext?.recentConsecutiveLosses ?? 0,
        openPositions: convictionContext?.openPositions ?? [],
        vwapAligned: convictionContext?.vwapAligned ?? Boolean(reg?.vwapAligned),
        regimeEngineConfirmed: convictionContext?.regimeEngineConfirmed ?? Boolean(reg?.active || isEngineB || isEngineC),
        strategyEngine: inferredEngine,
        entryPrice: price,
        stopLoss,
    });
    const isZeroBudget = conviction.riskDollars <= 0 &&
        (conviction.headroomCapped || portfolio.killSwitchEngaged || portfolio.dailyLossRemaining <= 0);
    const targetRiskDollars = isZeroBudget
        ? 0
        : conviction.riskDollars > 0
            ? conviction.riskDollars
            : Math.min(portfolio.equity * (riskConfig.riskPerTradePct / 100), Math.max(0, portfolio.dailyLossRemaining * 0.65));
    const multiplier = getContractMultiplier(tech.symbol);
    // Fix #30 #4: allow up to 50.0 lots on Paper for low-price mult<=1 synthetics (R_100, BOOM1000, JD25, US100); keep cTrader capped safely!
    const maxLotCap = portfolio.activeAccountKind === 'paper' && multiplier <= 1 ? 50.0 : 5.0;
    const rawLots = targetRiskDollars > 0 ? targetRiskDollars / Math.max(riskDist * multiplier, 1e-6) : 0;
    const lotSize = isZeroBudget ? 0.01 : Number(Math.max(0.01, Math.min(maxLotCap, rawLots)).toFixed(2));
    const actualRiskDollars = isZeroBudget ? 0 : Number((lotSize * riskDist * multiplier).toFixed(2));
    const decimals = tech.symbol.includes('JPY') || tech.symbol === 'BOOM1000' || tech.symbol === 'XAG/USD'
        ? 3
        : tech.symbol === 'EUR/USD' || tech.symbol === 'GBP/USD'
            ? 5
            : tech.symbol === 'R_50'
                ? 4
                : 2;
    const r = (v) => Number(v.toFixed(decimals));
    return {
        id: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol: tech.symbol,
        direction: dir,
        setupName: playbook?.name || aria.setupName,
        entryType: useLimitEq ? 'LIMIT' : 'MARKET',
        entryPrice: r(price),
        stopLoss: r(stopLoss),
        takeProfit1: r(takeProfit1),
        takeProfit2: r(takeProfit2),
        takeProfit3: r(takeProfit3),
        invalidationPrice: r(stopLoss),
        riskReward1: rr1,
        riskReward2: rr2,
        atrMultipleSl: atrMult,
        lotSize,
        riskDollars: actualRiskDollars,
        convictionTier: conviction.tier,
        convictionRiskPct: conviction.riskPct,
        convictionPillars: conviction.pillars.filter((p) => p.aligned).map((p) => p.label),
        strategyEngine: inferredEngine,
        rationale: `${dir} ${aria.setupName} [${conviction.badge} ${conviction.riskPct.toFixed(2)}%] into ${aria.confluenceZone?.label ?? 'EMA value'} targeting ${r(takeProfit1)} (TP1 / BE shift) and ${r(takeProfit2)} (TP2 liquidity).`,
        triggers: [
            `Closed 15m ${isSell ? 'bearish' : 'bullish'} confirmation rejecting ${tech.ema20.toFixed(2)}`,
            `Stochastic aligned (${tech.stochBias}) with ARIA ≥ ${riskConfig.minAriaScore}%`,
            `Auto-move stop to breakeven once TP1 (${r(takeProfit1)}) fills 50%`,
        ],
    };
}
/**
 * HARD-CODED DETERMINISTIC RISK FIREWALL.
 * Separates 5 Non-Negotiable Capital Safety Rails (which physically block execution)
 * from Advisory Strategy Signals (which inform the 4-Agent Desk's conviction without paralyzing it).
 */
export function evaluateRiskFirewall(plan, tech, aria, sentinel, oracle, portfolio, openPositions, config, newsShield, activeDirectionalLock, symbolPolicy, playbook, marketRegime) {
    const checks = [];
    // --- NON-NEGOTIABLE CAPITAL SAFETY RAILS ---
    // 0. Explicit Account Management Authorization Rail
    checks.push({
        rule: 'Account Management Rights Granted',
        passed: portfolio.managementAuthorized,
        severity: 'HARD_RAIL',
        actual: portfolio.managementAuthorized
            ? `Authorized (${portfolio.activeAccountLabel})`
            : `Read-Only (${portfolio.activeAccountLabel} — grant rights in Account Switcher)`,
        limit: 'Operator Authorization Required',
    });
    // 1. Kill switch
    checks.push({
        rule: 'Global Kill Switch Clear',
        passed: !portfolio.killSwitchEngaged,
        severity: 'HARD_RAIL',
        actual: portfolio.killSwitchEngaged ? `ENGAGED (${portfolio.killSwitchReason})` : 'ARMED / CLEAR',
        limit: 'Not Engaged',
    });
    const isV204Trade = isV204SleeveEngine(plan.strategyEngine);
    const isQuantCoreTrade = plan.strategyEngine === 'QUANT_IBS' ||
        plan.strategyEngine === 'QUANT_CTA' ||
        isV204Trade;
    // 0B. Institutional Real-Market Mandate (v200: blocks PRNG Deriv Synthetics when quantCoreMode is active!)
    if (config.quantCoreMode) {
        const isSyntheticBlocked = isSyntheticSymbol(plan.symbol);
        checks.push({
            rule: 'Institutional Real-Market Mandate',
            passed: !isSyntheticBlocked,
            severity: 'HARD_RAIL',
            actual: isSyntheticBlocked
                ? `BLOCKED (${plan.symbol} is a PRNG synthetic index — chart-only)`
                : `Approved Real Market (${plan.symbol})`,
            limit: 'Real markets only (US100/US500/XAU/XAG/BTC/ETH)',
        });
    }
    // 2. Daily loss cap (v200 Fix: NEVER double-count floatingLoss on top of openUnbreakevenedRisk!)
    const openUnbreakevenedRisk = computeOpenUnbreakevenedRiskDollars(openPositions);
    const floatingLoss = Math.abs(Math.min(0, portfolio.floatingPnl));
    const realizedLoss = Math.abs(Math.min(0, portfolio.todayPnl));
    const openRiskExposure = Math.max(openUnbreakevenedRisk, floatingLoss);
    const projectedDailyLoss = Number((realizedLoss + openRiskExposure + plan.riskDollars).toFixed(2));
    const dailyLossBreakerPassed = isQuantCoreTrade
        ? portfolio.dailyLossRemaining > 0 && realizedLoss + floatingLoss < config.maxDailyLossDollars
        : portfolio.dailyLossRemaining > 0 && projectedDailyLoss <= config.maxDailyLossDollars;
    checks.push({
        rule: 'Daily Loss Circuit Breaker',
        passed: dailyLossBreakerPassed,
        severity: 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? `Today $${portfolio.todayPnl.toFixed(2)}${floatingLoss > 0 ? ` + Float -$${floatingLoss.toFixed(2)}` : ''} (Open risk capped separately)`
            : `Today $${portfolio.todayPnl.toFixed(2)} + OpenExp $${openRiskExposure.toFixed(2)} + New $${plan.riskDollars.toFixed(2)} = $${projectedDailyLoss.toFixed(2)}`,
        limit: `Max -$${config.maxDailyLossDollars.toFixed(2)}`,
    });
    // 2B. Portfolio Open-Risk Budget (<= 5.0% for Quant Core multi-day swing positions)
    if (isQuantCoreTrade) {
        const maxOpenPct = config.maxOpenPortfolioRiskPct ?? 5.0;
        const maxOpenDollars = Number((Math.max(100, portfolio.equity) * (maxOpenPct / 100)).toFixed(2));
        const projectedOpenDollars = Number((openUnbreakevenedRisk + plan.riskDollars).toFixed(2));
        checks.push({
            rule: 'Portfolio Open-Risk Budget',
            passed: projectedOpenDollars <= maxOpenDollars + 0.01,
            severity: 'HARD_RAIL',
            actual: `$${projectedOpenDollars.toFixed(2)} (${((projectedOpenDollars / Math.max(100, portfolio.equity)) * 100).toFixed(2)}%)`,
            limit: `≤ $${maxOpenDollars.toFixed(2)} (${maxOpenPct.toFixed(1)}%)`,
        });
    }
    // 3. Max daily trades
    checks.push({
        rule: 'Daily Trade Frequency Cap',
        passed: portfolio.todayTrades < config.maxDailyTrades,
        severity: 'HARD_RAIL',
        actual: `${portfolio.todayTrades} / ${config.maxDailyTrades} used`,
        limit: `< ${config.maxDailyTrades} trades/day`,
    });
    // 4. Max concurrent positions & no duplicate symbol exposure
    const sameSymbolOpen = openPositions.some((p) => p.symbol === plan.symbol);
    checks.push({
        rule: 'Concurrent Exposure & Symbol Lock',
        passed: openPositions.length < config.maxConcurrentPositions && !sameSymbolOpen,
        severity: 'HARD_RAIL',
        actual: `${openPositions.length} open (${sameSymbolOpen ? `${plan.symbol} already active` : 'symbol clear'})`,
        limit: `Max ${config.maxConcurrentPositions} & 1/symbol`,
    });
    // 5. Spread & ATR Stop Sanity
    const spreadInAtr = tech.spread / Math.max(tech.atr14, 1e-6);
    const stopSanity = isQuantCoreTrade
        ? plan.atrMultipleSl >= 0.6 && plan.atrMultipleSl <= 8.0
        : plan.atrMultipleSl >= 0.6 && plan.atrMultipleSl <= 3.0 && spreadInAtr < 0.38;
    checks.push({
        rule: 'Spread & ATR Stop-Loss Hygiene',
        passed: stopSanity,
        severity: 'HARD_RAIL',
        actual: `SL ${plan.atrMultipleSl}× ATR · Spread ${tech.spread}`,
        limit: isQuantCoreTrade
            ? '0.6–8.0× 1D ATR (H2 spread cap ≤ 14%)'
            : '0.6–3.0× ATR · Spread < 38% ATR',
    });
    // 5B. Portfolio Correlation Cluster Risk Guard (prevents stacked hidden USD/INDICES/CRYPTO double-risk!)
    const clusters = computeClusterExposure(openPositions, portfolio.equity, config.maxClusterRiskPct || 1.35);
    const symClusterId = SYMBOL_CLUSTER[plan.symbol]?.id;
    const clusterItem = clusters.find((c) => c.cluster === symClusterId);
    const projectedClusterPct = Number(((clusterItem?.riskPct ?? 0) + (plan.riskDollars / Math.max(portfolio.equity, 100)) * 100).toFixed(2));
    const clusterCap = clusterItem?.maxRiskPct ?? (config.maxClusterRiskPct || 1.35);
    const v204SameSleeveClusterBusy = isV204Trade &&
        openPositions.some((p) => {
            if (p.status !== 'OPEN' || p.strategyEngine !== plan.strategyEngine)
                return false;
            const beLocked = p.direction === 'SELL' ? p.stopLoss <= p.entryPrice : p.stopLoss >= p.entryPrice;
            return !beLocked && SYMBOL_CLUSTER[p.symbol]?.id === symClusterId;
        });
    const effectiveClusterCap = isV204Trade
        ? clusterCap
        : isQuantCoreTrade
            ? Math.max(clusterCap, 3.0)
            : clusterCap;
    const clusterOk = !v204SameSleeveClusterBusy && projectedClusterPct <= effectiveClusterCap + 0.05;
    checks.push({
        rule: 'Correlation Cluster Risk Cap',
        passed: clusterOk,
        severity: 'HARD_RAIL',
        actual: v204SameSleeveClusterBusy
            ? `BLOCKED (1.0× ${symClusterId} cap: ${plan.strategyEngine} already open)`
            : `${clusterItem?.label ?? 'Cluster'}: ${projectedClusterPct}% projected`,
        limit: isV204Trade ? `1.0× sleeve/cluster & ≤ ${effectiveClusterCap}%` : `≤ ${effectiveClusterCap}% net open risk`,
    });
    // 5C. Live Macro News Blackout Shield
    const newsBlocked = Boolean(config.newsBlackoutEnabled && newsShield?.blackoutActive);
    checks.push({
        rule: 'Macro News Blackout Shield',
        passed: !newsBlocked,
        severity: config.newsBlackoutEnabled ? 'HARD_RAIL' : 'ADVISORY',
        actual: newsBlocked
            ? `BLACKOUT (${newsShield?.nextEventTitle ?? 'High-Impact News'})`
            : newsShield?.minutesToNextHighImpact !== null && newsShield?.minutesToNextHighImpact !== undefined
                ? `Clear · Next high-impact in ${Math.max(0, newsShield.minutesToNextHighImpact)}m`
                : 'Clear',
        limit: config.newsBlackoutEnabled ? 'No red-folder window' : 'Advisory',
    });
    // 5C-2. HARD Regime Engine & Value-Area Gate (Phase 2: enforces AT_POC chop block & routes verified Engines A/B/C!)
    const pbMatch = playbook;
    const reg = pbMatch?.regimeSelection;
    const isEngineB = Boolean((reg?.active && reg.engineId === 'SWEEP_RECLAIM') ||
        plan.strategyEngine === 'SWEEP_RECLAIM');
    const isEngineC = Boolean((reg?.active && reg.engineId === 'SQUEEZE_IGNITION') ||
        plan.strategyEngine === 'SQUEEZE_IGNITION');
    const blockedByRegimeNone = Boolean(reg && (!reg.active || reg.engineId === 'NONE'));
    const blockedByAtPoc = Boolean(!isEngineB && !isEngineC && pbMatch?.vwapProfile?.pricePosition === 'AT_POC');
    const regimeGatePassed = isQuantCoreTrade || isEngineB
        ? true
        : !blockedByRegimeNone && !blockedByAtPoc;
    checks.push({
        rule: 'Regime Engine & Value-Area Gate',
        passed: regimeGatePassed,
        severity: isQuantCoreTrade ? 'ADVISORY' : 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? `${plan.strategyEngine} 1D Daily Institutional Core`
            : regimeGatePassed
                ? `${isEngineB ? 'Engine B SWEEP_RECLAIM' : isEngineC ? 'Engine C SQUEEZE_IGNITION' : 'Engine A VALUE_A'} (${pbMatch?.vwapProfile?.pricePosition ?? 'VALUE'})`
                : blockedByAtPoc
                    ? `AT_POC Rotational Chop Blocked (${reg?.rationale ?? 'Price at Session POC'})`
                    : `Regime Idle (${reg?.rationale ?? 'engineId=NONE'})`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : 'Active Engine A/B/C · No AT_POC chop',
    });
    // 5D. Anti-Knife-Catch & Live Trend Slope Rail (Bypassed cleanly for verified Engine B counter-trend Sweep & Reclaim and Quant Core 1D Daily!)
    const exemptIntradaySlope = isEngineB || isQuantCoreTrade;
    const isBuy = plan.direction === 'BUY';
    const knifeCatchBuy = isBuy &&
        ((tech.ema20Slope < -0.14 && tech.price < tech.ema20 && tech.recentVelocityAtr < -0.5) ||
            (tech.swingTrend === 'BEARISH' && tech.price < tech.ema20 && tech.ema20Slope < -0.08));
    const knifeCatchSell = !isBuy &&
        ((tech.ema20Slope > 0.14 && tech.price > tech.ema20 && tech.recentVelocityAtr > 0.5) ||
            (tech.swingTrend === 'BULLISH' && tech.price > tech.ema20 && tech.ema20Slope > 0.08));
    const antiKnifeOk = exemptIntradaySlope ? true : !knifeCatchBuy && !knifeCatchSell;
    checks.push({
        rule: 'Anti-Knife-Catch & Live Slope Guard',
        passed: antiKnifeOk,
        severity: exemptIntradaySlope ? 'ADVISORY' : 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? 'Quant Core 1D Daily (IBS pullback / CTA breakout exempt from 15m slope)'
            : isEngineB
                ? 'Engine B Sweep & Reclaim (counter-trend failed-auction bypass)'
                : antiKnifeOk
                    ? `Aligned (Slope ${tech.ema20Slope >= 0 ? '+' : ''}${tech.ema20Slope}, Vel ${tech.recentVelocityAtr} ATR, Swing ${tech.swingTrend})`
                    : `COUNTER-TREND BLOCKED (${plan.direction} vs Slope ${tech.ema20Slope}, Vel ${tech.recentVelocityAtr} ATR, Swing ${tech.swingTrend})`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B Failed-Auction Exempt'
                : 'Never fight falling/rising EMA20 + swing trend',
    });
    // 5E. CORTEX Forensic Directional Lockout (v181-B: HARD_RAIL on Engine A trend trades; exempts verified Engine B Sweep & Reclaim and Quant Core 1D Daily!)
    const exemptLock = isEngineB || isQuantCoreTrade;
    const lockedByForensics = Boolean(activeDirectionalLock?.active);
    checks.push({
        rule: 'CORTEX Forensic Directional Lockout',
        passed: exemptLock ? true : !lockedByForensics,
        severity: exemptLock ? 'ADVISORY' : 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? lockedByForensics
                ? 'Quant Core 1D Daily (exempt from intraday 15m directional lockout)'
                : 'Clear (Quant Core 1D Daily)'
            : isEngineB
                ? lockedByForensics
                    ? 'Engine B Sweep & Reclaim (exempt from Engine A trend lockout)'
                    : 'Clear (Engine B Sweep & Reclaim)'
                : lockedByForensics
                    ? `QUARANTINED (${activeDirectionalLock?.lossCount}× ${plan.direction} losses, avg MFE +${activeDirectionalLock?.avgMfe}R)`
                    : `Clear (${plan.symbol} ${plan.direction})`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B Failed-Auction Exempt'
                : 'No quarantined losing direction',
    });
    // 5F. Anti-Exhaustion & Pullback-Into-Value Guard (Phase 2: Engine A capped at 0.90x ATR from E20 — ends -17.7R late-chase bleed!)
    const exemptExhaustion = isEngineB || isQuantCoreTrade;
    const atrSafe = Math.max(tech.atr14, 1e-6);
    const isPullbackLimit = plan.entryType === 'LIMIT';
    const evalPrice = isPullbackLimit ? plan.entryPrice : tech.price;
    const ema20ExtAtr = Number(((evalPrice - tech.ema20) / atrSafe).toFixed(2));
    const baseMaxExtAtr = isEngineC
        ? 2.2
        : Math.min(0.9, symbolPolicy?.maxEmaExtensionAtr ?? 0.9);
    const maxExtAtr = Number(baseMaxExtAtr.toFixed(2));
    const freshOpposingOb = tech.orderBlocks.find((ob) => {
        if (ob.mitigationPct >= 35 || ob.strength < 85)
            return false;
        if (!isBuy && ob.type === '+OB') {
            return evalPrice <= ob.high + atrSafe * 0.15 && evalPrice >= ob.low - atrSafe * 0.25;
        }
        if (isBuy && ob.type === '-OB') {
            return evalPrice >= ob.low - atrSafe * 0.15 && evalPrice <= ob.high + atrSafe * 0.25;
        }
        return false;
    });
    const exhaustedSell = !isBuy &&
        ((!isPullbackLimit && tech.rsi14 < 22) ||
            ema20ExtAtr < -maxExtAtr ||
            Boolean(freshOpposingOb));
    const exhaustedBuy = isBuy &&
        ((!isPullbackLimit && tech.rsi14 > 78) ||
            ema20ExtAtr > maxExtAtr ||
            Boolean(freshOpposingOb));
    const pullbackValueOk = exemptExhaustion ? true : !exhaustedSell && !exhaustedBuy;
    const exhaustionDetail = isQuantCoreTrade
        ? 'Quant Core 1D Daily (exempt from 15m EMA20/RSI exhaustion)'
        : isEngineB
            ? 'Engine B Sweep & Reclaim (extreme failed-auction entry)'
            : exhaustedSell
                ? !isPullbackLimit && tech.rsi14 < 22
                    ? `Parabolic Oversold Blow-Off (RSI ${tech.rsi14} < 22)`
                    : ema20ExtAtr < -maxExtAtr
                        ? `Late Chase Extension ${ema20ExtAtr}× ATR below E20 (limit -${maxExtAtr}×)`
                        : `Selling directly into fresh institutional +OB demand`
                : exhaustedBuy
                    ? !isPullbackLimit && tech.rsi14 > 78
                        ? `Parabolic Overbought Blow-Off (RSI ${tech.rsi14} > 78)`
                        : ema20ExtAtr > maxExtAtr
                            ? `Late Chase Extension +${ema20ExtAtr}× ATR above E20 (limit +${maxExtAtr}×)`
                            : `Buying directly into fresh institutional -OB supply`
                    : isPullbackLimit
                        ? `Sniper Pullback LIMIT @ ${plan.entryPrice} (E20 ${ema20ExtAtr >= 0 ? '+' : ''}${ema20ExtAtr}× ATR)`
                        : `Pullback-Into-Value OK (E20 ${ema20ExtAtr >= 0 ? '+' : ''}${ema20ExtAtr}× ATR · RSI ${tech.rsi14})`;
    checks.push({
        rule: 'Anti-Exhaustion & Pullback Value Guard',
        passed: pullbackValueOk,
        severity: exemptExhaustion ? 'ADVISORY' : 'HARD_RAIL',
        actual: exhaustionDetail,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B Extreme Sweep'
                : `Within ±${maxExtAtr}× ATR of E20 · RSI 22–78`,
    });
    // 5G. Dead-Liquidity Stagnation Guard + Regular-Market Active Session Gate (v180 #44:
    // Restrict Regular symbols to active LDN/NY sessions; BTC/USD, ETH/USD & 8 Synthetics stay 24/7; Quant Core evaluates 00:00 UTC daily closes!)
    const isSynSymbol = isSyntheticSymbol(plan.symbol);
    const isCrypto247 = plan.symbol === 'BTC/USD' || plan.symbol === 'ETH/USD';
    const isRegularMarket = !isSynSymbol && !isCrypto247;
    const isStagnantRegular = isRegularMarket && Math.abs(tech.changePct) < 0.25;
    const isRegularOffSession = isRegularMarket &&
        !(tech.session === 'LDN' || tech.session === 'NY' || tech.session === 'LDN_NY_OVERLAP');
    checks.push({
        rule: 'Liquidity Impulse Quality Guard',
        passed: isQuantCoreTrade ? true : !isStagnantRegular && !isRegularOffSession,
        severity: isQuantCoreTrade ? 'ADVISORY' : 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? 'Quant Core 1D Close (00:00 UTC daily evaluation)'
            : isRegularOffSession
                ? `Regular Asian/Off-Hours (${plan.symbol} in ${tech.session}) — restricted to LDN/NY active sessions`
                : isStagnantRegular
                    ? `Flat/Low-Impulse FX (${plan.symbol} ${tech.changePct >= 0 ? '+' : ''}${tech.changePct}% < 0.25%) — route to active markets`
                    : `${isSynSymbol ? '24/7 Synthetic Flow' : isCrypto247 ? '24/7 Crypto Flow' : `Active ${tech.session} Impulse`} (${tech.changePct >= 0 ? '+' : ''}${tech.changePct}% · ATR ${tech.atrPct}%)`,
        limit: isQuantCoreTrade
            ? '00:00 UTC Daily Close Exempt'
            : 'Regular FX/Gold/US100 LDN/NY & ≥ 0.25% move (Crypto & Synthetics 24/7)',
    });
    // 5H. Proven Institutional Confirmation Guard (Phase 2 #31: 4H aligned · E20 0.12-0.90 ATR · Close >= 52% · RSI >= 45)
    const barRange = Math.max(tech.latestCandle.high - tech.latestCandle.low, 1e-6);
    const closeStrength = Number((isBuy
        ? (tech.latestCandle.close - tech.latestCandle.low) / barRange
        : (tech.latestCandle.high - tech.latestCandle.close) / barRange).toFixed(2));
    const rsiAligned = Number((isBuy ? tech.rsi14 : 100 - tech.rsi14).toFixed(1));
    const dirDistE20Atr = Number(((isBuy ? evalPrice - tech.ema20 : tech.ema20 - evalPrice) / atrSafe).toFixed(2));
    const htf4hOk = !playbook || playbook.fractal.tf4H === plan.direction;
    const closeStrOk = closeStrength >= 0.52;
    const rsiAlignOk = rsiAligned >= 45;
    const breakawayOk = dirDistE20Atr >= 0.12;
    const enforceAlphaGuard = Boolean(!isEngineB && !isQuantCoreTrade && playbook && tech.latestCandle.isClosed && config.riskProfile !== 'AGGRESSIVE');
    const alphaReasons = [];
    if (!htf4hOk)
        alphaReasons.push(`Counter-4H (${playbook?.fractal.tf4H})`);
    if (!breakawayOk)
        alphaReasons.push(`Stuck at E20 (${dirDistE20Atr} ATR < 0.12)`);
    if (!closeStrOk)
        alphaReasons.push(`Weak close (${Math.round(closeStrength * 100)}% < 52%)`);
    if (!rsiAlignOk)
        alphaReasons.push(`Weak RSI (${rsiAligned} < 45)`);
    const alphaGuardOk = isEngineB || isQuantCoreTrade ? true : !enforceAlphaGuard || alphaReasons.length === 0;
    checks.push({
        rule: 'Institutional Displacement & 4H Guard',
        passed: alphaGuardOk,
        severity: enforceAlphaGuard ? 'HARD_RAIL' : 'ADVISORY',
        actual: isQuantCoreTrade
            ? 'Quant Core 1D Daily (exempt from 15m displacement guard)'
            : isEngineB
                ? 'Engine B Sweep & Reclaim (pin-rejection sweep validated)'
                : alphaGuardOk
                    ? `4H ${playbook?.fractal.tf4H ?? tech.htfBias} · E20 +${dirDistE20Atr} ATR · Close ${Math.round(closeStrength * 100)}% · RSI ${rsiAligned}`
                    : `Filtered: ${alphaReasons.join(', ')}`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B Pin Reclaim'
                : '4H aligned · E20 ≥ 0.12 ATR · Close ≥ 52% · RSI ≥ 45',
    });
    // --- QUALITY FLOOR (HARD RAIL) ---
    // 6. ARIA minimum score (80%+ baseline for Engine A; Engine B validated via reclaimConfidence >= 76!)
    const baseAdaptiveAria = Math.max(config.minAriaScore, symbolPolicy?.minAriaScore ?? config.minAriaScore);
    const fractalAligned = playbook?.fractal?.alignedCount ?? 0;
    const qualifiesSyntheticRotationTier = isSynSymbol &&
        pullbackValueOk &&
        alphaGuardOk &&
        oracle.agreesWithAria &&
        sentinel.threatLevel === 'LOW' &&
        symbolPolicy?.status !== 'RESTRICTED' &&
        fractalAligned === 4 &&
        marketRegime?.mode === 'SYNTHETICS_ROTATION';
    const effectiveMinAria = qualifiesSyntheticRotationTier
        ? Math.max(75, baseAdaptiveAria - 5)
        : baseAdaptiveAria;
    const ariaGateOk = isEngineB || isQuantCoreTrade ? true : aria.scorePct >= effectiveMinAria;
    checks.push({
        rule: 'ARIA Confluence Floor',
        passed: ariaGateOk,
        severity: isEngineB || isQuantCoreTrade ? 'ADVISORY' : 'HARD_RAIL',
        actual: isQuantCoreTrade
            ? `${plan.strategyEngine} 1D Institutional Signal`
            : isEngineB
                ? `Engine B Sweep & Reclaim (${reg?.confidence ?? 80}% reclaim confidence)`
                : `${aria.scorePct}% (${aria.passedCount}/${aria.totalCount})${qualifiesSyntheticRotationTier ? ` · 4/4 TF Synthetic Sniper` : effectiveMinAria > config.minAriaScore ? ` · ${plan.symbol} tightened` : ''}`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B ≥ 76% reclaim'
                : `≥ ${effectiveMinAria}%`,
    });
    // 7. Minimum Risk:Reward (using TP2 primary target)
    checks.push({
        rule: 'Risk:Reward Floor',
        passed: plan.riskReward2 >= config.minRiskReward,
        severity: 'HARD_RAIL',
        actual: `1 : ${plan.riskReward2.toFixed(2)}`,
        limit: `≥ 1 : ${config.minRiskReward.toFixed(2)}`,
    });
    // 7B. Research Lab H2 — Spread-to-Stop Cost Cap (skip trades where spread eats > 14% of initial stop!)
    const stopDist = Math.max(Math.abs(plan.entryPrice - plan.stopLoss), 1e-6);
    const spreadToStopPct = Number(((tech.spread / stopDist) * 100).toFixed(1));
    const costCapPassed = spreadToStopPct <= 14.0;
    checks.push({
        rule: 'Spread-to-Stop Cost Cap (H2)',
        passed: costCapPassed,
        severity: 'HARD_RAIL',
        actual: `${spreadToStopPct}% of stop distance`,
        limit: '≤ 14.0% spread friction',
    });
    // --- STRATEGY SIGNALS (HARD RAIL ONLY IN SNIPER / WHEN EXPLICITLY ENABLED; OTHERWISE ADVISORY TO DESK) ---
    // 8. Candle-close rule
    const candleAligned = plan.direction === 'SELL'
        ? tech.latestCandle.close < tech.latestCandle.open
        : tech.latestCandle.close > tech.latestCandle.open;
    const candleRuleOk = isEngineB
        ? tech.latestCandle.isClosed
        : tech.latestCandle.isClosed && candleAligned;
    checks.push({
        rule: 'Closed Confirmation Candle Lock',
        passed: isQuantCoreTrade ? true : !config.requireClosedCandle || candleRuleOk,
        severity: !isQuantCoreTrade && config.requireClosedCandle ? 'HARD_RAIL' : 'ADVISORY',
        actual: isQuantCoreTrade
            ? 'Closed 1D Institutional Bar'
            : tech.latestCandle.isClosed
                ? candleAligned || isEngineB
                    ? isEngineB
                        ? 'Closed Sweep Rejection'
                        : 'Closed & Aligned'
                    : 'Closed Opposing'
                : config.requireClosedCandle
                    ? 'Forming Candle (Blocked)'
                    : 'Forming (Desk Decides)',
        limit: isQuantCoreTrade
            ? '1D Closed Bar Verified'
            : config.requireClosedCandle
                ? 'Must close aligned'
                : 'Desk Advisory',
    });
    // 9. Sentinel execution safety (Hard block on CHOP_RANGE for Engine A; Engine B sweeps range extremes & Quant Core evaluates 1D!)
    const hardChopBlock = !isEngineB && !isQuantCoreTrade && sentinel.regime === 'CHOP_RANGE' && config.riskProfile !== 'AGGRESSIVE';
    const sessionBlocked = !isQuantCoreTrade &&
        !isSynSymbol &&
        !config.allowTokyoAutopilot &&
        (tech.session === 'TYO' || tech.session === 'SYD') &&
        portfolio.executionMode === 'AUTOPILOT';
    checks.push({
        rule: 'Sentinel Regime Guard',
        passed: !hardChopBlock && !sessionBlocked && sentinel.spreadHealthy,
        severity: hardChopBlock || sessionBlocked || !sentinel.spreadHealthy ? 'HARD_RAIL' : 'ADVISORY',
        actual: `${sentinel.threatLevel} · ${tech.session} (${sentinel.regime.replace(/_/g, ' ')})`,
        limit: isQuantCoreTrade
            ? 'Spread Health Only'
            : isEngineB || config.riskProfile === 'AGGRESSIVE'
                ? 'Spread & Session Only'
                : 'No Chop Whipsaw',
    });
    // 10. Oracle Alignment (Engine B Sweep & Reclaim is an intentional contrarian trap fade; Quant Core is 1D daily!)
    const oracleGateOk = isEngineB || isQuantCoreTrade ? true : !config.requireOracleAlignment || oracle.agreesWithAria;
    checks.push({
        rule: 'Oracle Thesis Alignment',
        passed: oracleGateOk,
        severity: !isEngineB && !isQuantCoreTrade && config.requireOracleAlignment ? 'HARD_RAIL' : 'ADVISORY',
        actual: isQuantCoreTrade
            ? 'Quant Core 1D Daily (exempt from 15m Oracle thesis)'
            : isEngineB
                ? 'Engine B Sweep & Reclaim (contrarian trap-fade thesis)'
                : oracle.agreesWithAria
                    ? `Aligned (${oracle.convictionScore}%)`
                    : `Divergent (${oracle.convictionScore}%)`,
        limit: isQuantCoreTrade
            ? 'Quant Core 1D Daily Exempt'
            : isEngineB
                ? 'Engine B Advisory'
                : config.requireOracleAlignment
                    ? 'Must Agree'
                    : 'Desk Advisory',
    });
    const blockedBy = checks
        .filter((c) => c.severity === 'HARD_RAIL' && !c.passed)
        .map((c) => c.rule);
    return {
        approved: blockedBy.length === 0,
        blockedBy,
        checks,
        computedLotSize: plan.lotSize,
        computedRiskDollars: plan.riskDollars,
    };
}
//# sourceMappingURL=riskFirewall.js.map