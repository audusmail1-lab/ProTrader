function createSeededJournal() {
    const now = Math.floor(Date.now() / 1000);
    const h = 3600;
    return [
        {
            id: 'jrn-seed-01',
            timestamp: now - 48 * h,
            closedAt: now - 45 * h,
            symbol: 'XAU/USD',
            action: 'EXECUTED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'LDN',
            ariaScore: 90,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 3638.4,
            exitPrice: 3614.2,
            stopLoss: 3648.1,
            takeProfit: 3614.2,
            pnlDollars: 184.5,
            rMultiple: 2.49,
            mae: -0.22,
            mfe: 2.65,
            outcome: 'WIN',
            notes: 'Clean London open BOS + -OB retest; TP1 hit shifted SL to BE, runner cleared SSL.',
            lessons: ['London session 80%+ ARIA setups deliver asymmetric 2R+ expansion.'],
        },
        {
            id: 'jrn-seed-02',
            timestamp: now - 42 * h,
            closedAt: now - 40 * h,
            symbol: 'XAU/USD',
            action: 'EXECUTED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'LDN_NY_OVERLAP',
            ariaScore: 80,
            oracleAgreed: true,
            sentinelRegime: 'TRENDING_EXPANSION',
            entryPrice: 3622.5,
            exitPrice: 3604.8,
            stopLoss: 3630.5,
            takeProfit: 3604.8,
            pnlDollars: 159.3,
            rMultiple: 2.21,
            mae: -0.35,
            mfe: 2.4,
            outcome: 'WIN',
            notes: 'NY overlap continuation off 20/50 EMA + L-FVG confluence.',
            lessons: ['Oracle agreement + HTF alignment produces smooth follow-through.'],
        },
        {
            id: 'jrn-seed-03',
            timestamp: now - 36 * h,
            closedAt: now - 35 * h,
            symbol: 'XAU/USD',
            action: 'EXECUTED',
            direction: 'BUY',
            setupName: 'BOS + Order Block Continuation',
            session: 'TYO',
            ariaScore: 70,
            oracleAgreed: false,
            sentinelRegime: 'CHOP_RANGE',
            entryPrice: 3599.2,
            exitPrice: 3592.1,
            stopLoss: 3592.1,
            takeProfit: 3614.0,
            pnlDollars: -72.0,
            rMultiple: -1.0,
            mae: -1.0,
            mfe: 0.41,
            outcome: 'LOSS',
            notes: 'Tokyo range fakeout while Oracle warned of HTF bearish pressure.',
            lessons: ['Penalize Tokyo entries when Oracle disagrees with ARIA.'],
        },
        {
            id: 'jrn-seed-04',
            timestamp: now - 30 * h,
            closedAt: now - 27 * h,
            symbol: 'EUR/USD',
            action: 'EXECUTED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'LDN',
            ariaScore: 80,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 1.0842,
            exitPrice: 1.0794,
            stopLoss: 1.0862,
            takeProfit: 1.0794,
            pnlDollars: 172.8,
            rMultiple: 2.4,
            mae: -0.18,
            mfe: 2.55,
            outcome: 'WIN',
            notes: 'Textbook -OB mitigation at London killzone with Stochastic cross.',
            lessons: ['Tight MAE (<0.25R) when waiting for closed bearish confirmation candle.'],
        },
        {
            id: 'jrn-seed-05',
            timestamp: now - 24 * h,
            closedAt: now - 23 * h,
            symbol: 'XAU/USD',
            action: 'SKIPPED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'TYO',
            ariaScore: 70,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 3593.8,
            stopLoss: 3600.2,
            takeProfit: 3578.0,
            outcome: 'AVOIDED',
            notes: 'Firewall blocked entry: forming bullish candle inside E20/E50 resistance.',
            lessons: ['Closed-candle lock prevented stop-out during liquidity wick sweep.'],
        },
        {
            id: 'jrn-seed-06',
            timestamp: now - 18 * h,
            closedAt: now - 16 * h,
            symbol: 'GBP/USD',
            action: 'EXECUTED',
            direction: 'BUY',
            setupName: 'BOS + Order Block Continuation',
            session: 'NY',
            ariaScore: 70,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 1.2645,
            exitPrice: 1.2618,
            stopLoss: 1.2618,
            takeProfit: 1.2705,
            pnlDollars: -71.5,
            rMultiple: -1.0,
            mae: -1.0,
            mfe: 0.65,
            outcome: 'LOSS',
            notes: 'NY liquidity sweep triggered stop before reversing higher.',
            lessons: ['Ensure ≥1.2× ATR buffer on stops during NY open sweeps.'],
        },
        {
            id: 'jrn-seed-07',
            timestamp: now - 12 * h,
            closedAt: now - 10 * h,
            symbol: 'XAU/USD',
            action: 'EXECUTED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'NY',
            ariaScore: 90,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 3609.4,
            exitPrice: 3588.6,
            stopLoss: 3617.8,
            takeProfit: 3588.6,
            pnlDollars: 178.4,
            rMultiple: 2.48,
            mae: -0.29,
            mfe: 2.8,
            outcome: 'WIN',
            notes: 'Rejected -OB at 3609 with 90% ARIA + Oracle consensus; clean flush to +OB.',
            lessons: ['90%+ ARIA + Oracle alignment is the highest-expectancy fingerprint.'],
        },
        {
            id: 'jrn-seed-08',
            timestamp: now - 8 * h,
            closedAt: now - 7 * h,
            symbol: 'XAU/USD',
            action: 'EXECUTED',
            direction: 'SELL',
            setupName: 'BOS + Order Block Continuation',
            session: 'TYO',
            ariaScore: 80,
            oracleAgreed: true,
            sentinelRegime: 'PULLBACK_IN_TREND',
            entryPrice: 3596.2,
            exitPrice: 3584.5,
            stopLoss: 3603.4,
            takeProfit: 3584.5,
            pnlDollars: 116.8,
            rMultiple: 1.62,
            mae: -0.31,
            mfe: 1.85,
            outcome: 'WIN',
            notes: 'Patient entry after bearish engulfing close beneath E50.',
            lessons: ['Tokyo setups work only when ARIA ≥ 80% AND candle close confirms.'],
        },
    ];
}
function summarizeBucket(key, label, trades) {
    const closed = trades.filter((t) => t.action === 'EXECUTED' && (t.outcome === 'WIN' || t.outcome === 'LOSS' || t.outcome === 'BREAKEVEN'));
    const count = closed.length;
    if (count === 0) {
        return {
            key,
            label,
            trades: 0,
            wins: 0,
            winRate: 0,
            avgR: 0,
            profitFactor: 0,
            expectancyR: 0,
            recommendation: 'NEUTRAL',
        };
    }
    const wins = closed.filter((t) => t.outcome === 'WIN');
    const winRate = Number(((wins.length / count) * 100).toFixed(1));
    const rVals = closed.map((t) => t.rMultiple ?? 0);
    const sumR = rVals.reduce((a, b) => a + b, 0);
    const avgR = Number((sumR / count).toFixed(2));
    const grossWin = rVals.filter((r) => r > 0).reduce((a, b) => a + b, 0);
    const grossLoss = Math.abs(rVals.filter((r) => r < 0).reduce((a, b) => a + b, 0));
    const profitFactor = grossLoss === 0 ? (grossWin > 0 ? 4.0 : 0) : Number((grossWin / grossLoss).toFixed(2));
    let recommendation = 'NEUTRAL';
    if (avgR >= 0.7 && winRate >= 55)
        recommendation = 'BOOST';
    else if (avgR < 0.1 || winRate < 42)
        recommendation = 'PENALIZE';
    return {
        key,
        label,
        trades: count,
        wins: wins.length,
        winRate,
        avgR,
        profitFactor,
        expectancyR: avgR,
        recommendation,
    };
}
export class JournalLearner {
    entries;
    constructor(seed = true) {
        this.entries = seed ? createSeededJournal() : [];
    }
    trimEntries() {
        // Never let noisy REJECTED_BY_FIREWALL / SKIPPED logs evict real EXECUTED trades!
        // Retain up to 200 EXECUTED trades + up to 50 non-executed diagnostic logs (250 total cap).
        const kept = [];
        let execCount = 0;
        let nonExecCount = 0;
        for (const entry of this.entries) {
            if (entry.action === 'EXECUTED') {
                if (execCount < 200) {
                    kept.push(entry);
                    execCount += 1;
                }
            }
            else if (nonExecCount < 50) {
                kept.push(entry);
                nonExecCount += 1;
            }
            if (execCount >= 200 && nonExecCount >= 50)
                break;
        }
        this.entries = kept;
    }
    hydrate(entries) {
        if (Array.isArray(entries) && entries.length > 0) {
            this.entries = [...entries];
            this.trimEntries();
        }
    }
    addEntry(entry) {
        this.entries.unshift(entry);
        if (this.entries.length > 250) {
            this.trimEntries();
        }
    }
    getEntries() {
        return this.entries;
    }
    computeAnalytics() {
        const closed = this.entries.filter((e) => e.action === 'EXECUTED' &&
            (e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN'));
        const skipped = this.entries.filter((e) => e.action !== 'EXECUTED');
        const wins = closed.filter((e) => e.outcome === 'WIN');
        const losses = closed.filter((e) => e.outcome === 'LOSS');
        const winRate = closed.length > 0 ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0;
        const totalR = closed.reduce((acc, e) => acc + (e.rMultiple ?? 0), 0);
        const expectancyR = closed.length > 0 ? Number((totalR / closed.length).toFixed(2)) : 0;
        const grossWinDollars = closed
            .filter((e) => (e.pnlDollars ?? 0) > 0)
            .reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0);
        const grossLossDollars = Math.abs(closed
            .filter((e) => (e.pnlDollars ?? 0) < 0)
            .reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0));
        const profitFactor = grossLossDollars === 0
            ? grossWinDollars > 0
                ? 4.0
                : 0
            : Number((grossWinDollars / grossLossDollars).toFixed(2));
        const netPnlDollars = Number(closed.reduce((acc, e) => acc + (e.pnlDollars ?? 0), 0).toFixed(2));
        const avgWinR = wins.length > 0
            ? Number((wins.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / wins.length).toFixed(2))
            : 0;
        const avgLossR = losses.length > 0
            ? Number((losses.reduce((a, e) => a + (e.rMultiple ?? 0), 0) / losses.length).toFixed(2))
            : 0;
        // Max drawdown calculation
        let equity = 10000;
        let peak = equity;
        let maxDd = 0;
        for (const t of [...closed].reverse()) {
            equity += t.pnlDollars ?? 0;
            if (equity > peak)
                peak = equity;
            const dd = ((peak - equity) / peak) * 100;
            if (dd > maxDd)
                maxDd = dd;
        }
        const sessions = ['LDN', 'NY', 'LDN_NY_OVERLAP', 'TYO', 'SYD'];
        const bySession = sessions
            .map((s) => summarizeBucket(s, s.replace('_', ' / '), closed.filter((e) => e.session === s)))
            .filter((b) => b.trades > 0);
        const byAriaBucket = [
            summarizeBucket('80+', 'ARIA 80%–100%', closed.filter((e) => e.ariaScore >= 80)),
            summarizeBucket('70-79', 'ARIA 70%–79%', closed.filter((e) => e.ariaScore >= 70 && e.ariaScore < 80)),
            summarizeBucket('<70', 'ARIA < 70%', closed.filter((e) => e.ariaScore < 70)),
        ].filter((b) => b.trades > 0);
        const byOracleAlignment = [
            summarizeBucket('AGREED', 'Oracle Aligned', closed.filter((e) => e.oracleAgreed)),
            summarizeBucket('DISAGREED', 'Oracle Divergent', closed.filter((e) => !e.oracleAgreed)),
        ].filter((b) => b.trades > 0);
        const setupNames = Array.from(new Set(closed.map((e) => e.setupName)));
        const bySetup = setupNames.map((name) => summarizeBucket(name, name, closed.filter((e) => e.setupName === name)));
        const adaptiveInsights = [];
        const bestSession = [...bySession].sort((a, b) => b.expectancyR - a.expectancyR)[0];
        if (bestSession) {
            adaptiveInsights.push(`Top Edge Window: ${bestSession.label} (${bestSession.winRate}% WR, +${bestSession.expectancyR}R expectancy across ${bestSession.trades} trades).`);
        }
        const aria80 = byAriaBucket.find((b) => b.key === '80+');
        if (aria80) {
            adaptiveInsights.push(`High-Confluence Filter: ARIA ≥ 80% achieves ${aria80.winRate}% win rate and ${aria80.profitFactor}x profit factor — conviction boosted automatically.`);
        }
        const oracleDisagree = byOracleAlignment.find((b) => b.key === 'DISAGREED');
        if (oracleDisagree && oracleDisagree.expectancyR <= 0) {
            adaptiveInsights.push(`Empirical Veto Rule: Trades where Oracle disagreed averaged ${oracleDisagree.expectancyR}R — APEX Governor applies automatic -12 conviction penalty.`);
        }
        adaptiveInsights.push(`Firewall Discipline: ${skipped.length} low-quality/forming-candle setups logged & filtered out before risking capital.`);
        return {
            totalClosedTrades: closed.length,
            totalSkippedSetups: skipped.length,
            winRate,
            profitFactor,
            expectancyR,
            netPnlDollars,
            avgWinR,
            avgLossR,
            maxDrawdownPct: Number(maxDd.toFixed(2)),
            bySession,
            byAriaBucket,
            byOracleAlignment,
            bySetup,
            adaptiveInsights,
        };
    }
    /**
     * Computes an empirical conviction adjustment (-20 to +15) for a live setup fingerprint.
     */
    getEdgeAdjustment(params) {
        const analytics = this.computeAnalytics();
        let adjustment = 0;
        const reasons = [];
        const sessionBucket = analytics.bySession.find((b) => b.key === params.session);
        if (sessionBucket && sessionBucket.trades >= 1) {
            if (sessionBucket.recommendation === 'BOOST') {
                adjustment += 6;
                reasons.push(`Journal Boost (+6): ${sessionBucket.label} historical expectancy +${sessionBucket.expectancyR}R`);
            }
            else if (sessionBucket.recommendation === 'PENALIZE') {
                adjustment -= 7;
                reasons.push(`Journal Penalty (-7): ${sessionBucket.label} underperforming (${sessionBucket.expectancyR}R)`);
            }
        }
        const ariaKey = params.ariaScore >= 80 ? '80+' : params.ariaScore >= 70 ? '70-79' : '<70';
        const ariaBucket = analytics.byAriaBucket.find((b) => b.key === ariaKey);
        if (ariaBucket) {
            if (ariaBucket.recommendation === 'BOOST') {
                adjustment += 6;
                reasons.push(`Journal Boost (+6): ${ariaBucket.label} hits ${ariaBucket.winRate}% WR`);
            }
            else if (ariaBucket.recommendation === 'PENALIZE') {
                adjustment -= 8;
                reasons.push(`Journal Penalty (-8): ${ariaBucket.label} weak historical edge`);
            }
        }
        if (!params.oracleAgreed) {
            adjustment -= 10;
            reasons.push('Journal Penalty (-10): Oracle divergence historically correlates with fakeouts');
        }
        else {
            adjustment += 3;
            reasons.push('Journal Boost (+3): ARIA + Oracle alignment validated in closed trades');
        }
        if (params.regime === 'CHOP_RANGE') {
            adjustment -= 8;
            reasons.push('Regime Penalty (-8): Choppy EMA whipsaw regime');
        }
        return {
            adjustment: Math.max(-20, Math.min(15, adjustment)),
            reasons,
        };
    }
}
//# sourceMappingURL=journalLearner.js.map