"""One Paper balance in three places: a computer, a phone, and APEX's practice account.

   python3 tests/test_paper_one_balance_browser.py

The real page twice on the real accounts store, with a stand-in for APEX that does what its engine does when the page hands it a balance
(apexCoordinator.js, syncAccountFromProTrader: the balance as given, plus its own closed trades the page has not counted yet).
Written 30 Dec 2026, when "Set Paper to $100,000" for a practice challenge met the two-way balance: whatever is set or traded, on either
device and in any order, all three end on the same amount, no trade is counted twice, and nobody keeps pushing."""
import os, sys, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import requests, uvicorn
from playwright.sync_api import sync_playwright
import tests.test_trading_day_browser as D

H, check = D.H, D.check
EVE = {**D.BEN, "id": 43, "name": "Eve", "email": "eve@example.com"}


class Apex:
    """APEX's practice account, as the page sees it through apex_bridge.py."""

    def __init__(self, balance):
        self.balance, self.trades, self.pushes = balance, [], []

    def close(self, pnl):
        n, now = len(self.trades) + 1, int(time.time() * 1000)
        self.trades.append({"id": f"apex-t{n}", "sym": "frxXAUUSD", "pair": "XAU/USD", "type": "buy", "volume": 0.1, "entry": 3500.0 + n, "exit": 3501.0 + n, "pnl": pnl,
                            "openTime": now - 60000, "closeTime": now, "won": pnl >= 0, "reason": "APEX", "sl0": None, "tp0": None, "risk0": 50.0, "r": None, "tf": "1D",
                            "final": True, "mode": "apex", "source": "apex"})
        self.balance = round(self.balance + pnl, 2)

    def answer(self, route):
        req = route.request
        if req.method != "POST":
            return route.fulfill(json={"online": True, "activeAccountKind": "paper", "balance": self.balance, "openPositions": [], "closedFills": self.trades, "notes": {}})
        d = req.post_data_json
        seen = set(d.get("syncedApexIds") or [])
        self.balance = round(d["balance"] + sum(t["pnl"] for t in self.trades if t["id"] not in seen), 2)
        self.pushes.append(d["balance"])
        route.fulfill(json={"ok": True, "balance": self.balance})


