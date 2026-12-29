"""The plan that ticks itself, in the real page (static/plan-watch.js, plan-watch-v1.js).

   python3 tests/test_plan_watch_browser.py          (PLAN_SHOTS=dir also saves screenshots)

Made-up candles close one at a time; the Plan tab, the ticket, the chart marks and the messages are
read back from the page. No price feed, no broker, and the test fails if any order is sent."""
import functools, http.server, os, socketserver, sys, threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from playwright.sync_api import sync_playwright
from tests.no_live_feed import no_live_feed

SHOTS = os.environ.get("PLAN_SHOTS", "")
fails = []


def check(ok, what, detail=""):
    print(("ok  " if ok else "FAIL ") + what + ("" if ok else f": {detail}"))
    if not ok:
        fails.append(what)


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


BOOT = """
(() => {
  window.PWSENT = 0; const send = OT.openPosition; OT.openPosition = function () { PWSENT++; return send.apply(OT, arguments); };
  window.BID = 1.0850; otQuote = id => ({ok: true, stale: false, bid: BID, ask: BID + .00008, last: BID, hasSpread: true, spread: .00008, src: 'test', age: 0, exec: false});
  otMarketOpen = () => true; S.balance = 10000; S.riskPct = 1; S.trades = []; TR.positions = []; TR.orders = []; S.wsConnected = true;
  const pb = Object.assign(JSON.parse(JSON.stringify(JPRO.TEMPLATES.find(t => t.name.startsWith('BOS')))), {id: 'pbx', markets: ['EUR/USD', 'GBP/USD'], timeframe: '1H'});
  pb.rules.push({id: 'own', text: 'I am calm', required: false}); JPRO.savePlaybooksLocal([pb]); const st = TDAY._state(); st.P.active = 'pbx'; st.P.talk = true; localStorage.setItem('protrader.day.told.v1', JSON.stringify({d: DAYCORE.dayKey(Date.now(), 'Africa/Lagos'), ids: ['hello']}));
  selectPair('frxEURUSD'); S.tf = '1h';
  /* closing prices: flat, a swing high at 110, a pullback to 100, then a break and a pullback into the zone */
  const FLAT = Array.from({length: 60}, (_, i) => 100 + (i % 2)), UP = [102, 104, 106, 108, 110, 108.5, 107, 105, 103, 101.5, 100];
  window.PATH = {start: FLAT.concat(UP, [103, 106, 109]), brk: [112, 115, 118], back: [115, 112, 109], away: [114, 118], dead: [103, 97]};
  window.feedPath = (sym, L) => {                       // the last value is the candle that closed just now
    const H = 3600, end = Math.floor(Date.now() / 1000 / H) * H, px = x => +(1.08 + (x - 100) * .0005).toFixed(5); let last = L[0];
    const bars = L.map((c, i) => { const o = last; last = c; return {time: end - (L.length - i) * H, open: px(o), close: px(c), high: px(Math.max(o, c) + .2), low: px(Math.min(o, c) - .2)}; });
    PLANW._state().DB.set(sym + '|1h', {bars, busy: false, next: 0, err: ''});
    if (sym === S.sym) { S.candles = bars.map(b => Object.assign({vol: 0}, b)).concat([{time: end, open: px(last), high: px(last), low: px(last), close: px(last), vol: 0}]); S.candleProvenance = null; BID = px(last); drawChart(); }
    TDAY.hush(); PLANW.tick(); TDAY.paint();
  };
})()
"""
PLAN = """(() => { const p = document.getElementById('planPane'), rows = [...p.querySelectorAll('[data-part^=rules] li')]; return {
  score: p.querySelector('.dxp-ring b').innerText.replace(/\\s/g, ''), head: p.querySelector('.dxp-score .grow b').textContent, sub: p.querySelector('.dxp-score .grow span').textContent,
  on: rows.map(r => r.classList.contains('on')), why: rows.map(r => (r.querySelector('small') || {}).textContent || ''), next: rows.findIndex(r => r.classList.contains('next')),
  chips: [...p.querySelectorAll('.pw-mk button')].map(b => b.textContent), fill: (p.querySelector('.pw-fill') || {}).innerText || '', wide: p.scrollWidth - p.clientWidth}; })()"""


def drawn(pg):
    """How many pixels of the entry zone's own colour are on the chart."""
    return pg.evaluate("""(() => { const c = CH.chart.takeScreenshot(true), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] === 217 && d[i + 1] === 119 && d[i + 2] === 6) n++; return n; })()""")


