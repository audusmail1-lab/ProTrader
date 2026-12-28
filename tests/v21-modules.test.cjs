/* Comprehensive tests for v2.1 Oracle, cTrader, CandleStore, DecisionDNA, Support/Privacy, and Academy Catalog. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const Evidence = require('../static/oracle-evidence.js');
const CandleStore = require('../static/candle-store.js');
const DNA = require('../static/decision-dna.js');
const Trust = require('../static/support-privacy.js');

const SECONDS = { '4h': 14400, '1h': 3600, '15m': 900, '5m': 300 };
const FRAMES = ['4h', '1h', '15m', '5m'];

function makeSwings(tf, kind, cutoff, count = 60) {
  const sec = SECONDS[tf], end = Math.floor(cutoff / sec) * sec;
  const wave = [0, 4, 2, -4, -2], dir = kind === 'down' ? -1 : 1;
  return Array.from({ length: count }, (_, i) => {
    const cycle = Math.floor(i / 5), phase = i % 5;
    const center = kind === 'mixed' ? 200 : kind === 'flat' ? 200 : 200 + dir * cycle * 2 + wave[phase];
    return {
      time: end - (count - i) * sec,
      open: center,
      close: center,
      high: kind === 'mixed' ? (phase === 1 ? 210 + cycle : 201) : center + 0.5,
      low: kind === 'mixed' ? (phase === 3 ? 190 - cycle : 199) : center - 0.5,
    };
  });
}

/* ── 1. Oracle Evidence: Regime classification & Weekend Study Mode (Task 4.1) ── */

test('OracleEvidence classifies Trending, Ranging, and Uncertain regimes deterministically', () => {
  const cutoff = Date.UTC(2026, 9, 29, 12, 30, 0) / 1000; // Thursday UTC
  const mk = kinds => ({
    version: 1, profile: 'intraday-v1', id: 'reg-test', symbol: 'frxEURUSD',
    provider: 'Deriv', asOf: cutoff, capturedAt: cutoff + 2, dataReference: 'fnv1a32-reg',
    series: Object.fromEntries(FRAMES.map((tf, i) => [tf, { status: 'ready', source: 'Deriv', capturedAt: cutoff + 1, candles: makeSwings(tf, kinds[i], cutoff) }])),
  });
  assert.equal(Evidence.interpret(Evidence.extract(mk(['up', 'up', 'up', 'up']), '15m')).regime, 'Trending');
  assert.equal(Evidence.interpret(Evidence.extract(mk(['up', 'up', 'down', 'down']), '15m')).regime, 'Trending');
  assert.equal(Evidence.interpret(Evidence.extract(mk(['mixed', 'mixed', 'up', 'up']), '15m')).regime, 'Ranging');
  assert.equal(Evidence.interpret(Evidence.extract(mk(['up', 'down', 'up', 'up']), '15m')).regime, 'Uncertain');
  assert.equal(Evidence.interpret(Evidence.extract(mk(['flat', 'flat', 'flat', 'flat']), '15m')).regime, 'Uncertain');
});

test('OracleEvidence Weekend Study Mode accepts Friday-close FX bars on Saturday while still rejecting stale synthetics or ancient data', () => {
  const friClose = Date.UTC(2026, 9, 23, 21, 0, 0) / 1000; // Friday 21:00 UTC
  const satNoon = Date.UTC(2026, 9, 24, 12, 0, 0) / 1000;  // Saturday 12:00 UTC (15h after close)
  const makeWeekendSnap = (symbol, lastBarEnd) => ({
    version: 1, profile: 'intraday-v1', id: 'wknd-' + symbol, symbol,
    provider: 'Deriv', asOf: satNoon, capturedAt: satNoon + 1, dataReference: 'fnv1a32-wknd',
    series: Object.fromEntries(FRAMES.map(tf => [tf, { status: 'ready', source: 'Deriv', capturedAt: satNoon + 1, candles: makeSwings(tf, 'up', lastBarEnd) }])),
  });

  // Traditional FX market on Saturday -> Weekend Study Mode
  const fx = Evidence.extract(makeWeekendSnap('frxEURUSD', friClose), '15m');
  assert.equal(fx.available, true);
  assert.equal(fx.marketClosed, true);
  assert.equal(fx.studyMode, 'weekend-study');
  assert.ok(fx.limitations.some(l => /Weekend Study Mode/i.test(l)));
  assert.equal(Evidence.interpret(fx).regime, 'Trending');

  // 24/7 Synthetic index with 15h old bars on Saturday -> still rejected as history-stale!
  const synth = Evidence.extract(makeWeekendSnap('R_100', friClose), '15m');
  assert.equal(synth.available, false);
  assert.ok(synth.unknowns.some(u => u.code === 'history-stale'));

  // Ancient 10-day-old FX bars on Saturday -> still rejected as history-stale!
  const ancient = Evidence.extract(makeWeekendSnap('frxEURUSD', satNoon - 10 * 86400), '15m');
  assert.equal(ancient.available, false);
  assert.ok(ancient.unknowns.some(u => u.code === 'history-stale'));
});

