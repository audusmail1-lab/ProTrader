/* Repairs to the APEX engine, kept outside its build.

   APEX is delivered as built files (apex/server/dist), so a repair made in them is lost at the next build. These are put
   on when the engine starts (apex/run.mjs), on its classes, by name. If a new build renames something, that repair is
   reported as "not on" and the engine still runs as built: `report` says which ones are on, and tests/apex-fixes.test.mjs
   checks each one against the build in the repository.

   1 prices     a trade is judged on prices that came after it, not on the whole candle it was opened in
   2 limits     on a broker account a limit order is sent when price gets there (it was kept inside APEX and never sent)
   3 spread     practice trades pay the spread, as real ones do
   4 day        the automatic daily stop ends with the day; a kill switch pressed by hand stays
   5 examples   the example trades APEX ships with are not counted as results
   6 news       the news pause uses the real calendar, not fixed daily hours
   7 markets    on a broker account APEX does not set trades on markets that account cannot trade                     */

export const report = { on: [], off: [] };

const isLive = (engine) => engine.portfolio?.feedSource === 'DERIV_LIVE';
const isBroker = (engine) => Boolean(engine.portfolio?.activeAccountKind) && engine.portfolio.activeAccountKind !== 'paper';
const isExample = (e) => String(e?.id ?? '').startsWith('jrn-seed-');
const AUTO_STOP = 'Auto Circuit Breaker';
const GAP_MS = 90_000;

/** Wraps `proto[name]`, or says that it could not. `make` gets the original and returns the replacement. */
function wrap(fix, proto, names, make) {
  const missing = names.filter((n) => typeof proto?.[n] !== 'function');
  if (missing.length) { report.off.push(`${fix} (${missing.join(', ')} not found)`); return; }
  const next = make(proto);
  for (const n of names) if (next[n]) proto[n] = next[n];
  report.on.push(fix);
}

