export function computeEmaSeries(values, period) {
    if (values.length === 0)
        return [];
    const k = 2 / (period + 1);
    const out = new Array(values.length);
    let ema = values[0];
    out[0] = ema;
    for (let i = 1; i < values.length; i++) {
        ema = values[i] * k + ema * (1 - k);
        out[i] = Number(ema.toFixed(4));
    }
    return out;
}
export function computeAtr14(candles) {
    if (candles.length < 2)
        return 1;
    const period = Math.min(14, candles.length - 1);
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
        const prev = candles[i - 1];
        const curr = candles[i];
        const tr = Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close));
        trs.push(tr);
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
    }
    return Number(atr.toFixed(4));
}
export function computeRsi14(candles) {
    if (candles.length < 15)
        return 50;
    let gains = 0;
    let losses = 0;
    for (let i = candles.length - 14; i < candles.length; i++) {
        const diff = candles[i].close - candles[i - 1].close;
        if (diff >= 0)
            gains += diff;
        else
            losses -= diff;
    }
    if (losses === 0)
        return 100;
    const rs = gains / losses;
    return Number((100 - 100 / (1 + rs)).toFixed(2));
}
export function computeStochastic(candles, kPeriod = 14, dPeriod = 3) {
    if (candles.length < kPeriod + dPeriod) {
        return { k: 50, d: 50, bias: 'NEUTRAL' };
    }
    const kValues = [];
    for (let i = kPeriod - 1; i < candles.length; i++) {
        let highest = -Infinity;
        let lowest = Infinity;
        for (let j = i - kPeriod + 1; j <= i; j++) {
            if (candles[j].high > highest)
                highest = candles[j].high;
            if (candles[j].low < lowest)
                lowest = candles[j].low;
        }
        const denom = highest - lowest || 1e-6;
        kValues.push(((candles[i].close - lowest) / denom) * 100);
    }
    const recentKs = kValues.slice(-dPeriod);
    const k = Number(kValues[kValues.length - 1].toFixed(2));
    const d = Number((recentKs.reduce((a, b) => a + b, 0) / recentKs.length).toFixed(2));
    const prevK = kValues[kValues.length - 2] ?? k;
    let bias = 'NEUTRAL';
    if (k < d && k < 80 && k <= prevK + 1.5) {
        bias = 'SELL';
    }
    else if (k > d && k > 20 && k >= prevK - 1.5) {
        bias = 'BUY';
    }
    return { k, d, bias };
}
export function detectSession(unixSec) {
    const date = new Date(unixSec * 1000);
    const utcHour = date.getUTCHours();
    const SYD = utcHour >= 21 || utcHour < 6;
    const TYO = utcHour >= 0 && utcHour < 9;
    const LDN = utcHour >= 7 && utcHour < 16;
    const NY = utcHour >= 12 && utcHour < 21;
    let session = 'TYO';
    if (LDN && NY)
        session = 'LDN_NY_OVERLAP';
    else if (LDN)
        session = 'LDN';
    else if (NY)
        session = 'NY';
    else if (TYO)
        session = 'TYO';
    else
        session = 'SYD';
    return { session, activeSessions: { SYD, TYO, LDN, NY } };
}
export function aggregateTo1H(candles15m) {
    const buckets = new Map();
    for (const c of candles15m) {
        const hourKey = Math.floor(c.time / 3600) * 3600;
        const existing = buckets.get(hourKey);
        if (!existing) {
            buckets.set(hourKey, { ...c, time: hourKey });
        }
        else {
            existing.high = Math.max(existing.high, c.high);
            existing.low = Math.min(existing.low, c.low);
            existing.close = c.close;
            existing.volume += c.volume;
            existing.isClosed = c.isClosed;
        }
    }
    return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}
