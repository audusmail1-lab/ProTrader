const SYMBOL_TO_CTRADER = {
    'XAU/USD': { symbol: 'XAUUSD', label: 'XAU/USD', supported: true },
    'XAG/USD': { symbol: 'XAGUSD', label: 'XAG/USD', supported: true },
    'EUR/USD': { symbol: 'EURUSD', label: 'EUR/USD', supported: true },
    'GBP/USD': { symbol: 'GBPUSD', label: 'GBP/USD', supported: true },
    'USD/JPY': { symbol: 'USDJPY', label: 'USD/JPY', supported: true },
    'BTC/USD': { symbol: 'BTCUSD', label: 'BTC/USD', supported: true },
    'ETH/USD': { symbol: 'ETHUSD', label: 'ETH/USD', supported: true },
    US100: { symbol: 'USTEC', label: 'US100', supported: true },
    US500: { symbol: 'US500', label: 'US500', supported: true },
    '1HZ50V': { symbol: '1HZ50V', label: 'Volatility 50 (1s)', supported: false },
    R_100: { symbol: 'R_100', label: 'Volatility 100', supported: false },
    R_75: { symbol: 'R_75', label: 'Volatility 75', supported: false },
    R_50: { symbol: 'R_50', label: 'Volatility 50', supported: false },
    '1HZ100V': { symbol: '1HZ100V', label: 'Volatility 100 (1s)', supported: false },
    '1HZ75V': { symbol: '1HZ75V', label: 'Volatility 75 (1s)', supported: false },
    BOOM1000: { symbol: 'BOOM1000', label: 'Boom 1000', supported: false },
    JD25: { symbol: 'JD25', label: 'Jump 25', supported: false },
};
export function mapCtraderSymbolToApex(raw) {
    const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.includes('XAUUSD') || clean === 'GOLD')
        return 'XAU/USD';
    if (clean.includes('XAGUSD') || clean === 'SILVER')
        return 'XAG/USD';
    if (clean.includes('EURUSD'))
        return 'EUR/USD';
    if (clean.includes('GBPUSD'))
        return 'GBP/USD';
    if (clean.includes('USDJPY'))
        return 'USD/JPY';
    if (clean.includes('BTCUSD'))
        return 'BTC/USD';
    if (clean.includes('ETHUSD'))
        return 'ETH/USD';
    if (clean.includes('USTEC') || clean.includes('US100') || clean.includes('NAS100') || clean.includes('NDX')) {
        return 'US100';
    }
    if (clean.includes('US500') || clean.includes('SPX500') || clean.includes('USA500')) {
        return 'US500';
    }
    return null;
}
/**
 * Loopback-authenticated client from PROTrader APEX (Node) -> ProTrader FastAPI (/api/apex/ctrader/internal/*)
 * which dispatches real Spotware Open API orders through ProTrader's ctrader_trade.py gateway.
 */
