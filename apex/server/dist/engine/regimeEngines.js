import { computeAtr14 } from './smcEngine.js';
function inferPrecisionFromCandles(candles) {
    const sample = candles.slice(-15);
    let maxDec = 2;
    for (const c of sample) {
        for (const v of [c.open, c.high, c.low, c.close]) {
            const s = String(v);
            const dot = s.indexOf('.');
            if (dot !== -1) {
                const d = s.length - dot - 1;
                if (d > maxDec)
                    maxDec = d;
            }
        }
    }
    return Math.min(5, Math.max(2, maxDec));
}
function roundTo(value, decimals) {
    return Number(value.toFixed(decimals));
}
function getClosedSlice(candles) {
    if (candles.length === 0)
        return [];
    const last = candles[candles.length - 1];
    if (last.isClosed || candles.length === 1)
        return candles;
    return candles.slice(0, -1);
}
/**
 * Compute UTC Session VWAP (±1σ bands) and Volume/Tick-Activity Market Profile (POC / VAH / VAL).
 * Automatically adapts between real exchange volume and range-activity TPO proxy weights
 * (essential for Deriv synthetic & OTC feeds where bar volume is uniform).
 */
export function computeSessionVwapAndProfile(candles) {
    if (candles.length === 0) {
        return {
            vwap: 0,
            vwapUpper1: 0,
            vwapLower1: 0,
            poc: 0,
            vah: 0,
            val: 0,
            pricePosition: 'AT_POC',
            summary: 'No candle data for Session VWAP & Profile.',
        };
    }
    const dec = inferPrecisionFromCandles(candles);
    const r = (v) => roundTo(v, dec);
    const latest = candles[candles.length - 1];
    const price = latest.close;
    // Anchor to current UTC trading day when >= 12 bars exist; otherwise use rolling 36-bar session window
    const utcDayStart = Math.floor(latest.time / 86400) * 86400;
    const dayCandles = candles.filter((c) => c.time >= utcDayStart);
    const sessionCandles = dayCandles.length >= 12
        ? dayCandles
        : candles.slice(-Math.min(candles.length, 36));
    if (sessionCandles.length < 2) {
        return {
            vwap: r(price),
            vwapUpper1: r(price),
            vwapLower1: r(price),
            poc: r(price),
            vah: r(latest.high),
            val: r(latest.low),
            pricePosition: 'AT_POC',
            summary: `Warming Session VWAP @ ${r(price)}.`,
        };
    }
    // Detect real non-uniform volume; otherwise synthesize Tick-Activity range proxy weight
    const volumes = sessionCandles.map((c) => c.volume);
    const minVol = Math.min(...volumes);
    const maxVol = Math.max(...volumes);
    const hasRealVolume = maxVol > minVol && maxVol > 0;
    const ranges = sessionCandles.map((c) => Math.max(c.high - c.low, 1e-6));
    const sortedRanges = [...ranges].sort((a, b) => a - b);
    const medianRange = sortedRanges[Math.floor(sortedRanges.length / 2)] || 1e-6;
    const weights = sessionCandles.map((c, idx) => hasRealVolume
        ? Math.max(c.volume, 1e-6)
        : 0.35 * medianRange + 0.65 * ranges[idx]);
    // 1. Session VWAP & ±1σ Standard Deviation Bands
    let weightedSum = 0;
    let totalWeight = 0;
    const typicals = [];
    for (let i = 0; i < sessionCandles.length; i++) {
        const c = sessionCandles[i];
        const tp = (c.high + c.low + c.close) / 3;
        typicals.push(tp);
        weightedSum += tp * weights[i];
        totalWeight += weights[i];
    }
    const vwap = weightedSum / Math.max(totalWeight, 1e-9);
    let varNum = 0;
    for (let i = 0; i < sessionCandles.length; i++) {
        const diff = typicals[i] - vwap;
        varNum += weights[i] * diff * diff;
    }
    const sigma = Math.sqrt(varNum / Math.max(totalWeight, 1e-9));
    const vwapUpper1 = vwap + sigma;
    const vwapLower1 = vwap - sigma;
    // 2. Volume / TPO Market Profile (24-bin histogram, 70% Value Area around POC)
    const sessionLow = Math.min(...sessionCandles.map((c) => c.low));
    const sessionHigh = Math.max(...sessionCandles.map((c) => c.high));
    const sessionSpan = Math.max(sessionHigh - sessionLow, 1e-6);
    const numBins = 24;
    const binSize = sessionSpan / numBins;
    const bins = new Array(numBins).fill(0);
    for (let i = 0; i < sessionCandles.length; i++) {
        const c = sessionCandles[i];
        const w = weights[i];
        const bodyLow = Math.min(c.open, c.close);
        const bodyHigh = Math.max(c.open, c.close);
        const lowBin = Math.max(0, Math.min(numBins - 1, Math.floor((c.low - sessionLow) / binSize)));
        const highBin = Math.max(0, Math.min(numBins - 1, Math.floor((c.high - sessionLow) / binSize)));
        const bLowIdx = Math.max(0, Math.min(numBins - 1, Math.floor((bodyLow - sessionLow) / binSize)));
        const bHighIdx = Math.max(0, Math.min(numBins - 1, Math.floor((bodyHigh - sessionLow) / binSize)));
        let rawShareSum = 0;
        for (let b = lowBin; b <= highBin; b++) {
            rawShareSum += b >= bLowIdx && b <= bHighIdx ? 2 : 1;
        }
        const unitW = w / Math.max(rawShareSum, 1);
        for (let b = lowBin; b <= highBin; b++) {
            bins[b] += unitW * (b >= bLowIdx && b <= bHighIdx ? 2 : 1);
        }
    }
    let pocIdx = 0;
    let maxBinWeight = -1;
    let profileTotal = 0;
    for (let b = 0; b < numBins; b++) {
        profileTotal += bins[b];
        if (bins[b] > maxBinWeight) {
            maxBinWeight = bins[b];
            pocIdx = b;
        }
    }
    // Expand Value Area outward from POC until 70% of profile weight is enclosed
    const targetArea = profileTotal * 0.7;
    let vaLowIdx = pocIdx;
    let vaHighIdx = pocIdx;
    let vaWeight = bins[pocIdx];
    while (vaWeight < targetArea && (vaLowIdx > 0 || vaHighIdx < numBins - 1)) {
        const up1 = vaHighIdx + 1 < numBins ? bins[vaHighIdx + 1] : 0;
        const up2 = vaHighIdx + 2 < numBins ? bins[vaHighIdx + 2] : 0;
        const dn1 = vaLowIdx - 1 >= 0 ? bins[vaLowIdx - 1] : 0;
        const dn2 = vaLowIdx - 2 >= 0 ? bins[vaLowIdx - 2] : 0;
        if (vaHighIdx < numBins - 1 && (vaLowIdx === 0 || up1 + up2 >= dn1 + dn2)) {
            vaHighIdx += 1;
            vaWeight += bins[vaHighIdx];
        }
        else if (vaLowIdx > 0) {
            vaLowIdx -= 1;
            vaWeight += bins[vaLowIdx];
        }
        else {
            break;
        }
    }
    const poc = sessionLow + (pocIdx + 0.5) * binSize;
    const vah = sessionLow + (vaHighIdx + 1) * binSize;
    const val = sessionLow + vaLowIdx * binSize;
    const valueWidth = Math.max(vah - val, sessionSpan * 0.1);
    const pocBand = Math.max(valueWidth * 0.12, binSize * 0.65);
    let pricePosition;
    if (price > vah) {
        pricePosition = 'ABOVE_VAH';
    }
    else if (price < val) {
        pricePosition = 'BELOW_VAL';
    }
    else if (Math.abs(price - poc) <= pocBand) {
        pricePosition = 'AT_POC';
    }
    else if (price > poc) {
        pricePosition = 'UPPER_VALUE';
    }
    else {
        pricePosition = 'LOWER_VALUE';
    }
    const vwapSide = price >= vwap ? 'above' : 'below';
    const summary = `Price ${vwapSide} Session VWAP (${r(vwap)}) · ${pricePosition} [VAL ${r(val)} | POC ${r(poc)} | VAH ${r(vah)}]`;
    return {
        vwap: r(vwap),
        vwapUpper1: r(vwapUpper1),
        vwapLower1: r(vwapLower1),
        poc: r(poc),
        vah: r(vah),
        val: r(val),
        pricePosition,
        summary,
    };
}
function collectMajorLiquidityPools(closed15m, tech, atr) {
    const highs = [];
    const lows = [];
    const endIdx = closed15m.length - 1;
    // Exclude the last 3 bars so we only target established resting stop pools
    const startIdx = Math.max(3, endIdx - 60);
    const pivotEnd = endIdx - 3;
    const rawHighs = [];
    const rawLows = [];
    for (let i = startIdx; i <= pivotEnd; i++) {
        const c = closed15m[i];
        let isSwingHigh = true;
        let isSwingLow = true;
        for (let j = i - 3; j <= i + 2; j++) {
            if (j === i || j < 0 || j >= closed15m.length)
                continue;
            if (closed15m[j].high >= c.high)
                isSwingHigh = false;
            if (closed15m[j].low <= c.low)
                isSwingLow = false;
        }
        if (isSwingHigh)
            rawHighs.push({ idx: i, price: c.high });
        if (isSwingLow)
            rawLows.push({ idx: i, price: c.low });
    }
    // Only keep Equal Highs / Equal Lows (institutional stop clusters) from swing pivots — ignore weak minor swings!
    const tol = atr * 0.22;
    for (let i = 0; i < rawHighs.length; i++) {
        let eqCount = 0;
        for (let j = 0; j < rawHighs.length; j++) {
            if (i !== j && Math.abs(rawHighs[i].price - rawHighs[j].price) <= tol)
                eqCount++;
        }
        if (eqCount > 0) {
            highs.push({
                price: rawHighs[i].price,
                label: 'Equal Highs (EQH)',
                ageBars: endIdx - rawHighs[i].idx,
                strength: 92,
                isMajor: true,
            });
        }
    }
    for (let i = 0; i < rawLows.length; i++) {
        let eqCount = 0;
        for (let j = 0; j < rawLows.length; j++) {
            if (i !== j && Math.abs(rawLows[i].price - rawLows[j].price) <= tol)
                eqCount++;
        }
        if (eqCount > 0) {
            lows.push({
                price: rawLows[i].price,
                label: 'Equal Lows (EQL)',
                ageBars: endIdx - rawLows[i].idx,
                strength: 92,
                isMajor: true,
            });
        }
    }
    // Prior rolling session High/Low (excluding latest 2 bars so it is strictly causal)
    const priorSession = closed15m.slice(Math.max(0, endIdx - 38), Math.max(1, endIdx - 2));
    if (priorSession.length >= 12) {
        const priorHigh = Math.max(...priorSession.map((c) => c.high));
        const priorLow = Math.min(...priorSession.map((c) => c.low));
        highs.push({ price: priorHigh, label: 'Session High BSL', ageBars: 12, strength: 90, isMajor: true });
        lows.push({ price: priorLow, label: 'Session Low SSL', ageBars: 12, strength: 90, isMajor: true });
    }
    // Major 96-bar structural extremes (excluding latest 2 bars)
    const priorMajor = closed15m.slice(Math.max(0, endIdx - 96), Math.max(1, endIdx - 2));
    if (priorMajor.length >= 24) {
        const majorHigh = Math.max(...priorMajor.map((c) => c.high));
        const majorLow = Math.min(...priorMajor.map((c) => c.low));
        highs.push({ price: majorHigh, label: 'Major BSL', ageBars: 30, strength: 94, isMajor: true });
        lows.push({ price: majorLow, label: 'Major SSL', ageBars: 30, strength: 94, isMajor: true });
    }
    // Also include pre-computed pools from TechnicalSnapshot
    for (const pool of tech.liquidityPools) {
        if (pool.side === 'BSL') {
            highs.push({ price: pool.price, label: pool.label, ageBars: 20, strength: 88, isMajor: true });
        }
        else {
            lows.push({ price: pool.price, label: pool.label, ageBars: 20, strength: 88, isMajor: true });
        }
    }
    return { highs, lows };
}
function check5mSweepConfirmation(candles5m, dir) {
    if (!candles5m || candles5m.length < 10) {
        return { confirmed: false, detail: 'no 5m stream' };
    }
    const closed5 = getClosedSlice(candles5m);
    if (closed5.length < 6)
        return { confirmed: false, detail: 'warming 5m' };
    const c0 = closed5[closed5.length - 1];
    const c1 = closed5[closed5.length - 2];
    const c2 = closed5[closed5.length - 3];
    const r0 = Math.max(c0.high - c0.low, 1e-6);
    if (dir === 'BUY') {
        const closePos = (c0.close - c0.low) / r0;
        const brokeMicroHigh = c0.close > Math.max(c1.high, c2.open);
        const bullishBody = c0.close > c0.open && closePos >= 0.58;
        return {
            confirmed: bullishBody && brokeMicroHigh,
            detail: bullishBody && brokeMicroHigh ? '5m Micro-BOS reclaim confirmed' : '5m reclaim pending',
        };
    }
    const closePos = (c0.high - c0.close) / r0;
    const brokeMicroLow = c0.close < Math.min(c1.low, c2.open);
    const bearishBody = c0.close < c0.open && closePos >= 0.58;
    return {
        confirmed: bearishBody && brokeMicroLow,
        detail: bearishBody && brokeMicroLow ? '5m Micro-BOS reclaim confirmed' : '5m reclaim pending',
    };
}
/**
 * Engine B: Institutional Liquidity Sweep & Reclaim Detector (Research H10 + Joel SMOG DNA).
 * Targets ONLY major stop pools (EQH/EQL, Session High/Low, Major BSL/SSL) swept at stretched
 * value extremes (outside Value Area / VWAP ±1σ) and snapped back inside structure!
 */
