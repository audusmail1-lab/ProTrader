"""A member lets APEX trade their own cTrader demo account, and the owner opens, watches and stops it.

   python3 tests/test_apex_follow_browser.py          (APEX_SHOTS=dir also saves pictures)

The real page, sign-in, ctrader_trade.py and apex_follow.py, against the simulated broker. APEX itself is played by the
test: it hands books over as apex_slow.py does. Nothing contacts cTrader or Deriv."""
import os, socket, sys, tempfile, threading, time
from decimal import Decimal as D
from urllib.parse import parse_qs, urlsplit

TMP = tempfile.mkdtemp()
os.environ.update(ACCOUNTS_DB=os.path.join(TMP, "accounts.db"), APEX_FOLLOW_DB=os.path.join(TMP, "follow.db"), DECISION_DNA_DB=os.path.join(TMP, "dna.db"), RISK_POLICY_DB=os.path.join(TMP, "risk.db"), SENTINEL_ENABLED="0", APEX_MEMBERS="0", APEX_INTERNAL_TOKEN="t" * 40, APEX_ENGINE_URL="http://127.0.0.1:9")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)

import requests, uvicorn
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright

import accounts, apex_bridge, apex_follow
import ctrader_trade as ct
from tests.ctrader_fake_broker import CLIENT_ID, CLIENT_SECRET, FakeBroker

SHOTS = os.environ.get("APEX_SHOTS", "")
ADA = {"id": 7, "name": "Ada", "email": "ada@example.com", "role": "student", "status": "accepted", "verified": True}
JOEL = {"id": 9, "name": "Joel", "email": "joel@example.com", "role": "teacher", "status": "accepted", "verified": True}
ACADEMY = {}
accounts._exchange = lambda code, verifier: ACADEMY.pop(code)
broker = FakeBroker().start(); broker.add_user("tok", [(1001, False, 5551001), (1009, True, 5551009)], balance=50_000_00)
s = socket.socket(); s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]; s.close()
ORIGIN = f"http://127.0.0.1:{PORT}"


class Gateway(ct.Gateway):
    def exchange(self, code):
        return {"access": "tok", "refresh": "r", "expires_at": int(time.time()) + 30 * 86400}


app = FastAPI(); app.include_router(accounts.router)
store = ct.install(app, accounts.user_from_request, {"CTRADER_TRADE": "1", "CTRADER_TRADE_CLIENT_ID": CLIENT_ID, "CTRADER_TRADE_CLIENT_SECRET": CLIENT_SECRET, "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
    "PROTRADER_LOCAL_PREVIEW": "1", "CTRADER_TRADE_LOCAL_ORIGIN": ORIGIN, "CTRADER_TRADE_BROKER": f"127.0.0.1:{broker.port}"}, data=tempfile.mkdtemp(), require_mount=False, gateway=Gateway)
apex_bridge.mount(app, accounts_mod=accounts, ctrader_store=store)
app.mount("/static", StaticFiles(directory=os.path.join(ROOT, "static")), name="static")
app.mount("/vendor", StaticFiles(directory=os.path.join(ROOT, "vendor")), name="vendor")
app.get("/mobile")(lambda: FileResponse(os.path.join(ROOT, "protrader_mobile.html")))
apex_follow.LOOK_S = 1; apex_follow.STEP_S = 0


WATCH = [{"symbol": "BTC/USD", "price": 97010.0, "high": 101200.0, "low": 90100.0, "in": False, "resting": False}, {"symbol": "ETH/USD", "price": 3500.5, "high": 3810.0, "low": 3300.0, "in": False, "resting": True}]


def book(*open_, closed=(), **kw):
    w = [dict(x, **{"in": any(o["symbol"] == x["symbol"] for o in open_)}) for x in WATCH]
    apex_follow.SELF.ingest({"live": True, "stopped": "", "rule": "slow-1", "open": list(open_), "closed": list(closed), "waiting": [], "watch": w, **kw})


def btc(**kw):
    return {"id": "slow-1-BTC-1", "symbol": "BTC/USD", "side": "buy", "entry": 97010.0, "stop0": 92010.0, "stop": 92010.0, "opened": time.time() * 1000, "window": 21600, "setup": "20-day high", **kw}


