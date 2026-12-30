/* Stand Aside, the rules: a deliberate decision not to take a trade, checked against what was
   known at that moment. The same rules as stand_aside.py on the server, for people who are not
   signed in. Both are held to tests/fixtures/stand_aside_cases.json, so change them together.

   It judges the reason given, never what price did next: there is no field for a result, and
   anything not listed in cleanEvidence is dropped. Missing evidence is "Not enough information". */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StandAsideCore = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const RUBRIC = 'sa-1';
  const REASONS = {setup: "The setup isn't valid", confirm: 'Not enough confirmation', news: 'News or session', risk: 'Too much risk',
    state: 'My state of mind', personal: 'Personal reason', other: 'Something else'};
  const LABELS = {supported: 'Supported by your rules', unsupported: 'Not supported by the checks', not_enough: 'Not enough information', own_call: 'Your own call'};
  const PLAN_FROM = 7, ALIGNED_FROM = 8, MUST_PASS = ['EMA Stack', 'Market Structure', 'ATR Band'], RISK_CAP = 1, OPEN_CAP = 2, SPREAD_LINE = 0.10;
  const ARIA_STATES = ['scored', 'neutral', 'paused'], NEWS_STATES = ['calm', 'sched', 'elev', 'react', 'win', 'none', 'na'], LIMIT_IDS = ['trades', 'loss', 'profit', 'hours', 'paper'];
  const MAX_NOTE = 600;

  const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
  const text = (v, cap) => typeof v === 'string' ? Array.from(v.replace(/\s+/g, ' ').trim()).slice(0, cap).join('').trim() : '';
  const dict = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const arr = v => Array.isArray(v) ? v : [];
  const count = (v, top) => num(v) == null ? 0 : Math.trunc(Math.max(0, Math.min(top, v)));
  const sideOf = v => v === 'buy' || v === 'sell' ? v : '';
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const fmt = n => (Math.floor(n * 100 + 0.5) / 100).toFixed(2).replace(/\.?0+$/, '');
  const atLeast0 = v => num(v) != null && v >= 0 ? v : null;
  const whole = n => Math.floor(n * 100 + 0.5);

  function cleanEvidence(raw) {
    const e = dict(raw), a = dict(e.aria), p = dict(e.plan), lim = dict(e.limits), n = dict(e.news), r = dict(e.risk);
    const gates = arr(a.gates).slice(0, 12).map(g => ({name: text(dict(g).name, 40), pass: typeof dict(g).pass === 'boolean' ? g.pass : null})).filter(g => g.name);
    const state = ARIA_STATES.includes(a.state) ? a.state : '', known = !!a.known && !!state && (state !== 'scored' || (gates.length > 0 && !!sideOf(a.dir)));
    // failed: rules the app measured and found not met. A rule nobody has ticked yet is neither.
    const total = count(p.total, 40), planMet = Math.min(count(p.met, 40), total), cls = NEWS_STATES.includes(n.cls) ? n.cls : '';
    return {
      price: num(e.price) != null && e.price > 0 ? e.price : null, session: text(e.session, 40), open: typeof e.open === 'boolean' ? e.open : null,
      aria: {known, state: known ? state : '', dir: known ? sideOf(a.dir) : '', score: gates.filter(g => g.pass === true).length, total: gates.length, why: text(a.why, 80), gates},
      plan: {known: !!p.known && total > 0, name: text(p.name, 60), met: planMet, failed: Math.min(count(p.failed, 40), total - planMet), total},
      limits: {known: !!lim.known, hits: arr(lim.hits).slice(0, 6).map(dict).filter(h => LIMIT_IDS.includes(h.id)).map(h => ({id: h.id, text: text(h.text, 180)}))},
      news: {known: !!n.known && cls !== '' && cls !== 'none', cls, title: text(n.title, 120)},
      risk: {has_stop: !!r.has_stop, side: sideOf(r.side), risk_pct: atLeast0(r.risk_pct), open_pct: atLeast0(r.open_pct), spread_share: atLeast0(r.spread_share)},
    };
  }

  /* ── one question per reason: what agrees with it, what speaks against it ── */
  function ariaSetup(ev, side, aligned) {
    const a = ev.aria;
    if (!a.known) return [null, ''];
    if (a.state === 'neutral') return [true, 'The moving averages were mixed, so ARIA had no direction.'];
    if (a.state === 'paused') return [true, `ARIA had paused planning${a.why ? ': ' + a.why : ''}.`];
    if (side && a.dir !== side) return [true, `ARIA's checks pointed to ${cap(a.dir)}, not the ${cap(side)} you were considering.`];
    const met = `ARIA met ${a.score} of ${a.total} checks`, line = aligned ? ALIGNED_FROM : PLAN_FROM;
    // a check that could not be read is not a failed one: only call it when it could not change the answer
    if (a.score + a.gates.filter(g => g.pass === null).length < line) return [true, aligned ? `${met}. It calls a setup aligned from ${line}.` : `${met}. A plan opens from ${line}.`];
    if (a.score < line) return [null, ''];
    if (!aligned) return [false, `${met}, enough to open a plan.`];
    const must = a.gates.filter(g => MUST_PASS.includes(g.name)).map(g => g.pass);
    if (must.includes(false)) return [true, `${met}, but trend, structure or volatility had not passed.`];
    return must.includes(null) ? [null, ''] : [false, `${met} and called the setup aligned.`];
  }
  function setupLines(ev, side, aligned) {
    const yes = [], no = [], [ok, line] = ariaSetup(ev, side, aligned), p = ev.plan;
    if (ok != null) (ok ? yes : no).push(line);
    if (p.known) {
      const name = p.name ? ` "${p.name}"` : '';
      if (p.failed) yes.push(`Your playbook${name} had ${p.failed} of ${p.total} rules not met.`); else if (p.met === p.total) no.push(`Your playbook${name} had every rule met.`);
    }
    return [yes, no, 'There was not enough checklist or playbook evidence to check the setup.'];
  }
  function newsLines(ev) {
    const yes = [], no = [], n = ev.news;
    if (n.known && n.cls === 'win') yes.push(`You were inside your news pause${n.title ? ': ' + n.title : ''}.`);
    if (ev.open === false) yes.push('The market was closed.');
    ev.limits.hits.filter(h => h.id === 'hours').forEach(h => yes.push(h.text || 'You were outside your trading hours.'));
    if (n.known && n.cls === 'na') no.push('Scheduled news does not apply to this market.');
    else if (n.known && n.cls !== 'win') no.push(`Your news pause was not running${n.title ? '. Next: ' + n.title : ''}.`);
    return [yes, no, 'News was not loaded for this market, so it could not be checked.'];
  }
  function riskLines(ev, side) {
    const yes = ev.limits.hits.filter(h => h.id !== 'hours').map(h => h.text || 'One of your limits was reached.'), no = [], r = ev.risk;
    // the ticket's numbers only count when they are for the trade being skipped
    if (r.has_stop && r.risk_pct != null && (!side || !r.side || side === r.side)) {
      if (r.risk_pct > RISK_CAP + 0.005) yes.push(`The trade would have risked ${fmt(r.risk_pct)}%, over the ${fmt(RISK_CAP)}% cap.`);
      else if (r.open_pct != null && r.open_pct + r.risk_pct > OPEN_CAP + 0.005) yes.push(`With ${fmt(r.open_pct)}% already at risk, it would have passed the ${fmt(OPEN_CAP)}% open cap.`);
      if (r.spread_share != null && r.spread_share > SPREAD_LINE) yes.push(`The spread was ${whole(r.spread_share)}% of the stop, over the Cost Law's ${whole(SPREAD_LINE)}%.`);
      no.push(`The trade would have risked ${fmt(r.risk_pct)}%, inside your limits.`);
    }
    return [yes, no, 'There was no stop on the ticket for this trade, so its risk could not be measured.'];
  }
  const linesFor = (code, ev, side) => code === 'setup' ? setupLines(ev, side, false) : code === 'confirm' ? setupLines(ev, side, true) : code === 'news' ? newsLines(ev) : riskLines(ev, side);

  function judge(reason, side, ev) {
    const out = (code, because, also) => ({code, label: LABELS[code], because, also, rubric: RUBRIC});
    const CHECKED = ['setup', 'confirm', 'news', 'risk'], [yes, no, missing] = CHECKED.includes(reason) ? linesFor(reason, ev, side) : [[], [], ''];
    if (yes.length) return out('supported', yes, reason === 'setup' || reason === 'confirm' ? no : []);
    const also = [];
    CHECKED.forEach(code => { if (code !== reason && !(code === 'confirm' && also.length)) also.push(...linesFor(code, ev, side)[0].slice(0, 1)); });
    if (reason === 'state' || reason === 'personal') return out('own_call', ["The app can't check this, and it doesn't need to. Stepping back is your call."], also);
    if (no.length) return out('unsupported', no, also);
    return out('not_enough', [missing || "The app can't check this reason against your rules."], also);
  }

  /* Validates one Stand Aside and returns the record to lock. Throws in plain words. */
  function prepare(body, consent) {
    const b = dict(body);
    let reason = b.reason, note = text(b.note, MAX_NOTE), reconsider = text(b.reconsider, 280), emotion = text(b.emotion, 40);
    if (!Object.prototype.hasOwnProperty.call(REASONS, reason)) throw new Error('Choose why you are standing aside.');
    // How someone feels is kept only with their consent; without it, only that the reason was personal.
    if (reason === 'state' && !consent) reason = 'personal';
    if (reason === 'personal') note = reconsider = emotion = '';
    if (reason !== 'state') emotion = '';
    if (reason === 'other' && Array.from(note).length < 3) throw new Error('Write a few words about why.');
    const side = sideOf(b.side), evidence = cleanEvidence(b.evidence);
    return {reason, reason_label: REASONS[reason], side, setup: text(b.setup, 60), note, reconsider, emotion,
      source: b.source === 'aria' || b.source === 'ticket' ? b.source : '', evidence, verdict: judge(reason, side, evidence)};
  }

  return {RUBRIC, REASONS, LABELS, PLAN_FROM, ALIGNED_FROM, cleanEvidence, judge, prepare};
});