export function detectLiquiditySweepReclaim(candles15m, candles5m, tech) {
    const dec = inferPrecisionFromCandles(candles15m);
    const r = (v) => roundTo(v, dec);
    const neutralResult = (rationale) => ({
        active: false,
        direction: 'NEUTRAL',
        sweptLevel: 0,
        sweptLabel: 'None',
        reclaimConfidence: 0,
        stopPrice: 0,
        rationale,
    });
    const closed15m = getClosedSlice(candles15m);
    if (closed15m.length < 30) {
        return neutralResult('Insufficient 15m history for structural liquidity sweep detection.');
    }
    const atr = Math.max(tech.atr14 || computeAtr14(closed15m), 1e-6);
    const vwapProfile = computeSessionVwapAndProfile(closed15m);
    const c0 = closed15m[closed15m.length - 1];
    const c1 = closed15m[closed15m.length - 2];
    const r0 = Math.max(c0.high - c0.low, 1e-6);
    const body0 = Math.abs(c0.close - c0.open);
    const upperWick0 = c0.high - Math.max(c0.open, c0.close);
    const lowerWick0 = Math.min(c0.open, c0.close) - c0.low;
    const closePosBull = (c0.close - c0.low) / r0;
    const closePosBear = (c0.high - c0.close) / r0;
    const { highs, lows } = collectMajorLiquidityPools(closed15m, tech, atr);
    let bestBuy = null;
    let bestSell = null;
    // Bullish SSL Sweep & Reclaim: must sweep a major low pool in discount (at/below VAL or VWAP -1σ)
    const inDiscountZone = c0.low <= vwapProfile.val ||
        c0.low <= vwapProfile.vwapLower1 ||
        c0.close <= vwapProfile.vwap;
    if (inDiscountZone) {
        for (const lvl of lows) {
            const singleBarSweep = c0.low < lvl.price - atr * 0.08 && c0.close > lvl.price;
            const twoBarSweep = c1.low < lvl.price - atr * 0.08 &&
                c1.close <= lvl.price + atr * 0.12 &&
                c0.close > lvl.price &&
                c0.close > c0.open &&
                c0.close > (c1.high + c1.low) * 0.5;
            if (!singleBarSweep && !twoBarSweep)
                continue;
            const sweepLow = singleBarSweep ? c0.low : Math.min(c0.low, c1.low);
            const sweepDepthAtr = (lvl.price - sweepLow) / atr;
            if (sweepDepthAtr < 0.08 || sweepDepthAtr > 1.75)
                continue;
            // Require authentic institutional rejection tail or bullish displacement reclaim
            const hasPinRejection = lowerWick0 >= r0 * 0.38 && closePosBull >= 0.55;
            const hasDisplacementReclaim = c0.close > c0.open && closePosBull >= 0.64 && body0 >= atr * 0.3;
            if (!hasPinRejection && !hasDisplacementReclaim)
                continue;
            // Require genuine stretched extreme (outside Value Area or <= VWAP -1σ) — avoids mid-range chop
            const sweptOutsideValue = sweepLow <= vwapProfile.val || sweepLow <= vwapProfile.vwapLower1;
            if (!sweptOutsideValue)
                continue;
            const micro5 = check5mSweepConfirmation(candles5m, 'BUY');
            let conf = 64;
            if (lvl.strength >= 90)
                conf += 8;
            if (hasPinRejection && lowerWick0 >= r0 * 0.45)
                conf += 7;
            if (hasDisplacementReclaim)
                conf += 6;
            if (c0.close <= vwapProfile.val || sweepLow <= vwapProfile.vwapLower1)
                conf += 7;
            if (tech.rsi14 <= 40)
                conf += 5;
            if (micro5.confirmed)
                conf += 7;
            conf = Math.max(0, Math.min(98, conf));
            // Tight structural stop just beneath the sweep wick extreme (clamped 0.90x..1.80x ATR)
            const rawSl = sweepLow - atr * 0.3;
            const clampedDist = Math.max(atr * 0.9, Math.min(atr * 1.8, c0.close - rawSl));
            const stopPrice = r(c0.close - clampedDist);
            const candidate = {
                active: conf >= 76,
                direction: 'BUY',
                sweptLevel: r(lvl.price),
                sweptLabel: lvl.label,
                reclaimConfidence: conf,
                stopPrice,
                rationale: `Discount SSL sweep of ${lvl.label} (${r(lvl.price)}) by ${sweepDepthAtr.toFixed(2)}× ATR reclaimed @ ${r(c0.close)} (${singleBarSweep ? '1-bar pin' : '2-bar reclaim'}, ${vwapProfile.pricePosition}${micro5.confirmed ? ', 5m BOS' : ''}).`,
            };
            if (!bestBuy || candidate.reclaimConfidence > bestBuy.reclaimConfidence) {
                bestBuy = candidate;
            }
        }
    }
    // Bearish BSL Sweep & Reclaim: must sweep a major high pool in premium (at/above VAH or VWAP +1σ)
    const inPremiumZone = c0.high >= vwapProfile.vah ||
        c0.high >= vwapProfile.vwapUpper1 ||
        c0.close >= vwapProfile.vwap;
    if (inPremiumZone) {
        for (const lvl of highs) {
            const singleBarSweep = c0.high > lvl.price + atr * 0.08 && c0.close < lvl.price;
            const twoBarSweep = c1.high > lvl.price + atr * 0.08 &&
                c1.close >= lvl.price - atr * 0.12 &&
                c0.close < lvl.price &&
                c0.close < c0.open &&
                c0.close < (c1.high + c1.low) * 0.5;
            if (!singleBarSweep && !twoBarSweep)
                continue;
            const sweepHigh = singleBarSweep ? c0.high : Math.max(c0.high, c1.high);
            const sweepDepthAtr = (sweepHigh - lvl.price) / atr;
            if (sweepDepthAtr < 0.08 || sweepDepthAtr > 1.75)
                continue;
            const hasPinRejection = upperWick0 >= r0 * 0.38 && closePosBear >= 0.55;
            const hasDisplacementReclaim = c0.close < c0.open && closePosBear >= 0.64 && body0 >= atr * 0.3;
            if (!hasPinRejection && !hasDisplacementReclaim)
                continue;
            const sweptOutsideValue = sweepHigh >= vwapProfile.vah || sweepHigh >= vwapProfile.vwapUpper1;
            if (!sweptOutsideValue)
                continue;
            const micro5 = check5mSweepConfirmation(candles5m, 'SELL');
            let conf = 64;
            if (lvl.strength >= 90)
                conf += 8;
            if (hasPinRejection && upperWick0 >= r0 * 0.45)
                conf += 7;
            if (hasDisplacementReclaim)
                conf += 6;
            if (c0.close >= vwapProfile.vah || sweepHigh >= vwapProfile.vwapUpper1)
                conf += 7;
            if (tech.rsi14 >= 60)
                conf += 5;
            if (micro5.confirmed)
                conf += 7;
            conf = Math.max(0, Math.min(98, conf));
            const rawSl = sweepHigh + atr * 0.3;
            const clampedDist = Math.max(atr * 0.9, Math.min(atr * 1.8, rawSl - c0.close));
            const stopPrice = r(c0.close + clampedDist);
            const candidate = {
                active: conf >= 76,
                direction: 'SELL',
                sweptLevel: r(lvl.price),
                sweptLabel: lvl.label,
                reclaimConfidence: conf,
                stopPrice,
                rationale: `Premium BSL sweep of ${lvl.label} (${r(lvl.price)}) by ${sweepDepthAtr.toFixed(2)}× ATR rejected @ ${r(c0.close)} (${singleBarSweep ? '1-bar pin' : '2-bar reclaim'}, ${vwapProfile.pricePosition}${micro5.confirmed ? ', 5m BOS' : ''}).`,
            };
            if (!bestSell || candidate.reclaimConfidence > bestSell.reclaimConfidence) {
                bestSell = candidate;
            }
        }
    }
    if (bestBuy && bestSell) {
        return bestBuy.reclaimConfidence >= bestSell.reclaimConfidence ? bestBuy : bestSell;
    }
    if (bestBuy)
        return bestBuy;
    if (bestSell)
        return bestSell;
    return neutralResult('No qualified major-pool extreme liquidity sweep & reclaim on latest closed bar.');
}
/**
 * Engine C: Bollinger-Keltner Volatility Squeeze Ignition Detector.
 * Requires a genuine >= 6-bar BB(20, 2.0σ) inside KC(20, 1.5× ATR) compression coil followed by
 * a decisive closed expansion breakout outside the coiled range, Bollinger Band, AND Value Area!
 */
