import { aggregateTo1H, computeAtr14, computeEmaSeries, getTypicalSpread, } from './smcEngine.js';
import { computeSessionVwapAndProfile } from './regimeEngines.js';
import { getContractMultiplier } from './riskFirewall.js';
/**
 * 90-Day Real-Data Stress-Tested Sweep Reclaim Trap Symbols (v202).
 * Gate: 90d PF > 1.05 at 1.0x spread, PF >= 1.00 at 1.5x spread, and >= 2/3 months positive.
 * 1HZ50V passed 3/3 months (with WICK>=0.45: N=336, WR 32.7%, PF 1.26, +45.4R, t=+1.86).
 * Pruned after 90d stress test: R_50 (-31.7R), 1HZ100V (-20.1R), R_100 (-9.2R).
 */
export const PROVEN_SWEEP_SYMBOLS = ['1HZ50V'];
// v203 Paper-Watch candidate sleeves (strictly gated off live broker accounts until t >= 2.0 forward live)
export const PAPER_WATCH_JUMP_SYMBOLS = ['JD25'];
export const SESSION_BREAKOUT_SHADOW_SYMBOLS = ['XAU/USD', 'BTC/USD', 'GBP/USD'];
function getPriceDecimals(symbol) {
    if (symbol.includes('JPY') || symbol === 'BOOM1000' || symbol === 'XAG/USD')
        return 3;
    if (symbol === 'EUR/USD' || symbol === 'GBP/USD')
        return 5;
    if (symbol === 'R_50')
        return 4;
    return 2;
}
function roundPx(value, dec) {
    return Number(value.toFixed(dec));
}
function computeKaufmanEfficiencyRatio(candles, period = 14) {
    if (candles.length < period + 1)
        return 0;
    const end = candles.length - 1;
    const start = end - period;
    const netMove = Math.abs(candles[end].close - candles[start].close);
    let sumPath = 0;
    for (let i = start + 1; i <= end; i++) {
        sumPath += Math.abs(candles[i].close - candles[i - 1].close);
    }
    if (sumPath <= 1e-9)
        return 0;
    return Number(Math.max(0, Math.min(1, netMove / sumPath)).toFixed(3));
}
function computeVolatilityPercentile(candles, window = 80) {
    if (candles.length < 20)
        return { currentPct: 50, minRecent5Pct: 50 };
    const startIdx = Math.max(15, candles.length - window);
    const atrs = [];
    for (let i = startIdx; i < candles.length; i++) {
        const slice = candles.slice(Math.max(0, i - 14), i + 1);
        atrs.push(computeAtr14(slice));
    }
    if (atrs.length < 5)
        return { currentPct: 50, minRecent5Pct: 50 };
    const rankOf = (val) => {
        let below = 0;
        for (const a of atrs) {
            if (a <= val)
                below += 1;
        }
        return Number(((below / atrs.length) * 100).toFixed(1));
    };
    const currentPct = rankOf(atrs[atrs.length - 1]);
    const recent5 = atrs.slice(-Math.min(6, atrs.length), -1);
    const minRecent5Pct = recent5.length > 0 ? Math.min(...recent5.map(rankOf)) : currentPct;
    return { currentPct, minRecent5Pct };
}
function computeDealingRange(candles, price, lookback = 48, dec = 2) {
    const win = candles.slice(-Math.min(candles.length, lookback));
    const high = Math.max(...win.map((c) => c.high));
    const low = Math.min(...win.map((c) => c.low));
    const span = Math.max(high - low, 1e-6);
    const positionPct = Number(Math.max(0, Math.min(100, ((price - low) / span) * 100)).toFixed(1));
    const equilibrium = roundPx((high + low) / 2, dec);
    let zone = 'EQUILIBRIUM';
    if (positionPct < 28)
        zone = 'DEEP_DISCOUNT';
    else if (positionPct < 45)
        zone = 'DISCOUNT';
    else if (positionPct <= 55)
        zone = 'EQUILIBRIUM';
    else if (positionPct <= 72)
        zone = 'PREMIUM';
    else
        zone = 'DEEP_PREMIUM';
    return {
        high: roundPx(high, dec),
        low: roundPx(low, dec),
        equilibrium,
        positionPct,
        zone,
        inBullOte: positionPct >= 21.4 && positionPct <= 38.2,
        inBearOte: positionPct >= 61.8 && positionPct <= 78.6,
    };
}
function detectFlippedBreakers(orderBlocks) {
    const breakers = [];
    for (const ob of orderBlocks) {
        if (!ob.broken)
            continue;
        breakers.push({
            id: `brk-${ob.id}`,
            // Broken bearish -OB becomes bullish Breaker support; broken bullish +OB becomes bearish Breaker resistance
            direction: ob.type === '-OB' ? 'BUY' : 'SELL',
            high: ob.high,
            low: ob.low,
            mid: ob.mid,
            originTime: ob.originTime,
        });
    }
    return breakers.slice(-6);
}
function computeDisplacementScore(closedBars, atr, unfilledFvgsCount) {
    const last3 = closedBars.slice(-3);
    if (last3.length === 0)
        return 0;
    let score = 0;
    let maxImpulse = 0;
    let maxBodyRatio = 0;
    for (const c of last3) {
        const rng = Math.max(c.high - c.low, 1e-6);
        const body = Math.abs(c.close - c.open);
        const ratio = body / rng;
        const imp = rng / Math.max(atr, 1e-6);
        if (ratio > maxBodyRatio)
            maxBodyRatio = ratio;
        if (imp > maxImpulse)
            maxImpulse = imp;
    }
    if (maxBodyRatio >= 0.7)
        score += 40;
    else if (maxBodyRatio >= 0.58)
        score += 28;
    else if (maxBodyRatio >= 0.45)
        score += 12;
    if (maxImpulse >= 1.35)
        score += 35;
    else if (maxImpulse >= 1.0)
        score += 25;
    else if (maxImpulse >= 0.75)
        score += 10;
    if (unfilledFvgsCount > 0)
        score += 25;
    return Math.min(100, score);
}
function getClosedBars(candles) {
    if (candles.length === 0)
        return [];
    const last = candles[candles.length - 1];
    if (last.isClosed || candles.length === 1)
        return candles;
    return candles.slice(0, -1);
}
function barIbs(c) {
    const rng = Math.max(c.high - c.low, 1e-9);
    return (c.close - c.low) / rng;
}
function emptySetup() {
    return {
        id: 'NONE',
        direction: 'NEUTRAL',
        confidence: 0,
        entryPrice: 0,
        stopLoss: 0,
        target1: 0,
        target2: 0,
        roomR: 0,
        spreadToStopRatio: 0,
        rationale: 'No qualified market-mechanics setup meeting structural R:R and spread-cost rails.',
    };
}
/**
 * Unified Market Mechanics Engine (100% Symbol-Agnostic — Zero Anti-Synthetic Bias).
 * Classifies auction state, dealing range (Premium/Discount/OTE), flipped breakers,
 * volatility regime compression/expansion, and generates exact structural setups.
 */
