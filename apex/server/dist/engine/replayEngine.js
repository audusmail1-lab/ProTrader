export const SCENARIO_PRESETS = [
    {
        id: 'xau-bos-ob-continuation',
        name: 'XAU/USD · BOS + OB Continuation (Live Setup)',
        symbol: 'XAU/USD',
        description: 'Replicates the exact XAU/USD 15m structure: drop from 3644 → 3573.91, rebound to 3612.13, fresh bearish CHoCH + 20/50↓, tap of +OB at 3582.79, and current retest of E20/E50 + L-FVG at 3593.87.',
        regime: 'PULLBACK_IN_TREND',
    },
    {
        id: 'xau-london-sweep',
        name: 'XAU/USD · London Liquidity Sweep & Flush',
        symbol: 'XAU/USD',
        description: 'Tokyo consolidation followed by a sharp London open stop-hunt above Asian highs into an unmitigated -OB, then impulsive bearish displacement.',
        regime: 'TRENDING_EXPANSION',
    },
    {
        id: 'eur-ny-reversal',
        name: 'EUR/USD · NY Killzone Bullish CHoCH Reversal',
        symbol: 'EUR/USD',
        description: 'Clean higher-timeframe demand mitigation, bullish CHoCH + 20/50↑ crossover, pullback into B-FVG + +OB, and strong NY expansion rally.',
        regime: 'PULLBACK_IN_TREND',
    },
    {
        id: 'xau-chop-stress',
        name: 'XAU/USD · Choppy Range Trap (Firewall Stress Test)',
        symbol: 'XAU/USD',
        description: 'Whipsawing low-liquidity range crossing EMA 20/50 repeatedly—designed to validate Sentinel & Risk Firewall capital preservation.',
        regime: 'CHOP_RANGE',
    },
];
// Deterministic PRNG (Mulberry32) so scenarios & backtests are 100% reproducible
function mulberry32(seed) {
    let a = seed;
    return function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function buildCandlesFromWaypoints(params) {
    const { waypoints, startUnix, intervalSec, volatility, decimals, seed } = params;
    const rand = mulberry32(seed);
    const totalBars = waypoints[waypoints.length - 1].bar;
    const candles = [];
    const getTargetAt = (bar) => {
        for (let w = 0; w < waypoints.length - 1; w++) {
            const a = waypoints[w];
            const b = waypoints[w + 1];
            if (bar >= a.bar && bar <= b.bar) {
                const t = (bar - a.bar) / Math.max(1, b.bar - a.bar);
                // Smoothstep slightly blended with linear for natural market legs
                const smooth = t * t * (3 - 2 * t);
                const blend = t * 0.65 + smooth * 0.35;
                return a.price + (b.price - a.price) * blend;
            }
        }
        return waypoints[waypoints.length - 1].price;
    };
    let prevClose = waypoints[0].price;
    const round = (v) => Number(v.toFixed(decimals));
    for (let i = 0; i <= totalBars; i++) {
        const target = getTargetAt(i);
        const noise = (rand() - 0.5) * volatility * 1.1;
        const open = prevClose;
        const close = round(target + noise * 0.35);
        const bodyHigh = Math.max(open, close);
        const bodyLow = Math.min(open, close);
        const wickUp = Math.abs(rand()) * volatility * (0.4 + rand() * 0.9);
        const wickDown = Math.abs(rand()) * volatility * (0.4 + rand() * 0.9);
        const high = round(bodyHigh + wickUp);
        const low = round(bodyLow - wickDown);
        const volume = Math.round(900 + rand() * 2400 + Math.abs(close - open) * 80);
        candles.push({
            time: startUnix + i * intervalSec,
            open: round(open),
            high,
            low,
            close,
            volume,
            isClosed: true,
        });
        prevClose = close;
    }
    return candles;
}
export function generateScenarioSeries(scenarioId) {
    // Base timestamp: 2026-12-22 12:00 UTC -> bar 78 lands around 2026-12-23 07:30 UTC (Tokyo -> London open!)
    const baseUnix = Math.floor(new Date('2026-12-22T12:00:00Z').getTime() / 1000);
    const step = 900; // 15m
    if (scenarioId === 'xau-london-sweep') {
        const candles = buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 3632 },
                { bar: 18, price: 3618 },
                { bar: 30, price: 3625 },
                { bar: 48, price: 3602 },
                { bar: 62, price: 3606 },
                { bar: 72, price: 3601 },
                { bar: 77, price: 3614.5 }, // London sweep into -OB!
                { bar: 80, price: 3605 },
                { bar: 92, price: 3586 },
                { bar: 104, price: 3594 }, // Pullback into L-FVG
                { bar: 120, price: 3571 },
                { bar: 132, price: 3579 },
                { bar: 150, price: 3558 },
                { bar: 165, price: 3566 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 2.8,
            decimals: 2,
            seed: 4202,
        });
        return { symbol: 'XAU/USD', candles, initialCursor: 74 };
    }
    if (scenarioId === 'eur-ny-reversal') {
        const candles = buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 1.091 },
                { bar: 22, price: 1.0845 },
                { bar: 35, price: 1.0865 },
                { bar: 52, price: 1.0795 },
                { bar: 66, price: 1.0842 }, // Bullish CHoCH
                { bar: 75, price: 1.0818 }, // Retest of +OB / EMA20-50
                { bar: 86, price: 1.0878 },
                { bar: 96, price: 1.0856 },
                { bar: 112, price: 1.0928 },
                { bar: 124, price: 1.0902 },
                { bar: 142, price: 1.0972 },
                { bar: 162, price: 1.0994 },
            ],
            startUnix: baseUnix + 4 * 3600,
            intervalSec: step,
            volatility: 0.0009,
            decimals: 5,
            seed: 7711,
        });
        return { symbol: 'EUR/USD', candles, initialCursor: 74 };
    }
    if (scenarioId === 'xau-chop-stress') {
        const candles = buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 3598 },
                { bar: 10, price: 3604 },
                { bar: 20, price: 3594 },
                { bar: 30, price: 3603 },
                { bar: 40, price: 3595 },
                { bar: 50, price: 3604 },
                { bar: 60, price: 3593 },
                { bar: 70, price: 3602 },
                { bar: 80, price: 3594 },
                { bar: 90, price: 3603 },
                { bar: 100, price: 3596 },
                { bar: 112, price: 3604 },
                { bar: 124, price: 3595 },
                { bar: 138, price: 3602 },
                { bar: 155, price: 3597 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 3.1,
            decimals: 2,
            seed: 9909,
        });
        return { symbol: 'XAU/USD', candles, initialCursor: 74 };
    }
    // Default flagship scenario: Exact replica of the user's XAU/USD 15m screenshot + live continuation!
    const candles = buildCandlesFromWaypoints({
        waypoints: [
            { bar: 0, price: 3644.0 },
            { bar: 10, price: 3622.0 },
            { bar: 16, price: 3627.5 }, // Upper -OB origin
            { bar: 26, price: 3608.0 },
            { bar: 32, price: 3616.0 },
            { bar: 42, price: 3594.0 }, // BOS
            { bar: 48, price: 3599.5 },
            { bar: 54, price: 3573.9 }, // Major SSL wick
            { bar: 61, price: 3613.5 }, // Rebound CHoCH/MSB
            { bar: 66, price: 3588.0 },
            { bar: 72, price: 3612.1 }, // Day high (-OB)
            { bar: 77, price: 3583.2 }, // Bearish CHoCH + 20/50↓ -> tap of +OB
            { bar: 80, price: 3593.9 }, // Exact screenshot state: bullish pullback into E20/E50 + L-FVG!
            { bar: 82, price: 3597.4 }, // Brief sweep into L-FVG / E50
            { bar: 84, price: 3590.8 }, // Closed bearish confirmation candle!
            { bar: 91, price: 3580.2 }, // TP1 / +OB penetration
            { bar: 97, price: 3573.2 }, // TP2 / Major SSL sweep
            { bar: 104, price: 3586.5 }, // Relief pullback to new E20/E50
            { bar: 107, price: 3582.1 }, // Second bearish rejection confirmation
            { bar: 118, price: 3566.4 }, // Follow-on bearish leg
            { bar: 126, price: 3577.8 }, // Pullback into supply
            { bar: 138, price: 3559.5 }, // Deep continuation
            { bar: 148, price: 3572.0 },
            { bar: 160, price: 3563.5 },
        ],
        startUnix: baseUnix - 6 * 3600,
        intervalSec: step,
        volatility: 2.35,
        decimals: 2,
        seed: 1337,
    });
    // Pin bar 80 precisely to mimic the user's forming bullish candle at 3593.87!
    candles[80] = {
        time: candles[80].time,
        open: 3591.6,
        high: 3595.11,
        low: 3588.98,
        close: 3593.87,
        volume: 1840,
        isClosed: false, // Forming candle -> ARIA flags "Awaiting confirmation"!
    };
    return { symbol: 'XAU/USD', candles, initialCursor: 80 };
}
export function generateMultiSymbolUniverse() {
    const baseUnix = Math.floor(new Date('2026-12-22T06:00:00Z').getTime() / 1000);
    const step = 900;
    return {
        'XAU/USD': generateScenarioSeries('xau-bos-ob-continuation').candles,
        'EUR/USD': generateScenarioSeries('eur-ny-reversal').candles,
        'GBP/USD': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 1.272 },
                { bar: 25, price: 1.266 },
                { bar: 45, price: 1.2695 },
                { bar: 65, price: 1.2615 },
                { bar: 80, price: 1.2652 },
                { bar: 95, price: 1.258 },
                { bar: 120, price: 1.254 },
                { bar: 160, price: 1.259 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 0.001,
            decimals: 5,
            seed: 3101,
        }),
        'USD/JPY': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 154.2 },
                { bar: 30, price: 155.1 },
                { bar: 50, price: 154.6 },
                { bar: 75, price: 155.85 },
                { bar: 84, price: 155.4 },
                { bar: 108, price: 156.45 },
                { bar: 135, price: 156.1 },
                { bar: 160, price: 157.05 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 0.14,
            decimals: 3,
            seed: 5505,
        }),
        'BTC/USD': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 96400 },
                { bar: 25, price: 94800 },
                { bar: 45, price: 95700 },
                { bar: 68, price: 93200 },
                { bar: 80, price: 94450 },
                { bar: 98, price: 91900 },
                { bar: 125, price: 93100 },
                { bar: 160, price: 90400 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 260,
            decimals: 2,
            seed: 8888,
        }),
        R_100: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 1842 },
                { bar: 25, price: 1865 },
                { bar: 45, price: 1852 },
                { bar: 65, price: 1884 },
                { bar: 80, price: 1871 },
                { bar: 100, price: 1906 },
                { bar: 130, price: 1894 },
                { bar: 160, price: 1924 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 4.5,
            decimals: 2,
            seed: 6060,
        }),
        R_75: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 43200 },
                { bar: 25, price: 43850 },
                { bar: 45, price: 43520 },
                { bar: 65, price: 44380 },
                { bar: 80, price: 44010 },
                { bar: 105, price: 44960 },
                { bar: 132, price: 44620 },
                { bar: 160, price: 45450 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 195,
            decimals: 2,
            seed: 7575,
        }),
        R_50: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 70.4 },
                { bar: 25, price: 69.7 },
                { bar: 45, price: 70.05 },
                { bar: 68, price: 69.15 },
                { bar: 82, price: 69.52 },
                { bar: 108, price: 68.45 },
                { bar: 134, price: 68.82 },
                { bar: 160, price: 67.9 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 0.24,
            decimals: 4,
            seed: 5050,
        }),
        '1HZ100V': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 2380 },
                { bar: 22, price: 2418 },
                { bar: 42, price: 2396 },
                { bar: 64, price: 2454 },
                { bar: 80, price: 2431 },
                { bar: 104, price: 2498 },
                { bar: 130, price: 2472 },
                { bar: 160, price: 2540 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 18,
            decimals: 2,
            seed: 1001,
        }),
        '1HZ50V': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 324500 },
                { bar: 24, price: 326100 },
                { bar: 46, price: 325200 },
                { bar: 68, price: 328400 },
                { bar: 82, price: 327100 },
                { bar: 108, price: 330900 },
                { bar: 135, price: 329600 },
                { bar: 160, price: 333400 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 680,
            decimals: 2,
            seed: 1050,
        }),
        '1HZ75V': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 2710 },
                { bar: 24, price: 2746 },
                { bar: 46, price: 2724 },
                { bar: 68, price: 2778 },
                { bar: 82, price: 2756 },
                { bar: 108, price: 2812 },
                { bar: 135, price: 2789 },
                { bar: 160, price: 2848 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 13.5,
            decimals: 2,
            seed: 1075,
        }),
        US100: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 27820 },
                { bar: 24, price: 27945 },
                { bar: 46, price: 27885 },
                { bar: 68, price: 28060 },
                { bar: 82, price: 27975 },
                { bar: 108, price: 28190 },
                { bar: 135, price: 28110 },
                { bar: 160, price: 28320 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 42,
            decimals: 2,
            seed: 1008,
        }),
        US500: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 7380 },
                { bar: 24, price: 7415 },
                { bar: 46, price: 7395 },
                { bar: 68, price: 7440 },
                { bar: 82, price: 7410 },
                { bar: 108, price: 7475 },
                { bar: 135, price: 7450 },
                { bar: 160, price: 7505 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 12,
            decimals: 2,
            seed: 5001,
        }),
        'XAG/USD': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 42.1 },
                { bar: 24, price: 42.6 },
                { bar: 46, price: 42.25 },
                { bar: 68, price: 43.0 },
                { bar: 82, price: 42.55 },
                { bar: 108, price: 43.4 },
                { bar: 135, price: 43.1 },
                { bar: 160, price: 43.8 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 0.28,
            decimals: 3,
            seed: 4201,
        }),
        'ETH/USD': buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 1550 },
                { bar: 24, price: 1595 },
                { bar: 46, price: 1568 },
                { bar: 68, price: 1625 },
                { bar: 82, price: 1592 },
                { bar: 108, price: 1658 },
                { bar: 135, price: 1630 },
                { bar: 160, price: 1690 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 14,
            decimals: 2,
            seed: 1550,
        }),
        BOOM1000: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 16180.0 },
                { bar: 24, price: 16212.5 },
                { bar: 46, price: 16196.2 },
                { bar: 68, price: 16248.8 },
                { bar: 82, price: 16224.6 },
                { bar: 108, price: 16288.4 },
                { bar: 135, price: 16266.1 },
                { bar: 160, price: 16335.7 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 14.5,
            decimals: 3,
            seed: 1010,
        }),
        JD25: buildCandlesFromWaypoints({
            waypoints: [
                { bar: 0, price: 123600 },
                { bar: 24, price: 124150 },
                { bar: 46, price: 123880 },
                { bar: 68, price: 124640 },
                { bar: 82, price: 124210 },
                { bar: 108, price: 125120 },
                { bar: 135, price: 124850 },
                { bar: 160, price: 125680 },
            ],
            startUnix: baseUnix,
            intervalSec: step,
            volatility: 210,
            decimals: 2,
            seed: 2525,
        }),
    };
}
//# sourceMappingURL=replayEngine.js.map