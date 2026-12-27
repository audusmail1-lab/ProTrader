import { isSyntheticSymbol } from './derivFeed.js';
const DEFAULT_MACRO_QUOTE = (symbol, label) => ({
    symbol,
    label,
    price: 0,
    change5mPct: 0,
    change15mPct: 0,
    changeDayPct: 0,
    bias: 'NEUTRAL',
    impulseScore: 0,
    updatedAt: 0,
    live: false,
});
const DEFAULT_BTC_FLOW = () => ({
    live: false,
    source: 'OFFLINE',
    fundingRatePct: 0,
    openInterestBtc: 0,
    oiDelta15mPct: 0,
    bookImbalance: 0,
    longShortRatio: 1.0,
    crowdedSide: 'BALANCED',
    squeezeBias: 'NEUTRAL',
    summary: 'Awaiting live Binance/Bybit BTC perpetual order-flow...',
    updatedAt: 0,
});
async function fetchJsonWithTimeout(url, timeoutMs = 5500, headers) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            signal: ctrl.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; PROTrader-APEX/2.0)',
                Accept: 'application/json',
                ...headers,
            },
        });
        if (!res.ok)
            return null;
        return (await res.json());
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * Free Institutional Macro & Order-Flow Intelligence Engine.
 * Zero paid API keys required:
 *  1. Live DXY (US Dollar Index) & US10Y Treasury Yield intraday 5m velocity (Yahoo Finance public chart API)
 *  2. Live BTC Perpetual Futures Funding Rate, Open Interest, Long/Short Ratio & Top-20 Orderbook Imbalance (Binance / Bybit public APIs)
 *  3. Real-Time Deriv Tick-Delta CVD & Order-Block Absorption tracker (from live Deriv stream ticks)
 */
