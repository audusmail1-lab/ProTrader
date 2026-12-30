"""The order button stays in view on the ticket, at every screen shape, and says why when it cannot be pressed.

   python3 tests/test_ticket_button_browser.py          (TICKET_SHOTS=dir also saves screenshots)

No price feed, no broker, and the test fails if any order is sent."""
import functools, http.server, os, socketserver, sys, threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from playwright.sync_api import sync_playwright
from tests.no_live_feed import no_live_feed

SHOTS = os.environ.get("TICKET_SHOTS", "")
fails = []
#          name            width height touch themes
SHAPES = [("computer",      1440,  900, False, ("dark", "light", "forest")),
          ("laptop",        1280,  720, False, ("dark",)),
          ("big screen",    1920, 1080, False, ("dark",)),
          ("iPad wide",     1180,  820, True, ("dark", "light")),
          ("iPad tall",      820, 1180, True, ("dark",)),
          ("iPad mini",     1024,  768, True, ("dark",)),
          ("phone",          390,  844, True, ("dark", "light", "forest")),
          ("small phone",    360,  640, True, ("dark",)),
          ("phone sideways", 844,  390, True, ("dark",))]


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
  window.ORDERS_OUT = 0; OT.openPosition = async () => { ORDERS_OUT++; return {status: 'rejected'}; };
  otQuote = id => ({ok: true, stale: false, bid: 1.0850, ask: 1.08508, last: 1.0850, mid: 1.08504, hasSpread: true, spread: .00008, src: 'test', age: 0, exec: false});
  otMarketOpen = () => true; S.balance = 10000; S.riskPct = 1; S.trades = []; TR.positions = []; TR.orders = []; S.wsConnected = true;
  selectPair('frxEURUSD'); isMobile() ? openMobilePanel('trade') : setRTab('trade', null); OT.setStage('before');
  window.stop = on => { TK.slOn = on; if (on) TK.sl = 1.0830; TK.tpOn = on; if (on) TK.tp = 1.0890; TK.auto = true; if (on) OT.sizeToRisk(true); OT.render(); };
  stop(false);
})()
"""
WHERE = """
(() => {
  const r = e => { const b = e.getBoundingClientRect(); return {t: b.top, b: b.bottom, l: b.left, r: b.right}; };
  const btn = document.getElementById('otSubmit'), body = document.querySelector('.right-panel .rpanel-body'), b = r(btn), p = r(body), why = document.getElementById('otWhy'), bub = document.getElementById('vxBub');
  const hit = x => { const e = document.elementFromPoint(b.l + (b.r - b.l) * x, (b.t + b.b) / 2); return e === btn; };
  return {top: Math.round(b.t), inView: b.t >= p.t && b.b <= Math.min(p.b, innerHeight) + 1, hit: [.04, .5, .96].map(hit), off: btn.disabled, why: why.hidden ? '' : why.textContent,
          status: document.getElementById('otStatus').textContent, longer: body.scrollHeight - body.clientHeight, sideways: body.scrollWidth - body.clientWidth, aria: bub && bub.offsetParent !== null ? r(bub) : null, right: b.r, bottom: b.b};
})()
"""


def run(pg, name, theme):
    who = f"{name}, {theme}"
    pg.evaluate(BOOT)
    pg.wait_for_timeout(500)
    a = pg.evaluate(WHERE)
    check(a["inView"] and all(a["hit"]) or a["inView"] and a["off"], f"{who}: the button is in view on a fresh ticket", a)
    check(a["off"] and "stop loss" in a["why"].lower(), f"{who}: grey, and it says a stop is missing", a)
    if SHOTS:
        pg.screenshot(path=os.path.join(SHOTS, f"ticket-{name.replace(' ', '-')}-{theme}-fresh.png"))
    # the reason leads to the place that fixes it
    pg.evaluate("document.querySelector('.right-panel .rpanel-body').scrollTop = 0; document.getElementById('otWhy').click()")
    pg.wait_for_timeout(600)
    spot = pg.evaluate("(() => { const e = document.getElementById('otSlErr').getBoundingClientRect(), f = document.getElementById('otFoot').getBoundingClientRect(), p = document.querySelector('.right-panel .rpanel-body').getBoundingClientRect(); return e.height > 0 && e.top >= p.top - 1 && e.bottom <= f.bottom; })()")
    check(spot, f"{who}: pressing the reason shows the stop loss field")

    pg.evaluate("stop(true)")
    pg.wait_for_timeout(350)
    pg.evaluate("document.querySelector('.right-panel .rpanel-body').scrollTop = 0")
    at_foot = pg.evaluate(WHERE)["top"]
    check(at_foot == a["top"], f"{who}: the button stays put when the ticket is filled in", (a["top"], at_foot))
    for where, top in (("at the top", 0), ("half way", 160), ("at the end", 99999)):
        pg.evaluate(f"document.querySelector('.right-panel .rpanel-body').scrollTop = {top}")
        pg.wait_for_timeout(120)
        z = pg.evaluate(WHERE)
        check(z["inView"] and all(z["hit"]) and not z["off"], f"{who}: ready to press, scrolled {where}", z)
        check(z["top"] == at_foot, f"{who}: in the same place, scrolled {where}", (at_foot, z))
        check(z["why"] == "" and z["sideways"] <= 1, f"{who}: no reason shown and nothing sideways, scrolled {where}", z)

    # a message comes above it: the button does not move under a finger
    pg.evaluate("document.querySelector('.right-panel .rpanel-body').scrollTop = 0")
    before = pg.evaluate(WHERE)["top"]
    pg.evaluate("OT.status('Close rejected: the market moved. Try again when you see a live price.', 'bad')")
    after = pg.evaluate(WHERE)
    check(after["top"] == before and all(after["hit"]) and after["status"], f"{who}: a message does not move the button", (before, after))
    pg.evaluate("OT.status('')")

    # a rule that stops the trade is named too
    pg.evaluate("S.trades = [1, 2, 3].map(i => ({id: i, sym: 'frxEURUSD', pair: 'EUR/USD', type: 'buy', volume: .1, entry: 1.08 + i / 1e4, exit: 1.08, pnl: -20, openTime: Date.now() - 6e4, closeTime: Date.now() - 1000, won: false, final: true})); OT.render()")
    held = pg.evaluate(WHERE)
    check(held["off"] and held["why"] == "Done for today" and held["inView"], f"{who}: after three losses it says so", held)
    asks = "(() => { const e = document.getElementById('otSummary'); return e.getClientRects().length ? e.innerText : ''; })()"
    check("Set a stop loss" not in pg.evaluate(asks), f"{who}: a closed day does not ask for a stop as well", pg.evaluate(asks))
    pg.evaluate("S.trades = []; OT.render()")
    check(pg.evaluate("TK.slOn") or "Set a stop loss" in pg.evaluate(asks), f"{who}: and asks again on an open day", pg.evaluate(asks))

    # the small round ARIA button keeps its corner; the order button sits beside it
    pg.evaluate("VOICE.open(false)")
    pg.wait_for_timeout(500)
    pg.evaluate("[...document.querySelectorAll('.vx-wrap button')].find(b => /minimi|smaller|tuck/i.test((b.title || '') + (b.getAttribute('aria-label') || ''))).click()")
    pg.wait_for_timeout(500)
    pg.evaluate("isMobile() && openMobilePanel('trade'); stop(true); document.querySelector('.right-panel .rpanel-body').scrollTop = 0")
    pg.wait_for_timeout(500)
    m = pg.evaluate(WHERE)
    apart = m["aria"] and (m["right"] <= m["aria"]["l"] or m["bottom"] <= m["aria"]["t"] or m["top"] >= m["aria"]["b"])
    check(m["inView"] and all(m["hit"]) and apart, f"{who}: the round ARIA button does not cover it", m)
    if SHOTS:
        pg.screenshot(path=os.path.join(SHOTS, f"ticket-{name.replace(' ', '-')}-{theme}-aria.png"))

    pg.evaluate("OT.setStage('during')")
    pg.wait_for_timeout(200)
    check(pg.evaluate("document.getElementById('otFoot').offsetParent === null"), f"{who}: it is not on the open trades page")
    check(pg.evaluate("ORDERS_OUT") == 0, f"{who}: no order was ever sent")
    check(not pg.errs, f"{who}: no page errors", pg.errs[:3])


def main():
    httpd = serve()
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, w, h, touch, themes in SHAPES:
            for theme in themes:
                ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=touch and min(w, h) < 500, has_touch=touch, locale="en-NG", timezone_id="Africa/Lagos")
                ctx.add_init_script(f"try {{ localStorage.setItem('protrader.review.v1', JSON.stringify({{tour: 1}})); localStorage.setItem('protrader.theme.v1', '{theme}'); }} catch (e) {{}}")
                no_live_feed(ctx)
                ctx.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
                pg = ctx.new_page()
                pg.errs = []
                pg.on("pageerror", lambda e, pg=pg: pg.errs.append(str(e)[:200]))
                pg.goto(f"http://127.0.0.1:{httpd.server_address[1]}/protrader_mobile.html", wait_until="domcontentloaded")
                pg.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof OT !== 'undefined' && window.TDAY && window.PROP && typeof VOICE !== 'undefined'", timeout=30000)
                pg.wait_for_timeout(700)
                run(pg, name, theme)
                ctx.close()
        b.close()
    httpd.shutdown()
    print("FAILED: " + ", ".join(fails) if fails else "all good")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