export class CTraderBridgeClient {
    get baseUrl() {
        return (process.env.PROTRADER_INTERNAL_URL ||
            process.env.PROTRADER_BASE_URL ||
            'http://127.0.0.1:8000').replace(/\/$/, '');
    }
    get internalToken() {
        return process.env.APEX_INTERNAL_TOKEN || 'apex-local-loopback-bridge';
    }
    isSymbolSupported(symbol) {
        return Boolean(SYMBOL_TO_CTRADER[symbol]?.supported);
    }
    async requestJson(method, subpath, body, timeoutMs = 20000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(`${this.baseUrl}${subpath}`, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'X-Apex-Internal-Token': this.internalToken,
                },
                body: body ? JSON.stringify(body) : undefined,
                signal: controller.signal,
            });
            const text = await res.text();
            let parsed = {};
            try {
                parsed = text ? JSON.parse(text) : {};
            }
            catch {
                parsed = { error: text.slice(0, 240) };
            }
            return { status: res.status, data: parsed };
        }
        finally {
            clearTimeout(timer);
        }
    }
    async placeOrder(params) {
        const mapping = SYMBOL_TO_CTRADER[params.symbol];
        if (!mapping || !mapping.supported) {
            return {
                filled: false,
                reason: `${params.symbol} is a Deriv-only synthetic index and is skipped on cTrader accounts.`,
            };
        }
        const cap = Math.max(0.01, params.maxLots ?? 0.5);
        const safeLots = Number(Math.min(cap, Math.max(0.01, params.lots)).toFixed(2));
        try {
            const { status, data } = await this.requestJson('POST', '/api/apex/ctrader/internal/order', {
                symbol: mapping.symbol,
                label: mapping.label,
                side: params.direction.toLowerCase(),
                lots: safeLots,
                sl: params.sl,
                tp: params.tp,
                live: params.live,
                tf: params.tf || '15m',
                decisionId: params.decisionId || '',
            });
            if (status === 200 && data.state === 'filled' && data.position) {
                return {
                    filled: true,
                    brokerPositionId: String(data.position),
                    symbol: String(data.symbol || mapping.symbol),
                    entryPrice: typeof data.price === 'number' ? data.price : undefined,
                    stopLoss: typeof data.sl === 'number' ? data.sl : params.sl,
                    takeProfit: typeof data.tp === 'number' ? data.tp : params.tp,
                    lots: data.lots ? Number(data.lots) : safeLots,
                    live: Boolean(data.live),
                };
            }
            return {
                filled: false,
                reason: String(data.reason || data.error || `cTrader returned ${data.state || status}`),
            };
        }
        catch (err) {
            return {
                filled: false,
                reason: err instanceof Error ? err.message : 'cTrader bridge request failed',
            };
        }
    }
    async amendStopLoss(params) {
        try {
            const { status, data } = await this.requestJson('POST', '/api/apex/ctrader/internal/amend', {
                position: params.brokerPositionId,
                sl: params.sl,
                tp: params.tp,
                trailingStop: params.trailingStop,
                clientActionId: params.actionId,
            });
            if (status === 200 && (data.state === 'amended' || data.state === 'checking')) {
                return {
                    ok: true,
                    state: String(data.state),
                    sl: typeof data.sl === 'number' ? data.sl : params.sl,
                    tp: typeof data.tp === 'number' ? data.tp : null,
                };
            }
            return {
                ok: false,
                reason: String(data.reason || data.error || `cTrader amend failed (${status})`),
            };
        }
        catch (err) {
            return {
                ok: false,
                reason: err instanceof Error ? err.message : 'cTrader amend request failed',
            };
        }
    }
    async closePosition(params) {
        try {
            const { status, data } = await this.requestJson('POST', '/api/apex/ctrader/internal/close', {
                position: params.brokerPositionId,
                fraction: params.fraction,
                clientActionId: params.actionId,
            });
            if (status === 200 && (data.state === 'closed' || data.state === 'checking')) {
                return {
                    ok: true,
                    state: String(data.state),
                    partial: Boolean(data.partial),
                    price: typeof data.price === 'number' ? data.price : undefined,
                    pnl: typeof data.pnl === 'number' ? data.pnl : undefined,
                };
            }
            return {
                ok: false,
                reason: String(data.reason || data.error || `cTrader close failed (${status})`),
            };
        }
        catch (err) {
            return {
                ok: false,
                reason: err instanceof Error ? err.message : 'cTrader close request failed',
            };
        }
    }
    async closeAll() {
        try {
            const { status, data } = await this.requestJson('POST', '/api/apex/ctrader/internal/close-all', {});
            return status === 200
                ? { ok: true }
                : { ok: false, error: String(data.error || `close-all failed (${status})`) };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'close-all failed' };
        }
    }
    async fetchBrokerState() {
        try {
            const { status, data } = await this.requestJson('GET', '/api/apex/ctrader/internal/state', undefined, 15000);
            if (status !== 200) {
                return { ok: false, error: String(data.error || `cTrader state HTTP ${status}`) };
            }
            const rawPositions = Array.isArray(data.positions) ? data.positions : [];
            const positions = rawPositions.map((p) => ({
                id: String(p.id || ''),
                symbol: String(p.symbol || ''),
                side: String(p.side || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy',
                lots: Number(p.lots || 0.01),
                entry: Number(p.entry || p.price || 0),
                sl: p.sl != null ? Number(p.sl) : null,
                tp: p.tp != null ? Number(p.tp) : null,
                pnl: p.pnl != null ? Number(p.pnl) : undefined,
            }));
            return {
                ok: true,
                balance: Number(data.balance ?? 0),
                equity: Number(data.equity ?? data.balance ?? 0),
                currency: String(data.currency || 'USD'),
                live: Boolean(data.live),
                ctraderAccountId: data.ctraderAccountId ? String(data.ctraderAccountId) : undefined,
                accountNumber: data.accountNumber ? String(data.accountNumber) : undefined,
                brokerName: data.brokerName ? String(data.brokerName) : undefined,
                maxLots: data.maxLots ? Number(data.maxLots) : undefined,
                positions,
            };
        }
        catch (err) {
            return {
                ok: false,
                error: err instanceof Error ? err.message : 'cTrader state fetch failed',
            };
        }
    }
}
//# sourceMappingURL=ctraderBridge.js.map