/* ── 2. Oracle Analyst: Regime pill, getHandoffContext, Send to ARIA, Gemini /privacy disclosure (Tasks 4.1, 4.2, 2.4) ── */

test('OracleAnalyst exposes getHandoffContext(), renders Regime pill, Send to ARIA, and Gemini /privacy disclosure', async () => {
  const friClose = Date.UTC(2026, 9, 23, 21, 0, 0) / 1000;
  const satNoon = Date.UTC(2026, 9, 24, 12, 0, 0) / 1000;
  const snap = {
    version: 1, profile: 'intraday-v1', id: 'snap-handoff', symbol: 'frxEURUSD', label: 'EUR/USD',
    provider: 'Deriv', asOf: satNoon, capturedAt: satNoon + 1, dataReference: 'fnv1a32-ho',
    series: Object.fromEntries(FRAMES.map(tf => [tf, { status: 'ready', source: 'Deriv', capturedAt: satNoon + 1, candles: makeSwings(tf, 'up', friClose) }])),
  };
  let stored = null, handoffs = [], confirms = [];
  global.OracleEvidence = Evidence;
  global.OracleConversation = { create: () => ({ status: async () => ({ configured: true }), disconnect: async () => {} }) };
  global.localStorage = { getItem: () => stored, setItem: (_k, v) => { stored = v; } };
  global.confirm = m => { confirms.push(m); return true; };
  const makeEl = () => ({ innerHTML: '', open: false, events: {}, addEventListener(k, f) { this.events[k] = f; }, setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; }, querySelector() { return null; }, querySelectorAll() { return []; } });
  const panel = makeEl(), dialog = makeEl();
  const doc = { body: { appendChild() {} }, createElement: () => dialog, getElementById: id => id === 'oracle-panel' ? panel : null };
  delete require.cache[require.resolve('../static/oracle-analyst.js')];
  const Analyst = require('../static/oracle-analyst.js');
  Analyst.mount(doc, {
    getContext: () => ({ symbol: 'frxEURUSD', label: 'EUR/USD', timeframe: '15m' }),
    captureSnapshot: async () => snap,
    saveToJournal: p => p,
    openJournal() {},
    onHandoffToAria: ctx => handoffs.push(ctx),
  });
  await Analyst.refresh();

  assert.match(panel.innerHTML, /data-oa-regime="Trending"/);
  assert.match(panel.innerHTML, /Weekend Study Mode \(Market Closed\)/);
  assert.match(panel.innerHTML, /data-oa="send-aria"/);
  assert.match(panel.innerHTML, /Google Gemini[\s\S]*\/privacy/);

  const ctx = Analyst.getHandoffContext();
  for (const key of ['symbol', 'profile', 'bias', 'alignment', 'invalidation', 'contextInvalidation', 'regime', 'asOf', 'nextCloseAt', 'marketClosed']) {
    assert.ok(Object.hasOwn(ctx, key), 'Missing handoff key: ' + key);
  }
  assert.equal(ctx.symbol, 'frxEURUSD');
  assert.equal(ctx.regime, 'Trending');
  assert.equal(ctx.marketClosed, true);

  // Trigger Send to ARIA button
  panel.events.click({ target: { closest: () => ({ dataset: { oa: 'send-aria' }, closest: () => panel }) } });
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].symbol, 'frxEURUSD');
});

/* ── 3. cTrader Trade JS: clientActionId, stale indicator, disconnect copy, decisionId hook, non-clobbering #journalPane ── */

