import WebSocket from 'ws';
import { SYMBOL_TO_DERIV } from './derivFeed.js';
import { analyzeSmc } from './smcEngine.js';
import { evaluateAriaChecklist, evaluateOracle, evaluateSentinel } from './protraderTools.js';
import { DEFAULT_RISK_CONFIG } from './riskFirewall.js';
import { JournalLearner } from './journalLearner.js';
import { ExecutionEngine } from './executionEngine.js';
import { MultiAgentTradingDesk } from '../agents/tradingDesk.js';
import { generateScenarioSeries } from './replayEngine.js';
import { selectBestPlaybook } from './playbooks.js';
/**
 * Fetches real 15m historical candles directly from Deriv's public WS endpoint
 * (up to 600 candles = ~6.25 full trading days of live tick-derived OHLCV!).
 */
export async function fetchDerivHistoricalCandles(symbol, count = 500) {
    const derivSym = SYMBOL_TO_DERIV[symbol];
    return new Promise((resolve, reject) => {
        let settled = false;
        const finishResolve = (candles) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(candles);
        };
        const finishReject = (err) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        };
        const ws = new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public', {
            headers: { 'User-Agent': 'PROTrader-APEX-QuantLab/1.0', Origin: 'https://app.deriv.com' },
            handshakeTimeout: 7000,
        });
        const timer = setTimeout(() => {
            try {
                ws.terminate();
            }
            catch {
                // ignore
            }
            finishReject(new Error('Deriv historical fetch timeout'));
        }, 9000);
        ws.on('open', () => {
            ws.send(JSON.stringify({
                ticks_history: derivSym,
                adjust_start_time: 1,
                count,
                end: 'latest',
                granularity: 900,
                style: 'candles',
            }));
        });
        ws.on('message', (raw) => {
            try {
                const m = JSON.parse(raw.toString());
                if (m.error) {
                    ws.close();
                    finishReject(new Error(m.error.message));
                    return;
                }
                if (m.msg_type === 'candles' && Array.isArray(m.candles)) {
                    const candles = m.candles.map((c) => ({
                        time: Number(c.epoch),
                        open: Number(c.open),
                        high: Number(c.high),
                        low: Number(c.low),
                        close: Number(c.close),
                        volume: 1000,
                        isClosed: true,
                    }));
                    ws.close();
                    finishResolve(candles);
                }
            }
            catch {
                // ignore
            }
        });
        ws.on('error', (err) => {
            finishReject(err instanceof Error ? err : new Error(String(err)));
        });
        ws.on('close', () => {
            finishReject(new Error('Deriv historical WS closed before candles received'));
        });
    });
}
function runMonteCarloSimulation(tradeRs, riskPctPerTrade, iterations = 1000) {
    if (tradeRs.length === 0) {
        return {
            iterations,
            medianReturnPct: 0,
            p5WorstReturnPct: 0,
            p95BestReturnPct: 0,
            p95MaxDrawdownPct: 0,
            worstLosingStreak: 0,
            riskOfRuinPct: 0,
            samplePaths: [],
        };
    }
    // Deterministic PRNG for reproducible Monte Carlo stress tests
    let seed = 88421;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    const simHorizon = Math.max(40, tradeRs.length * 4);
    const returns = [];
    const maxDds = [];
    const samplePaths = [];
    let worstStreak = 0;
    let ruinCount = 0;
    for (let it = 0; it < iterations; it++) {
        let eq = 100;
        let peak = 100;
        let maxDd = 0;
        let streak = 0;
        const path = it < 5 ? [100] : [];
        for (let step = 0; step < simHorizon; step++) {
            const r = tradeRs[Math.floor(rand() * tradeRs.length)];
            eq *= 1 + (r * riskPctPerTrade) / 100;
            if (r < 0) {
                streak += 1;
                if (streak > worstStreak)
                    worstStreak = streak;
            }
            else {
                streak = 0;
            }
            if (eq > peak)
                peak = eq;
            const dd = ((peak - eq) / peak) * 100;
            if (dd > maxDd)
                maxDd = dd;
            if (it < 5)
                path.push(Number(eq.toFixed(2)));
        }
        returns.push(Number((eq - 100).toFixed(2)));
        maxDds.push(Number(maxDd.toFixed(2)));
        if (maxDd >= 10)
            ruinCount += 1;
        if (it < 5)
            samplePaths.push(path);
    }
    returns.sort((a, b) => a - b);
    maxDds.sort((a, b) => a - b);
    return {
        iterations,
        medianReturnPct: returns[Math.floor(iterations * 0.5)],
        p5WorstReturnPct: returns[Math.floor(iterations * 0.05)],
        p95BestReturnPct: returns[Math.floor(iterations * 0.95)],
        p95MaxDrawdownPct: maxDds[Math.floor(iterations * 0.95)],
        worstLosingStreak: worstStreak,
        riskOfRuinPct: Number(((ruinCount / iterations) * 100).toFixed(1)),
        samplePaths,
    };
}
function summarizeSlice(trades, startEq) {
    const n = trades.length;
    if (n === 0) {
        return { trades: 0, winRate: 0, expectancyR: 0, profitFactor: 0, returnPct: 0 };
    }
    const wins = trades.filter((t) => t.outcome === 'WIN').length;
    const rSum = trades.reduce((a, t) => a + (t.rMultiple ?? 0), 0);
    const grossW = trades
        .filter((t) => (t.pnlDollars ?? 0) > 0)
        .reduce((a, t) => a + (t.pnlDollars ?? 0), 0);
    const grossL = Math.abs(trades
        .filter((t) => (t.pnlDollars ?? 0) < 0)
        .reduce((a, t) => a + (t.pnlDollars ?? 0), 0));
    const net = trades.reduce((a, t) => a + (t.pnlDollars ?? 0), 0);
    return {
        trades: n,
        winRate: Number(((wins / n) * 100).toFixed(1)),
        expectancyR: Number((rSum / n).toFixed(2)),
        profitFactor: grossL === 0 ? (grossW > 0 ? 4.0 : 0) : Number((grossW / grossL).toFixed(2)),
        returnPct: Number(((net / startEq) * 100).toFixed(2)),
    };
}
/**
 * Full Walk-Forward Real-History Backtester + 1,000-Run Monte Carlo Stress Engine.
 */
