'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../protrader_mobile.html'), 'utf8');
const sw = fs.readFileSync(path.join(__dirname, '../static/sw.js'), 'utf8');

function section(a, b) {
  const i = html.indexOf(a);
  const j = html.indexOf(b, i);
  assert.ok(i >= 0 && j > i, `missing anchor: ${a} -> ${b}`);
  return html.slice(i, j);
}

test('P1a & sw.js: preconnect to Deriv, non-blocking Google Fonts, and matching SHELL_BUILD/CACHE_VERSION', () => {
  assert.match(html, /<link rel="preconnect" href="https:\/\/api\.derivws\.com" crossorigin\/?>/);
  assert.match(html, /fonts\.googleapis\.com[^>\n]+media="print" onload="this\.media='all'"/);
  assert.match(html, /const SHELL_BUILD = 'v184-ctrader-resilience';/);
  assert.match(sw, /const CACHE_VERSION = 'protrader-shell-v184-ctrader-resilience';/);
  assert.match(html, /\/static\/frvp-poc-v1\.js\?v=v145-20261224/);
  assert.match(sw, /\/static\/frvp-poc-v1\.js\?v=v145-20261224/);
  assert.match(html, /\/static\/alert-engine\.js\?v=v124-20261216/);
  assert.match(sw, /\/static\/alert-engine\.js\?v=v124-20261216/);
  assert.match(html, /\/static\/events-v1\.js\?v=v155-20261225/);
  assert.match(sw, /\/static\/events-v1\.js\?v=v155-20261225/);
  assert.match(html, /\/static\/oracle-workspace\.js\?v=v118-20261216/);
  assert.match(sw, /\/static\/oracle-workspace\.js\?v=v118-20261216/);
  assert.match(html, /\/static\/ctrader-trade\.js\?v=v184-ctrader-resilience/);
  assert.match(sw, /\/static\/ctrader-trade\.js\?v=v184-ctrader-resilience/);
  assert.match(html, /\/static\/prop-mode-v1\.css\?v=v119-20261216/);
  assert.match(sw, /\/static\/prop-mode-v1\.css\?v=v119-20261216/);
  assert.match(html, /\/static\/prop-mode-v1\.js\?v=v161-playbook-prop/);
  assert.match(sw, /\/static\/prop-mode-v1\.js\?v=v161-playbook-prop/);
  assert.match(html, /\/static\/pro-indicators-v1\.css\?v=v133-20261222/);
  assert.match(sw, /\/static\/pro-indicators-v1\.css\?v=v133-20261222/);
  assert.match(html, /\/static\/pro-indicators-schema\.js\?v=v133-20261222/);
  assert.match(sw, /\/static\/pro-indicators-schema\.js\?v=v133-20261222/);
  assert.match(html, /\/static\/pro-indicators-engine\.js\?v=v133-20261222/);
  assert.match(sw, /\/static\/pro-indicators-engine\.js\?v=v133-20261222/);
  assert.match(html, /\/static\/pro-indicators-ui\.js\?v=v136-20261223/);
  assert.match(sw, /\/static\/pro-indicators-ui\.js\?v=v136-20261223/);
  assert.match(html, /!_allQuotesWanted&&!\(typeof OT!=='undefined'&&OT\._quotesDeferred\)&&marketListVisible\(\)/);
  assert.match(html, /\.price-tag\{[^}]*display:none;/);
});