export function applyFixes({ ExecutionEngine, ApexCoordinator, JournalLearner, MacroNewsShield, getTypicalSpread }) {
  if (ExecutionEngine.prototype.__ptFixed) return report;
  Object.defineProperty(ExecutionEngine.prototype, '__ptFixed', { value: true });
  const spreadOf = (s) => { const v = getTypicalSpread?.(s); return Number.isFinite(v) && v > 0 ? v : 0; };

  // 1 + 2: what the market did since the last price, and limit orders
  wrap('prices', ExecutionEngine.prototype, ['processMarketCandle'], (p) => {
    const was = p.processMarketCandle;
    return {
      processMarketCandle(symbol, candle, atr, tech, isBarClose = false, policy) {
        if (!isLive(this)) return was.call(this, symbol, candle, atr, tech, isBarClose, policy);   // replay hands over whole candles
        const seen = (this.__seen ??= new Map()), before = seen.get(symbol), now = Date.now(), at = candle.close;
        const open = this.positions.find((x) => x.symbol === symbol);
        const from = before?.price ?? open?.currentPrice ?? at;
        seen.set(symbol, { price: at, ms: now });
        const step = { ...candle, open: from, high: Math.max(from, at), low: Math.min(from, at), close: at };
        const filled = this.__limits?.(symbol, step, isBarClose);
        if (filled !== undefined) { step.open = filled; step.high = Math.max(filled, at); step.low = Math.min(filled, at); }   // only what came after the fill
        // After a gap a stop fills where the market is, not where the stop was.
        if (open && !open.brokerPositionId && now - (before?.ms ?? 0) > GAP_MS) {
          const past = open.direction === 'SELL' ? at > open.stopLoss : at < open.stopLoss;
          if (past) open.stopLoss = at;
        }
        // The engine's own look at its limit orders is kept out of it: it would fill them again, its own way.
        const resting = this.pendingOrders; this.pendingOrders = [];
        try { return was.call(this, symbol, step, atr, tech, isBarClose, policy); }
        finally { this.pendingOrders = resting.concat(this.pendingOrders); }
      },
    };
  });

  wrap('limits', ExecutionEngine.prototype, ['placeLimitOrder', 'executeApprovedPlan'], (p) => {
    const place = p.placeLimitOrder;
    /** Takes this market's limit orders off the engine's own list before it looks: it fills them on prices from before
        they were set, and on a broker account it fills them without telling the broker. */
    p.__limits = function (symbol, step, isBarClose) {
      const mine = this.pendingOrders.filter((o) => o.symbol === symbol);
      if (!mine.length) return;
      const keep = [], broker = isBroker(this), cost = broker ? 0 : spreadOf(symbol);
      let filled;
      for (const o of mine) {
        const reached = o.direction === 'SELL' ? step.high >= o.limitPrice + cost : step.low <= o.limitPrice - cost;
        const free = !this.positions.some((x) => x.symbol === symbol) && !this.portfolio.killSwitchEngaged
          && this.positions.length < this.riskConfig.maxConcurrentPositions && this.portfolio.todayTrades < this.riskConfig.maxDailyTrades;
        const alive = o.direction === 'SELL' ? step.close < o.stopLoss : step.close > o.stopLoss;
        if (reached && broker && !alive) continue;                         // already past the stop: nothing to send
        if (reached && free) {
          const plan = { ...(o.plan ?? {}), symbol: o.symbol, direction: o.direction, setupName: o.setupName, entryPrice: o.limitPrice,
            stopLoss: o.stopLoss, takeProfit1: o.takeProfit1, takeProfit2: o.takeProfit2, lotSize: o.lotSize, riskDollars: o.riskDollars, entryType: 'LIMIT' };
          const order = { plan: { ...plan, setupName: `${o.setupName} (Limit Fill)` }, decision: { ...(o.decision ?? {}), id: o.decisionId },
            ariaScore: o.ariaScore, session: o.session, oracleAgreed: o.oracleAgreed, candleTime: step.time };
          if (broker) (this.__reached ??= []).push(order);                 // the coordinator sends it, once
          else { this.executeApprovedPlan({ ...order, __limit: true }); this.__opened = true; filled = o.limitPrice; }
          continue;
        }
        if (isBarClose) o.expiresInBars -= 1;
        if (o.expiresInBars > 0) keep.push(o);
      }
      this.pendingOrders = [...this.pendingOrders.filter((o) => o.symbol !== symbol), ...keep];
      return filled;
    };
    return {
      placeLimitOrder(params) {
        const order = place.call(this, params), kept = this.pendingOrders.find((o) => o.id === order.id) ?? order;
        kept.plan = params.plan; kept.decision = { id: params.decision?.id };
        return order;
      },
    };
  });

  wrap('spread', ExecutionEngine.prototype, ['executeApprovedPlan'], (p) => {
    const was = p.executeApprovedPlan;
    return {
      executeApprovedPlan(params) {
        const paid = params.brokerFill || params.__limit || !isLive(this) ? 0 : spreadOf(params.plan.symbol);
        if (!paid) return was.call(this, params);
        const plan = { ...params.plan, entryPrice: params.plan.entryPrice + (params.plan.direction === 'SELL' ? -paid : paid) };
        return was.call(this, { ...params, plan });
      },
    };
  });

  wrap('day', ExecutionEngine.prototype, ['ensureUtcDayFresh', 'setKillSwitch'], (p) => {
    const was = p.ensureUtcDayFresh;
    return {
      ensureUtcDayFresh(nowMs) {
        const rolled = was.call(this, nowMs);
        if (rolled && this.portfolio.killSwitchEngaged && String(this.portfolio.killSwitchReason ?? '').startsWith(AUTO_STOP)) {
          this.setKillSwitch(false);
          this.recomputePortfolio?.();
        }
        return rolled;
      },
    };
  });

  wrap('examples', JournalLearner.prototype, ['getEntries', 'hydrate', 'computeAnalytics'], (p) => {
    const clean = new WeakSet(), out = {};
    const purge = (j) => { if (clean.has(j) || !Array.isArray(j.entries)) return; j.entries = j.entries.filter((e) => !isExample(e)); clean.add(j); };
    for (const n of ['getEntries', 'computeAnalytics']) { const was = p[n]; out[n] = function (...a) { purge(this); return was.apply(this, a); }; }
    const hydrate = p.hydrate; out.hydrate = function (...a) { const r = hydrate.apply(this, a); clean.delete(this); purge(this); return r; };
    return out;
  });

  wrap('news', MacroNewsShield.prototype, ['seedDailyMacroCalendar', 'loadProTraderEconCalendar', 'evaluateForSymbol'], (p) => {
    const load = p.loadProTraderEconCalendar, look = p.evaluateForSymbol;
    const byHand = (e) => String(e?.id ?? '').startsWith('news-man-');
    return {
      seedDailyMacroCalendar() { this.events = []; },                      // those four hours were made up
      loadProTraderEconCalendar() { this.events = (this.events ?? []).filter(byHand); load.call(this); this.__newsDay = new Date().toISOString().slice(0, 10); },
      evaluateForSymbol(symbol, ...rest) {
        if (this.__newsDay !== new Date().toISOString().slice(0, 10)) this.loadProTraderEconCalendar();
        return look.call(this, symbol, ...rest);
      },
    };
  });

  wrap('markets', ApexCoordinator.prototype, ['evaluateSymbolDesk', 'dispatchPlanExecution', 'flushBrokerSyncActions'], (p) => {
    const look = p.evaluateSymbolDesk, send = p.dispatchPlanExecution, flush = p.flushBrokerSyncActions;
    return {
      evaluateSymbolDesk(symbol, allowAutoExecute, ...rest) {
        const canTrade = !isBroker(this.execution) || this.ctrader?.isSymbolSupported?.(symbol) !== false;
        return look.call(this, symbol, Boolean(allowAutoExecute) && canTrade, ...rest);
      },
      /** One order at a time in a market: a second one waits for the first answer, and is dropped, not queued. */
      async dispatchPlanExecution(params) {
        const busy = (this.__sending ??= new Set()), s = params.plan.symbol;
        if (busy.has(s) || this.execution.getPositions().some((x) => x.symbol === s)) return false;
        busy.add(s);
        try { return await send.call(this, params); } finally { busy.delete(s); }
      },
      async flushBrokerSyncActions() {
        if (this.execution.__opened) { this.execution.__opened = false; this.persistRuntimeState?.(); }
        for (const o of (this.execution.__reached ?? []).splice(0)) {
          await this.dispatchPlanExecution({ ...o, sourceLabel: 'LIMIT REACHED', playbookLabel: o.plan.setupName });
        }
        return flush.call(this);
      },
    };
  });
  return report;
}

export async function install() {
  const at = (f) => new URL(`../server/dist/${f}`, import.meta.url).href;
  const [exec, coord, journal, news, smc] = await Promise.all(['engine/executionEngine.js', 'engine/apexCoordinator.js',
    'engine/journalLearner.js', 'engine/newsShield.js', 'engine/smcEngine.js'].map((f) => import(at(f))));
  return applyFixes({ ExecutionEngine: exec.ExecutionEngine, ApexCoordinator: coord.ApexCoordinator, JournalLearner: journal.JournalLearner,
    MacroNewsShield: news.MacroNewsShield, getTypicalSpread: smc.getTypicalSpread });
}