export async function runWalkForwardQuantLab(params) {
    const { symbol, useLiveDerivHistory = true, riskOverride } = params;
    let candles = [];
    let dataSource = 'SCENARIO_REPLAY';
    if (useLiveDerivHistory) {
        try {
            candles = await fetchDerivHistoricalCandles(symbol, 500);
            if (candles.length >= 120) {
                dataSource = 'DERIV_HISTORICAL';
            }
        }
        catch {
            // gracefully fall back to deterministic scenario series
        }
    }
    if (candles.length < 120) {
        const presetId = symbol === 'EUR/USD' ? 'eur-ny-reversal' : 'xau-bos-ob-continuation';
        candles = generateScenarioSeries(presetId).candles;
        dataSource = 'SCENARIO_REPLAY';
    }
    const btJournal = new JournalLearner(false);
    const btConfig = {
        ...DEFAULT_RISK_CONFIG,
        maxDailyTrades: 30,
        ...riskOverride,
    };
    const btExec = new ExecutionEngine(btJournal, btConfig);
    const btDesk = new MultiAgentTradingDesk('');
    const splitBar = Math.floor(candles.length * 0.7);
    const equityCurve = [];
    for (let i = 55; i < candles.length; i++) {
        const windowStart = Math.max(0, i - 140);
        const slice = candles.slice(windowStart, i + 1).map((c) => ({ ...c, isClosed: true }));
        const currCandle = slice[slice.length - 1];
        // Refresh UTC daily loss & frequency caps at each simulated UTC midnight so IS days never freeze OOS!
        btExec.ensureUtcDayFresh(currCandle.time * 1000);
        const tech = analyzeSmc(symbol, slice);
        btExec.processMarketCandle(symbol, currCandle, tech.atr14, tech, true);
        const aria = evaluateAriaChecklist(tech);
        const sentinel = evaluateSentinel(tech);
        const oracle = evaluateOracle(tech, aria, sentinel);
        const playbook = selectBestPlaybook(slice, tech, sentinel);
        const decision = await btDesk.conveneDesk({
            tech,
            aria,
            sentinel,
            oracle,
            portfolio: btExec.getPortfolio(),
            openPositions: btExec.getPositions(),
            riskConfig: btExec.getRiskConfig(),
            journal: btJournal,
            playbook,
            allowLlm: false,
        });
        if (decision.verdict === 'EXECUTE' && decision.plan && decision.firewallResult?.approved) {
            btExec.executeApprovedPlan({
                plan: decision.plan,
                decision,
                ariaScore: aria.scorePct,
                session: tech.session,
                oracleAgreed: oracle.agreesWithAria,
                candleTime: currCandle.time,
            });
        }
        equityCurve.push({
            index: i,
            time: currCandle.time,
            equity: btExec.getPortfolio().equity,
        });
    }
    for (const open of btExec.getPositions()) {
        btExec.closePositionManual(open.id);
    }
    const allTrades = btJournal.getEntries().filter((e) => e.action === 'EXECUTED');
    const splitTime = candles[splitBar]?.time ?? 0;
    const isTrades = allTrades.filter((t) => t.timestamp <= splitTime);
    const oosTrades = allTrades.filter((t) => t.timestamp > splitTime);
    const inSample = summarizeSlice(isTrades, btConfig.startingEquity);
    const outOfSample = summarizeSlice(oosTrades, btConfig.startingEquity);
    const overall = summarizeSlice(allTrades, btConfig.startingEquity);
    const rList = allTrades.map((t) => t.rMultiple ?? 0);
    const monteCarlo = runMonteCarloSimulation(rList, btConfig.riskPerTradePct, 1000);
    let peak = btConfig.startingEquity;
    let maxDd = 0;
    for (const pt of equityCurve) {
        if (pt.equity > peak)
            peak = pt.equity;
        const dd = ((peak - pt.equity) / peak) * 100;
        if (dd > maxDd)
            maxDd = dd;
    }
    const meanR = overall.expectancyR;
    const variance = rList.length > 1
        ? rList.reduce((acc, r) => acc + Math.pow(r - meanR, 2), 0) / (rList.length - 1)
        : 0;
    const sharpeRatio = Math.sqrt(variance) > 0
        ? Number(((meanR / Math.sqrt(variance)) * Math.sqrt(rList.length)).toFixed(2))
        : 0;
    const netPnlDollars = Number((btExec.getPortfolio().equity - btConfig.startingEquity).toFixed(2));
    const robustnessScore = Math.max(15, Math.min(98, Math.round(50 +
        (outOfSample.expectancyR > 0 ? 22 : -15) +
        (inSample.expectancyR > 0 ? 12 : -10) +
        (monteCarlo.riskOfRuinPct < 5 ? 12 : -12))));
    return {
        symbol,
        dataSource,
        candlesLoaded: candles.length,
        inSample,
        outOfSample,
        robustnessScore,
        totalTrades: overall.trades,
        winRate: overall.winRate,
        profitFactor: overall.profitFactor,
        expectancyR: overall.expectancyR,
        netPnlDollars,
        returnPct: overall.returnPct,
        maxDrawdownPct: Number(maxDd.toFixed(2)),
        sharpeRatio,
        equityCurve,
        monteCarlo,
    };
}
/**
 * Automated Nightly Walk-Forward Self-Evolution Engine.
 * Benchmarks Incumbent RiskConfig against disciplined challengers out-of-sample on live Deriv candles.
 * Strict anti-overfit promotion gate: promotes ONLY if OOS Expectancy beats Incumbent by >= +0.05R
 * AND OOS Profit Factor >= 1.25 AND OOS Win Rate >= 45%.
 */
