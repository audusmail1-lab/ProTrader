import { FX_CTA_SYMBOLS, INSTITUTIONAL_CORE_SYMBOLS, QUANT_CORE_ALL_SYMBOLS, SYNTHETIC_SYMBOLS, } from './derivFeed.js';
import { computeOpenUnbreakevenedRiskDollars } from './convictionSizer.js';
import { getContractMultiplier } from './riskFirewall.js';
import { computeEmaSeries } from './smcEngine.js';
// v203: IBS strictly on CORE6 real markets (NO FX — Yahoo/rollover daily FX IBS snapback artifact blocked!)
export const IBS_CORE_SYMBOLS = [
    'US100',
    'US500',
    'XAU/USD',
    'XAG/USD',
    'BTC/USD',
    'ETH/USD',
];
// v204_B: CORE6 Long-Only + FX3 Two-Way Donchian 20/10, FIX_XAG_FLAT, InvVol60, IBS maxHold=3
export const CTA_CORE_SYMBOLS = [
    'BTC/USD',
    'ETH/USD',
    'XAU/USD',
    'XAG/USD',
    'US100',
    'US500',
    'EUR/USD',
    'GBP/USD',
    'USD/JPY',
];
export const QUANT_CORE_VERSION = 'v204-multi-sleeve-quant-core';
const CRYPTO_CORE_SET = new Set(['BTC/USD', 'ETH/USD']);
export function hasDailySpliceAnomaly(bars, isCrypto = false) {
    if (bars.length < 2)
        return false;
    const maxJump = isCrypto ? 0.40 : 0.25;
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    if (!prev || prev.close <= 0 || last.close <= 0)
        return false;
    return Math.abs(last.close / prev.close - 1) > maxJump;
}
export function computeInvVol60Factor(bars) {
    if (bars.length < 26)
        return 1.0;
    const win = bars.slice(-Math.min(61, bars.length));
    const rets = [];
    for (let i = 1; i < win.length; i++) {
        if (win[i].close > 0 && win[i - 1].close > 0) {
            rets.push(Math.log(win[i].close / win[i - 1].close));
        }
    }
    if (rets.length < 20)
        return 1.0;
    const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, r) => a + (r - mu) ** 2, 0) / (rets.length - 1);
    const sd = Math.sqrt(variance);
    if (!Number.isFinite(sd) || sd < 1e-6)
        return 1.0;
    return Number(Math.max(0.5, Math.min(1.5, 0.012 / sd)).toFixed(3));
}
export { INSTITUTIONAL_CORE_SYMBOLS, QUANT_CORE_ALL_SYMBOLS };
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
 * v204: Filters non-crypto price-splice anomalies (e.g. >25% single-day vendor switch like DE40 grxeur +271%).
 */