test('G1: O(1) incremental live-bar indicators exactly match full paintSeries across ticks and bar closes', () => {
  const S = {
    sym: 'R_50', symLabel: 'Vol 50', tf: '15m', dp: 2,
    ind: { ema: true, bb: true, rsi: true, vol: true },
    candles: [],
  };
  const series = () => {
    const data = [];
    return {
      _data: data,
      _opts: {},
      applyOptions(o) { Object.assign(this._opts, o); },
      setData(arr) { data.length = 0; for (const x of arr) data.push(x); },
      update(pt) {
        if (data.length && data[data.length - 1].time === pt.time) data[data.length - 1] = pt;
        else data.push(pt);
      },
    };
  };

  const ctx = vm.createContext({
    S, Math, Number, Array, Object, Set, Map, Date,
    TF_SEC: { '15m': 900, '1d': 86400, '1w': 604800 },
    TF_AGG: { '1w': '1d' },
    MAX_HISTORY_BARS: 1000,
    MOB: { forest: () => false },
    document: { getElementById: () => null },
    window: {},
    requestAnimationFrame: fn => fn(),
  });

  vm.runInContext(
    section('function calcEMA(', 'let chartOffset = 0;') +
    section('const CH = {', '/* ── public API kept stable for the rest of the app') +
    ';globalThis.CH=CH;',
    ctx
  );

  const CH = ctx.CH;
  CH.ready = true;
  CH.candle = series();
  CH.volume = series();
  CH.ema20 = series();
  CH.ema50 = series();
  CH.ema200 = series();
  CH.bbU = series();
  CH.bbL = series();
  CH.vwap = series();
  CH.rsi = series();
  CH.ensureRsiPane = () => {};
  CH.layoutScales = () => {};
  CH.palette = () => ({});
  CH.priceFormat = () => ({ type: 'price', precision: 2, minMove: 0.01 });

  // Build 260 synthetic deterministic bars with non-zero volume
  const baseT = 1700000400;
  const cdles = [];
  let px = 1000;
  for (let i = 0; i < 260; i++) {
    const delta = Math.sin(i * 0.27) * 8 + Math.cos(i * 0.11) * 4;
    const open = px;
    const close = +(px + delta).toFixed(4);
    const high = +(Math.max(open, close) + 3 + (i % 5)).toFixed(4);
    const low = +(Math.min(open, close) - 2 - (i % 4)).toFixed(4);
    cdles.push({ time: baseT + i * 900, open, high, low, close, vol: 50 + (i % 17) * 10 });
    px = close;
  }

  S.candles = cdles.slice();
  CH.paintSeries(cdles);

  // Mutate the forming bar several times, then advance across 3 new bar closes
  for (const tickClose of [px + 6.5, px - 9.2, px + 3.1]) {
    const last = cdles[cdles.length - 1];
    last.close = tickClose;
    last.high = Math.max(last.high, tickClose);
    last.low = Math.min(last.low, tickClose);
    last.vol += 15;
    CH.updateLast(cdles);
  }
  for (let step = 1; step <= 3; step++) {
    const prev = cdles[cdles.length - 1];
    const open = prev.close;
    const close = +(open + (step % 2 ? 12.4 : -7.8)).toFixed(4);
    const bar = {
      time: prev.time + 900,
      open,
      high: Math.max(open, close) + 4,
      low: Math.min(open, close) - 3,
      close,
      vol: 80 + step * 25,
    };
    cdles.push(bar);
    CH.updateLast(cdles);
    // Intra-bar update on the new bar
    bar.close = +(bar.close + 2.25).toFixed(4);
    bar.high = Math.max(bar.high, bar.close);
    bar.vol += 10;
    CH.updateLast(cdles);
  }

  const closes = cdles.map(c => c.close);
  const lastIdx = cdles.length - 1;
  const eps = 1e-9;

  assert.ok(Math.abs(CH.ema20._data.at(-1).value - ctx.calcEMA(closes, 20)[lastIdx]) < eps, 'EMA20 exact match');
  assert.ok(Math.abs(CH.ema50._data.at(-1).value - ctx.calcEMA(closes, 50)[lastIdx]) < eps, 'EMA50 exact match');
  assert.ok(Math.abs(CH.ema200._data.at(-1).value - ctx.calcEMA(closes, 200)[lastIdx]) < eps, 'EMA200 exact match');
  assert.ok(Math.abs(CH.vwap._data.at(-1).value - CH.vwapArr(cdles)[lastIdx]) < eps, 'VWAP exact match');
  const bb = ctx.calcBB(closes, 20, 2)[lastIdx];
  assert.ok(Math.abs(CH.bbU._data.at(-1).value - bb.upper) < eps, 'BB upper exact match');
  assert.ok(Math.abs(CH.bbL._data.at(-1).value - bb.lower) < eps, 'BB lower exact match');
  assert.ok(Math.abs(CH.rsi._data.at(-1).value - ctx.calcRSI(closes, 14)[lastIdx]) < eps, 'RSI14 exact match');

  // Turning BB off skips live updates and marks it dirty; toggling back on repopulates cleanly
  S.ind.bb = false;
  CH.applyIndicatorVisibility();
  const bbLenBefore = CH.bbU._data.length;
  cdles.push({ time: cdles.at(-1).time + 900, open: 1000, high: 1010, low: 995, close: 1008, vol: 40 });
  S.candles = cdles;
  CH.updateLast(cdles);
  assert.equal(CH.bbU._data.length, bbLenBefore, 'hidden BB skipped on live tick');
  assert.equal(CH._dirtyInd.bb, true, 'hidden BB marked dirty');
  S.ind.bb = true;
  CH.applyIndicatorVisibility();
  assert.equal(CH._dirtyInd.bb, false, 'BB repopulated on toggle');
  assert.equal(CH.bbU._data.at(-1).time, cdles.at(-1).time);
});

