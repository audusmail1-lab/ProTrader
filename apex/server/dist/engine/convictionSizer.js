import { getContractMultiplier } from './riskFirewall.js';
const BASELINE_RISK_PCT = 0.75;
const HARD_MAX_RISK_PCT = 1.4;
const DAILY_DRAWDOWN_THROTTLE_PCT = 40;
const MIN_PYRAMID_UNREALIZED_R = 1.15;
const PYRAMID_SCALE_MULTIPLIER = 0.5;
const TIER_SPEC = {
    STANDARD_A: {
        riskPct: 0.5,
        multiplier: 0.67,
        badge: 'A STANDARD',
    },
    HIGH_A_PLUS: {
        riskPct: 1.0,
        multiplier: 1.33,
        badge: 'A+ HIGH CONVICTION',
    },
    APEX_LOCK_A_PLUS_PLUS: {
        riskPct: 1.4,
        multiplier: 1.87,
        badge: 'A+++ APEX LOCK',
    },
};
// Joel $900->$26k verified ledger DNA elite instruments
const JOEL_DNA_ELITE_SYMBOLS = new Set([
    '1HZ50V',
    'BOOM1000',
    'JD25',
    'US100',
    'OTC_NDX',
    'USTEC',
]);
const JOEL_DNA_CORE_SYMBOLS = new Set([
    'XAU/USD',
    'BTC/USD',
    '1HZ100V',
    '1HZ75V',
    'R_75',
]);
function round2(n) {
    return Number(n.toFixed(2));
}
function getSymbolDecimals(symbol) {
    if (symbol.includes('JPY'))
        return 3;
    if (symbol === 'EUR/USD' || symbol === 'GBP/USD')
        return 5;
    if (symbol === 'R_50')
        return 4;
    return 2;
}
/**
 * Computes total remaining downside risk ($) across all open positions whose stop-loss
 * is NOT yet locked at Breakeven or better. Breakeven-locked trades carry $0 downside risk.
 */
export function computeOpenUnbreakevenedRiskDollars(openPositions = []) {
    let total = 0;
    for (const pos of openPositions) {
        if (pos.status !== 'OPEN')
            continue;
        const isBuy = pos.direction === 'BUY';
        const beLocked = isBuy
            ? pos.stopLoss >= pos.entryPrice
            : pos.stopLoss <= pos.entryPrice;
        if (beLocked)
            continue;
        const mult = getContractMultiplier(pos.symbol);
        const stopDist = Math.abs(pos.entryPrice - pos.stopLoss);
        const liveStopRisk = Number.isFinite(stopDist) && stopDist > 0 && pos.remainingSize > 0
            ? stopDist * pos.remainingSize * mult
            : pos.riskDollars;
        total += Math.max(0, Math.min(pos.riskDollars, liveStopRisk || pos.riskDollars));
    }
    return round2(total);
}
/**
 * Counts consecutive closed losses from the most recent real live trades in the journal.
 * Ignores historical seed entries (`jrn-seed-*`) so live streak protection stays honest.
 */