export function analyzeMarketMechanics(symbol, candles, tech) {
    const closed = getClosedBars(candles);
    const dec = getPriceDecimals(symbol);
    const atr = Math.max(tech.atr14 || computeAtr14(closed), 1e-6);
    const spread = getTypicalSpread(symbol);
    const vwapProfile = computeSessionVwapAndProfile(closed);
    const last = closed[closed.length - 1] ?? tech.latestCandle;
    const price = last.close;
    const efficiencyRatio = computeKaufmanEfficiencyRatio(closed, 14);
    const { currentPct: volatilityPercentile, minRecent5Pct } = computeVolatilityPercentile(closed, 80);
    const dealingRange = computeDealingRange(closed, price, 48, dec);
    const breakerZones = detectFlippedBreakers(tech.orderBlocks);
    const freshOrderBlocks = tech.orderBlocks.filter((o) => !o.broken && !o.mitigated);
    const unfilledFvgs = tech.fvgs.filter((f) => !f.filled);
    const displacementScore = computeDisplacementScore(closed, atr, unfilledFvgs.length);
    const lastRange = Math.max(last.high - last.low, 1e-6);
    const lastIbs = barIbs(last);
    const lastBodyRatio = Math.abs(last.close - last.open) / lastRange;
    const distFromEma20Atr = Math.abs(price - tech.ema20) / atr;
    const upperWickRatio = (last.high - Math.max(last.open, last.close)) / lastRange;
    const lowerWickRatio = (Math.min(last.open, last.close) - last.low) / lastRange;
    // Exhaustion climax check
    const climaxUp = price > tech.ema20 && distFromEma20Atr > 2.2 && lastRange > 1.8 * atr && lastIbs < 0.28;
    const climaxDown = price < tech.ema20 && distFromEma20Atr > 2.2 && lastRange > 1.8 * atr && lastIbs > 0.72;
    const climaxExhaustion = climaxUp || climaxDown;
    // External 20-bar high/low sweep detection (evaluated against closed bars BEFORE latest bar)
    const sweepLookback = closed.slice(-21, -1);
    const extHigh20 = sweepLookback.length >= 10 ? Math.max(...sweepLookback.map((c) => c.high)) : last.high;
    const extLow20 = sweepLookback.length >= 10 ? Math.min(...sweepLookback.map((c) => c.low)) : last.low;
    const highPierceAtr = (last.high - extHigh20) / atr;
    const lowPierceAtr = (extLow20 - last.low) / atr;
    const bearSweep = sweepLookback.length >= 10 &&
        highPierceAtr >= 0.05 &&
        highPierceAtr <= 0.9 &&
        last.close < extHigh20 &&
        upperWickRatio >= 0.45;
    const bullSweep = sweepLookback.length >= 10 &&
        lowPierceAtr >= 0.05 &&
        lowPierceAtr <= 0.9 &&
        last.close > extLow20 &&
        lowerWickRatio >= 0.45;
    // Auction state classifier (symbol-agnostic)
    let auctionState = 'BALANCED_ROTATION';
    if (climaxExhaustion) {
        auctionState = 'EXHAUSTION_CLIMAX';
    }
    else if (bearSweep || bullSweep) {
        auctionState = 'LIQUIDITY_TRAP_REVERSAL';
    }
    else if ((efficiencyRatio >= 0.3 &&
        (vwapProfile.pricePosition === 'ABOVE_VAH' || vwapProfile.pricePosition === 'BELOW_VAL')) ||
        (tech.emaStack !== 'FLAT' && tech.htfBias !== 'NEUTRAL' && displacementScore >= 55 && efficiencyRatio >= 0.24)) {
        auctionState = 'IMBALANCED_EXPANSION';
    }
    // Helper: validate cost cap (<=14% spread-to-stop) & structural room (>= minRoomR)
    const validateSetup = (id, direction, rawSl, rawT2, minRoomR, confidence, rationale, sweptLevel) => {
        const isBuy = direction === 'BUY';
        const stopLoss = roundPx(rawSl, dec);
        const riskDist = isBuy ? price - stopLoss : stopLoss - price;
        if (!Number.isFinite(riskDist) || riskDist < atr * 0.45 || riskDist > atr * 3.5) {
            return null;
        }
        const spreadToStopRatio = Number((spread / riskDist).toFixed(4));
        if (spreadToStopRatio > 0.14)
            return null;
        const structuralDist = isBuy ? rawT2 - price : price - rawT2;
        const rawRoomR = structuralDist / riskDist;
        if (rawRoomR < minRoomR)
            return null;
        const target1 = roundPx(isBuy ? price + riskDist * 1.5 : price - riskDist * 1.5, dec);
        const target2 = roundPx(isBuy
            ? Math.max(rawT2, price + riskDist * Math.max(minRoomR, 1.8))
            : Math.min(rawT2, price - riskDist * Math.max(minRoomR, 1.8)), dec);
        return {
            id,
            direction,
            confidence: Math.min(99, Math.round(confidence)),
            entryPrice: roundPx(price, dec),
            stopLoss,
            target1,
            target2,
            roomR: Number(rawRoomR.toFixed(2)),
            spreadToStopRatio,
            ...(sweptLevel !== undefined ? { sweptLevel: roundPx(sweptLevel, dec) } : {}),
            rationale,
        };
    };
    let bestSetup = null;
    // 1. SWEEP_RECLAIM_TRAP (highest-clarity institutional liquidity trap)
    if (bullSweep && !bestSetup) {
        const target = Math.max(vwapProfile.poc, dealingRange.equilibrium, extHigh20 * 0.5 + last.close * 0.5);
        bestSetup = validateSetup('SWEEP_RECLAIM_TRAP', 'BUY', last.low - atr * 0.25, Math.max(target, price + (price - (last.low - atr * 0.25)) * 1.8), 1.6, 78 + Math.min(18, Math.round(lowerWickRatio * 28)), `Swept 20-bar low ${roundPx(extLow20, dec)} by ${lowPierceAtr.toFixed(2)} ATR and reclaimed with ${(lowerWickRatio * 100).toFixed(0)}% rejection wick.`, extLow20);
    }
    else if (bearSweep && !bestSetup) {
        const target = Math.min(vwapProfile.poc, dealingRange.equilibrium, extLow20 * 0.5 + last.close * 0.5);
        bestSetup = validateSetup('SWEEP_RECLAIM_TRAP', 'SELL', last.high + atr * 0.25, Math.min(target, price - (last.high + atr * 0.25 - price) * 1.8), 1.6, 78 + Math.min(18, Math.round(upperWickRatio * 28)), `Swept 20-bar high ${roundPx(extHigh20, dec)} by ${highPierceAtr.toFixed(2)} ATR and rejected back inside with ${(upperWickRatio * 100).toFixed(0)}% upper wick.`, extHigh20);
    }
    // 2. BREAKER_DISPLACEMENT (pullback continuation in imbalanced expansion)
    if (!bestSetup && auctionState === 'IMBALANCED_EXPANSION' && tech.htfBias !== 'NEUTRAL') {
        const dir = tech.htfBias === 'BUY' ? 'BUY' : 'SELL';
        const isBuy = dir === 'BUY';
        const prev3 = closed.slice(-4, -1);
        const pullbackAligned = isBuy
            ? (dealingRange.zone === 'DEEP_DISCOUNT' || dealingRange.zone === 'DISCOUNT' || dealingRange.inBullOte) &&
                last.close > last.open &&
                lastIbs >= 0.58 &&
                tech.emaStack === 'BULLISH'
            : (dealingRange.zone === 'DEEP_PREMIUM' || dealingRange.zone === 'PREMIUM' || dealingRange.inBearOte) &&
                last.close < last.open &&
                lastIbs <= 0.42 &&
                tech.emaStack === 'BEARISH';
        if (pullbackAligned && prev3.length > 0) {
            const touchesEma = isBuy ? last.low <= tech.ema20 + atr * 0.45 : last.high >= tech.ema20 - atr * 0.45;
            const touchesBreaker = breakerZones.some((b) => b.direction === dir && last.low <= b.high + atr * 0.35 && last.high >= b.low - atr * 0.35);
            const touchesOb = freshOrderBlocks.some((ob) => (isBuy ? ob.type === '+OB' : ob.type === '-OB') &&
                last.low <= ob.high + atr * 0.4 &&
                last.high >= ob.low - atr * 0.4);
            const touchesFvg = unfilledFvgs.some((f) => (isBuy ? f.type === 'B-FVG' : f.type === 'L-FVG') &&
                last.low <= f.high + atr * 0.4 &&
                last.high >= f.low - atr * 0.4);
            if (touchesEma || touchesBreaker || touchesOb || touchesFvg) {
                const swingInvalidation = isBuy
                    ? Math.min(last.low, ...prev3.map((c) => c.low)) - atr * 0.3
                    : Math.max(last.high, ...prev3.map((c) => c.high)) + atr * 0.3;
                const oppSwing = isBuy ? dealingRange.high : dealingRange.low;
                const confluenceTag = touchesBreaker
                    ? 'Flipped Breaker'
                    : touchesOb
                        ? 'Fresh OB'
                        : touchesFvg
                            ? 'Unfilled FVG'
                            : 'EMA20 value';
                bestSetup = validateSetup('BREAKER_DISPLACEMENT', dir, swingInvalidation, oppSwing, 1.5, 72 + (touchesBreaker ? 12 : touchesOb ? 9 : touchesFvg ? 7 : 4) + (dealingRange.inBullOte || dealingRange.inBearOte ? 8 : 0), `${dir} expansion pullback into ${dealingRange.zone} tapping ${confluenceTag} with closed directional displacement (ER ${efficiencyRatio}).`);
            }
        }
    }
    // 3. VALUE_AREA_FADE (mean-reversion at extremes in balanced rotation)
    if (!bestSetup && auctionState === 'BALANCED_ROTATION' && efficiencyRatio < 0.3) {
        const buyFade = (dealingRange.zone === 'DEEP_DISCOUNT' || vwapProfile.pricePosition === 'BELOW_VAL') &&
            (last.close > last.open || lowerWickRatio >= 0.4) &&
            lastIbs >= 0.52;
        const sellFade = (dealingRange.zone === 'DEEP_PREMIUM' || vwapProfile.pricePosition === 'ABOVE_VAH') &&
            (last.close < last.open || upperWickRatio >= 0.4) &&
            lastIbs <= 0.48;
        if (buyFade) {
            const target = Math.max(vwapProfile.poc, dealingRange.equilibrium, vwapProfile.vah);
            bestSetup = validateSetup('VALUE_AREA_FADE', 'BUY', last.low - atr * 0.3, target, 1.5, 70 + Math.min(18, Math.round(lowerWickRatio * 24)), `Balanced auction (ER ${efficiencyRatio}) rejecting ${dealingRange.zone} / ${vwapProfile.pricePosition} back toward POC ${roundPx(vwapProfile.poc, dec)}.`);
        }
        else if (sellFade) {
            const target = Math.min(vwapProfile.poc, dealingRange.equilibrium, vwapProfile.val);
            bestSetup = validateSetup('VALUE_AREA_FADE', 'SELL', last.high + atr * 0.3, target, 1.5, 70 + Math.min(18, Math.round(upperWickRatio * 24)), `Balanced auction (ER ${efficiencyRatio}) rejecting ${dealingRange.zone} / ${vwapProfile.pricePosition} back toward POC ${roundPx(vwapProfile.poc, dec)}.`);
        }
    }
    // 4. COMPRESSION_BREAKOUT (volatility coil -> high-displacement expansion)
    if (!bestSetup && !climaxExhaustion && minRecent5Pct <= 30 && closed.length >= 15) {
        const box = closed.slice(-13, -1);
        const boxHigh = Math.max(...box.map((c) => c.high));
        const boxLow = Math.min(...box.map((c) => c.low));
        const boxMid = (boxHigh + boxLow) / 2;
        const strongBar = lastBodyRatio >= 0.58 && lastRange >= atr * 1.1;
        if (strongBar && last.close > boxHigh && tech.htfBias !== 'SELL') {
            const stop = Math.min(boxMid, price - atr * 1.25);
            const risk = Math.max(price - stop, atr * 0.5);
            bestSetup = validateSetup('COMPRESSION_BREAKOUT', 'BUY', stop, price + risk * 2.2, 1.8, 76 + (tech.htfBias === 'BUY' ? 10 : 0), `VRP coiled (${minRecent5Pct}th pct) and broke 12-bar high ${roundPx(boxHigh, dec)} with ${(lastBodyRatio * 100).toFixed(0)}% body displacement.`);
        }
        else if (strongBar && last.close < boxLow && tech.htfBias !== 'BUY') {
            const stop = Math.max(boxMid, price + atr * 1.25);
            const risk = Math.max(stop - price, atr * 0.5);
            bestSetup = validateSetup('COMPRESSION_BREAKOUT', 'SELL', stop, price - risk * 2.2, 1.8, 76 + (tech.htfBias === 'SELL' ? 10 : 0), `VRP coiled (${minRecent5Pct}th pct) and broke 12-bar low ${roundPx(boxLow, dec)} with ${(lastBodyRatio * 100).toFixed(0)}% body displacement.`);
        }
    }
    const activeSetup = bestSetup ?? emptySetup();
    const mechanicsScore = Math.min(100, Math.round((activeSetup.id !== 'NONE' ? activeSetup.confidence * 0.65 : 25) +
        displacementScore * 0.2 +
        Math.min(15, efficiencyRatio * 25)));
    const summary = activeSetup.id !== 'NONE'
        ? `${auctionState} · ${dealingRange.zone} (${dealingRange.positionPct}%) · ER ${efficiencyRatio} · VRP ${volatilityPercentile}% → ${activeSetup.id} ${activeSetup.direction} (${activeSetup.roomR}R)`
        : `${auctionState} · ${dealingRange.zone} (${dealingRange.positionPct}%) · ER ${efficiencyRatio} · VRP ${volatilityPercentile}% · Waiting for trap/value/coil trigger`;
    return {
        symbol,
        auctionState,
        efficiencyRatio,
        volatilityPercentile,
        displacementScore,
        climaxExhaustion,
        dealingRange,
        breakerZones,
        freshOrderBlocksCount: freshOrderBlocks.length,
        unfilledFvgsCount: unfilledFvgs.length,
        vwapProfile,
        activeSetup,
        mechanicsScore,
        summary,
    };
}
/**
 * Builds a live-ready Fixed 2.0R TradePlan from the 90-day stress-tested
 * SWEEP_RECLAIM_TRAP mechanic (paired with Stage-1 5m Risk-Cut +0.85R -> -0.35R).
 */