def main():
    threading.Thread(target=uvicorn.Server(uvicorn.Config(H.app, host="127.0.0.1", port=H.PORT, log_level="warning")).run, daemon=True).start()
    for _ in range(100):
        try:
            requests.get(H.ORIGIN + "/api/account/me", timeout=1); break
        except Exception:
            time.sleep(0.1)
    apex = Apex(9712.5)
    with sync_playwright() as p:
        b = p.chromium.launch()

        def device(phone):
            pg = D.page(b, EVE, phone)
            pg.context.route("**/api/apex/paper-sync**", apex.answer)
            return pg

        desk, phone = device(False), device(True)
        bal = lambda pg: pg.evaluate("+S.balance.toFixed(2)")
        apex_says = lambda pg: (pg.evaluate("APEX_SYNC.pull(false)"), pg.wait_for_timeout(120))
        account = lambda pg: (pg.evaluate("ACCOUNT.flush()"), pg.wait_for_timeout(350), pg.evaluate("ACCOUNT.pull()"), pg.wait_for_timeout(350))

        def settle(order, want, what):
            """Everyone hears from everyone, in the order given, and it has to come to rest."""
            for _ in range(3):
                for step, pg in order:
                    step(pg)
            got = (bal(desk), bal(phone), apex.balance)
            check(got == (want,) * 3, what, f"computer, phone, APEX: {got}, wanted {want}")
            n = len(apex.pushes)
            for _ in range(2):
                for step, pg in order:
                    step(pg)
            check(len(apex.pushes) == n and (bal(desk), bal(phone), apex.balance) == got, f"   and it stays there", (len(apex.pushes) - n, bal(desk), bal(phone), apex.balance))

        calm = [(account, desk), (account, phone), (apex_says, desk), (apex_says, phone)]
        rush = [(apex_says, phone), (apex_says, desk), (apex_says, phone), (account, phone), (account, desk)]      # APEX is asked before the devices have told each other

        settle(calm, 9712.5, "with no trade of his own, Paper shows APEX's balance")

        # a practice challenge, matched on the computer
        desk.evaluate("PROP.open('setup')"); desk.select_option("#propBrokerType", "paper_practice")
        desk.locator('#propModal [data-prop-act="saveAccount"]').click(); desk.wait_for_function("PROP.active()", timeout=5000); desk.evaluate("PROP.close()")
        desk.locator('#propHudBar [data-prop-act="matchPaper"]').click(); desk.wait_for_function("S.balance === 100000", timeout=5000)
        check("APEX's practice account follows" in desk.inner_text("#voiceText"), "the message says that APEX follows", desk.inner_text("#voiceText"))
        settle(rush, 100000, "Paper set to $100,000 on the computer, before any trade: phone and APEX follow")
        count = "PROP.activeAccountForCurrentRoute().paper"
        check(desk.evaluate(f"{count}.net") == 0, "and the challenge starts at nothing", desk.evaluate(count))

        # APEX closes a trade: counted once on Paper, never in the challenge
        apex.close(-75.25)
        settle(rush, 99924.75, "a loss of APEX's own reaches Paper once")
        check(desk.evaluate(f"[{count}.net, {count}.count]") == [0, 0], "and not the challenge", desk.evaluate(count))

        # his own trade, on the phone
        phone.keyboard.press("Shift")
        phone.evaluate(H.SETUP)                                                # a new device may have reloaded itself while it took on the account: its test prices again
        D.ticket(phone); phone.wait_for_timeout(150); phone.evaluate("OT.submit()"); phone.wait_for_function("TR.positions.length === 1", timeout=8000)
        phone.evaluate("() => { window.__px = [1.08700, 1.08710]; return OT.closePosition(TR.positions[0].id); }"); phone.wait_for_function("!TR.positions.length", timeout=8000)
        won = phone.evaluate("S.trades.filter(t => t.mode !== 'apex').reduce((n, t) => n + t.pnl, 0)")
        want = round(99924.75 + won, 2)
        check(won > 0, "a winning trade on the phone", won)
        settle(rush, want, "his own win on the phone reaches the computer and APEX")
        check(abs(desk.evaluate(f"{count}.net") - won) < .01, "and counts in the challenge on the computer", (desk.evaluate(count), won))

        # put back on the computer, while the phone and APEX still hold the old amount
        desk.evaluate("PROP.open('overview')"); desk.locator('#propModal [data-prop-act="paperBack"]').click()
        desk.wait_for_function("S.balance === 9712.5", timeout=5000); desk.evaluate("PROP.close()")
        apex.close(40)                                                         # and APEX closes one in the same moment
        settle(rush, 9752.5, "Paper put back on the computer: phone and APEX follow, with APEX's new win on top")
        check(abs(desk.evaluate(f"{count}.net") - won) < .01, "the challenge keeps its own count", desk.evaluate(count))

        # a device that comes back with an old balance and leaves again does not have the last word
        for time_ in ("once", "and a second time"):
            apex.balance = 100000.0
            settle([(apex_says, desk), (account, desk), (account, phone)], 9752.5, f"an old amount pushed to APEX by a device that has gone is put right by the other, {time_}")

        for pg in (desk, phone):
            D.load(pg)
        settle(calm, 9752.5, "a reload of both changes nothing")
        errs = desk.errs + phone.errs; check(not errs, "no page errors", errs[:3])
        b.close()
    print("ALL PASS" if not D.fails else f"{len(D.fails)} FAILED: {D.fails}")
    sys.exit(1 if D.fails else 0)


if __name__ == "__main__":
    main()
