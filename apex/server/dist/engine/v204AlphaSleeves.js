import { computeOpenUnbreakevenedRiskDollars } from './convictionSizer.js';
import { getSymbolClusterId, getContractMultiplier, isV204SleeveEngine } from './riskFirewall.js';
import { computeEmaSeries } from './smcEngine.js';
import { getClosedDailyBars, getSymbolDecimals } from './quantCoreEngine.js';
export const V204_SLEEVE_SYMBOLS = ['US100', 'XAU/USD', 'BTC/USD', 'ETH/USD'];
const CRYPTO_SET = new Set(['BTC/USD', 'ETH/USD']);
/**
 * Verified Gate-5 canary risk per trade (% of equity on ctrader_real; 2x on paper capped by portfolio heat).
 * Grounded in Project Implosion + Ablation + Breadth experiments:
 *   - ORB_GAO: 5/5 yrs+ incl. 2026 Vault +4.49R ($0 swap)
 *   - XAU_DON_4H: 5/5 yrs+ incl. 2026 Vault +2.87R
 *   - H4_PB_C1: 4/5 yrs+ incl. 2026 Vault +2.23R (top 5y standalone Sh 1.446)
 *   - CRYPTO_DON_4H: modest 5% satellite weight for 24/7 weekend diversification (+27.14R wknd MTM, corr 0.12)
 *   - IVOL_NYBAR: cTrader-tight-spread only (spread/SL <= 8%, blocked on wide Deriv feeds)
 */
