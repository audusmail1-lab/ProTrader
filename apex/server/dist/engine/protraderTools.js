import { isSyntheticSymbol } from './derivFeed.js';
export function evaluateAriaChecklist(tech) {
    const dir = tech.ltfBias !== 'NEUTRAL' ? tech.ltfBias : tech.htfBias !== 'NEUTRAL' ? tech.htfBias : 'NEUTRAL';
    if (dir === 'NEUTRAL') {
        return {
            symbol: tech.symbol,
            setupName: 'No Qualified Setup',
            candidateDirection: 'NEUTRAL',
            status: 'NO_SETUP',
            scorePct: 0,
            passedCount: 0,
            totalCount: 10,
            headline: 'Scanning structure',
            subheadline: 'Waiting for directional CHoCH/BOS and EMA stack separation.',
            conditions: [],
            keyConcerns: [{ title: 'Neutral Regime', detail: 'No directional structure bias established.' }],
            confluenceZone: null,
        };
    }
    const isSell = dir === 'SELL';
    const latestStruct = tech.structureEvents[tech.structureEvents.length - 1];
    const price = tech.price;
    const atr = Math.max(tech.atr14, 1e-6);
    // Locate nearest aligned Order Block & FVG
    const alignedOBs = tech.orderBlocks.filter((ob) => isSell ? ob.type === '-OB' && ob.high >= price - atr * 0.5 : ob.type === '+OB' && ob.low <= price + atr * 0.5);
    const nearestOB = alignedOBs.sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price))[0];
    const alignedFvgs = tech.fvgs.filter((f) => isSell ? f.type === 'L-FVG' && f.high >= price - atr * 0.4 : f.type === 'B-FVG' && f.low <= price + atr * 0.4);
    const nearestFvg = alignedFvgs.sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price))[0];
    // Confluence zone around EMA + FVG / OB — DIRECTIONALLY GUARDED (never pass BUY when slicing below EMA50 or dumping!)
    const zoneLow = Math.min(tech.ema20, tech.ema50, nearestFvg ? nearestFvg.low : tech.ema20);
    const zoneHigh = Math.max(tech.ema20, tech.ema50, nearestFvg ? nearestFvg.high : tech.ema50);
    const distToEmaRibbon = Math.min(Math.abs(price - tech.ema20), Math.abs(price - tech.ema50));
    const respectsDirectionalSide = isSell
        ? price <= Math.max(tech.ema20, tech.ema50) + atr * 0.45 && tech.recentVelocityAtr < 0.85
        : price >= Math.min(tech.ema20, tech.ema50) - atr * 0.45 && tech.recentVelocityAtr > -0.85;
    const inValueZone = respectsDirectionalSide &&
        (distToEmaRibbon <= atr * 1.95 ||
            (nearestFvg ? Math.abs(price - nearestFvg.mid) <= atr * 1.4 : false) ||
            (nearestOB ? Math.abs(price - nearestOB.mid) <= atr * 1.85 : false));
    // Opposing liquidity room check (must have >= 1.6 ATR room to major target)
    const targetPrice = isSell
        ? Math.min(tech.dayLow, tech.liquidityPools.find((l) => l.id === 'liq-major-low')?.price ?? tech.dayLow)
        : Math.max(tech.dayHigh, tech.liquidityPools.find((l) => l.id === 'liq-major-high')?.price ?? tech.dayHigh);
    const roomInAtr = Math.abs(price - targetPrice) / atr;
    // Latest candle direction rule (critical, matches PROTrader screenshot!)
    const latest = tech.latestCandle;
    const candleBullish = latest.close > latest.open;
    const candleBearish = latest.close < latest.open;
    const latestCandleMatches = isSell ? candleBearish : candleBullish;
    const candleClosed = latest.isClosed;
    // Rejection wick check
    const body = Math.abs(latest.close - latest.open);
    const upperWick = latest.high - Math.max(latest.open, latest.close);
    const lowerWick = Math.min(latest.open, latest.close) - latest.low;
    const hasRejectionStructure = isSell
        ? candleBearish || upperWick > body * 0.6
        : candleBullish || lowerWick > body * 0.6;
    // Conditions (10 institutional checks matching PROTrader ARIA 10-point model)
    const conditions = [
        {
            id: 'htf_alignment',
            name: 'HTF 1H Trend Alignment',
            category: 'STRUCTURE',
            passed: tech.htfBias === dir,
            weight: 10,
            detail: `1H bias is ${tech.htfBias} vs 15m ${dir} candidate`,
        },
        {
            id: 'smc_structure',
            name: 'Recent CHoCH / BOS Confirmed',
            category: 'STRUCTURE',
            passed: Boolean(latestStruct &&
                ((isSell && latestStruct.direction === 'BEARISH') ||
                    (!isSell && latestStruct.direction === 'BULLISH'))),
            weight: 10,
            detail: latestStruct
                ? `Latest break: ${latestStruct.direction} ${latestStruct.type} @ ${latestStruct.price.toFixed(2)}`
                : 'No recent structure break',
        },
        {
            id: 'ema_stack',
            name: '20/50 EMA Stack & Live Slope',
            category: 'STRUCTURE',
            passed: isSell
                ? tech.emaStack === 'BEARISH' && tech.ema20Slope <= 0.08
                : tech.emaStack === 'BULLISH' && tech.ema20Slope >= -0.08,
            weight: 10,
            detail: `E20 ${tech.ema20.toFixed(2)} vs E50 ${tech.ema50.toFixed(2)} (${tech.emaStack} · slope ${tech.ema20Slope >= 0 ? '+' : ''}${tech.ema20Slope} ATR)`,
        },
        {
            id: 'value_zone',
            name: 'Pullback Into Value (EMA / OB / FVG)',
            category: 'CONFLUENCE',
            passed: inValueZone,
            weight: 10,
            detail: inValueZone
                ? `Price testing confluence zone ${zoneLow.toFixed(2)}–${zoneHigh.toFixed(2)}`
                : `Price extended ${(distToEmaRibbon / atr).toFixed(1)} ATR away from value`,
        },
        {
            id: 'ob_fvg_presence',
            name: 'Active Supply/Demand OB or FVG Overhead',
            category: 'CONFLUENCE',
            passed: Boolean(nearestOB || nearestFvg),
            weight: 10,
            detail: nearestFvg
                ? `${nearestFvg.type} (${nearestFvg.low.toFixed(2)}–${nearestFvg.high.toFixed(2)}) + ${nearestOB ? nearestOB.type : 'EMA'}`
                : nearestOB
                    ? `${nearestOB.type} (${nearestOB.low.toFixed(2)}–${nearestOB.high.toFixed(2)})`
                    : 'No active unmitigated OB/FVG nearby',
        },
        {
            id: 'candle_direction',
            name: 'Latest Candle Direction Agrees',
            category: 'MOMENTUM',
            passed: latestCandleMatches && candleClosed,
            weight: 10,
            critical: true,
            detail: !candleClosed
                ? `Current candle still forming (${candleBullish ? 'bullish' : 'bearish'}) — await close`
                : latestCandleMatches
                    ? `Closed ${isSell ? 'bearish' : 'bullish'} confirmation candle`
                    : `Closed candle opposed direction (${candleBullish ? 'bullish' : 'bearish'})`,
        },
        {
            id: 'stochastic_agrees',
            name: 'Stochastic Momentum Agrees',
            category: 'MOMENTUM',
            passed: tech.stochBias === dir,
            weight: 10,
            detail: `Stoch K=${tech.stochK.toFixed(1)} / D=${tech.stochD.toFixed(1)} (${tech.stochBias})`,
        },
        {
            id: 'rsi_not_exhausted',
            name: 'RSI Room (Not Overextended)',
            category: 'MOMENTUM',
            passed: isSell ? tech.rsi14 > 28 && tech.rsi14 < 68 : tech.rsi14 > 32 && tech.rsi14 < 72,
            weight: 10,
            detail: `RSI(14) at ${tech.rsi14.toFixed(1)}`,
        },
        {
            id: 'liquidity_room',
            name: 'Liquidity Target Room (≥ 1.6× ATR)',
            category: 'RISK',
            passed: roomInAtr >= 1.6,
            weight: 10,
            detail: `${roomInAtr.toFixed(2)}× ATR room toward ${targetPrice.toFixed(2)}`,
        },
        {
            id: 'volatility_spread',
            name: 'Healthy Volatility & Rejection Wick',
            category: 'TIMING',
            passed: tech.atr14 > 0 && hasRejectionStructure,
            weight: 10,
            detail: `ATR ${tech.atr14.toFixed(2)} · Spread ${tech.spread} · ${hasRejectionStructure ? 'Rejection present' : 'No rejection wick yet'}`,
        },
    ];
    const passedCount = conditions.filter((c) => c.passed).length;
    const scorePct = Math.round((passedCount / conditions.length) * 100);
    const candleRulePassed = conditions.find((c) => c.id === 'candle_direction')?.passed ?? false;
    const keyConcerns = conditions
        .filter((c) => !c.passed)
        .slice(0, 3)
        .map((c) => ({ title: c.name, detail: c.detail }));
    let status = 'AWAITING_CONFIRMATION';
    let headline = 'Awaiting confirmation';
    let subheadline = 'Review failed conditions before building an execution plan.';
    if (scorePct >= 70 && candleRulePassed) {
        status = 'CONFIRMED';
        headline = `A+ ${dir} Setup Confirmed`;
        subheadline = `${passedCount} of 10 institutional rules aligned with closed confirmation candle.`;
    }
    else if (scorePct < 50) {
        status = 'NO_SETUP';
        headline = 'Low Confluence — Stand Aside';
        subheadline = 'Insufficient structure & indicator alignment for disciplined entry.';
    }
    else if (!candleRulePassed) {
        status = 'AWAITING_CONFIRMATION';
        headline = 'Awaiting confirmation';
        subheadline = 'Latest candle direction does not meet its rule. Review this before building a plan.';
    }
    return {
        symbol: tech.symbol,
        setupName: 'BOS + Order Block Continuation',
        candidateDirection: dir,
        status,
        scorePct,
        passedCount,
        totalCount: conditions.length,
        headline,
        subheadline,
        conditions,
        keyConcerns,
        confluenceZone: {
            low: Number(zoneLow.toFixed(4)),
            high: Number(zoneHigh.toFixed(4)),
            label: nearestFvg ? `E20/E50 + ${nearestFvg.type}` : 'E20/E50 Value Zone',
        },
    };
}
export function evaluateSentinel(tech) {
    const warnings = [];
    const isSynthetic = isSyntheticSymbol(tech.symbol);
    // Session quality assessment — Deriv Synthetics run 24/7 with continuous algorithmic liquidity!
    let sessionQuality = 'MODERATE';
    if (isSynthetic) {
        sessionQuality = 'OPTIMAL';
    }
    else if (tech.session === 'LDN' || tech.session === 'NY' || tech.session === 'LDN_NY_OVERLAP') {
        sessionQuality = 'OPTIMAL';
    }
    else if (tech.session === 'TYO' || tech.session === 'SYD') {
        sessionQuality = 'LOW_LIQUIDITY';
        warnings.push(`${tech.session} session active — lower institutional volume increases fakeout & stop-hunt risk before London open.`);
    }
    // Volatility / chop detection (calibrated per market class: Synthetics naturally carry 0.4–1.1% ATR!)
    const recentCrosses = tech.emaCrosses.filter((c) => c.index >= tech.ema20Series.length - 18).length;
    const volSpikeThreshold = isSynthetic ? 1.85 : tech.symbol === 'BTC/USD' ? 1.25 : 0.42;
    let regime = 'PULLBACK_IN_TREND';
    if (recentCrosses >= 3 || tech.emaStack === 'FLAT') {
        regime = 'CHOP_RANGE';
        warnings.push('Multiple recent 20/50 EMA whipsaws detected — choppy mean-reverting regime.');
    }
    else if (tech.atrPct > volSpikeThreshold) {
        regime = 'VOLATILITY_SPIKE';
        warnings.push(`Elevated ATR volatility (${tech.atrPct}%) — widen stops or reduce size.`);
    }
    else if (Math.abs(tech.price - tech.ema20) > tech.atr14 * 1.4) {
        regime = 'TRENDING_EXPANSION';
    }
    // Liquidity sweep risk (distance to day high/low or unfilled FVG)
    const distToDayHigh = Math.abs(tech.dayHigh - tech.price) / Math.max(tech.atr14, 1e-6);
    const distToDayLow = Math.abs(tech.price - tech.dayLow) / Math.max(tech.atr14, 1e-6);
    let liquiditySweepRisk = 28;
    if (sessionQuality === 'LOW_LIQUIDITY')
        liquiditySweepRisk += 25;
    if (distToDayHigh < 0.7 || distToDayLow < 0.7) {
        liquiditySweepRisk += 22;
        warnings.push('Price trading near session extreme — high probability of liquidity sweep wick.');
    }
    if (tech.fvgs.some((f) => !f.filled && Math.abs(f.mid - tech.price) < tech.atr14 * 0.9)) {
        liquiditySweepRisk += 12;
    }
    liquiditySweepRisk = Math.min(95, liquiditySweepRisk);
    const spreadHealthy = tech.spread < tech.atr14 * 0.38;
    if (!spreadHealthy) {
        warnings.push(`Spread (${tech.spread}) is wide relative to ATR (${tech.atr14.toFixed(2)}).`);
    }
    const newsWindowClear = true; // Hookable to economic calendar feed
    let threatLevel = 'LOW';
    if (regime === 'CHOP_RANGE' || !spreadHealthy || liquiditySweepRisk >= 75) {
        threatLevel = 'HIGH';
    }
    else if (sessionQuality === 'LOW_LIQUIDITY' || regime === 'VOLATILITY_SPIKE') {
        threatLevel = 'ELEVATED';
    }
    const allowExecution = threatLevel !== 'HIGH' && spreadHealthy && newsWindowClear;
    return {
        symbol: tech.symbol,
        regime,
        sessionQuality,
        threatLevel,
        liquiditySweepRisk,
        spreadHealthy,
        newsWindowClear,
        warnings,
        summary: warnings.length === 0
            ? `Clean ${regime.toLowerCase().replace(/_/g, ' ')} during ${tech.session} session. Execution rails clear.`
            : warnings[0],
        allowExecution,
    };
}
export function evaluateOracle(tech, aria, sentinel) {
    const isSell = aria.candidateDirection !== 'BUY';
    const atr = Math.max(tech.atr14, 1e-6);
    const price = tech.price;
    const upperOB = tech.orderBlocks.find((o) => o.type === '-OB' && o.high > price);
    const lowerOB = tech.orderBlocks.find((o) => o.type === '+OB' && o.low < price);
    const majorLow = tech.liquidityPools.find((l) => l.id === 'liq-major-low')?.price ?? price - atr * 3;
    const majorHigh = tech.liquidityPools.find((l) => l.id === 'liq-major-high')?.price ?? price + atr * 3;
    // Objective probability calibration
    let primaryProb = 50;
    if (tech.htfBias === aria.candidateDirection)
        primaryProb += 11;
    if (aria.scorePct >= 80)
        primaryProb += 12;
    else if (aria.scorePct >= 70)
        primaryProb += 6;
    else
        primaryProb -= 10;
    if (tech.stochBias === aria.candidateDirection)
        primaryProb += 7;
    if (sentinel.regime === 'CHOP_RANGE')
        primaryProb -= 14;
    if (sentinel.sessionQuality === 'LOW_LIQUIDITY')
        primaryProb -= 6;
    primaryProb = Math.max(30, Math.min(78, primaryProb));
    const contrarianProb = 100 - primaryProb;
    const agreesWithAria = primaryProb >= 58 && aria.status !== 'NO_SETUP';
    if (isSell) {
        const inv = Number((Math.max(tech.ema50, price) + atr * 1.05).toFixed(2));
        const tp1 = Number((lowerOB ? Math.max(lowerOB.high, price - atr * 1.8) : price - atr * 1.8).toFixed(2));
        const tp2 = Number(Math.min(tp1 - atr * 0.8, majorLow).toFixed(2));
        const altTarget = Number((upperOB ? upperOB.mid : tech.dayHigh).toFixed(2));
        return {
            symbol: tech.symbol,
            agreesWithAria,
            convictionScore: primaryProb,
            primaryScenario: {
                title: 'Bearish Continuation From E20/E50 + Supply Confluence',
                direction: 'SELL',
                probability: primaryProb,
                trigger: `Bearish 15m candle close rejecting ${tech.ema20.toFixed(2)}–${tech.ema50.toFixed(2)} with Stochastic rolling down.`,
                targets: [tp1, tp2],
                invalidation: inv,
                rationale: `HTF (${tech.htfBias}) & LTF (${tech.ltfBias}) aligned below bearish EMA stack with unfilled downside liquidity at ${majorLow.toFixed(2)}.`,
            },
            contrarianScenario: {
                title: 'Liquidity Sweep Squeeze Above E50 Into Upper -OB',
                direction: 'BUY',
                probability: contrarianProb,
                trigger: `Clean 15m close above ${inv.toFixed(2)} reclaiming E50 and sweeping early short stops.`,
                targets: [altTarget, Number(majorHigh.toFixed(2))],
                invalidation: Number((price - atr * 1.2).toFixed(2)),
                rationale: lowerOB
                    ? `Recent tap of +OB (${lowerOB.low.toFixed(2)}–${lowerOB.high.toFixed(2)}) created responsive buying; a squeeze into ${altTarget.toFixed(2)} is the prime bear trap.`
                    : `Counter-trend buyers may force a deeper retracement toward ${altTarget.toFixed(2)} before macro supply steps in.`,
            },
            trapWarning: !tech.latestCandle.isClosed || tech.latestCandle.close > tech.latestCandle.open
                ? `TRAP ALERT: Selling into an active green/forming candle risks getting stopped out on a wick sweep above E50 (${tech.ema50.toFixed(2)}). Wait for close.`
                : `Watch for stop-run wicks above ${tech.ema50.toFixed(2)} before full displacement.`,
        };
    }
    // Bullish primary case
    const inv = Number((Math.min(tech.ema50, price) - atr * 1.05).toFixed(2));
    const tp1 = Number((upperOB ? Math.min(upperOB.low, price + atr * 1.8) : price + atr * 1.8).toFixed(2));
    const tp2 = Number(Math.max(tp1 + atr * 0.8, majorHigh).toFixed(2));
    const altTarget = Number((lowerOB ? lowerOB.mid : tech.dayLow).toFixed(2));
    return {
        symbol: tech.symbol,
        agreesWithAria,
        convictionScore: primaryProb,
        primaryScenario: {
            title: 'Bullish Continuation From E20/E50 + Demand Confluence',
            direction: 'BUY',
            probability: primaryProb,
            trigger: `Bullish 15m candle close rejecting ${tech.ema50.toFixed(2)}–${tech.ema20.toFixed(2)} with upward momentum.`,
            targets: [tp1, tp2],
            invalidation: inv,
            rationale: `Structure shifted bullish above E20/E50 ribbon with upside liquidity resting at ${majorHigh.toFixed(2)}.`,
        },
        contrarianScenario: {
            title: 'Bull Trap Breakdown Below E50 Into Demand',
            direction: 'SELL',
            probability: contrarianProb,
            trigger: `15m close below ${inv.toFixed(2)} invalidating bullish structure.`,
            targets: [altTarget, Number(majorLow.toFixed(2))],
            invalidation: Number((price + atr * 1.2).toFixed(2)),
            rationale: `Overhead supply could reject buyers and flush stops back into ${altTarget.toFixed(2)}.`,
        },
        trapWarning: !tech.latestCandle.isClosed || tech.latestCandle.close < tech.latestCandle.open
            ? `TRAP ALERT: Buying into a forming red candle risks catching a falling knife below E50 (${tech.ema50.toFixed(2)}).`
            : `Guard stops below ${inv.toFixed(2)} against liquidity sweep wicks.`,
    };
}
export function buildScannerCandidate(tech, aria, sentinel, oracle, meta) {
    let grade = 'WAIT';
    if (aria.status === 'CONFIRMED' && aria.scorePct >= 80 && sentinel.allowExecution && oracle.agreesWithAria) {
        grade = 'A+';
    }
    else if (aria.status === 'CONFIRMED' && aria.scorePct >= 70 && sentinel.allowExecution) {
        grade = 'A';
    }
    else if (aria.scorePct >= 65) {
        grade = 'B';
    }
    return {
        symbol: tech.symbol,
        marketClass: isSyntheticSymbol(tech.symbol) ? 'SYNTHETIC' : 'REGULAR',
        price: tech.price,
        changePct: tech.changePct,
        bias: aria.candidateDirection,
        htfBias: tech.htfBias,
        setupName: aria.setupName,
        ariaScore: aria.scorePct,
        status: aria.status,
        sentinelThreat: sentinel.threatLevel,
        oracleAgrees: oracle.agreesWithAria,
        grade,
        session: tech.session,
        autopilotEnabled: meta?.autopilotEnabled ?? true,
        isLiveFeed: meta?.isLiveFeed ?? false,
        hasOpenPosition: meta?.hasOpenPosition ?? false,
        lastVerdict: meta?.lastVerdict,
        lastConfidence: meta?.lastConfidence,
    };
}
//# sourceMappingURL=protraderTools.js.map