function detectPivots(candles, left = 3, right = 3) {
    const pivots = [];
    for (let i = left; i < candles.length - right; i++) {
        let isHigh = true;
        let isLow = true;
        for (let j = i - left; j <= i + right; j++) {
            if (j === i)
                continue;
            if (candles[j].high >= candles[i].high)
                isHigh = false;
            if (candles[j].low <= candles[i].low)
                isLow = false;
        }
        if (isHigh) {
            pivots.push({ index: i, time: candles[i].time, price: candles[i].high, kind: 'HIGH' });
        }
        if (isLow) {
            pivots.push({ index: i, time: candles[i].time, price: candles[i].low, kind: 'LOW' });
        }
    }
    return pivots;
}
export function getTypicalSpread(symbol) {
    switch (symbol) {
        case 'XAU/USD':
            return 0.22;
        case 'XAG/USD':
            return 0.03;
        case 'EUR/USD':
            return 0.00008;
        case 'GBP/USD':
            return 0.00011;
        case 'USD/JPY':
            return 0.008;
        case 'BTC/USD':
            return 14.0;
        case 'ETH/USD':
            return 1.5;
        case 'US100':
            return 1.5;
        case 'US500':
            return 0.6;
        case 'R_100':
            return 0.3;
        case 'R_75':
            return 22.0;
        case 'R_50':
            return 0.03;
        case '1HZ50V':
            return 12.0;
        case '1HZ100V':
            return 1.8;
        case '1HZ75V':
            return 1.4;
        case 'BOOM1000':
            return 0.45;
        case 'JD25':
            return 16.0;
    }
}
export function analyzeSmc(symbol, candles) {
    const safeCandles = candles.length > 0 ? candles : [];
    const closes = safeCandles.map((c) => c.close);
    const ema20Vals = computeEmaSeries(closes, 20);
    const ema50Vals = computeEmaSeries(closes, 50);
    const atr14 = computeAtr14(safeCandles);
    const rsi14 = computeRsi14(safeCandles);
    const stoch = computeStochastic(safeCandles, 14, 3);
    const latestCandle = safeCandles[safeCandles.length - 1];
    const lastClosedCandle = latestCandle?.isClosed
        ? latestCandle
        : safeCandles[safeCandles.length - 2] ?? latestCandle;
    const ema20 = ema20Vals[ema20Vals.length - 1] ?? latestCandle.close;
    const ema50 = ema50Vals[ema50Vals.length - 1] ?? latestCandle.close;
    const emaCrosses = [];
    for (let i = 1; i < safeCandles.length; i++) {
        const prevDiff = ema20Vals[i - 1] - ema50Vals[i - 1];
        const currDiff = ema20Vals[i] - ema50Vals[i];
        if (prevDiff <= 0 && currDiff > 0) {
            emaCrosses.push({
                time: safeCandles[i].time,
                index: i,
                price: ema20Vals[i],
                direction: 'UP',
                label: '20/50 ↑',
            });
        }
        else if (prevDiff >= 0 && currDiff < 0) {
            emaCrosses.push({
                time: safeCandles[i].time,
                index: i,
                price: ema20Vals[i],
                direction: 'DOWN',
                label: '20/50 ↓',
            });
        }
    }
    // Detect Market Structure (BOS / CHoCH / MSB)
    const pivots = detectPivots(safeCandles, 3, 2);
    const structureEvents = [];
    let trend = 'BEARISH';
    let lastSwingHigh = null;
    let lastSwingLow = null;
    let brokenHighIds = new Set();
    let brokenLowIds = new Set();
    // Initialize trend from early slope
    if (safeCandles.length >= 20) {
        trend = safeCandles[19].close >= safeCandles[0].open ? 'BULLISH' : 'BEARISH';
    }
    const pivotByIndex = new Map();
    for (const p of pivots) {
        const arr = pivotByIndex.get(p.index) ?? [];
        arr.push(p);
        pivotByIndex.set(p.index, arr);
    }
    for (let i = 0; i < safeCandles.length; i++) {
        const confirmedPivotIdx = i - 2;
        const newlyConfirmed = pivotByIndex.get(confirmedPivotIdx);
        if (newlyConfirmed) {
            for (const p of newlyConfirmed) {
                if (p.kind === 'HIGH')
                    lastSwingHigh = p;
                if (p.kind === 'LOW')
                    lastSwingLow = p;
            }
        }
        const c = safeCandles[i];
        if (lastSwingHigh && !brokenHighIds.has(lastSwingHigh.index) && c.close > lastSwingHigh.price) {
            brokenHighIds.add(lastSwingHigh.index);
            const isShift = trend === 'BEARISH';
            structureEvents.push({
                id: `str-${i}-bull`,
                type: isShift ? 'CHoCH' : 'BOS',
                direction: 'BULLISH',
                price: Number(lastSwingHigh.price.toFixed(4)),
                time: c.time,
                startIndex: lastSwingHigh.index,
                endIndex: i,
            });
            trend = 'BULLISH';
        }
        else if (lastSwingLow &&
            !brokenLowIds.has(lastSwingLow.index) &&
            c.close < lastSwingLow.price) {
            brokenLowIds.add(lastSwingLow.index);
            const isShift = trend === 'BULLISH';
            structureEvents.push({
                id: `str-${i}-bear`,
                type: isShift ? 'CHoCH' : 'BOS',
                direction: 'BEARISH',
                price: Number(lastSwingLow.price.toFixed(4)),
                time: c.time,
                startIndex: lastSwingLow.index,
                endIndex: i,
            });
            trend = 'BEARISH';
        }
    }
    // Upgrade major structure flips after multi-swing legs to MSB where appropriate
    for (let k = 1; k < structureEvents.length; k++) {
        const prev = structureEvents[k - 1];
        const curr = structureEvents[k];
        if (curr.type === 'BOS' && prev.type === 'CHoCH' && curr.direction === prev.direction) {
            curr.type = 'MSB';
        }
    }
    // Detect Order Blocks (+OB / -OB) at origins of impulsive structure breaks
    const orderBlocks = [];
    for (const ev of structureEvents.slice(-10)) {
        const lookbackStart = Math.max(1, ev.startIndex - 4);
        const lookbackEnd = Math.min(ev.endIndex - 1, safeCandles.length - 2);
        if (ev.direction === 'BEARISH') {
            // Last bullish candle before the bearish impulse
            let obIdx = -1;
            for (let j = lookbackEnd; j >= lookbackStart; j--) {
                if (safeCandles[j].close > safeCandles[j].open) {
                    obIdx = j;
                    break;
                }
            }
            if (obIdx !== -1) {
                const obCandle = safeCandles[obIdx];
                const high = Math.max(obCandle.high, safeCandles[obIdx + 1]?.high ?? obCandle.high);
                const low = Math.min(obCandle.open, obCandle.low);
                orderBlocks.push({
                    id: `ob-bear-${obIdx}`,
                    type: '-OB',
                    high: Number(high.toFixed(4)),
                    low: Number(low.toFixed(4)),
                    mid: Number(((high + low) / 2).toFixed(4)),
                    originTime: obCandle.time,
                    originIndex: obIdx,
                    mitigated: false,
                    mitigationPct: 0,
                    broken: false,
                    strength: ev.type === 'CHoCH' || ev.type === 'MSB' ? 88 : 74,
                });
            }
        }
        else {
            // Last bearish candle before bullish impulse
            let obIdx = -1;
            for (let j = lookbackEnd; j >= lookbackStart; j--) {
                if (safeCandles[j].close < safeCandles[j].open) {
                    obIdx = j;
                    break;
                }
            }
            if (obIdx !== -1) {
                const obCandle = safeCandles[obIdx];
                const high = Math.max(obCandle.open, obCandle.high);
                const low = Math.min(obCandle.low, safeCandles[obIdx + 1]?.low ?? obCandle.low);
                orderBlocks.push({
                    id: `ob-bull-${obIdx}`,
                    type: '+OB',
                    high: Number(high.toFixed(4)),
                    low: Number(low.toFixed(4)),
                    mid: Number(((high + low) / 2).toFixed(4)),
                    originTime: obCandle.time,
                    originIndex: obIdx,
                    mitigated: false,
                    mitigationPct: 0,
                    broken: false,
                    strength: ev.type === 'CHoCH' || ev.type === 'MSB' ? 88 : 74,
                });
            }
        }
    }
    // Deduplicate nearby overlapping OBs & compute live mitigation
    const dedupedOBs = [];
    for (const ob of orderBlocks) {
        const duplicate = dedupedOBs.find((existing) => existing.type === ob.type &&
            Math.abs(existing.mid - ob.mid) < Math.max(atr14 * 0.45, 1e-4));
        if (!duplicate)
            dedupedOBs.push(ob);
    }
    for (const ob of dedupedOBs) {
        const span = Math.max(ob.high - ob.low, 1e-6);
        for (let i = ob.originIndex + 2; i < safeCandles.length; i++) {
            const c = safeCandles[i];
            if (ob.type === '-OB') {
                if (c.high >= ob.low) {
                    ob.mitigated = true;
                    const pen = Math.min(1, (c.high - ob.low) / span);
                    ob.mitigationPct = Math.max(ob.mitigationPct, Math.round(pen * 100));
                }
                if (c.close > ob.high)
                    ob.broken = true;
            }
            else {
                if (c.low <= ob.high) {
                    ob.mitigated = true;
                    const pen = Math.min(1, (ob.high - c.low) / span);
                    ob.mitigationPct = Math.max(ob.mitigationPct, Math.round(pen * 100));
                }
                if (c.close < ob.low)
                    ob.broken = true;
            }
        }
    }
    const activeOrderBlocks = dedupedOBs.filter((ob) => !ob.broken).slice(-6);
    // Detect Fair Value Gaps (3-candle imbalances)
    const fvgs = [];
    const minGap = atr14 * 0.22;
    for (let i = 2; i < safeCandles.length; i++) {
        const c0 = safeCandles[i - 2];
        const c2 = safeCandles[i];
        if (c0.low - c2.high > minGap) {
            // Bearish FVG (L-FVG)
            const high = c0.low;
            const low = c2.high;
            fvgs.push({
                id: `fvg-bear-${i}`,
                type: 'L-FVG',
                high: Number(high.toFixed(4)),
                low: Number(low.toFixed(4)),
                mid: Number(((high + low) / 2).toFixed(4)),
                originTime: c2.time,
                originIndex: i,
                filled: false,
                fillPct: 0,
            });
        }
        else if (c2.low - c0.high > minGap) {
            // Bullish FVG (B-FVG)
            const high = c2.low;
            const low = c0.high;
            fvgs.push({
                id: `fvg-bull-${i}`,
                type: 'B-FVG',
                high: Number(high.toFixed(4)),
                low: Number(low.toFixed(4)),
                mid: Number(((high + low) / 2).toFixed(4)),
                originTime: c2.time,
                originIndex: i,
                filled: false,
                fillPct: 0,
            });
        }
    }
    for (const fvg of fvgs) {
        const span = Math.max(fvg.high - fvg.low, 1e-6);
        for (let i = fvg.originIndex + 1; i < safeCandles.length; i++) {
            const c = safeCandles[i];
            if (fvg.type === 'L-FVG') {
                if (c.high >= fvg.low) {
                    const pct = Math.min(100, Math.round(((c.high - fvg.low) / span) * 100));
                    fvg.fillPct = Math.max(fvg.fillPct, pct);
                    if (c.high >= fvg.high)
                        fvg.filled = true;
                }
            }
            else {
                if (c.low <= fvg.high) {
                    const pct = Math.min(100, Math.round(((fvg.high - c.low) / span) * 100));
                    fvg.fillPct = Math.max(fvg.fillPct, pct);
                    if (c.low <= fvg.low)
                        fvg.filled = true;
                }
            }
        }
    }
    const activeFvgs = fvgs.filter((f) => !f.filled).slice(-5);
    // Day high / low (last ~32 bars or UTC day)
    const dayBars = safeCandles.slice(-36);
    const dayHigh = Math.max(...dayBars.map((c) => c.high));
    const dayLow = Math.min(...dayBars.map((c) => c.low));
    const dayOpen = dayBars[0]?.open ?? latestCandle.open;
    const changePct = Number((((latestCandle.close - dayOpen) / dayOpen) * 100).toFixed(2));
    // Liquidity pools (major swing high / low + day high / low)
    const allLow = Math.min(...safeCandles.slice(-96).map((c) => c.low));
    const allHigh = Math.max(...safeCandles.slice(-96).map((c) => c.high));
    const liquidityPools = [
        {
            id: 'liq-major-low',
            side: 'SSL',
            price: Number(allLow.toFixed(4)),
            swept: latestCandle.low <= allLow,
            label: 'Major SSL',
        },
        {
            id: 'liq-day-low',
            side: 'SSL',
            price: Number(dayLow.toFixed(4)),
            swept: false,
            label: 'Day Low',
        },
        {
            id: 'liq-day-high',
            side: 'BSL',
            price: Number(dayHigh.toFixed(4)),
            swept: false,
            label: 'Day High',
        },
        {
            id: 'liq-major-high',
            side: 'BSL',
            price: Number(allHigh.toFixed(4)),
            swept: latestCandle.high >= allHigh,
            label: 'Major BSL',
        },
    ];
    // Higher timeframe (1H) bias — slope-aware & price-action-verified (never blindly trusts a stale EMA cross!)
    const htfCandles = aggregateTo1H(safeCandles);
    const htfCloses = htfCandles.map((c) => c.close);
    const htfEma20 = computeEmaSeries(htfCloses, Math.min(20, Math.max(5, htfCloses.length)));
    const htfEma50 = computeEmaSeries(htfCloses, Math.min(50, Math.max(10, htfCloses.length)));
    const lastHtfClose = htfCloses[htfCloses.length - 1] ?? latestCandle.close;
    const lastHtf20 = htfEma20[htfEma20.length - 1] ?? lastHtfClose;
    const prevHtf20 = htfEma20[Math.max(0, htfEma20.length - 3)] ?? lastHtf20;
    const lastHtf50 = htfEma50[htfEma50.length - 1] ?? lastHtfClose;
    const htfSlope = lastHtf20 - prevHtf20;
    const htf6Delta = htfCloses.length >= 6 ? lastHtfClose - htfCloses[htfCloses.length - 6] : 0;
    // Live 15m EMA20 slope, 8-bar velocity (in ATR), and recent swing progression (HH/HL vs LH/LL)
    const prevEma20 = ema20Vals[Math.max(0, ema20Vals.length - 5)] ?? ema20;
    const ema20Slope = Number(((ema20 - prevEma20) / Math.max(atr14, 1e-6)).toFixed(3));
    const close8Ago = safeCandles[Math.max(0, safeCandles.length - 9)]?.close ?? latestCandle.close;
    const recentVelocityAtr = Number(((latestCandle.close - close8Ago) / Math.max(atr14, 1e-6)).toFixed(2));
    // Recent swing progression from last 2 confirmed highs & lows (detects active LH/LL selloffs immediately!)
    const highPivots = pivots.filter((p) => p.kind === 'HIGH').slice(-2);
    const lowPivots = pivots.filter((p) => p.kind === 'LOW').slice(-2);
    let swingTrend = 'RANGING';
    const hasLowerHigh = highPivots.length === 2 && highPivots[1].price < highPivots[0].price;
    const hasLowerLow = lowPivots.length === 2 && lowPivots[1].price < lowPivots[0].price;
    const hasHigherHigh = highPivots.length === 2 && highPivots[1].price > highPivots[0].price;
    const hasHigherLow = lowPivots.length === 2 && lowPivots[1].price > lowPivots[0].price;
    if ((hasLowerHigh && hasLowerLow) || (hasLowerHigh && latestCandle.close < ema20 && ema20Slope < -0.1)) {
        swingTrend = 'BEARISH';
    }
    else if ((hasHigherHigh && hasHigherLow) || (hasHigherLow && latestCandle.close > ema20 && ema20Slope > 0.1)) {
        swingTrend = 'BULLISH';
    }
    let htfBias = 'NEUTRAL';
    if ((lastHtf20 < lastHtf50 && lastHtfClose <= lastHtf50 * 1.002) ||
        (lastHtfClose < lastHtf20 && htfSlope < 0 && htf6Delta < 0)) {
        htfBias = 'SELL';
    }
    else if ((lastHtf20 > lastHtf50 && lastHtfClose >= lastHtf20 * 0.999 && htfSlope >= 0) ||
        (lastHtfClose > lastHtf20 && htfSlope > 0 && htf6Delta > 0)) {
        htfBias = 'BUY';
    }
    else if (htfCloses.length >= 6) {
        htfBias = htf6Delta < 0 ? 'SELL' : 'BUY';
    }
    const latestStructure = structureEvents[structureEvents.length - 1];
    const emaDiffPct = Math.abs(ema20 - ema50) / Math.max(latestCandle.close, 1e-6);
    const emaStack = emaDiffPct < 0.00015 ? 'FLAT' : ema20 > ema50 ? 'BULLISH' : 'BEARISH';
    // Live LTF Bias — actively rejects stale bullish EMA stacks when price is actively dumping below falling EMA20!
    const activeSelloff = latestCandle.close < ema20 &&
        ema20Slope < -0.12 &&
        (recentVelocityAtr < -0.65 || swingTrend === 'BEARISH');
    const activeRally = latestCandle.close > ema20 &&
        ema20Slope > 0.12 &&
        (recentVelocityAtr > 0.65 || swingTrend === 'BULLISH');
    let ltfBias = 'NEUTRAL';
    if (activeSelloff) {
        ltfBias = 'SELL';
    }
    else if (activeRally) {
        ltfBias = 'BUY';
    }
    else if (latestStructure?.direction === 'BEARISH' && emaStack !== 'BULLISH') {
        ltfBias = 'SELL';
    }
    else if (latestStructure?.direction === 'BULLISH' && emaStack !== 'BEARISH') {
        ltfBias = 'BUY';
    }
    else if (emaStack === 'BEARISH' && ema20Slope <= 0.05) {
        ltfBias = 'SELL';
    }
    else if (emaStack === 'BULLISH' && ema20Slope >= -0.05) {
        ltfBias = 'BUY';
    }
    const { session, activeSessions } = detectSession(latestCandle.time);
    return {
        symbol,
        timeframe: '15m',
        price: Number(latestCandle.close.toFixed(4)),
        changePct,
        dayHigh: Number(dayHigh.toFixed(4)),
        dayLow: Number(dayLow.toFixed(4)),
        dayRange: Number((dayHigh - dayLow).toFixed(4)),
        ema20: Number(ema20.toFixed(4)),
        ema50: Number(ema50.toFixed(4)),
        ema20Series: safeCandles.map((c, i) => ({ time: c.time, value: ema20Vals[i] })),
        ema50Series: safeCandles.map((c, i) => ({ time: c.time, value: ema50Vals[i] })),
        emaStack,
        ema20Slope,
        recentVelocityAtr,
        swingTrend,
        emaCrosses: emaCrosses.slice(-6),
        atr14,
        atrPct: Number(((atr14 / Math.max(latestCandle.close, 1e-6)) * 100).toFixed(3)),
        rsi14,
        stochK: stoch.k,
        stochD: stoch.d,
        stochBias: stoch.bias,
        htfBias,
        ltfBias,
        structureEvents: structureEvents.slice(-10),
        orderBlocks: activeOrderBlocks,
        fvgs: activeFvgs,
        liquidityPools,
        session,
        activeSessions,
        spread: getTypicalSpread(symbol),
        latestCandle,
        lastClosedCandle,
    };
}
//# sourceMappingURL=smcEngine.js.map