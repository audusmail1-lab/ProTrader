'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'protrader_mobile.html'), 'utf8');
const landing = fs.readFileSync(path.join(ROOT, 'landing.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'static/sw.js'), 'utf8');

function section(a, b) {
  const i = html.indexOf(a);
  const j = html.indexOf(b, i);
  assert.ok(i >= 0 && j > i, `missing anchor: ${a} -> ${b}`);
  return html.slice(i, j);
}

test('Build tags, scripts, sw.js cache, and landing.html copy are synced to v194-paper-leverage-margin', () => {
  assert.match(html, /const SHELL_BUILD = 'v194-paper-leverage-margin';/);
  assert.match(sw, /const CACHE_VERSION = 'protrader-shell-v194-paper-leverage-margin';/);
  for (const asset of [
    '/static/candle-store.js?v=v100-20261214',
    '/static/alert-engine.js?v=v124-20261216',
    '/static/decision-dna.js?v=v191-20261230',
    '/static/stand-aside-core.js?v=v190-20261230',
    '/static/stand-aside-patterns.js?v=v191-20261230',
    '/static/stand-aside-v1.js?v=v192-20261230',
    '/static/stand-aside-exercise.js?v=v192-20261230',
    '/static/support-privacy.js?v=v136-20261223',
    '/static/oracle-evidence.js?v=v84-20261209',
    '/static/oracle-analyst.js?v=v84-20261209',
    '/static/ctrader-trade.js?v=v186-20261229',
    '/static/journal-pro-v1.css?v=v136-20261223',
    '/static/journal-pro-v1.js?v=v186-20261229',
    '/static/journal-v3.js?v=v192-20261230',
    '/static/events-v1.js?v=v155-20261225',
    '/static/paper-sync.js?v=v188-20261229',
    '/static/day-core.js?v=v137-20261223',
    '/static/plan-watch.js?v=v186-20261229',
    '/static/plan-score.js?v=v186-20261229',
    '/static/plan-watch-v1.js?v=v186-20261229',
    '/static/plan-story.js?v=v146-20261224',
    '/static/plan-story-v1.js?v=v146-20261224',
    '/static/day-v1.js?v=v189-living-breath',
    '/static/replay-core.js?v=v136-20261223',
    '/static/trade-review-v1.js?v=v147-20261224',
    '/static/trade-review-v1.css?v=v182-quant-icons',
    '/static/day-v1.css?v=v189-living-breath',
    '/static/sessions-v1.js?v=v103-20261215',
    '/static/frvp-poc-v1.js?v=v145-20261224',
    '/static/multichart-v1.js?v=v151-20261225',
    '/static/mobile-parity-v1.css?v=v156-20261225',
    '/static/community-v1.css?v=v157-20261225',
    '/static/community-v1.js?v=v186-20261229',
    '/static/video-studio-v1.css?v=v158-20261225',
    '/static/video-studio-v1.js?v=v158-20261225',
    '/static/patterns-v1.css?v=v110-20261215',
    '/static/patterns-v1.js?v=v136-20261223',
    '/static/prop-mode-v1.css?v=v188-20261229',
    '/static/prop-paper.js?v=v188-20261229',
    '/static/prop-mode-v1.js?v=v188-20261229',
    '/static/pro-indicators-v1.css?v=v133-20261222',
    '/static/pro-indicators-schema.js?v=v133-20261222',
    '/static/pro-indicators-engine.js?v=v133-20261222',
    '/static/pro-indicators-ui.js?v=v136-20261223',
  ]) {
    assert.ok(html.includes(asset), `protrader_mobile.html missing ${asset}`);
    assert.ok(sw.includes(asset), `static/sw.js missing ${asset}`);
  }
  assert.ok(sw.includes('/static/academy-catalog.json'));
  assert.match(landing, /ten-point setup check/);
  assert.doesNotMatch(landing, /nine-point setup check/);
});

test('Task 5.3: acctRoute() accurately labels Paper, MT5 Demo/Real, cTrader Demo, and cTrader Chart Real/Demo', () => {
  const src = section('function acctRoute()', '/* ── Auto-protect');
  const runRoute = globals => {
    const ctx = vm.createContext(globals);
    vm.runInContext(src, ctx);
    return JSON.parse(JSON.stringify(ctx.acctRoute()));
  };
  assert.deepEqual(runRoute({}), { kind: 'paper', paper: true, real: false, label: 'Paper', short: 'PAPER' });
  assert.deepEqual(
    runRoute({ CT_CHART: { mode: 'live' } }),
    { kind: 'ctchart', paper: false, real: true, label: 'cTrader real', short: 'cTrader REAL' }
  );
  assert.deepEqual(
    runRoute({ CT_CHART: { mode: 'demo' } }),
    { kind: 'ctchart', paper: false, real: false, label: 'cTrader demo', short: 'cTrader DEMO' }
  );
  assert.deepEqual(
    runRoute({ CTR: { routing: () => true } }),
    { kind: 'ctr', paper: false, real: false, label: 'cTrader demo', short: 'cTrader DEMO' }
  );
  assert.deepEqual(
    runRoute({ LIVE: { routing: () => true, isReal: () => true } }),
    { kind: 'mt5', paper: false, real: true, label: 'MT5 real', short: 'MT5 REAL' }
  );
  assert.deepEqual(
    runRoute({ LIVE: { routing: () => true, isReal: () => false } }),
    { kind: 'mt5', paper: false, real: false, label: 'MT5 demo', short: 'MT5 DEMO' }
  );
  // Both COPILOT.placePlan and AITOOLS.propose_demo_order check acctRoute().paper (refusing CTR & CT_CHART)
  assert.match(section('async placePlan(o)', 'outcome(r)'), /acctRoute\(\); if \(!r\.paper\)/);
  assert.match(section('async propose_demo_order(', 'async get_sentinel_observation('), /acctRoute\(\); if \(!r\.paper\)/);
  // Chart status banner & quote age updateTs wired
  assert.match(html, /id="chartStatusBanner"/);
  assert.match(section('function updateTimestamp()', '/* ═══'), /formatAgeShort/);
});

test('Task 1.2 & 1.3: Weekend Study Mode allows closed traditional markets while still rejecting 24/7 synthetics', () => {
  const src = section('function ariaValidCandle(', 'function ariaDirection(')
    + '\n' + section('function ariaLiveDataStatus(', 'function ariaHistoryStatus(');
  const ctx = vm.createContext({
    TF_SEC: { '15m': 900, '1h': 3600 },
    PAIR_MAP: {
      frxEURUSD: { market: 'forex' },
      R_75: { market: 'syn' },
    },
    Number, Math, Date, Array, String,
  });
  vm.runInContext(src, ctx);
  const now = 1_800_000_000;
  const oldEnd = Math.floor((now - 36 * 3600) / 3600) * 3600; // 36h ago (weekend)
  const bars = Array.from({ length: 5 }, (_, i) => ({
    time: oldEnd - (4 - i) * 3600, open: 1.1, high: 1.12, low: 1.09, close: 1.11,
  }));
  const fxClosed = ctx.ariaLiveDataStatus(bars, '1h', now, {
    symbol: 'frxEURUSD', timeframe: '1h', source: 'Deriv', observedAt: now, marketClosed: true, needsRefresh: false,
  });
  assert.equal(fxClosed.available, true);
  assert.equal(fxClosed.marketClosed, true);
  assert.match(fxClosed.message, /Weekend Study Mode/);

  // 24/7 synthetic with stale bars is STILL rejected even if marketClosed=true
  const synStale = ctx.ariaLiveDataStatus(bars, '1h', now, {
    symbol: 'R_75', timeframe: '1h', source: 'Deriv', observedAt: now, marketClosed: true, needsRefresh: false,
  });
  assert.equal(synStale.available, false);

  // _loadChartOneShot must NOT call putQuote(..., true) when marketClosed is true
  const oneShot = section('function _loadChartOneShot(', 'subscribeHistory = function');
  assert.match(oneShot, /putQuote\(S\.sym, last\.close, null, 'Deriv', !marketClosed\)/);
  assert.match(html, /d\.error\.code==='MarketIsClosed'&&!_histOneShot/);
  // IndexedDB hydration preserves needsRefresh: true
  assert.match(section('function _hydrateFromCandleStore(', 'function _tryPaintCachedChart('), /needsRefresh: true/);
  // openPosition captures tp0 & tf
  assert.match(section('openPosition(order, fill)', 'placePending(order)'), /tp0:.*tf:/s);
});

test('Task 1.6: paperLimits includes floating P&L and OT.ruleCheck enforces dayLoss+openRisk+newRisk and News Week NAS100 short block', () => {
  const src = section('function paperLimits()', 'function openRiskHolders()');
  const ctx = vm.createContext({
    S: { balance: 10000, riskPct: 1, trades: [{ pnl: -150, closeTime: Date.now() }] },
    TR: { positions: [{ side: 'buy', entry: 100, sl: 99, volume: 1, symbol: 'R_50' }], orders: [] },
    otPnl: () => -100,
    otAccount: () => ({ upl: -160 }), // realized -150 + floating -160 = -310 > 3% of 10150 (304.5)
    otMoney: v => '$' + Number(v).toFixed(2),
    paperPositions: t => t,
    Date, Math, Number,
  });
  vm.runInContext(src, ctx);
  const L = ctx.paperLimits();
  assert.equal(L.floatingPnl, -160);
  assert.equal(L.dayLoss, 310);
  assert.match(L.locked || '', /Daily loss limit reached/);
  // ruleCheck enforces News Week NAS100 short block and combined daily cap
  const rc = section('ruleCheck(e, id, v, entry)', 'async runCoachAct(');
  assert.match(rc, /S\.newsWeek && TK\.side === 'sell'/);
  assert.match(rc, /L\.dayLoss \+ L\.openRisk \+ risk > L\.dayCap/);
  assert.match(html, /fetch\('\/api\/risk\/news-week'/);
});

test('Task 2.3: mt5bridge removed from ACCOUNT.DOCS and LIVE never writes raw key to localStorage', () => {
  const acctDocs = section('const ACCOUNT = (() => {', 'function clearSensitiveInMemory');
  assert.doesNotMatch(acctDocs, /mt5bridge:\s*'protrader\.mt5bridge\.v1'/);
  const liveSave = section('  save() {', '  async syncBinding()');
  assert.doesNotMatch(liveSave, /key:\s*this\.key/);
  assert.match(html, /\/api\/account\/mt5-binding/);
  assert.match(html, /_lastSeenAgo\(\)/);
});

test('Tasks 2.2/2.4/2.5/3.4/3.8/4.2/4.3/4.4/5.4/5.5/6.2: Trust, DNA, Oracle-ARIA, Sentinel, Laws, Replay, Academy Catalog wired', () => {
  // Trust mounts
  assert.match(html, /ProTraderTrust\?\.renderSessionsPanel/);
  assert.match(html, /ProTraderTrust\?\.renderPrivacyPanel/);
  assert.match(html, /ProTraderTrust\?\.renderSupportPanel/);
  assert.match(html, /ProTraderTrust\?\.openSupportDrawer/);
  // DNA mounts & typed events
  assert.match(html, /ProTraderDNA\?\.beforeOrder/);
  assert.match(html, /ProTraderDNA\?\.renderDashboard/);
  assert.match(html, /'sl_widen_blocked'/);
  assert.match(html, /'sl_modified'/);
  assert.match(html, /'order_filled'/);
  assert.match(html, /'partial_close'/);
  assert.match(html, /'manual_close'/);
  // Oracle -> ARIA one-way handoff & CTX.oracleContext
  assert.match(html, /onHandoffToAria:ctx=>receiveOracleHandoff/);
  assert.match(html, /protrader:oracle-handoff/);
  assert.match(html, /chart\.oracleContext = oraHandoff/);
  // ARIA qualification gate & structure-anchored stop & dual scenarios
  assert.match(html, /function ariaAnchoredPlan\(/);
  assert.match(html, /data-dual-scenarios="1"/);
  assert.match(html, /Awaiting confirmation/);
  // Sentinel Student default + Research toggle
  assert.match(html, /researchView = false/);
  assert.match(html, /data-sentinel-mode="student"/);
  assert.match(html, /data-sn-act="toggleView"/);
  assert.match(html, /Send to ARIA →/);
  // Law 6 "80%" removed and v7.1 synced
  assert.doesNotMatch(section('const ARIA_LAWS', 'function ariaValidCandle('), /80% of the time/);
  assert.match(section('function renderLaws()', 'const SENT ='), /ARIA v7\.1/);
  // Replay DNA isolation + Replay button in toolbar
  assert.match(section('  dna(opts = {})', '  reviewLast()'), /r\.source !== 'replay'/);
  assert.match(html, /id="wsReplayBtn"/);
  // Academy catalog + CHECK_LESSON_URL wired
  assert.match(html, /const CHECK_LESSON_URL = 'https:\/\/protraderacademy\.company\/classroom#lesson-';/);
  assert.match(html, /\/static\/academy-catalog\.json/);
});

test('Prop Mode v1: DOM anchors, OT/CTR hooks, zero hardcoded colors in JS, and validateTicket/auto-resize logic', () => {
  const propCss = fs.readFileSync(path.join(ROOT, 'static/prop-mode-v1.css'), 'utf8');
  const propJs = fs.readFileSync(path.join(ROOT, 'static/prop-mode-v1.js'), 'utf8');
  const ctrJs = fs.readFileSync(path.join(ROOT, 'static/ctrader-trade.js'), 'utf8');

  // Shell DOM & OT hooks
  assert.match(html, /id="wsGoProp"/);
  assert.match(html, /<section class="prop-hud" id="propHudBar"[^>]*hidden><\/section>/);
  assert.match(html, /<div class="ot-coach ot-prop" id="otProp"[^>]*><\/div>/);
  assert.match(html, /id="acctOptProp"/);
  assert.match(section('validate() {', 'validateCore() {'), /PROP\.validateTicket/);
  assert.match(section('const propw = el(\'otProp\');', 'const jw = el(\'otJournal\');'), /PROP\.renderTicket/);
  assert.match(section('stepRisk(d) {', 'sizeToRisk(quiet) {'), /PROP\.maxRiskPct/);
  assert.match(ctrJs, /rv\.prop/);
  assert.match(ctrJs, /PROP\.refresh/);

  // Theme tokens rule: no hardcoded hex/rgb/rgba literals inside prop-mode-v1.js
  const strippedJs = propJs.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(strippedJs.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/g) || [], []);
  assert.match(propCss, /\[data-theme="light"\]/);
  assert.match(propCss, /\[data-theme="forest"\]/);

  // Execute prop-mode-v1.js in VM to verify pre-trade SL check, auto-resize, and lockout
  const S = { sym: 'frxEURUSD', balance: 100000, riskPct: 1 };
  const TK = { side: 'buy', type: 'market', slOn: false, sl: null, volume: 2.0, auto: true };
  let setLotsCalled = null;
  const ctx = vm.createContext({
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {} },
    S, TK,
    OT: {
      entryRef: () => 1.1000,
      setLots: v => { TK.volume = v; setLotsCalled = v; },
      render() {},
      renderRisk() {},
    },
    otSpec: () => ({ label: 'EUR/USD', dp: 5, pip: 0.0001, lotStep: 0.01, minLot: 0.01, maxLot: 50 }),
    otPipValue: () => 10,
    otPnl: (side, entry, sl, vol) => -Math.abs(entry - sl) / 0.0001 * 10 * vol,
    otAccount: () => ({ equity: 100000, unpriced: 0 }),
    fetch: async () => ({ ok: false, status: 404 }),
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1,
    Intl, Math, Date, Number, Array, Object, JSON,
  });
  ctx.window = ctx;
  vm.runInContext(propJs, ctx);

  // Add an active preview account with tight remaining safety buffer ($250)
  ctx.PROP._state.accounts.push({
    id: 'test-1',
    firm: 'FTMO',
    program: '2-Step Standard',
    phase: 'phase_1',
    is_enabled: true,
    _local: true,
    broker_type: 'ctrader_demo',
    initial_balance: 100000,
    balance: 95800,
    equity: 95800,
    day_start_balance: 100000,
    day_start_equity: 100000,
    safety_buffer_pct: 15, // 5% DL = $5000, safety limit = $4250 -> $4200 used -> $50 buffer? Let's test $4000 used ($250 room)
    daily_loss_used: 4000,
    daily_loss_limit: 5000,
    daily_loss_room: 1000,
    daily_loss_floor: 95000,
    max_loss_used: 4000,
    max_loss_limit: 10000,
    max_loss_room: 6000,
    max_loss_floor: 90000,
    safety_buffer_room: 250,
    connection_state: 'live',
    last_sync_ts: Math.floor(Date.now() / 1000),
    rules_config: { drawdown_model: 'STATIC', reset_timezone: 'Europe/Prague', phases: { phase_1: { daily_loss_pct: 5, max_loss_pct: 10, profit_target_pct: 10 } } },
  });
  ctx.PROP._state.activeId = 'test-1';

  // 1. Missing SL -> BLOCK
  const noSl = ctx.PROP.validateTicket({ sym: 'frxEURUSD', side: 'buy', slOn: false, sl: null, volume: 2.0, riskPct: 1 });
  assert.equal(noSl.block, true);
  assert.equal(noSl.reason_code, 'MISSING_STOP_LOSS');

  // 2. 2.0 lots with 50-pip SL ($1000 * 1.05 = $1050 > $250 room) -> RESIZE_SUGGESTED
  TK.slOn = true; TK.sl = 1.0950;
  const over = ctx.PROP.validateTicket({ sym: 'frxEURUSD', side: 'buy', slOn: true, sl: 1.0950, volume: 2.0, riskPct: 1 });
  assert.equal(over.decision, 'RESIZE_SUGGESTED');
  assert.ok(over.suggested_lots > 0 && over.suggested_lots < 2.0);
  assert.equal(ctx.PROP.applySuggestedLots(), true);
  assert.equal(setLotsCalled, over.suggested_lots);

  // 3. Disconnected -> STREAM_DISCONNECTED lockout
  ctx.PROP._state.accounts[0].connection_state = 'disconnected';
  const disc = ctx.PROP.validateTicket({ sym: 'frxEURUSD', side: 'buy', slOn: true, sl: 1.0950, volume: 0.1, riskPct: 0.25 });
  assert.equal(disc.block, true);
  assert.equal(disc.reason_code, 'STREAM_DISCONNECTED');
  assert.equal(disc.is_lockout, true);

  // 4. Strict workspace isolation: breached ctrader_demo profile MUST NOT block paper, mt5, or another cTrader account
  let mockRoute = { kind: 'paper', real: false };
  let mockCtrAcct = { id: '999999' };
  const isoCtx = vm.createContext({
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {} },
    acctRoute: () => mockRoute,
    CTR: { account: () => mockCtrAcct, routing: () => mockRoute.kind === 'ctr' },
    LIVE: { routing: () => mockRoute.kind === 'mt5' },
    S: { sym: 'frxEURUSD', balance: 10000, riskPct: 1 },
    TK: { side: 'buy', slOn: true, sl: 1.0950, volume: 0.1 },
    OT: { entryRef: () => 1.1000, render() {}, renderRisk() {} },
    otSpec: () => ({ label: 'EUR/USD', dp: 5, pip: 0.0001, lotStep: 0.01, minLot: 0.01, maxLot: 50 }),
    otPipValue: () => 10,
    otPnl: () => -50,
    fetch: async () => ({ ok: false, status: 404 }),
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1,
    Intl, Math, Date, Number, Array, Object, JSON,
  });
  isoCtx.window = isoCtx;
  vm.runInContext(propJs, isoCtx);
  isoCtx.PROP._state.accounts.push({
    id: 'breached-demo', firm: 'FTMO', program: '2-Step Standard', phase: 'phase_1',
    is_enabled: true, is_breached: true, status: 'breached',
    broker_type: 'ctrader_demo', broker_account_id: '777777',
    initial_balance: 10000, balance: 204.71, equity: 204.71,
    rules_config: { drawdown_model: 'STATIC', reset_timezone: 'Europe/Prague', phases: { phase_1: { daily_loss_pct: 5, max_loss_pct: 10 } } },
  });
  isoCtx.PROP._state.activeId = 'breached-demo';
  assert.equal(isoCtx.PROP.active(), false, 'paper must NOT inherit breached ctrader_demo Prop profile');
  assert.equal(isoCtx.PROP.validateTicket({ sym: 'frxEURUSD', side: 'buy', slOn: true, sl: 1.0950, volume: 0.1, riskPct: 1 }).block, false);

  mockRoute = { kind: 'mt5', real: true };
  assert.equal(isoCtx.PROP.active(), false, 'mt5 must NOT inherit breached ctrader_demo Prop profile');

  mockRoute = { kind: 'ctr', real: true };
  mockCtrAcct = { id: '777777' };
  assert.equal(isoCtx.PROP.active(), false, 'ctrader_live must NOT inherit ctrader_demo Prop profile');

  mockRoute = { kind: 'ctr', real: false };
  mockCtrAcct = { id: '888888' };
  assert.equal(isoCtx.PROP.active(), false, 'different ctrader_demo account ID must NOT inherit Prop profile');

  mockCtrAcct = { id: '777777' };
  assert.equal(isoCtx.PROP.active(), true, 'exact matching ctrader_demo account ID MUST activate Prop profile');
  assert.equal(isoCtx.PROP.validateTicket({ sym: 'frxEURUSD', side: 'buy', slOn: true, sl: 1.0950, volume: 0.1, riskPct: 1 }).reason_code, 'ACCOUNT_BREACHED');
});

test('Quant Medallion SVG icons cover ALL 89 instruments deterministically with zero emojis', () => {
  const pairsSrc = section('const PAIRS = [', 'const PAIR_MAP = {};');
  const iconsSrc = section('const FLAG_SVG = {', 'function symChipHTML(');
  const ctx = vm.createContext({});
  vm.runInContext(`${pairsSrc}\n${iconsSrc}\nthis.PAIRS = PAIRS; this.pairIcon = pairIcon; this.symSubtitle = symSubtitle;`, ctx);

  const map = {};
  let checked = 0;
  for (const g of ctx.PAIRS) {
    for (const p of g.items) {
      map[p.id] = p;
      const svg = ctx.pairIcon(p);
      assert.match(svg, /<svg\b/, `${g.g} ${p.id} must render an inline <svg>`);
      assert.doesNotMatch(svg, /pico-emoji/, `${g.g} ${p.id} must not fall back to emoji`);
      assert.equal(svg, ctx.pairIcon(p), `${p.id} icon must be deterministic`);
      checked += 1;
    }
  }
  assert.equal(checked, 89, `expected all 89 instruments covered, got ${checked}`);

  assert.match(ctx.pairIcon(map.R_75), /V75/);
  assert.doesNotMatch(ctx.pairIcon(map.R_75), />1s</);
  assert.match(ctx.pairIcon(map['1HZ75V']), /V75/);
  assert.match(ctx.pairIcon(map['1HZ75V']), />1s</);

  assert.match(ctx.pairIcon(map.frxXPTUSD), />Pt</);
  assert.match(ctx.pairIcon(map.frxXPDUSD), />Pd</);
  assert.equal((ctx.pairIcon(map.frxXPTUSD).match(/class="pico-f"/g) || []).length, 2);
  assert.equal((ctx.pairIcon(map.frxXPDUSD).match(/class="pico-f"/g) || []).length, 2);
  assert.equal(ctx.symSubtitle(map.frxXPTUSD), 'Platinum · US Dollar');
  assert.equal(ctx.symSubtitle(map.frxXPDUSD), 'Palladium · US Dollar');
  assert.equal(ctx.symSubtitle(map.R_75), 'Synthetic · Volatility');
  assert.equal(ctx.symSubtitle(map['1HZ75V']), 'Synthetic · Volatility 1s');

  assert.match(ctx.pairIcon(map.frxNAS100), />100</);
  assert.equal(ctx.symSubtitle(map.frxNAS100), 'US Index · Nasdaq 100');
  assert.match(ctx.pairIcon(map.frxSPX500), />500</);
  assert.equal(ctx.symSubtitle(map.frxSPX500), 'US Index · S&P 500');
  assert.match(ctx.pairIcon(map.frxUS30), />30</);
  assert.equal(ctx.symSubtitle(map.frxUS30), 'US Index · Dow Jones 30');
  assert.equal(ctx.symSubtitle(map.frxUSDMXN), 'US Dollar · Mexican Peso');
  assert.equal(ctx.symSubtitle(map.frxUSDPLN), 'US Dollar · Polish Zloty');
});

test('Trading Day isolates counts strictly to active account, excludes APEX bot trades, and renders calendar headers + row icons', async () => {
  const dayCore = fs.readFileSync(path.join(ROOT, 'static/day-core.js'), 'utf8');
  const dayJs = fs.readFileSync(path.join(ROOT, 'static/day-v1.js'), 'utf8');
  let route = { kind: 'ctr', label: 'cTrader demo', real: false };
  const now = Date.now();
  const yday = new Date(now - 86400000).toISOString().slice(0, 10);
  const dxEl = {
    id: 'dx', hidden: true, innerHTML: '', scrollTop: 0,
    setAttribute() {}, focus() {}, contains: () => false,
    querySelectorAll: () => [],
  };
  const mockPositions = [
    { key: 'paper|idapex-1@1', account: 'paper', mode: 'apex', ref: '#apex-1', sym: 'R_75', pair: 'Vol 75', side: 'sell', entry: 100, exit: 90, c: 8999, r: 1.93, closeTime: now - 1000, openTime: now - 60000, fromApp: true, flags: new Set(['revenge']) },
    { key: 'paper|idapex-2@1', account: 'paper', mode: 'apex', ref: '#apex-2', sym: 'JD25', pair: 'Jump 25', side: 'sell', entry: 50, exit: 51, c: -1505, r: -0.59, closeTime: now - 2000, openTime: now - 60000, fromApp: true, flags: new Set(['overcap']) },
    { key: 'paper|idman-1@1', account: 'paper', mode: 'guided', ref: '#man-1', sym: 'frxEURUSD', pair: 'EUR/USD', side: 'buy', entry: 1.08, exit: 1.079, c: -1000, r: -1, closeTime: now - 3000, openTime: now - 60000, fromApp: true, flags: new Set(['sizeup']) },
    { key: 'ctrader:1001|999', account: 'ctrader:1001', mode: 'guided', ref: 'position 999', sym: 'frxXAUUSD', pair: 'XAU/USD', side: 'sell', entry: 3586, exit: 3584, c: 4059, r: 0.42, closeTime: now - 4000, openTime: now - 60000, fromApp: true, flags: new Set() },
  ];
  const mockEng = {
    POS: mockPositions,
    RULE_IDS: ['revenge', 'sizeup', 'overcap'],
    CK: { revenge: { name: 'Revenge' }, sizeup: { name: 'Size up' }, overcap: { name: 'Over cap' } },
    money: c => (c < 0 ? '−$' : '+$') + (Math.abs(c) / 100).toFixed(2),
    acctShort: a => a === 'paper' ? 'Paper' : 'cTrader demo',
  };
  const sandbox = {
    console, Date, Math, JSON, Map, Set, Number, String, Array, Object, RegExp, Intl,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    document: {
      readyState: 'loading', hidden: false, activeElement: null,
      documentElement: { style: {} },
      body: { appendChild() {} },
      getElementById: id => id === 'dx' ? dxEl : null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => dxEl,
    },
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.get(k) || null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
    },
    ACCOUNT: { user: () => null, booted: () => true },
    acctRoute: () => route,
    CTR: { account: () => ({ id: '1001' }), acctName: () => 'cTrader demo', state: { balance: 10000, equity: 10000, positions: [], openedToday: [] }, routing: () => route.kind === 'ctr' },
    PAIR_MAP: { frxXAUUSD: { label: 'XAU/USD' }, frxEURUSD: { label: 'EUR/USD' } },
    pairIcon: p => `<svg data-ico="${p.label}"></svg>`,
    JV3: { dayEngine: () => mockEng, dayLoad: async () => {}, noteOf: () => null },
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  };
  sandbox.window = sandbox;
  vm.runInNewContext(`${dayCore}\n${dayJs}`, sandbox);
  const TDAY = sandbox.TDAY;
  TDAY._state().DAYS.set('me|' + yday, { acct: 'me', date: yday, sum: { trades: 5, breaks: 4, answered: 0 } });

  // Active account = cTrader demo: sees ONLY XAU/USD trade (0 breaks, 1 to review), excludes Paper & APEX
  const ctrView = TDAY.view();
  assert.equal(ctrView.trades, 1);
  assert.equal(ctrView.breaks, 0);
  assert.equal(ctrView.toReview, 1);
  const ydayView = TDAY.view(yday);
  assert.equal(ydayView.breaks, 0, 'legacy shared me|<date>.sum must not pollute active account breaks');

  // Render Today view -> must show weekday headers and XAU/USD SVG icon, never Vol 75 / Jump 25
  TDAY.open('today', 'review');
  assert.match(dxEl.innerHTML, /class="dx-cal-hd"/);
  assert.match(dxEl.innerHTML, /<span>M<\/span><span>T<\/span><span>W<\/span><span>T<\/span><span>F<\/span><span>S<\/span><span>S<\/span>/);
  assert.match(dxEl.innerHTML, /data-ico="XAU\/USD"/);
  assert.doesNotMatch(dxEl.innerHTML, /Vol 75|Jump 25|EUR\/USD/);

  // Switch active account to Paper: sees ONLY the 1 manual EUR/USD trade (excludes 2 APEX bot trades)
  route = { kind: 'paper', label: 'Paper', real: false };
  const paperView = TDAY.view();
  assert.equal(paperView.trades, 1);
  assert.equal(paperView.breaks, 1);
  assert.equal(paperView.f.list[0].pair, 'EUR/USD');
});