test('ctrader-trade.js generates clientActionId, tracks lastUpdatedAt/stale, runs beforeOrder before /review, and preserves #journalPane siblings', async () => {
  const code = fs.readFileSync(path.join(ROOT, 'static/ctrader-trade.js'), 'utf8');
  const apiCalls = [];
  const toasts = [];
  const orderOfOps = [];

  const journalChildren = [{ id: 'dnaUnifiedTab', text: 'Decision DNA Tab' }];
  const journalPane = {
    id: 'journalPane',
    innerHTML: 'SENTINEL_KEEP',
    children: journalChildren,
    querySelector(sel) { return sel === '#ctrJournalDeals' ? journalChildren.find(c => c.id === 'ctrJournalDeals') || null : null; },
    appendChild(node) { journalChildren.push(node); return node; },
  };
  const bodyChildren = [];
  const doc = {
    readyState: 'complete',
    hidden: false,
    head: { appendChild() {} },
    body: {
      appendChild(el) { bodyChildren.push(el); return el; },
    },
    addEventListener() {},
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(), id: '', className: '', innerHTML: '', hidden: false,
        attrs: {}, setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener() {}, remove() {},
        querySelector(sel) {
          if (sel === '#ctrSl') return { value: '1.083' };
          if (sel === '#ctrTp') return { value: '1.090' };
          return { onclick: null, disabled: false, textContent: '' };
        },
      };
    },
    getElementById(id) {
      if (id === 'journalPane') return journalPane;
      if (id === 'ctrJournalDeals') return journalChildren.find(c => c.id === 'ctrJournalDeals') || null;
      return null;
    },
  };

  const sandbox = {
    window: {},
    document: doc,
    location: { search: '', pathname: '/mobile', hash: '' },
    history: { replaceState() {} },
    navigator: { userAgent: 'test' },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    crypto: { randomUUID: () => 'uuid-' + Math.random().toString(16).slice(2, 10) },
    S: { sym: 'frxEURUSD', symLabel: 'EUR/USD', tf: '15m', riskPct: 1 },
    TK: { side: 'buy', type: 'market', slOn: true, sl: 1.083, tpOn: true, tp: 1.09, price: 1.085 },
    OT: { entryRef: () => 1.085, status() {}, render() {}, renderBook() {}, renderHistory() {}, consumeLevels() {} },
    otSpec: () => ({ label: 'EUR/USD' }),
    showToast: msg => toasts.push(msg),
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    URLSearchParams,
    fetch: async (url, opt) => {
      const body = opt?.body ? JSON.parse(opt.body) : undefined;
      apiCalls.push({ url, body });
      if (url.endsWith('/review')) {
        orderOfOps.push('review');
        return { ok: true, status: 200, json: async () => ({ review: 'rev_1', broker_symbol: 'EURUSD', bid: 1.085, ask: 1.0851, stop: 1.083, distance: '20p', lots: 0.5, risk: 100, risk_pct: 1, open_risk_after_pct: 1, expires: 60 }) };
      }
      if (url.endsWith('/send')) return { ok: true, status: 200, json: async () => ({ state: 'filled', symbol: 'EURUSD', lots: 0.5, price: 1.085 }) };
      if (url.endsWith('/close')) return { ok: true, status: 200, json: async () => ({ state: 'closed', pnl: 50 }) };
      if (url.endsWith('/amend')) return { ok: true, status: 200, json: async () => ({ state: 'amended', sl: 1.083, tp: 1.09 }) };
      if (url.endsWith('/cancel')) return { ok: true, status: 200, json: async () => ({ state: 'cancelled' }) };
      if (url.endsWith('/status')) return { ok: true, status: 200, json: async () => ({ connected: false }) };
      if (url.endsWith('/disconnect')) return { ok: true, status: 200, json: async () => ({ ok: true }) };
      return { ok: true, status: 200, json: async () => ({ balance: 10000, equity: 10000, positions: [], orders: [] }) };
    },
  };
  sandbox.window = sandbox;
  sandbox.ProTraderDNA = {
    beforeOrder: async ctx => {
      orderOfOps.push('beforeOrder:' + ctx.symbol);
      return { cancelled: false, decisionId: 'dec_pre_123' };
    },
  };
  vm.runInNewContext(code, sandbox);
  const CTR = sandbox.CTR;

  // Task 3.4: beforeOrder runs BEFORE /review and forwards decisionId to /review and /send
  await CTR.place();
  assert.deepEqual(orderOfOps, ['beforeOrder:frxEURUSD', 'review']);
  const reviewCall = apiCalls.find(c => c.url.endsWith('/review'));
  assert.equal(reviewCall.body.decisionId, 'dec_pre_123');
  await CTR.send('rev_1', { disabled: false, textContent: '' }, 'frxEURUSD', 'dec_pre_123');
  const sendCall = apiCalls.find(c => c.url.endsWith('/send'));
  assert.equal(sendCall.body.decisionId, 'dec_pre_123');

  // Task 1.5: unique clientActionId on /close, /amend, /cancel
  CTR.state = { balance: 10000, equity: 10000, positions: [{ id: 'p1', symbol: 'EURUSD', side: 'buy', lots: 0.5, pnl: 10, sl: 1.08, tp: 1.09 }], orders: [{ id: 'o1', symbol: 'EURUSD', side: 'buy', kind: 'limit', price: 1.08 }] };
  CTR.confirmBox = (_t, _x, _o, run) => run(doc.createElement('div'));
  CTR.close('p1');
  CTR.editStops('p1');
  CTR.cancel('o1');
  await new Promise(r => setImmediate(r));
  const ids = ['/close', '/amend', '/cancel'].map(ep => apiCalls.find(c => c.url.endsWith(ep))?.body?.clientActionId);
  assert.ok(ids.every(id => typeof id === 'string' && id.length > 8), JSON.stringify(ids));
  assert.equal(new Set(ids).size, 3);

  // Task 1.5: stale indicator when polling fails
  CTR.lastUpdatedAt = Date.now() - 30000;
  CTR.err = 'Timeout';
  assert.match(CTR.acctLine(), /data-ctr-stale="1"/);
  assert.match(CTR.acctLine(), /Stale/);

  // Task 3.6: renderHistory mounts #ctrJournalDeals without clobbering #journalPane siblings
  CTR.deals = [{ kind: 'close', symbol: 'EURUSD', side: 'buy', pnl: 89.3, entry: 1.085, price: 1.087, time: Date.now() }];
  CTR.renderHistory();
  assert.equal(journalPane.innerHTML, 'SENTINEL_KEEP', '#journalPane innerHTML must not be overwritten');
  assert.ok(journalChildren.some(c => c.id === 'dnaUnifiedTab'));
  const dealsBox = journalChildren.find(c => c.id === 'ctrJournalDeals');
  assert.ok(dealsBox && dealsBox.innerHTML.includes('EURUSD') && dealsBox.innerHTML.includes('$89.30'));

  // Task 2.3: disconnect toast instructs cTrader ID revocation
  await CTR.disconnect();
  assert.ok(toasts.some(t => /cTrader ID/i.test(t) && /id\.ctrader\.com/i.test(t)));
});

