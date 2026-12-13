// Record the LIVE ProTrader site (paper account) at 1920x1080 with crisp frames, a visible
// cursor and click rings, and log when each beat happens and where its element is.
//
//   node record_live.js PLAN.json OUT_DIR [STATE_IN.json]
//
// Frames come from Chrome's screencast (JPEG q92), not Playwright's low-bitrate video, so
// small panel text stays readable. Writes OUT_DIR/frames/*.jpg, OUT_DIR/frames.txt (an ffmpeg
// concat list), OUT_DIR/marks.json and OUT_DIR/state.json (browser storage, so the next
// chapter continues the same paper account, trades and journal).
//
// A step with "optional": true is skipped (and noted) if its element never appears.
//
// Safety: orders are only ever sent to the PAPER account. Before any click on #otSubmit the
// account chip must read "Paper"; clicks that switch to MT5, cTrader or a live account refuse.
//
// PLAN.json: {"url": "https://app.protraderacademy.company/", "steps": [
//   {"do": "click", "sel": "text=\"Vol 50\" >> nth=0", "mark": "pick", "after": 3000},
//   {"do": "hover", "sel": "#acctChip", "mark": "acct", "after": 2000},
//   {"do": "type", "sel": "#vxInput", "text": "Mark the key levels", "mark": "ask"},
//   {"do": "key", "key": "Enter"}, {"do": "wait", "ms": 2000, "mark": "x"},
//   {"do": "waitfn", "js": "!AIX.turn", "timeout": 90000, "mark": "answered"},
//   {"do": "wheel", "x": 1760, "y": 600, "dy": 400, "mark": "scroll"},
//   {"do": "box", "sel": "#ariaPane", "mark": "pane"},       // log a box only
//   {"do": "eval", "js": "..."} ]}
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [planPath, out, stateIn] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const FORBID = /acctOptLive|acctOptCtrader|acctOptMt5|Trade live|cTrader|MT5/i;
const CURSOR = fs.readFileSync(path.join(__dirname, 'cursor.js'), 'utf8');