export function detectVolatilitySqueezeIgnition(candles15m, candles5m, tech) {
    const closed15m = getClosedSlice(candles15m);
    if (closed15m.length < 35) {
        return {
            active: false,
            direction: 'NEUTRAL',
            coiledBars: 0,
            breakoutConfidence: 0,
            rationale: 'Insufficient 15m bars for Bollinger-Keltner squeeze ignition.',
        };
    }
    const period = 20;
    const endIdx = closed15m.length - 1;
    const c0 = closed15m[endIdx];
    const atr = Math.max(tech.atr14 || computeAtr14(closed15m), 1e-6);
    const vwapProfile = computeSessionVwapAndProfile(closed15m);
    const measureBar = (idx) => {
        const win = closed15m.slice(idx - period + 1, idx + 1);
        const closes = win.map((c) => c.close);
        const mean = closes.reduce((a, b) => a + b, 0) / period;
        const variance = closes.reduce((a, v) => a + (v - mean) * (v - mean), 0) / period;
        const std = Math.sqrt(variance);
        const localAtr = Math.max(computeAtr14(closed15m.slice(Math.max(0, idx - 28), idx + 1)), 1e-6);
        const bbHalf = std * 2.0;
        const kcHalf = localAtr * 1.5;
        const ratio = bbHalf / kcHalf;
        return {
            mean,
            bbUpper: mean + bbHalf,
            bbLower: mean - bbHalf,
            ratio,
            inSqueeze: ratio < 1.02,
        };
    };
    let coiledBars = 0;
    let coilStartIdx = endIdx - 1;
    const coilEndIdx = endIdx - 1;
    for (let i = coilEndIdx; i >= Math.max(period, endIdx - 18); i--) {
        const m = measureBar(i);
        if (m.inSqueeze) {
            coiledBars += 1;
            coilStartIdx = i;
        }
        else if (coiledBars > 0) {
            break;
        }
        else if (endIdx - i > 2) {
            break;
        }
    }
    // Empirical In-Sample gate: require >= 6 coiled bars (4-5 bar pauses showed negative expectancy)
    if (coiledBars < 6) {
        return {
            active: false,
            direction: 'NEUTRAL',
            coiledBars,
            breakoutConfidence: 0,
            rationale: coiledBars > 0
                ? `Only ${coiledBars} coiled bars (needs ≥ 6 bars of BB/KC compression before ignition).`
                : 'No active Bollinger-Keltner compression preceding latest bar.',
        };
    }
    const coilSlice = closed15m.slice(coilStartIdx, endIdx);
    const boxHigh = Math.max(...coilSlice.map((c) => c.high));
    const boxLow = Math.min(...coilSlice.map((c) => c.low));
    const priorMetrics = measureBar(endIdx - 1);
    const barRange = Math.max(c0.high - c0.low, 1e-6);
    const body = Math.abs(c0.close - c0.open);
    const closePosBull = (c0.close - c0.low) / barRange;
    const closePosBear = (c0.high - c0.close) / barRange;
    // Require breakout beyond coiled box, Bollinger Band, AND Value Area (VAH/VAL) + Session VWAP
    const bullishBreak = c0.close > c0.open &&
        c0.close > priorMetrics.bbUpper &&
        c0.close > boxHigh - atr * 0.05 &&
        c0.close > vwapProfile.vah &&
        c0.close > vwapProfile.vwap &&
        barRange >= atr * 0.85 &&
        body >= atr * 0.45 &&
        closePosBull >= 0.62;
    const bearishBreak = c0.close < c0.open &&
        c0.close < priorMetrics.bbLower &&
        c0.close < boxLow + atr * 0.05 &&
        c0.close < vwapProfile.val &&
        c0.close < vwapProfile.vwap &&
        barRange >= atr * 0.85 &&
        body >= atr * 0.45 &&
        closePosBear >= 0.62;
    if (!bullishBreak && !bearishBreak) {
        return {
            active: false,
            direction: 'NEUTRAL',
            coiledBars,
            breakoutConfidence: 0,
            rationale: `Squeeze coiled (${coiledBars} bars), awaiting closed expansion breakout outside Value Area [${vwapProfile.val}–${vwapProfile.vah}].`,
        };
    }
    const direction = bullishBreak ? 'BUY' : 'SELL';
    const isBuy = direction === 'BUY';
    // Require HTF 1H trend alignment (counter-HTF squeeze breakouts frequently fake out)
    if (tech.htfBias !== direction) {
        return {
            active: false,
            direction: 'NEUTRAL',
            coiledBars,
            breakoutConfidence: 45,
            rationale: `Squeeze ${direction} breakout filtered — opposing 1H HTF bias (${tech.htfBias}).`,
        };
    }
    // Anti-exhaustion guard
    const emaDistAtr = Math.abs(c0.close - tech.ema20) / atr;
    if (emaDistAtr > 2.45) {
        return {
            active: false,
            direction: 'NEUTRAL',
            coiledBars,
            breakoutConfidence: 0,
            rationale: `Squeeze breakout rejected — candle already overextended (${emaDistAtr.toFixed(2)}× ATR from EMA20).`,
        };
    }
    // Optional 5m follow-through check
    let micro5Aligned = true;
    if (candles5m && candles5m.length >= 6) {
        const closed5 = getClosedSlice(candles5m);
        const last5 = closed5[closed5.length - 1];
        micro5Aligned = isBuy ? last5.close >= boxHigh - atr * 0.15 : last5.close <= boxLow + atr * 0.15;
    }
    let conf = 72;
    if (coiledBars >= 8)
        conf += 7;
    if (coiledBars >= 11)
        conf += 4;
    if ((isBuy && tech.emaStack === 'BULLISH') || (!isBuy && tech.emaStack === 'BEARISH'))
        conf += 7;
    if ((isBuy && tech.rsi14 >= 53 && tech.rsi14 <= 74) || (!isBuy && tech.rsi14 <= 47 && tech.rsi14 >= 26)) {
        conf += 5;
    }
    if (!micro5Aligned)
        conf -= 16;
    conf = Math.max(0, Math.min(98, conf));
    const active = conf >= 76;
    return {
        active,
        direction: active ? direction : 'NEUTRAL',
        coiledBars,
        breakoutConfidence: conf,
        rationale: active
            ? `Squeeze Ignition ${direction} after ${coiledBars} coiled BB/KC bars: broke ${isBuy ? 'above VAH' : 'below VAL'} & BB (${(barRange / atr).toFixed(2)}× ATR, 1H ${tech.htfBias}).`
            : `Squeeze ${direction} breakout lacked 5m follow-through/momentum confirmation (score ${conf}/100).`,
    };
}
/**
 * Evaluate Session VWAP & Market Profile (POC / VAH / VAL) confluence per regime engine.
 * Auction Market Theory:
 * - Engine A (Trend Continuation) avoids rotational AT_POC balance chop and rewards value-side trend flow.
 * - Engine B (Sweep Reclaim) requires extreme discount/premium sweeps outside Value Area / ±1σ VWAP.
 * - Engine C (Squeeze Ignition) requires clean breakout outside VAH/VAL aligned with Session VWAP.
 */