export function getClosedDailyBars(dailyCandles, symbol) {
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
    const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    const isCrypto = symbol ? CRYPTO_CORE_SET.has(symbol) : false;
    if (!isCrypto && sorted.length >= 2) {
        for (let i = sorted.length - 1; i >= 1; i--) {
            if (Math.abs(sorted[i].close / sorted[i - 1].close - 1) > 0.25) {
                return sorted.slice(i);
            }
        }
    }
    return sorted;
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
    const closed = getClosedDailyBars(dailyCandles, symbol);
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
                ema50: null,
                aboveEma50: false,
                ibs: null,
                high20: null,
                low20: null,
                low10: null,
                high10: null,
                atr14: null,
                atr20: null,
                ibsEligible,
                ctaEligible,
                activeSignal: 'NONE',
                signalDirection: 'NEUTRAL',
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
    const ema50Series = computeEmaSeries(closes, 50);
    const ema50 = ema50Series[ema50Series.length - 1] ?? last.close;
    const aboveEma50 = last.close > ema50;
    // v204 FIX_XAG_FLAT: Flat daily bars (high <= low) must NEVER compute IBS=0 and fire ghost buys!
    const range = last.high - last.low;
    const isFlatBar = range <= 0;
    const ibs = isFlatBar ? null : Number(((last.close - last.low) / range).toFixed(3));
    const prior20Bars = closed.slice(-21, -1);
    const high20 = prior20Bars.length > 0 ? Math.max(...prior20Bars.map((b) => b.high)) : last.close;
    const low20 = prior20Bars.length > 0 ? Math.min(...prior20Bars.map((b) => b.low)) : last.close;
    const prior10Bars = closed.slice(-11, -1);
    const low10 = prior10Bars.length > 0 ? Math.min(...prior10Bars.map((b) => b.low)) : last.close;
    const high10 = prior10Bars.length > 0 ? Math.max(...prior10Bars.map((b) => b.high)) : last.close;
    // v204_B: CORE6 Long-Only CTA / FX3 Two-Way CTA 20/10 + CORE6 IBS<=0.25 (>EMA50, non-flat!)
    const isFxSymbol = FX_CTA_SYMBOLS.includes(symbol);
    const ctaLong = ctaEligible && last.close > high20;
    const ctaShort = isFxSymbol && last.close < low20;
    const ctaSignal = ctaLong || ctaShort;
    const ibsSignal = ibsEligible && !isFlatBar && ibs !== null && ibs <= 0.25 && aboveEma50;
    const activeSignal = ctaSignal
        ? 'QUANT_CTA'
        : ibsSignal
            ? 'QUANT_IBS'
            : 'NONE';
    const signalDirection = ctaLong
        ? 'BUY'
        : ctaShort
            ? 'SELL'
            : ibsSignal
                ? 'BUY'
                : 'NEUTRAL';
    const riskPctIfTriggered = ctaSignal ? 1.0 : ibsSignal ? 1.0 : 0;
    const lastClosedDayUtc = new Date(last.time * 1000).toISOString().slice(0, 10);
    let statusLabel = 'WATCHING';
    let detail = isFlatBar
        ? `Flat 1D bar (H=L=${roundP(last.close, symbol)}) — IBS blocked (FIX_XAG_FLAT)`
        : `IBS ${ibs?.toFixed(2) ?? 'n/a'} · ${aboveEma50 ? '>EMA50' : '<EMA50'} · ${aboveSma200 ? 'BULL' : 'BEAR'} vs SMA${smaLen}`;
    if (ctaLong) {
        statusLabel = 'CTA LONG READY';
        detail = `Closed ${roundP(last.close, symbol)} > 20d High ${roundP(high20, symbol)} (v204_B ${isFxSymbol ? 'FX 2W' : 'CORE6 LO'})`;
    }
    else if (ctaShort) {
        statusLabel = 'CTA SHORT READY';
        detail = `Closed ${roundP(last.close, symbol)} < 20d Low ${roundP(low20, symbol)} (v204_B FX3 2W)`;
    }
    else if (ibsSignal) {
        statusLabel = 'IBS READY';
        detail = `IBS ${ibs?.toFixed(2)} ≤ 0.25 & >EMA50 (v204_B maxHold=3d)`;
    }
    else if (ibsEligible && !isFlatBar && ibs !== null && ibs <= 0.25 && !aboveEma50) {
        statusLabel = 'IBS GATED (<EMA50)';
        detail = `IBS ${ibs.toFixed(2)} ≤ 0.25 skipped — close ${roundP(last.close, symbol)} < EMA50 ${roundP(ema50, symbol)}`;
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
            ema50: roundP(ema50, symbol),
            aboveEma50,
            ibs,
            high20: roundP(high20, symbol),
            low20: roundP(low20, symbol),
            low10: roundP(low10, symbol),
            high10: roundP(high10, symbol),
            atr14: roundP(atr14, symbol),
            atr20: roundP(atr20, symbol),
            ibsEligible,
            ctaEligible,
            activeSignal,
            signalDirection,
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
    const { symbol, dailyCandles, portfolio, openPositions, riskConfig, liveEntryPrice, portfolioDrawdownR } = params;
    const metrics = computeDailyMetrics(symbol, dailyCandles);
    if (!QUANT_CORE_ALL_SYMBOLS.includes(symbol)) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: `${symbol} is outside the 9-market v203 Two-Way Quant Core mandate.`,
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
    const direction = status.signalDirection === 'SELL' ? 'SELL' : 'BUY';
    const isBuy = direction === 'BUY';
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
        isBuy &&
        typeof liveEntryPrice === 'number' &&
        Number.isFinite(liveEntryPrice) &&
        status.low10 !== null &&
        liveEntryPrice < status.low10) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: 'CTA LONG catch-up skipped — live price already fell below 10-day low.',
        };
    }
    if (status.activeSignal === 'QUANT_CTA' &&
        !isBuy &&
        typeof liveEntryPrice === 'number' &&
        Number.isFinite(liveEntryPrice) &&
        status.high10 !== null &&
        status.high10 !== undefined &&
        liveEntryPrice > status.high10) {
        return {
            signal: 'NONE',
            plan: null,
            metrics,
            reason: 'CTA SHORT catch-up skipped — live price already climbed above 10-day high.',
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
    const stopLoss = roundP(isBuy ? entry - slDist : entry + slDist, symbol);
    const actualRiskDist = Math.max(Math.abs(entry - stopLoss), entry * 0.001);
    const tpMultiple = isCta ? 10.0 : 3.0;
    const takeProfit = roundP(isBuy ? entry + actualRiskDist * tpMultiple : entry - actualRiskDist * tpMultiple, symbol);
    const maxOpenPct = riskConfig.maxOpenPortfolioRiskPct ?? 5.0;
    const safeEquity = Math.max(100, portfolio.equity);
    const openRiskDollars = computeOpenUnbreakevenedRiskDollars(openPositions);
    const maxOpenDollars = safeEquity * (maxOpenPct / 100);
    const remainingDollars = Math.max(0, maxOpenDollars - openRiskDollars);
    // U4 Adaptive Drawdown Volatility Scaling + v204_B Gate-5 live canary cap (0.50% on ctrader_real)
    const ddScaled = (portfolioDrawdownR ?? 0) > 6.0;
    const isLiveReal = portfolio.activeAccountKind === 'ctrader_live';
    const baseRiskPct = isLiveReal ? 0.5 : status.riskPctIfTriggered;
    const invVolFactor = isLiveReal ? computeInvVol60Factor(metrics.closedBars) : 1.0;
    const riskPct = Number((baseRiskPct * invVolFactor * (ddScaled ? 0.5 : 1.0)).toFixed(2));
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
        ? `APEX Quant Core v204_B · Daily CTA 20/10 ${isBuy ? 'Long' : 'Short'}`
        : 'APEX Quant Core v204_B · Daily IBS<0.25 (>EMA50, 3d)';
    const basePillars = isCta
        ? [
            `v204_B CTA 20/10 ${isBuy ? 'Long' : 'Short'} (CORE6 LO / FX3 2W)`,
            'Chandelier 3.0× ATR Iron Stop',
            isBuy ? '10-Day Low Trend Exit' : '10-Day High Trend Exit',
        ]
        : [
            'v204_B IBS<0.25 + >EMA50 + FIX_XAG_FLAT (CORE6)',
            '2.0× ATR Iron Stop · Prev High / IBS≥0.75 / 3d Exit',
        ];
    if (ddScaled) {
        basePillars.push(`U4 DD Volatility Scaling 0.5× (DD ${portfolioDrawdownR?.toFixed(1)}R > 6.0R)`);
    }
    const plan = {
        id: `qc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        direction,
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
        convictionPillars: basePillars,
        strategyEngine: status.activeSignal,
        rationale: isCta
            ? isBuy
                ? `Closed 1D ${symbol} (${entry}) broke above 20-day high (${status.high20}). Risk ${riskPct.toFixed(2)}%${ddScaled ? ' [DD scaled 0.5×]' : ''} with 3.0× ATR Chandelier Iron Stop.`
                : `Closed 1D ${symbol} (${entry}) broke below 20-day low (${status.low20}). Risk ${riskPct.toFixed(2)}%${ddScaled ? ' [DD scaled 0.5×]' : ''} with 3.0× ATR Chandelier Iron Stop.`
            : `Closed 1D ${symbol} IBS=${status.ibs?.toFixed(2)} ≤ 0.25 & >EMA50 (${status.ema50}). Risk ${riskPct.toFixed(2)}%${ddScaled ? ' [DD scaled 0.5×]' : ''} with 2.0× ATR Iron Stop.`,
        triggers: isCta
            ? isBuy
                ? [`Exit on 1D close < 10d low (${status.low10})`, 'Trail daily via Chandelier 3.0× ATR']
                : [`Exit on 1D close > 10d high (${status.high10})`, 'Trail daily downward via Chandelier 3.0× ATR']
            : ['Exit on 1D close > prior day high', 'Exit on 1D IBS ≥ 0.75 or 3-day max hold (v204_B)'],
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
        if (nextDaysHeld >= 3) {
            return {
                action: 'EXIT',
                exitPrice: roundP(lastClosed.close, pos.symbol),
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: 'IBS 3-Day Max Hold Time Exit (v204_B)',
            };
        }
        return {
            action: 'HOLD',
            daysHeld: nextDaysHeld,
            dailyEpoch: lastClosed.time,
            reason: `Holding IBS (day ${nextDaysHeld}/3, IBS ${status.ibs?.toFixed(2) ?? 'n/a'})`,
        };
    }
    // QUANT_CTA exit & monotonic Chandelier trail (two-way: BUY + SELL)
    if (pos.direction === 'SELL') {
        if (status.high10 !== null && status.high10 !== undefined && lastClosed.close > status.high10) {
            return {
                action: 'EXIT',
                exitPrice: roundP(lastClosed.close, pos.symbol),
                daysHeld: nextDaysHeld,
                dailyEpoch: lastClosed.time,
                reason: `CTA Short Exit: 1D close ${roundP(lastClosed.close, pos.symbol)} > 10d high ${status.high10}`,
            };
        }
        const atr20Short = status.atr20 ?? 0;
        if (atr20Short > 0) {
            const candidateSl = roundP(lastClosed.close + atr20Short * 3.0, pos.symbol);
            if (candidateSl < pos.stopLoss) {
                return {
                    action: 'TRAIL_SL',
                    newStopLoss: candidateSl,
                    daysHeld: nextDaysHeld,
                    dailyEpoch: lastClosed.time,
                    reason: `Chandelier 3.0× ATR Short Daily Trail → ${candidateSl} (day ${nextDaysHeld})`,
                };
            }
        }
        return {
            action: 'HOLD',
            daysHeld: nextDaysHeld,
            dailyEpoch: lastClosed.time,
            reason: `Holding CTA Short (day ${nextDaysHeld}, 10d high ${status.high10 ?? 'n/a'})`,
        };
    }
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
    const symbols = QUANT_CORE_ALL_SYMBOLS.map((sym) => computeDailyMetrics(sym, params.dailyCandlesBySymbol.get(sym) ?? []).status);
    const readyCount = symbols.filter((s) => s.activeSignal !== 'NONE').length;
    const loadedCount = symbols.filter((s) => s.dailyBarsLoaded >= 25).length;
    return {
        active: params.active,
        version: QUANT_CORE_VERSION,
        coreSymbols: [...QUANT_CORE_ALL_SYMBOLS],
        retiredSyntheticsCount: SYNTHETIC_SYMBOLS.length,
        openPortfolioRiskPct,
        maxOpenPortfolioRiskPct: maxOpenPct,
        symbols,
        summary: params.active
            ? `${loadedCount}/${QUANT_CORE_ALL_SYMBOLS.length} real markets synced (CORE6+3FX Two-Way CTA + CORE6 IBS>EMA50) · ${readyCount} signal(s) ready · Open risk ${openPortfolioRiskPct.toFixed(1)}% / ${maxOpenPct.toFixed(1)}%.`
            : `Quant Core v203 active (hybrid) · ${loadedCount}/${QUANT_CORE_ALL_SYMBOLS.length} real markets synced · ${readyCount} signal(s) ready.`,
    };
}
//# sourceMappingURL=quantCoreEngine.js.map