test('G3b & G4b: OHLC legend updates when not hovering; seriesIsReal accepts 1w daily-aligned bars', () => {
  const els = {};
  for (const k of ['oi-o', 'oi-h', 'oi-l', 'oi-c', 'oi-atr']) els[k] = { textContent: '', style: {} };
  const S = {
    sym: 'R_50', tf: '1w', dp: 2,
    candleProvenance: { symbol: 'R_50', timeframe: '1w', source: 'Deriv', needsRefresh: false },
    candles: [
      { time: 1700092800, open: 10, high: 12, low: 9, close: 11, vol: 0 }, // Thursday 00:00 UTC (% 86400 === 0, % 604800 !== 0)
      { time: 1700697600, open: 11, high: 13, low: 10, close: 12, vol: 0 },
      { time: 1701302400, open: 12, high: 14, low: 11, close: 13, vol: 0 },
    ],
  };
  const ctx = vm.createContext({
    S, Math, Number, Array, Object,
    TF_SEC: { '15m': 900, '1d': 86400, '1w': 604800 },
    TF_AGG: { '1w': '1d' },
    ariaValidCandle: c => !!c && Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close),
    getCachedATR: () => [1.5],
    document: { getElementById: id => els[id] || null },
    window: {},
  });
  vm.runInContext(section('const CH = {', '/* ── public API kept stable for the rest of the app') + ';globalThis.CH=CH;', ctx);

  assert.equal(ctx.CH.seriesIsReal(), true, '1w Monday-00:00 UTC bars (divisible by 86400) are real');
  ctx.CH.updateOhlcLegend({ open: 100.1, high: 105.2, low: 99.3, close: 104.4 });
  assert.equal(els['oi-o'].textContent, '100.10');
  assert.equal(els['oi-h'].textContent, '105.20');
  assert.equal(els['oi-l'].textContent, '99.30');
  assert.equal(els['oi-c'].textContent, '104.40');
  assert.equal(els['oi-atr'].textContent, '1.50');
});