export async function runNightlyWalkForwardEvolution(params) {
    const { currentConfig, symbols = ['1HZ50V', '1HZ100V', 'BOOM1000', 'BTC/USD', 'XAU/USD'], useLiveDerivHistory = true, trigger = 'MANUAL', } = params;
    const candidates = [
        { name: 'Incumbent Baseline', patch: {} },
        {
            name: 'Joel Asymmetric Runner (1.45× ATR Ratchet)',
            patch: {
                slAtrBuffer: 1.35,
                trailingAtrMultiple: 1.45,
                earlyBreakevenAt1R: true,
                minAriaScore: 80,
            },
        },
        {
            name: 'Sniper Institutional (85% ARIA · 1.50× SL)',
            patch: {
                slAtrBuffer: 1.5,
                trailingAtrMultiple: 1.3,
                earlyBreakevenAt1R: true,
                minAriaScore: 85,
            },
        },
    ];
    const evalCandidate = async (patch) => {
        const reports = await Promise.all(symbols.map((sym) => runWalkForwardQuantLab({
            symbol: sym,
            useLiveDerivHistory,
            riskOverride: { ...currentConfig, ...patch },
        })));
        const totalOosTrades = reports.reduce((a, r) => a + r.outOfSample.trades, 0);
        const weightedExpR = totalOosTrades > 0
            ? reports.reduce((a, r) => a + r.outOfSample.expectancyR * r.outOfSample.trades, 0) /
                totalOosTrades
            : reports.reduce((a, r) => a + r.expectancyR, 0) / Math.max(1, reports.length);
        const avgPf = reports.reduce((a, r) => a + (r.outOfSample.trades > 0 ? r.outOfSample.profitFactor : r.profitFactor), 0) /
            Math.max(1, reports.length);
        const avgWr = reports.reduce((a, r) => a + (r.outOfSample.trades > 0 ? r.outOfSample.winRate : r.winRate), 0) /
            Math.max(1, reports.length);
        return {
            expectancyR: Number(weightedExpR.toFixed(3)),
            profitFactor: Number(avgPf.toFixed(2)),
            winRate: Number(avgWr.toFixed(1)),
            oosTrades: totalOosTrades,
        };
    };
    const results = [];
    for (const c of candidates) {
        const score = await evalCandidate(c.patch);
        results.push({ ...c, ...score });
    }
    const baseline = results[0];
    const challengers = results.slice(1).sort((a, b) => b.expectancyR - a.expectancyR);
    const best = challengers[0] ?? baseline;
    const promoted = best.expectancyR >= baseline.expectancyR + 0.05 &&
        best.profitFactor >= 1.25 &&
        best.winRate >= 45 &&
        best.oosTrades >= 4;
    const summary = promoted
        ? `PROMOTED ${best.name}: OOS ${best.expectancyR >= 0 ? '+' : ''}${best.expectancyR}R (PF ${best.profitFactor}, WR ${best.winRate}%) beat Incumbent (${baseline.expectancyR >= 0 ? '+' : ''}${baseline.expectancyR}R, PF ${baseline.profitFactor}).`
        : `HELD Incumbent Baseline (${baseline.expectancyR >= 0 ? '+' : ''}${baseline.expectancyR}R, PF ${baseline.profitFactor}): best challenger ${best.name} (${best.expectancyR >= 0 ? '+' : ''}${best.expectancyR}R, PF ${best.profitFactor}) did not clear +0.05R OOS promotion gate.`;
    return {
        timestamp: Date.now(),
        trigger,
        symbolsEvaluated: symbols,
        baselineExpectancyR: baseline.expectancyR,
        baselineProfitFactor: baseline.profitFactor,
        bestCandidateName: best.name,
        bestCandidateExpectancyR: best.expectancyR,
        bestCandidateProfitFactor: best.profitFactor,
        promoted,
        appliedPatch: promoted ? best.patch : null,
        summary,
    };
}
//# sourceMappingURL=quantLab.js.map