export function buildSweepReclaimTradePlan(symbol, candles, tech, portfolio, riskConfig) {
    const snapshot = analyzeMarketMechanics(symbol, candles, tech);
    const setup = snapshot.activeSetup;
    if (setup.id !== 'SWEEP_RECLAIM_TRAP' || setup.direction === 'NEUTRAL') {
        return null;
    }
    const dec = getPriceDecimals(symbol);
    const isBuy = setup.direction === 'BUY';
    const entryPrice = roundPx(setup.entryPrice, dec);
    const stopLoss = roundPx(setup.stopLoss, dec);
    const riskDist = Math.abs(entryPrice - stopLoss);
    if (!Number.isFinite(riskDist) || riskDist <= 0)
        return null;
    const target2R = roundPx(isBuy ? entryPrice + riskDist * 2.0 : entryPrice - riskDist * 2.0, dec);
    const atrSafe = Math.max(tech.atr14, 1e-6);
    const atrMultipleSl = Number((riskDist / atrSafe).toFixed(2));
    const mult = getContractMultiplier(symbol);
    const safeEq = Math.max(portfolio.equity, 100);
    const riskPct = Math.max(0.1, Math.min(riskConfig.riskPerTradePct || 0.5, 1.0));
    const targetRiskDollars = safeEq * (riskPct / 100);
    const rawLots = targetRiskDollars / Math.max(riskDist * mult, 1e-6);
    const lotSize = Math.max(0.01, Number(rawLots.toFixed(2)));
    const riskDollars = Number((lotSize * riskDist * mult).toFixed(2));
    const plan = {
        id: `plan-sr-${Date.now()}-${symbol}`,
        symbol,
        direction: setup.direction,
        setupName: 'Market Mechanics · Sweep Reclaim Trap (Fixed 2.0R)',
        entryType: 'MARKET',
        entryPrice,
        stopLoss,
        takeProfit1: target2R,
        takeProfit2: target2R,
        takeProfit3: target2R,
        invalidationPrice: stopLoss,
        riskReward1: 2.0,
        riskReward2: 2.0,
        atrMultipleSl,
        lotSize,
        riskDollars,
        strategyEngine: 'SWEEP_RECLAIM',
        rationale: setup.rationale,
        triggers: [
            `20-bar liquidity sweep & >=45% wick reclaim`,
            `Structural SL ${stopLoss} (${atrMultipleSl}× ATR)`,
            `Fixed +2.0R target ${target2R} · Stage-1 5m Risk-Cut (+0.85R → -0.35R)`,
        ],
    };
    return { plan, snapshot };
}
/**
 * M1a Equity-Curve Feedback Throttle (zero-lookahead):
 * Walks closed journal entries for the given symbol chronologically.
 * Pauses trading when rolling 20-trade Net R < -4.0R; resumes when rolling 15-trade Net R > +2.0R.
 * Halved 1HZ50V Jun-Sep collapse drawdown (-86.8R -> -42.1R, DD 88.2R -> 46.8R).
 */