test('G4c: mergeLiveCandle tolerates up to 5s clock skew and rejects >5s future bars', () => {
  const BAR1 = 1800000900;
  let nowSec = BAR1 - 3; // local clock 3s behind server at exact bar open
  const bar0 = { time: BAR1 - 900, open: 100, high: 102, low: 99, close: 101, vol: 0 };
  const S = {
    sym: 'R_50', tf: '15m', dp: 2,
    candles: [bar0],
    candleProvenance: { symbol: 'R_50', timeframe: '15m', source: 'Deriv', observedAt: nowSec, needsRefresh: false },
  };
  const ctx = vm.createContext({
    S, Date: class extends Date { static now() { return nowSec * 1000; } },
    TF_SEC: { '15m': 900 }, TF_AGG: {}, tfBase: tf => tf, MAX_HISTORY_BARS: 1000,
    requestChartRedraw: () => {}, subscribeHistory: () => {},
  });
  vm.runInContext(
    section('function calcEMA(', 'let chartOffset = 0;') +
    section('const ARIA_GATE_COUNT', 'function renderARIA()') +
    section('function ariaLiveDataStatus(', '/* Lot that loses') +
    section('function mergeLiveCandle(', '/* ════════════════════════════════════════════════════════════\n   TRADING BOT FEED'),
    ctx
  );

  // Small 3s ahead clock skew -> accepted
  assert.equal(ctx.mergeLiveCandle({ time: BAR1, open: 101, high: 103, low: 100, close: 102, vol: 0 }, 'Deriv'), true);
  // 10s ahead -> rejected
  nowSec = BAR1 + 900 - 10;
  assert.equal(ctx.mergeLiveCandle({ time: BAR1 + 900, open: 102, high: 104, low: 101, close: 103, vol: 0 }, 'Deriv'), false);
});