test('ctrader-trade.js retries transient 502/503/504 polls, holds 25s deploy-swap grace, and retries idempotent trade actions', async () => {
  const code = fs.readFileSync(path.join(ROOT, 'static/ctrader-trade.js'), 'utf8');
  const queue = [];
  const amendQueue = [];
  let stateCalls = 0;
  let amendCalls = 0;
  let bannerCalls = 0;
  const toasts = [];
  const doc = {
    readyState: 'complete',
    hidden: false,
    head: { appendChild() {} },
    body: { appendChild() {} },
    addEventListener() {},
    createElement() {
      return {
        id: '', className: '', innerHTML: '', hidden: false,
        setAttribute() {}, addEventListener() {}, remove() {},
        querySelector() { return null; },
      };
    },
    getElementById() { return null; },
  };
  const sandbox = {
    window: {},
    document: doc,
    location: { search: '', pathname: '/mobile', hash: '' },
    history: { replaceState() {} },
    navigator: { userAgent: 'test' },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    showToast: msg => toasts.push(msg),
    renderChartStatusBanner: () => { bannerCalls += 1; },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn, ms) => { if (!ms) fn(); return 1; },
    clearTimeout() {},
    URLSearchParams,
    fetch: async (url) => {
      if (url.includes('/state')) {
        stateCalls += 1;
        const next = queue.shift();
        if (!next) throw new Error('unexpected state fetch');
        return next;
      }
      if (url.includes('/amend')) {
        amendCalls += 1;
        const next = amendQueue.shift();
        if (!next) throw new Error('unexpected amend fetch');
        return next;
      }
      return { ok: true, status: 200, json: async () => ({ connected: false }) };
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  await new Promise(r => setImmediate(r));
  const CTR = sandbox.CTR;
  CTR._retryDelayMs = 0;
  CTR.status = { connected: true, selected: '1', accounts: [{ id: '1', live: false }] };
  CTR.enabled = true;
  CTR.mode = true;

  const okResp = () => ({ ok: true, status: 200, json: async () => ({ balance: 10000, equity: 10000, positions: [], orders: [] }) });
  const bad502 = () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('HTML'); } });
  const auth401 = () => ({ ok: false, status: 401, json: async () => ({ error: 'Expired', reconnect: true }) });

  // 1. Initial successful poll
  queue.push(okResp());
  await CTR.refresh();
  assert.equal(CTR.err, '');
  assert.equal(CTR.reconnecting, false);
  assert.equal(CTR._pollFails, 0);
  assert.ok(CTR.state);

  // 2. Single 502 followed by 200 retry succeeds quietly
  stateCalls = 0;
  queue.push(bad502(), okResp());
  await CTR.refresh();
  assert.equal(stateCalls, 2);
  assert.equal(CTR.err, '');
  assert.equal(CTR.reconnecting, false);
  assert.equal(CTR._pollFails, 0);

  // 3. Transient 502 cycles inside 25s grace keep err cleared and mark reconnecting
  queue.push(bad502(), bad502());
  await CTR.refresh();
  assert.equal(CTR._pollFails, 1);
  assert.equal(CTR.reconnecting, true);
  assert.equal(CTR.err, '');
  assert.match(CTR.acctLine(), /Syncing…/);
  assert.doesNotMatch(CTR.acctLine(), /data-ctr-stale="1"/);

  queue.push(bad502(), bad502());
  await CTR.refresh();
  assert.equal(CTR._pollFails, 2);
  assert.equal(CTR.reconnecting, true);
  assert.equal(CTR.err, '');

  // 4. Once >= 3 failed cycles AND >= 25s since lastUpdatedAt, banner surfaces
  CTR.lastUpdatedAt = Date.now() - 26000;
  bannerCalls = 0;
  queue.push(bad502(), bad502());
  await CTR.refresh();
  assert.equal(CTR._pollFails, 3);
  assert.equal(CTR.err, 'Reconnecting to PROTrader server…');
  assert.ok(bannerCalls >= 1);

  // 5. Recovery clears err, resets flags, and toasts reconnection
  queue.push(okResp());
  await CTR.refresh();
  assert.equal(CTR.err, '');
  assert.equal(CTR.reconnecting, false);
  assert.equal(CTR._pollFails, 0);
  assert.ok(toasts.some(t => /reconnected/i.test(t)));

  // 6. Idempotent trade-management actions retry transient 502 and succeed
  amendCalls = 0;
  amendQueue.push(bad502(), { ok: true, status: 200, json: async () => ({ state: 'amended', sl: '1.0830' }) });
  const amendRes = await CTR.api('/amend', { clientActionId: 'a1' }, { retryTransient: true });
  assert.equal(amendCalls, 2);
  assert.equal(amendRes.state, 'amended');

  // 7. Auth reconnect failure logs out immediately without waiting for grace
  queue.push(auth401());
  await CTR.refresh();
  assert.equal(CTR.mode, false);
  assert.ok(toasts.some(t => /Expired/.test(t)));
});

