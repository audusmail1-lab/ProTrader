import { INSTITUTIONAL_CORE_SYMBOLS, SYNTHETIC_SYMBOLS } from './derivFeed.js';
import { computeOpenUnbreakevenedRiskDollars } from './convictionSizer.js';
import { getContractMultiplier } from './riskFirewall.js';
export const IBS_CORE_SYMBOLS = ['US100', 'US500', 'XAU/USD', 'XAG/USD'];
export const CTA_CORE_SYMBOLS = ['BTC/USD', 'ETH/USD', 'XAU/USD', 'XAG/USD', 'US100'];
export const QUANT_CORE_VERSION = 'v200-institutional-quant-core';
export { INSTITUTIONAL_CORE_SYMBOLS };
export function getSymbolDecimals(symbol) {
    if (symbol.includes('JPY') || symbol === 'BOOM1000' || symbol === 'XAG/USD')
        return 3;
    if (symbol === 'EUR/USD' || symbol === 'GBP/USD')
        return 5;
    if (symbol === 'R_50')
        return 4;
    return 2;
}
function roundP(value, symbol) {
    return Number(value.toFixed(getSymbolDecimals(symbol)));
}
/**
 * Returns strictly closed daily candles sorted ascending & deduplicated by unix epoch.
 */
export function getClosedDailyBars(dailyCandles) {
    const byTime = new Map();
    for (const c of dailyCandles) {
        if (!c || !c.isClosed)
            continue;
        if (!Number.isFinite(c.open) || !Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) {
            continue;
        }
        if (c.high < c.low || c.close <= 0)
            continue;
        byTime.set(c.time, c);
    }
    return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}
function computeDailyAtrSeries(bars, period) {
    if (bars.length === 0)
        return [];
    const tr = [Math.max(bars[0].high - bars[0].low, 1e-6)];
    for (let i = 1; i < bars.length; i++) {
        tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close), 1e-6));
    }
    const k = 2 / (period + 1);
    const out = [tr[0]];
    for (let i = 1; i < tr.length; i++) {
        out.push(tr[i] * k + out[i - 1] * (1 - k));
    }
    return out;
}
export function computeDailyMetrics(symbol, dailyCandles = []) {
    const closed = getClosedDailyBars(dailyCandles);
    const ibsEligible = IBS_CORE_SYMBOLS.includes(symbol);
    const ctaEligible = CTA_CORE_SYMBOLS.includes(symbol);
    if (closed.length < 25) {
        return {
            closedBars: closed,
            lastClosed: closed[closed.length - 1] ?? null,
            prevBar: closed[closed.length - 2] ?? null,
            status: {
                symbol,
                dailyBarsLoaded: closed.length,
                lastClosedDayUtc: closed.length
                    ? new Date(closed[closed.length - 1].time * 1000).toISOString().slice(0, 10)
                    : null,
                lastClose: closed.length ? roundP(closed[closed.length - 1].close, symbol) : null,
                sma200: null,
                aboveSma200: false,
                ibs: null,
                high20: null,
                low10: null,
                atr14: null,
                atr20: null,
                ibsEligible,
                ctaEligible,
                activeSignal: 'NONE',
                riskPctIfTriggered: 0,
                statusLabel: 'WARMING UP',
                detail: `Loading 1D history (${closed.length}/25 bars minimum).`,
            },
        };
    }
    const last = closed[closed.length - 1];
    const prev = closed[closed.length - 2];
    const closes = closed.map((b) => b.close);
    const atr14Arr = computeDailyAtrSeries(closed, 14);
    const atr20Arr = computeDailyAtrSeries(closed, 20);
    const atr14 = atr14Arr[atr14Arr.length - 1];
    const atr20 = atr20Arr[atr20Arr.length - 1];
    // Deriv WS returns ~174-178 daily bars for FX/Metals/Indices (250 for Crypto).
    // Clamp SMA window gracefully within [50, 200] so regime sizing works immediately on boot.
    const smaLen = Math.min(200, Math.max(50, closes.length));
    const smaSlice = closes.slice(-smaLen);
    const sma200 = smaSlice.reduce((a, b) => a + b, 0) / smaSlice.length;
    const aboveSma200 = last.close > sma200;
    const range = last.high - last.low;
    const ibs = range > 0 ? Number(((last.close - last.low) / range).toFixed(3)) : 0.5;
    const prior20 = closes.slice(-21, -1);
    const high20 = prior20.length > 0 ? Math.max(...prior20) : last.close;
    const prior10 = closes.slice(-11, -1);
    const low10 = prior10.length > 0 ? Math.min(...prior10) : last.close;
    const ctaSignal = ctaEligible && last.close > high20;
    const ibsSignal = ibsEligible && ibs <= 0.25;
    const activeSignal = ctaSignal
        ? 'QUANT_CTA'
        : ibsSignal
            ? 'QUANT_IBS'
            : 'NONE';
    const riskPctIfTriggered = ctaSignal
        ? 1.0
        : ibsSignal
            ? aboveSma200
                ? 1.0
                : 0.5
            : 0;
    const lastClosedDayUtc = new Date(last.time * 1000).toISOString().slice(0, 10);
    let statusLabel = 'WATCHING';
    let detail = `IBS ${ibs.toFixed(2)} · ${aboveSma200 ? 'BULL' : 'BEAR'} vs SMA${smaLen}`;
    if (ctaSignal) {
        statusLabel = 'CTA READY';
        detail = `Closed ${roundP(last.close, symbol)} > 20d High ${roundP(high20, symbol)} (1.00% risk)`;
    }
    else if (ibsSignal) {
        statusLabel = aboveSma200 ? 'IBS READY' : 'IBS BEAR';
        detail = `IBS ${ibs.toFixed(2)} ≤ 0.25 (${aboveSma200 ? 'Bull 1.00%' : 'Bear Snapback 0.50%'})`;
    }
    return {
        closedBars: closed,
        lastClosed: last,
        prevBar: prev,
        status: {
            symbol,
            dailyBarsLoaded: closed.length,
            lastClosedDayUtc,
            lastClose: roundP(last.close, symbol),
            sma200: roundP(sma200, symbol),
            aboveSma200,
            ibs,
            high20: roundP(high20, symbol),
            low10: roundP(low10, symbol),
            atr14: roundP(atr14, symbol),
            atr20: roundP(atr20, symbol),
            ibsEligible,
            ctaEligible,
            activeSignal,
            riskPctIfTriggered,
            statusLabel,
            detail,
        },
    };
}
/**
 * Evaluates Pillar 2 (Daily CTA 20/10 Trend) and Pillar 1 (Daily IBS < 0.25 Pullback)
 * strictly on closed 1D bars across the 6 real institutional markets.
 */