def price(bid, ask):
    broker.call(lambda: broker.prices.update({4: (D(bid), D(ask))}))


def sign_in(ctx, who):
    sess = requests.Session()
    r = sess.get(ORIGIN + "/auth/academy/start", allow_redirects=False)
    code = "c" + os.urandom(8).hex(); ACADEMY[code] = who
    sess.get(f"{ORIGIN}/auth/academy/callback", params={"code": code, "state": parse_qs(urlsplit(r.headers["location"]).query)["state"][0]}, allow_redirects=False)
    ctx.add_cookies([{"name": "pt_session", "value": sess.cookies.get("pt_session"), "url": ORIGIN}])


def main():
    threading.Thread(target=lambda: uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="error"), daemon=True).start()
    for _ in range(100):
        try:
            requests.get(f"{ORIGIN}/api/apex/follow/me", timeout=1); break
        except Exception:
            time.sleep(0.1)
    assert requests.post(f"{ORIGIN}/api/apex/follow/internal/book", json={}, headers={"X-Apex-Internal-Token": "t" * 40}).status_code in (403, 404, 405)      # no door for books from outside
    assert "APEX is locked" in requests.get(f"{ORIGIN}/apex/").text                 # nothing opens by itself
    with sync_playwright() as p:
        b = p.chromium.launch(); errors = []

        def page(who, w=390, h=844, theme="light"):
            c = b.new_context(viewport={"width": w, "height": h}, is_mobile=w < 700, has_touch=w < 700); c.add_init_script(f"localStorage.setItem('protrader.theme.v1','{theme}')")
            if who:
                sign_in(c, who)
            g = c.new_page(); g.on("pageerror", lambda e: errors.append(str(e)[:200])); g.set_default_timeout(20000)
            g.route("https://id.ctrader.com/**", lambda r: r.fulfill(status=302, headers={"location": f"{ORIGIN}{ct.CALLBACK}?state={parse_qs(urlsplit(r.request.url).query)['state'][0]}&code=ok"}))
            return g

        def shot(g, name):
            if SHOTS:
                g.wait_for_timeout(300); g.screenshot(path=f"{SHOTS}/{name}.png", full_page=True)

        def fits(g):
            assert g.evaluate("document.documentElement.scrollWidth<=innerWidth"), "wider than the screen"

        own = page(JOEL, 1280, 900); own.goto(f"{ORIGIN}/apex/members"); own.wait_for_selector("h1:has-text('APEX for members')")
        ada = page(ADA); ada.goto(f"{ORIGIN}/apex/members"); assert "APEX is locked" in ada.content()       # not hers
        assert ada.request.post(f"{ORIGIN}/api/apex/follow/members/open", data={"on": True}, headers={"Origin": ORIGIN}).status == 403
        assert ada.request.post(f"{ORIGIN}/api/apex/follow/me/start", data={"account": "1001"}, headers={"Origin": "https://evil.example"}).status == 403

        own.click("text=Open to members"); own.wait_for_function("document.querySelector('[data-sw=open]').checked")
        out = page(None); out.goto(f"{ORIGIN}/apex/"); out.wait_for_selector("text=Sign in to begin"); fits(out); shot(out, "1-signed-out")

        assert "2025 −2%" in out.get_attribute(".ax-yrs", "aria-label"); out.wait_for_selector("text=the last two years were flat")          # the bad years are shown before anyone switches it on
        ada.goto(f"{ORIGIN}/apex/"); ada.click("text=Connect cTrader"); ada.wait_for_url(f"{ORIGIN}/apex/"); ada.wait_for_selector("text=Account 5551001")
        assert ada.locator("text=5551009").count() == 0, "a real account is never offered"
        fits(ada); shot(ada, "2-start")
        ada.click("text=Let APEX trade this account"); ada.wait_for_selector("text=Tick the box first")
        assert ada.is_checked("[name=risk][value='1']"); ada.click(".ax-pick.three label:nth-child(2)"); ada.click(".ax-pick.three label:nth-child(3)"); ada.check("[name=terms]"); ada.wait_for_timeout(5500)      # a refresh must not undo what she picked
        assert ada.is_checked("[name=terms]") and ada.is_checked("[name=risk][value='1']")
        book(); ada.click("text=Let APEX trade this account"); ada.wait_for_selector("text=APEX is waiting for a rise"); fits(ada)
        ada.wait_for_selector("text=It buys when a day closes at or above 101,200, 4.3% above the price now."); ada.wait_for_selector("text=This rise began without APEX"); ada.wait_for_selector("text=It decides once a day, next at"); shot(ada, "3-waiting")

        book(btc()); ada.wait_for_selector("text=APEX is trading for you", timeout=15000); ada.wait_for_selector(".ax-line:not(.wait)"); assert len(broker.new_orders) == 1
        ada.wait_for_selector("text=APEX sells when a day closes at or below 90,100"); assert ada.locator("text=Target").count() == 0
        price("104000.00", "104020.00"); ada.wait_for_function("document.querySelector('.ax-pos em')?.textContent.startsWith('+')"); fits(ada); shot(ada, "4-open")
        price("93500.00", "93520.00"); ada.wait_for_function("document.querySelector('.ax-pos em')?.textContent.startsWith('−')"); shot(ada, "5-losing"); price("112000.00", "112020.00")
        dark = page(ADA, 1280, 860, "dark"); dark.goto(f"{ORIGIN}/apex/"); dark.wait_for_selector(".ax-line:not(.wait)"); fits(dark); shot(dark, "6-desk-dark")
        own.reload(); own.wait_for_selector("text=1 open, 0 finished"); shot(own, "7-owner")

        ada.click("text=Pause new trades"); ada.wait_for_selector("text=Paused. No new trades"); ada.click("button:has-text('Go on')"); ada.wait_for_selector("text=APEX is trading for you")
        book(closed=[{**btc(), "exit": 112000, "r": 1.5, "closed": time.time() * 1000}]); ada.wait_for_selector("text=1 finished: 1 won, 0 lost", timeout=20000); shot(ada, "8-closed")
        assert broker.call(lambda: len(broker.accounts[1001]["positions"])) == 0
        own.reload(); own.wait_for_selector("text=APEX’s own record"); assert "1.50R" in own.inner_text("#axRec")

        price("97000.00", "97020.00"); book(btc(id="slow-1-BTC-2")); ada.wait_for_selector(".ax-line:not(.wait)", timeout=15000)
        ada.click("text=Close its trades and stop"); assert broker.call(lambda: len(broker.accounts[1001]["positions"])) == 1; shot(ada, "9-sure")
        ada.click("text=Tap again to close its trades"); ada.wait_for_selector("text=Switch APEX on", timeout=20000)
        for _ in range(60):
            if broker.call(lambda: len(broker.accounts[1001]["positions"])) == 0:
                break
            time.sleep(0.25)
        else:
            raise AssertionError("its trade was not closed")
        book(btc(id="slow-1-BTC-3")); time.sleep(3); assert len(broker.new_orders) == 2, "off means off"

        # the way in from the app, on the phone and in the account sheet
        ada.goto(f"{ORIGIN}/mobile"); ada.wait_for_function("window.__apexHere===true && typeof MOB!=='undefined'", timeout=40000); ada.evaluate("MOB.hubSheet(true)"); ada.click("text=⚡ APEX"); ada.wait_for_url("**/apex/**"); ada.wait_for_selector("text=Switch APEX on")
        own.goto(f"{ORIGIN}/mobile"); own.wait_for_function("typeof ACCOUNT!=='undefined' && ACCOUNT.user()", timeout=40000); own.evaluate("ACCOUNT.open()"); own.click("a[href='/apex/members']"); own.wait_for_selector("text=APEX for members")
        own.click("a[href='/apex/follow']"); own.wait_for_selector("text=APEX trades your demo account for you")
        assert not [e for e in errors if "WebSocket" not in e], errors
        b.close()
    print("all APEX member browser checks passed")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("FAILED:", str(e)[:1500]); sys.stdout.flush(); os._exit(1)
    os._exit(0)
