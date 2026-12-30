import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocket, WebSocketServer } from 'ws';
import { ApexCoordinator } from './engine/apexCoordinator.js';
import { runScenarioBacktest } from './engine/executionEngine.js';
import { runWalkForwardQuantLab } from './engine/quantLab.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 4177);
async function bootstrap() {
    const app = express();
    app.use(cors());
    app.use(express.json({ limit: '2mb' }));
    const coordinator = new ApexCoordinator();
    await coordinator.init();
    // --- Core War Room & PROTrader Bridge REST API ---
    app.get('/api/health', (_req, res) => {
        res.json({
            ok: true,
            service: 'PROTrader APEX Engine',
            version: '1.0.0',
            timestamp: Date.now(),
        });
    });
    app.get('/api/snapshot', (_req, res) => {
        res.json(coordinator.getSnapshot());
    });
    app.get('/api/sync/paper', (_req, res) => {
        res.json(coordinator.getPaperSyncPayload());
    });
    app.get('/api/scanner', (_req, res) => {
        res.json({ candidates: coordinator.scanAllMarkets() });
    });
    app.post('/api/symbol', (req, res) => {
        const { symbol } = req.body;
        if (!symbol)
            return res.status(400).json({ error: 'symbol required' });
        coordinator.selectSymbol(symbol, true);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/router/auto-switch', (req, res) => {
        const { enabled } = req.body;
        coordinator.setAutoSwitchFocus(Boolean(enabled));
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/router/focus-venue', (req, res) => {
        const { venue } = req.body;
        if (venue !== 'SYNTHETIC' && venue !== 'REGULAR') {
            return res.status(400).json({ error: 'venue must be SYNTHETIC or REGULAR' });
        }
        coordinator.focusVenueNow(venue);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/scenario', async (req, res) => {
        const { scenarioId, resetPaper } = req.body;
        await coordinator.loadScenario(scenarioId || 'xau-bos-ob-continuation', resetPaper !== false);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/replay/playback', (req, res) => {
        const { playing, speed } = req.body;
        coordinator.setReplayPlayback(Boolean(playing), speed);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/replay/step', async (req, res) => {
        const { bars } = req.body;
        const snap = await coordinator.stepReplay(Math.max(1, Math.min(20, bars || 1)));
        res.json(snap);
    });
    app.post('/api/desk/convene', async (req, res) => {
        const { allowAutoExecute, forceLlm } = req.body;
        const decision = await coordinator.evaluateDeskOnCurrentState(Boolean(allowAutoExecute), forceLlm !== false);
        res.json({ decision, snapshot: coordinator.getSnapshot() });
    });
    // --- Managed Accounts & Rights Management API ---
    app.post('/api/accounts/select', async (req, res) => {
        const { accountId } = req.body;
        if (!accountId)
            return res.status(400).json({ error: 'accountId required' });
        const ok = coordinator.selectManagedAccount(accountId);
        if (ok)
            await coordinator.evaluateDeskOnCurrentState(false, false, true);
        res.json({ ok, snapshot: coordinator.getSnapshot() });
    });
    app.post('/api/accounts/rights', async (req, res) => {
        const { accountId, rights } = req.body;
        if (!accountId || !rights)
            return res.status(400).json({ error: 'accountId and rights required' });
        coordinator.updateManagedAccountRights(accountId, rights);
        await coordinator.evaluateDeskOnCurrentState(false, false, true);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/accounts/sync-from-protrader', (req, res) => {
        const { kind, label, balance, passiveOnly, syncedApexIds, lastApexClosedMs } = req.body;
        coordinator.syncAccountFromProTrader({
            kind: kind || 'paper',
            label: label || 'Paper Primary',
            balance,
            passiveOnly,
            syncedApexIds,
            lastApexClosedMs,
        });
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/accounts/link-ctrader', (req, res) => {
        const body = req.body;
        coordinator.linkCtraderAccount({
            ctraderAccountId: String(body.ctraderAccountId || ''),
            accountNumber: String(body.accountNumber || ''),
            brokerName: String(body.brokerName || 'cTrader'),
            currency: String(body.currency || 'USD'),
            live: Boolean(body.live),
            maxLots: Number(body.maxLots || 0.5),
            executionMode: body.executionMode || (body.live ? 'COPILOT' : 'AUTOPILOT'),
            balance: Number(body.balance || 0),
            equity: Number(body.equity || body.balance || 0),
            positions: Array.isArray(body.positions) ? body.positions : [],
        });
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/accounts/revoke-ctrader', (_req, res) => {
        coordinator.revokeCtraderAccounts();
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/accounts/reconcile-ctrader', async (_req, res) => {
        await coordinator.reconcileCtraderNow();
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/mode', (req, res) => {
        const { mode } = req.body;
        if (!['AUTOPILOT', 'COPILOT', 'SHADOW'].includes(mode)) {
            return res.status(400).json({ error: 'Invalid mode' });
        }
        coordinator.setExecutionMode(mode);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/killswitch', async (req, res) => {
        const { engaged, reason } = req.body;
        await coordinator.setKillSwitch(Boolean(engaged), reason);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/risk', (req, res) => {
        const patch = req.body;
        coordinator.updateRiskConfig(patch);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/session/reset', (_req, res) => {
        coordinator.resetSession();
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/positions/:id/close', async (req, res) => {
        await coordinator.closePosition(req.params.id);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/orders/:id/cancel', (req, res) => {
        coordinator.cancelLimitOrder(req.params.id);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/news/blackout', (req, res) => {
        const { active, minutes } = req.body;
        coordinator.setManualNewsBlackout(Boolean(active), minutes || 30);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/quant/walk-forward', async (req, res) => {
        const { symbol, useLiveDerivHistory, riskConfig } = req.body;
        const report = await runWalkForwardQuantLab({
            symbol: symbol || coordinator.getSnapshot().activeSymbol,
            useLiveDerivHistory: useLiveDerivHistory !== false,
            riskOverride: riskConfig,
        });
        res.json(report);
    });
    app.post('/api/quant/evolve', async (_req, res) => {
        const report = await coordinator.runNightlyEvolution('MANUAL');
        res.json({ report, snapshot: coordinator.getSnapshot() });
    });
    app.get('/api/macro', (_req, res) => {
        const snap = coordinator.getSnapshot();
        res.json({
            macroIntel: snap.macroIntel,
            newsShield: snap.newsShield,
            lookahead: snap.lookahead,
        });
    });
    app.get('/api/system/audit', (_req, res) => {
        const s = coordinator.getSnapshot();
        const needsAttention = [];
        if (!s.portfolio.derivConnected)
            needsAttention.push('Deriv WebSocket disconnected — check network.');
        if (!s.portfolio.geminiEnabled)
            needsAttention.push('GEMINI_API_KEY not configured — 4-Agent Committee running deterministic Quant fallback.');
        if (!s.macroIntel?.dxy.live)
            needsAttention.push('DXY macro feed offline — using FX basket proxy.');
        if (!s.macroIntel?.btcOrderFlow.live)
            needsAttention.push('BTC Perpetual order-flow offline — retrying Hyperliquid/Binance/Bybit.');
        if (!s.newsShield.liveSources?.length)
            needsAttention.push('Live economic news calendar offline — using static econ_calendar.json baseline.');
        if (s.portfolio.killSwitchEngaged)
            needsAttention.push(`Global Kill Switch is ENGAGED (${s.portfolio.killSwitchReason}).`);
        if (!s.portfolio.managementAuthorized)
            needsAttention.push(`Active account ${s.portfolio.activeAccountLabel} is Read-Only — grant management rights to auto-execute.`);
        res.json({
            timestamp: Date.now(),
            version: 'v200-institutional-quant-core',
            allSystemsOperational: needsAttention.length === 0,
            needsAttention,
            execution: {
                account: s.portfolio.activeAccountLabel,
                authorized: s.portfolio.managementAuthorized,
                mode: s.portfolio.executionMode,
                todayTrades: `${s.portfolio.todayTrades} / ${s.riskConfig.maxDailyTrades}`,
                concurrentPositions: `${s.positions.length} / ${s.riskConfig.maxConcurrentPositions}`,
                dailyLossRemaining: s.portfolio.dailyLossRemaining,
                killSwitchEngaged: s.portfolio.killSwitchEngaged,
            },
            indicatorsActive: [
                'EMA 20 / EMA 50 Stack & Slope',
                'SMC Structure (CHoCH / BOS / MSB)',
                'Institutional Order Blocks (+OB / -OB)',
                'Fair Value Gaps (B-FVG / L-FVG)',
                'BSL / SSL Liquidity Pools & EQH/EQL Magnets',
                'RSI(14), Stochastic(14,3) & ATR(14)',
                '4-Timeframe Fractal Alignment (4H/1H/15M/5M)',
                'ARIA 10-Point Institutional Checklist',
                'Sentinel Market Regime & Spread Guard',
                'Oracle Adversarial Primary/Trap Scenarios',
                'Bollinger-Keltner Volatility Squeeze',
                '5m Sub-Bar Micro-BOS Look-Ahead Ignition',
                'Deriv Raw Tick-Delta CVD & OB Absorption',
                'Live DXY & US10Y Treasury Yield Lead-Lag',
                'Live Hyperliquid BTC Funding / OI / L2 Orderbook',
                'Live TradingView + ForexFactory Economic Surprise Engine',
                'Research Lab H2 Spread-to-Stop Cost Cap (≤14%)',
            ],
            brain: {
                generation: s.brain.generation,
                brainScore: s.brain.brainScore,
                activeRules: s.brain.activeRulesCount,
                joelDnaRules: s.brain.rules.filter((r) => r.source === 'JOEL_LEDGER_DNA').length,
                researchInsights: s.brain.researchInsights?.length ?? 0,
                activeLocks: s.brain.directionalLocks.length,
                persistedOnDisk: s.brain.persistedOnDisk,
            },
            feeds: {
                derivLiveSymbols: s.liveSymbols,
                dxyLive: Boolean(s.macroIntel?.dxy.live),
                us10yLive: Boolean(s.macroIntel?.us10y.live),
                btcOrderFlowLive: Boolean(s.macroIntel?.btcOrderFlow.live),
                btcOrderFlowSource: s.macroIntel?.btcOrderFlow.source ?? 'OFFLINE',
                newsSources: s.newsShield.liveSources ?? [],
                geminiModel: s.portfolio.geminiActiveModel ?? 'QUANT_ENGINE',
            },
            externalTools: s.externalTools,
            geminiAudit: s.externalTools?.geminiAudit ?? null,
        });
    });
    app.post('/api/autopilot/config', (req, res) => {
        const { autopilotAllSymbols, enabledSymbols, toggleSymbol } = req.body;
        coordinator.setAutopilotConfig({ autopilotAllSymbols, enabledSymbols, toggleSymbol });
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/autopilot/sweep', async (req, res) => {
        const { allowAutoExecute, forceLlm } = req.body;
        const decisions = await coordinator.sweepAllSymbols(allowAutoExecute !== false, forceLlm !== false);
        res.json({ decisions, snapshot: coordinator.getSnapshot() });
    });
    app.post('/api/copilot/approve', async (req, res) => {
        const { decisionId } = (req.body || {});
        const ok = await coordinator.approvePendingCoPilot(decisionId);
        res.json({ ok, snapshot: coordinator.getSnapshot() });
    });
    app.post('/api/copilot/reject', (req, res) => {
        const { decisionId } = (req.body || {});
        coordinator.rejectPendingCoPilot(decisionId);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/feed', (req, res) => {
        const { source, derivAppId, derivToken } = req.body;
        coordinator.setFeedSource(source, derivAppId, derivToken);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/settings/integrations', async (req, res) => {
        const { geminiApiKey, geminiModel, derivAppId, derivToken, twelveDataApiKey, polygonApiKey, coinglassApiKey, telegramBotToken, telegramChatId, } = req.body;
        await coordinator.configureIntegrations({
            geminiApiKey,
            geminiModel,
            derivAppId,
            derivToken,
            twelveDataApiKey,
            polygonApiKey,
            coinglassApiKey,
            telegramBotToken,
            telegramChatId,
        });
        res.json(coordinator.getSnapshot());
    });
    // --- APEX CORTEX Persistent Second Brain API ---
    app.post('/api/brain/rules', (req, res) => {
        const { title, rule, scope } = req.body;
        if (!rule || !rule.trim())
            return res.status(400).json({ error: 'rule text required' });
        coordinator.addBrainRule({ title: title || 'Custom Trading Rule', rule, scope });
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/brain/rules/:id/toggle', (req, res) => {
        coordinator.toggleBrainRule(req.params.id);
        res.json(coordinator.getSnapshot());
    });
    app.delete('/api/brain/rules/:id', (req, res) => {
        coordinator.deleteBrainRule(req.params.id);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/brain/ask', async (req, res) => {
        const { question } = req.body;
        if (!question || !question.trim())
            return res.status(400).json({ error: 'question required' });
        const reply = await coordinator.askSecondBrain(question);
        res.json({ reply, snapshot: coordinator.getSnapshot() });
    });
    app.post('/api/brain/optimize', (_req, res) => {
        coordinator.runAutoOptimizeIfEnabled(true);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/brain/locks/:id/unlock', (req, res) => {
        coordinator.unlockDirectionalLock(req.params.id);
        res.json(coordinator.getSnapshot());
    });
    app.post('/api/backtest', async (req, res) => {
        const { scenarioId, riskConfig } = req.body;
        const report = await runScenarioBacktest(scenarioId || 'xau-bos-ob-continuation', riskConfig);
        res.json(report);
    });
    // External PROTrader webhook adapter — accepts live signal payloads from app.protraderacademy.company
    app.post('/api/bridge/protrader-evaluate', async (req, res) => {
        const { symbol } = req.body;
        if (symbol)
            coordinator.selectSymbol(symbol);
        const decision = await coordinator.evaluateDeskOnCurrentState(false, true);
        res.json({
            source: 'PROTrader-APEX-Bridge',
            verdict: decision.verdict,
            confidence: decision.confidence,
            firewallApproved: decision.firewallResult?.approved ?? false,
            blockedBy: decision.firewallResult?.blockedBy ?? [],
            plan: decision.plan,
            summary: decision.summary,
        });
    });
    // Serve built frontend when available
    const clientDist = path.resolve(__dirname, '../../client/dist');
    if (fs.existsSync(clientDist)) {
        app.use(express.static(clientDist, { dotfiles: 'allow' }));
        app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
            res.sendFile('index.html', { root: clientDist, dotfiles: 'allow' });
        });
    }
    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: '/ws' });
    const aliveClients = new WeakMap();
    wss.on('connection', (ws) => {
        aliveClients.set(ws, true);
        ws.on('pong', () => {
            aliveClients.set(ws, true);
        });
        ws.send(JSON.stringify({ type: 'snapshot', data: coordinator.getSnapshot() }));
    });
    // 30s WebSocket heartbeat reaper (#6 Finding #7): terminate dead/half-open clients cleanly overnight
    const wsHeartbeat = setInterval(() => {
        for (const client of wss.clients) {
            if (aliveClients.get(client) === false) {
                client.terminate();
                continue;
            }
            aliveClients.set(client, false);
            try {
                client.ping();
            }
            catch {
                client.terminate();
            }
        }
    }, 30_000);
    wsHeartbeat.unref?.();
    // CRITICAL (#6 Finding #7): Skip getSnapshot() & JSON serialization completely when wss.clients.size === 0,
    // and drop slow backpressured clients (bufferedAmount > 2MB) so overnight Render RAM stays flat!
    coordinator.on('update', () => {
        if (wss.clients.size === 0)
            return;
        const snap = coordinator.getSnapshot();
        const payload = JSON.stringify({ type: 'snapshot', data: snap });
        for (const client of wss.clients) {
            if (client.readyState !== WebSocket.OPEN)
                continue;
            if (client.bufferedAmount > 2_000_000) {
                client.terminate();
                continue;
            }
            client.send(payload);
        }
    });
    server.listen(PORT, '127.0.0.1', () => {
        console.log(`🚀 PROTrader APEX Engine online at http://127.0.0.1:${PORT}`);
        if (coordinator.getSnapshot().portfolio.geminiEnabled) {
            void coordinator.evaluateDeskOnCurrentState(false, true);
        }
    });
    const gracefulShutdown = (signal) => {
        console.log(`[APEX] Received ${signal} — flushing state to disk...`);
        try {
            coordinator.flushPersistenceNow();
        }
        catch (err) {
            console.error('[APEX] Shutdown flush failed:', err);
        }
        try {
            wss.close();
            server.close(() => process.exit(0));
        }
        catch {
            process.exit(0);
        }
        setTimeout(() => process.exit(0), 2000).unref?.();
    };
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}
process.on('uncaughtException', (err) => {
    console.error('[APEX] Uncaught exception:', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[APEX] Unhandled rejection:', reason);
});
bootstrap().catch((err) => {
    console.error('Failed to start PROTrader APEX:', err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map