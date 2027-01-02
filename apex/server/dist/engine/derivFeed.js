import WebSocket from 'ws';
export const REGULAR_SYMBOLS = [
    'XAU/USD',
    'XAG/USD',
    'EUR/USD',
    'GBP/USD',
    'USD/JPY',
    'BTC/USD',
    'ETH/USD',
    'US100',
    'US500',
];
export const INSTITUTIONAL_CORE_SYMBOLS = [
    'US100',
    'US500',
    'XAU/USD',
    'XAG/USD',
    'BTC/USD',
    'ETH/USD',
];
export const FX_CTA_SYMBOLS = ['EUR/USD', 'GBP/USD', 'USD/JPY'];
export const QUANT_CORE_ALL_SYMBOLS = [
    ...INSTITUTIONAL_CORE_SYMBOLS,
    ...FX_CTA_SYMBOLS,
];
export const SYNTHETIC_SYMBOLS = [
    '1HZ50V',
    'R_100',
    'R_75',
    'R_50',
    '1HZ100V',
    '1HZ75V',
    'BOOM1000',
    'JD25',
];
export const ALL_SYMBOLS = [...REGULAR_SYMBOLS, ...SYNTHETIC_SYMBOLS];
export function isSyntheticSymbol(symbol) {
    return SYNTHETIC_SYMBOLS.includes(symbol);
}
export const SYMBOL_DISPLAY_LABELS = {
    'XAU/USD': 'XAU/USD (Gold)',
    'XAG/USD': 'XAG/USD (Silver)',
    'EUR/USD': 'EUR/USD',
    'GBP/USD': 'GBP/USD',
    'USD/JPY': 'USD/JPY',
    'BTC/USD': 'BTC/USD',
    'ETH/USD': 'ETH/USD',
    US100: 'US Tech 100 (NAS100)',
    US500: 'US 500 (SPX500)',
    '1HZ50V': 'Vol 50 1s',
    R_100: 'Vol 100 (R_100)',
    R_75: 'Vol 75 (R_75)',
    R_50: 'Vol 50 (R_50)',
    '1HZ100V': 'Vol 100 1s',
    '1HZ75V': 'Vol 75 1s',
    BOOM1000: 'Boom 1000',
    JD25: 'Jump 25',
};
export const SYMBOL_TO_DERIV = {
    'XAU/USD': 'frxXAUUSD',
    'XAG/USD': 'frxXAGUSD',
    'EUR/USD': 'frxEURUSD',
    'GBP/USD': 'frxGBPUSD',
    'USD/JPY': 'frxUSDJPY',
    'BTC/USD': 'cryBTCUSD',
    'ETH/USD': 'cryETHUSD',
    US100: 'OTC_NDX',
    US500: 'OTC_SPC',
    '1HZ50V': '1HZ50V',
    R_100: 'R_100',
    R_75: 'R_75',
    R_50: 'R_50',
    '1HZ100V': '1HZ100V',
    '1HZ75V': '1HZ75V',
    BOOM1000: 'BOOM1000',
    JD25: 'JD25',
};
export const DERIV_TO_SYMBOL = {
    frxXAUUSD: 'XAU/USD',
    frxXAGUSD: 'XAG/USD',
    frxEURUSD: 'EUR/USD',
    frxGBPUSD: 'GBP/USD',
    frxUSDJPY: 'USD/JPY',
    cryBTCUSD: 'BTC/USD',
    cryETHUSD: 'ETH/USD',
    OTC_NDX: 'US100',
    OTC_SPC: 'US500',
    '1HZ50V': '1HZ50V',
    R_100: 'R_100',
    R_75: 'R_75',
    R_50: 'R_50',
    '1HZ100V': '1HZ100V',
    '1HZ75V': '1HZ75V',
    BOOM1000: 'BOOM1000',
    JD25: 'JD25',
};
/**
 * Simultaneous 6-Symbol Live Deriv WebSocket Client.
 * Uses Deriv's current public Options/Market WS endpoint (wss://api.derivws.com/trading/v1/options/ws/public)
 * with automatic failover to legacy ws.derivws.com and exponential backoff reconnect.
 */
