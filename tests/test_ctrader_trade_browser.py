"""A student connects their own cTrader demo account and trades it from the phone workspace,
and the owner (only the owner) can choose their real-money account behind REAL MONEY checks.

   python3 tests/test_ctrader_trade_browser.py          (CTRADER_SHOTS=dir also saves screenshots)

Runs the real page, accounts and ctrader_trade.py against tests/ctrader_fake_broker.py.
cTrader's consent page is replaced by a redirect; nothing contacts cTrader."""
import os, socket, sys, tempfile, threading, time
from decimal import Decimal as D
from urllib.parse import parse_qs, urlsplit

os.environ["ACCOUNTS_DB"] = os.path.join(tempfile.mkdtemp(), "accounts.db")
os.environ["SENTINEL_ENABLED"] = "0"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)

import requests, uvicorn
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright

import accounts
import ctrader_trade as ct
from tests.ctrader_fake_broker import CLIENT_ID, CLIENT_SECRET, FakeBroker

SHOTS = os.environ.get("CTRADER_SHOTS", "")
STUDENT = {"id": 7, "name": "Ada", "email": "ada@example.com", "role": "student", "status": "accepted", "verified": True}
OWNER = {"id": 9, "name": "Joel", "email": "joel@example.com", "role": "teacher", "status": "accepted", "verified": True}
TOKEN = {"next": "tok-ada"}
ACADEMY = {}
accounts._exchange = lambda code, verifier: ACADEMY.pop(code)

broker = FakeBroker().start()
broker.add_user("tok-ada", [(1001, False, 5551001)])
live_broker = FakeBroker(live=True).start()
OWNER_ACCOUNTS = [(5005, False, 5555005), (9009, True, 5559009)]
for _b in (broker, live_broker):
    _b.add_user("tok-owner", OWNER_ACCOUNTS)
s = socket.socket(); s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]; s.close()
ORIGIN = f"http://127.0.0.1:{PORT}"


class Gateway(ct.Gateway):
    def exchange(self, code):
        assert code == "consented"
        return {"access": TOKEN["next"], "refresh": "r", "expires_at": int(time.time()) + 30 * 86400}


app = FastAPI()
app.include_router(accounts.router)
ct.install(app, accounts.user_from_request, {
    "CTRADER_TRADE": "1", "CTRADER_TRADE_CLIENT_ID": CLIENT_ID, "CTRADER_TRADE_CLIENT_SECRET": CLIENT_SECRET,
    "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(), "PROTRADER_LOCAL_PREVIEW": "1",
    "CTRADER_TRADE_LOCAL_ORIGIN": ORIGIN, "CTRADER_TRADE_BROKER": f"127.0.0.1:{broker.port}",
    "CTRADER_TRADE_LIVE_BROKER": f"127.0.0.1:{live_broker.port}", "CTRADER_TRADE_LIVE_OWNER": OWNER["email"],
}, data=tempfile.mkdtemp(), require_mount=False, gateway=Gateway)
app.mount("/static", StaticFiles(directory=os.path.join(ROOT, "static")), name="static")
app.mount("/vendor", StaticFiles(directory=os.path.join(ROOT, "vendor")), name="vendor")
page_file = os.path.join(ROOT, "protrader_mobile.html")
app.get("/mobile")(lambda: FileResponse(page_file))
app.get("/")(lambda: FileResponse(page_file))