test('P2a, P2b, G4a: parallel forget/subscribe on TF switch, same-TF gap refresh bypasses fast-path, LRU cache bounded at 20', () => {
  const sent = [];
  let req = 1000000;
  const S = { sym: 'R_50', tf: '1d', candles: [], activePatterns: [], wsConnected: true, candleProvenance: null };
  const noop = () => {};
  const sockets = [];
  class WS { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 1; sockets.push(this); } close() {} }
  let flushedQuotes = 0;
  const ctx = vm.createContext({
    S, TF_SEC: { '15m': 900, '1h': 3600, '1d': 86400, '1w': 604800 },
    tfBase: tf => (tf === '1w' ? '1d' : tf),
    WebSocket: WS, DERIV_WS_URL: 'fixture',
    NEXUS: { activeSubs: new Map(), errors: new Map() },
    FEEDX: { route: () => false, reset: noop },
    FEEDQ: { ack: noop, reset: noop },
    XQ: { q: {}, put: noop },
    OT: { flushDeferredQuotes: () => { flushedQuotes++; }, _quoteDeferTimer: null, _quotesDeferred: false },
    setTimeout: () => 0, clearTimeout: noop, clearInterval: noop, setInterval: () => 0,
    derivSym: s => s, appSym: s => s, aggregateCandles: a => a.slice(),
    putQuote: noop, drawChart: noop, renderARIA: noop, renderMTF: noop,
    runPatternScanner: noop, updateTopbar: noop, setWsBadge: noop, updateFeedBadge: noop,
    safeEl: () => null, mergeLiveCandle: noop, subscribeTick: noop,
    sendWS: (payload, _priority, opts) => {
      const p = { ...payload };
      if (p.ticks_history) { p.req_id = ++req; opts.onSent({ payload: p }); }
      sent.push({ payload: p, opts });
    },
  });
  vm.runInContext(
    'let ws=null,wsRetry=0,_histSubId=null;' +
    section('let _histGran =', '// The chart says when') +
    section('connectWS=function()', '\nselectPair=function') +
    ';globalThis._cachePutCandles=_cachePutCandles;globalThis._cacheGetCandles=_cacheGetCandles;globalThis._cacheTouchBar=_cacheTouchBar;globalThis._candleCache=_candleCache;globalThis._forgettingSubs=_forgettingSubs;',
    ctx
  );
  ctx.connectWS();

  // 1. Initial 1d subscribe (cold): no waitFor needed
  ctx.subscribeHistory('R_50');
  const req1 = sent.at(-1);
  assert.equal(req1.opts.waitFor, null);
  assert.equal(req1.opts.serial, false);

  // Deliver 1d candles -> flushes deferred quotes and populates cache
  sockets[0].onmessage({
    data: JSON.stringify({
      msg_type: 'candles', req_id: req1.payload.req_id,
      echo_req: { ticks_history: 'R_50', granularity: 86400 },
      subscription: { id: 'sub-1d' },
      candles: [{ epoch: 1700092800, open: 100, high: 105, low: 99, close: 104 }],
    }),
  });
  assert.equal(flushedQuotes, 1, 'P1b: deferred quotes flushed on first candles reply');
  assert.ok(ctx._cacheGetCandles('R_50', 86400), 'P2b: candles cached');

  // 2. Healthy 1d -> 1w switch takes fast path (0 WS requests)
  const sentCountBefore = sent.length;
  S.tf = '1w';
  ctx.subscribeHistory('R_50');
  assert.equal(sent.length, sentCountBefore, 'healthy 1d->1w re-aggregates in memory with 0 WS messages');

  // 3. G4a: Gap refresh on SAME timeframe (needsRefresh = true) must NOT take fast path
  S.candleProvenance.needsRefresh = true;
  ctx.subscribeHistory('R_50');
  assert.ok(sent.length > sentCountBefore, 'G4a: needsRefresh forces fresh ticks_history instead of fast-path');
  const refreshReq = sent.at(-1);
  assert.equal(refreshReq.opts.waitFor, 'chart:forget', 'same (sym, gran) re-sub waits for forget ACK');

  // Clear in-flight forget so next switch is clean
  ctx._forgettingSubs.clear();
  sockets[0].onmessage({
    data: JSON.stringify({
      msg_type: 'candles', req_id: refreshReq.payload.req_id,
      echo_req: { ticks_history: 'R_50', granularity: 86400 },
      subscription: { id: 'sub-1d-2' },
      candles: [{ epoch: 1700092800, open: 100, high: 105, low: 99, close: 104 }],
    }),
  });

  // 4. P2a: Switching to a different granularity (1w -> 15m) runs forget and subscribe in parallel (no waitFor)
  S.tf = '15m';
  ctx.subscribeHistory('R_50');
  const switchReq = sent.at(-1);
  assert.equal(switchReq.payload.granularity, 900);
  assert.equal(switchReq.opts.waitFor, null, 'P2a: different granularity does not block behind forget ACK');
  assert.equal(switchReq.opts.serial, false);

  // 5. P2b: Cache LRU cap at 20 and in-place _cacheTouchBar update
  for (let i = 0; i < 25; i++) {
    ctx._cachePutCandles('SYM_' + i, 900, [{ time: 1700000000, open: 1, high: 2, low: 1, close: 2, vol: 0 }]);
  }
  assert.equal(ctx._candleCache.size, 20, 'LRU cache capped at 20 entries');
  assert.equal(ctx._cacheGetCandles('SYM_0', 900), null, 'oldest entries evicted');
  const hit24 = ctx._cacheGetCandles('SYM_24', 900);
  assert.ok(hit24, 'newest entries retained');
  const rawRef = hit24.raw;
  ctx._cacheTouchBar('SYM_24', 900, { time: 1700000000, open: 1, high: 3, low: 1, close: 2.5, vol: 0 });
  assert.equal(ctx._cacheGetCandles('SYM_24', 900).raw, rawRef, '_cacheTouchBar mutates existing cache array in place');
  assert.equal(rawRef[0].close, 2.5);
});