function scoreVwapConfluence(engineId, direction, price, atr, profile) {
    if (direction === 'NEUTRAL' || profile.vwap === 0) {
        return { delta: 0, aligned: false, note: 'Neutral VWAP confluence' };
    }
    const isBuy = direction === 'BUY';
    const pos = profile.pricePosition;
    const distVwapAtr = (price - profile.vwap) / Math.max(atr, 1e-6);
    if (engineId === 'SWEEP_RECLAIM') {
        if (isBuy && (pos === 'BELOW_VAL' || price <= profile.vwapLower1)) {
            return { delta: 10, aligned: true, note: `Deep discount sweep (${pos}, ≤ VWAP -1σ)` };
        }
        if (!isBuy && (pos === 'ABOVE_VAH' || price >= profile.vwapUpper1)) {
            return { delta: 10, aligned: true, note: `Deep premium sweep (${pos}, ≥ VWAP +1σ)` };
        }
        if (isBuy && pos === 'LOWER_VALUE' && price <= profile.vwap) {
            return { delta: 5, aligned: true, note: `Discount reclaim (${pos}, below VWAP)` };
        }
        if (!isBuy && pos === 'UPPER_VALUE' && price >= profile.vwap) {
            return { delta: 5, aligned: true, note: `Premium rejection (${pos}, above VWAP)` };
        }
        return { delta: -10, aligned: false, note: `Non-extreme sweep (${pos}) — lacks value stretch` };
    }
    if (engineId === 'SQUEEZE_IGNITION') {
        if (isBuy && pos === 'ABOVE_VAH' && price > profile.vwap) {
            return { delta: 10, aligned: true, note: `Bullish VAH breakout (${pos}, above VWAP ${profile.vwap})` };
        }
        if (!isBuy && pos === 'BELOW_VAL' && price < profile.vwap) {
            return { delta: 10, aligned: true, note: `Bearish VAL breakdown (${pos}, below VWAP ${profile.vwap})` };
        }
        return { delta: -10, aligned: false, note: `Squeeze breakout trapped inside Value Area (${pos})` };
    }
    // Engine A (TREND_CONTINUATION)
    if (pos === 'AT_POC') {
        return {
            delta: -10,
            aligned: false,
            note: `AT_POC balance magnet (${profile.poc}) — high rotational chop risk`,
        };
    }
    if (isBuy) {
        if (price >= profile.vwap && (pos === 'ABOVE_VAH' || pos === 'UPPER_VALUE')) {
            return { delta: 8, aligned: true, note: `Institutional BUY above VWAP (${profile.vwap}) in ${pos}` };
        }
        if (pos === 'LOWER_VALUE') {
            return { delta: 4, aligned: true, note: `Pullback value BUY in ${pos} toward POC (${profile.poc})` };
        }
        if (distVwapAtr < -0.65 && pos === 'BELOW_VAL') {
            return { delta: -12, aligned: false, note: `BUY fighting bearish value (${pos}, below VWAP ${profile.vwap})` };
        }
        return { delta: 2, aligned: price >= profile.vwap, note: `VWAP neutral BUY (${pos})` };
    }
    // SELL Trend Continuation
    if (price <= profile.vwap && (pos === 'BELOW_VAL' || pos === 'LOWER_VALUE')) {
        return { delta: 8, aligned: true, note: `Institutional SELL below VWAP (${profile.vwap}) in ${pos}` };
    }
    if (pos === 'UPPER_VALUE') {
        return { delta: 4, aligned: true, note: `Pullback value SELL in ${pos} toward POC (${profile.poc})` };
    }
    if (distVwapAtr > 0.65 && pos === 'ABOVE_VAH') {
        return { delta: -12, aligned: false, note: `SELL fighting bullish value (${pos}, above VWAP ${profile.vwap})` };
    }
    return { delta: 2, aligned: price <= profile.vwap, note: `VWAP neutral SELL (${pos})` };
}
/**
 * Multi-Regime Strategy Selector unifying:
 * - Engine A: TREND_CONTINUATION (Primary trend engine; filtered against AT_POC rotational chop)
 * - Engine C: SQUEEZE_IGNITION (High-conviction >=6-bar BB/KC + Value Area breakout expansion)
 * - Engine B: SWEEP_RECLAIM (Complementary extreme stop-hunt reversal when Engine A is idle!)
 * Non-cannibalizing hierarchy ensures Engine B NEVER steals verified Engine A trend entries.
 */