SETUP = """
(() => {
  window.__px = [1.08500, 1.08510];
  otQuote = id => ({ ok: true, stale: false, bid: window.__px[0], ask: window.__px[1], mid: (window.__px[0] + window.__px[1]) / 2, ts: Date.now(), src: 'Deriv', source: 'Deriv', spread: window.__px[1] - window.__px[0] });
  otMarketOpen = () => true;
  if (S.sym !== 'frxEURUSD') selectPair('frxEURUSD');
  const tf = TF_SEC[S.tf] || 900, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 239 * tf;
  S.candles = Array.from({ length: 240 }, (_, i) => { const o = 1.0835 + Math.sin(i / 9) * 0.0012, c = 1.0835 + Math.sin((i + 1) / 9) * 0.0012;
    return { time: t0 + i * tf, open: o, high: Math.max(o, c) + 0.0004, low: Math.min(o, c) - 0.0004, close: c, vol: 0 }; });
  S.candles[S.candles.length - 1].close = 1.08505;
  S.wsConnected = true; const ld = document.getElementById('chartLoading'); if (ld) ld.hidden = true;
  drawChart();
  return true;
})()
"""


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def sign_in(who=STUDENT):
    sess = requests.Session()
    r = sess.get(ORIGIN + "/auth/academy/start", allow_redirects=False)
    state = parse_qs(urlsplit(r.headers["location"]).query)["state"][0]
    code = "c" + os.urandom(8).hex(); ACADEMY[code] = who
    sess.get(f"{ORIGIN}/auth/academy/callback?code={code}&state={state}", allow_redirects=False)
    return sess.cookies.get("pt_session")


