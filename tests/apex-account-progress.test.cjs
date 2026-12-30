/* Account-locked execution, restart persistence, per-account journal isolation, cTrader close reconciliation & UI hygiene. */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerHooks } = require('node:module');

const STUB = {
  ws: 'export class WebSocket{static OPEN=1;on(){}send(){}close(){}removeAllListeners(){}} export default WebSocket; export class WebSocketServer{}',
  '@google/genai': 'export class GoogleGenAI{} export const Type={}',
};
registerHooks({
  resolve(s, c, n) {
    return STUB[s] ? { url: 'data:text/javascript,' + encodeURIComponent(STUB[s]), shortCircuit: true } : n(s, c);
  },
});

const at = (f) => import(pathToFileURL(path.join(__dirname, '..', 'apex', f)).href);

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-acct-'));
  process.env.APEX_DATA_DIR = tmpDir;
  process.env.PROTRADER_ECON_CALENDAR = path.join(__dirname, '..', 'econ_calendar.json');
  delete process.env.GEMINI_API_KEY;

  const { install } = await at('fixes/index.mjs');
  const rep = await install();
  assert.deepStrictEqual(rep.off, [], 'no fix may be off');
  assert.strictEqual(rep.on.length, 10, 'all 10 fixes must be installed');

  const { ApexCoordinator } = await at('server/dist/engine/apexCoordinator.js');

  // 1. Account Lock + Restart Persistence + Strict Per-Account Isolation
  {
    const dir = path.join(tmpDir, 'restart-case');
    fs.mkdirSync(dir, { recursive: true });
    process.env.APEX_DATA_DIR = dir;

    const c1 = new ApexCoordinator();
    c1.stopReplay();
    c1.brain.storagePath = path.join(dir, 'apex-brain.json');
    c1.brain.persistToDisk = true;
    c1.execution.__brain = c1.brain;
    c1.broadcastUpdate = c1.scheduleBroadcast = () => {};

    // Select paper-prop-50k inside APEX — this locks APEX to it!
    assert.strictEqual(c1.selectManagedAccount('paper-prop-50k'), true);
    assert.strictEqual(c1.execution.getActiveAccount().id, 'paper-prop-50k');

    // ProTrader chart opening on Paper Primary must NOT switch APEX away from paper-prop-50k
    c1.syncAccountFromProTrader({ kind: 'paper', label: 'Paper Primary', balance: 10000 });
    assert.strictEqual(c1.execution.getActiveAccount().id, 'paper-prop-50k', 'account lock must survive syncFromProTrader');

    // Add a winning trade (+250) and a losing trade (-100) directly via journal & update balance
    const nowSec = Math.floor(Date.now() / 1000);
    c1.journal.addEntry({
      id: 'jrn-prop-win-1',
      timestamp: nowSec - 600,
      closedAt: nowSec - 300,
      symbol: 'XAU/USD',
      action: 'EXECUTED',
      direction: 'BUY',
      setupName: 'BOS Pullback',
      session: 'LDN',
      ariaScore: 85,
      oracleAgreed: true,
      sentinelRegime: 'PULLBACK_IN_TREND',
      entryPrice: 3600,
      exitPrice: 3625,
      stopLoss: 3590,
      takeProfit: 3625,
      pnlDollars: 250,
      rMultiple: 2.5,
      mae: -0.2,
      mfe: 2.6,
      outcome: 'WIN',
      notes: 'Prop win',
      lessons: [],
    });
    c1.journal.addEntry({
      id: 'jrn-prop-loss-1',
      timestamp: nowSec - 200,
      closedAt: nowSec - 100,
      symbol: 'EUR/USD',
      action: 'EXECUTED',
      direction: 'SELL',
      setupName: 'OB Retest',
      session: 'NY',
      ariaScore: 75,
      oracleAgreed: true,
      sentinelRegime: 'PULLBACK_IN_TREND',
      entryPrice: 1.09,
      exitPrice: 1.091,
      stopLoss: 1.091,
      takeProfit: 1.088,
      pnlDollars: -100,
      rMultiple: -1.0,
      mae: -1.0,
      mfe: 0.3,
      outcome: 'LOSS',
      notes: 'Prop loss',
      lessons: [],
    });
    c1.execution.portfolio.balance = 50150;
    c1.execution.syncDailyStatsFromJournal();
    c1.persistRuntimeState();

    const stateFile = path.join(dir, 'apex-accounts-state.json');
    assert.ok(fs.existsSync(stateFile), 'apex-accounts-state.json must be written on persist');

    // Simulate Render restart: brand-new ApexCoordinator pointed at the same dir
    const c2 = new ApexCoordinator();
    c2.stopReplay();
    c2.brain.storagePath = path.join(dir, 'apex-brain.json');
    c2.brain.persistToDisk = true;
    c2.execution.__brain = c2.brain;
    c2.execution.__accountsStateLoaded = false;
    c2.broadcastUpdate = c2.scheduleBroadcast = () => {};
    c2.execution.hydrateState({});

    const snap2 = c2.getSnapshot();
    assert.strictEqual(snap2.portfolio.activeAccountId, 'paper-prop-50k', 'active account must persist across restart');
    assert.strictEqual(snap2.portfolio.balance, 50150);
    assert.strictEqual(snap2.progressReport.startingBalance, 50000);
    assert.strictEqual(snap2.progressReport.netPnlDollars, 150);
    assert.strictEqual(snap2.progressReport.totalTrades, 2);
    assert.strictEqual(snap2.progressReport.wins, 1);
    assert.strictEqual(snap2.progressReport.losses, 1);
    assert.strictEqual(snap2.progressReport.winRate, 50);
    assert.strictEqual(snap2.progressReport.todayPnl, 150);
    assert.strictEqual(snap2.progressReport.todayTrades, 2);
    assert.strictEqual(snap2.progressReport.locked, true);

    // Switching to paper-primary must show 0 trades (no cross-account leakage!)
    c2.selectManagedAccount('paper-primary');
    const snapPaper = c2.getSnapshot();
    assert.strictEqual(snapPaper.journal.length, 0, 'paper-prop-50k trades must never leak into paper-primary');
    assert.strictEqual(snapPaper.progressReport.totalTrades, 0);
    assert.strictEqual(snapPaper.progressReport.todayPnl, 0);
  }

  // 2. cTrader close reconciliation uses exact broker closed deal P&L + dedups imported history
  {
    const dir = path.join(tmpDir, 'ctrader-case');
    fs.mkdirSync(dir, { recursive: true });
    process.env.APEX_DATA_DIR = dir;

    const c = new ApexCoordinator();
    c.stopReplay();
    c.brain.storagePath = path.join(dir, 'apex-brain.json');
    c.brain.persistToDisk = true;
    c.execution.__brain = c.brain;
    c.broadcastUpdate = c.scheduleBroadcast = () => {};

    c.linkCtraderAccount({
      ctraderAccountId: '445566',
      accountNumber: '123456',
      brokerName: 'Spotware Demo',
      currency: 'USD',
      live: false,
      maxLots: 1,
      executionMode: 'AUTOPILOT',
      balance: 10000,
      equity: 10000,
      positions: [
        { id: '999', symbol: 'XAUUSD', side: 'buy', lots: 0.1, entry: 4000, sl: 3990, tp: 4025, pnl: 40 },
      ],
    });
    assert.strictEqual(c.execution.getActiveAccount().id, 'ctrader-demo');
    assert.strictEqual(c.execution.getPositions().length, 1);

    // Opening ProTrader on Paper must NOT switch away from armed cTrader Demo!
    c.syncAccountFromProTrader({ kind: 'paper', label: 'Paper Primary', balance: 9999 });
    assert.strictEqual(c.execution.getActiveAccount().id, 'ctrader-demo');

    const closedAtSec = Math.floor(Date.now() / 1000);
    const closedDeals = [
      {
        dealId: 'D-999',
        positionId: '999',
        symbol: 'XAUUSD',
        appSymbol: 'XAU/USD',
        side: 'BUY',
        lots: 0.1,
        entryPrice: 4000,
        exitPrice: 4018.54,
        pnl: 185.4,
        closedAt: closedAtSec,
        fromApp: true,
      },
      {
        dealId: 'D-777',
        positionId: '777',
        symbol: 'EURUSD',
        appSymbol: 'EUR/USD',
        side: 'SELL',
        lots: 0.2,
        entryPrice: 1.09,
        exitPrice: 1.092,
        pnl: -40.0,
        closedAt: closedAtSec - 86400,
        fromApp: false,
      },
    ];

    const closed = c.execution.reconcileBrokerState({
      balance: 10185.4,
      equity: 10185.4,
      live: false,
      positions: [],
      closedDeals,
    });
    assert.strictEqual(closed.length, 1);
    assert.strictEqual(closed[0].pnlDollars, 185.4, 'must record exact cTrader realized PnL instead of stale unrealizedPnl (40)');
    assert.strictEqual(closed[0].exitPrice, 4018.54);
    assert.strictEqual(closed[0].outcome, 'WIN');

    // Re-running reconcile with the same closedDeals must NOT duplicate entries!
    c.execution.reconcileBrokerState({
      balance: 10185.4,
      equity: 10185.4,
      live: false,
      positions: [],
      closedDeals,
    });

    const snap = c.getSnapshot();
    assert.strictEqual(snap.progressReport.totalTrades, 2, 'must contain pos 999 + historical 777 with no duplicates');
    assert.strictEqual(snap.progressReport.wins, 1);
    assert.strictEqual(snap.progressReport.losses, 1);
    assert.strictEqual(snap.progressReport.todayPnl, 185.4, 'todayPnl must reflect only today closed deal');
    assert.strictEqual(snap.progressReport.todayTrades, 1, 'todayTrades must reflect only today closed deal');
    assert.strictEqual(snap.progressReport.netPnlDollars, 185.4);
  }

  // 3. Regression: paper-primary open positions & balance MUST survive Render restart (no selectAccount self-clobber!)
  {
    const dir = path.join(tmpDir, 'paper-primary-restart');
    fs.mkdirSync(dir, { recursive: true });
    process.env.APEX_DATA_DIR = dir;

    const c1 = new ApexCoordinator();
    c1.stopReplay();
    c1.brain.storagePath = path.join(dir, 'apex-brain.json');
    c1.brain.persistToDisk = true;
    c1.execution.__brain = c1.brain;
    c1.broadcastUpdate = c1.scheduleBroadcast = () => {};

    assert.strictEqual(c1.execution.getActiveAccount().id, 'paper-primary');
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [sym, entry, sl, tp1, tp2] of [
      ['XAU/USD', 3600, 3550, 3680, 3720],
      ['XAG/USD', 42, 40.5, 45, 46.5],
      ['US100', 21000, 20600, 21600, 22000],
    ]) {
      c1.execution.executeApprovedPlan({
        plan: {
          symbol: sym,
          direction: 'BUY',
          setupName: 'Quant Core IBS Mean Reversion',
          strategyEngine: 'QUANT_IBS',
          entryPrice: entry,
          stopLoss: sl,
          takeProfit1: tp1,
          takeProfit2: tp2,
          lotSize: 0.01,
          riskDollars: 50,
          entryType: 'MARKET',
        },
        decision: { id: `dec-${sym}` },
        ariaScore: 90,
        session: 'NY',
        oracleAgreed: true,
        candleTime: nowSec,
      });
    }
    c1.execution.portfolio.balance = 9500;
    c1.persistRuntimeState();

    // Simulate full Render restart: brand-new ApexCoordinator with default empty paper-primary!
    const c2 = new ApexCoordinator();
    c2.stopReplay();
    c2.brain.storagePath = path.join(dir, 'apex-brain.json');
    c2.brain.persistToDisk = true;
    c2.execution.__brain = c2.brain;
    c2.execution.__accountsStateLoaded = false;
    c2.broadcastUpdate = c2.scheduleBroadcast = () => {};
    c2.execution.hydrateState({});

    assert.strictEqual(c2.execution.getActiveAccount().id, 'paper-primary');
    assert.deepStrictEqual(
      c2.execution.getPositions().map((p) => p.symbol),
      ['XAU/USD', 'XAG/USD', 'US100'],
      'all 3 open paper-primary positions must survive restart without selectAccount self-clobber'
    );
    assert.strictEqual(c2.execution.getPortfolio().balance, 9500, 'paper-primary balance must survive restart');
    assert.strictEqual(c2.getPaperSyncPayload().openPositions.length, 3, 'paper-sync must still expose all 3 open positions');

    // Regression 4: switching to paper-prop-50k and restarting must NOT wipe paper-primary positions or apex-brain.json!
    assert.strictEqual(c2.selectManagedAccount('paper-prop-50k'), true);
    c2.persistRuntimeState();

    const brainJson = JSON.parse(fs.readFileSync(path.join(dir, 'apex-brain.json'), 'utf8'));
    assert.strictEqual(brainJson.openPositions.length, 3, 'apex-brain.json must keep paper-primary openPositions even when another account is selected');

    const c3 = new ApexCoordinator();
    c3.stopReplay();
    c3.brain.storagePath = path.join(dir, 'apex-brain.json');
    c3.brain.persistToDisk = true;
    c3.execution.__brain = c3.brain;
    c3.execution.__accountsStateLoaded = false;
    c3.broadcastUpdate = c3.scheduleBroadcast = () => {};
    c3.execution.hydrateState({});

    assert.strictEqual(c3.execution.getActiveAccount().id, 'paper-prop-50k');
    assert.strictEqual(c3.getPaperSyncPayload().openPositions.length, 3, 'paper-primary must keep all 3 positions while locked on paper-prop-50k');
    assert.strictEqual(c3.selectManagedAccount('paper-primary'), true);
    assert.deepStrictEqual(
      c3.execution.getPositions().map((p) => p.symbol),
      ['XAU/USD', 'XAG/USD', 'US100']
    );
    assert.strictEqual(c3.execution.getPortfolio().balance, 9500);
  }

  // 5. Static UI hygiene: zero inline onclick in apex-report-v1.js
  {
    const js = fs.readFileSync(path.join(__dirname, '..', 'static', 'apex-report-v1.js'), 'utf8');
    assert.strictEqual(/onclick\s*=/i.test(js), false, 'apex-report-v1.js must have zero inline onclick attributes');
    assert.strictEqual(/innerHTML\s*=/.test(js), false, 'apex-report-v1.js should build DOM safely without innerHTML');
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('apex account progress: ok');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
