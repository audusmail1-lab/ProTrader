"""One paper account open on a computer and a phone at the same time: the real page, twice, on the real accounts store.

   python3 tests/test_two_devices_browser.py

A trade is saved to the account within seconds even while other trades are open, shows on the other device without a page
reload, and neither device can undo what the other did. Found 23 Dec 2026: an open trade rewrote its records every two
seconds, which kept restarting the wait before a save, so nothing reached the account while a trade was open."""
import json, os, sys, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import requests, uvicorn
from playwright.sync_api import sync_playwright
import tests.test_trading_day_browser as D

H, check = D.H, D.check
ADA = {**D.BEN, "id": 41, "name": "Ada", "email": "ada@example.com"}
NOW = "JSON.stringify([TR.positions.map(p => p.id + ':' + p.volume), TR.orders.map(o => o.id), S.trades.length, +S.balance.toFixed(2)])"


def main():
    threading.Thread(target=uvicorn.Server(uvicorn.Config(H.app, host="127.0.0.1", port=H.PORT, log_level="warning")).run, daemon=True).start()
    for _ in range(100):
        try:
            requests.get(H.ORIGIN + "/api/account/me", timeout=1); break
        except Exception:
            time.sleep(0.1)
    with sync_playwright() as p:
        b = p.chromium.launch()
        desk = D.page(b, ADA, False)
        cookie = H.sign_in(ADA)

        def account(key="trade"):
            r = requests.get(H.ORIGIN + "/api/account/workspace", cookies={"pt_session": cookie}).json()["docs"].get(key)
            return r and r["data"]

        def order(pg, **kw):
            n = pg.evaluate("TR.positions.length + TR.orders.length")
            pg.evaluate("() => { document.querySelectorAll('#dxAsk .dx-x, #dxSay .dx-x').forEach(x => x.click()); }")
            D.ticket(pg, **kw); pg.wait_for_timeout(120); pg.evaluate("OT.submit()")
            try:
                pg.wait_for_function("n => TR.positions.length + TR.orders.length === n + 1", arg=n, timeout=8000)
            except Exception:
                print("   the order did not go through:", kw, pg.evaluate("[document.getElementById('otStatus')?.innerText, document.getElementById('otSubmit').innerText, document.getElementById('otSubmit').disabled, TK.volume, TR.busy, JSON.stringify(OT.validate())]")); raise

        def until(fn, secs):
            end = time.time() + secs
            while time.time() < end:
                if fn():
                    return round(secs - (end - time.time()), 1)
                desk.wait_for_timeout(250)
            return None

        desk.evaluate("window.__same = 1")
        order(desk)
        took = until(lambda: len((account() or {}).get("positions", [])) == 1, 9)
        check(took is not None, "a trade reaches the account within seconds while it is open", account())
        phone = D.page(b, ADA, True)
        until(lambda: phone.evaluate("TR.positions.length") == 1, 8)
        check(phone.evaluate("TR.positions.length") == 1, "the phone opens with the same trade", phone.evaluate(NOW))
        phone.evaluate("window.__same = 1")
        phone.keyboard.press("Shift")                                         # both devices are on screen and in use

        # the computer closes it and places a waiting order; the phone only watches
        desk.evaluate("OT.closePosition(TR.positions[0].id)"); desk.wait_for_function("!TR.positions.length", timeout=5000)
        order(desk, type="limit", price=1.08200, sl=1.07900, tp=1.08800)
        want = desk.evaluate(NOW)
        until(lambda: phone.evaluate(NOW) == want, 24)
        check(phone.evaluate(NOW) == want, "the phone follows by itself", (phone.evaluate(NOW), want))
        check(phone.evaluate("window.__same") == 1, "without reloading its page")
        check(desk.evaluate(NOW) == want and account()["orders"], "and it never undoes what the computer did", (desk.evaluate(NOW), want))

        # both act before either has heard of the other
        desk.evaluate("ACCOUNT.flush()"); desk.wait_for_timeout(400); phone.evaluate("ACCOUNT.pull()"); phone.wait_for_timeout(600)
        for pg in (desk, phone):
            pg.context.set_offline(True)
        order(desk); order(phone, side="sell", sl=1.08910, tp=1.08310)
        phone.evaluate("OT.cancelOrder(TR.orders[0].id)"); phone.wait_for_timeout(300)
        for pg in (desk, phone):
            pg.context.set_offline(False)
        desk.evaluate("ACCOUNT.flush()"); desk.wait_for_timeout(700); phone.evaluate("ACCOUNT.flush()"); phone.wait_for_timeout(900); desk.evaluate("ACCOUNT.pull()"); desk.wait_for_timeout(900)
        sides = [pg.evaluate("TR.positions.map(p => p.side).sort().join()") for pg in (desk, phone)]
        check(sides == ["buy,sell"] * 2, "a trade taken on each at the same moment: both stand, on both", sides)
        check([pg.evaluate("TR.orders.length") for pg in (desk, phone)] == [0, 0], "the order cancelled on the phone is gone on both", [pg.evaluate(NOW) for pg in (desk, phone)])
        ids = desk.evaluate("TR.positions.map(p => p.id)"); check(len(set(ids)) == 2, "each trade keeps its own number", ids)

        # both close the same trade
        for pg in (desk, phone):                                               # a winner: three losing trades would end the day, as they should
            pg.evaluate("() => { window.__px = [1.08700, 1.08710]; return OT.closePosition(TR.positions.find(p => p.side === 'buy').id); }")
        desk.wait_for_timeout(500); desk.evaluate("ACCOUNT.flush()"); desk.wait_for_timeout(700); phone.evaluate("ACCOUNT.flush()"); phone.wait_for_timeout(900); desk.evaluate("ACCOUNT.pull()"); desk.wait_for_timeout(900)
        d, m, a = json.loads(desk.evaluate(NOW)), json.loads(phone.evaluate(NOW)), account()
        check(d == m and d[2] == 2, "a trade closed on both is counted once", (d, m))
        check(abs(a["balance"] - 10000 - sum(t["pnl"] for t in a["trades"])) < 0.01, "and the balance is exactly the sum of the trades", (a["balance"], [t["pnl"] for t in a["trades"]]))

        # the ticket being filled in is left alone; a reload changes nothing
        phone.evaluate("() => { OT.setSide('sell'); TK.volume = 0.37; }")
        desk.evaluate("OT.closePosition(TR.positions[0].id)"); desk.wait_for_timeout(300); desk.evaluate("ACCOUNT.flush()"); desk.wait_for_timeout(600); phone.evaluate("ACCOUNT.pull()"); phone.wait_for_timeout(700)
        check(phone.evaluate("[TR.positions.length, TK.side, TK.volume]") == [0, "sell", 0.37], "a ticket being filled in on the phone is not touched by the update", phone.evaluate("[TR.positions.length, TK.side, TK.volume]"))
        want = desk.evaluate(NOW); D.load(desk); desk.evaluate("setRTab('trade', null)"); desk.wait_for_timeout(1200)
        check(desk.evaluate(NOW) == want, "a reload keeps everything", (desk.evaluate(NOW), want))

        # a second window of the same browser
        tab = desk.context.new_page(); tab.errs = []; tab.on("pageerror", lambda e: tab.errs.append(str(e))); D.load(tab)
        order(desk); tab.wait_for_timeout(700)
        check(tab.evaluate("TR.positions.length") == 1, "a second window of the same browser shows the trade at once", tab.evaluate(NOW))
        tab.wait_for_timeout(5600); check(desk.evaluate("TR.positions.length") == 1, "and does not save an old copy over it", desk.evaluate(NOW))
        errs = desk.errs + phone.errs + tab.errs; check(not errs, "no page errors", errs[:3])
        b.close()
    print("ALL PASS" if not D.fails else f"{len(D.fails)} FAILED: {D.fails}")
    sys.exit(1 if D.fails else 0)


if __name__ == "__main__":
    main()