test('Rapid TF flip debounce rejects early flip-1 reply inside 60ms window and still subscribes target TF', () => {
  const sent = [];
  const timers = [];
  let req = 1000000;
  let nowMs = 100000;
  const S = { sym: 'frxEURUSD', tf: '15m', candles: [], activePatterns: [], wsConnected: true, candleProvenance: null };
  const noop = () => {};
  const sockets = [];
  class WS { static OPEN = 1; static CONNECTING = 0; constructor() { this.readyState = 1; sockets.push(this); } close() {} }
  const ctx = vm.createContext({
    S, Date: class extends Date { static now() { return nowMs; } },
    TF_SEC: { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 },
    tfBase: tf => (tf === '1w' ? '1d' : tf),
    WebSocket: WS, DERIV_WS_URL: 'fixture',
    NEXUS: { activeSubs: new Map(), errors: new Map() },
    FEEDX: { route: () => false, reset: noop },
    FEEDQ: { ack: noop, reset: noop },
    XQ: { q: {}, put: noop },
    VIEW: { save: noop },
    document: { querySelectorAll: () => [] },
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.cleared = true; },
    clearInterval: noop, setInterval: () => 0,
    derivSym: s => s, appSym: s => s, aggregateCandles: a => a.slice(),
    seedCandles: () => { S.candles = []; S.candleProvenance = null; },
    putQuote: noop, drawChart: noop, renderARIA: noop, renderMTF: noop,
    runPatternScanner: noop, updateTopbar: noop, setWsBadge: noop, updateFeedBadge: noop,
    safeEl: () => null, mergeLiveCandle: noop, subscribeTick: noop,
    isDerivStreamSymbol: () => true, clearDerivSubs: noop,
    subscribeWS: sym => ctx.subscribeHistory(sym),
    sendWS: (payload, _priority, opts) => {
      const p = { ...payload };
      if (p.ticks_history) { p.req_id = ++req; opts.onSent({ payload: p }); }
      sent.push({ payload: p, opts });
    },
  });
  vm.runInContext(
    'let ws=null,wsRetry=0,_histSubId=null,chartOffset=0;' +
    section('let _chartSubTimer = null', 'function togInd(') +
    section('let _histGran =', '// The chart says when') +
    section('connectWS=function()', '\nselectPair=function') +
    ';globalThis._histSubId_get=()=>_histSubId;',
    ctx
  );
  ctx.connectWS();

  // Rapid burst of 22 TF flips ending on 4h (exact scenario_budget pattern)
  for (const tf of ['1m', '5m', '15m', '1h', '4h', '1d', '1w', '1m', '5m', '15m', '1h', '4h']) {
    ctx.setTF(tf, null);
  }
  const req1m = sent.find(x => x.payload.ticks_history && x.payload.granularity === 60);
  assert.ok(req1m, 'flip #1 (1m) sent immediately');

  // 1m reply lands 2ms later — INSIDE the 60ms debounce window while S.tf === '4h'
  nowMs += 2;
  sockets[0].onmessage({
    data: JSON.stringify({
      msg_type: 'candles', req_id: req1m.payload.req_id,
      echo_req: { ticks_history: 'frxEURUSD', granularity: 60 },
      subscription: { id: 'sub-1m-stale' },
      candles: [{ epoch: 1700000040, open: 1.1, high: 1.2, low: 1.0, close: 1.15 }],
    }),
  });

  // 1m bars must NOT poison S.candles under S.tf==='4h', and stale sub must be forgotten
  assert.equal(S.tf, '4h');
  assert.equal(S.candles.length, 0, 'wrong-TF 1m reply rejected during 60ms debounce');
  assert.ok(sent.some(x => x.payload.forget === 'sub-1m-stale'), 'stale 1m subscription forgotten immediately');

  // Fire the 60ms debounce timer -> 4h subscription MUST be sent
  const pending = timers.filter(t => !t.cleared);
  assert.equal(pending.length, 1);
  pending[0].fn();
  const req4h = sent.find(x => x.payload.ticks_history && x.payload.granularity === 14400);
  assert.ok(req4h, 'target 4h subscription sent when debounce fires');

  // Deliver 4h reply -> accepted cleanly
  sockets[0].onmessage({
    data: JSON.stringify({
      msg_type: 'candles', req_id: req4h.payload.req_id,
      echo_req: { ticks_history: 'frxEURUSD', granularity: 14400 },
      subscription: { id: 'sub-4h-live' },
      candles: [{ epoch: 1700006400, open: 1.1, high: 1.2, low: 1.0, close: 1.15 }],
    }),
  });
  assert.equal(S.candles.length, 1);
  assert.equal(S.candles[0].time % 14400, 0);
  assert.equal(ctx._histSubId_get(), 'sub-4h-live');
});

