/* The trading day: the rules behind the Today card, with no screen code (window.DAYCORE).
   Limits, day results, streaks, measured playbook rules, costs and review figures. Every number
   comes from the trader's own records; what is not known stays null and is shown as unknown.
   The limit rules mirror trading_day.py: both run tests/fixtures/day_limits.json. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DAYCORE = api;
}(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const UNDO_MS = 600000, HOUSE_LOSS = 3;
  const ACTIONS = ['warn', 'reason', 'lock'];
  const OFF = () => ({maxTrades: null, lossPct: null, profitPct: null, hours: {on: false, from: '08:00', to: '17:00', days: [1, 2, 3, 4, 5]}, action: 'lock'});
  const ROUTINE = () => [
    {id: 'news', kind: 'news', text: "Check today's news"},
    {id: 'playbook', kind: 'playbook', text: 'Read your playbook'},
    {id: 'htf', kind: 'htf', text: 'Look at a higher timeframe (1H or above)'},
    {id: 'focus', kind: 'focus', text: "Write today's focus"},
  ];
  const NO_TRADE = ['No setup came', 'Conditions were poor', 'Away from the screen', 'Chose to rest'];
  const num = v => { if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null; const n = +v; return Number.isFinite(n) ? n : null; };
  const clone = o => JSON.parse(JSON.stringify(o));

  /* ── the trader's clock ── */
  const FMT = {};
  function parts(ms, tz) {
    const k = tz || 'UTC';
    let f = FMT[k];
    if (!f) {
      const opt = {hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short'};
      try { f = new Intl.DateTimeFormat('en-GB', Object.assign({timeZone: k}, opt)); } catch (_) { f = new Intl.DateTimeFormat('en-GB', Object.assign({timeZone: 'UTC'}, opt)); }
      FMT[k] = f;
    }
    const o = {}; for (const p of f.formatToParts(ms)) o[p.type] = p.value;
    return {key: `${o.year}-${o.month}-${o.day}`, h: +o.hour, m: +o.minute, s: +o.second, wd: {Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7}[o.weekday]};
  }
  const dayKey = (ms, tz) => parts(ms, tz).key;
  const addDays = (key, n) => new Date(Date.parse(key + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  /* The first millisecond of the trader's day that holds `ms` (searched, so clock changes are handled). */
  function dayStart(ms, tz) {
    const p = parts(ms, tz), key = p.key;
    let t = ms - ((p.h * 60 + p.m) * 60 + p.s) * 1000 - (ms % 1000);
    for (let i = 0; i < 4 && dayKey(t, tz) !== key; i++) t += 3600000;
    while (dayKey(t - 1000, tz) === key) t -= 3600000;
    while (dayKey(t, tz) !== key) t += 60000;
    return t;
  }

  /* ── limits ── */
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  function cleanLimits(raw) {
    const r = raw && typeof raw === 'object' ? raw : {}, out = OFF();
    let n = num(r.maxTrades); if (n != null && n >= 1 && n <= 50 && n === Math.floor(n)) out.maxTrades = n;
    n = num(r.lossPct); if (n != null && n >= 0.1 && n <= HOUSE_LOSS) out.lossPct = +n.toFixed(2);
    n = num(r.profitPct); if (n != null && n >= 0.1 && n <= 100) out.profitPct = +n.toFixed(2);
    const h = r.hours && typeof r.hours === 'object' ? r.hours : {};
    if (HHMM.test(h.from || '') && HHMM.test(h.to || '') && h.from !== h.to) { out.hours.from = h.from; out.hours.to = h.to; out.hours.on = h.on === true; }
    if (Array.isArray(h.days)) { const d = [...new Set(h.days.filter(x => typeof x === 'number' && x >= 1 && x < 8).map(Math.floor))].sort((a, b) => a - b); if (d.length) out.hours.days = d; }
    if (ACTIONS.includes(r.action)) out.action = r.action;
    return out;
  }
  const anyLimit = l => !!(l.maxTrades || l.lossPct || l.profitPct || l.hours.on);
  const mins = s => +s.slice(0, 2) * 60 + +s.slice(3);
  function inHours(h, ms, tz) {
    if (!h.on) return true;
    const p = parts(ms, tz), m = p.h * 60 + p.m, a = mins(h.from), b = mins(h.to);
    if (a < b) return h.days.includes(p.wd) && m >= a && m < b;
    const prev = p.wd === 1 ? 7 : p.wd - 1;
    return (h.days.includes(p.wd) && m >= a) || (h.days.includes(prev) && m < b);
  }
  function slots(h) {
    const s = new Uint8Array(10080);
    if (!h.on) return s.fill(1);
    const a = mins(h.from), b = mins(h.to), end = a < b ? b : b + 1440;
    h.days.forEach(d => { for (let m = a; m < end; m++) s[((d - 1) * 1440 + m) % 10080] = 1; });
    return s;
  }
  /* Would `next` allow something `old` did not? */
  function looser(field, old, next) {
    if (field === 'hours') {
      if (!old.hours.on) return false;
      const a = slots(old.hours), b = slots(next.hours);
      for (let i = 0; i < 10080; i++) if (b[i] && !a[i]) return true;
      return false;
    }
    if (field === 'action') return anyLimit(old) && ACTIONS.indexOf(next.action) < ACTIONS.indexOf(old.action);
    const x = old[field], y = next[field];
    return x != null && (y == null || y > x);
  }
  const FIELDS = ['maxTrades', 'lossPct', 'profitPct', 'hours', 'action'];
  /* Tightening counts now; loosening waits for tomorrow; a mistake can be undone for ten minutes. */
  function changeLimits(prefs, wanted, now, tz, reached) {
    const next = cleanLimits(wanted), old = cleanLimits(prefs.limits), prev = prefs.prev && typeof prefs.prev === 'object' ? prefs.prev : null;
    const undo = !!(prev && !reached && now - (+prev.at || 0) <= UNDO_MS), base = undo ? cleanLimits(prev.limits) : null;
    const eff = clone(old), held = [];
    FIELDS.forEach(f => { if (looser(f, old, next) && !(base && !looser(f, base, next))) held.push(f); else eff[f] = clone({v: next[f]}).v; });
    const out = Object.assign({}, prefs);
    if (JSON.stringify(eff) !== JSON.stringify(old)) out.prev = {limits: undo ? base : old, at: undo ? +prev.at : now};
    out.limits = eff; out.held = held;
    out.pending = held.length ? {from: addDays(dayKey(now, tz), 1), limits: next} : null;
    return out;
  }
  function settle(prefs, now, tz) {
    const p = prefs.pending;
    if (p && p.from && p.from <= dayKey(now, tz)) return Object.assign({}, prefs, {limits: cleanLimits(p.limits), pending: null, held: []});
    return prefs;
  }
  const trim = n => String(+n.toFixed(2));
  /* Which of the trader's own limits a NEW trade would break right now. */
  function reachedLimits(lim, f, now, tz) {
    const out = [], seen = f.hits || [];                 // a loss or profit limit touched earlier today stays reached
    if (lim.maxTrades && num(f.trades) != null && f.trades >= lim.maxTrades) out.push({id: 'trades', text: `You have taken ${f.trades} of ${lim.maxTrades} trades today.`});
    const start = num(f.start), net = num(f.net) || 0;
    const done = num(f.realized) == null ? net : +f.realized;
    if (lim.lossPct && (seen.includes('loss') || (start > 0 && net <= -(start * lim.lossPct / 100) + 0.005))) out.push({id: 'loss', text: `Your daily loss limit (${trim(lim.lossPct)}%) is reached.`});
    if (lim.profitPct && (seen.includes('profit') || (start > 0 && done >= start * lim.profitPct / 100 - 0.005))) out.push({id: 'profit', text: `Your daily target (${trim(lim.profitPct)}%) is reached. Lock it in.`});
    if (!inHours(lim.hours, now, tz)) out.push({id: 'hours', text: `Your trading hours are ${lim.hours.from}–${lim.hours.to}.`});
    return out;
  }

  /* ── one day ── */
  /* Everything the day is judged on: `rec` is what was recorded, `f` what the accounts show
     ({trades, open, answered, breaks}), `routine` the morning steps. */
  function dayView(rec, f, routine, isToday) {
    rec = rec || {}; f = f || {};
    const done = rec.done || {}, prep = routine.map(r => ({...r, at: r.kind === 'focus' ? (rec.focus ? done[r.id] || rec.start || 1 : null) : done[r.id] || null}));
    const ready = prep.length > 0 && prep.every(p => p.at), left = prep.filter(p => !p.at).length;
    const trades = num(f.trades) || 0, open = num(f.open) || 0, answered = num(f.answered) || 0, breaks = num(f.breaks) || 0, closed = Math.max(0, trades - open), toReview = Math.max(0, closed - answered);
    const ended = !!rec.end;
    let result = 'open', why = '';
    if (breaks > 0) { result = 'broken'; why = `${breaks} rule break${breaks === 1 ? '' : 's'}`; }
    else if (trades > 0) {
      if (toReview > 0) { result = isToday ? 'open' : 'broken'; why = `${toReview} trade${toReview === 1 ? '' : 's'} not reviewed`; }
      else if (open > 0) { result = 'open'; why = `${open} still open`; }
      else if (ready) { result = isToday && !ended ? 'open' : 'kept'; why = isToday && !ended ? 'close the day to keep it' : 'prepared, inside your rules, reviewed'; }
      else { result = isToday && !ended ? 'open' : 'neutral'; why = 'traded without finishing your preparation'; }
    } else if (ready && ended) { result = 'kept'; why = rec.noTrade ? `no trade: ${rec.noTrade.toLowerCase()}` : 'prepared and waited'; }
    else { result = isToday ? 'open' : 'neutral'; why = isToday ? '' : 'no trading'; }
    const steps = [
      {id: 'prepare', name: 'Get ready', state: ready ? 'done' : trades > 0 ? 'late' : 'now', note: ready ? 'All done' : `${prep.length - left} of ${prep.length} done`},
      {id: 'trade', name: 'Trade inside your rules', state: breaks ? 'broken' : trades ? (ended ? 'done' : 'on') : ended ? 'skip' : ready ? 'now' : 'todo', note: breaks ? why : trades ? `${trades} trade${trades === 1 ? '' : 's'}, no rule broken` : ended ? 'No trade today' : 'No trade yet'},
      {id: 'review', name: 'Review your trades', state: closed === 0 ? (ended ? 'skip' : 'todo') : toReview ? 'now' : 'done', note: closed === 0 ? 'Nothing to review' : toReview ? `${toReview} to review` : `All ${closed} reviewed`},
      {id: 'close', name: 'Close the day', state: ended ? 'done' : 'todo', note: ended ? (rec.noTrade || 'Closed') : 'When you are finished'},
    ];
    const next = toReview ? 'review' : ended ? null : !ready && trades === 0 ? 'prepare' : open || trades === 0 ? 'trade' : 'close';
    return {prep, ready, left, trades, open, closed, answered, toReview, breaks, ended, result, why, steps, next, count: steps.filter(s => s.state === 'done' || s.state === 'skip').length};
  }
  /* Kept days add one. A broken day spends a saved freeze, or starts again. Days without trading
     leave the streak alone, and a prepared day with no setup counts as kept: waiting is a skill. */
  function streak(days) {
    let cur = 0, best = 0, freeze = 0, run = 0; const saved = [];
    days.slice().sort((a, b) => a.date < b.date ? -1 : 1).forEach(d => {
      if (d.result === 'kept') {
        cur++; run++; if (run % 7 === 0) freeze = 1;
        best = Math.max(best, cur);
      } else if (d.result === 'broken') {
        run = 0;
        if (freeze) { freeze = 0; saved.push(d.date); } else cur = 0;
      }
    });
    return {cur, best, freeze, saved};
  }

  /* ── playbook rules the app can measure ── */
  const CITY = {london: 'ldn', 'new york': 'nyc', ny: 'nyc', tokyo: 'tyo', asia: 'tyo', asian: 'tyo', sydney: 'syd'};
  /* ctx: {rr, riskPct, hasStop, spreadShare, news: 'clear'|'pause'|'soon'|'unknown', open: ['ldn',…], aria: {score,total}} */
  function measure(rule, pb, ctx) {
    if (rule.auto === false) return null;
    const t = String(rule.text || '').toLowerCase(), out = [];
    const add = (ok, why) => out.push({ok, why});
    if (/r\s*:\s*r\b|risk[ -]?(to|\/)[ -]?reward|\b\d+(\.\d+)?\s*r\b|\b1\s*:\s*\d/.test(t) && !/after \d|at \d+(\.\d+)?\s*r\b|breakeven|partial/.test(t)) {
      const m = t.match(/1\s*:\s*(\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.\d+)?)\s*(?::\s*1|r\b)/), need = m ? +m[1] : num(pb && pb.minRR) || 2;
      if (ctx.rr == null) add(null, 'needs a stop and a target'); else add(ctx.rr >= need - 0.05, `${ctx.rr.toFixed(1)}R planned, ${need}R needed`);
    }
    const rk = t.match(/risk[^%\d]{0,24}(\d+(?:\.\d+)?)\s*%/) || t.match(/(\d+(?:\.\d+)?)\s*%[^.]{0,12}risk/);
    if (rk) { if (ctx.riskPct == null) add(null, 'needs a stop'); else add(ctx.riskPct <= +rk[1] + 0.005, `${ctx.riskPct.toFixed(2)}% at risk`); }
    if (/\bnews\b|red[- ]folder|high[- ]impact/.test(t)) {
      if (ctx.news === 'unknown' || ctx.news == null) add(null, 'news for this market is not covered');
      else add(ctx.news !== 'pause', ctx.news === 'pause' ? 'inside your news pause' : ctx.news === 'soon' ? 'news soon, outside your pause' : 'no big news now');
    }
    if (/\bspread\b/.test(t)) { if (ctx.spreadShare == null) add(null, 'needs a stop'); else add(ctx.spreadShare <= 0.1, `spread is ${Math.round(ctx.spreadShare * 100)}% of the stop`); }
    if (/\bsession\b|kill ?zone/.test(t) && !/session (high|low)/.test(t)) {
      const want = Object.keys(CITY).filter(c => new RegExp('\\b' + c + '\\b').test(t)).map(c => CITY[c]);
      const list = want.length ? want : ((pb && pb.sessions) || []).map(s => CITY[String(s).toLowerCase()]).filter(Boolean);
      if (list.length && Array.isArray(ctx.open)) add(list.some(c => ctx.open.includes(c)), list.some(c => ctx.open.includes(c)) ? 'session is open' : 'session is closed');
    }
    if (/\baria\b/.test(t)) {
      const m = t.match(/(\d+)\s*(?:\/\s*10|%|of 10)/);
      if (m && ctx.aria) { const need = +m[1] > 10 ? +m[1] / 10 : +m[1]; add(ctx.aria.score >= need, `ARIA ${ctx.aria.score}/${ctx.aria.total || 10}`); }
    }
    if (/^(always )?(use|set|place|have|trade with) (a )?(hard )?stop\b|^stop loss (is )?set/.test(t)) add(!!ctx.hasStop, ctx.hasStop ? 'stop is set' : 'no stop yet');
    if (!out.length) return null;
    const bad = out.find(x => x.ok === false), wait = out.find(x => x.ok === null);
    return {ok: bad ? false : wait ? null : true, why: (bad || wait || out[0]).why};
  }
  /* The checklist as it stands: measured rules decide themselves until the trader ticks or unticks.
     ctx.watch[rule id] is what the chart shows (plan-watch.js) for the rules the ticket cannot answer. */
  function checklist(pb, manual, ctx) {
    const hand = manual || {};
    const rows = ((pb && pb.rules) || []).map(r => {
      const m = measure(r, pb, ctx || {}) || (ctx && ctx.watch && ctx.watch[r.id]) || null, h = Object.prototype.hasOwnProperty.call(hand, r.id) ? hand[r.id] : null;
      return {id: r.id, text: r.text, required: r.required !== false, measured: m, byHand: h != null, on: h != null ? !!h : !!(m && m.ok)};
    });
    const need = rows.filter(r => r.required);
    return {rows, met: need.filter(r => r.on).length, total: need.length};
  }

  /* Trades opened today: the ones in the broker's deals plus any open position not listed there yet. A
     deal and its position can carry times a moment apart, so each position pairs with one near time. */
  function countOpened(times, opens) {
    const left = (opens || []).slice(); let n = left.length;
    (times || []).forEach(t => { let k = -1; left.forEach((o, i) => { if (Math.abs(o - t) <= 3000 && (k < 0 || Math.abs(o - t) < Math.abs(left[k] - t))) k = i; }); if (k >= 0) left.splice(k, 1); else n++; });
    return n;
  }

  /* ── what this trade costs ── */
  /* The average commission per lot on this market, from the trader's own closed trades. */
  function commissionPerLot(deals, app) {
    const d = (deals || []).filter(x => x.kind === 'close' && x.lotsKnown && x.lots > 0 && (x.app === app || x.symbol === app)).slice(-20);
    if (!d.length) return null;
    const lots = d.reduce((a, x) => a + x.lots, 0);
    return {perLot: Math.abs(d.reduce((a, x) => a + (x.commission || 0), 0)) / lots, n: d.length};
  }
  function costs(c) {
    const spread = num(c.spreadMoney), com = c.commission ? c.commission.perLot * c.lots : c.noCommission ? 0 : null, risk = num(c.risk);
    if (spread == null) return null;
    const total = spread + (com || 0);
    return {spread, commission: com, total, share: risk > 0 ? total / risk : null, from: c.commission ? c.commission.n : null};
  }
  /* The largest size whose margin level still holds above the stop-out when the stop is hit. */
  function fitMargin(a) {
    // a: {equity, usedOther, marginPerLot, lossPerLot, stopOut, lots, step, min}
    if (!(a.equity > 0) || !(a.marginPerLot > 0) || !(a.lossPerLot >= 0) || !(a.lots > 0)) return null;
    const floor = a.stopOut * 1.1 / 100, level = l => (a.equity - a.lossPerLot * l) / (a.usedOther + a.marginPerLot * l);
    const at = level(a.lots);
    if (at >= floor) return {ok: true, level: at * 100};
    const max = (a.equity - floor * a.usedOther) / (a.lossPerLot + floor * a.marginPerLot);
    const lots = Math.floor(max / a.step + 1e-9) * a.step;
    return {ok: false, level: at * 100, lots: lots >= a.min - 1e-9 ? +lots.toFixed(6) : null};
  }

  /* ── reviews that fill themselves in ── */
  function periodOf(kind, key) {
    if (kind === 'd') return {a: key, b: key};
    if (kind === 'w') { const wd = (new Date(Date.parse(key + 'T12:00:00Z')).getUTCDay() + 6) % 7, a = addDays(key, -wd); return {a, b: addDays(a, 6)}; }
    const a = key.slice(0, 8) + '01', d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7), 0)); return {a, b: d.toISOString().slice(0, 10)};
  }
  const shift = (kind, key, n) => kind === 'd' ? addDays(key, n) : kind === 'w' ? addDays(key, 7 * n) : (() => { const d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 10); })();
  /* p: {c (cents), r, res, pair, closeTime, openTime, follow, reviewed, flags:Set, key} */
  function stats(list, broke) {
    const n = list.length, W = list.filter(p => p.res === 'win'), L = list.filter(p => p.res === 'loss'), R = list.filter(p => p.r != null);
    const sum = (a, f) => a.reduce((x, y) => x + f(y), 0), avg = a => a.length ? sum(a, p => p.r) / a.length : null;
    let eq = 0, peak = 0, dd = 0;
    R.slice().sort((a, b) => a.closeTime - b.closeTime).forEach(p => { eq += p.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
    const gl = -sum(L, p => p.c), ans = list.filter(p => p.follow), best = R.slice().sort((a, b) => b.r - a.r)[0] || null, worst = R.slice().sort((a, b) => a.r - b.r)[0] || null;
    return {n, wins: W.length, losses: L.length, flat: n - W.length - L.length, winRate: n ? W.length / n : null, netC: sum(list, p => p.c), netR: R.length ? sum(R, p => p.r) : null,
      avgR: avg(R), avgWin: avg(W.filter(p => p.r != null)), avgLoss: avg(L.filter(p => p.r != null)), pf: gl > 0 ? sum(W, p => p.c) / gl : null, maxDD: R.length ? dd : null,
      breaks: list.filter(broke).length, followed: ans.filter(p => p.follow === 'Yes').length, answered: ans.length, best, worst};
  }

  /* ── two scores instead of one ── */
  /* Process: what the trader controls. Results: what the market paid. Neither before 30 trades. */
  function scores(list, broke, serious) {
    const L = list.slice().sort((a, b) => a.closeTime - b.closeTime).slice(-100), n = L.length;
    const status = n < 30 ? 'locked' : n < 100 ? 'provisional' : 'full';
    const pct = (a, b) => b ? a / b : null, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const clean = L.filter(p => !broke(p)).length, hard = L.filter(serious).length, loss = L.filter(p => p.res === 'loss' && p.r != null), held = loss.filter(p => p.r >= -1.1).length, ans = L.filter(p => p.follow || p.reviewed).length;
    const parts = [
      {id: 'rules', name: 'Rules kept', w: 60, v: pct(clean, n), text: `${clean} of ${n} trades broke no rule`},
      {id: 'losses', name: 'Losses held to plan', w: 20, v: pct(held, loss.length), text: loss.length ? `${held} of ${loss.length} losses stayed at or near 1R` : 'No measured losses yet'},
      {id: 'review', name: 'Trades reviewed', w: 20, v: pct(ans, n), text: `${ans} of ${n} reviewed`},
    ];
    const known = parts.filter(p => p.v != null), w = known.reduce((a, p) => a + p.w, 0);
    let process = w ? known.reduce((a, p) => a + p.v * p.w, 0) / w * 100 : 0;
    const last20 = L.slice(-20).filter(serious).length;
    if (last20) process = Math.min(process, 79);                    // a serious break in the last 20 trades caps the score
    const R = L.filter(p => p.r != null), exp = R.length ? R.reduce((a, p) => a + p.r, 0) / R.length : null;
    const gw = L.filter(p => p.c > 0).reduce((a, p) => a + p.c, 0), gl = -L.filter(p => p.c < 0).reduce((a, p) => a + p.c, 0), pf = gl > 0 ? gw / gl : null;
    const eS = exp == null ? null : clamp(exp / 0.5, 0, 1), pS = pf == null ? null : clamp(pf - 1, 0, 1);
    const results = eS == null && pS == null ? null : ((eS == null ? pS : eS) * 60 + (pS == null ? eS : pS) * 40);
    // the luck test: the range the true average R plausibly sits in, from these trades alone
    const sd = R.length > 1 ? Math.sqrt(R.reduce((a, p) => a + (p.r - exp) ** 2, 0) / (R.length - 1)) : null, half = sd == null ? null : 1.96 * sd / Math.sqrt(R.length);
    const luck = half == null || R.length < 30 ? null : {lo: exp - half, hi: exp + half, proven: exp - half > 0};
    const grade = x => { const v = Math.round(x); return v >= 85 ? 'A' : v >= 70 ? 'B' : v >= 55 ? 'C' : 'D'; };
    return {n, need: Math.max(0, 30 - n), status, hard, last20,
      process: status === 'locked' ? null : {score: Math.round(process), grade: grade(process), parts, capped: last20 > 0},
      results: status === 'locked' || results == null ? null : {score: Math.round(results), grade: grade(results), exp, pf, luck},
      parts};
  }

  return {OFF, ROUTINE, NO_TRADE, HOUSE_LOSS, UNDO_MS, parts, dayKey, addDays, dayStart, cleanLimits, anyLimit, inHours, looser, changeLimits, settle, reachedLimits,
    dayView, streak, measure, checklist, countOpened, commissionPerLot, costs, fitMargin, periodOf, shift, stats, scores};
}));
