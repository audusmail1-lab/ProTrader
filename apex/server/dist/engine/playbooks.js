import { computeEmaSeries } from './smcEngine.js';
import { computeSessionVwapAndProfile, selectRegimeEngine, } from './regimeEngines.js';
export { computeSessionVwapAndProfile, selectRegimeEngine } from './regimeEngines.js';
function aggregateBars(candles15m, groupSize) {
    const out = [];
    for (let i = 0; i < candles15m.length; i += groupSize) {
        const chunk = candles15m.slice(i, i + groupSize);
        if (chunk.length === 0)
            continue;
        out.push({
            time: chunk[0].time,
            open: chunk[0].open,
            high: Math.max(...chunk.map((c) => c.high)),
            low: Math.min(...chunk.map((c) => c.low)),
            close: chunk[chunk.length - 1].close,
            volume: chunk.reduce((a, c) => a + c.volume, 0),
            isClosed: chunk[chunk.length - 1].isClosed,
        });
    }
    return out;
}
function inferTrendDirection(candles) {
    if (candles.length < 4)
        return 'NEUTRAL';
    const closes = candles.map((c) => c.close);
    const fast = computeEmaSeries(closes, Math.min(8, closes.length));
    const slow = computeEmaSeries(closes, Math.min(21, closes.length));
    const lastF = fast[fast.length - 1];
    const lastS = slow[slow.length - 1];
    const lastC = closes[closes.length - 1];
    const diff = (lastF - lastS) / Math.max(lastC, 1e-6);
    if (diff > 0.00025 && lastC >= lastS * 0.999)
        return 'BUY';
    if (diff < -0.00025 && lastC <= lastS * 1.001)
        return 'SELL';
    return lastC >= closes[Math.max(0, closes.length - 4)] ? 'BUY' : 'SELL';
}
/**
 * 4-Timeframe Fractal Alignment Engine (4H -> 1H -> 15M -> 5M Micro-Momentum).
 */
export function evaluateFractalAlignment(candles15m, tech) {
    const bars4H = aggregateBars(candles15m, 16);
    const tf4H = inferTrendDirection(bars4H);
    const tf1H = tech.htfBias;
    const tf15M = tech.ltfBias;
    // Micro-momentum 5M proxy from last 3 bars (displacement + rejection wick + close position)
    const last3 = candles15m.slice(-3);
    const cLast = last3[last3.length - 1];
    const cPrev = last3[last3.length - 2] ?? cLast;
    const range = Math.max(cLast.high - cLast.low, 1e-6);
    const closePos = (cLast.close - cLast.low) / range; // 0 = low, 1 = high
    let tf5MProxy = 'NEUTRAL';
    if (cLast.close < cLast.open && (closePos < 0.38 || cLast.close < cPrev.low)) {
        tf5MProxy = 'SELL';
    }
    else if (cLast.close > cLast.open && (closePos > 0.62 || cLast.close > cPrev.high)) {
        tf5MProxy = 'BUY';
    }
    else if (cLast.close < cPrev.close) {
        tf5MProxy = 'SELL';
    }
    else if (cLast.close > cPrev.close) {
        tf5MProxy = 'BUY';
    }
    const votes = [tf4H, tf1H, tf15M, tf5MProxy];
    const buyVotes = votes.filter((v) => v === 'BUY').length;
    const sellVotes = votes.filter((v) => v === 'SELL').length;
    const dominantDirection = sellVotes > buyVotes ? 'SELL' : buyVotes > sellVotes ? 'BUY' : tf15M;
    const alignedCount = dominantDirection === 'SELL' ? sellVotes : buyVotes;
    // Full 4/4 fractal lock earns a tighter sniper stop multiplier (0.88x) for higher R:R!
    const sniperBonusRr = alignedCount === 4 ? 0.88 : alignedCount === 3 ? 0.95 : 1.0;
    return {
        tf4H,
        tf1H,
        tf15M,
        tf5MProxy,
        alignedCount,
        dominantDirection,
        sniperBonusRr,
        summary: `4H ${tf4H} · 1H ${tf1H} · 15M ${tf15M} · 5M ${tf5MProxy} (${alignedCount}/4 Fractal Lock)`,
    };
}
/**
 * Multi-Playbook Institutional Strategy Selector.
 * Dynamically scores 3 distinct institutional playbooks based on live SMC + Sentinel Regime
 * and selects the highest-edge playbook for the current market microstructure!
 */