export function computeSyntheticEquityThrottle(journalEntries, symbol) {
    const closed = journalEntries
        .filter((e) => e.symbol === symbol && typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple))
        .slice()
        .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
    let paused = false;
    let rolling20NetR = 0;
    let rolling15NetR = 0;
    for (let i = 0; i < closed.length; i++) {
        const window20 = closed.slice(Math.max(0, i - 19), i + 1);
        const window15 = closed.slice(Math.max(0, i - 14), i + 1);
        rolling20NetR = window20.reduce((sum, e) => sum + (e.rMultiple ?? 0), 0);
        rolling15NetR = window15.reduce((sum, e) => sum + (e.rMultiple ?? 0), 0);
        if (!paused && window20.length >= 20 && rolling20NetR < -4.0) {
            paused = true;
        }
        else if (paused && window15.length >= 15 && rolling15NetR > 2.0) {
            paused = false;
        }
    }
    rolling20NetR = Number(rolling20NetR.toFixed(2));
    rolling15NetR = Number(rolling15NetR.toFixed(2));
    return {
        paused,
        rolling20NetR,
        rolling15NetR,
        sampleCount: closed.length,
        reason: paused
            ? `M1a paused: rolling 20-trade ${rolling20NetR}R < -4.0R (awaiting 15-trade > +2.0R, now ${rolling15NetR}R)`
            : `Active (${closed.length} closed trades, rolling20 ${rolling20NetR >= 0 ? '+' : ''}${rolling20NetR}R)`,
    };
}
/**
 * U4 Portfolio Drawdown Helper (R units) for adaptive 0.5x risk scaling when DD > 6.0R.
 */
