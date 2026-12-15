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

test('Build tags, scripts, sw.js cache, and landing.html copy are synced to v113-full-snapshot', () => {
  assert.match(html, /const SHELL_BUILD = 'v113-full-snapshot';/);
  assert.match(sw, /const CACHE_VERSION = 'protrader-shell-v113-full-snapshot';/);
  for (const asset of [
    '/static/candle-store.js?v=v100-20261214',
    '/static/decision-dna.js?v=v84-20261209',
    '/static/support-privacy.js?v=v84-20261209',
    '/static/oracle-evidence.js?v=v84-20261209',
    '/static/oracle-analyst.js?v=v84-20261209',
    '/static/ctrader-trade.js?v=v103-20261215',
    '/static/journal-v3.js?v=v100-20261214',
    '/static/events-v1.js?v=v112-20261215',
    '/static/sessions-v1.js?v=v103-20261215',
    '/static/multichart-v1.js?v=v111-20261215',
    '/static/community-v1.css?v=v106-20261215',
    '/static/community-v1.js?v=v113-20261215',
    '/static/patterns-v1.css?v=v110-20261215',
    '/static/patterns-v1.js?v=v110-20261215',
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