export function evaluateQuantCoreEntry(params) {
    const { symbol, dailyCandles, portfolio, openPositions, riskConfig, liveEntryPrice } = params;
    const metrics = computeDailyMetrics(symbol, dailyCandles);
    if (!INSTITUTIONAL_CORE_SYMBOLS.includes(symbol)) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: `${symbol} is outside the 6-market Institutional Quant Core mandate.`,
        };
    }
    const { status, lastClosed } = metrics;
    if (!lastClosed || status.activeSignal === 'NONE') {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: status.detail,
        };
    }
    if (status.activeSignal === 'QUANT_IBS' &&
        typeof liveEntryPrice === 'number' &&
        Number.isFinite(liveEntryPrice) &&
        metrics.prevBar &&
        liveEntryPrice > metrics.prevBar.high) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: 'IBS catch-up skipped — live price already cleared prior day high.',
        };
    }
    if (status.activeSignal === 'QUANT_CTA' &&
        typeof liveEntryPrice === 'number' &&
        Number.isFinite(liveEntryPrice) &&
        status.low10 !== null &&
        liveEntryPrice < status.low10) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: 'CTA catch-up skipped — live price already fell below 10-day low.',
        };
    }
    const entry = typeof liveEntryPrice === 'number' && Number.isFinite(liveEntryPrice) && liveEntryPrice > 0
        ? liveEntryPrice
        : lastClosed.close;
    const isCta = status.activeSignal === 'QUANT_CTA';
    const atr = isCta ? status.atr20 ?? 0 : status.atr14 ?? 0;
    const slDist = isCta
        ? Math.max(atr * 3.0, entry * 0.01)
        : Math.max(atr * 2.0, entry * 0.005);
    const stopLoss = roundP(entry - slDist, symbol);
    const actualRiskDist = Math.max(entry - stopLoss, entry * 0.001);
    const tpMultiple = isCta ? 10.0 : 3.0;
    const takeProfit = roundP(entry + actualRiskDist * tpMultiple, symbol);
    const maxOpenPct = riskConfig.maxOpenPortfolioRiskPct ?? 5.0;
    const safeEquity = Math.max(100, portfolio.equity);
    const openRiskDollars = computeOpenUnbreakevenedRiskDollars(openPositions);
    const maxOpenDollars = safeEquity * (maxOpenPct / 100);
    const remainingDollars = Math.max(0, maxOpenDollars - openRiskDollars);
    const riskPct = status.riskPctIfTriggered;
    const desiredRiskDollars = Number((safeEquity * (riskPct / 100)).toFixed(2));
    const cappedRiskDollars = portfolio.killSwitchEngaged || remainingDollars <= 0
        ? 0
        : Math.min(desiredRiskDollars, Number(remainingDollars.toFixed(2)));
    const multiplier = getContractMultiplier(symbol);
    const maxLotCap = portfolio.activeAccountKind === 'paper' && multiplier <= 1 ? 50.0 : 5.0;
    const rawLots = cappedRiskDollars > 0 ? cappedRiskDollars / Math.max(actualRiskDist * multiplier, 1e-6) : 0;
    const lotSize = cappedRiskDollars <= 0
        ? 0.01
        : Number(Math.max(0.01, Math.min(maxLotCap, rawLots)).toFixed(2));
    const actualRiskDollars = cappedRiskDollars <= 0 ? 0 : Number((lotSize * actualRiskDist * multiplier).toFixed(2));
    const setupName = isCta
        ? 'APEX Quant Core · Daily CTA 20/10 Trend'
        : status.aboveSma200
            ? 'APEX Quant Core · Daily IBS<0.25 Pullback'
            : 'APEX Quant Core · Daily IBS<0.25 Bear Snapback (0.5%)';
    const plan = {
        id: `qc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        direction: 'BUY',
        setupName,
        entryType: 'MARKET',
        entryPrice: roundP(entry, symbol),
        stopLoss,
        takeProfit1: takeProfit,
        takeProfit2: takeProfit,
        takeProfit3: takeProfit,
        invalidationPrice: stopLoss,
        riskReward1: tpMultiple,
        riskReward2: tpMultiple,
        atrMultipleSl: Number((actualRiskDist / Math.max(atr, 1e-6)).toFixed(2)),
        lotSize,
        riskDollars: actualRiskDollars,
        convictionTier: riskPct >= 1.0 ? 'HIGH_A_PLUS' : 'STANDARD_A',
        convictionRiskPct: riskPct,
        convictionPillars: isCta
            ? ['5-Yr CTA 20/10 Breakout (PF 2.18)', 'Chandelier 3.0× ATR Iron Stop', '10-Day Low Trend Exit']
            : [
                '5-Yr IBS<0.25 Pullback (70% WR, t=+4.82)',
                status.aboveSma200 ? 'Bull Regime (>SMA200 · 1.00%)' : 'Bear Regime (<SMA200 · 0.50%)',
                '2.0× ATR Iron Stop · Prev High / IBS≥0.75 Exit',
            ],
        strategyEngine: status.activeSignal,
        rationale: isCta
            ? `Closed 1D ${symbol} (${entry}) broke above 20-day high (${status.high20}). Risk ${riskPct.toFixed(2)}% with 3.0× ATR Chandelier Iron Stop.`
            : `Closed 1D ${symbol} IBS=${status.ibs?.toFixed(2)} ≤ 0.25 (${status.aboveSma200 ? 'Bull > SMA200' : 'Bear < SMA200'}). Risk ${riskPct.toFixed(2)}% with 2.0× ATR Iron Stop.`,
        triggers: isCta
            ? [`Exit on 1D close < 10d low (${status.low10})`, 'Trail daily via Chandelier 3.0× ATR']
            : ['Exit on 1D close > prior day high', 'Exit on 1D IBS ≥ 0.75 or 10-day max hold'],
    };
    return {
        signal: status.activeSignal,
        plan,
        metrics,
        reason: plan.rationale,
    };
}
/**
 * Evaluates daily exit & monotonic Chandelier trailing stop rules strictly on newly closed 1D bars.
 * Idempotent per daily bar epoch (`pos.lastDailyEvalEpoch`).
 */
export function evaluateQuantCoreDailyExitAndTrail(pos, dailyCandles) {
    const currentDays = pos.daysHeld ?? 0;
    if (pos.strategyEngine !== 'QUANT_IBS' && pos.strategyEngine !== 'QUANT_CTA') {
        return { action: 'HOLD', daysHeld: currentDays, dailyEpoch: pos.lastDailyEvalEpoch ?? null, reason: 'Not a Quant Core position' };
    }
    const metrics = computeDailyMetrics(pos.symbol, dailyCandles);
    const { lastClosed, prevBar, status } = metrics;
    if (!lastClosed) {
        return { action: 'HOLD', daysHeld: currentDays, dailyEpoch: pos.lastDailyEvalEpoch ?? null, reason: 'No closed 1D bar' };
    }
    // Idempotency guard: never double-process the same closed daily bar.
    // When entryDailyBarEpoch initializes pos.lastDailyEvalEpoch, evaluate the very next daily close with zero off-by-1-day lag.
    if (pos.lastDailyEvalEpoch !== undefined) {
        if (lastClosed.time <= pos.lastDailyEvalEpoch) {
            return { action: 'HOLD', daysHeld: currentDays, dailyEpoch: pos.lastDailyEvalEpoch, reason: 'Daily bar already evaluated' };
        }
    }
    else if (lastClosed.time <= pos.openedAt) {
        return { action: 'HOLD', daysHeld: currentDays, dailyEpoch: null, reason: 'Awaiting first post-entry 1D close' };
    }
    const nextDaysHeld = currentDays + 1;
    if (pos.strategyEngine === 'QUANT_IBS') {
        if (prevBar && lastClosed.close > prevBar.high) {
            return {
                action: 'EXIT',
                exitPrice: roundP(lastClosed.close, pos.symbol),
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: `IBS Pullback Target: 1D close ${roundP(lastClosed.close, pos.symbol)} > prior high ${roundP(prevBar.high, pos.symbol)}`,
            };
        }
        if (status.ibs !== null && status.ibs >= 0.75) {
            return {
                action: 'EXIT',
                exitPrice: roundP(lastClosed.close, pos.symbol),
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: `IBS Reversion Complete: 1D IBS ${status.ibs.toFixed(2)} ≥ 0.75`,
            };
        }
        if (nextDaysHeld >= 10) {
            return {
                action: 'EXIT',
                exitPrice: roundP(lastClosed.close, pos.symbol),
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: 'IBS 10-Day Max Hold Time Exit',
            };
        }
        return {
            action: 'HOLD',
            daysHeld: nextDaysHeld,
            dailyEpoch: lastClosed.time,
            reason: `Holding IBS (day ${nextDaysHeld}/10, IBS ${status.ibs?.toFixed(2) ?? 'n/a'})`,
        };
    }
    // QUANT_CTA exit & monotonic Chandelier trail
    if (status.low10 !== null && lastClosed.close < status.low10) {
        return {
            action: 'EXIT',
            exitPrice: roundP(lastClosed.close, pos.symbol),
            daysHeld: nextDaysHeld,
            dailyEpoch: lastClosed.time,
            reason: `CTA Trend Exit: 1D close ${roundP(lastClosed.close, pos.symbol)} < 10d low ${status.low10}`,
        };
    }
    const atr20 = status.atr20 ?? 0;
    if (atr20 > 0) {
        const candidateSl = roundP(lastClosed.close - atr20 * 3.0, pos.symbol);
        if (candidateSl > pos.stopLoss) {
            return {
                action: 'TRAIL_SL',
                newStopLoss: candidateSl,
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: `Chandelier 3.0× ATR Daily Trail → ${candidateSl} (day ${nextDaysHeld})`,
            };
        }
    }
    return {
        action: 'HOLD',
        daysHeld: nextDaysHeld,
        dailyEpoch: lastClosed.time,
        reason: `Holding CTA Trend (day ${nextDaysHeld}, 10d low ${status.low10 ?? 'n/a'})`,
    };
}
export function buildQuantCoreSnapshot(params) {
    const maxOpenPct = params.maxOpenPortfolioRiskPct ?? 5.0;
    const safeEq = Math.max(100, params.equity);
    const openRiskDollars = computeOpenUnbreakevenedRiskDollars(params.openPositions);
    const openPortfolioRiskPct = Number(((openRiskDollars / safeEq) * 100).toFixed(2));
    const symbols = INSTITUTIONAL_CORE_SYMBOLS.map((sym) => computeDailyMetrics(sym, params.dailyCandlesBySymbol.get(sym) ?? []).status);
    const readyCount = symbols.filter((s) => s.activeSignal !== 'NONE').length;
    const loadedCount = symbols.filter((s) => s.dailyBarsLoaded >= 25).length;
    return {
        active: params.active,
        version: QUANT_CORE_VERSION,
        coreSymbols: [...INSTITUTIONAL_CORE_SYMBOLS],
        retiredSyntheticsCount: SYNTHETIC_SYMBOLS.length,
        openPortfolioRiskPct,
        maxOpenPortfolioRiskPct: maxOpenPct,
        symbols,
        summary: params.active
            ? `${loadedCount}/${INSTITUTIONAL_CORE_SYMBOLS.length} real markets synced · ${readyCount} signal(s) ready · Open risk ${openPortfolioRiskPct.toFixed(1)}% / ${maxOpenPct.toFixed(1)}% · ${SYNTHETIC_SYMBOLS.length} PRNG synthetics retired.`
            : 'Quant Core standby (Replay / Intraday mode).',
    };
}
//# sourceMappingURL=quantCoreEngine.js.map