export function selectBestPlaybook(candles15m, tech, sentinel, opts) {
    const fractal = evaluateFractalAlignment(candles15m, tech);
    const atr = Math.max(tech.atr14, 1e-6);
    const last = tech.latestCandle;
    const prevBars = candles15m.slice(-14, -1);
    const recentHigh = prevBars.length ? Math.max(...prevBars.map((c) => c.high)) : tech.dayHigh;
    const recentLow = prevBars.length ? Math.min(...prevBars.map((c) => c.low)) : tech.dayLow;
    const priceDec = tech.symbol.includes('JPY') || tech.symbol === 'BOOM1000'
        ? 3
        : tech.symbol === 'EUR/USD' || tech.symbol === 'GBP/USD'
            ? 5
            : tech.symbol === 'R_50'
                ? 4
                : 2;
    const vwapProfile = computeSessionVwapAndProfile(candles15m);
    const candidates = [];
    // Playbook 1: BOS + Order Block Continuation (Trending / Pullback specialist)
    const dir1 = tech.ltfBias !== 'NEUTRAL' ? tech.ltfBias : fractal.dominantDirection;
    const isSell1 = dir1 === 'SELL';
    const alignedOB = tech.orderBlocks.find((o) => isSell1 ? o.type === '-OB' && o.high >= tech.price - atr * 0.6 : o.type === '+OB' && o.low <= tech.price + atr * 0.6);
    let score1 = 55;
    if (fractal.alignedCount >= 3 && fractal.dominantDirection === dir1)
        score1 += 18;
    if (alignedOB)
        score1 += 12;
    if (sentinel.regime === 'PULLBACK_IN_TREND')
        score1 += 10;
    if (tech.stochBias === dir1)
        score1 += 5;
    if (vwapProfile.pricePosition === 'AT_POC')
        score1 -= 6;
    candidates.push({
        id: 'BOS_OB_CONTINUATION',
        name: 'BOS + Order Block Continuation',
        direction: dir1,
        score: Math.max(10, Math.min(98, score1)),
        entryStyle: 'MARKET',
        preferredEntryPrice: tech.price,
        rationale: `Classic trend continuation aligned with ${fractal.alignedCount}/4 fractal timeframes and ${alignedOB ? alignedOB.type : 'E20/E50'} value (${vwapProfile.pricePosition}).`,
        fractal,
        vwapProfile,
    });
    // Playbook 2: Liquidity Sweep & Reclaim Reversal (ICT Judas Swing / Stop-Hunt specialist)
    const sweptHighAndReclaimed = last.high > recentHigh && last.close < recentHigh && last.high - last.close > atr * 0.35;
    const sweptLowAndReclaimed = last.low < recentLow && last.close > recentLow && last.close - last.low > atr * 0.35;
    if (sweptHighAndReclaimed || sweptLowAndReclaimed) {
        const sweepDir = sweptHighAndReclaimed ? 'SELL' : 'BUY';
        let score2 = 74;
        if (tech.htfBias === sweepDir)
            score2 += 12;
        if (sentinel.liquiditySweepRisk >= 55)
            score2 += 8;
        if (tech.rsi14 > 65 || tech.rsi14 < 35)
            score2 += 5;
        candidates.push({
            id: 'LIQUIDITY_SWEEP_RECLAIM',
            name: 'Liquidity Sweep & Reclaim (Judas)',
            direction: sweepDir,
            score: Math.min(99, score2),
            entryStyle: 'MARKET',
            preferredEntryPrice: tech.price,
            rationale: sweptHighAndReclaimed
                ? `Stop-hunt wick swept buy-side liquidity above ${recentHigh.toFixed(priceDec)} and snapped back inside range — prime institutional reversal.`
                : `Stop-hunt wick swept sell-side liquidity below ${recentLow.toFixed(priceDec)} and reclaimed structure — trapped shorts fueling reversal.`,
            fractal,
            vwapProfile,
        });
    }
    // Playbook 3: Displacement FVG Equilibrium Retest (Smart Limit Order Specialist!)
    const activeFvg = tech.fvgs.find((f) => {
        const dist = Math.abs(tech.price - f.mid) / atr;
        return !f.filled && dist <= 1.8 && ((f.type === 'L-FVG' && tech.htfBias === 'SELL') || (f.type === 'B-FVG' && tech.htfBias === 'BUY'));
    });
    if (activeFvg) {
        const fvgDir = activeFvg.type === 'L-FVG' ? 'SELL' : 'BUY';
        const distToMid = Math.abs(tech.price - activeFvg.mid) / atr;
        let score3 = 66;
        if (sentinel.regime === 'TRENDING_EXPANSION')
            score3 += 14;
        if (fractal.alignedCount >= 3 && fractal.dominantDirection === fvgDir)
            score3 += 12;
        if (distToMid > 0.25 && distToMid <= 1.4)
            score3 += 6; // ideal resting limit distance!
        candidates.push({
            id: 'DISPLACEMENT_FVG_RETEST',
            name: 'Displacement FVG 50% Retest',
            direction: fvgDir,
            score: Math.min(97, score3),
            entryStyle: distToMid > 0.35 ? 'LIMIT_EQ' : 'MARKET',
            preferredEntryPrice: Number(activeFvg.mid.toFixed(priceDec)),
            rationale: `Unfilled ${activeFvg.type} (${activeFvg.low}–${activeFvg.high}) equilibrium at ${activeFvg.mid} offers tight institutional re-entry into displacement.`,
            fractal,
            vwapProfile,
        });
    }
    candidates.sort((a, b) => b.score - a.score);
    const topCandidate = candidates[0];
    // Unified 3-Engine Multi-Regime Selector (Trend Continuation / Sweep Reclaim / Squeeze Ignition + VWAP/POC)
    const regimeSelection = selectRegimeEngine({
        candles15m,
        candles5m: opts?.candles5m,
        tech,
        aria: opts?.aria,
        sentinel,
        oracle: opts?.oracle,
        playbook: topCandidate,
    });
    if (regimeSelection.active && regimeSelection.engineId === 'SQUEEZE_IGNITION') {
        return {
            id: 'VOLATILITY_SQUEEZE_IGNITION',
            name: 'Volatility Squeeze Ignition',
            direction: regimeSelection.direction,
            score: regimeSelection.confidence,
            entryStyle: 'MARKET',
            preferredEntryPrice: tech.price,
            rationale: regimeSelection.rationale,
            fractal,
            vwapProfile: regimeSelection.vwapProfile,
            regimeSelection,
        };
    }
    if (regimeSelection.active && regimeSelection.engineId === 'SWEEP_RECLAIM') {
        return {
            id: 'LIQUIDITY_SWEEP_RECLAIM',
            name: 'Failed-Auction Sweep & Reclaim (Engine B)',
            direction: regimeSelection.direction,
            score: regimeSelection.confidence,
            entryStyle: 'MARKET',
            preferredEntryPrice: tech.price,
            rationale: regimeSelection.rationale,
            fractal,
            vwapProfile: regimeSelection.vwapProfile,
            regimeSelection,
        };
    }
    if (regimeSelection.active && regimeSelection.engineId === 'TREND_CONTINUATION') {
        return {
            ...topCandidate,
            direction: regimeSelection.direction,
            score: Math.max(topCandidate.score, regimeSelection.confidence),
            rationale: regimeSelection.rationale,
            vwapProfile: regimeSelection.vwapProfile,
            regimeSelection,
        };
    }
    return {
        ...topCandidate,
        vwapProfile: regimeSelection.vwapProfile,
        regimeSelection,
    };
}
//# sourceMappingURL=playbooks.js.map