/* ── 4. CandleStore LRU & fallback (Task 1.3) ── */

test('ProTraderCandleStore enforces bounded LRU eviction and gracefully falls back without IndexedDB', async () => {
  const store = CandleStore.createStore({ indexedDB: null, maxEntries: 3 });
  assert.equal((await store.stats()).backend, 'memory');
  await store.put('A', '15m', [[1000, 1, 2, 0.5, 1.5]], { src: 'Deriv' });
  await store.put('B', '15m', [[1000, 1, 2, 0.5, 1.5]]);
  await store.put('C', '15m', [[1000, 1, 2, 0.5, 1.5]]);
  // Touch A so B becomes least-recently-used
  const gotA = await store.get('A', '15m');
  assert.equal(gotA.bars.length, 1);
  assert.equal(gotA.meta.src, 'Deriv');
  await store.put('D', '15m', [[1000, 1, 2, 0.5, 1.5]]);
  assert.equal((await store.stats()).count, 3);
  assert.equal(await store.get('B', '15m'), null, 'LRU entry B must be evicted');
  assert.ok(await store.get('A', '15m'));
  assert.ok(await store.get('D', '15m'));
  await store.clear();
  assert.equal((await store.stats()).count, 0);

  // Default maxEntries is 60
  assert.equal(CandleStore.MAX_ENTRIES, 60);
});

/* ── 5. DecisionDNA JS module (Tasks 3.4, 3.6, 3.8, 3.9) ── */