export const V204_CANARY_RISK_PCT = {
    V204_ORB_GAO: 0.15,
    V204_XAU_DON_4H: 0.10,
    V204_H4_PB_C1: 0.08,
    V204_CRYPTO_DON_4H: 0.05,
    V204_IVOL_NYBAR: 0.05,
};
function roundP(value, symbol) {
    return Number(value.toFixed(getSymbolDecimals(symbol)));
}
const NY_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});
export function parseNewYork(sec) {
    const parts = NY_FMT.formatToParts(new Date(sec * 1000));
    const map = {};
    for (const p of parts)
        map[p.type] = p.value;
    return {
        date: `${map.year}-${map.month}-${map.day}`,
        hhmm: (Number(map.hour) % 24) * 100 + Number(map.minute),
    };
}
export function checkFeedHygiene(bars, tfSec, isCrypto) {
    if (bars.length === 0)
        return { ok: false, reason: 'Empty bar stream' };
    const last = bars[bars.length - 1];
    if (!Number.isFinite(last.open) || !Number.isFinite(last.high) || !Number.isFinite(last.low) || !Number.isFinite(last.close)) {
        return { ok: false, reason: 'Non-finite OHLC value' };
    }
    if (last.high <= last.low) {
        return { ok: false, reason: `Flat signal bar (H=L=${last.close})` };
    }
    if (bars.length >= 2) {
        const prev = bars[bars.length - 2];
        const gap = last.time - prev.time;
        // Allow standard weekend closures on non-crypto feeds (> 36h), block intraday blackouts (> 2*tfSec)
        if (gap > 2 * tfSec && (isCrypto || gap < 36 * 3600)) {
            return { ok: false, reason: `Intraday feed blackout gap (${gap}s > ${2 * tfSec}s)` };
        }
        if (prev.close > 0) {
            const maxJump = isCrypto ? 0.30 : 0.15;
            const jump = Math.abs(last.close / prev.close - 1);
            if (jump > maxJump) {
                return {
                    ok: false,
                    reason: `Price-splice anomaly (${(jump * 100).toFixed(1)}% jump > ${(maxJump * 100).toFixed(0)}%)`,
                };
            }
        }
    }
    return { ok: true };
}
export function aggregateClosedCandles(candles15m, tfSec, minSubBars) {
    const closed15 = candles15m
        .filter((c) => c && c.isClosed && Number.isFinite(c.close) && c.close > 0 && c.high >= c.low)
        .sort((a, b) => a.time - b.time);
    const buckets = new Map();
    for (const c of closed15) {
        const bt = Math.floor(c.time / tfSec) * tfSec;
        const cur = buckets.get(bt);
        if (!cur) {
            buckets.set(bt, {
                bar: { time: bt, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, isClosed: true },
                count: 1,
            });
        }
        else {
            if (c.high > cur.bar.high)
                cur.bar.high = c.high;
            if (c.low < cur.bar.low)
                cur.bar.low = c.low;
            cur.bar.close = c.close;
            cur.bar.volume += c.volume;
            cur.count += 1;
        }
    }
    const out = [];
    for (const [, entry] of Array.from(buckets.entries()).sort((a, b) => a[0] - b[0])) {
        if (entry.count >= minSubBars) {
            out.push(entry.bar);
        }
    }
    return out;
}
function computeWilderAtr(bars, period = 14) {
    if (bars.length < 2)
        return 0;
    const start = Math.max(1, bars.length - period * 3);
    const trs = [];
    for (let i = start; i < bars.length; i++) {
        const b = bars[i];
        const p = bars[i - 1].close;
        trs.push(Math.max(b.high - b.low, Math.abs(b.high - p), Math.abs(b.low - p)));
    }
    const p = Math.min(period, trs.length);
    let atr = trs.slice(0, p).reduce((a, b) => a + b, 0) / p;
    for (let i = p; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
}
function buildPlan(params) {
    const { engine, symbol, direction, entry, slDist, atr, spread, tpMultiple, setupName, rationale, triggers, portfolio, openPositions, riskConfig, portfolioDrawdownR, } = params;
    if (!(entry > 0) || !(slDist > 0))
        return null;
    const isBuy = direction === 'BUY';
    const stopLoss = roundP(isBuy ? entry - slDist : entry + slDist, symbol);
    const riskDist = Math.max(Math.abs(entry - stopLoss), entry * 0.0005);
    const tp = roundP(isBuy ? entry + riskDist * tpMultiple : entry - riskDist * tpMultiple, symbol);
    const isLiveReal = portfolio.activeAccountKind === 'ctrader_live';
    const ddScale = (portfolioDrawdownR ?? 0) > 6.0 ? 0.5 : 1.0;
    const basePct = V204_CANARY_RISK_PCT[engine] * (isLiveReal ? 1.0 : 2.0);
    const riskPct = Number((basePct * ddScale).toFixed(3));
    const safeEquity = Math.max(100, portfolio.equity);
    const maxOpenPct = riskConfig.maxOpenPortfolioRiskPct ?? 5.0;
    const openRiskDollars = computeOpenUnbreakevenedRiskDollars(openPositions);
    const remainingDollars = Math.max(0, safeEquity * (maxOpenPct / 100) - openRiskDollars);
    const desiredRiskDollars = Number((safeEquity * (riskPct / 100)).toFixed(2));
    const cappedRiskDollars = portfolio.killSwitchEngaged || remainingDollars <= 0
        ? 0
        : Math.min(desiredRiskDollars, Number(remainingDollars.toFixed(2)));
    const mult = getContractMultiplier(symbol);
    const maxLotCap = portfolio.activeAccountKind === 'paper' && mult <= 1 ? 50.0 : 5.0;
    const rawLots = cappedRiskDollars > 0 ? cappedRiskDollars / Math.max(riskDist * mult, 1e-6) : 0;
    const lotSize = cappedRiskDollars <= 0 ? 0.01 : Number(Math.max(0.01, Math.min(maxLotCap, rawLots)).toFixed(2));
    const actualRiskDollars = cappedRiskDollars <= 0 ? 0 : Number((lotSize * riskDist * mult).toFixed(2));
    return {
        id: `v204-${engine.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        direction,
        setupName,
        entryType: 'MARKET',
        entryPrice: roundP(entry, symbol),
        stopLoss,
        takeProfit1: tp,
        takeProfit2: tp,
        takeProfit3: tp,
        invalidationPrice: stopLoss,
        riskReward1: tpMultiple,
        riskReward2: tpMultiple,
        atrMultipleSl: Number((riskDist / Math.max(atr, 1e-6)).toFixed(2)),
        lotSize,
        riskDollars: actualRiskDollars,
        convictionTier: riskPct >= 0.20 ? 'HIGH_A_PLUS' : 'STANDARD_A',
        convictionRiskPct: riskPct,
        convictionPillars: [
            `APEX v204 ${engine} (spread ${(spread / riskDist * 100).toFixed(1)}% of SL)`,
            ddScale < 1 ? `U4 DD Scaling 0.5× (DD ${portfolioDrawdownR?.toFixed(1)}R)` : '1.0× Cluster Cap Active',
        ],
        strategyEngine: engine,
        rationale,
        triggers,
    };
}
/**
 * Evaluates all 5 frozen v204 alpha sleeves on a strictly closed 15m candle boundary.
 * Zero lookahead, feed/splice/flat-bar hygiene, live spread-to-SL gates, and 1.0x cluster cap.
 */
export function evaluateV204SleevesOn15mClose(params) {
    const { symbol, closed15m, dailyCandles, spread, portfolio, openPositions, riskConfig, accountFeedKind = 'ctrader', portfolioDrawdownR, } = params;
    if (!V204_SLEEVE_SYMBOLS.includes(symbol)) {
        return { triggered: false, plan: null, engine: null, reason: `${symbol} not in v204 sleeve roster` };
    }
    const bars15 = closed15m.filter((b) => b && b.isClosed && Number.isFinite(b.close) && b.close > 0);
    if (bars15.length < 4) {
        return { triggered: false, plan: null, engine: null, reason: 'Warming up 15m stream' };
    }
    const isCrypto = CRYPTO_SET.has(symbol);
    const hyg15 = checkFeedHygiene(bars15, 900, isCrypto);
    if (!hyg15.ok) {
        return { triggered: false, plan: null, engine: null, reason: `FEED_ANOMALY: ${hyg15.reason}` };
    }
    const last15 = bars15[bars15.length - 1];
    const barCloseSec = last15.time + 900;
    const entry = last15.close;
    // 1. V204_ORB_GAO (US100: 09:30-10:30 ET opening-hour sign -> hold 10:30-15:45 ET, SL = 1x prior D1 ATR14)
    if (symbol === 'US100') {
        const nyClose = parseNewYork(last15.time);
        if (nyClose.hhmm === 1015) {
            const i930 = bars15.find((b) => {
                const p = parseNewYork(b.time);
                return p.date === nyClose.date && p.hhmm === 930;
            });
            const dClosed = getClosedDailyBars(dailyCandles, symbol);
            const dAtr14 = dClosed.length >= 14 ? computeWilderAtr(dClosed, 14) : 0;
            if (i930 && dAtr14 > 0 && last15.close !== i930.open) {
                const slDist = dAtr14 * 1.0;
                if (spread / slDist <= 0.08) {
                    const dir = last15.close > i930.open ? 'BUY' : 'SELL';
                    const plan = buildPlan({
                        engine: 'V204_ORB_GAO',
                        symbol,
                        direction: dir,
                        entry,
                        slDist,
                        atr: dAtr14,
                        spread,
                        tpMultiple: 6.0,
                        setupName: 'APEX v204 · ORB_GAO (US100 10:30–15:45 ET)',
                        rationale: `US100 09:30–10:30 ET ${dir === 'BUY' ? 'bullish' : 'bearish'} impulse (${i930.open} → ${last15.close}). Intraday flat 15:45 ET ($0 swap, 5/5 yrs+).`,
                        triggers: ['Auto-flat at 15:45 America/New_York', '1.0× prior closed 1D ATR14 hard stop'],
                        portfolio,
                        openPositions,
                        riskConfig,
                        portfolioDrawdownR,
                    });
                    if (plan)
                        return { triggered: true, plan, engine: 'V204_ORB_GAO', reason: plan.rationale };
                }
            }
        }
    }
    // 2. Completed 4H boundary sleeves (XAU_DON_4H, CRYPTO_DON_4H, H4_PB_C1)
    if (barCloseSec % 14400 === 0) {
        const b4 = aggregateClosedCandles(bars15, 14400, isCrypto ? 4 : 4);
        const hyg4 = checkFeedHygiene(b4, 14400, isCrypto);
        if (hyg4.ok && b4.length >= 2) {
            const last4 = b4[b4.length - 1];
            const atr4 = computeWilderAtr(b4, 14);
            // 2A. V204_XAU_DON_4H & V204_CRYPTO_DON_4H (4H Donchian 40/20 Long, SL = 2.5x ATR14)
            if ((symbol === 'XAU/USD' || isCrypto) && b4.length >= 41 && atr4 > 0) {
                const prior40 = b4.slice(-41, -1);
                const hh40 = Math.max(...prior40.map((b) => b.high));
                if (last4.close > hh40) {
                    const engine = isCrypto
                        ? 'V204_CRYPTO_DON_4H'
                        : 'V204_XAU_DON_4H';
                    const clusterId = getSymbolClusterId(symbol);
                    const sameClusterBusy = isCrypto &&
                        openPositions.some((p) => p.status === 'OPEN' &&
                            p.strategyEngine === 'V204_CRYPTO_DON_4H' &&
                            getSymbolClusterId(p.symbol) === clusterId);
                    const slDist = atr4 * 2.5;
                    if (!sameClusterBusy && spread / slDist <= 0.14) {
                        const plan = buildPlan({
                            engine,
                            symbol,
                            direction: 'BUY',
                            entry,
                            slDist,
                            atr: atr4,
                            spread,
                            tpMultiple: 8.0,
                            setupName: `APEX v204 · ${isCrypto ? 'CRYPTO_DON_4H (24/7)' : 'XAU_DON_4H'} Long`,
                            rationale: `Closed 4H ${symbol} (${last4.close}) broke above 40-bar high (${roundP(hh40, symbol)}). 2.5× 4H ATR stop, 20-bar low exit.`,
                            triggers: ['Exit on closed 4H close < 20-bar low', '2.5× 4H ATR14 hard stop'],
                            portfolio,
                            openPositions,
                            riskConfig,
                            portfolioDrawdownR,
                        });
                        if (plan)
                            return { triggered: true, plan, engine, reason: plan.rationale };
                    }
                }
            }
            // 2B. V204_H4_PB_C1 (US100 & XAU/USD: 08/12/16 UTC, 4H IBS <= 0.25, 1D close > 1D EMA50, SL = 1.5x ATR14, 12b=48h)
            if ((symbol === 'US100' || symbol === 'XAU/USD') && atr4 > 0) {
                const startHourUtc = new Date(last4.time * 1000).getUTCHours();
                if (startHourUtc === 8 || startHourUtc === 12 || startHourUtc === 16) {
                    const rng4 = last4.high - last4.low;
                    const ibs4 = rng4 > 0 ? (last4.close - last4.low) / rng4 : 1;
                    const dClosed = getClosedDailyBars(dailyCandles, symbol);
                    if (ibs4 <= 0.25 && dClosed.length >= 50) {
                        const dCloses = dClosed.map((d) => d.close);
                        const ema50Arr = computeEmaSeries(dCloses, 50);
                        const ema50 = ema50Arr[ema50Arr.length - 1];
                        if (Number.isFinite(ema50) && dCloses[dCloses.length - 1] > ema50) {
                            const slDist = atr4 * 1.5;
                            if (spread / slDist <= 0.14) {
                                const plan = buildPlan({
                                    engine: 'V204_H4_PB_C1',
                                    symbol,
                                    direction: 'BUY',
                                    entry,
                                    slDist,
                                    atr: atr4,
                                    spread,
                                    tpMultiple: 5.0,
                                    setupName: `APEX v204 · H4_PB_C1 (${symbol} 4H Pullback)`,
                                    rationale: `Closed 4H ${symbol} (${startHourUtc}:00Z) IBS=${ibs4.toFixed(2)} ≤ 0.25 above closed 1D EMA50 (${roundP(ema50, symbol)}). 48h max hold.`,
                                    triggers: ['1.5× 4H ATR14 hard stop', 'Time exit after 12 closed 4H bars (48h)'],
                                    portfolio,
                                    openPositions,
                                    riskConfig,
                                    portfolioDrawdownR,
                                });
                                if (plan)
                                    return { triggered: true, plan, engine: 'V204_H4_PB_C1', reason: plan.rationale };
                            }
                        }
                    }
                }
            }
        }
    }
    // 3. V204_IVOL_NYBAR (US100 & XAU/USD: 30m 13:00-15:30 UTC, cTrader-tight spread ONLY — banned on Deriv!)
    if ((symbol === 'US100' || symbol === 'XAU/USD') &&
        accountFeedKind !== 'deriv' &&
        barCloseSec % 1800 === 0) {
        const b30 = aggregateClosedCandles(bars15, 1800, 2);
        const hyg30 = checkFeedHygiene(b30, 1800, false);
        if (hyg30.ok && b30.length >= 16) {
            const last30 = b30[b30.length - 1];
            const hUtc = new Date(last30.time * 1000).getUTCHours();
            const mUtc = new Date(last30.time * 1000).getUTCMinutes();
            const hmUtc = hUtc * 100 + mUtc;
            if (hmUtc >= 1300 && hmUtc <= 1530) {
                const atr30 = computeWilderAtr(b30, 14);
                const rng = last30.high - last30.low;
                const body = last30.close - last30.open;
                if (atr30 > 0 && rng > 0 && Math.abs(body) >= 0.5 * atr30) {
                    const clv = (last30.close - last30.low) / rng;
                    const dir = body > 0 && clv >= 0.65 ? 'BUY' : body < 0 && clv <= 0.35 ? 'SELL' : null;
                    if (dir) {
                        const slDist = atr30 * 1.5;
                        if (spread / slDist <= 0.08) {
                            const plan = buildPlan({
                                engine: 'V204_IVOL_NYBAR',
                                symbol,
                                direction: dir,
                                entry,
                                slDist,
                                atr: atr30,
                                spread,
                                tpMultiple: 4.0,
                                setupName: `APEX v204 · IVOL_NYBAR (${symbol} cTrader Only)`,
                                rationale: `30m NY-handover ${dir} displacement (${Math.abs(body / atr30).toFixed(2)}× ATR, CLV=${clv.toFixed(2)}). Auto-flat 20:45 UTC.`,
                                triggers: ['Auto-flat at 20:45 UTC ($0 swap)', '1.5× 30m ATR14 hard stop (tight spread gate ≤ 8%)'],
                                portfolio,
                                openPositions,
                                riskConfig,
                                portfolioDrawdownR,
                            });
                            if (plan)
                                return { triggered: true, plan, engine: 'V204_IVOL_NYBAR', reason: plan.rationale };
                        }
                    }
                }
            }
        }
    }
    return { triggered: false, plan: null, engine: null, reason: 'No v204 sleeve signal on closed bar' };
}
/**
 * Evaluates deterministic exit rules for open v204 alpha sleeve positions.
 */
export function evaluateV204PositionExit(pos, closed15m) {
    if (!isV204SleeveEngine(pos.strategyEngine) || closed15m.length === 0) {
        return { action: 'HOLD', exitPrice: pos.currentPrice, reason: 'Not a v204 sleeve position' };
    }
    const last15 = closed15m[closed15m.length - 1];
    const barCloseSec = last15.time + 900;
    if (pos.strategyEngine === 'V204_ORB_GAO') {
        const ny = parseNewYork(barCloseSec);
        if (ny.hhmm >= 1545) {
            return {
                action: 'EXIT',
                exitPrice: roundP(last15.close, pos.symbol),
                reason: `ORB_GAO EOD Flat (${ny.hhmm} ET ≥ 15:45 ET)`,
            };
        }
        return { action: 'HOLD', exitPrice: last15.close, reason: 'Holding ORB_GAO until 15:45 ET' };
    }
    if (pos.strategyEngine === 'V204_IVOL_NYBAR') {
        const d = new Date(barCloseSec * 1000);
        const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes();
        if (utcMin >= 20 * 60 + 45) {
            return {
                action: 'EXIT',
                exitPrice: roundP(last15.close, pos.symbol),
                reason: 'IVOL_NYBAR EOD Flat (≥ 20:45 UTC)',
            };
        }
        return { action: 'HOLD', exitPrice: last15.close, reason: 'Holding IVOL_NYBAR until 20:45 UTC' };
    }
    if (pos.strategyEngine === 'V204_H4_PB_C1') {
        const elapsedSec = barCloseSec - pos.openedAt;
        if (elapsedSec >= 12 * 14400) {
            return {
                action: 'EXIT',
                exitPrice: roundP(last15.close, pos.symbol),
                reason: 'H4_PB_C1 12-Bar (48h) Time Exit',
            };
        }
        return {
            action: 'HOLD',
            exitPrice: last15.close,
            reason: `Holding H4_PB_C1 (${Math.floor(elapsedSec / 14400)}/12 4H bars)`,
        };
    }
    // V204_XAU_DON_4H & V204_CRYPTO_DON_4H: exit on closed 4H close < prior 20-bar low
    if (barCloseSec % 14400 === 0) {
        const b4 = aggregateClosedCandles(closed15m, 14400, 4);
        if (b4.length >= 21) {
            const last4 = b4[b4.length - 1];
            if (last4.time > pos.openedAt) {
                const prior20 = b4.slice(-21, -1);
                const ll20 = Math.min(...prior20.map((b) => b.low));
                if (last4.close < ll20) {
                    return {
                        action: 'EXIT',
                        exitPrice: roundP(last4.close, pos.symbol),
                        reason: `DON_4H 20-Bar Low Exit (${last4.close} < ${roundP(ll20, pos.symbol)})`,
                    };
                }
            }
        }
    }
    return { action: 'HOLD', exitPrice: last15.close, reason: 'Holding DON_4H channel trend' };
}
/**
 * Live execution telemetry & one-sided CUSUM edge-decay monitor for v204 sleeves.
 * Tracks realized slippage-in-R, live spread/SL ratio, and rolling per-sleeve drift.
 */
export class V204TelemetryMonitor {
    fillSlipSamples = [];
    spreadToSlSamples = [];
    closedBySleeve = new Map();
    recordFill(params) {
        const risk = Math.max(params.riskDist, 1e-6);
        const adverseDiff = params.direction === 'BUY'
            ? params.actualFill - params.expectedEntry
            : params.expectedEntry - params.actualFill;
        this.fillSlipSamples.push(adverseDiff / risk);
        this.spreadToSlSamples.push(params.spread / risk);
        if (this.fillSlipSamples.length > 500)
            this.fillSlipSamples.shift();
        if (this.spreadToSlSamples.length > 500)
            this.spreadToSlSamples.shift();
    }
    recordClose(sleeve, rMultiple) {
        if (!Number.isFinite(rMultiple))
            return;
        let list = this.closedBySleeve.get(sleeve);
        if (!list) {
            list = [];
            this.closedBySleeve.set(sleeve, list);
        }
        list.push(rMultiple);
        if (list.length > 500)
            list.shift();
    }
    getSnapshot() {
        const avg = (xs) => xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4)) : 0;
        let totalTrades = 0;
        const sleeves = {};
        for (const [name, list] of this.closedBySleeve.entries()) {
            const win = list.slice(-50);
            totalTrades += list.length;
            const netR = Number(list.reduce((a, b) => a + b, 0).toFixed(2));
            const avgR = Number(avg(win).toFixed(3));
            // One-sided CUSUM downward drift vs neutral reference k = +0.05R/trade
            let cusum = 0;
            for (const r of win) {
                cusum = Math.min(0, cusum + (r - 0.05));
            }
            const cusumDriftR = Number(cusum.toFixed(2));
            const cusumAlert = list.length >= 15 && cusumDriftR <= -7.5
                ? 'PAUSE_PAPER'
                : cusumDriftR <= -4.0
                    ? 'WATCH'
                    : 'HEALTHY';
            sleeves[name] = { trades: list.length, netR, avgR, cusumDriftR, cusumAlert };
        }
        return {
            totalTrades,
            avgSlippageR: avg(this.fillSlipSamples),
            avgSpreadToSl: avg(this.spreadToSlSamples),
            sleeves,
        };
    }
}
//# sourceMappingURL=v204AlphaSleeves.js.map