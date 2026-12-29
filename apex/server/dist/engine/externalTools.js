import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
const SYNTHETIC_SYMBOL_SET = new Set([
    '1HZ50V',
    '1HZ75V',
    '1HZ100V',
    'R_100',
    'R_75',
    'R_50',
    'BOOM1000',
    'BOOM500',
    'CRASH1000',
    'CRASH500',
    'JD25',
    'JD50',
    'JD75',
    'JD100',
]);
const TWELVEDATA_SYMBOL_MAP = {
    'XAU/USD': 'XAU/USD',
    'XAG/USD': 'XAG/USD',
    'EUR/USD': 'EUR/USD',
    'GBP/USD': 'GBP/USD',
    'USD/JPY': 'USD/JPY',
    'BTC/USD': 'BTC/USD',
    'ETH/USD': 'ETH/USD',
    US100: 'QQQ',
    US500: 'SPY',
    OTC_NDX: 'QQQ',
    OTC_SPC: 'SPY',
    USTEC: 'QQQ',
};
const POLYGON_SYMBOL_MAP = {
    'XAU/USD': 'C:XAUUSD',
    'XAG/USD': 'C:XAGUSD',
    'EUR/USD': 'C:EURUSD',
    'GBP/USD': 'C:GBPUSD',
    'USD/JPY': 'C:USDJPY',
    'BTC/USD': 'X:BTCUSD',
    'ETH/USD': 'X:ETHUSD',
    US100: 'I:NDX',
    US500: 'I:SPX',
    OTC_NDX: 'I:NDX',
    OTC_SPC: 'I:SPX',
    USTEC: 'I:NDX',
};
function maskSecret(raw) {
    const s = (raw ?? '').trim();
    if (!s)
        return null;
    if (s.length <= 8)
        return `${s.slice(0, 2)}***`;
    return `${s.slice(0, 4)}…${s.slice(-4)}`;
}
function redactSecrets(text, secrets) {
    let out = text;
    for (const sec of secrets) {
        const clean = (sec ?? '').trim();
        if (clean.length >= 6 && out.includes(clean)) {
            out = out.split(clean).join('<REDACTED>');
        }
    }
    return out;
}
function escapeHtml(s) {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
function classifyKeyFormat(apiKey) {
    if (!apiKey)
        return 'MISSING';
    if (apiKey.startsWith('AIza'))
        return 'AI_STUDIO_AIZA';
    if (apiKey.startsWith('AQ.'))
        return 'GOOGLE_CLOUD_AQ';
    return 'UNKNOWN';
}
async function fetchJsonSafe(url, options) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), options?.timeoutMs ?? 5500);
    try {
        const res = await fetch(url, {
            method: options?.method ?? 'GET',
            signal: ctrl.signal,
            headers: {
                Accept: 'application/json',
                'User-Agent': 'PROTrader-APEX/3.0',
                ...(options?.headers ?? {}),
            },
            body: options?.body,
        });
        if (!res.ok) {
            return {
                ok: false,
                status: res.status,
                data: null,
                error: `HTTP ${res.status} ${res.statusText}`.trim(),
            };
        }
        const json = (await res.json());
        return { ok: true, status: res.status, data: json, error: null };
    }
    catch (err) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: err.message || 'Network request failed',
        };
    }
    finally {
        clearTimeout(timer);
    }
}
function parseEnvFile(filePath) {
    const result = {};
    try {
        if (!fs.existsSync(filePath))
            return result;
        const raw = fs.readFileSync(filePath, 'utf8');
        for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#'))
                continue;
            const idx = trimmed.indexOf('=');
            if (idx <= 0)
                continue;
            const k = trimmed.slice(0, idx).trim();
            let v = trimmed.slice(idx + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) ||
                (v.startsWith("'") && v.endsWith("'"))) {
                v = v.slice(1, -1);
            }
            result[k] = v;
        }
    }
    catch {
        // ignore missing or unreadable env file
    }
    return result;
}
/**
 * Institutional External Tools Hub for PROTrader APEX:
 *  1. TwelveData / Polygon.io Real Volume & Intraday Quote Adapter
 *  2. Coinglass BTC Cross-Exchange Liquidation Heatmap Adapter (with clean Hyperliquid fallback)
 *  3. Rate-Limited Live Telegram & ProTrader Notify Alert Dispatcher
 *  4. Gemini API Tier & Quota Diagnostic Auditor (zero key leakage)
 *
 * Every adapter activates automatically when its API key is present and reports
 * 'READY_NEEDS_KEY' (or clean fallback) when absent — ZERO crashes.
 */