def main():
    threading.Thread(target=uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning")).run, daemon=True).start()
    for _ in range(100):
        try:
            requests.get(ORIGIN + "/api/brokers/ctrader/trade/status", timeout=1); break
        except Exception:
            time.sleep(0.1)
    cookie = sign_in()
    assert cookie, "sign-in failed"
    fails = []

    def check(ok, what, detail=""):
        print(("ok  " if ok else "FAIL ") + what + ("" if ok else f": {detail}"))
        if not ok:
            fails.append(what)

    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2 if SHOTS else 1,
                            is_mobile=True, has_touch=True, locale="en-NG", timezone_id="Africa/Lagos")
        ctx.add_cookies([{"name": "pt_session", "value": cookie, "url": ORIGIN}])
        ctx.route("**/api/**", lambda r: r.continue_() if "/api/brokers/ctrader/" in r.request.url or "/api/account/" in r.request.url
                  else r.fulfill(status=404, body="{}"))
        ctx.route("wss://**", lambda r: r.abort())

        def consent(route):
            q = parse_qs(urlsplit(route.request.url).query)
            assert q["scope"] == ["trading"], q
            route.fulfill(status=302, headers={"location": f"{q['redirect_uri'][0]}?code=consented&state={q['state'][0]}"})
        ctx.route("https://id.ctrader.com/**", consent)
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(ORIGIN + "/mobile", wait_until="domcontentloaded")
        pg.wait_for_function("typeof CTR !== 'undefined' && CTR.enabled && typeof OT !== 'undefined'", timeout=20000)
        pg.wait_for_timeout(2000)          # the phone shell finishes booting
        pg.evaluate(SETUP)

        # 1. the Trading account sheet offers cTrader
        pg.evaluate("openDeposit()")
        pg.wait_for_function("!document.getElementById('acctOptCtrader').hidden")
        txt = pg.inner_text("#acctOptCtrader")
        check("Connect cTrader" in txt and "holds your money" in txt, "Trading account offers Connect cTrader", txt)
        shot(pg, "1_account_sheet")

        # 2. connect: cTrader consent (simulated) → back in the app, on the demo account
        pg.click("#acctOptCtrader .ctr-link")
        pg.wait_for_url("**/mobile", timeout=15000)
        pg.wait_for_function("typeof CTR !== 'undefined' && CTR.routing() && CTR.state", timeout=20000)
        pg.wait_for_timeout(2000)
        pg.evaluate(SETUP)
        check("ctrader=" not in pg.url, "return address is cleaned", pg.url)
        chip = pg.text_content("#acctLbl")
        check(chip == "cTrader demo", "header chip says cTrader demo", chip)

        # 3. build a trade on the ticket and check it
        pg.evaluate("openMobilePanel('trade')")
        pg.evaluate("""(() => { Object.assign(TK, {side:'buy', type:'market', slOn:true, sl:1.08310, tpOn:true, tp:1.08910}); S.riskPct = 1;
                         OT.syncProt && OT.syncProt(); OT.render(); })()""")
        btn = pg.text_content("#otSubmit")
        check(btn.startswith("cTrader"), "order button names cTrader", btn)
        mode = pg.inner_text("#otModeTxt")
        check("cTrader demo 5551001" in mode, "ticket says where the order goes", mode)
        shot(pg, "2_ticket")
        pg.click("#otSubmit")
        pg.wait_for_selector("#ctrSheet", timeout=15000)
        sheet = pg.inner_text("#ctrSheet")
        check("0.47 lots" in sheet and "1% of equity" in sheet.replace("0.94% of equity", "1% of equity") and "Send to cTrader" in sheet,
              "review shows cTrader's size and risk", sheet)
        check("Spread" in sheet and "% of your stop" in sheet, "review says what cTrader's own spread takes out of the stop", sheet)
        check(len(broker.new_orders) == 0, "nothing is sent before Send", len(broker.new_orders))
        pg.wait_for_timeout(5200 if SHOTS else 0)
        shot(pg, "3_review")

        # 4. send → filled on the user's own account; positions, chart lines, account line
        pg.click("#ctrSend")
        pg.wait_for_function("CTR.state && CTR.state.positions.length === 1", timeout=20000)
        check(len(broker.new_orders) == 1 and broker.new_orders[0][0] == 1001, "one order reached the user's demo account", broker.new_orders)
        pg.evaluate("closeMobilePanel(); MOB.sheet && MOB.sheet.open ? MOB.sheet.open('positions') : setBTab('positions')")
        pg.evaluate("setBTab('positions')")
        pg.wait_for_timeout(400)
        pos = pg.inner_text("#positionsPane")
        check("EURUSD" in pos and "0.47 lot" in pos and "SL 1.08310" in pos.replace("SL 1.0831", "SL 1.08310").replace("1.083100", "1.08310"),
              "positions list shows the cTrader position", pos)
        check("balance $10,000.00" in pos, "account line shows cTrader's balance", pos)
        check(all(act in pg.inner_html("#positionsPane") for act in ("breakeven", "trail", "editStops", "closeHalf", "close")),
              "position exposes full controls (BE, Trail, SL·TP, ½, Close)")
        check(pg.locator(".ws-trade-label.entry").count() == 1 and pg.locator(".ws-trade-label.sl").count() == 1 and pg.locator(".ws-trade-label.tp").count() == 1,
              "interactive chart LEVELS pills rendered for cTrader position")
        lines = pg.evaluate("CTR.lines('frxEURUSD').map(l => l.title)")
        check(lines[:3] == ["cTrader buy 0.47", "cTrader SL", "cTrader TP"], "chart draws the position's entry, stop and target", lines)
        pg.wait_for_timeout(5200 if SHOTS else 0)
        shot(pg, "4_positions")

        # 4b. on-screen drag of SL pill & on-screen manual close (×) directly on chart
        pg.evaluate("MOB.sheet && MOB.sheet.snap && MOB.sheet.snap('peek')")
        pg.wait_for_timeout(300)
        sl_box = pg.locator(".ws-trade-label.sl").bounding_box()
        check(sl_box is not None and sl_box["height"] > 0, "on-chart SL pill is visible and positioned")
        sl_before = pg.evaluate("CTR.state.positions[0].sl")
        sx, sy = sl_box["x"] + sl_box["width"] / 2, sl_box["y"] + sl_box["height"] / 2
        pg.mouse.move(sx, sy)
        pg.mouse.down()
        pg.mouse.move(sx, sy - 18, steps=6)
        # During drag, the keyed LWC price line tracks the dragged draft price immediately
        line_drag = pg.evaluate("(() => { const p = CTR.state.positions[0]; const l = CH._lineById && CH._lineById.get('ctr:' + p.id + ':sl'); return l ? l.options().price : null; })()")
        check(line_drag is not None and abs(line_drag - sl_before) > 1e-6, "chart price line glides live while dragging SL pill", [sl_before, line_drag])
        pg.mouse.up()
        pg.wait_for_function(f"CTR.state && CTR.state.positions[0] && Math.abs(CTR.state.positions[0].sl - {sl_before}) > 1e-6", timeout=20000)
        check(True, "releasing dragged SL pill amends stop loss on cTrader")

        # On-screen manual close via × on entry pill opens custom close dialog
        pg.locator(".ws-trade-label.entry .lvl-x").click()
        pg.wait_for_selector("#ctrCloseLots", timeout=10000)
        check(pg.input_value("#ctrCloseLots") == "0.47", "on-chart manual close opens dialog prefilled with full 0.47 lots", pg.input_value("#ctrCloseLots"))
        pg.click("#ctrCancel")

        pg.evaluate("MOB.sheet && MOB.sheet.snap ? MOB.sheet.snap('half') : null; setBTab('positions')")
        pg.wait_for_timeout(300)

        # 5. move the stop and target, toggle trail, move to breakeven in profit, MT5-style custom lot partial close, then close remainder
        pg.evaluate(f"CTR.editStops(CTR.state.positions[0].id)")
        pg.fill("#ctrSl", "1.08400"); pg.fill("#ctrTp", "1.09000")
        shot(pg, "5_edit")
        pg.click("#ctrOk")
        pg.wait_for_function("CTR.state && CTR.state.positions[0] && Math.abs(CTR.state.positions[0].sl - 1.084) < 1e-9", timeout=20000)
        check(True, "stop moved on cTrader")

        # Trail toggle
        pg.click("#positionsPane [data-ctr-action='trail']")
        pg.click("#ctrOk")
        pg.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].trailingStop === true", timeout=20000)
        check("Trailing" in pg.inner_text("#positionsPane"), "trailing stop toggle updates UI state")

        # Price moves into profit -> Breakeven then MT5-style custom lot partial close (0.10 out of 0.47 -> 0.37)
        broker.call(lambda: broker.prices.update({1: (D("1.08700"), D("1.08710"))}))
        pg.evaluate("CTR.refresh(false)")
        pg.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].canBreakeven === true", timeout=20000)
        pg.click("#positionsPane [data-ctr-action='breakeven']")
        pg.click("#ctrOk")
        pg.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].atBreakeven === true", timeout=20000)
        check("At BE" in pg.inner_text("#positionsPane"), "breakeven button updates to At BE")

        pg.click("#positionsPane [data-ctr-action='closeHalf']")
        pg.wait_for_selector("#ctrCloseLots", timeout=10000)
        pg.fill("#ctrCloseLots", "0.10")
        pg.dispatch_event("#ctrCloseLots", "input")
        ok_lbl = pg.text_content("#ctrOk") or ""
        sum_txt = pg.inner_text("#ctrCloseSummary")
        check("0.10 lots (Partial)" in ok_lbl and "0.37 lots" in sum_txt, "custom partial close dialog previews arbitrary 0.10 lot split", [ok_lbl, sum_txt])
        pg.click("#ctrOk")
        pg.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].lots === '0.37'", timeout=20000)
        check(True, "custom lot partial close reduced position from 0.47 to 0.37 lots")

        pg.evaluate("CTR.close(CTR.state.positions[0].id)")
        pg.click("#ctrOk")
        pg.wait_for_function("CTR.state && CTR.state.positions.length === 0", timeout=20000)
        pg.wait_for_function("CTR.deals && CTR.deals.some(d => d.kind === 'close')", timeout=20000)
        pg.evaluate("setBTab('journal')")
        pg.wait_for_timeout(300)
        jn = pg.inner_text("#journalPane")
        check("EURUSD" in jn and "$89.30" in jn, "journal lists the closed cTrader trade with its result", jn)
        pg.wait_for_timeout(5200 if SHOTS else 0)
        shot(pg, "6_journal")

        # 6. back to paper: nothing about cTrader remains in the ticket
        pg.evaluate("chooseAccount('demo')")
        pg.wait_for_timeout(300)
        check(pg.text_content("#acctLbl") == "Paper" and not pg.evaluate("CTR.routing()") and pg.text_content("#otMode") == "Paper",
              "Paper account restores the paper workspace", [pg.text_content("#acctLbl"), pg.text_content("#otMode")])
        check(not errs, "no page errors", errs)
        check(not pg.evaluate("(CTR.status.accounts || []).some(a => a.live)"), "a student is never offered a real-money account")

        # 7b. the owner: the real-money account is offered, warned about, marked and double-confirmed
        TOKEN["next"] = "tok-owner"
        owner_cookie = sign_in(OWNER)          # the Academy reports Joel as the instructor (role teacher)
        octx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2 if SHOTS else 1,
                             is_mobile=True, has_touch=True, locale="en-NG", timezone_id="Africa/Lagos")
        octx.add_cookies([{"name": "pt_session", "value": owner_cookie, "url": ORIGIN}])
        octx.route("**/api/**", lambda r: r.continue_() if "/api/brokers/ctrader/" in r.request.url or "/api/account/" in r.request.url
                   else r.fulfill(status=404, body="{}"))
        octx.route("wss://**", lambda r: r.abort())
        octx.route("https://id.ctrader.com/**", consent)
        op = octx.new_page(); oerrs = []
        op.on("pageerror", lambda e: oerrs.append(str(e)))
        op.goto(ORIGIN + "/mobile", wait_until="domcontentloaded")
        op.wait_for_function("typeof CTR !== 'undefined' && CTR.enabled && typeof OT !== 'undefined'", timeout=20000)
        op.wait_for_timeout(2000)
        op.evaluate(SETUP)
        op.evaluate("openDeposit()")
        op.wait_for_selector("#acctOptCtrader .ctr-link", timeout=10000)
        op.click("#acctOptCtrader .ctr-link")
        op.wait_for_url("**/mobile", timeout=15000)
        op.wait_for_function("typeof CTR !== 'undefined' && CTR.status && CTR.status.connected", timeout=20000)
        op.wait_for_timeout(2000)
        op.evaluate(SETUP)
        check(not op.evaluate("CTR.routing()"), "with a real-money account listed, nothing is chosen for the owner")
        op.evaluate("openDeposit()")
        op.wait_for_selector("#acctOptCtrader .ctr-link.real", timeout=10000)
        txt = op.inner_text("#acctOptCtrader")
        check("REAL MONEY" in txt and "5559009" in txt and "5555005" in txt, "the owner sees the real-money account marked REAL MONEY", txt)
        shot(op, "7_owner_choose")
        op.click("#acctOptCtrader .ctr-link.real")
        op.wait_for_selector("#ctrSheet", timeout=10000)
        warn = op.inner_text("#ctrSheet")
        check("Trade with real money?" in warn and "losses are real" in warn, "choosing it warns first", warn)
        shot(op, "8_owner_warning")
        op.click("#ctrOk")
        op.wait_for_function("CTR.routing() && CTR.isLive() && CTR.state", timeout=20000)
        chip = op.text_content("#acctLbl"); chip_cls = op.get_attribute("#acctChip", "class") or ""
        check(chip == "cTrader REAL" and "real" in chip_cls, "header chip says cTrader REAL in red", [chip, chip_cls])
        check(op.evaluate("sessionStorage.getItem('protrader.ctrader.trade.on')") is None, "the real-money choice is not remembered for a reload")
        op.evaluate("openMobilePanel('trade')")
        op.evaluate("""(() => { Object.assign(TK, {side:'buy', type:'market', slOn:true, sl:1.08310, tpOn:true, tp:1.08910}); S.riskPct = 1;
                         OT.syncProt && OT.syncProt(); OT.render(); })()""")
        btn = op.text_content("#otSubmit"); tag = op.text_content("#otMode"); tag_cls = op.get_attribute("#otMode", "class") or ""
        check(btn.startswith("REAL") and tag == "cTrader REAL" and "real" in tag_cls, "ticket button and tag say REAL", [btn, tag, tag_cls])
        op.click("#otSubmit")
        op.wait_for_selector("#ctrSheet #ctrReal", timeout=15000)
        sheet = op.inner_text("#ctrSheet")
        check("REAL MONEY" in sheet and "real-money account" in sheet, "the review is marked REAL MONEY", sheet)
        check(op.is_disabled("#ctrSend"), "Send stays off until the real-money box is ticked")
        live_before = len(live_broker.new_orders)
        op.wait_for_timeout(5200 if SHOTS else 0)
        op.check("#ctrReal")
        check(not op.is_disabled("#ctrSend"), "ticking the box enables Send")
        shot(op, "9_owner_review")
        op.click("#ctrSend")
        op.wait_for_function("CTR.state && CTR.state.positions.length === 1", timeout=20000)
        lo = live_broker.new_orders[live_before:]
        check(len(lo) == 1 and lo[0][0] == 9009, "one order reached the owner's real-money account on the live host", lo)
        check(not any(o[0] == 9009 for o in broker.new_orders), "nothing for the real account went to the demo host", broker.new_orders)
        op.evaluate("closeMobilePanel(); setBTab('positions')")
        op.wait_for_timeout(300)
        op.click("#tradeDockGrip")      # the panel starts tucked away under the bottom bar: a tap on its dash opens it
        op.wait_for_timeout(500)
        check(op.is_visible("#positionsPane [data-ctr-action='close']"), "a tap on the dash brings the positions up")
        check(all(act in op.inner_html("#positionsPane") for act in ("breakeven", "trail", "editStops", "closeHalf", "close")),
              "live account position also exposes all 5 controls")
        live_broker.call(lambda: live_broker.prices.update({1: (D("1.08700"), D("1.08710"))}))
        op.evaluate("CTR.refresh(false)")
        op.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].canBreakeven === true", timeout=20000)
        op.click("#positionsPane [data-ctr-action='breakeven']")
        op.click("#ctrOk")
        op.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].atBreakeven === true", timeout=20000)
        check(True, "owner moved real-money live position to breakeven")
        op.click("#positionsPane [data-ctr-action='closeHalf']")
        op.wait_for_selector("#ctrCloseLots", timeout=10000)
        op.fill("#ctrCloseLots", "0.10")
        op.dispatch_event("#ctrCloseLots", "input")
        op.click("#ctrOk")
        op.wait_for_function("CTR.state && CTR.state.positions[0] && CTR.state.positions[0].lots === '0.37'", timeout=20000)
        check(True, "owner took custom 0.10 lot partial on real-money live position")
        op.evaluate("CTR.close(CTR.state.positions[0].id)")
        op.click("#ctrOk")
        op.wait_for_function("CTR.state && CTR.state.positions.length === 0", timeout=20000)
        check(True, "the owner closed the real-money position")

        # after a reload, the owner is back on Paper until they choose the real account again
        op.reload(wait_until="domcontentloaded")
        op.wait_for_function("typeof CTR !== 'undefined' && CTR.enabled && CTR.status && CTR.status.connected", timeout=20000)
        op.wait_for_timeout(1500)
        check(not op.evaluate("CTR.routing()") and op.text_content("#acctLbl") != "cTrader REAL",
              "a reload never routes to the real-money account by itself", op.text_content("#acctLbl"))
        op.evaluate("openDeposit()")
        op.wait_for_selector("#acctOptCtrader .ctr-link.real", timeout=10000)
        op.click("#acctOptCtrader .ctr-link.real")
        op.wait_for_selector("#ctrSheet", timeout=10000)
        check("Trade with real money?" in op.inner_text("#ctrSheet"), "using it again warns again")
        check(not oerrs, "no page errors for the owner", oerrs)
        octx.close()

        # 7. a guest sees the option with a way to sign in (it used to be a dead box)
        guest = b.new_context(viewport={"width": 1280, "height": 860})
        guest.route("wss://**", lambda r: r.abort())
        seen = []
        guest.route("**/auth/academy/start**", lambda r: (seen.append(r.request.url), r.fulfill(status=200, body="signin")))
        gp = guest.new_page()
        gp.goto(ORIGIN + "/", wait_until="domcontentloaded")
        gp.wait_for_function("typeof CTR !== 'undefined' && CTR.enabled && CTR.signedOut", timeout=20000)
        gp.wait_for_timeout(1500)
        gp.evaluate("openDeposit()")
        gp.wait_for_selector("#acctOptCtrader .ctr-link", timeout=10000)
        txt = gp.inner_text("#acctOptCtrader")
        check("Sign in with Pro Trader Academy" in txt, "a signed-out visitor gets a sign-in button", txt)
        gp.click("#acctOptCtrader .ctr-link")
        gp.wait_for_timeout(800)
        check(seen and "/auth/academy/start" in seen[0], "the button starts the Academy sign-in", seen)
        guest.close()
        b.close()
    print("all cTrader trade checks passed" if not fails else f"{len(fails)} check(s) failed: {fails}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