test('ProTraderDNA supports guest fallback, emotion consent gating, process/PnL separation, and mode-isolated dashboard', async () => {
  DNA._resetLocalForTest();
  DNA.setEmotionalConsent(false);
  const created = await DNA.createDecision({
    account_mode: 'paper',
    symbol: 'frxEURUSD',
    timeframe: '15m',
    side: 'buy',
    pre_trade: { reason: 'Zone bounce', sl: 1.08, risk_pct: 1.0, emotion: 'FOMO' },
    trade_snapshot: { entry: 1.085, sl0: 1.08, tp0: 1.095, bars: Array.from({ length: 300 }, (_, i) => [1700000000 + i * 900, 1.08, 1.09, 1.07, 1.085]) },
  });
  assert.equal(created.ok, true);
  assert.equal(created.decision.pre_trade.emotion, undefined, 'emotion stripped without consent');
  assert.equal(created.decision.trade_snapshot.bars.length, 250, 'bars capped at 250');

  await DNA.addEvent(created.id, 'sl_modified', { widened: true });
  const reviewed = await DNA.submitReview(created.id, { pnl: 250, r_multiple: 2.5, reflection: 'Moved stop wider and got lucky.' });
  assert.ok(reviewed.review.serious_violations.includes('stop_widened'));
  assert.ok(reviewed.review.process_score <= 45, 'Serious violation caps score despite profit');

  const dnaPaper = await DNA.getDnaProfile('paper');
  assert.equal(dnaPaper.sample_size, 1);
  assert.equal(dnaPaper.insufficient_data, true);
  assert.equal((await DNA.getDnaProfile('replay')).sample_size, 0, 'Replay mode strictly isolated');

  await DNA.setInterventionFlag('excessive_risk', false);
  const dnaAfter = await DNA.getDnaProfile('paper');
  assert.equal(dnaAfter.interventions.find(i => i.key === 'excessive_risk').enabled, false);
});

/* ── 6. Support & Privacy JS module (Tasks 2.2, 2.4, 2.5) ── */

test('ProTraderTrust buildDiagnostics enforces strict allowlist with zero secret/balance leakage', () => {
  const diag = Trust.buildDiagnostics({
    appVersion: 'v2.1',
    symbol: 'frxEURUSD',
    timeframe: '15m',
    token: 'SECRET_TOKEN_123',
    apiKey: 'AIzaSECRET_KEY',
    balance: 99999,
    email: 'private@example.com',
    cookie: 'pt_session=xyz',
  });
  const dump = JSON.stringify(diag);
  assert.deepEqual(Object.keys(diag).sort(), [...Trust.ALLOWED_DIAG_KEYS].sort());
  for (const forbidden of ['SECRET_TOKEN_123', 'AIzaSECRET_KEY', '99999', 'private@example.com', 'pt_session']) {
    assert.equal(dump.includes(forbidden), false, 'Forbidden value leaked: ' + forbidden);
  }
});

/* ── 7. Unified Academy Catalog JSON (Tasks 6.1 & 6.2) ── */

test('academy-catalog.json consolidates all lessons, 10 ARIA gates, 14 Laws, Oracle concepts, and Sentinel strategies', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'static/academy-catalog.json'), 'utf8'));
  assert.equal(catalog.meta.ariaGateCount, 10);
  assert.equal(catalog.meta.ariaLawCount, 14);
  assert.equal(catalog.ariaGates.length, 10);
  assert.equal(catalog.ariaLaws.length, 14);

  const ids = new Set(catalog.lessons.map(l => l.id));
  assert.equal(ids.size, catalog.lessons.length, 'Lesson IDs must be unique');
  for (const legacy of ['structure', 'bos', 'zones', 'liquidity', 'invalidation', 'fib', 'candles']) {
    assert.ok(catalog.lessons.some(l => l.source === 'CP_LESSONS' && l.legacyId === legacy), 'Missing CP_LESSONS ' + legacy);
  }
  for (let i = 1; i <= 7; i++) {
    assert.ok(catalog.lessons.some(l => l.source === 'DEEPLINK_LESSONS' && l.legacyId === String(i)), 'Missing DEEPLINK ' + i);
  }
  assert.ok(catalog.lessons.some(l => l.source === 'LessonPractice' && l.legacyId === 'explain-idea'));
  assert.ok(catalog.oracleConcepts.some(c => c.id === 'pt.oracle.regime_classification'));
  assert.ok(catalog.oracleConcepts.some(c => c.id === 'pt.oracle.weekend_study'));
  assert.ok(catalog.sentinelStrategies.length >= 2);
  assert.ok(catalog.detectorLessonLinks.stop_widened.includes('pt.law.11'));
});