export class ExternalToolsHub {
    twelveDataKey = '';
    polygonKey = '';
    coinglassKey = '';
    telegramBotToken = '';
    telegramChatId = '';
    protraderWebhookUrl = '';
    protraderDeviceId = 'apex-engine';
    geminiApiKey = '';
    geminiConfiguredModel = 'gemini-4-hydrogen';
    geminiActiveModel = 'QUANT_ENGINE';
    geminiLastError = null;
    geminiRateLimitedModels = new Set();
    lastGeminiAudit = null;
    alertCooldownMs;
    maxAlertsPerMinute;
    lastAlertByKey = new Map();
    recentAlertTimestamps = [];
    alertHistory = [];
    volumeCache = new Map();
    liqCache = null;
    lastVolumeUpdateAt = null;
    lastVolumeError = null;
    lastCoinglassUpdateAt = null;
    lastCoinglassError = null;
    lastAlertUpdateAt = null;
    lastAlertError = null;
    constructor(config) {
        this.alertCooldownMs = config?.alertCooldownMs ?? 60_000;
        this.maxAlertsPerMinute = config?.maxAlertsPerMinute ?? 15;
        const dir = path.dirname(fileURLToPath(import.meta.url));
        const defaultEnvPath = config?.envFilePath ?? path.resolve(dir, '../../../.env.local');
        const fileEnv = config?.disableEnvFile ? {} : parseEnvFile(defaultEnvPath);
        const pick = (explicit, envName) => {
            if (explicit !== undefined)
                return explicit.trim();
            const fromProc = process.env[envName];
            if (fromProc !== undefined && fromProc.trim().length > 0) {
                return fromProc.trim();
            }
            return (fileEnv[envName] ?? '').trim();
        };
        this.twelveDataKey = pick(config?.twelveDataApiKey, 'TWELVEDATA_API_KEY');
        this.polygonKey = pick(config?.polygonApiKey, 'POLYGON_API_KEY');
        this.coinglassKey = pick(config?.coinglassApiKey, 'COINGLASS_API_KEY');
        this.telegramBotToken = pick(config?.telegramBotToken, 'TELEGRAM_BOT_TOKEN');
        this.telegramChatId = pick(config?.telegramChatId, 'TELEGRAM_CHAT_ID');
        this.protraderWebhookUrl = pick(config?.protraderNotifyWebhookUrl, 'PROTRADER_NOTIFY_WEBHOOK_URL');
        this.protraderDeviceId =
            pick(config?.protraderNotifyDeviceId, 'PROTRADER_NOTIFY_DEVICE_ID') ||
                'apex-engine';
        this.geminiApiKey = pick(config?.geminiApiKey, 'GEMINI_API_KEY');
        this.geminiConfiguredModel =
            pick(config?.geminiModel, 'GEMINI_MODEL') || 'gemini-4-hydrogen';
        this.geminiActiveModel = this.geminiApiKey
            ? this.geminiConfiguredModel
            : 'QUANT_ENGINE';
    }
    getAllSecrets() {
        return [
            this.twelveDataKey,
            this.polygonKey,
            this.coinglassKey,
            this.telegramBotToken,
            this.geminiApiKey,
        ].filter(Boolean);
    }
    /**
     * Runtime hot-update for API keys / webhook settings from Wave 2 Settings UI.
     */
    updateConfig(patch) {
        if (patch.twelveDataApiKey !== undefined) {
            this.twelveDataKey = patch.twelveDataApiKey.trim();
            this.volumeCache.clear();
            this.lastVolumeError = null;
        }
        if (patch.polygonApiKey !== undefined) {
            this.polygonKey = patch.polygonApiKey.trim();
            this.volumeCache.clear();
            this.lastVolumeError = null;
        }
        if (patch.coinglassApiKey !== undefined) {
            this.coinglassKey = patch.coinglassApiKey.trim();
            this.liqCache = null;
            this.lastCoinglassError = null;
        }
        if (patch.telegramBotToken !== undefined) {
            this.telegramBotToken = patch.telegramBotToken.trim();
            this.lastAlertError = null;
        }
        if (patch.telegramChatId !== undefined) {
            this.telegramChatId = patch.telegramChatId.trim();
            this.lastAlertError = null;
        }
        if (patch.protraderNotifyWebhookUrl !== undefined) {
            this.protraderWebhookUrl = patch.protraderNotifyWebhookUrl.trim();
            this.lastAlertError = null;
        }
        if (patch.protraderNotifyDeviceId !== undefined) {
            this.protraderDeviceId =
                patch.protraderNotifyDeviceId.trim() || 'apex-engine';
        }
        if (patch.geminiApiKey !== undefined) {
            this.geminiApiKey = patch.geminiApiKey.trim();
            this.lastGeminiAudit = null;
            this.geminiLastError = null;
            this.geminiRateLimitedModels.clear();
        }
        if (patch.geminiModel !== undefined && patch.geminiModel.trim()) {
            this.geminiConfiguredModel = patch.geminiModel.trim();
            this.lastGeminiAudit = null;
        }
        return this.getStatusSnapshot();
    }
    // ---------------------------------------------------------------------------
    // 1. TWELVEDATA / POLYGON.IO REAL VOLUME & INTRADAY QUOTE ADAPTER
    // ---------------------------------------------------------------------------
    async fetchRealVolumeQuote(symbol, options) {
        const symUpper = symbol.toUpperCase();
        const now = Date.now();
        if (SYNTHETIC_SYMBOL_SET.has(symUpper)) {
            return {
                symbol,
                provider: 'DERIV_SYNTHETIC_NATIVE',
                status: 'ACTIVE',
                price: null,
                volume: null,
                vwap: null,
                changePct: null,
                timestamp: now,
                cached: false,
                note: `${symbol} is a 24/7 Deriv Synthetic — tick-delta CVD & synthetic volume come natively from Deriv WS.`,
            };
        }
        if (!options?.forceRefresh) {
            const hit = this.volumeCache.get(symbol);
            if (hit && hit.expiresAt > now) {
                return { ...hit.result, cached: true };
            }
        }
        if (!this.twelveDataKey && !this.polygonKey) {
            return {
                symbol,
                provider: 'NONE',
                status: 'READY_NEEDS_KEY',
                price: null,
                volume: null,
                vwap: null,
                changePct: null,
                timestamp: now,
                cached: false,
                note: 'Ready to activate: set TWELVEDATA_API_KEY or POLYGON_API_KEY in .env.local or APEX Settings for institutional real volume & VWAP.',
            };
        }
        // Primary: TwelveData
        if (this.twelveDataKey) {
            const tdSym = TWELVEDATA_SYMBOL_MAP[symbol] ?? symbol;
            const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(tdSym)}&interval=5min&outputsize=12&apikey=${encodeURIComponent(this.twelveDataKey)}`;
            const res = await fetchJsonSafe(url, { timeoutMs: 5500 });
            if (res.ok && res.data && res.data.status !== 'error' && Array.isArray(res.data.values) && res.data.values.length > 0) {
                const bars = res.data.values;
                const latest = bars[0];
                const close = Number(latest.close ?? 0);
                const oldestClose = Number(bars[bars.length - 1]?.open ?? close);
                let pvSum = 0;
                let vSum = 0;
                for (const b of bars) {
                    const h = Number(b.high ?? 0);
                    const l = Number(b.low ?? 0);
                    const c = Number(b.close ?? 0);
                    const v = Number(b.volume ?? 0);
                    const typical = (h + l + c) / 3;
                    if (v > 0 && Number.isFinite(typical)) {
                        pvSum += typical * v;
                        vSum += v;
                    }
                }
                const latestVol = Number(latest.volume ?? 0);
                const vwap = vSum > 0 ? Number((pvSum / vSum).toFixed(4)) : null;
                const changePct = oldestClose > 0
                    ? Number((((close - oldestClose) / oldestClose) * 100).toFixed(3))
                    : null;
                const result = {
                    symbol,
                    provider: 'TWELVEDATA',
                    status: 'ACTIVE',
                    price: close > 0 ? close : null,
                    volume: Number.isFinite(latestVol) && latestVol > 0 ? latestVol : null,
                    vwap,
                    changePct,
                    timestamp: now,
                    cached: false,
                    note: `TwelveData 5m live quote (${tdSym})${vwap ? ` · VWAP ${vwap}` : ''}${latestVol > 0 ? ` · Vol ${latestVol.toLocaleString()}` : ''}.`,
                };
                this.lastVolumeUpdateAt = now;
                this.lastVolumeError = null;
                this.volumeCache.set(symbol, { expiresAt: now + 60_000, result });
                return result;
            }
            const rawErr = res.data?.message || res.error || 'TwelveData quote unavailable';
            this.lastVolumeError = redactSecrets(rawErr, this.getAllSecrets());
        }
        // Secondary / Fallback: Polygon.io
        if (this.polygonKey) {
            const polySym = POLYGON_SYMBOL_MAP[symbol] ?? symbol.replace('/', '');
            const url = `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(polySym)}/prev?adjusted=true&apiKey=${encodeURIComponent(this.polygonKey)}`;
            const res = await fetchJsonSafe(url, { timeoutMs: 5500 });
            const item = res.data?.results?.[0];
            if (res.ok && item && typeof item.c === 'number') {
                const changePct = item.o && item.o > 0
                    ? Number((((item.c - item.o) / item.o) * 100).toFixed(3))
                    : null;
                const result = {
                    symbol,
                    provider: 'POLYGON',
                    status: 'ACTIVE',
                    price: item.c,
                    volume: typeof item.v === 'number' ? item.v : null,
                    vwap: typeof item.vw === 'number' ? Number(item.vw.toFixed(4)) : null,
                    changePct,
                    timestamp: now,
                    cached: false,
                    note: `Polygon.io real aggregate (${polySym})${item.vw ? ` · VWAP ${item.vw.toFixed(4)}` : ''}${item.v ? ` · Vol ${Math.round(item.v).toLocaleString()}` : ''}.`,
                };
                this.lastVolumeUpdateAt = now;
                this.lastVolumeError = null;
                this.volumeCache.set(symbol, { expiresAt: now + 60_000, result });
                return result;
            }
            const rawErr = res.data?.error || res.error || 'Polygon quote unavailable';
            this.lastVolumeError = redactSecrets(rawErr, this.getAllSecrets());
        }
        return {
            symbol,
            provider: this.twelveDataKey ? 'TWELVEDATA' : 'POLYGON',
            status: 'DEGRADED',
            price: null,
            volume: null,
            vwap: null,
            changePct: null,
            timestamp: now,
            cached: false,
            note: `Volume provider temporarily degraded (${this.lastVolumeError ?? 'request failed'}) — falling back cleanly to Deriv candles.`,
        };
    }
    // ---------------------------------------------------------------------------
    // 2. COINGLASS BTC CROSS-EXCHANGE LIQUIDATION HEATMAP ADAPTER (+ HYPERLIQUID FALLBACK)
    // ---------------------------------------------------------------------------
    async fetchBtcLiquidationHeatmap(options) {
        const now = Date.now();
        if (!options?.forceRefresh && this.liqCache && this.liqCache.expiresAt > now) {
            return this.liqCache.result;
        }
        let refPrice = typeof options?.currentBtcPrice === 'number' && options.currentBtcPrice > 0
            ? options.currentBtcPrice
            : null;
        // 1. Live Coinglass API if key is configured
        if (this.coinglassKey) {
            const res = await fetchJsonSafe('https://open-api-v3.coinglass.com/api/futures/liquidation/v2/coin-list?symbol=BTC', {
                headers: { 'CG-API-KEY': this.coinglassKey },
                timeoutMs: 5500,
            });
            const btcRow = res.data?.data?.find((d) => (d.symbol ?? '').toUpperCase() === 'BTC') ?? res.data?.data?.[0];
            if (res.ok && btcRow) {
                const px = refPrice ?? (typeof btcRow.price === 'number' && btcRow.price > 0 ? btcRow.price : null);
                const long24h = Number(btcRow.longLiquidationUsd24h ?? btcRow.longVolUsd ?? 0);
                const short24h = Number(btcRow.shortLiquidationUsd24h ?? btcRow.shortVolUsd ?? 0);
                const clusters = px
                    ? this.buildEstimatedClusters(px, long24h, short24h, 'COINGLASS')
                    : { above: [], below: [] };
                const nearestMagnet = this.pickNearestMagnet(clusters.above, clusters.below);
                const dominantSqueezeBias = short24h > long24h * 1.25
                    ? 'BUY'
                    : long24h > short24h * 1.25
                        ? 'SELL'
                        : 'NEUTRAL';
                const result = {
                    source: 'COINGLASS',
                    status: 'ACTIVE',
                    coinglassKeyConfigured: true,
                    currentPrice: px,
                    abovePriceClusters: clusters.above,
                    belowPriceClusters: clusters.below,
                    nearestMagnet,
                    totalLongLiq24hUsd: long24h,
                    totalShortLiq24hUsd: short24h,
                    dominantSqueezeBias,
                    updatedAt: now,
                    summary: `Coinglass Live BTC Liq: 24h Longs $${(long24h / 1e6).toFixed(1)}M vs Shorts $${(short24h / 1e6).toFixed(1)}M` +
                        (nearestMagnet
                            ? ` · Nearest magnet $${nearestMagnet.price.toLocaleString()} (${nearestMagnet.leverageLabel})`
                            : ''),
                };
                this.lastCoinglassUpdateAt = now;
                this.lastCoinglassError = null;
                this.liqCache = { expiresAt: now + 60_000, result };
                return result;
            }
            this.lastCoinglassError = redactSecrets(res.data?.msg || res.error || 'Coinglass endpoint unavailable', this.getAllSecrets());
        }
        // 2. Clean Fallback to Hyperliquid Perpetuals (zero key required!)
        let oiUsd = 0;
        let fundingPct = options?.btcOrderFlow?.fundingRatePct ?? 0;
        let crowdedSide = options?.btcOrderFlow?.crowdedSide ?? 'BALANCED';
        if ((!refPrice || !options?.btcOrderFlow?.live) && !options?.skipNetworkFallback) {
            const hl = await fetchJsonSafe('https://api.hyperliquid.xyz/info', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
                timeoutMs: 4500,
            });
            if (hl.ok && Array.isArray(hl.data) && hl.data.length === 2) {
                const idx = hl.data[0].universe.findIndex((u) => u.name === 'BTC');
                const ctx = idx >= 0 ? hl.data[1][idx] : null;
                if (ctx) {
                    const markPx = Number(ctx.markPx ?? 0);
                    if (!refPrice && markPx > 0)
                        refPrice = markPx;
                    fundingPct = Number(ctx.funding ?? 0) * 8 * 100;
                    const oiBtc = Number(ctx.openInterest ?? 0);
                    oiUsd = oiBtc * (refPrice ?? 0);
                    crowdedSide =
                        fundingPct >= 0.02
                            ? 'LONGS'
                            : fundingPct <= -0.015
                                ? 'SHORTS'
                                : 'BALANCED';
                }
            }
        }
        else if (refPrice && options?.btcOrderFlow?.openInterestBtc) {
            oiUsd = options.btcOrderFlow.openInterestBtc * refPrice;
        }
        if (refPrice && refPrice > 0) {
            const basePoolUsd = oiUsd > 0 ? oiUsd * 0.08 : 85_000_000;
            const longWeight = crowdedSide === 'LONGS' ? 1.35 : crowdedSide === 'SHORTS' ? 0.72 : 1.0;
            const shortWeight = crowdedSide === 'SHORTS' ? 1.35 : crowdedSide === 'LONGS' ? 0.72 : 1.0;
            const clusters = this.buildEstimatedClusters(refPrice, basePoolUsd * longWeight, basePoolUsd * shortWeight, 'HYPERLIQUID_ESTIMATE');
            const nearestMagnet = this.pickNearestMagnet(clusters.above, clusters.below);
            const dominantSqueezeBias = crowdedSide === 'SHORTS'
                ? 'BUY'
                : crowdedSide === 'LONGS'
                    ? 'SELL'
                    : options?.btcOrderFlow?.squeezeBias ?? 'NEUTRAL';
            const result = {
                source: 'HYPERLIQUID_FALLBACK',
                status: 'FALLBACK_HYPERLIQUID',
                coinglassKeyConfigured: Boolean(this.coinglassKey),
                currentPrice: Number(refPrice.toFixed(2)),
                abovePriceClusters: clusters.above,
                belowPriceClusters: clusters.below,
                nearestMagnet,
                totalLongLiq24hUsd: null,
                totalShortLiq24hUsd: null,
                dominantSqueezeBias,
                updatedAt: now,
                summary: `Hyperliquid Liquidation Bands (BTC $${refPrice.toFixed(0)} · Funding ${fundingPct >= 0 ? '+' : ''}${fundingPct.toFixed(4)}%)` +
                    (nearestMagnet
                        ? ` · Key cluster $${nearestMagnet.price.toLocaleString()} (${nearestMagnet.leverageLabel})`
                        : '') +
                    (!this.coinglassKey
                        ? ' · Add COINGLASS_API_KEY for full cross-exchange heatmap.'
                        : ' · Coinglass temporarily unavailable, using Hyperliquid failover.'),
            };
            this.lastCoinglassUpdateAt = now;
            this.liqCache = { expiresAt: now + 60_000, result };
            return result;
        }
        return {
            source: 'OFFLINE',
            status: this.coinglassKey ? 'DEGRADED' : 'READY_NEEDS_KEY',
            coinglassKeyConfigured: Boolean(this.coinglassKey),
            currentPrice: null,
            abovePriceClusters: [],
            belowPriceClusters: [],
            nearestMagnet: null,
            totalLongLiq24hUsd: null,
            totalShortLiq24hUsd: null,
            dominantSqueezeBias: 'NEUTRAL',
            updatedAt: now,
            summary: this.coinglassKey
                ? `Coinglass & Hyperliquid fallback temporarily offline (${this.lastCoinglassError ?? 'no BTC quote'}).`
                : 'READY_NEEDS_KEY: Add COINGLASS_API_KEY for BTC cross-exchange liquidation heatmap (Hyperliquid fallback activates once BTC price streams).',
        };
    }
    buildEstimatedClusters(price, longPoolUsd, shortPoolUsd, source) {
        const tiers = [
            { lev: '50x', distPct: 1.9, weight: 0.45 },
            { lev: '25x', distPct: 3.8, weight: 0.35 },
            { lev: '10x', distPct: 9.2, weight: 0.2 },
        ];
        const above = tiers.map((t) => ({
            price: Math.round(price * (1 + t.distPct / 100)),
            side: 'SHORT_LIQ_ABOVE',
            leverageLabel: `${t.lev} Short Liq`,
            estimatedUsdMillions: Number((Math.max(5_000_000, shortPoolUsd) * t.weight / 1e6).toFixed(1)),
            distancePct: t.distPct,
            source,
        }));
        const below = tiers.map((t) => ({
            price: Math.round(price * (1 - t.distPct / 100)),
            side: 'LONG_LIQ_BELOW',
            leverageLabel: `${t.lev} Long Liq`,
            estimatedUsdMillions: Number((Math.max(5_000_000, longPoolUsd) * t.weight / 1e6).toFixed(1)),
            distancePct: t.distPct,
            source,
        }));
        return { above, below };
    }
    pickNearestMagnet(above, below) {
        const topAbove = above[0];
        const topBelow = below[0];
        if (!topAbove && !topBelow)
            return null;
        if (!topAbove)
            return topBelow;
        if (!topBelow)
            return topAbove;
        return topAbove.estimatedUsdMillions >= topBelow.estimatedUsdMillions
            ? topAbove
            : topBelow;
    }
    // ---------------------------------------------------------------------------
    // 3. LIVE TELEGRAM & PROTRADER ALERT DISPATCHER (RATE-LIMITED)
    // ---------------------------------------------------------------------------
    formatAlertMessage(payload) {
        const sym = payload.symbol ?? 'APEX';
        const dir = payload.direction ?? '';
        if (payload.type === 'APEX_ENTRY') {
            const tierBadge = payload.convictionTier === 'APEX_LOCK_A_PLUS_PLUS'
                ? 'A+++ APEX LOCK'
                : payload.convictionTier === 'HIGH_A_PLUS'
                    ? 'A+ HIGH CONVICTION'
                    : 'A STANDARD';
            const tag = payload.isPyramidAddOn ? 'HOUSE-MONEY PYRAMID (0.50x)' : tierBadge;
            const title = `${sym} · ${dir} [${tag}]`;
            const lines = [
                `Entry: ${payload.entryPrice ?? 'MKT'} | SL: ${payload.stopLoss ?? '—'} | TP1: ${payload.takeProfit1 ?? '—'} | TP2: ${payload.takeProfit2 ?? '—'}`,
                `Risk: ${payload.riskPct !== undefined ? `${payload.riskPct.toFixed(2)}%` : '—'}${payload.riskReward ? ` · R:R 1:${payload.riskReward.toFixed(2)}` : ''}`,
            ];
            if (payload.pillarsSummary)
                lines.push(payload.pillarsSummary);
            const plainBody = lines.join('\n');
            const htmlBody = `<b>${escapeHtml(title)}</b>\n${lines.map(escapeHtml).join('\n')}`;
            return { title, htmlBody, plainBody };
        }
        if (payload.type === 'BE_LOCK') {
            const title = `${sym} · BREAKEVEN SHIELD ARMED`;
            const lines = [
                `${dir} position locked risk-free${payload.lockedProfitR !== undefined ? ` (+${payload.lockedProfitR.toFixed(2)}R protected)` : ''}`,
                `New SL: ${payload.stopLoss ?? payload.entryPrice ?? 'Entry'}${payload.rMultiple !== undefined ? ` · Open R: +${payload.rMultiple.toFixed(2)}R` : ''}`,
            ];
            if (payload.detail)
                lines.push(payload.detail);
            return {
                title,
                plainBody: lines.join('\n'),
                htmlBody: `<b>${escapeHtml(title)}</b>\n${lines.map(escapeHtml).join('\n')}`,
            };
        }
        if (payload.type === 'RUNNER_MILESTONE') {
            const rTxt = payload.rMultiple !== undefined
                ? `+${payload.rMultiple.toFixed(2)}R`
                : '+4R';
            const title = `${sym} · ASYMMETRIC RUNNER ${rTxt}`;
            const lines = [
                `${dir} runner milestone reached${payload.pnlDollars !== undefined ? ` (+$${payload.pnlDollars.toFixed(2)})` : ''}`,
                `Trailing SL: ${payload.stopLoss ?? '—'}${payload.lockedProfitR !== undefined ? ` · Locked: +${payload.lockedProfitR.toFixed(2)}R` : ''}`,
            ];
            if (payload.detail)
                lines.push(payload.detail);
            return {
                title,
                plainBody: lines.join('\n'),
                htmlBody: `<b>${escapeHtml(title)}</b>\n${lines.map(escapeHtml).join('\n')}`,
            };
        }
        if (payload.type === 'NIGHTLY_EVOLUTION') {
            const rep = payload.evolutionReport;
            const title = rep?.promoted
                ? `APEX NIGHTLY EVOLUTION · PROMOTED (${rep.bestCandidateName})`
                : 'APEX NIGHTLY WALK-FORWARD AUDIT';
            const lines = rep
                ? [
                    `Baseline: ${rep.baselineExpectancyR >= 0 ? '+' : ''}${rep.baselineExpectancyR}R (PF ${rep.baselineProfitFactor})`,
                    `Best OOS: ${rep.bestCandidateName} → ${rep.bestCandidateExpectancyR >= 0 ? '+' : ''}${rep.bestCandidateExpectancyR}R (PF ${rep.bestCandidateProfitFactor})`,
                    rep.summary,
                ]
                : [payload.detail ?? 'Nightly walk-forward audit completed.'];
            return {
                title,
                plainBody: lines.join('\n'),
                htmlBody: `<b>${escapeHtml(title)}</b>\n${lines.map(escapeHtml).join('\n')}`,
            };
        }
        const title = payload.headline || `APEX Alert · ${sym}`;
        const plainBody = payload.detail || 'System notification from PROTrader APEX.';
        return {
            title,
            plainBody,
            htmlBody: `<b>${escapeHtml(title)}</b>\n${escapeHtml(plainBody)}`,
        };
    }
    async dispatchAlert(payload, options) {
        const now = Date.now();
        const { title, htmlBody, plainBody } = this.formatAlertMessage(payload);
        // Rate-limiting guard (bypassed for Nightly Evolution or explicit bypass)
        const bypass = Boolean(options?.bypassRateLimit || payload.type === 'NIGHTLY_EVOLUTION');
        const dedupeKey = `${payload.type}:${payload.symbol ?? 'GLOBAL'}`;
        if (!bypass) {
            const lastForKey = this.lastAlertByKey.get(dedupeKey) ?? 0;
            if (now - lastForKey < this.alertCooldownMs) {
                return this.recordAlertResult(payload, {
                    delivered: false,
                    status: 'RATE_LIMITED',
                    rateLimited: true,
                    title,
                    plainBody,
                    channels: { telegram: 'SKIPPED', protraderWebhook: 'SKIPPED' },
                    error: `Cooldown active for ${dedupeKey} (${Math.ceil((this.alertCooldownMs - (now - lastForKey)) / 1000)}s left)`,
                    timestamp: now,
                });
            }
            this.recentAlertTimestamps = this.recentAlertTimestamps.filter((t) => now - t < 60_000);
            if (this.recentAlertTimestamps.length >= this.maxAlertsPerMinute) {
                return this.recordAlertResult(payload, {
                    delivered: false,
                    status: 'RATE_LIMITED',
                    rateLimited: true,
                    title,
                    plainBody,
                    channels: { telegram: 'SKIPPED', protraderWebhook: 'SKIPPED' },
                    error: `Global rate cap reached (${this.maxAlertsPerMinute}/min)`,
                    timestamp: now,
                });
            }
        }
        const hasTelegram = Boolean(this.telegramBotToken && this.telegramChatId);
        const hasWebhook = Boolean(this.protraderWebhookUrl);
        if (!hasTelegram && !hasWebhook) {
            return this.recordAlertResult(payload, {
                delivered: false,
                status: 'READY_NEEDS_KEY',
                rateLimited: false,
                title,
                plainBody,
                channels: {
                    telegram: 'READY_NEEDS_KEY',
                    protraderWebhook: 'READY_NEEDS_KEY',
                },
                error: null,
                timestamp: now,
            });
        }
        this.lastAlertByKey.set(dedupeKey, now);
        this.recentAlertTimestamps.push(now);
        if (options?.dryRun) {
            return this.recordAlertResult(payload, {
                delivered: false,
                status: 'DRY_RUN',
                rateLimited: false,
                title,
                plainBody,
                channels: {
                    telegram: hasTelegram ? 'ACTIVE' : 'READY_NEEDS_KEY',
                    protraderWebhook: hasWebhook ? 'ACTIVE' : 'READY_NEEDS_KEY',
                },
                error: null,
                timestamp: now,
            });
        }
        const channels = {
            telegram: hasTelegram ? 'ERROR' : 'READY_NEEDS_KEY',
            protraderWebhook: hasWebhook ? 'ERROR' : 'READY_NEEDS_KEY',
        };
        const errors = [];
        let anySent = false;
        if (hasTelegram) {
            const tgRes = await fetchJsonSafe(`https://api.telegram.org/bot${this.telegramBotToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: this.telegramChatId,
                    text: htmlBody,
                    parse_mode: 'HTML',
                    disable_web_page_preview: true,
                }),
                timeoutMs: 6500,
            });
            if (tgRes.ok && tgRes.data?.ok !== false) {
                channels.telegram = 'SENT';
                anySent = true;
            }
            else {
                channels.telegram = 'ERROR';
                errors.push(redactSecrets(`Telegram: ${tgRes.data?.description || tgRes.error || 'send failed'}`, this.getAllSecrets()));
            }
        }
        if (hasWebhook) {
            const whRes = await fetchJsonSafe(this.protraderWebhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device: this.protraderDeviceId,
                    key: `apex-${payload.type}-${payload.symbol ?? 'global'}-${Math.floor(now / 1000)}`,
                    event: {
                        type: payload.type === 'APEX_ENTRY'
                            ? 'executed'
                            : payload.type === 'RUNNER_MILESTONE'
                                ? 'tp'
                                : 'apex_alert',
                        symbol: payload.symbol ?? 'APEX',
                        side: payload.direction?.toLowerCase(),
                        price: payload.entryPrice,
                        sl: payload.stopLoss,
                        tp: payload.takeProfit2 ?? payload.takeProfit1,
                        pnl: payload.pnlDollars,
                        body: plainBody,
                        title,
                    },
                }),
                timeoutMs: 5500,
            });
            if (whRes.ok) {
                channels.protraderWebhook = 'SENT';
                anySent = true;
            }
            else {
                channels.protraderWebhook = 'ERROR';
                errors.push(redactSecrets(`Webhook: ${whRes.error || 'post failed'}`, this.getAllSecrets()));
            }
        }
        this.lastAlertUpdateAt = now;
        this.lastAlertError = errors.length > 0 ? errors.join(' | ') : null;
        return this.recordAlertResult(payload, {
            delivered: anySent,
            status: anySent ? 'ACTIVE' : 'ERROR',
            rateLimited: false,
            title,
            plainBody,
            channels,
            error: this.lastAlertError,
            timestamp: now,
        });
    }
    recordAlertResult(payload, result) {
        this.alertHistory.unshift({
            id: `alrt-${result.timestamp}-${Math.random().toString(36).slice(2, 5)}`,
            timestamp: result.timestamp,
            type: payload.type,
            symbol: payload.symbol,
            title: result.title,
            delivered: result.delivered,
            status: result.status,
        });
        if (this.alertHistory.length > 50) {
            this.alertHistory.length = 50;
        }
        return result;
    }
    getRecentAlerts() {
        return this.alertHistory.map((a) => ({ ...a }));
    }
    // ---------------------------------------------------------------------------
    // 4. GEMINI API TIER & QUOTA DIAGNOSTIC AUDITOR (ZERO KEY LEAKAGE!)
    // ---------------------------------------------------------------------------
    recordGeminiRuntimeObservation(obs) {
        if (obs.configuredModel)
            this.geminiConfiguredModel = obs.configuredModel;
        if (obs.activeModel)
            this.geminiActiveModel = obs.activeModel;
        if (obs.lastError !== undefined) {
            this.geminiLastError = obs.lastError
                ? redactSecrets(obs.lastError, this.getAllSecrets())
                : null;
        }
        if (obs.rateLimitedModels) {
            for (const m of obs.rateLimitedModels) {
                this.geminiRateLimitedModels.add(m);
            }
        }
        this.lastGeminiAudit = this.buildGeminiAuditReport([]);
    }
    async auditGeminiQuota(options) {
        if (options?.configuredModel) {
            this.geminiConfiguredModel = options.configuredModel;
        }
        if (options?.activeModel) {
            this.geminiActiveModel = options.activeModel;
        }
        if (options?.lastError !== undefined) {
            this.geminiLastError = options.lastError
                ? redactSecrets(options.lastError, this.getAllSecrets())
                : null;
        }
        const activeKey = (options?.apiKeyOverride ?? this.geminiApiKey).trim();
        const probes = [];
        if (options?.liveProbe && activeKey.length > 10) {
            const modelsToProbe = Array.from(new Set([this.geminiConfiguredModel, 'gemini-3.5-flash-lite']));
            const ai = new GoogleGenAI({
                apiKey: activeKey,
                httpOptions: { timeout: 8_000 },
            });
            for (const model of modelsToProbe) {
                const t0 = Date.now();
                try {
                    const resp = await ai.interactions.create({
                        model,
                        store: false,
                        input: 'OK',
                    });
                    const ok = Boolean(resp.output_text);
                    probes.push({
                        model,
                        reachable: ok,
                        latencyMs: Date.now() - t0,
                        statusCode: 200,
                        errorSummary: null,
                    });
                    if (ok && model === this.geminiConfiguredModel) {
                        this.geminiActiveModel = model;
                        this.geminiLastError = null;
                    }
                    else if (ok && this.geminiActiveModel !== this.geminiConfiguredModel) {
                        this.geminiActiveModel = model;
                    }
                }
                catch (err) {
                    const rawMsg = err.message || String(err);
                    const safeMsg = redactSecrets(rawMsg, [
                        ...this.getAllSecrets(),
                        activeKey,
                    ]);
                    const statusMatch = safeMsg.match(/\b(400|401|403|404|429|500|503)\b/);
                    const statusCode = statusMatch ? Number(statusMatch[1]) : null;
                    if (statusCode === 429 || /rate limit|quota/i.test(safeMsg)) {
                        this.geminiRateLimitedModels.add(model);
                    }
                    if (model === this.geminiConfiguredModel) {
                        this.geminiLastError = safeMsg.slice(0, 260);
                    }
                    probes.push({
                        model,
                        reachable: false,
                        latencyMs: Date.now() - t0,
                        statusCode,
                        errorSummary: safeMsg.slice(0, 240),
                    });
                }
            }
        }
        const report = this.buildGeminiAuditReport(probes, activeKey);
        this.lastGeminiAudit = report;
        return report;
    }
    buildGeminiAuditReport(probes, apiKeyOverride) {
        const now = Date.now();
        const key = (apiKeyOverride ?? this.geminiApiKey).trim();
        const keyPresent = key.length > 10;
        const keyFingerprint = maskSecret(key);
        const keyFormat = classifyKeyFormat(key);
        const configuredModel = this.geminiConfiguredModel;
        const fallbackModel = 'gemini-3.5-flash-lite';
        if (!keyPresent) {
            return {
                timestamp: now,
                keyPresent: false,
                keyFingerprint: null,
                keyFormat: 'MISSING',
                configuredModel,
                activeModel: 'QUANT_ENGINE',
                status: 'READY_NEEDS_KEY',
                tierClassification: 'KEY_MISSING',
                needsBillingUpgrade: false,
                freeTierCapDetected: null,
                fallbackModelHealthy: false,
                recommendedPrimaryModel: fallbackModel,
                recommendedFallbackModel: 'QUANT_ENGINE',
                lastObservedError: null,
                probes,
                summary: 'No GEMINI_API_KEY configured — APEX runs on its 100% deterministic <20ms Quant Engine.',
                actionableRecommendation: 'Add a GEMINI_API_KEY from https://aistudio.google.com/apikey to unlock live 4-agent debate & CORTEX Second Brain reasoning.',
            };
        }
        const primaryProbe = probes.find((p) => p.model === configuredModel);
        const fallbackProbe = probes.find((p) => p.model === fallbackModel);
        const combinedErr = [
            this.geminiLastError ?? '',
            primaryProbe?.errorSummary ?? '',
        ]
            .join(' ')
            .trim();
        const isAuthError = /\b(401|403)\b|API_KEY_INVALID|permission denied/i.test(combinedErr);
        const isFreeTierCap = /free tier|20 requests per day|0 input tokens per minute|rate-limit/i.test(combinedErr);
        const is429 = /\b429\b|rate limit|quota exceeded/i.test(combinedErr) ||
            this.geminiRateLimitedModels.has(configuredModel);
        const capMatch = combinedErr.match(/\(limit:[^)]+\)/i);
        const freeTierCapDetected = capMatch
            ? capMatch[0].replace(/^\(|\)$/g, '')
            : isFreeTierCap
                ? 'Free Tier daily/RPM quota cap reached'
                : null;
        const fallbackModelHealthy = fallbackProbe?.reachable ??
            (this.geminiActiveModel === fallbackModel && !isAuthError);
        if (isAuthError) {
            return {
                timestamp: now,
                keyPresent: true,
                keyFingerprint,
                keyFormat,
                configuredModel,
                activeModel: 'QUANT_ENGINE',
                status: 'ERROR',
                tierClassification: 'KEY_INVALID',
                needsBillingUpgrade: false,
                freeTierCapDetected: null,
                fallbackModelHealthy: false,
                recommendedPrimaryModel: fallbackModel,
                recommendedFallbackModel: 'QUANT_ENGINE',
                lastObservedError: this.geminiLastError,
                probes,
                summary: `Configured Gemini key (${keyFingerprint}) returned authentication failure (401/403).`,
                actionableRecommendation: 'Regenerate a valid API key in Google AI Studio (https://aistudio.google.com/apikey) and paste it into APEX Settings.',
            };
        }
        if (primaryProbe?.reachable) {
            return {
                timestamp: now,
                keyPresent: true,
                keyFingerprint,
                keyFormat,
                configuredModel,
                activeModel: configuredModel,
                status: 'ACTIVE',
                tierClassification: 'PAID_TIER_HEALTHY',
                needsBillingUpgrade: false,
                freeTierCapDetected: null,
                fallbackModelHealthy: true,
                recommendedPrimaryModel: configuredModel,
                recommendedFallbackModel: fallbackModel,
                lastObservedError: null,
                probes,
                summary: `Gemini ${configuredModel} is live and healthy (${primaryProbe.latencyMs}ms) with key ${keyFingerprint}.`,
                actionableRecommendation: 'No billing change needed right now — primary model is responding cleanly with zero quota errors.',
            };
        }
        if (isFreeTierCap || is429) {
            const effectiveActive = fallbackModelHealthy
                ? fallbackModel
                : this.geminiActiveModel;
            return {
                timestamp: now,
                keyPresent: true,
                keyFingerprint,
                keyFormat,
                configuredModel,
                activeModel: effectiveActive,
                status: fallbackModelHealthy ? 'ACTIVE' : 'DEGRADED',
                tierClassification: fallbackModelHealthy
                    ? 'FALLBACK_ACTIVE'
                    : 'FREE_TIER_LIMITED',
                needsBillingUpgrade: true,
                freeTierCapDetected: freeTierCapDetected ?? `429 quota cap on ${configuredModel}`,
                fallbackModelHealthy,
                recommendedPrimaryModel: fallbackModelHealthy
                    ? fallbackModel
                    : configuredModel,
                recommendedFallbackModel: 'QUANT_ENGINE',
                lastObservedError: this.geminiLastError || primaryProbe?.errorSummary || null,
                probes,
                summary: `${configuredModel} hit Free Tier rate limit (${freeTierCapDetected ?? '429 quota'}). ` +
                    (fallbackModelHealthy
                        ? `Auto-routed cleanly onto ${fallbackModel} (${fallbackProbe ? `${fallbackProbe.latencyMs}ms` : 'healthy'}).`
                        : 'Quant Engine remains 100% operational for <20ms trade execution.'),
                actionableRecommendation: `Your Gemini key (${keyFingerprint}) is valid but on Google AI Studio Free Tier (${freeTierCapDetected ?? '20 RPD cap on gemini-4-hydrogen'}). ` +
                    `Option 1 (Free): Switch primary model to ${fallbackModel} for fast 24/7 reasoning. ` +
                    `Option 2 (Full Gemini 4): Upgrade to Pay-As-You-Go Tier 1 billing at https://aistudio.google.com/rate-limit to unlock high-quota ${configuredModel} & gemini-4-neon.`,
            };
        }
        // Key present, no live probe yet & no observed errors
        const onFallback = this.geminiActiveModel !== configuredModel &&
            this.geminiActiveModel !== 'QUANT_ENGINE';
        return {
            timestamp: now,
            keyPresent: true,
            keyFingerprint,
            keyFormat,
            configuredModel,
            activeModel: this.geminiActiveModel,
            status: 'ACTIVE',
            tierClassification: onFallback ? 'FALLBACK_ACTIVE' : 'UNVERIFIED',
            needsBillingUpgrade: onFallback,
            freeTierCapDetected: null,
            fallbackModelHealthy: onFallback,
            recommendedPrimaryModel: onFallback ? this.geminiActiveModel : configuredModel,
            recommendedFallbackModel: fallbackModel,
            lastObservedError: this.geminiLastError,
            probes,
            summary: onFallback
                ? `Gemini active on fallback ${this.geminiActiveModel} (primary ${configuredModel} routed around load/quota).`
                : `Gemini key (${keyFingerprint}) configured for ${configuredModel} — run live probe to verify quota tier.`,
            actionableRecommendation: onFallback
                ? `Consider enabling Pay-As-You-Go billing at https://aistudio.google.com/rate-limit if you want uninterrupted ${configuredModel}, or keep ${fallbackModel} as default.`
                : 'Key is configured. Run auditGeminiQuota({ liveProbe: true }) to verify live Free vs Paid tier quotas.',
        };
    }
    // ---------------------------------------------------------------------------
    // UNIFIED STATUS SNAPSHOT (FOR UI SETTINGS / TELEMETRY BAR)
    // ---------------------------------------------------------------------------
    getStatusSnapshot() {
        const now = Date.now();
        const hasVolKey = Boolean(this.twelveDataKey || this.polygonKey);
        const volProvider = this.twelveDataKey
            ? 'TwelveData'
            : this.polygonKey
                ? 'Polygon.io'
                : 'TwelveData / Polygon.io';
        const hasTg = Boolean(this.telegramBotToken && this.telegramChatId);
        const hasWh = Boolean(this.protraderWebhookUrl);
        const hasAlerts = hasTg || hasWh;
        const geminiAudit = this.lastGeminiAudit ?? this.buildGeminiAuditReport([]);
        const adapters = [
            {
                id: 'market_volume',
                label: 'Real Volume & Intraday VWAP',
                provider: volProvider,
                status: !hasVolKey
                    ? 'READY_NEEDS_KEY'
                    : this.lastVolumeError
                        ? 'DEGRADED'
                        : 'ACTIVE',
                configured: hasVolKey,
                maskedKey: maskSecret(this.twelveDataKey || this.polygonKey),
                lastUpdatedAt: this.lastVolumeUpdateAt,
                lastError: this.lastVolumeError,
                detail: hasVolKey
                    ? `${volProvider} real volume & VWAP feed armed.`
                    : 'Ready to plug in TWELVEDATA_API_KEY or POLYGON_API_KEY (Deriv Synthetics use native tick volume).',
            },
            {
                id: 'coinglass',
                label: 'BTC Cross-Exchange Liquidation Heatmap',
                provider: this.coinglassKey ? 'Coinglass v3' : 'Hyperliquid Fallback',
                status: this.coinglassKey
                    ? this.lastCoinglassError
                        ? 'FALLBACK_HYPERLIQUID'
                        : 'ACTIVE'
                    : 'FALLBACK_HYPERLIQUID',
                configured: Boolean(this.coinglassKey),
                maskedKey: maskSecret(this.coinglassKey),
                lastUpdatedAt: this.lastCoinglassUpdateAt,
                lastError: this.lastCoinglassError,
                detail: this.coinglassKey
                    ? 'Coinglass BTC liquidation cluster heatmap armed.'
                    : 'Active on free Hyperliquid liquidation band estimator · Add COINGLASS_API_KEY for full cross-exchange heatmap.',
            },
            {
                id: 'alerts',
                label: 'Live Telegram & ProTrader Alerts',
                provider: hasTg && hasWh
                    ? 'Telegram + ProTrader Notify'
                    : hasTg
                        ? 'Telegram Bot API'
                        : hasWh
                            ? 'ProTrader Notify Webhook'
                            : 'Telegram / ProTrader Notify',
                status: !hasAlerts
                    ? 'READY_NEEDS_KEY'
                    : this.lastAlertError
                        ? 'DEGRADED'
                        : 'ACTIVE',
                configured: hasAlerts,
                maskedKey: maskSecret(this.telegramBotToken || this.protraderWebhookUrl),
                lastUpdatedAt: this.lastAlertUpdateAt,
                lastError: this.lastAlertError,
                detail: hasAlerts
                    ? `Rate-limited alerts active (${this.alertHistory.length} dispatched/logged).`
                    : 'Ready to plug in TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID or PROTRADER_NOTIFY_WEBHOOK_URL.',
            },
            {
                id: 'gemini_audit',
                label: 'Gemini AI Tier & Quota Auditor',
                provider: `${geminiAudit.configuredModel} → ${geminiAudit.activeModel}`,
                status: geminiAudit.status,
                configured: geminiAudit.keyPresent,
                maskedKey: geminiAudit.keyFingerprint,
                lastUpdatedAt: geminiAudit.timestamp,
                lastError: geminiAudit.lastObservedError,
                detail: geminiAudit.summary,
            },
        ];
        return {
            timestamp: now,
            adapters,
            geminiAudit,
            recentAlerts: this.getRecentAlerts().slice(0, 15),
        };
    }
}
//# sourceMappingURL=externalTools.js.map