export class DerivLiveFeed {
    ws = null;
    appId;
    apiToken;
    subscribedSymbols = [...ALL_SYMBOLS];
    connected = false;
    authorized = false;
    shouldReconnect = false;
    reconnectAttempts = 0;
    endpointIdx = 0;
    lastMessageAt = 0;
    activeLiveSymbols = new Set();
    reqSeq = 1;
    pingTimer = null;
    resubscribeTimer = null;
    reconnectTimer = null;
    callbacks;
    constructor(callbacks, appId = '1089', apiToken = '') {
        this.callbacks = callbacks;
        this.appId = appId;
        this.apiToken = apiToken;
    }
    isConnected() {
        return this.connected;
    }
    isAuthorized() {
        return this.authorized;
    }
    configure(appId, apiToken) {
        if (appId)
            this.appId = appId.trim();
        if (apiToken !== undefined)
            this.apiToken = apiToken.trim();
    }
    getEndpoints() {
        return [
            'wss://api.derivws.com/trading/v1/options/ws/public',
            `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(this.appId)}`,
        ];
    }
    connect(symbols = ALL_SYMBOLS) {
        this.disconnect();
        this.subscribedSymbols = symbols.length > 0 ? [...symbols] : [...ALL_SYMBOLS];
        this.shouldReconnect = true;
        this.reconnectAttempts = 0;
        this.endpointIdx = 0;
        this.openSocket();
    }
    openSocket() {
        this.clearTimers();
        const endpoints = this.getEndpoints();
        const url = endpoints[this.endpointIdx % endpoints.length];
        const hostLabel = new URL(url).host;
        this.callbacks.onStatusChange(false, false, `Connecting to ${hostLabel}...`);
        try {
            const ws = new WebSocket(url, {
                headers: {
                    'User-Agent': 'PROTrader-APEX/1.0',
                    Origin: 'https://app.deriv.com',
                },
                handshakeTimeout: 8000,
            });
            this.ws = ws;
            ws.on('open', () => {
                if (this.ws !== ws)
                    return;
                this.connected = true;
                this.reconnectAttempts = 0;
                this.lastMessageAt = Date.now();
                this.activeLiveSymbols.clear();
                this.callbacks.onStatusChange(true, false, `Live on ${hostLabel} · Streaming ${this.subscribedSymbols.length} symbols`);
                if (this.apiToken) {
                    ws.send(JSON.stringify({ authorize: this.apiToken }));
                }
                // Subscribe to ALL symbols simultaneously over the shared WebSocket!
                this.subscribeAll(this.subscribedSymbols);
                this.pingTimer = setInterval(() => {
                    if (this.ws !== ws)
                        return;
                    if (Date.now() - this.lastMessageAt > 60_000) {
                        this.callbacks.onStatusChange(false, false, `Deriv WS stale (>60s silence on ${hostLabel}) — forcing reconnect...`);
                        try {
                            ws.terminate();
                        }
                        catch {
                            // ignore
                        }
                        return;
                    }
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ ping: 1 }));
                    }
                }, 22000);
                // Periodically re-subscribe any missing symbols (e.g. FX/Gold/US100 reopening Sunday 22:00 UTC)
                this.resubscribeTimer = setInterval(() => {
                    if (this.ws !== ws || ws.readyState !== WebSocket.OPEN)
                        return;
                    const missing = this.subscribedSymbols.filter((s) => !this.activeLiveSymbols.has(s));
                    for (const sym of missing) {
                        this.subscribeSymbol(ws, sym);
                    }
                }, 15 * 60_000);
            });
            ws.on('message', (raw) => {
                if (this.ws !== ws)
                    return;
                this.lastMessageAt = Date.now();
                try {
                    const msg = JSON.parse(raw.toString());
                    if (msg.error) {
                        // Non-fatal symbol/auth notice — don't tear down healthy streams
                        const sym = String(msg.echo_req?.ticks_history || (msg.echo_req?.authorize ? 'auth' : ''));
                        this.callbacks.onStatusChange(this.connected, this.authorized, `Deriv notice (${sym}): ${msg.error.message}`);
                        return;
                    }
                    if (msg.msg_type === 'authorize') {
                        this.authorized = true;
                        this.callbacks.onStatusChange(true, true, `Authorized Deriv (${msg.authorize?.loginid ?? 'account'}) · ${this.subscribedSymbols.length} live feeds`);
                    }
                    else if (msg.msg_type === 'candles' && Array.isArray(msg.candles)) {
                        const derivSym = String(msg.echo_req?.ticks_history ?? '');
                        const mapped = DERIV_TO_SYMBOL[derivSym];
                        if (!mapped)
                            return;
                        this.activeLiveSymbols.add(mapped);
                        const gran = Number(msg.echo_req?.granularity ?? 900);
                        const parsed = msg.candles.map((c, idx, arr) => ({
                            time: Number(c.epoch),
                            open: Number(c.open),
                            high: Number(c.high),
                            low: Number(c.low),
                            close: Number(c.close),
                            volume: 1000,
                            isClosed: idx < arr.length - 1,
                        }));
                        if (gran === 86400) {
                            this.callbacks.onDailyCandlesSnapshot?.(mapped, parsed);
                        }
                        else if (gran === 300) {
                            this.callbacks.on5mCandlesSnapshot?.(mapped, parsed);
                        }
                        else {
                            this.callbacks.onCandlesSnapshot(mapped, parsed);
                        }
                    }
                    else if (msg.msg_type === 'ohlc' && msg.ohlc) {
                        const o = msg.ohlc;
                        const mapped = DERIV_TO_SYMBOL[String(o.symbol ?? '')];
                        if (!mapped)
                            return;
                        this.activeLiveSymbols.add(mapped);
                        const gran = Number(o.granularity ?? 900);
                        const candle = {
                            time: Number(o.open_time),
                            open: Number(o.open),
                            high: Number(o.high),
                            low: Number(o.low),
                            close: Number(o.close),
                            volume: 1000,
                            isClosed: false,
                        };
                        if (gran === 86400) {
                            this.callbacks.onDailyCandleUpdate?.(mapped, candle);
                        }
                        else if (gran === 300) {
                            this.callbacks.on5mCandleUpdate?.(mapped, candle);
                        }
                        else {
                            this.callbacks.onCandleUpdate(mapped, candle);
                        }
                    }
                }
                catch {
                    // ignore malformed frames
                }
            });
            ws.on('error', (err) => {
                if (this.ws !== ws)
                    return;
                this.connected = false;
                this.authorized = false;
                this.callbacks.onStatusChange(false, false, `Deriv WS error (${hostLabel}): ${err.message}`);
            });
            ws.on('close', () => {
                if (this.ws !== ws)
                    return;
                const wasConnected = this.connected;
                this.connected = false;
                this.authorized = false;
                this.clearPing();
                if (this.shouldReconnect) {
                    if (!wasConnected) {
                        this.endpointIdx += 1;
                    }
                    this.reconnectAttempts += 1;
                    const delayMs = Math.min(15000, 1500 * Math.pow(1.6, Math.min(this.reconnectAttempts, 5)));
                    this.callbacks.onStatusChange(false, false, `Reconnecting to Deriv in ${Math.round(delayMs / 1000)}s...`);
                    this.reconnectTimer = setTimeout(() => {
                        if (this.shouldReconnect)
                            this.openSocket();
                    }, delayMs);
                }
                else {
                    this.callbacks.onStatusChange(false, false, 'Deriv WS disconnected');
                }
            });
        }
        catch (err) {
            this.connected = false;
            this.callbacks.onStatusChange(false, false, `Deriv connect failed: ${err.message}`);
        }
    }
    subscribeSymbol(ws, symbol) {
        if (ws.readyState !== WebSocket.OPEN)
            return;
        const derivSym = SYMBOL_TO_DERIV[symbol];
        if (!derivSym)
            return;
        // Primary 15m institutional stream (v204.1: 800 bars on V204 4H-sleeve symbols so 4H Donchian 40/20 arms on boot!)
        const isV204Sym = symbol === 'US100' || symbol === 'XAU/USD' || symbol === 'BTC/USD' || symbol === 'ETH/USD';
        ws.send(JSON.stringify({
            ticks_history: derivSym,
            adjust_start_time: 1,
            count: isV204Sym ? 800 : 140,
            end: 'latest',
            granularity: 900, // 15m
            style: 'candles',
            subscribe: 1,
            req_id: this.reqSeq++,
        }));
        // Sub-bar 5m Look-Ahead stream (peeks inside the forming 15m candle for early Micro-BOS ignition!)
        ws.send(JSON.stringify({
            ticks_history: derivSym,
            adjust_start_time: 1,
            count: 90,
            end: 'latest',
            granularity: 300, // 5m
            style: 'candles',
            subscribe: 1,
            req_id: this.reqSeq++,
        }));
        // Institutional Daily (1D) stream for APEX Quant Core v203 (Two-Way CTA 20/10 on CORE6+3FX + CORE6 IBS>EMA50)
        if (QUANT_CORE_ALL_SYMBOLS.includes(symbol)) {
            ws.send(JSON.stringify({
                ticks_history: derivSym,
                adjust_start_time: 1,
                count: 260,
                end: 'latest',
                granularity: 86400, // 1D
                style: 'candles',
                subscribe: 1,
                req_id: this.reqSeq++,
            }));
        }
    }
    subscribeAll(symbols = ALL_SYMBOLS) {
        this.subscribedSymbols = [...symbols];
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN)
            return;
        for (const symbol of symbols) {
            this.subscribeSymbol(this.ws, symbol);
        }
    }
    disconnect() {
        this.shouldReconnect = false;
        this.clearTimers();
        this.activeLiveSymbols.clear();
        if (this.ws) {
            try {
                this.ws.removeAllListeners();
                this.ws.close();
            }
            catch {
                // ignore
            }
            this.ws = null;
        }
        this.connected = false;
        this.authorized = false;
    }
    clearPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.resubscribeTimer) {
            clearInterval(this.resubscribeTimer);
            this.resubscribeTimer = null;
        }
    }
    clearTimers() {
        this.clearPing();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }
}
//# sourceMappingURL=derivFeed.js.map