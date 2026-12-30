/* PROP PAPER: a practice prop challenge, counted from Paper trades.
   The sums are the server's own for a broker account (prop_engine.py: recalculate_floors, the daily reset, trading days, best day),
   so practice and the real thing are judged alike. tests/fixtures_prop_paper.json holds random trading histories with the Python
   engine's answers; tests/prop-paper.test.cjs and tests/test_prop_paper.py keep the two in step.
   Pure functions: no DOM, and nothing here can open or close a trade. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PROP_PAPER = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const num = (v, d) => { const n = v == null || v === '' || typeof v === 'boolean' ? NaN : +v; return Number.isFinite(n) ? n : d; };

  /* ── the firm's day: a whole number that goes up by one at each reset, in the firm's own time zone ── */
  const FMT = new Map(), DAYS = new Map();
  function clock(ms, tz) {
    let f = FMT.get(tz);
    if (!f) {
      const o = {hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'};
      try { f = new Intl.DateTimeFormat('en-US', Object.assign({timeZone: tz}, o)); } catch (_) { f = new Intl.DateTimeFormat('en-US', Object.assign({timeZone: 'UTC'}, o)); }
      FMT.set(tz, f);
    }
    const p = {}; for (const x of f.formatToParts(ms)) p[x.type] = +x.value;
    return p;
  }
  function resetSeconds(text) {
    const p = String(text || '0').split(':').map(Number), part = (i, top) => Number.isFinite(p[i]) ? Math.max(0, Math.min(top, Math.floor(p[i]))) : 0;
    return p.some(x => !Number.isFinite(x)) ? 0 : part(0, 23) * 3600 + part(1, 59) * 60 + part(2, 59);
  }
  function dayOf(ms, tz, reset) {
    const at = resetSeconds(reset), zone = tz || 'UTC', key = at % 900 ? '' : `${zone}|${at}|${Math.floor(ms / 9e5)}`;      // every time zone moves in quarter hours
    if (key && DAYS.has(key)) return DAYS.get(key);
    const p = clock(ms, zone), day = Date.UTC(p.year, p.month - 1, p.day) / 864e5 - (p.hour * 3600 + p.minute * 60 + p.second < at ? 1 : 0);
    if (key) { if (DAYS.size > 40000) DAYS.clear(); DAYS.set(key, day); }
    return day;
  }

  /* ── prop_engine.recalculate_floors: where the two limits stand, and how much room is left ── */
  function floors(s, r) {
    const start = Math.max(.01, num(s.initial, 1e5)), bal = num(s.balance, start), eq = num(s.equity, bal), dayBal = num(s.dayBalance, bal), dayEq = num(s.dayEquity, dayBal);
    const topBal = Math.max(num(s.topBalance, start), bal, start), topEq = Math.max(num(s.topEquity, start), eq, start), topEnd = Math.max(num(s.topDayEnd, start), start);
    const buffer = Math.max(0, Math.min(95, num(r.buffer, 20))) / 100, from = r.basis === 'max_of_balance_equity' ? Math.max(dayBal, dayEq) : dayBal;
    const dailyLimit = (r.basis === 'initial_balance' || r.amountBasis === 'initial_balance' ? start : from) * Math.max(0, num(r.dailyPct, 5)) / 100, maxLimit = start * Math.max(0, num(r.maxPct, 10)) / 100;
    const top = r.model === 'TRAILING_HWM_BALANCE' ? topBal : r.model === 'TRAILING_HWM_EQUITY' ? topEq : r.model === 'TRAILING_LOCK_AT_INITIAL' ? Math.max(topEq, topBal) : r.model === 'EOD_TRAILING' ? topEnd : start;
    const dailyFloor = from - dailyLimit, maxFloor = r.model === 'TRAILING_LOCK_AT_INITIAL' ? Math.min(start, top - maxLimit) : top - maxLimit;
    const dailyUsed = Math.max(0, from - eq), maxUsed = Math.max(0, top - eq), dailyRoom = eq - dailyFloor, maxRoom = eq - maxFloor;
    return {
      dailyLimit, dailyFloor, dailyUsed, dailyRoom, maxLimit, maxFloor, maxUsed, maxRoom, topBalance: topBal, topEquity: topEq, topDayEnd: topEnd,
      safeRoom: Math.min(dailyRoom - dailyLimit * buffer, maxRoom - maxLimit * buffer),
      used: Math.max(dailyLimit > 0 ? dailyUsed / dailyLimit : 0, maxLimit > 0 ? maxUsed / maxLimit : 0) * 100,
      out: dailyRoom <= 0 || maxRoom <= 0,
    };
  }

  /* ── one attempt, from its first trade to now ──
     x.initial   the challenge size            x.since  when the attempt began (ms)
     x.fills     [{t, pnl}] closed results of trades opened since then, partial closes included
     x.spans     [{from, to}] when each of those trades was open (to: Infinity while it still is)
     x.rules     {model, basis, amountBasis, dailyPct, maxPct, minDayPct, consistencyPct, buffer, tz, reset}
     ledger() reads what has closed; it only changes when a trade opens or closes. standing() adds this moment:
     x.now (ms), x.floating (what the open trades stand at), x.peak (the highest equity seen, when known), x.out (a limit seen
     touched while the app was open: {t, kind}). */
  function ledger(x) {
    const r = x.rules || {}, start = Math.max(.01, num(x.initial, 1e5)), day = ms => dayOf(ms, r.tz, r.reset);
    const fills = (x.fills || []).filter(f => f && Number.isFinite(f.t) && Number.isFinite(f.pnl)).sort((a, b) => a.t - b.t);
    const opens = (x.spans || []).map(s => s.from).sort((a, b) => a - b), ends = (x.spans || []).map(s => s.to).sort((a, b) => a - b);
    const L = {rules: r, start, bal: start, dayBalance: start, topBalance: start, topDayEnd: start, day: day(x.since), tradedToday: 0, days: 0, best: 0, out: null, trades: fills.length};
    let o = 0, e = 0;
    for (const f of fills) {
      const d = day(f.t); if (d > L.day) closeDay(L, d);
      L.bal += f.pnl; L.tradedToday++; L.topBalance = Math.max(L.topBalance, L.bal);
      /* Closed results alone settle it only while nothing else was open: another trade's open profit counts for a firm, and what
         it stood at back then is not known. The open account is watched live instead (see x.out). */
      while (o < opens.length && opens[o] < f.t) o++;
      while (e < ends.length && ends[e] <= f.t) e++;
      if (!L.out && o - e <= 0) { const l = floors({initial: start, balance: L.bal, dayBalance: L.dayBalance, topBalance: L.topBalance, topDayEnd: L.topDayEnd}, r); if (l.out) L.out = {t: f.t, kind: l.maxRoom <= 0 ? 'max' : 'daily'}; }
    }
    return L;
  }
  function closeDay(L, next) {
    const r = L.rules, p = L.bal - L.dayBalance; L.best = Math.max(L.best, p);
    if (r.minDayPct > 0 ? p >= L.start * r.minDayPct / 100 : L.tradedToday > 0) L.days++;
    if (r.model === 'EOD_TRAILING') L.topDayEnd = Math.max(L.topDayEnd, L.bal);
    L.dayBalance = L.bal; L.tradedToday = 0; L.day = next;
  }
  function standing(closed, x) {
    const L = Object.assign({}, closed), r = L.rules, d = dayOf(x.now, r.tz, r.reset); if (d > L.day) closeDay(L, d);
    const equity = L.bal + num(x.floating, 0), l = floors({initial: L.start, balance: L.bal, equity, dayBalance: L.dayBalance, topBalance: L.topBalance, topEquity: Math.max(L.topBalance, num(x.peak, 0)), topDayEnd: L.topDayEnd}, r);
    const net = L.bal - L.start, best = Math.max(L.best, L.bal - L.dayBalance), cap = num(r.consistencyPct, 0), seen = x.out && Number.isFinite(x.out.t) && (!L.out || x.out.t < L.out.t) ? x.out : L.out;
    return Object.assign(l, {
      initial: L.start, balance: L.bal, equity, dayBalance: L.dayBalance, net, days: L.days, trades: L.trades, bestDay: best,
      share: net > 0 ? best / net * 100 : cap > 0 && best > 0 ? 100 : 0, ended: seen || null, today: L.bal - L.dayBalance,
    });
  }
  const attempt = x => standing(ledger(x), x);

  /* The server's words for it (prop_engine.classify_status). */
  const status = (a, locked) => a.ended || a.out ? 'breached' : locked ? 'locked' : a.used >= 85 || a.safeRoom <= 0 ? 'danger' : a.used >= 70 ? 'caution' : 'safe';

  return {dayOf, floors, ledger, standing, attempt, status};
});