test('Breathwork Reset fuses Liquid Horizon canvas + Living Petals SVG with 3 protocols, soft chime, and completion check-in', () => {
  const dayJs = fs.readFileSync(path.join(ROOT, 'static/day-v1.js'), 'utf8');
  const dayCss = fs.readFileSync(path.join(ROOT, 'static/day-v1.css'), 'utf8');
  const breathBlock = dayJs.slice(dayJs.indexOf('const BREATH_LS ='), dayJs.indexOf('/* ── the order ticket:'));
  assert.ok(breathBlock.length > 500, 'breathwork block must exist');
  assert.match(breathBlock, /BREATH_PROTOS/);
  for (const key of ['calm:', 'box:', 'sigh:']) assert.ok(breathBlock.includes(key), `missing protocol ${key}`);
  assert.match(breathBlock, /BREATH_CUES/);
  assert.match(breathBlock, /id="dxbWave"/);
  assert.match(breathBlock, /id="dxbP1"/);
  assert.match(breathBlock, /id="dxbP2"/);
  assert.match(breathBlock, /id="dxbArc"/);
  assert.match(breathBlock, /id="dxbActDone"/);
  assert.match(breathBlock, /Calm &amp; back to chart/);
  assert.match(breathBlock, /Another 60 seconds/);
  assert.match(breathBlock, /Step away today/);
  assert.match(breathBlock, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(breathBlock, /\bonclick\s*=/i, 'zero inline onclick attributes allowed');
  assert.doesNotMatch(breathBlock, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'zero hardcoded colors inside breathe() JS');

  for (const tok of ['#dxBreath', '.dxb-wave', '.dxb-petal-1', '.dxb-petal-2', '[data-theme=light] #dxBreath', '[data-theme=forest] #dxBreath', '#dxBreath.done']) {
    assert.ok(dayCss.includes(tok), `day-v1.css missing ${tok}`);
  }
});

test('Paper leverage tiers default to 1:500 and Quick Direct enforces free-margin pre-check', () => {
  assert.match(html, /const PAPER_LEV_KEY = 'protrader\.paper\.lev\.v1';/);
  assert.match(html, /const PAPER_LEV_TIERS = \{/);
  assert.match(html, /function getPaperLevTier\(\)/);
  assert.match(html, /function setPaperLevTier\(tier\)/);
  assert.match(html, /data-plev="100"/);
  assert.match(html, /data-plev="500"/);
  assert.match(html, /data-plev="1000"/);
  const qxCheck = section('  check(side) {', '  async trade(side) {');
  assert.match(qxCheck, /const checkPaperMargin = pl =>/);
  assert.match(qxCheck, /return checkPaperMargin\(this\.plan\(side\)\);/);
  assert.match(qxCheck, /Not enough free margin: needs/);
});
