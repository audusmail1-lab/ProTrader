'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('static/ctrader-trade.js: zero inline onclick, escapes side, queues refresh while inflight, cleans closing Set', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'static', 'ctrader-trade.js'), 'utf8');
  assert.doesNotMatch(src, /\bonclick\s*=\s*["']/i, 'ctrader-trade.js must not emit inline onclick HTML attributes');

  const listeners = {};
  const box = { hidden: true, classList: { toggle() {} }, innerHTML: '' };
  const doc = {
    readyState: 'complete',
    head: { appendChild() {} },
    body: { appendChild() {} },
    getElementById(id) { return id === 'acctOptCtrader' ? box : null; },
    createElement() {
      return {
        id: '', textContent: '', className: '', innerHTML: '',
        addEventListener() {}, querySelector() { return { onclick: null }; }, remove() {},
      };
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  };
  const ctx = {
    window: {}, document: doc, location: { search: '', pathname: '/mobile', hash: '', href: '' },
    history: { replaceState() {} }, sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    URLSearchParams, Set, Math, Number, String, JSON, Date, setTimeout, clearTimeout, setInterval, clearInterval,
    showToast() {}, otFmtPx: (_a, v) => String(v), PAIR_MAP: {},
  };
  ctx.window = ctx;
  vm.runInNewContext(src, ctx);
  await new Promise(r => setImmediate(r));
  const CTR = ctx.window.CTR;
  CTR.enabled = true;
  CTR.status = { connected: true, selected: '1001', accounts: [{ id: "1001'\"<x>", name: 'Demo', login: '555' }] };
  CTR.mode = true;
  CTR.state = {
    balance: 10000, equity: 10000, currency: 'USD',
    positions: [{ id: "p'1\"><img onerror=1>", app: "frx'EURUSD", symbol: 'EURUSD', side: 'buy"><img src=x>', lots: 0.1, volume: 1000000, minVolume: 100000, stepVolume: 100000, lotSize: 10000000, entry: 1.1, currentPrice: 1.105, sl: 1.09, tp: 1.12, pnl: 5, swap: -0.25, commission: -0.7, atStop: -10, atTarget: 20, usedMargin: 50, rMultiple: 0.5, tf: '4h<script>', trailingStop: false, canBreakeven: true, atBreakeven: false, fromApp: true }],
    orders: [{ id: "o'2", app: 'frxEURUSD', symbol: 'EURUSD', side: 'sell"><svg>', kind: 'limit', lots: 0.1, price: 1.08, sl: 1.07, tp: 1.11 }],
  };

  const posHtml = CTR.posHtml();
  const ordHtml = CTR.ordHtml();
  assert.doesNotMatch(posHtml, /onclick=/i);
  assert.doesNotMatch(ordHtml, /onclick=/i);
  assert.doesNotMatch(posHtml, /<img|<script/);
  assert.doesNotMatch(ordHtml, /<svg/);
  assert.match(posHtml, /data-ctr-action="breakeven"/);
  assert.match(posHtml, /data-ctr-action="trail"/);
  assert.match(posHtml, /data-ctr-action="editStops"/);
  assert.match(posHtml, /data-ctr-action="closeHalf"/);
  assert.match(posHtml, /data-ctr-action="close"/);
  assert.match(ordHtml, /data-ctr-action="editOrder"/);
  assert.match(ordHtml, /data-ctr-action="cancel"/);

  // Queued refresh preserves day=true when triggered while inflight
  const calls = [];
  let releaseFirst;
  CTR.api = (p) => {
    calls.push(p);
    if (calls.length === 1) return new Promise(res => { releaseFirst = () => res({ positions: [], orders: [], balance: 10000, equity: 10000 }); });
    return Promise.resolve({ positions: [], orders: [], balance: 10050, equity: 10050, realizedToday: 50 });
  };
  const p1 = CTR.refresh(false);
  CTR.refresh(true);
  releaseFirst();
  await p1;
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(calls.filter(p => p.startsWith('/state')), ['/state', '/state?day=1']);

  // Failed /close removes id from closing Set; announce prunes closed ids
  CTR.state = { positions: [{ id: 'pos-9', symbol: 'EURUSD', side: 'buy', lots: 0.1, pnl: 0 }], orders: [] };
  CTR.api = () => Promise.reject(new Error('broker rejected'));
  let runCb;
  CTR.confirmBox = (_t, _m, _ok, run) => { runCb = run; };
  CTR.close('pos-9');
  await runCb();
  assert.equal(CTR.closing.has('pos-9'), false);

  CTR.closing.add('pos-9');
  CTR.loadHistory = () => {};
  CTR.announce({ positions: [{ id: 'pos-9', symbol: 'EURUSD', side: 'buy' }], orders: [] }, { positions: [], orders: [] });
  assert.equal(CTR.closing.has('pos-9'), false);
});

test('static/oracle-workspace.js preserves swing-v1 MTF review and calculated structure', () => {
  const OracleWorkspace = require(path.join(ROOT, 'static', 'oracle-workspace.js'));
  const makeBars = (step) => Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000 + i * step, open: 100 + i * 0.1, high: 100.5 + i * 0.1, low: 99.5 + i * 0.1, close: 100.2 + i * 0.1,
  }));
  const snapshot = {
    id: 'snap-swing-1', dataReference: 'ref-swing-1', symbol: 'frxXAUUSD', label: 'XAU/USD',
    profile: 'swing-v1', provider: 'Deriv', asOf: 1700000000 + 45 * 86400,
    series: {
      '1d': { status: 'ready', source: 'Deriv', candles: makeBars(86400) },
      '4h': { status: 'ready', source: 'Deriv', candles: makeBars(14400) },
      '1h': { status: 'ready', source: 'Deriv', candles: makeBars(3600) },
      '15m': { status: 'ready', source: 'Deriv', candles: makeBars(900) },
    },
  };
  const swingMtf = {
    profile: 'swing-v1', relationship: 'aligned',
    governing: 'Daily bullish trend governs the higher-timeframe bias.',
    setupCondition: 'Wait for a confirmed 1h pullback continuation close.',
    setupInvalidation: 'A 1h close below recent swing low invalidates the setup.',
    contextInvalidation: 'A daily close below structure low changes the higher context.',
    frames: [
      { timeframe: '1d', reading: 'Bullish daily trend.', evidence: 'Higher highs and higher lows.' },
      { timeframe: '4h', reading: 'Bullish 4h structure.', evidence: 'Above rising 20 EMA.' },
      { timeframe: '1h', reading: 'Pullback into demand.', evidence: 'Holding prior swing support.' },
      { timeframe: '15m', reading: 'Timing base forming.', evidence: 'Compression near support.' },
    ],
  };
  const packet = {
    id: 'an-swing-1', snapshot, analysis: { timeframe: '1d', profile: 'swing-v1', summary: 'Swing summary' },
    marketReview: {
      reviewId: 'rev-swing-1', at: Date.now(), snapshotId: snapshot.id, dataReference: snapshot.dataReference,
      reading: 'Bullish swing structure across 1D and 4H.',
      support: 'Aligned daily and four-hour swing sequence.',
      concern: '15m entry timing has not yet triggered.',
      whatChanges: 'A daily close below the prior swing low.',
      limits: 'Historical closed candles only.',
      mtf: swingMtf,
    },
    questions: [],
  };
  const imported = OracleWorkspace.importAnalysis(packet);
  assert.ok(imported.marketReview, 'swing-v1 marketReview must be retained');
  assert.equal(imported.marketReview.mtf.profile, 'swing-v1');
  assert.deepEqual(imported.marketReview.mtf.frames.map(f => f.timeframe), ['1d', '4h', '1h', '15m']);
});

test('static/sw.js enforces shell-only caching, exact /broker-connections skip, redirect/basic checks, and guarded cache.put', () => {
  const src = fs.readFileSync(path.join(ROOT, 'static', 'sw.js'), 'utf8');
  assert.match(src, /url\.pathname === '\/broker-connections' \|\| url\.pathname\.startsWith\('\/broker-connections\/'\)/);
  assert.match(src, /if \(!isShell\(url\)\) return;/);
  assert.doesNotMatch(src, /!isShell\(url\) && e\.request\.mode !== 'navigate'/);
  assert.match(src, /!res\.redirected && res\.type === 'basic'/);
  assert.match(src, /await cache\.put\(key, res\.clone\(\)\)\.catch\(\(\) => \{\}\)/);
});