test('H2 & M5: ACCOUNT wipes extra secrets/chats on sign-out, coalesces pull(), caps 409 retries, keeps reload frozen', async () => {
  const events = [];
  const putCalls = [];
  const fetchCalls = [];
  class Storage {
    constructor() { this.m = new Map(); }
    getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
    setItem(k, v) { this.m.set(k, String(v)); }
    removeItem(k) { this.m.delete(k); }
  }
  const localStorage = new Storage();
  const sessionStorage = new Storage();
  const LIVE = { key: 'secret-bridge-key', route: true, on: true, stop() { events.push('live.stop'); } };

  let fetchImpl = async (url, opts) => {
    fetchCalls.push({ url, opts });
    if (opts && opts.method === 'PUT') {
      putCalls.push(url);
      return { ok: false, status: 409, json: async () => ({ current: { version: putCalls.length, data: { x: 1 } } }) };
    }
    return { ok: true, status: 200, json: async () => ({ docs: {} }) };
  };

  let timers = [];
  const ctx = vm.createContext({
    window: {}, LIVE, Storage, localStorage, sessionStorage,
    navigator: { onLine: true },
    document: { hidden: false, visibilityState: 'visible', addEventListener() {}, getElementById: () => null },
    addEventListener() {}, setInterval() {},
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    showToast() {},
    location: { reload() { events.push('reload'); } },
    AbortSignal: { timeout: () => undefined },
    fetch: (...a) => fetchImpl(...a),
  });

  let src = html.slice(html.indexOf('const ACCOUNT ='), html.indexOf('setTimeout(() => ACCOUNT.boot()'));
  src = src.replace('return { open, boot, isOwner:', 'return { test:{wipe,signedOutElsewhere,put,pull,reload,setUser:v=>user=v,meta:()=>meta,isFrozen:()=>frozen}, open, boot, isOwner:');
  vm.runInContext(src + ';globalThis.A=ACCOUNT;', ctx);

  // H2: wipe() clears extra keys + in-memory LIVE secrets
  localStorage.setItem('protrader.sentinelKey', 'sk-owner');
  localStorage.setItem('protrader.aria.chat.v1', '{"chat":1}');
  localStorage.setItem('protrader.aria.threads.v1', '{"threads":1}');
  localStorage.setItem('protrader.aria.alerts.v1', '{"alerts":1}');
  localStorage.setItem('protrader.notify.v1', '{"dev":1}');
  localStorage.setItem('protrader.backup.v1', '{"bk":1}');
  localStorage.setItem('protrader.mt5bridge.v1', '{"key":"k"}');
  ctx.A.test.wipe();
  for (const k of ['protrader.sentinelKey', 'protrader.aria.chat.v1', 'protrader.aria.threads.v1', 'protrader.aria.alerts.v1', 'protrader.notify.v1', 'protrader.backup.v1', 'protrader.mt5bridge.v1']) {
    assert.equal(localStorage.getItem(k), null, `${k} wiped`);
  }
  assert.equal(LIVE.key, '');
  assert.equal(LIVE.route, false);
  assert.equal(LIVE.on, false);

  // M5: reload() inside 8s guard keeps frozen = true and defers reload via setTimeout
  sessionStorage.setItem('pt.acct.reload', String(Date.now()));
  timers = [];
  ctx.A.test.reload();
  assert.equal(ctx.A.test.isFrozen(), true, 'M5: reload stays frozen inside 8s window');
  assert.ok(timers.length > 0, 'M5: deferred reload timer scheduled');

  // M5: put() caps 409 recursion at 2 retries (3 total PUTs)
  const ctx2 = vm.createContext({
    window: {}, Storage, localStorage: new Storage(), sessionStorage: new Storage(),
    navigator: { onLine: true },
    document: { hidden: false, visibilityState: 'visible', addEventListener() {}, getElementById: () => null },
    addEventListener() {}, setInterval() {}, setTimeout() { return 1; }, clearTimeout() {},
    showToast() {}, location: { reload() { events.push('reload2'); } },
    AbortSignal: { timeout: () => undefined },
    fetch: (...a) => fetchImpl(...a),
  });
  vm.runInContext(src + ';globalThis.A=ACCOUNT;', ctx2);
  ctx2.localStorage.setItem('protrader.favorites.v1', '["R_50"]');
  ctx2.A.test.setUser({ id: 'u1', name: 'Test' });
  putCalls.length = 0;
  await ctx2.A.test.put('favorites', true);
  assert.equal(putCalls.length, 3, 'M5: 409 conflict retry capped at 2 retries (3 total PUTs)');

  // M5: concurrent pull() coalesced into one fetch
  fetchCalls.length = 0;
  let releasePull;
  fetchImpl = () => new Promise(res => { releasePull = () => res({ ok: true, status: 200, json: async () => ({ docs: {} }) }); });
  ctx2.A.test.meta().uid = 'u1';
  const ctx3 = vm.createContext({
    window: {}, Storage, localStorage: new Storage(), sessionStorage: new Storage(),
    navigator: { onLine: true },
    document: { hidden: false, visibilityState: 'visible', addEventListener() {}, getElementById: () => null },
    addEventListener() {}, setInterval() {}, setTimeout() { return 1; }, clearTimeout() {},
    showToast() {}, location: { reload() {} },
    AbortSignal: { timeout: () => undefined },
    fetch: (...a) => { fetchCalls.push(a[0]); return fetchImpl(...a); },
  });
  vm.runInContext(src + ';globalThis.A=ACCOUNT;', ctx3);
  ctx3.A.test.setUser({ id: 'u1', name: 'Test' });
  ctx3.A.test.meta().uid = 'u1';
  const p1 = ctx3.A.test.pull();
  const p2 = ctx3.A.test.pull();
  releasePull();
  await Promise.all([p1, p2]);
  assert.equal(fetchCalls.length, 1, 'M5: concurrent pull() calls coalesced into 1 fetch');
});

