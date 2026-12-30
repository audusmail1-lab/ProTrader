/* Stand Aside, over time: what a trader's own entries say when they are read together. Pure: it
   counts what stand-aside-core.js already decided and never judges anything again. journal-v3.js
   draws it under Habits.

   - Counts and never a score: more entries is not better, and nothing here adds up to points.
   - Trades come in as market, side, time and ARIA's score at entry. There is no field for a result.
   - ARIA's plan line (7) is asked of trades and stand-asides alike, on the plain score, because a
     trade does not record which way ARIA pointed.
   - The same reason on the same market within an hour is one decision, however often it was saved. */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./stand-aside-core.js') : root.StandAsideCore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StandAsidePatterns = api;
})(typeof globalThis === 'object' ? globalThis : this, function (Core) {
  'use strict';

  const HOUR = 3600000, ENOUGH = 5, OFTEN = 10, LINE = Core.PLAN_FROM;
  const at = a => a.created_at * 1000, checkedOf = r => r.supported + r.unsupported, half = (n, of) => of >= ENOUGH && n * 2 >= of;
  const scoreOf = a => a.evidence.aria.known && a.evidence.aria.gates.length ? a.evidence.aria.score : null;
  const band = score => score == null ? 'unread' : score < LINE ? 'below' : 'ready';

  const MISMATCH = {setup: "If you are waiting for something ARIA doesn't measure, add it to your playbook so it can be checked.",
    news: 'Before you pick it, see whether your news pause is running.', risk: 'Before you pick it, look at the risk shown on the ticket.'};
  const UNREAD = {setup: 'Let the chart finish loading, or tick your playbook rules, before you save.', news: 'News was not loaded for those markets.',
    risk: 'Press Stand aside on the ticket with a stop set, and your risk can be checked.', other: 'When one of the listed reasons fits, pick it, and the app can check it.'};
  MISMATCH.confirm = MISMATCH.setup; UNREAD.confirm = UNREAD.setup;

  /* asides: the stored records. trades: {symbol, side, at (ms), aria (0-10 or null), pending, counted}: the
     trader's own Paper entries. pending: it came from a waiting order, so neither the moment nor the score
     is that of the decision. counted: false leaves it out of the comparison but not out of "went back in". */
  function summarize(asides, trades, monthOf) {
    const all = asides.slice().sort((a, b) => at(a) - at(b)), kept = [], first = new Map(), last = new Map();
    all.forEach(a => {
      const k = [a.symbol, String(a.timeframe).toLowerCase(), a.side, a.reason].join('|'), b = last.get(k);
      if (b && at(a) - at(b) < HOUR) { first.set(a, b); return; }
      last.set(k, a); first.set(a, a); kept.push(a);
    });
    const n = {all: kept.length, repeats: all.length - kept.length, supported: 0, unsupported: 0, not_enough: 0, own_call: 0};
    kept.forEach(a => { n[a.verdict.code]++; }); n.checked = checkedOf(n);

    const reasons = Object.keys(Core.REASONS).map(code => {
      const items = kept.filter(a => a.reason === code), c = v => items.filter(a => a.verdict.code === v).length;
      return {code, label: Core.REASONS[code], n: items.length, supported: c('supported'), unsupported: c('unsupported'), not_enough: c('not_enough'), items};
    }).filter(r => r.n).sort((a, b) => b.n - a.n);

    // only where the checks were the reason to wait and agreed: a check missing from a full setup held nobody back
    const gates = new Map();
    kept.filter(a => (a.reason === 'setup' || a.reason === 'confirm') && a.verdict.code === 'supported' && a.evidence.aria.known).forEach(a => a.evidence.aria.gates.forEach(g => {
      if (g.pass === null) return;
      const m = gates.get(g.name) || {name: g.name, read: 0, items: []}; gates.set(g.name, m); m.read++; if (!g.pass) m.items.push(a);
    }));
    const missing = [...gates.values()].filter(m => m.items.length).map(m => Object.assign(m, {missed: m.items.length})).sort((a, b) => b.missed - a.missed || a.read - b.read);

    // trades from before the first entry were made when there was no way to write down the other choice
    const since = kept.length ? at(kept[0]) : null, after = since == null ? [] : trades.filter(t => t.at >= since).sort((a, b) => a.at - b.at), own = after.filter(t => t.counted !== false);
    const line = {below: {waited: 0, traded: 0}, ready: {waited: 0, traded: 0}, unread: {waited: 0, traded: 0}};
    kept.forEach(a => { line[band(scoreOf(a))].waited++; });
    own.forEach(t => { line[band(t.pending ? null : t.aria)].traded++; });

    const back = new Map();
    after.filter(t => !t.pending).forEach(t => {
      const a = all.filter(x => x.symbol === t.symbol && at(x) <= t.at && t.at - at(x) <= HOUR && (!x.side || x.side === t.side)).pop(), f = a && first.get(a);
      if (f && !back.has(f)) back.set(f, {aside: f, minutes: Math.round((t.at - at(a)) / 60000), then: scoreOf(a), now: t.aria == null ? null : t.aria});
    });
    const returned = [...back.values()].sort((a, b) => at(b.aside) - at(a.aside));

    const months = new Map(), month = ms => { const k = monthOf(ms); return months.get(k) || (months.set(k, {key: k, n: 0, checked: 0, supported: 0, trades: 0}), months.get(k)); };
    kept.forEach(a => { const m = month(at(a)), v = a.verdict.code; m.n++; if (v === 'supported' || v === 'unsupported') m.checked++; if (v === 'supported') m.supported++; });
    own.forEach(t => { month(t.at).trades++; });

    return {n, reasons, missing, line, since, returned, months: [...months.values()].sort((a, b) => a.key < b.key ? -1 : 1), findings: findings(n, reasons, missing, returned)};
  }

  /* What keeps coming back. Each says how often out of how many, and shows the entries behind it. */
  function findings(n, reasons, missing, returned) {
    const out = [], add = (id, seen, of, title, text, next, items) => out.push({id, seen, of, strength: of >= OFTEN ? 'Keeps happening' : 'Early sign', title, text, next, items});
    reasons.forEach(r => { const of = checkedOf(r); if (half(r.unsupported, of)) add('mismatch:' + r.code, r.unsupported, of, `“${r.label}” often didn't match the checks`,
      `${r.unsupported} of the ${of} times the app could check it, the checks said otherwise.`, MISMATCH[r.code], r.items.filter(a => a.verdict.code === 'unsupported')); });
    const low = returned.filter(x => band(x.now) === 'below');
    if (n.all >= ENOUGH && low.length >= 3) add('returned', low.length, n.all, `You went back in with ARIA below ${LINE}`,
      `${low.length} of ${n.all} stand-asides were followed within an hour by the same trade, while ARIA read below ${LINE}.`, 'When you stand aside, write what would change your mind. Then check whether it happened.', low.map(x => x.aside));
    reasons.forEach(r => { if (UNREAD[r.code] && half(r.not_enough, r.n)) add('unread:' + r.code, r.not_enough, r.n, `“${r.label}” often couldn't be checked`,
      `${r.not_enough} of ${r.n} times there was nothing to check it against.`, UNREAD[r.code], r.items.filter(a => a.verdict.code === 'not_enough')); });
    // several checks level at the top say nothing about any one of them
    const m = missing[0], level = m ? missing.filter(x => x.missed === m.missed).length : 0;
    if (level === 1 && half(m.missed, m.read)) add('missing', m.missed, m.read, `${m.name} was the check most often missing`, `When the checks agreed with waiting, it was not met in ${m.missed} of the ${m.read} times ARIA read it.`, 'Look at it first when you plan the next trade.', m.items);
    if (n.checked >= ENOUGH && n.supported * 5 >= n.checked * 4) add('match', n.supported, n.checked, 'Your reasons usually match the checks', `${n.supported} of the ${n.checked} reasons the app could check were supported.`, '', []);
    return out.slice(0, 4);
  }

  return {summarize, HOUR, ENOUGH, LINE};
});
