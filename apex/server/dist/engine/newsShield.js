import fs from 'node:fs';
import path from 'node:path';
import { isSyntheticSymbol } from './derivFeed.js';
const SYMBOL_CURRENCIES = {
    'XAU/USD': ['USD', 'ALL'],
    'EUR/USD': ['EUR', 'USD', 'ALL'],
    'GBP/USD': ['GBP', 'USD', 'ALL'],
    'USD/JPY': ['USD', 'JPY', 'ALL'],
    'BTC/USD': ['USD', 'ALL'],
    R_100: [], // Deriv synthetic index — unaffected by macro fiat releases!
    R_75: [],
    R_50: [],
    '1HZ100V': [],
    '1HZ75V': [],
};
/**
 * Live Macro Economic News Blackout Shield.
 * Combines scheduled high-impact macro windows (US NY 13:30 UTC / 15:00 UTC / FOMC 19:00 UTC)
 * with live ProTrader NEWS_EVENTS sync or manual operator news injection.
 */
export class MacroNewsShield {
    events = [];
    blackoutMinutesBefore = 30;
    blackoutMinutesAfter = 15;
    manualBlackoutUntil = 0;
    constructor() {
        this.seedDailyMacroCalendar();
        this.loadProTraderEconCalendar();
    }
    /**
     * Auto-loads ProTrader's official verified Fed/BLS/ECB economic calendar (`econ_calendar.json`)
     * when available on disk so APEX shares the exact same macro event schedule as ProTrader!
     */
    loadProTraderEconCalendar() {
        const candidates = [
            process.env.PROTRADER_ECON_CALENDAR || '',
            path.resolve('/Users/joelaudu/.gemini/antigravity/scratch/ProTrader/econ_calendar.json'),
        ].filter(Boolean);
        for (const filePath of candidates) {
            try {
                if (!fs.existsSync(filePath))
                    continue;
                const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
                if (!Array.isArray(parsed.events) || parsed.events.length === 0)
                    continue;
                const nowSec = Math.floor(Date.now() / 1000);
                const horizon = nowSec + 14 * 86400; // upcoming 14 days
                const seriesMeta = {
                    fomc: { currency: 'USD', title: 'Federal Reserve FOMC Rate Decision', impact: 'HIGH' },
                    'us-cpi': { currency: 'USD', title: 'US Consumer Price Index (CPI)', impact: 'HIGH' },
                    'us-ppi': { currency: 'USD', title: 'US Producer Price Index (PPI)', impact: 'HIGH' },
                    'us-jobs': { currency: 'USD', title: 'US Non-Farm Payrolls (NFP)', impact: 'HIGH' },
                    'us-pce': { currency: 'USD', title: 'US Core PCE Inflation', impact: 'HIGH' },
                    'us-gdp': { currency: 'USD', title: 'US GDP Release', impact: 'HIGH' },
                    ecb: { currency: 'EUR', title: 'ECB Monetary Policy Decision', impact: 'HIGH' },
                    'ea-hicp': { currency: 'EUR', title: 'Eurozone Flash HICP Inflation', impact: 'HIGH' },
                };
                const loaded = [];
                for (const ev of parsed.events) {
                    if (ev.t < nowSec - 3600 || ev.t > horizon)
                        continue;
                    const meta = seriesMeta[ev.series] ?? {
                        currency: ev.series.startsWith('ea') || ev.series.startsWith('ecb') ? 'EUR' : 'USD',
                        title: `${ev.series.toUpperCase()}${ev.period ? ` (${ev.period})` : ''}`,
                        impact: ev.series.includes('cpi') || ev.series.includes('fomc') || ev.series.includes('jobs') ? 'HIGH' : 'MEDIUM',
                    };
                    loaded.push({
                        id: `pt-${ev.id}`,
                        timeUnix: ev.t,
                        currency: meta.currency,
                        impact: meta.impact,
                        title: ev.period ? `${meta.title} · ${ev.period}` : meta.title,
                        source: 'ProTrader Official Calendar',
                    });
                }
                if (loaded.length > 0) {
                    this.events = [...loaded, ...this.events].sort((a, b) => a.timeUnix - b.timeUnix);
                    return;
                }
            }
            catch {
                // ignore missing or malformed external calendar
            }
        }
    }
    /**
     * Seeds realistic recurring daily institutional macro release windows in UTC
     * (replaced/augmented automatically whenever live ProTrader news feed syncs).
     */
    seedDailyMacroCalendar() {
        const now = new Date();
        const y = now.getUTCFullYear();
        const m = now.getUTCMonth();
        const d = now.getUTCDate();
        const utcTs = (h, min) => Math.floor(Date.UTC(y, m, d, h, min, 0) / 1000);
        this.events = [
            {
                id: 'news-eu-pmi',
                timeUnix: utcTs(9, 0),
                currency: 'EUR',
                impact: 'MEDIUM',
                title: 'Eurozone Core Flash PMI / Sentiment',
                source: 'Macro Calendar',
            },
            {
                id: 'news-us-open-macro',
                timeUnix: utcTs(13, 30),
                currency: 'USD',
                impact: 'HIGH',
                title: 'US Tier-1 Macro Data Window (Core PCE / Jobless / GDP)',
                source: 'Macro Calendar',
            },
            {
                id: 'news-us-ism',
                timeUnix: utcTs(15, 0),
                currency: 'USD',
                impact: 'HIGH',
                title: 'US ISM / Consumer Confidence Release',
                source: 'Macro Calendar',
            },
            {
                id: 'news-fomc-window',
                timeUnix: utcTs(19, 0),
                currency: 'USD',
                impact: 'HIGH',
                title: 'Federal Reserve / FOMC Policy Window',
                source: 'Macro Calendar',
            },
        ];
    }
    syncExternalEvents(events) {
        if (Array.isArray(events) && events.length > 0) {
            this.events = events;
        }
    }
    addManualNewsEvent(params) {
        const ev = {
            id: `news-man-${Date.now()}`,
            timeUnix: Math.floor(Date.now() / 1000) + Math.round(params.minutesFromNow * 60),
            currency: params.currency,
            impact: params.impact ?? 'HIGH',
            title: params.title,
            source: 'Operator Alert',
        };
        this.events.push(ev);
        this.events.sort((a, b) => a.timeUnix - b.timeUnix);
        return ev;
    }
    triggerManualBlackout(minutes = 30) {
        this.manualBlackoutUntil = Math.floor(Date.now() / 1000) + minutes * 60;
    }
    clearManualBlackout() {
        this.manualBlackoutUntil = 0;
    }
    evaluateForSymbol(symbol, nowUnix = Math.floor(Date.now() / 1000)) {
        const relevantCurrencies = SYMBOL_CURRENCIES[symbol] || [];
        const upcoming = this.events
            .filter((e) => e.timeUnix >= nowUnix - this.blackoutMinutesAfter * 60)
            .sort((a, b) => a.timeUnix - b.timeUnix);
        if (nowUnix < this.manualBlackoutUntil) {
            const rem = Math.ceil((this.manualBlackoutUntil - nowUnix) / 60);
            return {
                blackoutActive: true,
                preNewsDefense: true,
                affectedCurrencies: ['ALL'],
                minutesToNextHighImpact: 0,
                nextEvent: upcoming[0] ?? null,
                upcomingEvents: upcoming.slice(0, 5),
                summary: `Manual News Blackout active (${rem}m remaining) — new entries paused.`,
            };
        }
        const highForSymbol = upcoming.filter((e) => e.impact === 'HIGH' && relevantCurrencies.includes(e.currency));
        const activeBlackoutEvent = highForSymbol.find((e) => {
            const diffMin = (e.timeUnix - nowUnix) / 60;
            return diffMin <= this.blackoutMinutesBefore && diffMin >= -this.blackoutMinutesAfter;
        });
        const nextHigh = highForSymbol[0] ?? null;
        const minToNext = nextHigh ? Math.round((nextHigh.timeUnix - nowUnix) / 60) : null;
        if (activeBlackoutEvent) {
            const mins = Math.round((activeBlackoutEvent.timeUnix - nowUnix) / 60);
            return {
                blackoutActive: true,
                preNewsDefense: true,
                affectedCurrencies: [activeBlackoutEvent.currency],
                minutesToNextHighImpact: mins,
                nextEvent: activeBlackoutEvent,
                upcomingEvents: upcoming.slice(0, 5),
                summary: `NEWS BLACKOUT: ${activeBlackoutEvent.title} (${mins >= 0 ? `in ${mins}m` : `${Math.abs(mins)}m ago`}) — entries paused, trailing stops tightened.`,
            };
        }
        const preNewsDefense = minToNext !== null && minToNext > 0 && minToNext <= 60;
        return {
            blackoutActive: false,
            preNewsDefense,
            affectedCurrencies: relevantCurrencies,
            minutesToNextHighImpact: minToNext,
            nextEvent: nextHigh,
            upcomingEvents: upcoming.slice(0, 5),
            summary: isSyntheticSymbol(symbol)
                ? `Deriv Synthetic (${symbol}) — 24/7 algorithmic liquidity, insulated from fiat macro news.`
                : nextHigh && minToNext !== null
                    ? `Clear · Next ${nextHigh.currency} high-impact: ${nextHigh.title} in ${Math.max(0, minToNext)}m.`
                    : 'Macro news rails clear for current session.',
        };
    }
}
//# sourceMappingURL=newsShield.js.map