test('H3, H4, H5: no dynamic Function(act.run), no inline onclick injection sinks, and mutually exclusive routing', () => {
  // No Function(act.run)
  assert.doesNotMatch(html, /Function\s*\(\s*act\.run\s*\)/);
  // No inline coach onclick="${x.run}"
  assert.doesNotMatch(html, /onclick="\$\{x\.run\}"/);
  // No inline dynamic ticket/id onclicks in LIVE, OT, SENT, COPILOT, AI
  assert.doesNotMatch(html, /onclick="LIVE\.(?:breakeven|editStops|trailStop|closePosition|cancelOrder| _trailSet)\(/);
  assert.doesNotMatch(html, /on(?:input|change)="LIVE\._(?:stops|trail)Preview\(/);
  assert.doesNotMatch(html, /onclick="OT\.(?:focus|breakeven|trailStop|openModify|closeHalf|closePosition|cancelOrder|applyModify)\(/);
  assert.doesNotMatch(html, /onclick="SENT\.(?:load|toggle|toggleTf|tagSetup|chart)\(/);
  assert.doesNotMatch(html, /onclick="COPILOT\.focus\('/);
  assert.doesNotMatch(html, /onclick="AI\.switchThread\('/);

  // H3: renderARIA skips hidden panel and escapes dynamic fields
  const ariaSrc = section('function renderARIA()', 'function renderMTF()');
  assert.match(ariaSrc, /checkEscape\(model\?\.unavailableReason/);
  assert.match(ariaSrc, /checkEscape\(S\.symLabel\)/);
  assert.match(ariaSrc, /checkEscape\(liveLabel\)/);
  assert.match(ariaSrc, /!pane\.classList\.contains\('active'\)/);

  // H5: CT_CHART.route turns off CTR and LIVE, and OT.submit resets TR.busy via timer & pageshow
  const ctSrc = section('const CT_CHART = {', '// Real bid/ask');
  assert.match(ctSrc, /CTR\.off\(\)/);
  assert.match(ctSrc, /LIVE\.goDemo\(\)/);
  assert.match(html, /addEventListener\('pageshow'/);
  assert.match(html, /this\._ctReviewTimer = setTimeout/);
});