export class MacroIntelEngine {
    dxy = DEFAULT_MACRO_QUOTE('DXY', 'US Dollar Index');
    us10y = DEFAULT_MACRO_QUOTE('US10Y', 'US 10Y Treasury Yield');
    btcFlow = DEFAULT_BTC_FLOW();
    prevBtcOi = 0;
    prevBtcOiAt = 0;
    tickBuffers = new Map();
    lastTickPrices = new Map();
    pollTimer = null;
    running = false;
    start() {
        if (this.running)
            return;
        this.running = true;
        void this.refreshAll();
        this.pollTimer = setInterval(() => {
            void this.refreshAll();
        }, 55_000);
        this.pollTimer.unref?.();
    }
    stop() {
        this.running = false;
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }
    /**
     * Ingest a live price update (from Deriv live stream or OHLC tick) to compute real-time
     * Tick-Delta (buying vs selling pressure) and Order-Block Absorption before candle close.
     */
    recordTick(symbol, price, nowMs = Date.now()) {
        if (!Number.isFinite(price) || price <= 0)
            return;
        const prev = this.lastTickPrices.get(symbol);
        let dir = 0;
        if (prev !== undefined) {
            if (price > prev)
                dir = 1;
            else if (price < prev)
                dir = -1;
            else
                return; // ignore identical repeated quote ticks
        }
        this.lastTickPrices.set(symbol, price);
        const buf = this.tickBuffers.get(symbol) ?? [];
        buf.push({ t: nowMs, price, dir });
        // Keep rolling 3 minutes (max 240 ticks per symbol)
        const cutoff = nowMs - 180_000;
        while (buf.length > 240 || (buf.length > 0 && buf[0].t < cutoff)) {
            buf.shift();
        }
        this.tickBuffers.set(symbol, buf);
    }
    /**
     * Compute live Tick-Delta CVD & Institutional Absorption inside active Order Blocks.
     */
    getTickDelta(symbol, currentPrice, atr14, orderBlocks, candles5m) {
        const now = Date.now();
        const buf = (this.tickBuffers.get(symbol) ?? []).filter((s) => s.t >= now - 180_000);
        const recent60 = buf.filter((s) => s.t >= now - 60_000);
        // If live tick buffer is sparse (e.g., replay or just booted), derive clean proxy from last 5m bar
        if (buf.length < 4) {
            const latest5m = candles5m && candles5m.length > 0 ? candles5m[candles5m.length - 1] : null;
            if (latest5m) {
                const range = Math.max(latest5m.high - latest5m.low, 1e-6);
                const bodyPct = ((latest5m.close - latest5m.open) / range) * 100;
                const clamped = Math.max(-100, Math.min(100, Math.round(bodyPct)));
                const bias = clamped >= 22 ? 'BUY' : clamped <= -22 ? 'SELL' : 'NEUTRAL';
                return {
                    live: false,
                    tickCount60s: 0,
                    netDeltaPct: clamped,
                    bias,
                    absorptionDetected: false,
                    absorptionSide: 'NEUTRAL',
                    summary: bias === 'NEUTRAL'
                        ? 'Warming live Deriv tick-delta buffer (5m candle balanced).'
                        : `5m candle proxy delta ${clamped > 0 ? '+' : ''}${clamped}% (${bias} pressure) while live tick buffer warms.`,
                };
            }
            return {
                live: false,
                tickCount60s: 0,
                netDeltaPct: 0,
                bias: 'NEUTRAL',
                absorptionDetected: false,
                absorptionSide: 'NEUTRAL',
                summary: 'Awaiting live Deriv tick stream for real-time CVD absorption.',
            };
        }
        const windowSamples = recent60.length >= 6 ? recent60 : buf;
        let up = 0;
        let down = 0;
        for (const s of windowSamples) {
            if (s.dir > 0)
                up += 1;
            else if (s.dir < 0)
                down += 1;
        }
        const total = Math.max(1, up + down);
        const netDeltaPct = Math.round(((up - down) / total) * 100);
        const bias = netDeltaPct >= 18 ? 'BUY' : netDeltaPct <= -18 ? 'SELL' : 'NEUTRAL';
        // Detect Institutional Order-Block Absorption:
        // Price is inside or within 0.35 ATR of an unmitigated OB AND tick velocity reverses sharply!
        const atr = Math.max(atr14, 1e-6);
        const nearBullOb = orderBlocks.some((ob) => ob.type === '+OB' &&
            !ob.broken &&
            currentPrice >= ob.low - atr * 0.35 &&
            currentPrice <= ob.high + atr * 0.35);
        const nearBearOb = orderBlocks.some((ob) => ob.type === '-OB' &&
            !ob.broken &&
            currentPrice >= ob.low - atr * 0.35 &&
            currentPrice <= ob.high + atr * 0.35);
        const highActivity = windowSamples.length >= 10;
        let absorptionDetected = false;
        let absorptionSide = 'NEUTRAL';
        if (highActivity && nearBullOb && netDeltaPct >= 22) {
            absorptionDetected = true;
            absorptionSide = 'BUY';
        }
        else if (highActivity && nearBearOb && netDeltaPct <= -22) {
            absorptionDetected = true;
            absorptionSide = 'SELL';
        }
        else if (buf.length >= 12) {
            // Check V-shape tick reversal inside the last 90s (first half selling -> second half buying, or vice versa)
            const half = Math.floor(buf.length / 2);
            const firstHalf = buf.slice(0, half).reduce((a, s) => a + s.dir, 0);
            const secondHalf = buf.slice(half).reduce((a, s) => a + s.dir, 0);
            if (firstHalf <= -3 && secondHalf >= 4) {
                absorptionDetected = true;
                absorptionSide = 'BUY';
            }
            else if (firstHalf >= 3 && secondHalf <= -4) {
                absorptionDetected = true;
                absorptionSide = 'SELL';
            }
        }
        const summary = absorptionDetected
            ? `${absorptionSide} ABSORPTION DETECTED (${windowSamples.length} ticks · ${netDeltaPct > 0 ? '+' : ''}${netDeltaPct}% CVD) — institutional defense inside active zone.`
            : `Live Deriv Tick-Delta ${netDeltaPct > 0 ? '+' : ''}${netDeltaPct}% (${up}↑ / ${down}↓ ticks) — ${bias === 'NEUTRAL' ? 'balanced flow' : `${bias} microstructure pressure`}.`;
        return {
            live: true,
            tickCount60s: recent60.length,
            netDeltaPct,
            bias,
            absorptionDetected,
            absorptionSide,
            summary,
        };
    }
    /**
     * Computes directional macro lead-lag signal for any symbol from LIVE DXY + US10Y yields.
     */
    getMacroLeadForSymbol(symbol) {
        if (isSyntheticSymbol(symbol))
            return null;
        if (!this.dxy.live && !this.us10y.live)
            return null;
        // Combined USD Macro Force (+ = strong USD / hawkish yields, - = weak USD / dovish yields)
        const dxyForce = this.dxy.live ? this.dxy.change15mPct * 420 : 0; // 0.10% DXY move in 15m -> +42 force
        const yieldForce = this.us10y.live ? this.us10y.change15mPct * 85 : 0; // 0.50% US10Y move -> +42 force
        const combinedUsdForce = dxyForce + yieldForce * 0.65;
        const absForce = Math.abs(combinedUsdForce);
        if (absForce < 14)
            return null;
        const usdBullish = combinedUsdForce > 0;
        const impulseScore = Math.max(25, Math.min(98, Math.round(absForce * 1.45)));
        const leaderLabel = this.dxy.live && this.us10y.live
            ? `DXY (${this.dxy.change15mPct >= 0 ? '+' : ''}${this.dxy.change15mPct.toFixed(2)}%) + US10Y (${this.us10y.change15mPct >= 0 ? '+' : ''}${this.us10y.change15mPct.toFixed(2)}%)`
            : this.dxy.live
                ? `DXY (${this.dxy.change15mPct >= 0 ? '+' : ''}${this.dxy.change15mPct.toFixed(2)}%)`
                : `US10Y (${this.us10y.change15mPct >= 0 ? '+' : ''}${this.us10y.change15mPct.toFixed(2)}%)`;
        if (symbol === 'USD/JPY') {
            const bias = usdBullish ? 'BUY' : 'SELL';
            return {
                active: true,
                bias,
                leaderSymbol: 'DXY / US10Y',
                impulseScore,
                summary: `LIVE MACRO LEAD: ${leaderLabel} ${usdBullish ? 'surging' : 'dropping'} — leading ${bias} tailwind on USD/JPY.`,
            };
        }
        // XAU/USD, EUR/USD, GBP/USD, BTC/USD move inversely to DXY + US10Y surges!
        const bias = usdBullish ? 'SELL' : 'BUY';
        return {
            active: true,
            bias,
            leaderSymbol: 'DXY / US10Y',
            impulseScore,
            summary: `LIVE MACRO LEAD: ${leaderLabel} ${usdBullish ? 'spiking hawkish' : 'dropping dovish'} — inverse ${bias} lead pressure on ${symbol}.`,
        };
    }
    getSnapshot() {
        const usdTone = this.dxy.bias === 'BUY' || this.us10y.bias === 'BUY'
            ? 'HAWKISH_USD'
            : this.dxy.bias === 'SELL' || this.us10y.bias === 'SELL'
                ? 'DOVISH_USD'
                : 'NEUTRAL';
        const parts = [];
        if (this.dxy.live) {
            parts.push(`DXY ${this.dxy.price.toFixed(2)} (${this.dxy.change15mPct >= 0 ? '+' : ''}${this.dxy.change15mPct.toFixed(2)}% 15m)`);
        }
        if (this.us10y.live) {
            parts.push(`US10Y ${this.us10y.price.toFixed(3)}% (${this.us10y.change15mPct >= 0 ? '+' : ''}${this.us10y.change15mPct.toFixed(2)}%)`);
        }
        if (this.btcFlow.live) {
            parts.push(`BTC Funding ${this.btcFlow.fundingRatePct >= 0 ? '+' : ''}${this.btcFlow.fundingRatePct.toFixed(4)}% · Book ${(this.btcFlow.bookImbalance * 100).toFixed(0)}%`);
        }
        return {
            dxy: { ...this.dxy },
            us10y: { ...this.us10y },
            btcOrderFlow: { ...this.btcFlow },
            usdTone,
            summary: parts.length > 0
                ? parts.join(' · ')
                : 'Live DXY, US10Y & BTC Futures Order-Flow polling...',
            updatedAt: Math.max(this.dxy.updatedAt, this.us10y.updatedAt, this.btcFlow.updatedAt),
        };
    }
    async refreshAll() {
        await Promise.allSettled([
            this.refreshYahooMacroQuote('DX-Y.NYB', 'DXY', 'US Dollar Index').then((q) => {
                if (q)
                    this.dxy = q;
            }),
            this.refreshYahooMacroQuote('^TNX', 'US10Y', 'US 10Y Treasury Yield').then((q) => {
                if (q)
                    this.us10y = q;
            }),
            this.refreshBtcOrderFlow(),
        ]);
    }
    async refreshYahooMacroQuote(ticker, symbol, label) {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d`;
        const data = await fetchJsonWithTimeout(url, 5500);
        const res = data?.chart?.result?.[0];
        if (!res)
            return null;
        const closes = (res.indicators?.quote?.[0]?.close ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
        const price = res.meta?.regularMarketPrice ?? closes[closes.length - 1] ?? 0;
        if (!price)
            return null;
        const prev5m = closes.length >= 2 ? closes[closes.length - 2] : price;
        const prev15m = closes.length >= 4 ? closes[closes.length - 4] : prev5m;
        const dayOpen = res.meta?.chartPreviousClose ?? closes[0] ?? price;
        const change5mPct = prev5m ? ((price - prev5m) / prev5m) * 100 : 0;
        const change15mPct = prev15m ? ((price - prev15m) / prev15m) * 100 : 0;
        const changeDayPct = dayOpen ? ((price - dayOpen) / dayOpen) * 100 : 0;
        // Normalize impulse (DXY 0.08% in 15m is strong; US10Y 0.35% in 15m is strong)
        const thresh = symbol === 'DXY' ? 0.04 : 0.22;
        const bias = change15mPct >= thresh ? 'BUY' : change15mPct <= -thresh ? 'SELL' : 'NEUTRAL';
        const impulseScore = Math.min(100, Math.round((Math.abs(change15mPct) / (thresh * 2.5)) * 100));
        return {
            symbol,
            label,
            price: Number(price.toFixed(symbol === 'DXY' ? 3 : 3)),
            change5mPct: Number(change5mPct.toFixed(3)),
            change15mPct: Number(change15mPct.toFixed(3)),
            changeDayPct: Number(changeDayPct.toFixed(3)),
            bias,
            impulseScore,
            updatedAt: Date.now(),
            live: true,
        };
    }
    async refreshBtcOrderFlow() {
        // Try Binance Futures public endpoints first, then Bybit v5 public endpoints as zero-key failover!
        const [prem, oi, depth, ls] = await Promise.all([
            fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT', 4500),
            fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT', 4500),
            fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=20', 4500),
            fetchJsonWithTimeout('https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=15m&limit=1', 4500),
        ]);
        if (prem?.lastFundingRate !== undefined) {
            const fundingRatePct = Number(prem.lastFundingRate) * 100;
            const openInterestBtc = Number(oi?.openInterest ?? 0);
            const longShortRatio = Number(ls?.[0]?.longShortRatio ?? 1.0);
            let bookImbalance = 0;
            if (depth?.bids && depth?.asks) {
                const bidVol = depth.bids.reduce((a, b) => a + Number(b[1] || 0), 0);
                const askVol = depth.asks.reduce((a, b) => a + Number(b[1] || 0), 0);
                if (bidVol + askVol > 0) {
                    bookImbalance = Number(((bidVol - askVol) / (bidVol + askVol)).toFixed(3));
                }
            }
            this.commitBtcFlow('BINANCE_FUTURES', fundingRatePct, openInterestBtc, bookImbalance, longShortRatio);
            return;
        }
        // Failover: Bybit Public v5 Linear Perpetuals (works globally even where Binance is geo-blocked!)
        const [bybitTick, bybitBook] = await Promise.all([
            fetchJsonWithTimeout('https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT', 4500),
            fetchJsonWithTimeout('https://api.bybit.com/v5/market/orderbook?category=linear&symbol=BTCUSDT&limit=25', 4500),
        ]);
        const item = bybitTick?.result?.list?.[0];
        if (item) {
            const fundingRatePct = Number(item.fundingRate ?? 0) * 100;
            const openInterestBtc = Number(item.openInterest ?? 0);
            let bookImbalance = 0;
            if (bybitBook?.result?.b && bybitBook?.result?.a) {
                const bidVol = bybitBook.result.b.reduce((a, b) => a + Number(b[1] || 0), 0);
                const askVol = bybitBook.result.a.reduce((a, b) => a + Number(b[1] || 0), 0);
                if (bidVol + askVol > 0) {
                    bookImbalance = Number(((bidVol - askVol) / (bidVol + askVol)).toFixed(3));
                }
            }
            this.commitBtcFlow('BYBIT_LINEAR', fundingRatePct, openInterestBtc, bookImbalance, 1.0);
            return;
        }
        // Failover 2: Hyperliquid Public Perpetuals API (zero geo-blocks globally — live BTC funding, OI & L2 orderbook!)
        try {
            const postHl = async (body) => {
                const ctrl = new AbortController();
                const t = setTimeout(() => ctrl.abort(), 5000);
                try {
                    const r = await fetch('https://api.hyperliquid.xyz/info', {
                        method: 'POST',
                        signal: ctrl.signal,
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body),
                    });
                    if (!r.ok)
                        return null;
                    return (await r.json());
                }
                catch {
                    return null;
                }
                finally {
                    clearTimeout(t);
                }
            };
            const [metaCtx, l2] = await Promise.all([
                postHl({
                    type: 'metaAndAssetCtxs',
                }),
                postHl({
                    type: 'l2Book',
                    coin: 'BTC',
                }),
            ]);
            if (Array.isArray(metaCtx) && metaCtx.length === 2) {
                const btcIdx = metaCtx[0].universe.findIndex((u) => u.name === 'BTC');
                const ctx = btcIdx >= 0 ? metaCtx[1][btcIdx] : null;
                if (ctx) {
                    // Hyperliquid funding is 1h rate; multiply by 8 for standard 8h funding equivalent %
                    const fundingRatePct = Number(ctx.funding ?? 0) * 8 * 100;
                    const openInterestBtc = Number(ctx.openInterest ?? 0);
                    let bookImbalance = 0;
                    if (l2?.levels?.[0] && l2?.levels?.[1]) {
                        const bidVol = l2.levels[0].slice(0, 15).reduce((a, b) => a + Number(b.sz || 0), 0);
                        const askVol = l2.levels[1].slice(0, 15).reduce((a, b) => a + Number(b.sz || 0), 0);
                        if (bidVol + askVol > 0) {
                            bookImbalance = Number(((bidVol - askVol) / (bidVol + askVol)).toFixed(3));
                        }
                    }
                    const prem = Number(ctx.premium ?? 0);
                    const lsProxy = Number((1.0 + Math.max(-0.45, Math.min(0.65, prem * 450))).toFixed(2));
                    this.commitBtcFlow('HYPERLIQUID_PERP', fundingRatePct, openInterestBtc, bookImbalance, lsProxy);
                }
            }
        }
        catch {
            // ignore
        }
    }
    commitBtcFlow(source, fundingRatePct, openInterestBtc, bookImbalance, longShortRatio) {
        const now = Date.now();
        let oiDelta15mPct = 0;
        if (this.prevBtcOi > 0 && openInterestBtc > 0) {
            oiDelta15mPct = Number((((openInterestBtc - this.prevBtcOi) / this.prevBtcOi) * 100).toFixed(3));
        }
        if (openInterestBtc > 0 && (this.prevBtcOi === 0 || now - this.prevBtcOiAt >= 15 * 60_000)) {
            this.prevBtcOi = openInterestBtc;
            this.prevBtcOiAt = now;
        }
        const crowdedSide = fundingRatePct >= 0.02 || longShortRatio >= 1.85
            ? 'LONGS'
            : fundingRatePct <= -0.015 || longShortRatio <= 0.65
                ? 'SHORTS'
                : 'BALANCED';
        // Squeeze / Orderbook directional pressure:
        // Crowded longs + ask-heavy orderbook => SELL liquidation flush risk;
        // Crowded shorts + bid-heavy orderbook => BUY short squeeze fuel!
        let squeezeBias = 'NEUTRAL';
        if (crowdedSide === 'SHORTS' || bookImbalance >= 0.22) {
            squeezeBias = 'BUY';
        }
        else if (crowdedSide === 'LONGS' || bookImbalance <= -0.22) {
            squeezeBias = 'SELL';
        }
        const summary = crowdedSide !== 'BALANCED'
            ? `${source}: Crowded ${crowdedSide} (Funding ${fundingRatePct >= 0 ? '+' : ''}${fundingRatePct.toFixed(4)}%, L/S ${longShortRatio.toFixed(2)}, Book ${(bookImbalance * 100).toFixed(0)}%) — ${squeezeBias} squeeze watch.`
            : `${source}: Balanced funding (${fundingRatePct >= 0 ? '+' : ''}${fundingRatePct.toFixed(4)}%) · OI ${Math.round(openInterestBtc).toLocaleString()} BTC · Book ${(bookImbalance * 100).toFixed(0)}%.`;
        this.btcFlow = {
            live: true,
            source,
            fundingRatePct: Number(fundingRatePct.toFixed(4)),
            openInterestBtc: Math.round(openInterestBtc),
            oiDelta15mPct,
            bookImbalance,
            longShortRatio: Number(longShortRatio.toFixed(2)),
            crowdedSide,
            squeezeBias,
            summary,
            updatedAt: now,
        };
    }
}
//# sourceMappingURL=macroIntel.js.map