LABELS = """(() => { const T = PLANW._state().st.tags || [], ts = CH.chart.timeScale(), L = S.candles, g = ts.options().barSpacing; let clash = 0, covered = 0;
  T.forEach((t, i) => { T.slice(i + 1).forEach(u => { if (t.x < u.x + u.w && t.x + t.w > u.x && Math.abs(t.y - u.y) < t.h) clash++; });
    L.slice(-14).forEach(c => { const x = ts.timeToCoordinate(c.time); if (x > t.x - g * .45 && x < t.x + t.w + g * .45) covered += Math.max(0, Math.min(CH.candle.priceToCoordinate(c.low), t.y + t.h / 2) - Math.max(CH.candle.priceToCoordinate(c.high), t.y - t.h / 2)); }); });
  return {names: T.map(t => t.txt), clash, covered: Math.round(covered)}; })()"""
STRIP = """t => { showToast(t, 4000); const e = document.getElementById('voiceToast'), r = e.getBoundingClientRect(), nav = document.getElementById('mobileNav') || document.querySelector('.mobile-nav');
  return {whole: e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1, left: r.left, right: innerWidth - r.right, top: r.top, bottom: innerHeight - r.bottom, lines: Math.round(r.height / 17)}; }"""


def weigh(pg, who, check):
    """Bitcoin on 1-minute candles: each finished setup is weighed once. Strong ones are offered, weak ones are held back, and without history it says so."""
    pg.evaluate("""(() => {
      const pb = JPRO.getPlaybooksLocal()[0]; pb.markets = ['BTC/USD']; pb.timeframe = '1M'; JPRO.savePlaybooksLocal([pb]); TDAY.hush(); OT.consumeLevels(); PLANW._state().st.filled = null;
      if (!window.Q1) window.Q1 = otQuote; otQuote = id => ({ok: true, stale: false, bid: BID, ask: BID + .4, last: BID, hasSpread: true, spread: .4, src: 'test', age: 0, exec: false}); selectPair('cryBTCUSD'); S.tf = '1m'; S.wsConnected = true;
      const end = Math.floor(Date.now() / 60000) * 60, G = {900: 900, 3600: 3600, 14400: 14400, 86400: 86400}, mk = (n, sec) => Array.from({length: n}, (_, i) => { const w = Math.sin(i / 7) * 60, o = 100000 + w, c = 100000 + Math.sin((i + 1) / 7) * 60; return {epoch: Math.floor(end / sec) * sec - (n - i) * sec, open: o, close: c, high: Math.max(o, c) + 9, low: Math.min(o, c) - 9}; });
      window.LONGS = 0; FEEDX.request = async q => { if (q.granularity === 60) { LONGS++; const all = mk(6000, 60), to = q.end === 'latest' ? Infinity : q.end; return {candles: window.NOLONG ? [] : all.filter(c => c.epoch <= to).slice(-2000)}; } return {candles: mk(400, q.granularity)}; };
      window.SAY = 1; window.REAL = window.REAL || PLAN_SCORE.score; PLAN_SCORE.score = function () { const r = REAL.apply(this, arguments); window.GOT = r; return r && {value: SAY, line: r.line}; };
      window.btc = () => { const now = Math.floor(Date.now() / 60000) * 60, L = PATH.start.concat(PATH.brk, PATH.back), px = x => 100000 + (x - 100) * 12; let last = L[0]; const pre = Array.from({length: 120}, (_, i) => ({time: now - (L.length + 120 - i) * 60, open: 100000, close: 100006, high: 100010, low: 99996}));
        const bars = pre.concat(L.map((c, i) => { const o = last; last = c; return {time: now - (L.length - i) * 60, open: px(o), close: px(c), high: px(Math.max(o, c) + .2), low: px(Math.min(o, c) - .2)}; })); PLANW._state().DB.set('cryBTCUSD|1m', {bars, busy: false, next: 0, err: ''}); S.candles = bars.concat([{time: now, open: px(last), high: px(last), low: px(last), close: px(last), vol: 0}]); S.candleProvenance = null; BID = px(last); drawChart(); PLANW.tick(); TDAY.paint(); };
      btc();
    })()""")
    pg.wait_for_function("PLANW._state().model.m && PLANW._state().long.bars && ['15m', '1h', '4h', '1d'].every(t => (PLANW._state().DB.get('cryBTCUSD|' + t) || {}).bars)", timeout=15000); pg.evaluate("btc()"); pg.wait_for_timeout(400)
    v = pg.evaluate("({o: (o => o && [o.state, o.grade])(PLANW.offer()), n: PLANW._state().long.bars.length, got: window.GOT, longs: LONGS, head: PLANW.headline(PLANW.state(JPRO.getPlaybooksLocal()[0]), {left: ''})[0], fill: PLANW.fillHtml(JPRO.getPlaybooksLocal()[0], {})})")
    check(v["n"] >= 5000 and v["longs"] == 3, f"{who}: the history the score needs is fetched page by page, once", v)
    check(v["got"] and isinstance(v["got"]["value"], float) and .05 < v["got"]["line"] < .06, f"{who}: the real score answers on the page", v["got"])
    check(v["o"] == ["go", "strong"] and v["head"] == "A strong setup is here" and "One of the better ones" in v["fill"], f"{who}: a strong Bitcoin setup is offered and says why", v)
    pg.evaluate("SAY = 0; PLANW._state().SC.clear(); PLANW.live()"); v = pg.evaluate("({o: (o => o && [o.state, o.grade])(PLANW.offer()), fill: PLANW.fillHtml(JPRO.getPlaybooksLocal()[0], {}), pill: document.getElementById('pwGo').hidden})")
    check(v["o"] == ["weak", "weak"] and "Pass on this one" in v["fill"] and v["pill"], f"{who}: a weak one is held back, with the reason and a way round", v)
    pg.evaluate("PLANW.act.pwbest()"); check(pg.evaluate("PLANW.offer().state") == "go", f"{who}: with Best only off every setup is offered"); pg.evaluate("PLANW.act.pwbest()")
    pg.evaluate("NOLONG = 1; PLANW._state().long.bars = null; PLANW._state().long.next = 0; PLANW._state().SC.clear(); PLANW.tick()"); check(pg.evaluate("PLANW.offer().state") == "wait", f"{who}: while it is being weighed nothing is offered")
    pg.evaluate("window.D0 = Date.now; Date.now = () => D0() + 46000; S.wsConnected = true"); v = pg.evaluate("(() => { const now = Math.floor(Date.now() / 1000), z = PLANW._state().DB.get('cryBTCUSD|1m').bars; return [(o => o && [o.state, o.grade])(PLANW.offer()), PLANW.fillHtml(JPRO.getPlaybooksLocal()[0], {})]; })()"); pg.evaluate("Date.now = D0; NOLONG = 0")
    check(v[0] == ["go", "unknown"] and "Not weighed" in v[1], f"{who}: without its history it says so and leaves the choice to him", v)
    check(pg.evaluate("PWSENT") == 0, f"{who}: weighing sends nothing")