export function computePortfolioDrawdownR(journalEntries) {
    const closed = journalEntries
        .filter((e) => typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple))
        .slice()
        .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
    let cumR = 0;
    let peakR = 0;
    for (const e of closed) {
        cumR += e.rMultiple ?? 0;
        if (cumR > peakR)
            peakR = cumR;
    }
    return Number(Math.max(0, peakR - cumR).toFixed(2));
}
/**
 * Builds a Paper-Watch Pure Fixed 2.0R Post-Jump Fade plan on JD25.
 * 11-month JD25 test (32,000 bars): Fade +43.9R (PF 1.12, DD 14.0R) vs Chase -79.0R (t=-2.42).
 * Strictly Paper-Watch only (gated off live broker accounts until t >= 2.0 live).
 */
export function buildPostJumpFadeTradePlan(symbol, candles, tech, portfolio, riskConfig) {
    if (!PAPER_WATCH_JUMP_SYMBOLS.includes(symbol))
        return null;
    const closed = getClosedBars(candles);
    if (closed.length < 25)
        return null;
    const last = closed[closed.length - 1];
    const atrBefore = Math.max(computeAtr14(closed.slice(-21, -1)), 1e-6);
    const rng = last.high - last.low;
    const body = Math.abs(last.close - last.open);
    if (rng < atrBefore * 2.2 && body < atrBefore * 1.8)
        return null;
    const jumpUp = last.close > last.open;
    const direction = jumpUp ? 'SELL' : 'BUY';
    const isBuy = direction === 'BUY';
    const dec = getPriceDecimals(symbol);
    const entryPrice = roundPx(last.close, dec);
    const riskDist = atrBefore * 1.5;
    const spread = getTypicalSpread(symbol);
    if (riskDist <= 0 || spread / riskDist > 0.14)
        return null;
    const stopLoss = roundPx(isBuy ? entryPrice - riskDist : entryPrice + riskDist, dec);
    const target2R = roundPx(isBuy ? entryPrice + riskDist * 2.0 : entryPrice - riskDist * 2.0, dec);
    const atrMultipleSl = Number((riskDist / Math.max(tech.atr14 || atrBefore, 1e-6)).toFixed(2));
    const mult = getContractMultiplier(symbol);
    const safeEq = Math.max(portfolio.equity, 100);
    const riskPct = Math.max(0.1, Math.min(riskConfig.riskPerTradePct || 0.5, 0.5));
    const lotSize = Math.max(0.01, Number(((safeEq * (riskPct / 100)) / Math.max(riskDist * mult, 1e-6)).toFixed(2)));
    const riskDollars = Number((lotSize * riskDist * mult).toFixed(2));
    const snapshot = analyzeMarketMechanics(symbol, candles, tech);
    const plan = {
        id: `plan-jf-${Date.now()}-${symbol}`,
        symbol,
        direction,
        setupName: 'Market Mechanics · JD25 Post-Jump Fade (Pure 2.0R)',
        entryType: 'MARKET',
        entryPrice,
        stopLoss,
        takeProfit1: target2R,
        takeProfit2: target2R,
        takeProfit3: target2R,
        invalidationPrice: stopLoss,
        riskReward1: 2.0,
        riskReward2: 2.0,
        atrMultipleSl,
        lotSize,
        riskDollars,
        strategyEngine: 'SWEEP_RECLAIM',
        rationale: `Post-jump spike detected on ${symbol} (range ${(rng / atrBefore).toFixed(2)}× ATR, body ${(body / atrBefore).toFixed(2)}× ATR) — fading ${jumpUp ? 'up-jump' : 'down-jump'} with Pure Fixed 2.0R target.`,
        triggers: [
            `Jump candle range ≥ 2.2× ATR or body ≥ 1.8× ATR (pre-jump ATR)`,
            `SL ${stopLoss} (1.5× pre-jump ATR)`,
            `Pure Fixed +2.0R target ${target2R} (Paper-Watch sleeve)`,
        ],
    };
    return { plan, snapshot };
}
/**
 * U1e Paper-Shadow Detector: 1H Trend-Aligned Session Breakout Continuation (EOD 20:00 UTC).
 * 24-month NEXT_OPEN + 1.5x both-spreads audit: XAU/USD +45.8R (PF 1.35), BTC/USD +45.7R (PF 1.20),
 * GBP/USD +37.0R (PF 1.21) — all positive in both 2025 IS & 2026 OOS.
 */