(async () => {
  fs.rmSync(path.join(out, 'frames'), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'frames'), { recursive: true });
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'en-GB',
    ...(stateIn && fs.existsSync(stateIn) ? { storageState: stateIn } : {}) });
  await ctx.addInitScript(`addEventListener('DOMContentLoaded',()=>{${CURSOR}})`);
  const p = await ctx.newPage();
  const M = { boxes: {}, t: {}, notes: [] }, frames = [];
  let t0 = null, n = 0;
  const now = () => Date.now() / 1000;
  const mark = (k, box) => { M.t[k] = +(now() - t0).toFixed(2); if (box) M.boxes[k] = box; };
  await p.goto(plan.url || 'https://app.protraderacademy.company/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await p.waitForTimeout(plan.settle || 7000);
  await p.mouse.move(960, 540);
  for (const s of plan.pre || []) await run(s, true);          // setup steps, not recorded
  const cdp = await ctx.newCDPSession(p);
  cdp.on('Page.screencastFrame', async f => {
    const file = `f${String(n++).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(out, 'frames', file), Buffer.from(f.data, 'base64'));
    frames.push([file, f.metadata.timestamp]);
    try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch (_) {}
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  t0 = now(); await p.mouse.move(961, 541); await p.waitForTimeout(600);

  async function boxOf(sel) { const l = p.locator(sel).first(); await l.waitFor({ state: 'visible', timeout: 20000 }); await l.scrollIntoViewIfNeeded().catch(() => {}); return l.boundingBox(); }
  async function glide(x, y, secs = 0.8) { await p.mouse.move(x, y, { steps: Math.max(10, Math.round(secs * 45)) }); }
  async function run(s, quiet) {
    const k = s.mark;
    if (s.do === 'wait') { if (k && !quiet) mark(k); await p.waitForTimeout(s.ms); return; }
    if (s.do === 'waitfn') { await p.waitForFunction(s.js, null, { timeout: s.timeout || 60000, polling: 500 }); if (k && !quiet) mark(k); await p.waitForTimeout(s.after || 0); return; }
    if (s.do === 'eval') { const r = await p.evaluate(s.js); if (s.note) M.notes.push([s.note, r]); if (k && !quiet) mark(k); await p.waitForTimeout(s.after || 0); return; }
    if (s.do === 'key') { if (k && !quiet) mark(k); await p.keyboard.press(s.key); await p.waitForTimeout(s.after || 800); return; }
    if (s.do === 'wheel') { await glide(s.x, s.y, 0.4); if (k && !quiet) mark(k); for (let i = 0; i < (s.n || 6); i++) { await p.mouse.wheel(0, (s.dy || 400) / (s.n || 6)); await p.waitForTimeout(60); } await p.waitForTimeout(s.after || 1200); return; }
    if (s.do === 'move') { await glide(s.x, s.y, s.secs || 0.8); if (k && !quiet) mark(k); await p.waitForTimeout(s.after || 500); return; }
    const r = await boxOf(s.sel);
    if (s.do === 'box') { if (k && !quiet) mark(k, r); return; }
    const txt = ((await p.locator(s.sel).first().textContent().catch(() => '')) || '') + ' ' + s.sel;
    if ((s.do === 'click' || s.do === 'type') && FORBID.test(txt) && !s.allow) throw new Error('refusing to click ' + s.sel);
    if (s.do === 'click' && /otSubmit/.test(s.sel)) {
      const chip = await p.textContent('#acctChip');
      if (!/paper/i.test(chip)) throw new Error('account is not Paper: ' + chip);
    }
    const x = s.at ? r.x + s.at[0] : r.x + r.width / 2, y = s.at ? r.y + s.at[1] : r.y + r.height / 2;
    await glide(s.do === 'hover' ? Math.min(r.x + r.width - 6, x + 30) : x, s.do === 'hover' ? r.y + r.height + 6 : y, s.secs || 0.8);
    if (!quiet && k) mark(k, r);
    if (s.do === 'click') { await p.mouse.down(); await p.mouse.up(); }
    if (s.do === 'type') { await p.mouse.down(); await p.mouse.up(); await p.keyboard.type(s.text, { delay: s.delay || 45 }); }
    await p.waitForTimeout(s.after || 1500);
  }

  try {
    for (const s of plan.steps) { if (s.optional) { try { await run(s, false); } catch (e) { M.notes.push(['skipped', s.mark || s.sel, String(e).slice(0, 120)]); } } else await run(s, false); }
  } catch (e) { M.error = String(e).slice(0, 300); console.error(M.error); }
  mark('end');
  await p.waitForTimeout(400);
  await cdp.send('Page.stopScreencast').catch(() => {});
  M.badge = await p.evaluate(() => document.getElementById('wsBadge')?.textContent).catch(() => '');
  await ctx.storageState({ path: path.join(out, 'state.json') });
  await b.close();
  // concat list: each frame lasts until the next one; times relative to t0
  frames.sort((a, z) => a[1] - z[1]);
  const lines = [];
  for (let i = 0; i < frames.length; i++) {
    const d = (i + 1 < frames.length ? frames[i + 1][1] : t0 + M.t.end) - frames[i][1];
    lines.push(`file 'frames/${frames[i][0]}'`, `duration ${Math.max(0.001, d).toFixed(4)}`);
  }
  if (frames.length) lines.push(`file 'frames/${frames[frames.length - 1][0]}'`);
  fs.writeFileSync(path.join(out, 'frames.txt'), lines.join('\n') + '\n');
  M.first_frame = frames.length ? +(frames[0][1] - t0).toFixed(3) : null;
  fs.writeFileSync(path.join(out, 'marks.json'), JSON.stringify(M, null, 1));
  console.log(JSON.stringify({ frames: frames.length, end: M.t.end, error: M.error || null, first: M.first_frame }));
})();