# The practice candles belong to the hour the page opens in. Every page starts at 20 past, so a real hour cannot turn halfway through.
CLOCK = """(() => { const R = Date, h = 3600e3, t0 = R.now(), off = (1200e3 - t0 % h + h) % h, now = () => R.now() + off;
  window.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } }; })()"""


def run(pg, phone):
    who = "phone" if phone else "desktop"
    pg.evaluate(BOOT)
    pg.evaluate("feedPath('frxGBPUSD', PATH.start); feedPath('frxEURUSD', PATH.start)")
    pg.evaluate("openMobilePanel('plan')" if phone else "setRTab('plan', null)"); pg.wait_for_timeout(700)
    v = pg.evaluate(PLAN)
    check(v["score"] == "0/5" and v["head"] == "Nothing yet" and "close above 1.0851" in v["sub"], f"{who}: before the break nothing is ticked and it says what it waits for", v)
    check(v["why"][-1] == "Yours to judge. Tap to tick it.", f"{who}: a rule only a person can judge stays theirs", v["why"])
    check(drawn(pg) == 0, f"{who}: nothing is drawn before there is a setup")

    # between two candles it shows that it is alive, what would change, and never ticks early
    beat = "(PLANW.pulse(), document.querySelector('.pw-beat').textContent)"
    t = pg.evaluate(beat); check("Last look" in t and "Next look in" in t and "away from what it waits for" in t, f"{who}: it says when it looked and when it looks again", t)
    pg.evaluate("(() => { const c = S.candles[S.candles.length - 1]; c.close = c.high = 1.0862; S.candleProvenance = {symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000}; PLANW.tick(); TDAY.paint(); })()"); pg.wait_for_timeout(300)
    v = pg.evaluate(PLAN); soon = pg.evaluate("[...document.querySelectorAll('.pw-soon')].map(e => e.textContent)")
    check(v["score"] == "0/5" and not any(v["on"]) and soon and soon[0] == "Would tick if this 1H candle closed right now", f"{who}: a candle still open can only say 'would tick'", (v["score"], soon))
    check("the close decides" in pg.evaluate(beat), f"{who}: and the line says the close decides")
    pg.evaluate("S.candleProvenance = null; S.wsConnected = false"); t = pg.evaluate(beat); check("Last look" in t and pg.evaluate("document.querySelector('.pw-bar').classList.contains('lost')") is False, f"{who}: a dropped line does not hide the last look", t)
    pg.evaluate("window.DN = Date.now; Date.now = () => DN() + 3600e3; 0"); t = pg.evaluate(beat); check("No prices reaching the app" in t and pg.evaluate("document.querySelector('.pw-bar').classList.contains('lost')"), f"{who}: no prices is not the same as a closed market", t)
    pg.evaluate("S.wsConnected = true"); t = pg.evaluate(beat); check("Catching up" in t, f"{who}: back online it says it is catching up", t)
    pg.evaluate("PLANW._state().DB.get('frxEURUSD|1h').same = true"); t = pg.evaluate(beat); check("looks closed" in t, f"{who}: and only a market that answers with the same candle looks closed", t)
    pg.evaluate("Date.now = DN; feedPath('frxEURUSD', PATH.start)"); pg.wait_for_timeout(300)
    t = pg.evaluate("""(() => { const pb = JPRO.getPlaybooksLocal()[0], keep = JSON.stringify(pb); const sw = JSON.parse(keep); sw.rules = [{id: 'a', text: 'Equal highs/lows or PDH/PDL swept', required: true}, {id: 'b', text: 'CHoCH confirms rejection', required: true}];
      JPRO.savePlaybooksLocal([sw]); PLANW.tick(); const v = PLANW.state(sw), was = BID; Object.assign(v.next, {up: 1.0700, down: 1.0900});          // the levels move with the time of day: set here
      const say = p => { BID = p; PLANW.pulse(); return document.querySelector('.pw-beat').textContent; }, N = v.next, mid = (N.up + N.down) / 2;
      const r = {set: !!v.setup, up: N.up, down: N.down, mid: say(mid), low: say(N.up - .0001)}; BID = was; JPRO.savePlaybooksLocal([JSON.parse(keep)]); PLANW.tick(); TDAY.paint(); return r; })()""")
    check(not t["set"] and t["up"] < t["down"] and "away from what it waits for" in t["mid"] and "the close decides" in t["low"], f"{who}: waiting for a sweep it measures to the low below or the high above", t)

    away, back = ("closeMobilePanel()", "openMobilePanel('plan')") if phone else ("setRTab('trade', null)", "setRTab('plan', null)")
    pg.evaluate(away); pg.wait_for_timeout(400)
    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk.slice(0, 1)))"); pg.wait_for_timeout(300)
    check("EUR/USD 1H: one chart check to go" in pg.evaluate("document.getElementById('voiceText').textContent") and pg.evaluate("!document.getElementById('dxSay')"), f"{who}: one check to go is a short message, not a card")
    pg.evaluate(back); pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk))"); pg.wait_for_timeout(600)
    v = pg.evaluate(PLAN)
    check(v["score"] == "2/5" and v["on"][0] and v["on"][2] and not v["on"][1] and v["next"] == 1, f"{who}: the break and the block tick themselves, the zone is next", v)
    check(v["head"] == "A buy setup is forming" and "Waits for a close between" in v["sub"], f"{who}: it says what is still missing", v)

    pg.evaluate("window.CHIME = 0; const _f = ALERT_ENGINE.fire; ALERT_ENGINE.fire = e => { CHIME++; return _f(e); }; feedPath('frxEURUSD', PATH.start.concat(PATH.brk, PATH.back)); 0"); pg.wait_for_timeout(500)
    v = pg.evaluate(PLAN)
    check(pg.evaluate("CHIME === 1 && !document.getElementById('dxSay')"), f"{who}: a trader already reading the plan hears it, and no card covers it")
    pg.evaluate(away); pg.wait_for_timeout(400)
    pg.evaluate("localStorage.removeItem('protrader.day.told.v1'); TDAY.tell('hello', {t: 'Good morning', s: 'A greeting.'}); localStorage.removeItem('protrader.planwatch.told.v1')"); check("Good morning" in pg.evaluate("document.getElementById('dxSay').innerText"), f"{who}: a greeting is on screen")
    pg.evaluate("PLANW.tick()"); pg.wait_for_timeout(300)          # the setup is worth more than the greeting
    check(v["score"] == "3/5" and v["head"] == "Your setup is here" and "for a buy" in v["sub"] and v["chips"][0].endswith("Ready"), f"{who}: the chart part completes", v)
    go = "(PLANW.live(), (g => ({text: g.hidden ? '' : g.innerText.replace(/\\n+/g, ' | '), box: JSON.parse(JSON.stringify(g.getBoundingClientRect())), chart: JSON.parse(JSON.stringify(document.getElementById('lwChart').getBoundingClientRect()))}))(document.getElementById('pwGo')))"
    g = pg.evaluate(go); check("Buy setup" in g["text"] and "Apply to trade" in g["text"] and "cost 2%" in g["text"] and pg.evaluate("!document.getElementById('dxSay')"), f"{who}: the chart in front of him says it, with the button, and the greeting makes way", g)
    check(g["box"]["left"] >= g["chart"]["left"] and g["box"]["right"] <= g["chart"]["right"] and g["box"]["top"] >= g["chart"]["top"] and g["box"]["bottom"] <= g["chart"]["bottom"], f"{who}: it stays on the chart", g)
    clash = pg.evaluate("(() => { const p = PLANW._state().st.box, H = 8.5; return (PLANW._state().st.tags || []).filter(t => t.x < p.x + p.w && t.x + t.w > p.x && t.y - H < p.y + p.h && t.y + H > p.y).map(t => t.txt); })()"); check(not clash, f"{who}: no chart label sits under it", clash)
    pg.click("#pwGo [data-dx=pwhide]"); pg.wait_for_timeout(200); check(pg.evaluate(go)["text"] == "", f"{who}: it can be put away"); pg.evaluate("PLANW._state().st.mute = null")
    pg.evaluate(back); pg.wait_for_timeout(500)
    check(drawn(pg) > 0, f"{who}: the entry zone is drawn on the chart")
    lb = pg.evaluate(LABELS)                # covered: pixels of the last 14 candles under a label. Two label heights at most; fixed spots gave 123 here and one label on another
    check(len(lb["names"]) == 4 and lb["clash"] == 0 and lb["covered"] <= 34, f"{who}: the labels keep off each other and off the newest candles", lb)
    check(pg.evaluate("TK.slOn") is False, f"{who}: the ticket is untouched until asked")

    # Apply to trade: one tap does the side, the stop, the target and the size, opens the ticket, and sends nothing
    check("Apply to trade" in v["fill"] and "0.2 lots" in v["fill"] and "Cost is fine: the spread is 2% of this stop" in pg.evaluate("document.querySelector('.pw-cost').textContent"), f"{who}: the plan shows the whole trade before it is applied", v["fill"])
    pg.evaluate("OT.setType('limit'); TK.auto = false; TK.volume = 0.5"); pg.click("#planPane [data-dx=pwapply]"); pg.wait_for_timeout(700)
    t = pg.evaluate("({side: TK.side, sl: TK.sl, tp: TK.tp, on: TK.slOn && TK.tpOn, type: TK.type, lots: TK.volume, loss: otPnl('buy', BID + .00008, TK.sl, TK.volume, S.sym), sent: PWSENT, tab: document.querySelector('.rtab.active').dataset.tab, open: document.getElementById('rightPanel').getClientRects().length > 0, strip: document.getElementById('pwTicket').innerText, buy: (r => r.top >= 0 && r.bottom <= innerHeight)(document.getElementById('otSubmit').getBoundingClientRect())})")
    check(t["side"] == "buy" and t["on"] and t["sl"] < 1.08 < t["tp"] and t["type"] == "market", f"{who}: side, stop, target and market order are on the ticket", t)
    check(t["lots"] == 0.2 and -100 <= t["loss"] < -90, f"{who}: a lot typed earlier gives way to the size from his risk", t)
    check(t["tab"] == "trade" and t["open"] and "from your plan" in t["strip"] and "Nothing is sent until you press Buy" in t["strip"] and "Cost is fine" in t["strip"], f"{who}: the ticket is open and says where the levels came from", t)
    check(t["sent"] == 0, f"{who}: applying sends nothing", t)
    if phone: check(t["buy"], f"{who}: Buy is on the screen, without scrolling", t)
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f"{SHOTS}/{who}-ticket.png")
    plan = pg.evaluate("JPRO.getTicketSelection().plan"); check(plan["tf"] == "1h" and plan["cost"] == 0.017 and plan["lag"] >= 0, f"{who}: the timeframe, the cost and the delay travel with the trade", plan)
    pg.evaluate(back); pg.wait_for_timeout(400); v = pg.evaluate(PLAN)
    check(v["score"] == "5/5" and v["head"] == "Matches your plan" and "Plan read" in pg.evaluate("document.querySelector('.dxp-ft').innerText") and pg.evaluate(go)["text"] == "", f"{who}: that makes 5 of 5, counts as reading the plan, and the pill is gone", v)
    ticks = pg.evaluate("JPRO.getTicketSelection().checkedRules.length"); check(ticks == 5, f"{who}: the ticks travel with the trade into the journal", ticks)
    # price moves on: the ticket says so, and a second Apply is refused once it has gone too far
    strip = "(PLANW.live(), document.getElementById('pwTicket').innerText)"
    pg.evaluate("BID = 1.0855"); t = pg.evaluate(strip); check("Price moved a little" in t and "Update" in t, f"{who}: a small move offers to update the target", t)
    pg.evaluate("BID = 1.0870"); t = pg.evaluate(strip); check("Price has moved" in t and "% of the stop" in t and pg.evaluate("TK.slOn && TK.tpOn"), f"{who}: a big move is called what it is, and the stop is not taken away behind his back", t)
    was = pg.evaluate("TK.tp"); pg.evaluate("PLANW.act.pwapply()"); pg.wait_for_timeout(200); check("Too late, price has moved" in pg.evaluate("document.getElementById('voiceText').textContent") and pg.evaluate("TK.tp") == was, f"{who}: too late is too late")
    pg.evaluate("BID = 1.0845; PLANW.live(); TDAY.paint()")
    # the spread is a big part of a small stop: it says so and still lets him decide
    pg.evaluate("window.Q0 = otQuote; otQuote = id => Object.assign(Q0(id), {ask: BID + .0016, spread: .0016}); PLANW.live()"); t = pg.evaluate(strip); check("Very costly: the spread is" in t, f"{who}: a costly spread is said out loud", t); check(pg.evaluate("PLANW.offer().state") == "cost" and pg.evaluate("TK.slOn && TK.tpOn"), f"{who}: what is on the ticket stays there")
    # over a tenth of the stop it is not offered: the reason, and a way to take it all the same. The switch turns the rule off
    pg.evaluate("OT.consumeLevels(); PLANW._state().st.filled = null; PLANW.live(); TDAY.paint()"); pg.wait_for_timeout(200); v = pg.evaluate(PLAN); check("costs too much" in v["head"] and "Skip this one" in v["fill"] and pg.evaluate("document.getElementById('pwGo').hidden"), f"{who}: a setup that costs too much is held back, with the reason", v)
    pg.click("#planPane [data-dx=pwforce]"); pg.wait_for_timeout(400); check(pg.evaluate("TK.slOn && TK.tpOn && PWSENT === 0"), f"{who}: and can still be put on the ticket"); pg.evaluate("OT.consumeLevels(); PLANW._state().st.filled = null"); pg.evaluate(back); pg.evaluate("TDAY.paint()"); pg.wait_for_timeout(200)
    pg.click("#planPane [data-dx=pwbest]"); pg.wait_for_timeout(200); check(pg.evaluate("PLANW.offer().state") == "go", f"{who}: the switch offers costly setups again"); pg.evaluate("PLANW.act.pwbest()")
    # a shut market, a lost connection and frozen candles: nothing to take, whatever the chart looked like before
    pg.evaluate("otQuote = Q0; window.M0 = otMarketOpen; otMarketOpen = () => false"); check(pg.evaluate("PLANW.offer().state") == "shut", f"{who}: a shut market offers nothing"); pg.evaluate("otMarketOpen = M0; S.wsConnected = false"); check(pg.evaluate("PLANW.offer().state") == "wait", f"{who}: no connection, no offer"); pg.evaluate("S.wsConnected = true")
    pg.evaluate("TK.slOn = false; PLANW.act.pwapply('frxEURUSD|1h')"); pg.wait_for_timeout(700); pg.evaluate("otQuote = id => Object.assign(Q0(id), {ask: BID + .0016, spread: .0016}); PLANW.live()"); pg.evaluate(back)
    # a stop closer than the market allows could never be placed: no button, and the reason
    pg.evaluate("window.M0 = otMinDist; otMinDist = () => .01; TDAY.paint()"); t = pg.evaluate(PLAN); check(pg.evaluate("PLANW.offer().state") == "tight" and t["head"] == "Too small to trade" and "Apply" not in t["fill"], f"{who}: a setup too small to place is not offered", t)
    pg.evaluate("otMinDist = M0; otQuote = Q0; PLANW.live(); TDAY.paint()"); pg.wait_for_timeout(200)
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f"{SHOTS}/{who}.png")

    # a tick changed by hand wins, can be handed back, and does not follow the trader to the next setup
    pg.click("#planPane [data-dx=planrule] >> nth=0"); pg.wait_for_timeout(300); v = pg.evaluate(PLAN)
    check(v["score"] == "4/5" and v["why"][0].startswith("Unticked by you. The app reads: Closed above"), f"{who}: a tap overrules the app and says so", v)
    pg.click("#planPane [data-dx=pwauto]"); pg.wait_for_timeout(300); check(pg.evaluate(PLAN)["score"] == "5/5", f"{who}: and can be handed back")
    pg.click("#planPane [data-dx=pwterm] >> nth=0"); pg.wait_for_timeout(200); check("break of structure" in pg.evaluate("document.querySelector('.pw-term')?.textContent || ''"), f"{who}: every check can be explained")
    pg.click("#planPane [data-dx=pwterm] >> nth=0")
    pg.click("#planPane [data-dx=planrule] >> nth=1"); pg.wait_for_timeout(200)

    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk, PATH.back, PATH.away))"); pg.wait_for_timeout(300); v = pg.evaluate(PLAN)
    check(v["on"][0] and not v["on"][1], f"{who}: price leaves the zone and that tick comes off", v)
    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk, PATH.back, PATH.away, PATH.dead))"); pg.wait_for_timeout(400); v = pg.evaluate(PLAN)
    check(v["head"] == "Setup is off" and "closed through" in v["sub"] and not any(v["on"][:4]), f"{who}: a failed setup takes every chart tick off and says why", v)
    check(pg.evaluate("Object.keys(JPRO.ticketHand('pbx')).length") == 0, f"{who}: hand ticks go with the setup they were made on")
    check("order block was closed through" in pg.evaluate("document.querySelector('.pw-log').innerText"), f"{who}: the record keeps it")
    check("belong to a setup that is over" in v["fill"], f"{who}: it warns that the ticket still holds the failed setup's levels", v["fill"])
    pg.click("#planPane [data-dx=pwclear]"); pg.wait_for_timeout(300)
    check(pg.evaluate("!TK.slOn && !TK.tpOn && !document.querySelector('.pw-fill')"), f"{who}: and takes them off when asked")
    # on 1-minute charts half the setups leave the zone with the next candle: the button stays while price is close
    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk, PATH.back, [110])); { const L = PLANW._state().DB.get('frxEURUSD|1h').bars, z = L[L.length - 1]; z.close += .00001; z.open = z.low = z.close - .0001; S.candles.find(b => b.time === z.time).open = S.candles.find(b => b.time === z.time).low = z.low; PLANW.tick(); TDAY.paint(); }"); pg.wait_for_timeout(300); v = pg.evaluate(PLAN)
    check(v["score"] == "2/5" and v["head"] == "Your setup is still good" and "Apply to trade" in v["fill"], f"{who}: one candle later the setup can still be applied", v)
    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk, PATH.back, [114]))"); pg.wait_for_timeout(300); v = pg.evaluate(PLAN)
    check("Apply" not in v["fill"] and "Too late, price has moved" in pg.evaluate("document.getElementById('planPane').innerText"), f"{who}: and not once price has left without him", v)
    pg.evaluate("feedPath('frxEURUSD', PATH.start.concat(PATH.brk)); TDAY.paint()"); pg.wait_for_timeout(300); v = pg.evaluate(PLAN)
    check("Get ready" in v["fill"] and "Buy near" in v["fill"] and "lots" in v["fill"] and pg.evaluate("!document.querySelector('#planPane [data-dx=pwapply]')"), f"{who}: with one check left it shows the likely trade and no button", v["fill"])
    check(v["wide"] <= 0 and pg.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0, f"{who}: nothing runs off the side", v["wide"])

    # a laptop that slept wakes to a half-drawn candle whose time is up: it is not a closed candle until the next one starts
    t = pg.evaluate("""(() => { const H = 3600, end = Math.floor(Date.now() / 1000 / H) * H, mk = (n, last) => Array.from({length: n}, (_, i) => ({time: last - (n - 1 - i) * H, open: 1.08, high: 1.081, low: 1.079, close: 1.0800 + (i % 3) * .0001, vol: 0}));
      const db = PLANW._state().DB, keep = [S.candles, S.candleProvenance, db.get('frxEURUSD|1h')], lastRead = () => { db.delete('frxEURUSD|1h'); PLANW.tick(); const d = db.get('frxEURUSD|1h'); return d.bars ? (end - d.bars[d.bars.length - 1].time) / H : null; };
      S.candleProvenance = {symbol: 'frxEURUSD', timeframe: '1h', source: 'Deriv', observedAt: Date.now() / 1000}; S.candles = mk(100, end - H); const woke = lastRead(); S.candles = mk(100, end); const next = lastRead();
      [S.candles, S.candleProvenance] = keep; db.set('frxEURUSD|1h', keep[2]); TDAY.hush(); PLANW.tick(); return {woke, next}; })()""")
    check(t == {"woke": 2, "next": 1}, f"{who}: a half-drawn candle is never read as closed", t)

    # another market in the plan completes while this one is on screen; in Quick mode it must not put a card over the buttons
    pg.evaluate("TDAY.hush(); BID = 1.0845; feedPath('frxGBPUSD', PATH.start.concat(PATH.brk, PATH.back))"); pg.wait_for_timeout(300)
    check("GBP/USD 1H" in pg.evaluate("document.getElementById('dxSay')?.innerText || ''"), f"{who}: a setup on another market in the plan is announced")
    say = pg.evaluate("document.getElementById('dxSay').innerText"); check("Apply to trade" in say and "Show me" in say and "stop 1.0" in say and "not that it will win" in say, f"{who}: the card holds the trade, the button and the honest line", say)
    pg.evaluate("TK.slOn = false; TK.sl = null"); pg.click("#dxSay [data-dx=pwapply]"); pg.wait_for_timeout(900); check(pg.evaluate("S.sym === 'frxGBPUSD' && TK.slOn && TK.tpOn && PWSENT === 0 && document.querySelector('.rtab.active').dataset.tab === 'trade'"), f"{who}: one tap goes there and fills the ticket"); pg.evaluate("OT.consumeLevels(); PLANW._state().st.filled = null")
    pg.evaluate("selectPair('frxEURUSD'); TDAY.hush(); window.QA = QX.active; QX.active = () => true; localStorage.removeItem('protrader.planwatch.told.v1'); PLANW._state().RES.clear(); feedPath('frxGBPUSD', PATH.start.concat(PATH.brk, PATH.back)); QX.active = QA; 0")
    check(pg.evaluate("!document.getElementById('dxSay') && document.getElementById('voiceText').textContent").__str__().startswith("Your setup is here: GBP/USD"), f"{who}: in Quick mode it is one line of text, never a card")
    pg.evaluate("openMobilePanel('plan')" if phone else "setRTab('plan', null)")
    # a playbook that is not switched on is never watched: the panel says so and one tap starts it
    pg.evaluate("TDAY._state().P.active = null; TDAY.paint()"); pg.wait_for_timeout(300); t = pg.evaluate("document.getElementById('planPane').innerText")
    check("Nothing is being watched yet" in t and "not switched on" in t, f"{who}: no active playbook is said out loud", t[:120])
    pg.click("#planPane [data-dx=use]"); pg.wait_for_timeout(500); check(pg.evaluate("TDAY._state().P.active") == "pbx" and pg.evaluate("!!document.querySelector('.pw-live')"), f"{who}: and one tap switches it on")
    pg.click("#planPane [data-dx=pwon]"); pg.wait_for_timeout(300)
    check(pg.evaluate("document.querySelector('.pw-live').textContent") == "Not watching" and pg.evaluate("TDAY.ticketCtx().watch") is None, f"{who}: it can be switched off")
    dead = pg.evaluate("(() => { showToast('A message as wide as the ones the app really shows here.', 50); const r = document.getElementById('voiceToast').getBoundingClientRect(), e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!(e && e.closest('#voiceToast')); })()")
    check(not dead, f"{who}: a message strip never swallows a tap")
    long = pg.evaluate(STRIP, "These records are saved in this browser but exceed the account sync limit. Export a copy, then remove older records to resume sync."); pg.wait_for_timeout(400)
    check(long["whole"] and long["left"] >= 8 and long["right"] >= 8 and long["top"] > 0 and long["bottom"] > 0, f"{who}: a long message is shown whole", long)
    check(pg.evaluate("PWSENT") == 0, f"{who}: no order was ever sent")
    check(not pg.errs, f"{who}: no page errors", pg.errs[:3])


