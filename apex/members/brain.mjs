/* The APEX that members' accounts follow.

   It is a second APEX in the same process, on its own practice book: the owner's modes, switches and accounts do not reach
   it, and it does not reach the owner's. It trades only the five markets cTrader has and does not use Gemini. It holds no
   member details and sends no orders: it tells PROTrader (apex_follow.py) what it has open, where the stop is now, and
   what it closed. PROTrader places and manages the trade on each member's own account.

   The whole book goes over every time, so a lost message is repaired by the next one. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MARKETS = ['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD'];
const BEAT_MS = 10_000, KEEP_CLOSED = 40;

export function buildMembersApex({ ApexCoordinator, dir, closedOnly = true }) {
  fs.mkdirSync(dir, { recursive: true });
  /** No key file, no Gemini, no broker: the practice book only. */
  class MembersApex extends ApexCoordinator {
    loadLocalEnv() { return {}; }
    saveLocalEnv() {}
    async configureIntegrations() {}
    linkCtraderAccount() {}
    selectManagedAccount() { return false; }
    startCtraderReconcileLoop() {}
    broadcastUpdate() {}                     // nobody watches its screen
    scheduleBroadcast() {}
  }
  const was = { dir: process.env.APEX_DATA_DIR, key: process.env.GEMINI_API_KEY };
  let apex;
  try {
    process.env.APEX_DATA_DIR = dir; delete process.env.GEMINI_API_KEY;
    apex = new MembersApex();
  } finally {
    if (was.dir === undefined) delete process.env.APEX_DATA_DIR; else process.env.APEX_DATA_DIR = was.dir;
    if (was.key !== undefined) process.env.GEMINI_API_KEY = was.key;
  }
  for (const p of apex.execution.positions) p.openedMs ??= p.openedAt * 1000;      // from before a restart: never taken for new
  apex.autopilotAllSymbols = true; apex.enabledSymbols = new Set(MARKETS); apex.autoSwitchFocus = false;
  apex.execution.setExecutionMode('AUTOPILOT');
  apex.execution.updateRiskConfig({ requireClosedCandle: closedOnly });
  const add = apex.journal.addEntry.bind(apex.journal);
  apex.journal.addEntry = (e) => {            // the finished trade keeps the name of the position it was
    if (e.action === 'EXECUTED') { const p = apex.execution.positions.find((x) => x.symbol === e.symbol); if (p) Object.assign(e, { pos: p.id, openedMs: p.openedMs ?? Date.now(), closedMs: Date.now(), stop0: p.originalStopLoss, half: Boolean(p.tp1Hit) }); }
    add(e);
  };
  return apex;
}

const side = (d) => (d === 'SELL' ? 'sell' : 'buy');

/** Names the build that decides the trades. The members' page only quotes a test result for the build it was made with. */
export function buildId(dist = new URL('../server/dist/', import.meta.url)) {
  const h = crypto.createHash('sha256');
  for (const d of ['agents', 'engine']) for (const f of fs.readdirSync(new URL(`${d}/`, dist)).filter((n) => n.endsWith('.js')).sort()) h.update(f).update(fs.readFileSync(new URL(`${d}/${f}`, dist), 'utf8').replace(/\n\/\/# sourceMappingURL.*$/, ''));
  return h.digest('hex').slice(0, 12);
}

/** What PROTrader needs to know, and nothing else. */
export function book(apex, prices = new Map(), build = '') {
  const x = apex.execution, p = x.portfolio, now = Date.now();
  return {
    at: now, build, live: Boolean(p.derivConnected) && p.feedSource === 'DERIV_LIVE', closedOnly: Boolean(x.riskConfig.requireClosedCandle),
    stopped: p.killSwitchEngaged ? 'day' : '', tradesToday: p.todayTrades,
    open: x.positions.map((q) => ({ id: q.id, symbol: q.symbol, side: side(q.direction), entry: q.entryPrice, stop0: q.originalStopLoss, stop: q.stopLoss,
      tp1: q.takeProfit1, tp2: q.takeProfit2, half: Boolean(q.tp1Hit), opened: q.openedMs ?? q.openedAt * 1000, r: q.rMultiple, setup: String(q.setupName ?? '').replace(' (Limit Fill)', '') })),
    waiting: x.pendingOrders.map((o) => ({ symbol: o.symbol, side: side(o.direction), price: o.limitPrice })),
    closed: apex.journal.getEntries().filter((e) => e.pos && e.action === 'EXECUTED').slice(0, KEEP_CLOSED)
      .map((e) => ({ id: e.pos, symbol: e.symbol, side: side(e.direction), entry: e.entryPrice, exit: e.exitPrice, stop0: e.stop0, r: e.rMultiple, half: e.half, opened: e.openedMs, closed: e.closedMs })),
    prices: Object.fromEntries(prices),
  };
}

/** Changes that a member's account has to follow at once. */
const mark = (b) => JSON.stringify([b.live, b.stopped, b.open.map((p) => [p.id, p.stop, p.half]), b.closed[0]?.id, b.waiting.length]);

export async function startMembers({ ApexCoordinator, dir, send, beatMs = BEAT_MS, log = console }) {
  const apex = buildMembersApex({ ApexCoordinator, dir, closedOnly: process.env.APEX_MEMBERS_OPEN_CANDLE !== '1' }), prices = new Map();
  const build = buildId();
  let last = '', busy = false, again = false, stopped = false;
  async function push(force) {
    if (busy) { again = true; return; }
    const b = book(apex, prices, build), m = mark(b);
    if (!force && m === last) return;
    busy = true;
    try { await send(b); last = m; } catch (e) { last = ''; if (!push.said) { push.said = true; log.error?.('APEX for members: PROTrader did not take the book', e?.message ?? e); } }
    finally { busy = false; if (again && !stopped) { again = false; void push(false); } }
  }
  const cb = apex.derivFeed.callbacks, tick = cb.onCandleUpdate;
  cb.onCandleUpdate = (sym, candle) => {
    if (!MARKETS.includes(sym)) return;
    prices.set(sym, candle.close);
    tick(sym, candle);
    const fresh = apex.execution.positions.filter((p) => !p.openedMs);
    if (fresh.length) { for (const p of fresh) p.openedMs = Date.now(); apex.persistRuntimeState(); }
    void push(false);
  };
  const connect = apex.derivFeed.connect.bind(apex.derivFeed);
  apex.derivFeed.connect = () => connect(MARKETS);
  await apex.init();
  apex.setFeedSource('DERIV_LIVE');
  const beat = setInterval(() => void push(true), beatMs); beat.unref?.();
  await push(true);
  return { apex, prices, push, stop() { stopped = true; clearInterval(beat); apex.stopLiveOpportunityHunter?.(); apex.derivFeed.disconnect(); } };
}

/** Over the loopback to PROTrader, with the secret both were started with. */
export function toProTrader(url, token) {
  return async (b) => {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 8000);
    try {
      const r = await fetch(`${url.replace(/\/$/, '')}/api/apex/follow/internal/book`, { method: 'POST', signal: stop.signal,
        headers: { 'Content-Type': 'application/json', 'X-Apex-Internal-Token': token }, body: JSON.stringify(b) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } finally { clearTimeout(t); }
  };
}

export const membersDir = (base) => path.join(base || '/var/data', 'apex-members');