export function selectRegimeEngine(params) {
    const { candles15m, candles5m, tech, aria, sentinel, oracle, playbook } = params;
    const closed15m = getClosedSlice(candles15m);
    const atr = Math.max(tech.atr14 || computeAtr14(closed15m), 1e-6);
    const vwapProfile = computeSessionVwapAndProfile(closed15m);
    const sweepSignal = detectLiquiditySweepReclaim(candles15m, candles5m, tech);
    const squeezeSignal = detectVolatilitySqueezeIgnition(candles15m, candles5m, tech);
    // --- 1. Check Engine A: Trend Continuation (Primary Core Engine — NEVER cannibalized by Engine B!) ---
    const trendDir = aria && aria.candidateDirection !== 'NEUTRAL'
        ? aria.candidateDirection
        : tech.ltfBias !== 'NEUTRAL'
            ? tech.ltfBias
            : tech.htfBias;
    const trendNotChop = !sentinel || sentinel.regime !== 'CHOP_RANGE';
    const trendScoreBase = aria
        ? Math.round(aria.scorePct * 0.72 + (oracle ? oracle.convictionScore * 0.28 : 16))
        : trendDir !== 'NEUTRAL' && tech.htfBias === trendDir
            ? 72
            : 45;
    const htf4hAligned = !playbook || playbook.fractal.tf4H === trendDir;
    const trendActive = trendDir !== 'NEUTRAL' &&
        trendNotChop &&
        htf4hAligned &&
        (aria ? aria.status === 'CONFIRMED' && aria.scorePct >= 75 : tech.htfBias === trendDir);
    if (trendActive) {
        const vwapA = scoreVwapConfluence('TREND_CONTINUATION', trendDir, tech.price, atr, vwapProfile);
        const finalA = Math.max(0, Math.min(99, trendScoreBase + vwapA.delta));
        // Only block Engine A on AT_POC chop or counter-value imbalance; otherwise preserve primary trend signal!
        if (vwapA.delta > -8) {
            return {
                engineId: 'TREND_CONTINUATION',
                engineLabel: 'Engine A · Trend Continuation',
                active: true,
                direction: trendDir,
                confidence: finalA,
                vwapConfluenceDelta: vwapA.delta,
                vwapAligned: vwapA.aligned,
                recommendedStopPrice: null,
                tp1RMultiple: 1.5,
                tp2RMultiple: 4.5,
                vwapProfile,
                sweepSignal,
                squeezeSignal,
                rationale: `Engine A Trend Continuation (${trendDir}, ARIA ${aria?.scorePct ?? 'N/A'}%). ${vwapA.note}.`,
            };
        }
    }
    // --- 2. Check Engine C: Volatility Squeeze Ignition (Requires 4H + 1H + >=6-bar coil + Value Area breakout) ---
    if (squeezeSignal.active && squeezeSignal.direction !== 'NEUTRAL') {
        const squeeze4hOk = !playbook || playbook.fractal.tf4H === squeezeSignal.direction;
        const vwapC = scoreVwapConfluence('SQUEEZE_IGNITION', squeezeSignal.direction, tech.price, atr, vwapProfile);
        const confC = Math.max(0, Math.min(99, squeezeSignal.breakoutConfidence + vwapC.delta));
        if (squeeze4hOk && vwapC.aligned && confC >= 80) {
            const dec = inferPrecisionFromCandles(closed15m);
            const c0 = closed15m[closed15m.length - 1];
            const stopDist = Math.max(atr * 1.15, Math.min(atr * 1.85, Math.abs(c0.close - tech.ema20) + atr * 0.55));
            const stopC = roundTo(squeezeSignal.direction === 'BUY' ? c0.close - stopDist : c0.close + stopDist, dec);
            return {
                engineId: 'SQUEEZE_IGNITION',
                engineLabel: 'Engine C · Squeeze Ignition',
                active: true,
                direction: squeezeSignal.direction,
                confidence: confC,
                vwapConfluenceDelta: vwapC.delta,
                vwapAligned: vwapC.aligned,
                recommendedStopPrice: stopC,
                tp1RMultiple: 1.6,
                tp2RMultiple: 4.5,
                vwapProfile,
                sweepSignal,
                squeezeSignal,
                rationale: `${squeezeSignal.rationale} ${vwapC.note}.`,
            };
        }
    }
    // --- 3. Check Engine B: Liquidity Sweep & Reclaim (Complementary Reversal Engine when Engine A is idle) ---
    if (sweepSignal.active && sweepSignal.direction !== 'NEUTRAL') {
        const vwapB = scoreVwapConfluence('SWEEP_RECLAIM', sweepSignal.direction, tech.price, atr, vwapProfile);
        const confB = Math.max(0, Math.min(99, sweepSignal.reclaimConfidence + vwapB.delta));
        if (vwapB.aligned && confB >= 80) {
            return {
                engineId: 'SWEEP_RECLAIM',
                engineLabel: 'Engine B · Liquidity Sweep Reclaim',
                active: true,
                direction: sweepSignal.direction,
                confidence: confB,
                vwapConfluenceDelta: vwapB.delta,
                vwapAligned: vwapB.aligned,
                recommendedStopPrice: sweepSignal.stopPrice,
                tp1RMultiple: 1.5,
                tp2RMultiple: 3.5,
                vwapProfile,
                sweepSignal,
                squeezeSignal,
                rationale: `${sweepSignal.rationale} ${vwapB.note}.`,
            };
        }
    }
    return {
        engineId: 'NONE',
        engineLabel: 'Standby · No Qualified Regime Trigger',
        active: false,
        direction: 'NEUTRAL',
        confidence: 0,
        vwapConfluenceDelta: 0,
        vwapAligned: false,
        recommendedStopPrice: null,
        tp1RMultiple: 1.5,
        tp2RMultiple: 4.5,
        vwapProfile,
        sweepSignal,
        squeezeSignal,
        rationale: `No active Engine A/B/C trigger. ${vwapProfile.summary}`,
    };
}
//# sourceMappingURL=regimeEngines.js.map