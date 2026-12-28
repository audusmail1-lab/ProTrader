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
    say = pg.evaluate("document.getElementById('dxSay')?.innerText || ''")
    check("Your setup is here: EUR/USD 1H" in say and "not that it will win" in say, f"{who}: a card says so once", say)
    pg.evaluate("TDAY.hush(); PLANW.tick()"); check(pg.evaluate("!document.getElementById('dxSay')"), f"{who}: and only once")
    pg.evaluate(back); pg.wait_for_timeout(500)
    check(drawn(pg) > 0, f"{who}: the entry zone is drawn on the chart")
    lb = pg.evaluate(LABELS)                # covered: pixels of the last 14 candles under a label. Two label heights at most; fixed spots gave 123 here and one label on another
    check(len(lb["names"]) == 4 and lb["clash"] == 0 and lb["covered"] <= 34, f"{who}: the labels keep off each other and off the newest candles", lb)
    check(pg.evaluate("TK.slOn") is False, f"{who}: the ticket is untouched until asked")
    check(pg.evaluate("!!document.getElementById('pwChartCta') && document.getElementById('pwChartCta').innerText.includes('Apply to trade')"), f"{who}: floating chart pill shows Apply to trade")

    pg.click("#planPane [data-dx=pwfill]"); pg.wait_for_timeout(500)
    t = pg.evaluate("({side: TK.side, sl: TK.sl, tp: TK.tp, on: TK.slOn && TK.tpOn, sent: PWSENT, applied: JSON.parse(localStorage.getItem('protrader.planwatch.applied.v1') || '[]').length, read: !!JSON.parse(localStorage.getItem('protrader.plan.v1') || '{}').read})")
    check(t["side"] == "buy" and t["on"] and t["sl"] < 1.08 < t["tp"], f"{who}: Apply to trade fills the ticket", t)
    check(t["sent"] == 0, f"{who}: filling the ticket sends nothing", t)
    check(t["applied"] >= 1 and t["read"], f"{who}: Apply logs the setup and marks plan read", t)
    pg.evaluate(back); pg.wait_for_timeout(400)
    v = pg.evaluate(PLAN)
    check(v["score"] == "5/5" and v["head"] == "Matches your plan", f"{who}: the stop and target on the ticket finish the plan", v)
    ticks = pg.evaluate("JPRO.getTicketSelection().checkedRules.length"); check(ticks == 5, f"{who}: the ticks travel with the trade into the journal", ticks)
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
    check(v["wide"] <= 0 and pg.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0, f"{who}: nothing runs off the side", v["wide"])

    # a laptop that slept wakes to a half-drawn candle whose time is up: it is not a closed candle until the next one starts
    t = pg.evaluate("""(() => { const H = 3600, end = Math.floor(Date.now() / 1000 / H) * H, mk = (n, last) => Array.from({length: n}, (_, i) => ({time: last - (n - 1 - i) * H, open: 1.08, high: 1.081, low: 1.079, close: 1.0800 + (i % 3) * .0001, vol: 0}));
      const db = PLANW._state().DB, keep = [S.candles, S.candleProvenance, db.get('frxEURUSD|1h')], lastRead = () => { db.delete('frxEURUSD|1h'); PLANW.tick(); const d = db.get('frxEURUSD|1h'); return d.bars ? (end - d.bars[d.bars.length - 1].time) / H : null; };
      S.candleProvenance = {symbol: 'frxEURUSD', timeframe: '1h', source: 'Deriv', observedAt: Date.now() / 1000}; S.candles = mk(100, end - H); const woke = lastRead(); S.candles = mk(100, end); const next = lastRead();
      [S.candles, S.candleProvenance] = keep; db.set('frxEURUSD|1h', keep[2]); TDAY.hush(); PLANW.tick(); return {woke, next}; })()""")
    check(t == {"woke": 2, "next": 1}, f"{who}: a half-drawn candle is never read as closed", t)

    # another market in the plan completes while this one is on screen; in Quick mode it must not put a card over the buttons
    pg.evaluate("TDAY.hush(); feedPath('frxGBPUSD', PATH.start.concat(PATH.brk, PATH.back))"); pg.wait_for_timeout(300)
    check("GBP/USD 1H" in pg.evaluate("document.getElementById('dxSay')?.innerText || ''"), f"{who}: a setup on another market in the plan is announced")
    pg.click("#dxSay [data-dx=pwopen]"); pg.wait_for_timeout(500); check(pg.evaluate("S.sym") == "frxGBPUSD", f"{who}: one tap goes there")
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
            pg = ctx.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e) + " @ " + (e.stack or "")[:300]))
            pg.goto(f"http://127.0.0.1:{httpd.server_address[1]}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("window.TDAY && TDAY._state().ready && window.PLANW && typeof CH !== 'undefined' && CH.ready", timeout=30000); pg.wait_for_timeout(1200)
            run(pg, phone); ctx.close()
        b.close()
    httpd.shutdown()
    print("FAILED: " + ", ".join(fails) if fails else "all good"); sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