export function countRecentConsecutiveLosses(journalEntries, symbol) {
    const realClosed = journalEntries
        .filter((e) => !e.id.startsWith('jrn-seed-') &&
        e.action === 'EXECUTED' &&
        (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN') &&
        (!symbol || e.symbol === symbol))
        .sort((a, b) => (b.closedAt ?? b.timestamp) - (a.closedAt ?? a.timestamp));
    let streak = 0;
    for (const item of realClosed) {
        if (item.outcome === 'LOSS') {
            streak += 1;
        }
        else if (item.outcome === 'WIN') {
            break;
        }
        else {
            // Breakeven neither extends nor fully resets a loss streak unless a win occurs
            continue;
        }
    }
    return streak;
}
/**
 * Dynamic Multi-Pillar Fractional-Kelly Conviction Sizer.
 * Replaces flat 0.75% risk with 3 strictly bounded conviction tiers:
 *  - STANDARD_A:            0.50% risk (0.67x)
 *  - HIGH_A_PLUS:           1.00% risk (1.33x)
 *  - APEX_LOCK_A_PLUS_PLUS: 1.40% risk (1.87x)
 *
 * Non-negotiable capital preservation laws:
 *  1. Auto-throttles down to 0.50% (STANDARD_A) if daily drawdown > 40% of daily loss limit.
 *  2. Auto-throttles down to 0.50% (STANDARD_A) after a loss streak (>= 2 losses) or RESTRICTED policy.
 *  3. Strictly caps effective dollar risk so remaining daily loss headroom is NEVER breached.
 */
export function computeConvictionSizing(params) {
    const { symbol, direction, ariaScore, portfolio, riskConfig, playbook, lookahead, tickDelta, macroBias, orderFlowBias, newsSurpriseBias, newsSurpriseActive, symbolPolicy, recentConsecutiveLosses = 0, openPositions = [], vwapAligned = false, regimeEngineConfirmed = false, strategyEngine, entryPrice, stopLoss, } = params;
    const pillars = [];
    // Pillar 1: ARIA Confluence Score (0..22)
    const ariaPoints = ariaScore >= 90 ? 22 : ariaScore >= 85 ? 16 : ariaScore >= 80 ? 10 : 0;
    pillars.push({
        id: 'aria',
        label: 'ARIA Institutional Score',
        points: ariaPoints,
        maxPoints: 22,
        aligned: ariaScore >= 80,
        detail: ariaScore >= 90
            ? `Elite ${ariaScore}% ARIA confluence`
            : ariaScore >= 85
                ? `Strong ${ariaScore}% ARIA confluence`
                : ariaScore >= 80
                    ? `Baseline ${ariaScore}% ARIA floor met`
                    : `Sub-floor ARIA (${ariaScore}%)`,
    });
    // Pillar 2: 4/4 Fractal Multi-Timeframe Alignment (0..18)
    const fractalCount = playbook?.fractal?.alignedCount ?? 0;
    const fractalDom = playbook?.fractal?.dominantDirection ?? 'NEUTRAL';
    const fractal4of4 = fractalCount === 4 && fractalDom === direction;
    const fractal3of4 = fractalCount === 3 && fractalDom === direction;
    const fractalPoints = fractal4of4 ? 18 : fractal3of4 ? 9 : 0;
    pillars.push({
        id: 'fractal',
        label: '4/4 Fractal Alignment',
        points: fractalPoints,
        maxPoints: 18,
        aligned: fractal4of4 || fractal3of4,
        detail: fractal4of4
            ? `4/4 TF Fractal Lock (${direction})`
            : fractal3of4
                ? `3/4 TF Fractal alignment (${direction})`
                : `Fractal ${fractalCount}/4 (${fractalDom})`,
    });
    // Pillar 3: 5m Look-Ahead Micro-Structure Ignition (0..14)
    const micro5 = lookahead?.micro5m;
    const micro5Full = Boolean(micro5?.available && micro5.lookaheadTriggerReady && micro5.bias === direction);
    const micro5Partial = Boolean(!micro5Full &&
        micro5?.available &&
        micro5.bias === direction &&
        (micro5.latestStructType === 'BOS' ||
            micro5.latestStructType === 'CHoCH' ||
            micro5.brokePrev5mExtreme));
    const lookaheadPoints = micro5Full ? 14 : micro5Partial ? 8 : 0;
    pillars.push({
        id: 'lookahead_5m',
        label: '5m Look-Ahead Ignition',
        points: lookaheadPoints,
        maxPoints: 14,
        aligned: micro5Full || micro5Partial,
        detail: micro5Full
            ? `5m Micro-BOS Ignition firing (${direction})`
            : micro5Partial
                ? `5m micro-structure aligned (${micro5?.latestStructType ?? 'Break'})`
                : 'Awaiting 5m micro-structure ignition',
    });
    // Pillar 4: Deriv Tick-Delta OB Absorption / CVD Flow (0..14, -6 if strongly opposing)
    const td = tickDelta ?? lookahead?.tickDelta ?? null;
    const obAbsorption = Boolean(td?.absorptionDetected && td.absorptionSide === direction);
    const strongCvdAligned = Boolean(!obAbsorption &&
        td?.live &&
        td.bias === direction &&
        Math.abs(td.netDeltaPct) >= 22);
    const opposingCvd = Boolean(td?.live &&
        td.bias !== 'NEUTRAL' &&
        td.bias !== direction &&
        Math.abs(td.netDeltaPct) >= 35);
    const tickDeltaPoints = obAbsorption
        ? 14
        : strongCvdAligned
            ? 8
            : opposingCvd
                ? -6
                : 0;
    pillars.push({
        id: 'tick_delta_ob',
        label: 'Tick-Delta OB Absorption',
        points: tickDeltaPoints,
        maxPoints: 14,
        aligned: obAbsorption || strongCvdAligned,
        detail: obAbsorption
            ? `${direction} OB Absorption (${td.netDeltaPct > 0 ? '+' : ''}${td.netDeltaPct}% CVD)`
            : strongCvdAligned
                ? `Aligned live CVD (${td.netDeltaPct > 0 ? '+' : ''}${td.netDeltaPct}%)`
                : opposingCvd
                    ? `Opposing tick-delta pressure (${td.netDeltaPct}%)`
                    : 'Neutral tick microstructure',
    });
    // Pillar 5: Macro (DXY/US10Y) & BTC Order-Flow Alignment (0..12, -8 if opposing)
    const effOrderFlowBias = orderFlowBias ??
        (lookahead?.orderFlow?.active ? lookahead.orderFlow.bias : 'NEUTRAL');
    const effMacroBias = macroBias ??
        (lookahead?.leadLag?.active ? lookahead.leadLag.bias : 'NEUTRAL');
    const ofAligned = effOrderFlowBias === direction;
    const macroAligned = effMacroBias === direction;
    const ofOpposing = effOrderFlowBias !== 'NEUTRAL' && effOrderFlowBias !== direction;
    const macroOpposing = effMacroBias !== 'NEUTRAL' && effMacroBias !== direction;
    let macroFlowPoints = 0;
    let macroFlowDetail = 'Neutral macro / order-flow backdrop';
    if (ofAligned && macroAligned) {
        macroFlowPoints = 12;
        macroFlowDetail = `Macro + Order-Flow dual tailwind (${direction})`;
    }
    else if (ofAligned || macroAligned) {
        macroFlowPoints = 10;
        macroFlowDetail = ofAligned
            ? `Order-Flow aligned (${direction})`
            : `Macro DXY/US10Y lead aligned (${direction})`;
    }
    else if (ofOpposing || macroOpposing) {
        macroFlowPoints = -8;
        macroFlowDetail = 'Macro / Order-Flow headwind against trade direction';
    }
    pillars.push({
        id: 'macro_orderflow',
        label: 'Macro & BTC Order-Flow',
        points: macroFlowPoints,
        maxPoints: 12,
        aligned: ofAligned || macroAligned,
        detail: macroFlowDetail,
    });
    // Pillar 6: Economic News Surprise Alignment (0..8, -10 if opposing)
    const effNewsActive = newsSurpriseActive ?? Boolean(lookahead?.newsSurprise?.active);
    const effNewsBias = newsSurpriseBias ??
        (lookahead?.newsSurprise?.active ? lookahead.newsSurprise.bias : 'NEUTRAL');
    const newsAligned = effNewsActive && effNewsBias === direction;
    const newsOpposing = effNewsActive && effNewsBias !== 'NEUTRAL' && effNewsBias !== direction;
    const newsPoints = newsAligned ? 8 : newsOpposing ? -10 : 0;
    pillars.push({
        id: 'news_surprise',
        label: 'Macro News Surprise',
        points: newsPoints,
        maxPoints: 8,
        aligned: newsAligned,
        detail: newsAligned
            ? `Recent macro surprise confirms ${direction}`
            : newsOpposing
                ? `Opposing macro surprise (${effNewsBias})`
                : 'No conflicting macro surprise',
    });
    // Pillar 7: Joel $900->$26k DNA Elite Symbol Bonus (0..10)
    const symUpper = symbol.toUpperCase();
    const isJoelElite = JOEL_DNA_ELITE_SYMBOLS.has(symUpper);
    const isJoelCore = JOEL_DNA_CORE_SYMBOLS.has(symUpper);
    const dnaPoints = isJoelElite ? 10 : isJoelCore ? 5 : 2;
    pillars.push({
        id: 'joel_dna_symbol',
        label: 'Joel DNA Symbol Edge',
        points: dnaPoints,
        maxPoints: 10,
        aligned: isJoelElite || isJoelCore,
        detail: isJoelElite
            ? `${symbol} is a Joel #1 Edge Tier-1 instrument`
            : isJoelCore
                ? `${symbol} is a Tier-2 core liquidity instrument`
                : `${symbol} standard universe calibration`,
    });
    // Pillar 8: CORTEX Brain SymbolPolicy Health (-15..+8)
    const policyStatus = symbolPolicy?.status ?? 'ACTIVE';
    const policyPoints = policyStatus === 'ELITE'
        ? 8
        : policyStatus === 'ACTIVE'
            ? 2
            : policyStatus === 'TIGHTENED'
                ? -10
                : -15;
    pillars.push({
        id: 'brain_policy',
        label: 'CORTEX Symbol Policy Health',
        points: policyPoints,
        maxPoints: 8,
        aligned: policyStatus === 'ELITE' || policyStatus === 'ACTIVE',
        detail: symbolPolicy?.adaptationReason ??
            `SymbolPolicy=${policyStatus}`,
    });
    // Optional Pillar 9: Multi-Regime / Session VWAP Confluence Bonus (Wave 2 ready)
    if (vwapAligned || regimeEngineConfirmed) {
        const bonusPts = vwapAligned && regimeEngineConfirmed ? 6 : 4;
        pillars.push({
            id: 'regime_vwap',
            label: 'Regime & Session VWAP Confluence',
            points: bonusPts,
            maxPoints: 6,
            aligned: true,
            detail: vwapAligned && regimeEngineConfirmed
                ? 'Multi-Regime Engine + Session VWAP/POC aligned'
                : vwapAligned
                    ? 'Session VWAP / Value Area aligned'
                    : 'Multi-Regime confirmation active',
        });
    }
    // Optional Pillar 10: Engine-Edge Calibration (v181-B: Engine B PF 2.40 OOS gets 1.00% A+ priority!)
    if (strategyEngine === 'SWEEP_RECLAIM') {
        pillars.push({
            id: 'strategy_engine_edge',
            label: 'Engine B Sweep-Reclaim Edge',
            points: 14,
            maxPoints: 14,
            aligned: true,
            detail: 'Failed-auction Sweep & Reclaim (PF 2.40 OOS — 1.00% A+ priority)',
        });
    }
    const rawScore = pillars.reduce((sum, p) => sum + p.points, 0);
    const convictionScore = Math.max(0, Math.min(100, Math.round(rawScore)));
    const alignedPillarsCount = pillars.filter((p) => p.aligned).length;
    // Determine unthrottled raw conviction tier (v181-B Engine-Edge Weighting)
    let rawTier = 'STANDARD_A';
    if (convictionScore >= 74 &&
        ariaScore >= 85 &&
        alignedPillarsCount >= 5 &&
        !newsOpposing) {
        rawTier = 'APEX_LOCK_A_PLUS_PLUS';
    }
    else if (strategyEngine === 'SWEEP_RECLAIM') {
        if (!newsOpposing && ariaScore >= 76) {
            rawTier = 'HIGH_A_PLUS';
        }
    }
    else if (strategyEngine === 'TREND_CONTINUATION') {
        if (convictionScore >= 60 && ariaScore >= 80 && alignedPillarsCount >= 4) {
            rawTier = 'HIGH_A_PLUS';
        }
    }
    else if (convictionScore >= 50 && ariaScore >= 80 && alignedPillarsCount >= 3) {
        rawTier = 'HIGH_A_PLUS';
    }
    // Apply non-negotiable Capital Preservation Auto-Throttles
    const maxDailyLoss = Math.max(1, riskConfig?.maxDailyLossDollars ?? portfolio.dailyLossLimit ?? 192.05);
    const dailyLossUsed = Math.abs(Math.min(0, portfolio.todayPnl));
    const dailyDrawdownUsedPct = round2((dailyLossUsed / maxDailyLoss) * 100);
    const remainingFractionPct = round2((Math.max(0, portfolio.dailyLossRemaining) / maxDailyLoss) * 100);
    let effectiveTier = rawTier;
    const throttleReasons = [];
    if (portfolio.killSwitchEngaged) {
        effectiveTier = 'STANDARD_A';
        throttleReasons.push('Kill switch engaged — conviction scaling locked to minimum');
    }
    if (dailyDrawdownUsedPct > DAILY_DRAWDOWN_THROTTLE_PCT ||
        remainingFractionPct < 100 - DAILY_DRAWDOWN_THROTTLE_PCT) {
        if (effectiveTier !== 'STANDARD_A') {
            effectiveTier = 'STANDARD_A';
        }
        throttleReasons.push(`Daily drawdown ${dailyDrawdownUsedPct}% > ${DAILY_DRAWDOWN_THROTTLE_PCT}% limit — auto-throttled to 0.50% defensive sizing`);
    }
    const maxLossStreak = Math.max(recentConsecutiveLosses, symbolPolicy?.consecutiveLosses ?? 0);
    if (maxLossStreak >= 2) {
        if (effectiveTier !== 'STANDARD_A') {
            effectiveTier = 'STANDARD_A';
        }
        throttleReasons.push(`Loss streak (${maxLossStreak} consecutive losses) — auto-throttled to 0.50% defensive sizing`);
    }
    if (policyStatus === 'RESTRICTED') {
        if (effectiveTier !== 'STANDARD_A') {
            effectiveTier = 'STANDARD_A';
        }
        throttleReasons.push(`CORTEX policy RESTRICTED on ${symbol} — locked to 0.50% sizing`);
    }
    else if (policyStatus === 'TIGHTENED' &&
        effectiveTier === 'APEX_LOCK_A_PLUS_PLUS') {
        effectiveTier = 'HIGH_A_PLUS';
        throttleReasons.push(`CORTEX policy TIGHTENED on ${symbol} — capped at HIGH_A_PLUS (1.00%)`);
    }
    // JD25 Jump-Discontinuity Variance Guard (#31): cap JD25 at 0.50% STANDARD_A until proven positive live edge
    if (symUpper === 'JD25' &&
        !((symbolPolicy?.liveTrades ?? 0) >= 3 && (symbolPolicy?.liveExpectancyR ?? 0) > 0.25)) {
        if (effectiveTier !== 'STANDARD_A') {
            effectiveTier = 'STANDARD_A';
        }
        throttleReasons.push('JD25 jump-variance guard — capped at STANDARD_A (0.50%) until ≥3 live trades with >+0.25R expectancy');
    }
    const throttled = throttleReasons.length > 0;
    const spec = TIER_SPEC[effectiveTier];
    const baseRiskPct = riskConfig?.riskPerTradePct ?? BASELINE_RISK_PCT;
    // Preserve exact 0.50% / 1.00% / 1.40% at 0.75% baseline; scale proportionally if operator uses a smaller account risk base
    const tierScaledRiskPct = Math.abs(baseRiskPct - BASELINE_RISK_PCT) < 0.005
        ? spec.riskPct
        : Math.min(HARD_MAX_RISK_PCT, round2(baseRiskPct * spec.multiplier));
    const safeEquity = Math.max(100, portfolio.equity);
    const desiredRiskDollars = round2(safeEquity * (tierScaledRiskPct / 100));
    // HARD DAILY LOSS HEADROOM CAP (includes open un-breakevened portfolio risk per Invariant #2!):
    // Never allow realized daily loss + open un-breakevened stop risk + new trade risk to breach daily loss limit.
    const openUnbreakevenedRiskDollars = computeOpenUnbreakevenedRiskDollars(openPositions);
    const rawRemaining = Math.max(0, round2(portfolio.dailyLossRemaining - openUnbreakevenedRiskDollars));
    const safeHeadroomCapDollars = round2(rawRemaining * 0.9);
    let effectiveRiskDollars = desiredRiskDollars;
    let effectiveRiskPct = tierScaledRiskPct;
    let effectiveMultiplier = spec.multiplier;
    let headroomCapped = false;
    if (portfolio.killSwitchEngaged || rawRemaining <= 0) {
        effectiveRiskDollars = 0;
        effectiveRiskPct = 0;
        effectiveMultiplier = 0;
        headroomCapped = true;
        if (!throttleReasons.some((r) => r.includes('headroom'))) {
            throttleReasons.push('Zero daily loss headroom remaining — $0 risk permitted');
        }
    }
    else if (desiredRiskDollars > safeHeadroomCapDollars) {
        effectiveRiskDollars = safeHeadroomCapDollars;
        effectiveRiskPct = round2((effectiveRiskDollars / safeEquity) * 100);
        effectiveMultiplier = round2(effectiveRiskPct / Math.max(baseRiskPct, 0.01));
        headroomCapped = true;
        throttleReasons.push(`Daily loss headroom cap engaged ($${effectiveRiskDollars.toFixed(2)} max ≤ 90% of $${rawRemaining.toFixed(2)} remaining)`);
        if (effectiveRiskPct < 0.9 && effectiveTier === 'APEX_LOCK_A_PLUS_PLUS') {
            effectiveTier = effectiveRiskPct >= 0.65 ? 'HIGH_A_PLUS' : 'STANDARD_A';
        }
        else if (effectiveRiskPct < 0.65 && effectiveTier === 'HIGH_A_PLUS') {
            effectiveTier = 'STANDARD_A';
        }
    }
    // Optional lot size calculation when entry & stop are supplied
    let recommendedLotSize = null;
    if (typeof entryPrice === 'number' &&
        typeof stopLoss === 'number' &&
        Number.isFinite(entryPrice) &&
        Number.isFinite(stopLoss) &&
        Math.abs(entryPrice - stopLoss) > 1e-8 &&
        effectiveRiskDollars > 0) {
        const riskDist = Math.abs(entryPrice - stopLoss);
        const mult = getContractMultiplier(symbol);
        const rawLots = effectiveRiskDollars / Math.max(riskDist * mult, 1e-8);
        recommendedLotSize = round2(Math.max(0.01, Math.min(5.0, rawLots)));
    }
    const finalSpec = TIER_SPEC[effectiveTier];
    const summary = `${finalSpec.badge} (${effectiveRiskPct.toFixed(2)}% · ${effectiveMultiplier.toFixed(2)}x · $${effectiveRiskDollars.toFixed(2)}) — ` +
        `Score ${convictionScore}/100 (${alignedPillarsCount}/${pillars.length} pillars)` +
        (throttled || headroomCapped ? ` · Guard: ${throttleReasons[0]}` : '');
    return {
        tier: effectiveTier,
        rawTier,
        badge: finalSpec.badge,
        convictionScore,
        alignedPillarsCount,
        totalPillarsEvaluated: pillars.length,
        baseRiskPct,
        riskPct: effectiveRiskPct,
        multiplier: effectiveMultiplier,
        riskDollars: effectiveRiskDollars,
        recommendedLotSize,
        throttled: throttled || headroomCapped,
        throttleReasons,
        headroomCapped,
        openUnbreakevenedRiskDollars,
        dailyDrawdownUsedPct,
        pillars,
        summary,
    };
}
/**
 * STRICT WINNER-ONLY HOUSE-MONEY PYRAMID GUARD.
 *
 * Joel $900->$26k Ledger Law:
 *   - NEVER, under ANY circumstance, approves adding to a losing or un-breakevened position!
 *   - ONLY approves a 0.50x house-money scale-in when ALL gates pass:
 *       (a) Existing position on that symbol is ALREADY locked risk-free at Breakeven or better
 *           (SL >= entry for BUY / SL <= entry for SELL) AND unrealizedR >= 1.15R
 *       (b) Max 1 pyramid leg per position (never stacks infinitely)
 *       (c) Fresh 5m/15m trend continuation confirmation aligned with the open winner
 *       (d) Hard Iron Stop-Loss attached to the add-on leg + healthy daily loss headroom
 */
export function evaluateWinnerPyramidOpportunity(params) {
    const { symbol, direction, position, currentPrice, existingPyramidLegs = 0, portfolio, riskConfig, lookahead, tech, fresh5mConfirmation, fresh15mConfirmation, proposedStopLoss, maxPyramidLegs = 1, } = params;
    const checks = [];
    const isBuy = direction === 'BUY';
    const decimals = getSymbolDecimals(symbol);
    const roundP = (v) => Number(v.toFixed(decimals));
    // Gate 1: Valid Open Base Winner Position on Same Symbol & Direction
    const hasValidPos = Boolean(position &&
        position.status === 'OPEN' &&
        position.symbol === symbol &&
        position.direction === direction &&
        Number.isFinite(position.entryPrice) &&
        Number.isFinite(position.stopLoss) &&
        Number.isFinite(position.originalStopLoss) &&
        Number.isFinite(currentPrice) &&
        Math.abs(position.entryPrice - position.originalStopLoss) > 1e-8);
    checks.push({
        rule: 'Open Base Position & Iron Original Stop',
        passed: hasValidPos,
        actual: position
            ? `${position.symbol} ${position.direction} (${position.status})`
            : 'No open position',
        required: `OPEN ${symbol} ${direction} with valid original SL`,
    });
    if (!hasValidPos || !position) {
        return {
            approved: false,
            scaleMultiplier: 0,
            riskPct: 0,
            riskDollars: 0,
            proposedLotSize: 0,
            proposedStopLoss: null,
            unrealizedR: 0,
            houseMoneyLockedR: 0,
            blockedBy: checks.filter((c) => !c.passed).map((c) => c.rule),
            checks,
            rationale: `Pyramid REJECTED: No qualifying open ${direction} position on ${symbol}.`,
        };
    }
    const initialRiskDist = Math.abs(position.entryPrice - position.originalStopLoss);
    // Compute live unrealized R strictly from entry -> currentPrice (never blindly trust stale fields!)
    const priceDelta = isBuy
        ? currentPrice - position.entryPrice
        : position.entryPrice - currentPrice;
    const computedUnrealizedR = round2(priceDelta / initialRiskDist);
    // Locked profit in R from entry -> stopLoss (>= 0 means risk-free at BE or better!)
    const lockedDist = isBuy
        ? position.stopLoss - position.entryPrice
        : position.entryPrice - position.stopLoss;
    const houseMoneyLockedR = round2(lockedDist / initialRiskDist);
    // Gate 2: STRICT Anti-Averaging-Down Lock — Position MUST be in profit & >= 1.15R
    const strictlyInProfit = priceDelta > 0 &&
        computedUnrealizedR >= MIN_PYRAMID_UNREALIZED_R &&
        position.unrealizedPnl > 0;
    checks.push({
        rule: 'Anti-Averaging-Down Lock (Unrealized ≥ +1.15R)',
        passed: strictlyInProfit,
        actual: `${computedUnrealizedR >= 0 ? '+' : ''}${computedUnrealizedR.toFixed(2)}R (uPnL $${position.unrealizedPnl.toFixed(2)})`,
        required: `Strictly profitable & ≥ +${MIN_PYRAMID_UNREALIZED_R.toFixed(2)}R`,
    });
    // Gate 3: Risk-Free Breakeven Lock Verified (SL >= entry for BUY / SL <= entry for SELL)
    const isBreakevenOrBetter = isBuy
        ? position.stopLoss >= position.entryPrice
        : position.stopLoss <= position.entryPrice;
    checks.push({
        rule: 'Risk-Free Breakeven Lock (SL ≥ Entry BUY / SL ≤ Entry SELL)',
        passed: isBreakevenOrBetter,
        actual: `SL ${position.stopLoss} vs Entry ${position.entryPrice} (${houseMoneyLockedR >= 0 ? '+' : ''}${houseMoneyLockedR.toFixed(2)}R locked)`,
        required: isBuy
            ? `SL ≥ ${position.entryPrice}`
            : `SL ≤ ${position.entryPrice}`,
    });
    // Gate 4: Max 1 Pyramid Leg Cap (never stacks infinitely)
    const safeMaxLegs = Math.min(1, Math.max(1, maxPyramidLegs)); // Hard-enforce max 1 pyramid leg
    const legCapOk = existingPyramidLegs < safeMaxLegs;
    checks.push({
        rule: 'Max 1 Pyramid Leg Per Position',
        passed: legCapOk,
        actual: `${existingPyramidLegs} active pyramid leg(s)`,
        required: `< ${safeMaxLegs} pyramid leg`,
    });
    // Gate 5: Fresh 5m / 15m Trend Continuation Confirmation Aligned with Winner
    const derived5m = Boolean(lookahead?.micro5m?.available &&
        lookahead.micro5m.bias === direction &&
        (lookahead.micro5m.lookaheadTriggerReady ||
            lookahead.micro5m.latestStructType === 'BOS' ||
            lookahead.micro5m.brokePrev5mExtreme));
    const derived15m = Boolean(tech &&
        tech.ltfBias === direction &&
        tech.emaStack === (isBuy ? 'BULLISH' : 'BEARISH') &&
        (isBuy
            ? tech.latestCandle.close > tech.latestCandle.open
            : tech.latestCandle.close < tech.latestCandle.open));
    const has5m = fresh5mConfirmation ?? derived5m;
    const has15m = fresh15mConfirmation ?? derived15m;
    const continuationConfirmed = has5m || has15m;
    checks.push({
        rule: 'Fresh 5m/15m Trend Continuation Confirmation',
        passed: continuationConfirmed,
        actual: continuationConfirmed
            ? `${has5m ? '5m BOS/Ignition' : ''}${has5m && has15m ? ' + ' : ''}${has15m ? '15m Continuation' : ''} (${direction})`
            : 'No fresh aligned 5m/15m continuation confirmation',
        required: `Aligned 5m or 15m ${direction} continuation`,
    });
    // Gate 6: Hard Iron Stop-Loss on Pyramid Add-On (never unstopped!)
    const atr = tech?.atr14 && tech.atr14 > 0 ? tech.atr14 : initialRiskDist;
    let computedAddOnSl = null;
    if (proposedStopLoss !== undefined && proposedStopLoss !== null) {
        const validSide = typeof proposedStopLoss === 'number' &&
            Number.isFinite(proposedStopLoss) &&
            (isBuy ? proposedStopLoss < currentPrice : proposedStopLoss > currentPrice);
        if (validSide) {
            computedAddOnSl = roundP(proposedStopLoss);
        }
    }
    else {
        // Default structural stop: anchor at max(entryPrice, currentPrice - 1.15 * ATR) for BUY
        // so the add-on always has a crisp hard Iron Stop-Loss!
        const rawSl = isBuy
            ? Math.max(position.entryPrice, currentPrice - atr * 1.15)
            : Math.min(position.entryPrice, currentPrice + atr * 1.15);
        const validSide = isBuy ? rawSl < currentPrice : rawSl > currentPrice;
        if (validSide) {
            computedAddOnSl = roundP(rawSl);
        }
    }
    const hasIronSl = computedAddOnSl !== null;
    checks.push({
        rule: 'Add-On Iron Stop-Loss Attached',
        passed: hasIronSl,
        actual: hasIronSl ? `Hard SL @ ${computedAddOnSl}` : 'Missing/invalid stop loss',
        required: isBuy ? `SL < ${currentPrice}` : `SL > ${currentPrice}`,
    });
    // Gate 7: Daily Loss Headroom & Drawdown Safety
    const maxDailyLoss = Math.max(1, riskConfig?.maxDailyLossDollars ?? portfolio.dailyLossLimit ?? 192.05);
    const dailyDrawdownPct = round2((Math.abs(Math.min(0, portfolio.todayPnl)) / maxDailyLoss) * 100);
    const desiredAddOnRiskDollars = round2(position.riskDollars * PYRAMID_SCALE_MULTIPLIER);
    const accountHealthy = !portfolio.killSwitchEngaged &&
        dailyDrawdownPct <= DAILY_DRAWDOWN_THROTTLE_PCT &&
        portfolio.dailyLossRemaining >= desiredAddOnRiskDollars * 1.25;
    checks.push({
        rule: 'Account Headroom & Drawdown Shield',
        passed: accountHealthy,
        actual: portfolio.killSwitchEngaged
            ? 'Kill Switch Engaged'
            : `DD ${dailyDrawdownPct}% · Headroom $${portfolio.dailyLossRemaining.toFixed(2)}`,
        required: `DD ≤ ${DAILY_DRAWDOWN_THROTTLE_PCT}% & Headroom ≥ $${(desiredAddOnRiskDollars * 1.25).toFixed(2)}`,
    });
    const blockedBy = checks.filter((c) => !c.passed).map((c) => c.rule);
    if (blockedBy.length > 0 || computedAddOnSl === null) {
        return {
            approved: false,
            scaleMultiplier: 0,
            riskPct: 0,
            riskDollars: 0,
            proposedLotSize: 0,
            proposedStopLoss: computedAddOnSl,
            unrealizedR: computedUnrealizedR,
            houseMoneyLockedR,
            blockedBy,
            checks,
            rationale: `Winner Pyramid BLOCKED on ${symbol} ${direction}: ${blockedBy.join(' | ')}.`,
        };
    }
    // Compute safe 0.50x add-on risk & lot size
    const addOnRiskDollars = round2(Math.min(desiredAddOnRiskDollars, portfolio.dailyLossRemaining * 0.5));
    const safeEquity = Math.max(100, portfolio.equity);
    const addOnRiskPct = round2((addOnRiskDollars / safeEquity) * 100);
    const addOnStopDist = Math.abs(currentPrice - computedAddOnSl);
    const mult = getContractMultiplier(symbol);
    const rawAddOnLots = addOnRiskDollars / Math.max(addOnStopDist * mult, 1e-8);
    const maxAddOnLots = round2(Math.max(0.01, position.lotSize * PYRAMID_SCALE_MULTIPLIER));
    const proposedLotSize = round2(Math.max(0.01, Math.min(maxAddOnLots, rawAddOnLots)));
    return {
        approved: true,
        scaleMultiplier: PYRAMID_SCALE_MULTIPLIER,
        riskPct: addOnRiskPct,
        riskDollars: addOnRiskDollars,
        proposedLotSize,
        proposedStopLoss: computedAddOnSl,
        unrealizedR: computedUnrealizedR,
        houseMoneyLockedR,
        blockedBy: [],
        checks,
        rationale: `APPROVED 0.50x House-Money Winner Pyramid on ${symbol} ${direction}: ` +
            `Base locked at ${houseMoneyLockedR >= 0 ? '+' : ''}${houseMoneyLockedR.toFixed(2)}R (BE+ safe) with +${computedUnrealizedR.toFixed(2)}R open profit. ` +
            `Add ${proposedLotSize} lots ($${addOnRiskDollars.toFixed(2)} / ${addOnRiskPct.toFixed(2)}% risk) with hard Iron SL @ ${computedAddOnSl}.`,
    };
}
//# sourceMappingURL=convictionSizer.js.map