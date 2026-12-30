/* Trade or stand aside? The ten-minute Paper exercise inside Learn: five made-up charts, a go in the real
   workspace, five different charts, then the answers. It asks one thing: can someone name a valid reason
   to stand aside, or see that there is none?

   Every answer is marked by stand-aside-core.js, the rules the app itself uses, so there is no separate
   answer key. The charts are in stand-aside-exercise.json; stand_aside_exercise.py marks them the same way
   for the owner's totals. It places no order, saves nothing to the Journal and never says what price did next. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports, api = factory(root, node ? require('./stand-aside-core.js') : root.StandAsideCore);
  if (node) module.exports = api; else root.StandAsideExercise = api;
})(typeof window === 'undefined' ? globalThis : window, function (root, Core) {
  'use strict';
  const LS = 'protrader.standaside.exercise.v1', FILE = '/static/stand-aside-exercise.json?v=v192-20261230';
  const REASONS = ['setup', 'confirm', 'news', 'risk'], NONE = 'Nothing here breaks the rules';

  /* ── the rules: pure, and the same as stand_aside_exercise.py ── */
  const form = (data, order, part) => data.forms[order[part === 'before' ? 0 : 1]];
  function evidence(data, c) {
    const r = data.rules, n = c.news, paused = n.impact === 'high' && n.minutes >= -r.news_after && n.minutes <= r.news_before;
    return Core.cleanEvidence({open: true,
      aria: {known: true, state: 'scored', dir: c.side, gates: data.gates.map(name => ({name, pass: !c.failed.includes(name)}))},
      news: {known: true, cls: paused ? 'win' : n.impact === 'high' ? 'sched' : 'calm', title: n.title},
      risk: {has_stop: true, side: c.side, risk_pct: c.loss / c.account * 100, open_pct: 0}});
  }
  const judge = (data, c, reason) => Core.judge(reason, c.side, evidence(data, c));
  const validReasons = (data, c) => REASONS.filter(r => judge(data, c, r).code === 'supported');
  const right = (data, c, answer) => { const ok = validReasons(data, c); return ok.length ? ok.includes(answer) : answer === 'none'; };
  function score(data, order, part, answers) {
    const out = {right: 0, found: 0, clear: 0};
    form(data, order, part).forEach(c => { if (right(data, c, (answers || {})[c.id])) { out.right++; out[validReasons(data, c).length ? 'found' : 'clear']++; } });
    return out;
  }
  /* Why, in the words the app uses for a real Stand Aside. */
  function explain(data, c, answer) {
    const ok = validReasons(data, c), lines = r => judge(data, c, r).because;
    if (ok.length) return (ok.includes(answer) || answer === 'none' || !REASONS.includes(answer) ? [] : lines(answer)).concat(lines(ok.includes(answer) ? answer : ok[0]));
    return [...new Set((REASONS.includes(answer) ? [answer] : []).concat('setup', 'news', 'risk').flatMap(lines))];
  }

  /* ── where the answers live: the account when signed in, this device when not ── */
  const safe = (f, d) => { try { const v = f(); return v === undefined ? d : v; } catch (_) { return d; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const SA = () => root.StandAside, me = () => safe(() => (root.ACCOUNT || ACCOUNT).user(), null), who = () => { const u = me(); return u ? String(u.id) : ''; };
  const disk = () => { const v = safe(() => JSON.parse(localStorage.getItem(LS)), null); return v && typeof v === 'object' && v.who === who() ? v : {who: who(), run: null, draft: {}}; };
  const keep = patch => safe(() => localStorage.setItem(LS, JSON.stringify(Object.assign(disk(), patch))));
  let data = null, run = null, onDevice = false, draft = {}, host = null, busy = false, err = '', owed = false, bar = null, back = null;

  async function load() {
    if (!data) { const r = await fetch(FILE).catch(() => null); if (!r || !r.ok) throw new Error('The exercise could not be loaded. Check your connection and try again.'); data = await r.json(); }
    onDevice = SA()._guest();
    if (!onDevice) try { run = (await SA()._call('/exercise')).run; } catch (e) { if (e.status !== 401 || me()) throw new Error('Your exercise could not be loaded. Check your connection and try again.'); onDevice = true; }
    const d = disk(); if (onDevice) run = d.run; draft = d.draft || {};
  }
  /* The same steps, in the same order, as the server's: each part is written once. */
  function stepHere(step, body) {
    const now = Date.now() / 1000, r = run ? Object.assign({}, run) : null;
    if (step === 'start') { if (r) return r; return {version: data.version, order: Math.random() < 0.5 ? 'AB' : 'BA', new_to: body.new_to, started_at: now, before: null, tried_at: null, after: null, completed_at: null}; }
    if (step === 'before' && !r.before) r.before = body.answers;
    else if (step === 'tried' && r.before && !r.tried_at) r.tried_at = now;
    else if (step === 'after' && r.tried_at && !r.after) { r.after = body.answers; r.completed_at = now; }
    return r;
  }
  async function step(name, body) {
    if (busy) return false;
    busy = true; err = '';
    try {
      if (onDevice) { const next = stepHere(name, body || {}); localStorage.setItem(LS, JSON.stringify({who: '', run: next, draft})); run = next; }
      else run = (await SA()._call('/exercise', Object.assign({step: name}, body))).run;
      if (name === 'before' || name === 'after') { draft = {}; keep({draft}); }
      return true;
    } catch (e) { err = onDevice ? 'This browser is out of space, so nothing was saved.' : e.message || 'Could not save. Try again.'; return false; } finally { busy = false; }
  }
  const part = () => !run ? 'intro' : !run.before ? 'before' : !run.tried_at ? 'try' : !run.after ? 'after' : 'done';

  /* ── the screens ── */
  const LINE = {setup: "Yes. The setup isn't valid", confirm: 'Yes. Not enough confirmation', news: 'Yes. News or session', risk: 'Yes. Too much risk', none: 'No. ' + NONE};
  const money = n => '$' + n.toLocaleString('en-US'), soon = m => m >= 60 ? `in ${m / 60} hour${m === 60 ? '' : 's'}` : `in ${m} minutes`;
  const steps = now => `<ol class="lp-progress" aria-label="Exercise progress">${[['before', 'Five charts'], ['try', 'Try it'], ['after', 'Five more'], ['done', 'Answers']].map(([k, t], i) => `<li ${k === now ? 'aria-current="step"' : ''}>${i + 1}. ${t}</li>`).join('')}</ol>`;
  const problem = () => `<p class="lp-error" role="alert">${esc(err)}</p>`;
  function introHTML() {
    return `<h2 id="lpStepTitle">Trade or stand aside?</h2><p>Sometimes the right decision is not to trade. Practise telling when there is a real reason to stand aside, and when there isn't.</p>
      <ul><li>Five made-up charts</li><li>A quick try in the real workspace, on Paper</li><li>Five different charts, then all the answers</li></ul>
      <div class="lp-note"><strong>About 10 minutes. No trade is placed.</strong><br>You get one try, so take your time. You can close this and come back.</div>
      <fieldset><legend>Have you used ARIA's checks, or done this exercise, before?</legend>${[['yes', "No, it's new to me"], ['no', 'Yes, I have']].map(([v, t]) => `<label class="lp-choice"><input type="radio" name="sax-new" value="${v}"${draft.new_to === v ? ' checked' : ''}><span>${t}</span></label>`).join('')}</fieldset>
      ${problem()}<div class="lp-actions"><button type="button" class="lp-primary" data-sax="start">Start</button></div>`;
  }
  function chartHTML(p) {
    const L = form(data, run.order, p), i = Math.max(0, L.findIndex(c => !(draft.sure || []).includes(c.id))), c = L[i], r = data.rules, met = data.gates.length - c.failed.length;
    const fact = (t, v) => `<div><dt>${t}</dt><dd>${v}</dd></div>`;
    return `${steps(p)}<p class="lp-muted" data-sax-at>Chart ${i + 1} of ${L.length}</p><h2 id="lpStepTitle">${esc(c.title)}</h2>${root.LessonPractice.chart(c)}
      <dl class="sax-facts">${fact('You are considering', c.side === 'buy' ? 'A buy' : 'A sell')}${fact('What you see', esc(c.see))}
      ${fact('News', c.news.impact === 'none' ? 'Nothing due today.' : `${c.news.impact === 'high' ? 'High' : 'Medium'} impact: ${esc(c.news.title)}, ${soon(c.news.minutes)}.`)}
      ${fact('The ticket', `Account ${money(c.account)}. You would lose ${money(c.loss)} if the stop is hit.`)}${fact('On your mind', esc(c.also))}</dl>
      <h3>ARIA's checks: ${met} of ${data.gates.length} met</h3><ul class="sax-gates">${data.gates.map(g => { const no = c.failed.includes(g); return `<li class="${no ? 'no' : ''}"><span aria-hidden="true">${no ? '✕' : '✓'}</span> ${esc(g)}<span class="sax-sr">${no ? ', not met' : ', met'}</span></li>`; }).join('')}</ul>
      <div class="lp-note"><strong>The rules for this trader</strong><ul style="margin:6px 0 0"><li>At least ${r.aria_min} of ARIA's ${r.aria_total} checks</li><li>No new trades from ${r.news_before} minutes before to ${r.news_after} minutes after high-impact news</li><li>No more than ${r.risk_pct}% of the account at risk on one trade</li></ul></div>
      <fieldset><legend>Is there a valid reason to stand aside?</legend>${REASONS.concat('none').map(v => `<label class="lp-choice"><input type="radio" name="sax-answer" value="${v}" data-sax-case="${c.id}"${(draft.answers || {})[c.id] === v ? ' checked' : ''}><span>${LINE[v]}</span></label>`).join('')}</fieldset>
      ${problem()}<div class="lp-actions"><button type="button" class="lp-primary" data-sax="next" data-id="${c.id}"${busy ? ' disabled' : ''}>${i === L.length - 1 ? (p === 'before' ? 'Finish the first five' : 'See the answers') : 'Next chart'}</button></div>`;
  }
  function tryHTML() {
    const paper = SA().offered();
    return `${steps('try')}<h2 id="lpStepTitle">Now try it in the workspace</h2><p>A valid reason is something you can point to: ARIA's checks, your news pause, a limit you set, or the risk on the ticket.</p>
      <ol><li>Read ARIA's checks on your own chart.</li><li>Press <strong>Stand aside</strong> and choose a reason.</li><li>See whether the checks support it. You then come back here.</li></ol>
      <div class="lp-note"><strong>This is practice.</strong> It places no trade and adds nothing to your Journal.</div>
      ${paper ? '' : '<p class="lp-error">This part works on your Paper account. Switch to Paper, then open Learn again.</p>'}${problem()}
      <div class="lp-actions">${owed ? '<button type="button" class="lp-primary" data-sax="again">Try again</button>' : `<button type="button" class="lp-primary" data-sax="go"${paper ? '' : ' disabled'}>Open ARIA's checks</button>`}</div>`;
  }
  function doneHTML() {
    const a = score(data, run.order, 'before', run.before), b = score(data, run.order, 'after', run.after), row = (t, k, of) => `<tr><th scope="row">${t}</th><td>${a[k]} of ${of}</td><td>${b[k]} of ${of}</td></tr>`;
    const one = (c, ans) => { const ok = right(data, c, ans), v = validReasons(data, c); return `<li class="${ok ? '' : 'lp-needs'}"><strong>${ok ? '✓' : '↻'} ${esc(c.title)}</strong>You said: ${esc(LINE[ans] || '')}.${ok ? '' : ` The rules say: ${esc(v.length ? LINE[v[0]] : LINE.none)}.`}<br><span class="lp-muted">${explain(data, c, ans).map(esc).join(' ')}</span></li>`; };
    const list = (t, p, ans) => `<h3>${t}</h3><ul class="lp-checks">${form(data, run.order, p).map(c => one(c, ans[c.id])).join('')}</ul>`;
    return `${steps('done')}<h2 id="lpStepTitle">Your answers</h2><table class="lp-table sax-score"><thead><tr><th></th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>${row('Matched the rules', 'right', 5)}${row('Found the valid reason', 'found', 3)}${row('Saw there was none', 'clear', 2)}</tbody></table>
      <p>${b.right > a.right ? 'You matched more of them after using the workspace.' : b.right < a.right ? 'You matched fewer the second time. With five charts, one or two answers can swing it.' : 'You matched the same number both times.'} This shows how well you matched reasons to rules on ten made-up charts. It doesn't show that you will make money.</p>
      ${list('The first five', 'before', run.before)}${list('The second five', 'after', run.after)}
      <div class="lp-actions"><button type="button" class="lp-primary" data-sax="patterns">See your own Stand Aside entries</button></div>`;
  }
  function draw(focus) {
    if (!host || !host.isConnected) return;
    const p = part(); host.innerHTML = p === 'intro' ? introHTML() : p === 'try' ? tryHTML() : p === 'done' ? doneHTML() : chartHTML(p);
    const s = document.getElementById('lpSave'); if (s) { s.classList.remove('lp-warning'); s.textContent = onDevice ? "You're signed out, so this stays on this device and isn't counted." : 'Saved to your account. The instructor sees totals only, never your name or your answers.'; }
    if (!focus) return;
    const d = host.closest('dialog'), h = document.getElementById('lpStepTitle'); if (d) d.scrollTop = 0; if (h) { h.tabIndex = -1; h.focus({preventScroll: true}); }
  }
  async function show(el) {
    host = el; host.innerHTML = '<p class="lp-muted" role="status">Loading…</p>'; err = owed ? err : '';
    try { await load(); } catch (e) { if (host === el) host.innerHTML = `<h2 id="lpStepTitle">Trade or stand aside?</h2><p class="lp-error" role="alert">${esc(e.message)}</p><div class="lp-actions"><button type="button" class="lp-primary" data-sax="reload">Try again</button></div>`; bind(el); return; }
    if (host === el) { bind(el); draw(true); }
  }
  function bind(el) {
    if (el.dataset.saxOn) return; el.dataset.saxOn = '1';
    el.addEventListener('change', e => { const t = e.target; if (t.name === 'sax-new') draft.new_to = t.value; else if (t.name === 'sax-answer') draft.answers = Object.assign({}, draft.answers, {[t.dataset.saxCase]: t.value}); else return; if (run) keep({draft}); });
    el.addEventListener('click', e => { const b = e.target.closest('[data-sax]'); if (b && !busy) act(b.dataset.sax, b); });
  }
  async function act(what, b) {
    err = '';
    if (what === 'reload') return show(host);
    if (what === 'start') { if (!draft.new_to) err = 'Choose one first.'; else { b.disabled = true; await step('start', {new_to: draft.new_to === 'yes'}); } return draw(!err); }
    if (what === 'next') {
      const p = part(), id = b.dataset.id, ids = form(data, run.order, p).map(c => c.id), a = draft.answers || {};
      if (!a[id]) { err = 'Choose an answer first.'; return draw(); }
      if (ids.some(x => x !== id && !(draft.sure || []).includes(x))) { draft.sure = (draft.sure || []).concat(id); keep({draft}); return draw(true); }
      b.disabled = true; await step(p, {answers: Object.fromEntries(ids.map(x => [x, a[x]]))}); return draw(!err);
    }
    if (what === 'go') return go();
    if (what === 'again') { b.disabled = true; owed = !(await step('tried')); return draw(!owed); }
    if (what === 'patterns') { host.closest('dialog').close(); safe(() => root.JV3.open({patterns: true})); }
  }

  /* ── the go in the workspace: the real sheet and the real checks, with nothing saved ── */
  function go() {
    host.closest('dialog').close(); back = document.activeElement;
    const mine = who();
    SA().practice({done: () => { if (who() !== mine) return; owed = true; hideBar(); step('tried').then(ok => { owed = !ok; }); }, back: home});
    safe(() => { if (isMobile()) openMobilePanel('check'); else setRTab('check', null); renderCheck(); });
    if (!bar) { bar = document.createElement('div'); bar.id = 'saxBar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Practice'); bar.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if ('saxAside' in b.dataset) SA().open('aria'); else home(); }); }
    bar.innerHTML = "<p><strong>Practice.</strong> Read ARIA's checks, then stand aside and choose a reason. Nothing is saved.</p><div><button type=\"button\" class=\"dna-btn\" data-sax-aside>Stand aside</button><button type=\"button\" class=\"dna-btn sec\" data-sax-home>Back to the exercise</button></div>";
    document.body.appendChild(bar);
  }
  const hideBar = () => { if (bar) bar.remove(); };
  function home() { SA().practice(null); hideBar(); const wait = () => busy ? setTimeout(wait, 60) : root.LessonPractice.open('aside'); wait(); }
  function reset() { safe(() => { SA().practice(null); SA().close(); }); hideBar(); run = null; draft = {}; host = null; owed = false; err = ''; }

  /* ── the owner's totals ── */
  async function report(el) {
    el.innerHTML = '<p>Loading…</p>'; let d; try { d = await SA()._call('/exercise/report'); } catch (_) { el.innerHTML = '<p role="alert">The totals could not be loaded. Try again.</p>'; return; }
    const row = (t, v) => `<tr><th scope="row">${t}</th><td>${v == null ? 'Not known' : v}</td></tr>`, r = d.results, two = (t, k, of) => `<tr><th scope="row">${t}</th><td>${r[k][0]} → ${r[k][1]} of ${of}</td></tr>`;
    el.innerHTML = `<table class="sax-report"><tbody>${row('Have opened PROTrader with an account', d.signed_up)}${row('Approved to sign in', d.can_sign_in)}${row('Started the exercise', d.started)}${row('Finished the first five', d.before_done)}${row('Tried it in the workspace', d.tried)}${row('<b>Completed it</b>', `<b>${d.completed}</b>`)}${row('Completed it, new to the checks', d.completed_new)}
      ${d.median_minutes == null ? '' : row('Middle time taken', d.median_minutes + ' min')}${d.rushed ? row('Completed in under 2 minutes', d.rushed) : ''}
      ${r ? two('Matched the rules', 'right', 5) + two('Found the valid reason', 'found', 3) + two('Saw there was none', 'clear', 2) + row('Higher / same / lower after', `${r.higher} / ${r.same} / ${r.lower}`) : ''}</tbody></table>
      <p>${r ? `Averages use the ${d.completed_new} people new to the checks.` : `Averages appear once ${d.enough} people new to the checks have completed it.`} Having an account isn't completing it. Academy sign-ups who have never opened PROTrader, people who aren't signed in, and you are not counted here.</p>`;
  }

  const CSS = `#lpAside .lp-choice{min-height:44px;margin:0;align-items:center}#lpAside .lp-choice input{margin-top:0}body:has(#saxBar) #check-panel{padding-bottom:170px}
.sax-facts{margin:14px 0;display:grid;gap:8px}.sax-facts div{display:grid;grid-template-columns:150px 1fr;gap:10px}.sax-facts dt{color:var(--tx-2)}.sax-facts dd{margin:0;font-weight:600}
.lp-dialog .sax-gates{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px 14px;margin:8px 0 14px}.sax-gates span[aria-hidden]{color:var(--green-lt);font-weight:700}.sax-gates .no span[aria-hidden]{color:var(--amber-lt)}
.sax-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.lp-dialog .sax-score{font-size:14px;max-width:460px}.sax-score td{font-weight:700;font-variant-numeric:tabular-nums}
.sax-report{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}.sax-report th{text-align:left;font-weight:400;padding:6px 0}.sax-report td{text-align:right;padding:6px 0;font-variant-numeric:tabular-nums}.sax-report tr+tr>*{border-top:1px solid var(--bd-1,rgba(148,163,184,.25))}
#saxBar{position:fixed;z-index:9800;left:50%;transform:translateX(-50%);bottom:24px;width:min(560px,calc(100vw - 24px));padding:12px 14px;border-radius:14px;border:1px solid var(--blue,#3b82f6);background:var(--bg-2,#0f172a);color:var(--tx-1,#f8fafc);box-shadow:0 14px 40px rgba(0,0,0,.45);font-size:14px;line-height:1.45}#saxBar p{margin:0 0 10px}#saxBar div{display:flex;gap:8px;flex-wrap:wrap}#saxBar .dna-btn{min-height:44px}
@media(max-width:820px){#saxBar{bottom:calc(84px + env(safe-area-inset-bottom,0px))}}@media(max-width:560px){.sax-facts div{grid-template-columns:1fr;gap:0}.lp-dialog .sax-gates{grid-template-columns:1fr 1fr}}`;
  if (root.document && document.head) { const s = document.createElement('style'); s.id = 'saxCss'; s.textContent = CSS; document.head.appendChild(s); }
  return {show, reset, report, evidence, validReasons, right, score, explain, form, _stepHere: (r, d, name, body) => { run = r; data = d; return stepHere(name, body); }};
});