export function evaluateSessionBreakout1hShadow(symbol, candles15m, dailyCandles) {
    if (!SESSION_BREAKOUT_SHADOW_SYMBOLS.includes(symbol))
        return null;
    const closed15 = getClosedBars(candles15m);
    const bars1h = aggregateTo1H(closed15);
    if (bars1h.length < 25 || dailyCandles.length < 22)
        return null;
    const last = bars1h[bars1h.length - 1];
    const dt = new Date(last.time * 1000);
    const hour = dt.getUTCHours();
    if (hour < 7 || hour > 17)
        return null;
    const day = dt.toISOString().slice(0, 10);
    const asianBars = bars1h.filter((b) => {
        const bd = new Date(b.time * 1000);
        return bd.toISOString().slice(0, 10) === day && bd.getUTCHours() >= 0 && bd.getUTCHours() <= 6;
    });
    const closedDaily = dailyCandles
        .filter((d) => d.isClosed && new Date(d.time * 1000).toISOString().slice(0, 10) < day)
        .sort((a, b) => a.time - b.time);
    if (closedDaily.length < 21)
        return null;
    const prevDay = closedDaily[closedDaily.length - 1];
    const ema20 = computeEmaSeries(closedDaily.map((d) => d.close), 20);
    const eNow = ema20[ema20.length - 1];
    const ePrev = ema20[ema20.length - 2];
    const trendDir = prevDay.close > eNow && eNow >= ePrev
        ? 'BUY'
        : prevDay.close < eNow && eNow <= ePrev
            ? 'SELL'
            : 'NEUTRAL';
    if (trendDir === 'NEUTRAL')
        return null;
    const rng = Math.max(last.high - last.low, 1e-6);
    const bodyRatio = Math.abs(last.close - last.open) / rng;
    if (bodyRatio < 0.5)
        return null;
    const ibs = (last.close - last.low) / rng;
    const atr = Math.max(computeAtr14(bars1h.slice(-26)), 1e-6);
    const spread = getTypicalSpread(symbol);
    if (spread / (atr * 1.2) > 0.14)
        return null;
    const levels = [];
    if (asianBars.length >= 3) {
        levels.push({
            label: 'Asian Range',
            hi: Math.max(...asianBars.map((b) => b.high)),
            lo: Math.min(...asianBars.map((b) => b.low)),
        });
    }
    levels.push({ label: 'PDH/PDL', hi: prevDay.high, lo: prevDay.low });
    const dec = getPriceDecimals(symbol);
    for (const lv of levels) {
        if (trendDir === 'BUY' &&
            last.close > lv.hi &&
            last.open <= lv.hi + atr * 0.5 &&
            ibs >= 0.65) {
            const stopLoss = roundPx(last.close - atr * 1.2, dec);
            return {
                triggered: true,
                direction: 'BUY',
                levelLabel: `${lv.label} High`,
                entryPrice: roundPx(last.close, dec),
                stopLoss,
                rationale: `U1e Shadow BUY: ${symbol} 1H closed above ${lv.label} High (${roundPx(lv.hi, dec)}) aligned with 1D EMA20 uptrend (body ${(bodyRatio * 100).toFixed(0)}%, IBS ${ibs.toFixed(2)}, SL ${stopLoss}, EOD 20:00 UTC).`,
            };
        }
        if (trendDir === 'SELL' &&
            last.close < lv.lo &&
            last.open >= lv.lo - atr * 0.5 &&
            ibs <= 0.35) {
            const stopLoss = roundPx(last.close + atr * 1.2, dec);
            return {
                triggered: true,
                direction: 'SELL',
                levelLabel: `${lv.label} Low`,
                entryPrice: roundPx(last.close, dec),
                stopLoss,
                rationale: `U1e Shadow SELL: ${symbol} 1H closed below ${lv.label} Low (${roundPx(lv.lo, dec)}) aligned with 1D EMA20 downtrend (body ${(bodyRatio * 100).toFixed(0)}%, IBS ${ibs.toFixed(2)}, SL ${stopLoss}, EOD 20:00 UTC).`,
            };
        }
    }
    return null;
}
//# sourceMappingURL=marketMechanicsEngine.js.map