def main():
    httpd = serve()
    with sync_playwright() as p:
        b = p.chromium.launch()
        for phone in (False, True):
            ctx = b.new_context(viewport={"width": 390, "height": 844} if phone else {"width": 1440, "height": 900}, is_mobile=phone, has_touch=phone, locale="en-NG", timezone_id="Africa/Lagos")
            no_live_feed(ctx); ctx.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
            ctx.add_init_script(CLOCK)
            pg = ctx.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e) + " @ " + (e.stack or "")[:300]))
            pg.goto(f"http://127.0.0.1:{httpd.server_address[1]}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("window.TDAY && TDAY._state().ready && window.PLANW && typeof CH !== 'undefined' && CH.ready", timeout=30000); pg.wait_for_timeout(1200)
            run(pg, phone)
            pg.goto(pg.url, wait_until="domcontentloaded"); pg.wait_for_function("window.TDAY && TDAY._state().ready && window.PLANW && typeof CH !== 'undefined' && CH.ready", timeout=30000); pg.wait_for_timeout(1200)
            pg.evaluate("localStorage.removeItem('protrader.planwatch.v1')"); pg.reload(wait_until="domcontentloaded"); pg.wait_for_function("window.TDAY && TDAY._state().ready && window.PLANW && CH.ready", timeout=30000); pg.wait_for_timeout(1200)
            pg.evaluate(BOOT); weigh(pg, "phone" if phone else "desktop", check); check(not pg.errs, f"{'phone' if phone else 'desktop'}: no page errors while weighing", pg.errs[:3]); ctx.close()
        b.close()
    httpd.shutdown()
    print("FAILED: " + ", ".join(fails) if fails else "all good"); sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
