/* The repairs that are put on APEX when it starts (apex/fixes), against the build in this repository. The packages the build imports are replaced by empty ones, so nothing is installed and nothing
   connects. If a new APEX build breaks a repair, this says which. */
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), {pathToFileURL} = require('node:url'), {registerHooks} = require('node:module');
const STUB = {'ws': 'export class WebSocket{static OPEN=1;on(){}send(){}close(){}removeAllListeners(){}} export default WebSocket; export class WebSocketServer{}', '@google/genai': 'export class GoogleGenAI{} export const Type={}'};
registerHooks({resolve(s, c, n) { return STUB[s] ? {url: 'data:text/javascript,' + encodeURIComponent(STUB[s]), shortCircuit: true} : n(s, c); }});
const at = f => import(pathToFileURL(path.join(__dirname, '..', 'apex', f)).href), tick = () => new Promise(r => setImmediate(r));

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'apexfix-')); process.env.APEX_DATA_DIR = home; delete process.env.GEMINI_API_KEY;
  process.env.PROTRADER_ECON_CALENDAR = path.join(__dirname, '..', 'econ_calendar.json');
  const {install} = await at('fixes/index.mjs'), report = await install();
  assert.deepStrictEqual(report.off, [], 'every repair must be on for this build');
  assert.deepStrictEqual(report.on, ['prices', 'limits', 'spread', 'day', 'examples', 'news', 'markets', 'account_lock', 'account_state', 'account_journal']);
  assert.strictEqual((await install()).on.length, 10, 'putting them on twice changes nothing');
  const {ExecutionEngine} = await at('server/dist/engine/executionEngine.js'), {JournalLearner} = await at('server/dist/engine/journalLearner.js'), {ApexCoordinator} = await at('server/dist/engine/apexCoordinator.js'), {MacroNewsShield} = await at('server/dist/engine/newsShield.js');

  const engine = () => { const j = new JournalLearner(true), x = new ExecutionEngine(j); x.setFeedStatus('DERIV_LIVE', true, false, '', 5); return {j, x}; };
  const plan = (o = {}) => ({symbol: 'XAU/USD', direction: 'BUY', setupName: 'Test', entryPrice: 4000, stopLoss: 3990, takeProfit1: 4014, takeProfit2: 4024, lotSize: 0.1, riskDollars: 100, ...o});
  const enter = (x, p = plan()) => x.executeApprovedPlan({plan: p, decision: {id: 'd'}, ariaScore: 80, session: 'LDN', oracleAgreed: true, candleTime: 900});
  const candle = (close, o = {}) => ({time: 900, open: 4000, high: Math.max(4000, close), low: Math.min(4000, close), close, volume: 1, isClosed: false, ...o});
  const limit = (x, p) => x.placeLimitOrder({plan: plan({entryType: 'LIMIT', ...p}), decision: {id: 'd1'}, ariaScore: 80, session: 'LDN', oracleAgreed: true, candleTime: 900});

  { // 1 the candle a trade opens in had already been far above and below: none of that is this trade's
    const {x, j} = engine(); x.processMarketCandle('XAU/USD', candle(4000, {high: 4030, low: 3980})); enter(x);
    x.processMarketCandle('XAU/USD', candle(4001, {high: 4030, low: 3980}), 8);
    const p = x.getPositions()[0]; assert.ok(p, 'still open'); assert.strictEqual(p.tp1Hit, false); assert.ok(p.mfe < 0.2 && p.stopLoss === 3990);
    x.processMarketCandle('XAU/USD', candle(3989, {high: 4030, low: 3980}), 8);
    assert.strictEqual(x.getPositions().length, 0); assert.strictEqual(j.getEntries()[0].outcome, 'LOSS');
    // 3 it paid the spread: 0.22 on a 10 point stop
    assert.ok(Math.abs(j.getEntries()[0].rMultiple + 1.02) < 0.011, 'loss with the spread: ' + j.getEntries()[0].rMultiple);
  }
  { // a stop jumped over while the feed was away fills where the market is
    const {x, j} = engine(); x.processMarketCandle('XAU/USD', candle(4000)); enter(x); const now = Date.now; Date.now = () => now() + 3600e3;
    try { x.processMarketCandle('XAU/USD', candle(3970), 8); } finally { Date.now = now; }
    assert.strictEqual(j.getEntries()[0].exitPrice, 3970);
  }
  { // replay hands over whole candles, and stays as it was built
    const {x} = engine(); x.setFeedStatus('REPLAY', false, false, '', 0); enter(x); x.processMarketCandle('XAU/USD', candle(4001, {low: 3980}), 8); assert.strictEqual(x.getPositions().length, 0);
  }
  { // 2 a practice limit order: not on an old price, not at the exact price, then at its own price
    const {x} = engine(); x.processMarketCandle('XAU/USD', candle(4010, {low: 3994})); limit(x, {entryPrice: 3995, stopLoss: 3985, takeProfit1: 4009, takeProfit2: 4019});
    x.processMarketCandle('XAU/USD', candle(4009, {low: 3994}), 8); assert.strictEqual(x.getPositions().length, 0, 'the candle had been there before the order');
    x.processMarketCandle('XAU/USD', candle(3994.9), 8); assert.strictEqual(x.getPositions().length, 0, 'a buy fills at the ask');
    x.processMarketCandle('XAU/USD', candle(3994), 8); const p = x.getPositions()[0]; assert.strictEqual(p.entryPrice, 3995); assert.strictEqual(p.tp1Hit, false); assert.ok(p.mfe <= 0, 'the way down is not profit'); assert.match(p.setupName, /Limit Fill/);
    const b = engine(); b.x.processMarketCandle('XAU/USD', candle(4010)); limit(b.x, {entryPrice: 3995, stopLoss: 3985}); b.x.processMarketCandle('XAU/USD', candle(3980), 8);
    assert.strictEqual(b.x.getPositions().length, 0); assert.strictEqual(b.j.getEntries()[0].outcome, 'LOSS', 'straight through the stop is a loss, not a missed trade');
  }
  { // it runs out after its 8 candles
    const {x} = engine(); limit(x, {entryPrice: 3900}); for (let i = 0; i < 8; i++) x.processMarketCandle('XAU/USD', candle(4000 + i), 8, undefined, true); assert.strictEqual(x.getPendingOrders().length, 0);
  }
  const apex = () => { const c = new ApexCoordinator(); c.stopReplay(); c.feedSource = 'DERIV_LIVE'; c.execution.setFeedStatus('DERIV_LIVE', true, false, '', 5); c.said = []; c.pushActivity = (s, k, h, d) => c.said.push([s, k, h, d]); c.persistRuntimeState = c.broadcastUpdate = c.scheduleBroadcast = () => {}; return c; };
  const linked = () => { const c = apex(); c.sent = []; c.answer = o => ({filled: true, brokerPositionId: 'B' + c.sent.length, entryPrice: o.sl + 10, stopLoss: o.sl, takeProfit: o.tp, lots: o.lots, live: false}); c.ctrader.placeOrder = async o => { c.sent.push(o); return c.answer(o); };
    c.execution.linkCtraderAccount({ctraderAccountId: '1', accountNumber: '1', brokerName: 'T', currency: 'USD', live: false, maxLots: 1, executionMode: 'AUTOPILOT', balance: 10000, equity: 10000, positions: []}); return c; };
  { // 2 on a broker account the limit order is sent once, when price gets there
    const c = linked(), x = c.execution; x.processMarketCandle('XAU/USD', candle(4010, {low: 3990})); limit(x, {entryPrice: 3995, stopLoss: 3985});
    x.processMarketCandle('XAU/USD', candle(4008, {low: 3990}), 8); await c.flushBrokerSyncActions(); assert.strictEqual(c.sent.length, 0);
    x.processMarketCandle('XAU/USD', candle(3994.5), 8); assert.strictEqual(x.getPositions().length, 0, 'no trade that the broker does not have');
    await Promise.all([c.flushBrokerSyncActions(), c.flushBrokerSyncActions()]); assert.strictEqual(c.sent.length, 1); assert.strictEqual(c.sent[0].sl, 3985);
    assert.strictEqual(x.getPositions()[0].brokerPositionId, 'B1'); assert.strictEqual(x.getPositions()[0].entryPrice, 3995, 'the broker\'s price, with no spread added'); assert.strictEqual(x.getPendingOrders().length, 0);
  }
  { // refused or no answer: it is not sent again
    const c = linked(), x = c.execution; c.answer = () => ({filled: false, reason: 'no answer'}); x.processMarketCandle('XAU/USD', candle(4010)); limit(x, {entryPrice: 3995, stopLoss: 3985});
    for (const v of [3994, 4000, 3993, 4001, 3992]) { x.processMarketCandle('XAU/USD', candle(v), 8); await c.flushBrokerSyncActions(); } assert.strictEqual(c.sent.length, 1); assert.strictEqual(x.getPositions().length, 0);
  }
  { // already past the stop, or the kill switch on: nothing is sent
    const c = linked(), x = c.execution; x.processMarketCandle('XAU/USD', candle(4010)); limit(x, {entryPrice: 3995, stopLoss: 3985}); x.processMarketCandle('XAU/USD', candle(3980), 8); await c.flushBrokerSyncActions(); assert.strictEqual(c.sent.length, 0);
    limit(x, {entryPrice: 3975, stopLoss: 3965}); x.setKillSwitch(true, 'by hand'); x.processMarketCandle('XAU/USD', candle(3974), 8); await c.flushBrokerSyncActions(); assert.strictEqual(c.sent.length, 0);
  }
  { // two orders in one market at the same moment: one goes out
    const c = linked(), go = () => c.dispatchPlanExecution({plan: plan(), decision: {id: 'x'}, ariaScore: 80, session: 'LDN', oracleAgreed: true, candleTime: 900, sourceLabel: 'T', playbookLabel: 'T'});
    assert.deepStrictEqual((await Promise.all([go(), go()])).sort(), [false, true]); assert.strictEqual(await go(), false); assert.strictEqual(c.sent.length, 1);
  }
  { // 7 no trade is set up in a market the broker account cannot trade
    const c = linked(), auto = {}; c.execution.updateRiskConfig({ quantCoreMode: false }); c.desk.conveneDesk = async () => ({id: 'z', verdict: 'SET_LIMIT', plan: plan({symbol: 'R_75', entryType: 'LIMIT'}), firewallResult: {approved: true}, confidence: 80, poweredBy: 'QUANT'});
    await tick(); for (const s of ['R_75', 'XAU/USD']) c.liveCandlesBySymbol.set(s, c.getActiveCandles(s));      // both markets are open: APEX itself skips a closed one since its 25 Dec build
    c.activeEvaluations.clear(); await c.evaluateSymbolDesk('R_75', true, false, true); assert.strictEqual(c.execution.getPendingOrders().length, 0);
    c.activeEvaluations.clear(); await c.evaluateSymbolDesk('XAU/USD', true, false, true); assert.strictEqual(c.execution.getPendingOrders().length, 1); void auto;
  }
  { // 4 the daily stop ends with the day; a switch pressed by hand does not
    const {x} = engine(), day = 86400e3, t = Date.now(); x.ensureUtcDayFresh(t); x.portfolio.todayPnl = -1e5; x.recomputePortfolio(); assert.strictEqual(x.getPortfolio().killSwitchEngaged, true); x.ensureUtcDayFresh(t); assert.strictEqual(x.getPortfolio().killSwitchEngaged, true, 'not the same day');
    x.ensureUtcDayFresh(t + day); assert.strictEqual(x.getPortfolio().killSwitchEngaged, false); x.setKillSwitch(true, 'Manual'); x.ensureUtcDayFresh(t + 2 * day); assert.strictEqual(x.getPortfolio().killSwitchEngaged, true);
  }
  { // 5 no example trades
    const j = new JournalLearner(true); assert.strictEqual(j.computeAnalytics().totalTrades ?? 0, 0); assert.strictEqual(j.getEntries().length, 0);
    j.hydrate([{id: 'jrn-seed-01', action: 'EXECUTED', outcome: 'WIN'}, {id: 'jrn-9', action: 'EXECUTED', outcome: 'LOSS', rMultiple: -1}]); assert.deepStrictEqual(j.getEntries().map(e => e.id), ['jrn-9']);
  }
  { // 6 real events only, read again each day
    const now = Date.now, cal = JSON.parse(fs.readFileSync(process.env.PROTRADER_ECON_CALENDAR)).events, cpi = cal.filter(e => e.series === 'us-cpi')[2]; assert.ok(cpi);
    try { Date.now = () => (cpi.t - 3 * 86400) * 1000; const n = new MacroNewsShield(); assert.ok(n.events.length && n.events.every(e => e.id.startsWith('pt-')), 'no made-up hours'); assert.strictEqual(n.evaluateForSymbol('XAU/USD').blackoutActive, false);
      Date.now = () => (cpi.t - 600) * 1000; assert.strictEqual(n.evaluateForSymbol('XAU/USD').blackoutActive, true); Date.now = () => (cpi.t + 3600) * 1000; assert.strictEqual(n.evaluateForSymbol('XAU/USD').blackoutActive, false); } finally { Date.now = now; }
  }
  fs.rmSync(home, {recursive: true, force: true}); console.log('apex repairs: ok'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
