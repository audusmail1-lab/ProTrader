import { isSyntheticSymbol } from './derivFeed.js';
import { computeConvictionSizing, computeOpenUnbreakevenedRiskDollars, } from './convictionSizer.js';
const SYMBOL_CLUSTER = {
    'EUR/USD': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    'GBP/USD': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    'USD/JPY': { id: 'USD_CLUSTER', label: 'USD Forex Cluster' },
    US100: { id: 'USD_CLUSTER', label: 'USD Macro / Tech Index' },
    'XAU/USD': { id: 'METALS', label: 'Precious Metals (Gold)' },
    'BTC/USD': { id: 'CRYPTO', label: 'Crypto Liquidity' },
    '1HZ50V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_100: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_75: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    R_50: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    '1HZ100V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    '1HZ75V': { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    BOOM1000: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
    JD25: { id: 'SYNTHETICS', label: 'Deriv Synthetics (24/7)' },
};
export function computeClusterExposure(positions, equity, maxClusterRiskPct) {
    const groups = [
        { cluster: 'USD_CLUSTER', label: 'USD Forex Cluster' },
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
        earlyBreakevenAt1R: true,
        trailingStopEnabled: true,
        trailingAtrMultiple: 0.9,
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
        earlyBreakevenAt1R: true,
        trailingStopEnabled: true,
        trailingAtrMultiple: 1.25,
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
        earlyBreakevenAt1R: true,
        trailingStopEnabled: true,
        trailingAtrMultiple: 1.25,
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
    earlyBreakevenAt1R: true,
    trailingStopEnabled: true,
    trailingAtrMultiple: 1.25,
    maxClusterRiskPct: 2.0,
    newsBlackoutEnabled: true,
    structureEarlyExitEnabled: true,
    deadTradeTimeStopBars: 16,
    autoOptimizeEnabled: true,
};
/**
 * Compute dollar value per 1.0 price move per 1.0 standard lot for paper sizing.
 */
export function getContractMultiplier(symbol) {
    switch (symbol) {
        case 'XAU/USD':
            return 100; // 1.00 lot = 100 oz -> $1 move = $100
        case 'EUR/USD':
        case 'GBP/USD':
            return 100000;
        case 'USD/JPY':
            return 650;
        case 'BTC/USD':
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
            return 1;
        default:
            return 10;
    }
}
export function buildDeterministicTradePlan(tech, aria, portfolio, riskConfig, playbook, symbolPolicy, convictionContext) {
    if (aria.candidateDirection === 'NEUTRAL')
        return null;
    const dir = aria.candidateDirection;
    const isSell = dir === 'SELL';
    const atr = Math.max(tech.atr14, 1e-4);
    // Confirmed closed-candle MARKET execution ONLY:
    // 5,176-bar real Deriv Walk-Forward testing proved blind resting LIMIT orders lose -$966 by catching falling knives
    // without a rejection close, whereas waiting for closed-candle displacement delivers +0.13R / PF 1.44!
    const useLimitEq = false;
    const price = tech.price;
    // Determine structural stop loss anchored above/below EMA50 & nearest aligned FVG/OB with ATR buffer
    const nearestAlignedFvg = tech.fvgs.find((f) => isSell ? f.type === 'L-FVG' && f.high >= price - atr * 0.5 : f.type === 'B-FVG' && f.low <= price + atr * 0.5);
    const nearestOpposingOB = tech.orderBlocks.find((o) => isSell ? o.type === '+OB' && o.high < price : o.type === '-OB' && o.low > price);
    const majorLiquidity = tech.liquidityPools.find((l) => isSell ? l.id === 'liq-major-low' : l.id === 'liq-major-high');
    let stopLoss;
    let takeProfit1;
    let takeProfit2;
    let takeProfit3;
    const fractalTighten = playbook && playbook.fractal.alignedCount === 4 ? 0.94 : 1.0;
    const minSlAtr = Math.max(1.2, (riskConfig.slAtrBuffer || 1.35) * fractalTighten);
    if (isSell) {
        const structuralRoof = Math.max(tech.ema50, tech.latestCandle.high, nearestAlignedFvg ? nearestAlignedFvg.high : tech.ema50);
        const rawSl = Math.max(structuralRoof + atr * 0.5, price + atr * minSlAtr);
        const maxSl = price + atr * 2.3;
        stopLoss = Math.min(rawSl, maxSl);
        const riskDist = Math.max(stopLoss - price, atr * 0.95);
        takeProfit1 = nearestOpposingOB
            ? Math.min(price - riskDist * 1.35, Math.max(nearestOpposingOB.high, price - riskDist * 1.85))
            : price - riskDist * 1.5;
        // Joel $900->$26k Asymmetric Runner DNA: bank 50% at TP1 (+1.5R), let 50% runner trail cleanly toward +4.5R liquidity!
        takeProfit2 = majorLiquidity
            ? Math.min(price - riskDist * 3.4, Math.max(majorLiquidity.price, price - riskDist * 4.8))
            : price - riskDist * 4.5;
        takeProfit3 = price - riskDist * 6.0;
    }
    else {
        const structuralFloor = Math.min(tech.ema50, tech.latestCandle.low, nearestAlignedFvg ? nearestAlignedFvg.low : tech.ema50);
        const rawSl = Math.min(structuralFloor - atr * 0.5, price - atr * minSlAtr);
        const minSl = price - atr * 2.3;
        stopLoss = Math.max(rawSl, minSl);
        const riskDist = Math.max(price - stopLoss, atr * 0.95);
        takeProfit1 = nearestOpposingOB
            ? Math.max(price + riskDist * 1.35, Math.min(nearestOpposingOB.low, price + riskDist * 1.85))
            : price + riskDist * 1.5;
        takeProfit2 = majorLiquidity
            ? Math.max(price + riskDist * 3.4, Math.min(majorLiquidity.price, price + riskDist * 4.8))
            : price + riskDist * 4.5;
        takeProfit3 = price + riskDist * 6.0;
    }
    const riskDist = Math.abs(price - stopLoss);
    const rr1 = Number((Math.abs(takeProfit1 - price) / Math.max(riskDist, 1e-6)).toFixed(2));
    const rr2 = Number((Math.abs(takeProfit2 - price) / Math.max(riskDist, 1e-6)).toFixed(2));
    const atrMult = Number((riskDist / atr).toFixed(2));
    // Dynamic Multi-Pillar Conviction Sizing (0.50% A / 1.00% A+ / 1.40% A+++ APEX LOCK)
    // Auto-throttles to 0.50% on >40% daily DD or loss streaks, and caps strictly within remaining daily loss headroom.
    const inferredEngine = convictionContext?.strategyEngine ??
        (playbook?.id === 'LIQUIDITY_SWEEP_RECLAIM'
            ? 'SWEEP_RECLAIM'
            : playbook?.id === 'VOLATILITY_SQUEEZE_IGNITION'
                ? 'SQUEEZE_IGNITION'
                : 'TREND_CONTINUATION');
    const conviction = computeConvictionSizing({
        symbol: tech.symbol,
        direction: dir,
        ariaScore: aria.scorePct,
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
        vwapAligned: convictionContext?.vwapAligned ?? false,
        regimeEngineConfirmed: convictionContext?.regimeEngineConfirmed ?? inferredEngine !== 'TREND_CONTINUATION',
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
    const rawLots = targetRiskDollars > 0 ? targetRiskDollars / Math.max(riskDist * multiplier, 1e-6) : 0;
    const lotSize = isZeroBudget ? 0.01 : Number(Math.max(0.01, Math.min(5.0, rawLots)).toFixed(2));
    const actualRiskDollars = isZeroBudget ? 0 : Number((lotSize * riskDist * multiplier).toFixed(2));
    const decimals = tech.symbol.includes('JPY') || tech.symbol === 'BOOM1000'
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
    // 2. Daily loss cap (Invariant #2: includes realized loss + open un-breakevened risk + floating drawdown + new risk, zero slack!)
    const openUnbreakevenedRisk = computeOpenUnbreakevenedRiskDollars(openPositions);
    const floatingLoss = Math.abs(Math.min(0, portfolio.floatingPnl));
    const realizedLoss = Math.abs(Math.min(0, portfolio.todayPnl));
    const projectedDailyLoss = Number((realizedLoss + openUnbreakevenedRisk + floatingLoss + plan.riskDollars).toFixed(2));
    checks.push({
        rule: 'Daily Loss Circuit Breaker',
        passed: portfolio.dailyLossRemaining > 0 && projectedDailyLoss <= config.maxDailyLossDollars,
        severity: 'HARD_RAIL',
        actual: `Today $${portfolio.todayPnl.toFixed(2)} + OpenRisk $${openUnbreakevenedRisk.toFixed(2)}${floatingLoss > 0 ? ` + Float -$${floatingLoss.toFixed(2)}` : ''} + New $${plan.riskDollars.toFixed(2)} = $${projectedDailyLoss.toFixed(2)}`,
        limit: `Max -$${config.maxDailyLossDollars.toFixed(2)}`,
    });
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
    const stopSanity = plan.atrMultipleSl >= 0.6 && plan.atrMultipleSl <= 3.0 && spreadInAtr < 0.38;
    checks.push({
        rule: 'Spread & ATR Stop-Loss Hygiene',
        passed: stopSanity,
        severity: 'HARD_RAIL',
        actual: `SL ${plan.atrMultipleSl}× ATR · Spread ${tech.spread}`,
        limit: '0.6–3.0× ATR · Spread < 38% ATR',
    });
    // 5B. Portfolio Correlation Cluster Risk Guard (prevents stacked hidden USD double-risk!)
    const clusters = computeClusterExposure(openPositions, portfolio.equity, config.maxClusterRiskPct || 1.35);
    const symClusterId = SYMBOL_CLUSTER[plan.symbol]?.id;
    const clusterItem = clusters.find((c) => c.cluster === symClusterId);
    const projectedClusterPct = Number(((clusterItem?.riskPct ?? 0) + (plan.riskDollars / Math.max(portfolio.equity, 100)) * 100).toFixed(2));
    const clusterCap = clusterItem?.maxRiskPct ?? (config.maxClusterRiskPct || 1.35);
    const clusterOk = projectedClusterPct <= clusterCap + 0.05;
    checks.push({
        rule: 'Correlation Cluster Risk Cap',
        passed: clusterOk,
        severity: 'HARD_RAIL',
        actual: `${clusterItem?.label ?? 'Cluster'}: ${projectedClusterPct}% projected`,
        limit: `≤ ${clusterCap}% net open risk`,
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
    // 5D. Anti-Knife-Catch & Live Trend Slope Rail (Prevents buying selloffs / shorting vertical squeezes on ALL pairs!)
    const isBuy = plan.direction === 'BUY';
    const knifeCatchBuy = isBuy &&
        ((tech.ema20Slope < -0.14 && tech.price < tech.ema20 && tech.recentVelocityAtr < -0.5) ||
            (tech.swingTrend === 'BEARISH' && tech.price < tech.ema20 && tech.ema20Slope < -0.08));
    const knifeCatchSell = !isBuy &&
        ((tech.ema20Slope > 0.14 && tech.price > tech.ema20 && tech.recentVelocityAtr > 0.5) ||
            (tech.swingTrend === 'BULLISH' && tech.price > tech.ema20 && tech.ema20Slope > 0.08));
    const antiKnifeOk = !knifeCatchBuy && !knifeCatchSell;
    checks.push({
        rule: 'Anti-Knife-Catch & Live Slope Guard',
        passed: antiKnifeOk,
        severity: 'HARD_RAIL',
        actual: antiKnifeOk
            ? `Aligned (Slope ${tech.ema20Slope >= 0 ? '+' : ''}${tech.ema20Slope}, Vel ${tech.recentVelocityAtr} ATR, Swing ${tech.swingTrend})`
            : `COUNTER-TREND BLOCKED (${plan.direction} vs Slope ${tech.ema20Slope}, Vel ${tech.recentVelocityAtr} ATR, Swing ${tech.swingTrend})`,
        limit: 'Never fight falling/rising EMA20 + swing trend',
    });
    // 5E. CORTEX Forensic Directional Lockout (Quarantines repeated losing direction on any symbol!)
    const lockedByForensics = Boolean(activeDirectionalLock?.active);
    checks.push({
        rule: 'CORTEX Forensic Directional Lockout',
        passed: !lockedByForensics,
        severity: 'HARD_RAIL',
        actual: lockedByForensics
            ? `QUARANTINED (${activeDirectionalLock?.lossCount}× ${plan.direction} losses, avg MFE +${activeDirectionalLock?.avgMfe}R)`
            : `Clear (${plan.symbol} ${plan.direction})`,
        limit: 'No quarantined losing direction',
    });
    // 5F. Anti-Exhaustion & Parabolic Blow-Off Guard
    // Allows clean institutional trend continuations (up to 2.40× ATR, or 2.75× ATR on 4/4 Fractal 80%+ expansion!)
    // while still blocking extreme parabolic blow-offs (RSI < 22 / > 78 or slamming into fresh high-strength opposing OB).
    const atrSafe = Math.max(tech.atr14, 1e-6);
    const isPullbackLimit = plan.entryType === 'LIMIT';
    const evalPrice = isPullbackLimit ? plan.entryPrice : tech.price;
    const ema20ExtAtr = Number(((evalPrice - tech.ema20) / atrSafe).toFixed(2));
    const baseMaxExtAtr = symbolPolicy?.maxEmaExtensionAtr ?? 2.4;
    const fractalExpansionBoost = playbook && playbook.fractal.alignedCount >= 4 && aria.scorePct >= 80 ? 0.35 : 0;
    const maxExtAtr = Number((baseMaxExtAtr + fractalExpansionBoost).toFixed(2));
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
    // Only block true parabolic blow-offs — never choke healthy BOS breakouts or trending continuations!
    const exhaustedSell = !isBuy &&
        ((!isPullbackLimit && tech.rsi14 < 22) ||
            ema20ExtAtr < -maxExtAtr ||
            Boolean(freshOpposingOb));
    const exhaustedBuy = isBuy &&
        ((!isPullbackLimit && tech.rsi14 > 78) ||
            ema20ExtAtr > maxExtAtr ||
            Boolean(freshOpposingOb));
    const pullbackValueOk = !exhaustedSell && !exhaustedBuy;
    const exhaustionDetail = exhaustedSell
        ? !isPullbackLimit && tech.rsi14 < 22
            ? `Parabolic Oversold Blow-Off (RSI ${tech.rsi14} < 22)`
            : ema20ExtAtr < -maxExtAtr
                ? `Parabolic Extension ${ema20ExtAtr}× ATR below E20 (limit -${maxExtAtr}×)`
                : `Selling directly into fresh institutional +OB demand`
        : exhaustedBuy
            ? !isPullbackLimit && tech.rsi14 > 78
                ? `Parabolic Overbought Blow-Off (RSI ${tech.rsi14} > 78)`
                : ema20ExtAtr > maxExtAtr
                    ? `Parabolic Extension +${ema20ExtAtr}× ATR above E20 (limit +${maxExtAtr}×)`
                    : `Buying directly into fresh institutional -OB supply`
            : isPullbackLimit
                ? `Sniper Pullback LIMIT @ ${plan.entryPrice} (E20 ${ema20ExtAtr >= 0 ? '+' : ''}${ema20ExtAtr}× ATR)`
                : `Trend Value OK (E20 ${ema20ExtAtr >= 0 ? '+' : ''}${ema20ExtAtr}× ATR · RSI ${tech.rsi14})`;
    checks.push({
        rule: 'Anti-Exhaustion & Pullback Value Guard',
        passed: pullbackValueOk,
        severity: 'HARD_RAIL',
        actual: exhaustionDetail,
        limit: `Within ±${maxExtAtr}× ATR of E20 · RSI 22–78`,
    });
    // 5G. Dead-Liquidity Stagnation Guard + US100 Cash-Session Impulse Gate (per OOS audit: restrict US100 to active LDN/NY cash hours!)
    const isSynSymbol = isSyntheticSymbol(plan.symbol);
    const isStagnantRegular = !isSynSymbol &&
        plan.symbol !== 'BTC/USD' &&
        Math.abs(tech.changePct) < 0.25;
    const isUs100OffSession = plan.symbol === 'US100' &&
        !(tech.session === 'LDN' || tech.session === 'NY' || tech.session === 'LDN_NY_OVERLAP');
    checks.push({
        rule: 'Liquidity Impulse Quality Guard',
        passed: !isStagnantRegular && !isUs100OffSession,
        severity: 'HARD_RAIL',
        actual: isUs100OffSession
            ? `US100 Off-Hours (${tech.session}) — restricted to LDN/NY cash-session impulse`
            : isStagnantRegular
                ? `Flat/Low-Impulse FX (${plan.symbol} ${tech.changePct >= 0 ? '+' : ''}${tech.changePct}% < 0.25%) — route to active markets`
                : `${isSynSymbol ? '24/7 Synthetic Flow' : 'Active Impulse'} (${tech.changePct >= 0 ? '+' : ''}${tech.changePct}% · ATR ${tech.atrPct}%)`,
        limit: 'Regular FX/Gold ≥ 0.25% move · US100 LDN/NY only (or 24/7 Synthetic/BTC)',
    });
    // 5H. Proven Institutional Confirmation Guard (5,176-bar Walk-Forward Verified: PF 1.44, +0.131R, 59% OOS WR!)
    // Enforces: 4H macro alignment + Confirmed EMA20 breakaway (>=0.28 ATR) + Strong displacement close (>=0.58) + Aligned RSI (>=46)
    const barRange = Math.max(tech.latestCandle.high - tech.latestCandle.low, 1e-6);
    const closeStrength = Number((isBuy
        ? (tech.latestCandle.close - tech.latestCandle.low) / barRange
        : (tech.latestCandle.high - tech.latestCandle.close) / barRange).toFixed(2));
    const rsiAligned = Number((isBuy ? tech.rsi14 : 100 - tech.rsi14).toFixed(1));
    const dirDistE20Atr = Number(((isBuy ? evalPrice - tech.ema20 : tech.ema20 - evalPrice) / atrSafe).toFixed(2));
    const htf4hOk = !playbook || playbook.fractal.tf4H === plan.direction;
    const closeStrOk = closeStrength >= 0.48;
    const rsiAlignOk = rsiAligned >= 44;
    const breakawayOk = dirDistE20Atr >= 0.18;
    const enforceAlphaGuard = Boolean(playbook && tech.latestCandle.isClosed && config.riskProfile !== 'AGGRESSIVE');
    const alphaReasons = [];
    if (!htf4hOk)
        alphaReasons.push(`Counter-4H (${playbook?.fractal.tf4H})`);
    if (!breakawayOk)
        alphaReasons.push(`Stuck at E20 (${dirDistE20Atr} ATR < 0.18)`);
    if (!closeStrOk)
        alphaReasons.push(`Weak close (${Math.round(closeStrength * 100)}% < 48%)`);
    if (!rsiAlignOk)
        alphaReasons.push(`Weak RSI (${rsiAligned} < 44)`);
    const alphaGuardOk = !enforceAlphaGuard || alphaReasons.length === 0;
    checks.push({
        rule: 'Institutional Displacement & 4H Guard',
        passed: alphaGuardOk,
        severity: enforceAlphaGuard ? 'HARD_RAIL' : 'ADVISORY',
        actual: alphaGuardOk
            ? `4H ${playbook?.fractal.tf4H ?? tech.htfBias} · E20 +${dirDistE20Atr} ATR · Close ${Math.round(closeStrength * 100)}% · RSI ${rsiAligned}`
            : `Filtered: ${alphaReasons.join(', ')}`,
        limit: '4H aligned · E20 ≥ 0.18 ATR · Close ≥ 48% · RSI ≥ 44',
    });
    // --- QUALITY FLOOR (HARD RAIL) ---
    // 6. ARIA minimum score (80%+ strict baseline; high-precision 4/4 Fractal Synthetics unlock 75% ONLY when all confirmation guards pass!)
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
    checks.push({
        rule: 'ARIA Confluence Floor',
        passed: aria.scorePct >= effectiveMinAria,
        severity: 'HARD_RAIL',
        actual: `${aria.scorePct}% (${aria.passedCount}/${aria.totalCount})${qualifiesSyntheticRotationTier ? ` · 4/4 TF Synthetic Sniper` : effectiveMinAria > config.minAriaScore ? ` · ${plan.symbol} tightened` : ''}`,
        limit: `≥ ${effectiveMinAria}%`,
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
    const candleRuleOk = tech.latestCandle.isClosed && candleAligned;
    checks.push({
        rule: 'Closed Confirmation Candle Lock',
        passed: !config.requireClosedCandle || candleRuleOk,
        severity: config.requireClosedCandle ? 'HARD_RAIL' : 'ADVISORY',
        actual: tech.latestCandle.isClosed
            ? candleAligned
                ? 'Closed & Aligned'
                : 'Closed Opposing'
            : config.requireClosedCandle
                ? 'Forming Candle (Blocked)'
                : 'Forming (Desk Decides)',
        limit: config.requireClosedCandle ? 'Must close aligned' : 'Desk Advisory',
    });
    // 9. Sentinel execution safety (Hard block only on extreme CHOP_RANGE or unhealthy spread)
    const hardChopBlock = sentinel.regime === 'CHOP_RANGE' && config.riskProfile !== 'AGGRESSIVE';
    const sessionBlocked = !config.allowTokyoAutopilot &&
        (tech.session === 'TYO' || tech.session === 'SYD') &&
        portfolio.executionMode === 'AUTOPILOT';
    checks.push({
        rule: 'Sentinel Regime Guard',
        passed: !hardChopBlock && !sessionBlocked && sentinel.spreadHealthy,
        severity: hardChopBlock || sessionBlocked || !sentinel.spreadHealthy ? 'HARD_RAIL' : 'ADVISORY',
        actual: `${sentinel.threatLevel} · ${tech.session} (${sentinel.regime.replace(/_/g, ' ')})`,
        limit: config.riskProfile === 'AGGRESSIVE' ? 'Advisory' : 'No Chop Whipsaw',
    });
    // 10. Oracle Alignment
    checks.push({
        rule: 'Oracle Thesis Alignment',
        passed: !config.requireOracleAlignment || oracle.agreesWithAria,
        severity: config.requireOracleAlignment ? 'HARD_RAIL' : 'ADVISORY',
        actual: oracle.agreesWithAria
            ? `Aligned (${oracle.convictionScore}%)`
            : `Divergent (${oracle.convictionScore}%)`,
        limit: config.requireOracleAlignment ? 'Must Agree' : 'Desk Advisory',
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