"""Users trade their own cTrader demo accounts from the workspace (ctrader_trade.py).

Runs against tests/ctrader_fake_broker.py: real protobuf framing, simulated
accounts. Nothing here contacts cTrader or sends an order anywhere real."""
import time
from decimal import Decimal as D
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import ctrader_trade as ct
from ctrader_proto import OpenApiModelMessages_pb2 as m
from tests.ctrader_fake_broker import CLIENT_ID, CLIENT_SECRET, FakeBroker

ORIGIN = "http://127.0.0.1:8899"
API = ct.API
USERS = {"cookie-a": {"id": "student-a", "role": "student"}, "cookie-b": {"id": "student-b", "role": "student"},
         "cookie-owner": {"id": "7", "email": "Joel@Example.com", "role": "teacher"},
         "cookie-teacher2": {"id": "8", "email": "other@example.com", "role": "teacher"},
         "cookie-fake-owner": {"id": "9", "email": "joel@example.com", "role": "student"}}
CODES = {"code-a": "tok-a", "code-b": "tok-b", "code-view": "tok-view", "code-live": "tok-live",
         "code-owner": "tok-owner"}
OWNER_ACCOUNTS = [(5005, False, 5555005), (9009, True, 5559009)]


class FakeGateway(ct.Gateway):
    def exchange(self, code):
        if code not in CODES:
            raise ct.Blocked("cTrader did not accept the connection.")
        return {"access": CODES[code], "refresh": "r-" + code, "expires_at": int(time.time()) + 30 * 86400}

    def refresh(self, token):
        raise ct.Blocked("no refresh in tests")


class Base(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.broker = FakeBroker().start()
        cls.live = FakeBroker(live=True).start()

    def setUp(self):
        lv = self.live
        lv.call(lambda: (lv.tokens.clear(), lv.accounts.clear(), lv.new_orders.clear()))
        lv.add_user("tok-owner", OWNER_ACCOUNTS)
        b = self.broker
        b.call(lambda: (b.tokens.clear(), b.accounts.clear(), b.new_orders.clear(), b.prices.update(
            __import__("tests.ctrader_fake_broker", fromlist=["PRICES"]).PRICES), b.closed_market.clear()))
        b.add_user("tok-a", [(1001, False, 5551001), (1009, True, 5551009)])      # one demo, one live
        b.add_user("tok-b", [(2002, False, 5552002)])
        b.add_user("tok-view", [(3003, False, 5553003)], scope=m.SCOPE_VIEW)
        b.add_user("tok-live", [(4004, True, 5554004)])
        b.add_user("tok-owner", OWNER_ACCOUNTS)
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.env = {"CTRADER_TRADE": "1", "CTRADER_TRADE_CLIENT_ID": CLIENT_ID,
                    "CTRADER_TRADE_CLIENT_SECRET": CLIENT_SECRET,
                    "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
                    "PROTRADER_LOCAL_PREVIEW": "1", "CTRADER_TRADE_LOCAL_ORIGIN": ORIGIN,
                    "CTRADER_TRADE_BROKER": f"127.0.0.1:{b.port}",
                    "CTRADER_TRADE_LIVE_BROKER": f"127.0.0.1:{lv.port}",
                    "CTRADER_TRADE_LIVE_OWNER": "joel@example.com"}
        self.data = Path(folder.name)
        self.app = FastAPI()
        self.store = ct.install(self.app, self.session, self.env, data=self.data, require_mount=False,
                                gateway=FakeGateway)

    @staticmethod
    def session(req: Request):
        return USERS.get(req.cookies.get("pt_session", ""))

    def client(self, cookie=None):
        c = TestClient(self.app, base_url=ORIGIN, follow_redirects=False)
        if cookie:
            c.cookies.set("pt_session", cookie)
        self.addCleanup(c.close)
        return c

    def post(self, c, path, body=None):
        return c.post(API + path, json=body or {}, headers={"Origin": ORIGIN})

    def connect(self, c, code):
        r = self.post(c, "/connect", {"back": "/mobile"})
        self.assertEqual(r.status_code, 200, r.text)
        state = r.json()["url"].split("state=")[1].split("&")[0]
        return c.get(API + "/oauth/callback", params={"state": state, "code": code})

    def linked(self, cookie="cookie-a", code="code-a"):
        c = self.client(cookie)
        r = self.connect(c, code)
        self.assertTrue(r.headers["location"].endswith("ctrader=connected"), r.headers["location"])
        return c

    def order(self, **kw):
        body = {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
                "entryRef": "1.08510", "sl": "1.08310", "tp": "1.08910", "riskPct": "1"}
        body.update(kw)
        return body

    def review_and_send(self, c, **kw):
        r = self.post(c, "/review", self.order(**kw))
        self.assertEqual(r.status_code, 200, r.text)
        s = self.post(c, "/send", {"review": r.json()["review"]})
        self.assertEqual(s.status_code, 200, s.text)
        return r.json(), s.json()

    def acct(self, n):
        return self.broker.accounts[n]


class ConfigTests(Base):
    def test_off_by_default_and_refuses_unsafe_settings(self):
        app = FastAPI()
        self.assertIsNone(ct.install(app, self.session, {}, data=self.data, require_mount=False))
        self.assertEqual(TestClient(app, base_url=ORIGIN).get(API + "/status").status_code, 404)
        for change, words in ((dict(CTRADER_TRADE_CLIENT_SECRET=""), "missing"),
                              (dict(CTRADER_TRADE_ENV="live"), "all-users live mode"),
                              (dict(CTRADER_TRADE_LIVE_OWNER="not an owner"), "Academy email"),
                              (dict(CTRADER_TRADE_TOKEN_KEY="short"), "Fernet"),
                              (dict(PROTRADER_LOCAL_PREVIEW="0"), "loopback")):
            with self.assertRaisesRegex(ValueError, words):
                ct.Config.read({**self.env, **change}, self.data, require_mount=False)
        prod = {k: v for k, v in self.env.items() if not k.startswith(("PROTRADER", "CTRADER_TRADE_LOCAL", "CTRADER_TRADE_BROKER", "CTRADER_TRADE_LIVE_BROKER"))}
        with self.assertRaisesRegex(ValueError, "callback query strings"):
            ct.Config.read(prod, self.data, require_mount=False)
        cfg = ct.Config.read({**prod, "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED": "1"}, self.data, require_mount=False)
        self.assertEqual((cfg.origin, cfg.broker_host, cfg.tls), ("https://" + ct.PROD_HOST, ct.DEMO_HOST, True))
        self.assertEqual((cfg.live_host, cfg.live_tls, cfg.live_owner), (ct.LIVE_HOST, True, "joel@example.com"))


class ConnectionTests(Base):
    def test_two_users_connect_their_own_demo_accounts_only(self):
        a, b = self.client("cookie-a"), self.client("cookie-b")
        ra = self.post(a, "/connect", {"back": "/"})
        state_a = ra.json()["url"].split("state=")[1].split("&")[0]
        self.assertIn("scope=trading", ra.json()["url"])
        self.assertNotIn(CLIENT_SECRET, ra.text)
        # B's browser cannot finish A's connection (and A's attempt is spent).
        cross = b.get(API + "/oauth/callback", params={"state": state_a, "code": "code-b"})
        self.assertTrue(cross.headers["location"].endswith("ctrader=retry"))
        self.assertTrue(self.connect(a, "code-a").headers["location"].endswith("ctrader=connected"))
        self.assertTrue(self.connect(b, "code-b").headers["location"].endswith("ctrader=connected"))
        sa, sb = a.get(API + "/status").json(), b.get(API + "/status").json()
        self.assertEqual([x["id"] for x in sa["accounts"]], ["1001"])      # the live 1009 is filtered out
        self.assertEqual(sa["selected"], "1001")
        self.assertEqual([x["id"] for x in sb["accounts"]], ["2002"])
        self.assertEqual(self.post(a, "/select", {"account": "2002"}).status_code, 403)
        self.assertEqual(self.post(a, "/select", {"account": "1009"}).status_code, 403)
        self.assertIn("no-store", a.get(API + "/status").headers["cache-control"])
        raw = (self.data / "ctrader-trade" / "trade.sqlite").read_bytes()
        self.assertNotIn(b"tok-a", raw)
        self.assertNotIn(b"r-code-a", raw)

    def test_view_only_and_live_only_permissions_are_refused(self):
        self.assertTrue(self.connect(self.client("cookie-a"), "code-view").headers["location"].endswith("ctrader=viewonly"))
        self.assertTrue(self.connect(self.client("cookie-b"), "code-live").headers["location"].endswith("ctrader=nodemo"))
        self.assertFalse(self.client("cookie-a").get(API + "/status").json()["connected"])

    def test_signed_in_same_origin_requests_only(self):
        anon = self.client()
        self.assertEqual(anon.get(API + "/status").status_code, 401)
        a = self.client("cookie-a")
        self.assertEqual(a.post(API + "/connect", json={}).status_code, 403)                    # no Origin
        self.assertEqual(a.post(API + "/connect", json={}, headers={"Origin": "https://evil.example"}).status_code, 403)
        self.assertEqual(a.get(API + "/status", headers={"Host": "evil.example"}).status_code, 403)

    def test_disconnect_and_broker_revocation_ask_to_connect_again(self):
        a = self.linked()
        self.assertEqual(a.get(API + "/state").status_code, 200)
        self.broker.call(lambda: self.broker.tokens.pop("tok-a"))
        r = a.get(API + "/state")
        self.assertEqual(r.status_code, 409)
        self.assertTrue(r.json()["reconnect"])
        self.assertTrue(a.get(API + "/status").json()["reconnect"])
        self.post(a, "/disconnect")
        self.assertFalse(a.get(API + "/status").json()["connected"])


class TradingTests(Base):
    def test_market_order_is_sized_from_the_stop_and_filled_on_the_users_account(self):
        a = self.linked()
        review, sent = self.review_and_send(a)
        # $10,000 equity, 1% = $100, sized to 95%: 20 pips of EURUSD → 0.47 lots, $94 at the stop.
        self.assertEqual((review["volume"], review["lots"], review["risk"], review["broker_symbol"]),
                         (4_700_000, "0.47", "94.00", "EURUSD"))
        self.assertEqual(sent["state"], "filled")
        self.assertAlmostEqual(sent["sl"], 1.08310, places=5)           # 1.08510 fill − 0.00200
        self.assertAlmostEqual(sent["tp"], 1.08910, places=5)
        (acct, req), = self.broker.new_orders
        self.assertEqual((acct, req.orderType, req.relativeStopLoss, req.volume, req.comment),
                         (1001, m.MARKET_RANGE, 200, 4_700_000, "PROTrader"))
        state = a.get(API + "/state", params={"day": "1"}).json()
        self.assertEqual(len(state["positions"]), 1)
        p = state["positions"][0]
        self.assertEqual((p["symbol"], p["app"], p["side"], p["fromApp"]), ("EURUSD", "frxEURUSD", "buy", True))
        self.assertEqual(state["currency"], "USD")
        self.assertEqual(state["limits"]["openPct"], 2.0)

    def test_a_review_is_sent_once_and_only_by_its_owner(self):
        a, b = self.linked(), self.linked("cookie-b", "code-b")
        r = self.post(a, "/review", self.order()).json()["review"]
        self.assertEqual(self.post(b, "/send", {"review": r}).status_code, 409)   # not B's
        self.assertEqual(self.post(a, "/send", {"review": r}).json()["state"], "filled")
        again = self.post(a, "/send", {"review": r})
        self.assertEqual(again.status_code, 409)
        self.assertIn("never sent again", again.json()["error"])
        self.assertEqual(len(self.broker.new_orders), 1)
        self.assertEqual(b.get(API + "/state").json()["positions"], [])
        old = self.post(a, "/review", self.order()).json()["review"]
        with patch("ctrader_trade.time.time", return_value=time.time() + ct.REVIEW_TTL + 5):
            late = self.post(a, "/send", {"review": old})
        self.assertIn("expired", late.json()["error"])
        self.assertEqual(len(self.broker.new_orders), 1)

    def test_open_risk_stays_under_two_percent(self):
        a = self.linked()
        self.review_and_send(a)
        self.review_and_send(a)
        third, _ = self.review_and_send(a)
        self.assertLessEqual(D(third["open_risk_after_pct"]), D("2"))
        self.assertLess(D(third["risk_pct"]), D("0.2"))
        fourth = self.post(a, "/review", self.order())
        self.assertEqual(fourth.status_code, 409)
        self.assertRegex(fourth.json()["error"], "2%|smallest size")

    def test_a_position_without_a_stop_blocks_new_orders_until_it_has_one(self):
        a = self.linked()
        _, sent = self.review_and_send(a)
        pid = int(sent["position"])
        self.broker.call(lambda: self.acct(1001)["positions"][pid].update(sl=None))
        r = self.post(a, "/review", self.order())
        self.assertIn("Set a stop loss on your EURUSD position", r.json()["error"])
        # Adding any stop to it is always allowed, even a far one (any stop lowers its risk)...
        self.assertEqual(self.post(a, "/amend", {"position": str(pid), "sl": "1.07000"}).json()["state"], "amended")
        # ...but that stop holds about 7% of equity, so new orders wait until it is tightened.
        self.assertIn("Open risk is already at 2%", self.post(a, "/review", self.order()).json()["error"])
        self.assertEqual(self.post(a, "/amend", {"position": str(pid), "sl": "1.08400"}).json()["state"], "amended")
        self.assertEqual(self.post(a, "/review", self.order()).status_code, 200)

    def test_three_losses_and_the_daily_loss_limit_stop_new_orders(self):
        a = self.linked()
        for _ in range(3):
            _, sent = self.review_and_send(a, riskPct="0.1")
            self.broker.hit_stop(1001, int(sent["position"]))
        r = self.post(a, "/review", self.order())
        self.assertIn("Three losing trades", r.json()["error"])
        b = self.linked("cookie-b", "code-b")
        _, sent = self.review_and_send(b)
        self.broker.call(lambda: self.broker.prices.update({1: (D("1.04900"), D("1.04910"))}))   # −3.6% open loss
        self.broker.call(lambda: self.acct(2002)["positions"][int(sent["position"])].update(sl=D("1.04000")))
        r = self.post(b, "/review", self.order(entryRef="1.04910", sl="1.04710", tp="1.05310"))
        self.assertIn("3% daily loss", r.json()["error"])

    def test_a_lost_answer_is_looked_up_never_resent(self):
        a = self.linked()
        self.broker.lose_next_answer.add(1001)
        with patch("ctrader_trade.Session.execute.__defaults__", (1,)):
            _, sent = self.review_and_send(a)
        self.assertEqual(sent["state"], "checking")
        self.assertIn("not sent again", sent["reason"])
        state = a.get(API + "/state").json()
        self.assertEqual(state["checking"], [])
        self.assertEqual(len(state["positions"]), 1)
        self.assertEqual(len(self.broker.new_orders), 1)
        row = self.store.review(sent["review"], "student-a")
        self.assertEqual(row["state"], "filled")

    def test_broker_refusals_and_bad_inputs_are_explained(self):
        a = self.linked()
        self.broker.reject_next[1001] = "NOT_ENOUGH_MONEY"
        _, sent = self.review_and_send(a)
        self.assertEqual(sent["state"], "rejected")
        self.assertIn("free margin", sent["reason"])
        cases = [(dict(sl=""), "stop loss"), (dict(sl="1.09000"), "below the entry"), (dict(riskPct="2"), "capped at 1%"),
                 (dict(symbol="frxAUDCAD", label="AUD/CAD"), "not available on your cTrader account"),
                 (dict(sl="1.08505"), "inside the spread"), (dict(entryRef="1.09900", sl="1.09700", tp=""), "far from the chart")]
        for change, words in cases:
            r = self.post(a, "/review", self.order(**change))
            self.assertEqual(r.status_code, 409, change)
            self.assertIn(words, r.json()["error"], change)
        self.broker.closed_market.add(1)
        self.assertIn("did not send a live price", self.post(a, "/review", self.order()).json()["error"])

    def test_other_markets_convert_risk_to_the_account_currency(self):
        a = self.linked()
        jpy = self.post(a, "/review", self.order(symbol="frxUSDJPY", label="USD/JPY", entryRef="150.135",
                                                 sl="149.935", tp="")).json()
        # 0.200 JPY a unit at ~150.13 JPY/USD: $100 × 0.95 / (0.2/150.1275) units → 0.71 lots.
        self.assertEqual(jpy["lots"], "0.71")
        self.assertLessEqual(D(jpy["risk"]), D("100"))
        nas = self.post(a, "/review", self.order(symbol="OTC_NDX", label="US Tech 100", entryRef="21001.50",
                                                 sl="20951.50", tp="")).json()
        self.assertEqual(nas["broker_symbol"], "US Tech 100")
        self.assertLessEqual(D(nas["risk"]), D("100"))

    def test_limit_orders_work_and_cancel_positions_close_and_history_returns(self):
        a = self.linked()
        _, working = self.review_and_send(a, type="limit", price="1.08000", sl="1.07800", tp="1.08400")
        self.assertEqual(working["state"], "working")
        bad = self.post(a, "/review", self.order(type="limit", price="1.09000", sl="1.08800", tp="1.09400"))
        self.assertIn("Buy Limit sits below", bad.json()["error"])
        state = a.get(API + "/state").json()
        self.assertEqual([(o["kind"], o["price"], o["sl"]) for o in state["orders"]], [("limit", 1.08, 1.078)])
        self.assertEqual(self.post(a, "/cancel", {"order": working["order"]}).json()["state"], "cancelled")
        self.assertEqual(a.get(API + "/state").json()["orders"], [])
        _, sent = self.review_and_send(a)
        self.broker.call(lambda: self.broker.prices.update({1: (D("1.08700"), D("1.08710"))}))
        closed = self.post(a, "/close", {"position": sent["position"]}).json()
        self.assertEqual(closed["state"], "closed")
        self.assertAlmostEqual(closed["pnl"], 0.0019 * 47_000, places=2)    # 19 pips × 47,000 units = $89.30
        hist = a.get(API + "/history").json()["deals"]
        self.assertEqual([d["kind"] for d in hist], ["close", "fill"])
        self.assertEqual(self.post(a, "/close", {"position": sent["position"]}).status_code, 409)

    def test_journal_keeps_closed_trades_with_the_plan_behind_each_order(self):
        a = self.linked()
        review, sent = self.review_and_send(a)
        self.broker.call(lambda: self.broker.prices.update({1: (D("1.08700"), D("1.08710"))}))
        self.post(a, "/close", {"position": sent["position"]})
        j = a.get(API + "/journal").json()
        self.assertEqual(j["days"], 90)                                  # first look reaches back 90 days
        close = [d for d in j["deals"] if d["kind"] == "close"]
        self.assertEqual(len(close), 1)
        c = close[0]
        self.assertAlmostEqual(c["gross"] + c["swap"] - c["commission"] - c["fee"], c["pnl"], places=2)
        plan = j["positions"][str(sent["position"])]
        self.assertEqual((plan["risk0"], plan["riskPct"], plan["lots"]), (94.0, 0.94, "0.47"))
        self.assertAlmostEqual(plan["sl0"], float(review["stop"]), places=5)
        self.assertLessEqual(plan["check"]["checkedAt"], plan["check"]["sentAt"])
        self.assertEqual(a.get(API + "/journal").json()["days"], 7)      # after that, the last week tops it up
        self.assertEqual(len([d for d in a.get(API + "/journal").json()["deals"] if d["kind"] == "close"]), 1)
        b = self.linked("cookie-b", "code-b")                            # another user sees none of it
        self.assertEqual([d for d in b.get(API + "/journal").json()["deals"] if d["kind"] == "close"], [])

    def test_moving_a_stop_keeps_the_limits(self):
        a = self.linked()
        _, sent = self.review_and_send(a, riskPct="0.5")
        pid = sent["position"]
        self.assertEqual(self.post(a, "/amend", {"position": pid, "sl": "1.08400", "tp": "1.09000"}).json()["state"], "amended")
        self.assertIn("more than 1%", self.post(a, "/amend", {"position": pid, "sl": "1.07500"}).json()["error"])
        self.assertIn("losing side", self.post(a, "/amend", {"position": pid, "sl": "1.08600"}).json()["error"])
        self.assertIn("stop loss", self.post(a, "/amend", {"position": pid, "sl": ""}).json()["error"])
        pos = self.post(a, "/amend", {"position": pid, "sl": "1.08450"})
        self.assertEqual(pos.json()["sl"], 1.0845)
        live = a.get(API + "/state").json()["positions"][0]
        self.assertEqual((live["sl"], live["tp"]), (1.0845, None))


class OwnerLiveTests(Base):
    """The owner's own live account: hidden from everyone else, re-checked on every action."""

    def owner_on_live(self):
        o = self.linked("cookie-owner", "code-owner")
        st = o.get(API + "/status").json()
        self.assertTrue(st["liveAllowed"])
        self.assertEqual([(a["id"], a["live"]) for a in st["accounts"]], [("5005", False), ("9009", True)])
        self.assertIsNone(st["selected"])                         # a live account is never chosen for him
        r = self.post(o, "/select", {"account": "9009"})
        self.assertEqual(r.json(), {"selected": "9009", "live": True})
        return o

    def test_only_the_configured_instructor_sees_or_selects_a_live_account(self):
        a = self.linked()                                          # tok-a also covers live account 1009
        self.assertEqual([x["id"] for x in a.get(API + "/status").json()["accounts"]], ["1001"])
        self.assertFalse(a.get(API + "/status").json()["liveAllowed"])
        self.assertEqual(self.post(a, "/select", {"account": "1009"}).status_code, 403)
        for cookie in ("cookie-teacher2", "cookie-fake-owner"):   # another teacher; the owner's email on a student
            c = self.linked(cookie, "code-owner")
            st = c.get(API + "/status").json()
            self.assertEqual(([x["id"] for x in st["accounts"]], st["liveAllowed"], st["selected"]), (["5005"], False, "5005"))
            self.assertEqual(self.post(c, "/select", {"account": "9009"}).status_code, 403)
        self.owner_on_live()

    def test_a_live_send_needs_the_real_money_tick_and_goes_only_to_the_live_host(self):
        o = self.owner_on_live()
        rv = self.post(o, "/review", self.order())
        self.assertEqual(rv.status_code, 200, rv.text)
        self.assertTrue(rv.json()["live"])
        no_tick = self.post(o, "/send", {"review": rv.json()["review"]})
        self.assertEqual(no_tick.status_code, 409)
        self.assertIn("real-money account", no_tick.json()["error"])
        self.assertEqual(self.live.new_orders, [])
        sent = self.post(o, "/send", {"review": rv.json()["review"], "confirmReal": True}).json()
        self.assertEqual((sent["state"], sent["live"]), ("filled", True))
        self.assertEqual([a for a, _ in self.live.new_orders], [9009])
        self.assertEqual(self.broker.new_orders, [])               # nothing touched the demo host
        st = o.get(API + "/state").json()
        self.assertEqual((st["account"], len(st["positions"])), ("9009", 1))
        self.assertEqual(self.post(o, "/close", {"position": st["positions"][0]["id"]}).json()["state"], "closed")
        # Back on the demo account: no tick needed, demo host only.
        self.post(o, "/select", {"account": "5005"})
        _, demo = self.review_and_send(o)
        self.assertEqual(demo["live"], False)
        self.assertEqual([a for a, _ in self.broker.new_orders], [5005])

    def test_removing_the_owner_setting_or_role_closes_live_at_once(self):
        o = self.owner_on_live()
        app = FastAPI()
        env = {k: v for k, v in self.env.items() if k != "CTRADER_TRADE_LIVE_OWNER"}
        ct.install(app, self.session, env, data=self.data, require_mount=False, gateway=FakeGateway)
        c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
        c.cookies.set("pt_session", "cookie-owner")
        self.addCleanup(c.close)
        st = c.get(API + "/status").json()
        self.assertEqual(([x["id"] for x in st["accounts"]], st["selected"], st["liveAllowed"]), (["5005"], None, False))
        r = c.post(API + "/review", json=self.order(), headers={"Origin": ORIGIN})
        self.assertIn("Live cTrader accounts are not available", r.json()["error"])
        USERS["cookie-owner"]["role"] = "student"
        try:
            r = self.post(o, "/review", self.order())
            self.assertIn("Live cTrader accounts are not available", r.json()["error"])
        finally:
            USERS["cookie-owner"]["role"] = "teacher"
        self.assertEqual(self.live.new_orders, [])

    def test_journal_supports_explicit_account_and_cached_mode(self):
        o = self.owner_on_live()
        # Switch back to demo, prime deals via live journal call
        self.post(o, "/select", {"account": "5005"})
        self.review_and_send(o)
        j_live = o.get(API + "/journal?account=5005").json()
        self.assertEqual(j_live["account_id"], "5005")
        # Now switch active account to live 9009, but read 5005 cached without touching live socket
        self.post(o, "/select", {"account": "9009"})
        j_cached = o.get(API + "/journal?account=5005&cached=1").json()
        self.assertEqual(j_cached["account_id"], "5005")
        self.assertEqual(j_cached["live"], False)
        bad = o.get(API + "/journal?account=999999&cached=1")
        self.assertEqual(bad.status_code, 409)

    def test_entry_timeframe_persisted_on_review_journal_and_history(self):
        o = self.linked("cookie-a", "code-a")
        ord_body = dict(self.order(), tf="4H")
        rv = self.post(o, "/review", ord_body)
        self.assertEqual(rv.status_code, 200, rv.text)
        sent = self.post(o, "/send", {"review": rv.json()["review"]}).json()
        pos_id = sent["position"]
        self.assertEqual(self.post(o, "/close", {"position": pos_id}).json()["state"], "closed")
        j = o.get(API + "/journal").json()
        self.assertEqual(j["positions"][pos_id]["tf"], "4h")
        hx = o.get(API + "/history?days=7").json()
        self.assertTrue(any(d.get("position") == pos_id and d.get("tf") == "4h" for d in hx["deals"]))
        # Garbage timeframe is ignored cleanly
        bad_rv = self.post(o, "/review", dict(self.order(), tf="99z<script>"))
        self.assertEqual(bad_rv.status_code, 200)
        sent2 = self.post(o, "/send", {"review": bad_rv.json()["review"]}).json()
        j2 = o.get(API + "/journal").json()
        self.assertIsNone(j2["positions"][sent2["position"]]["tf"])

    def test_full_position_fields_be_trail_partial_close_and_order_amend(self):
        a = self.linked()
        _, sent = self.review_and_send(a, tf="1h")
        pid = int(sent["position"])
        # Inject realistic swap, commission, usedMargin, and trailing metadata via broker
        self.broker.call(lambda: self.acct(1001)["positions"][pid].update(swap=-150, commission=-320, usedMargin=4500, trailing=False))
        st = a.get(API + "/state", params={"day": "1"}).json()
        self.assertEqual(st["live"], False)
        self.assertIn("openRisk", st)
        self.assertIn("limits", st)
        pos = st["positions"][0]
        # Every expected position field is populated accurately
        for key in (
            "grossPnl", "netPnl", "swap", "commission", "trailingStop", "guaranteedStopLoss",
            "currentPrice", "bid", "ask", "usedMargin", "atStop", "atTarget",
            "riskUsd", "riskPct", "rMultiple", "atBreakeven", "canBreakeven",
            "digits", "minLot", "lotStep", "minVolume", "stepVolume", "tf", "sl0", "tp0", "risk0",
        ):
            self.assertIn(key, pos, f"missing position field: {key}")
        self.assertEqual(pos["tf"], "1h")
        self.assertEqual(pos["swap"], -1.5)
        self.assertEqual(pos["commission"], -3.2)
        self.assertFalse(pos["trailingStop"])
        self.assertFalse(pos["atBreakeven"])
        self.assertFalse(pos["canBreakeven"])  # still at spread loss

        # Breakeven blocked when market has not moved into profit
        be_fail = self.post(a, "/breakeven", {"position": str(pid)})
        self.assertEqual(be_fail.status_code, 409)
        self.assertIn("not moved far enough", be_fail.json()["error"])

        # Move price into profit -> breakeven succeeds & preserves TP & is idempotent
        self.broker.call(lambda: self.broker.prices.update({1: (D("1.08700"), D("1.08710"))}))
        st2 = a.get(API + "/state").json()
        self.assertTrue(st2["positions"][0]["canBreakeven"])
        caid_be = "be-idempotent-12345"
        be_ok = self.post(a, "/breakeven", {"position": str(pid), "clientActionId": caid_be}).json()
        self.assertEqual(be_ok["state"], "amended")
        self.assertAlmostEqual(be_ok["sl"], 1.08510, places=5)
        self.assertAlmostEqual(be_ok["tp"], 1.08910, places=5)
        self.assertTrue(self.post(a, "/breakeven", {"position": str(pid), "clientActionId": caid_be}).json()["deduplicated"])
        st3 = a.get(API + "/state").json()
        self.assertTrue(st3["positions"][0]["atBreakeven"])

        # Toggle native trailing stop on via /trail and off via /amend
        tr_on = self.post(a, "/trail", {"position": str(pid), "enabled": True}).json()
        self.assertEqual((tr_on["state"], tr_on["trailingStop"]), ("amended", True))
        self.assertTrue(a.get(API + "/state").json()["positions"][0]["trailingStop"])
        tr_off = self.post(a, "/amend", {"position": str(pid), "sl": "1.08550", "tp": "1.09100", "trailingStop": False}).json()
        self.assertEqual((tr_off["state"], tr_off["trailingStop"]), ("amended", False))
        self.assertFalse(a.get(API + "/state").json()["positions"][0]["trailingStop"])

        # Partial close (half) reduces position volume and keeps remainder open
        half = self.post(a, "/close", {"position": str(pid), "fraction": 0.5}).json()
        self.assertEqual((half["state"], half["partial"]), ("closed", True))
        self.assertEqual((half["closedLots"], half["remainingLots"]), ("0.23", "0.24"))
        st4 = a.get(API + "/state").json()
        self.assertEqual(len(st4["positions"]), 1)
        self.assertEqual(st4["positions"][0]["lots"], "0.24")

        # Partial close invalid below min lot is rejected cleanly
        too_small = self.post(a, "/close", {"position": str(pid), "lots": "0.001"})
        self.assertEqual(too_small.status_code, 409)
        self.assertIn("minimum", too_small.json()["error"])

        # Pending order amend (/amend-order) works and updates price/sl/tp
        _, lim = self.review_and_send(a, type="limit", price="1.08000", sl="1.07800", tp="1.08400")
        oid = lim["order"]
        amd_ord = self.post(a, "/amend-order", {"order": oid, "price": "1.08100", "sl": "1.07900", "tp": "1.08600"}).json()
        self.assertEqual((amd_ord["state"], amd_ord["price"], amd_ord["sl"], amd_ord["tp"]), ("amended", 1.081, 1.079, 1.086))
        ord_state = a.get(API + "/state").json()["orders"][0]
        self.assertEqual((ord_state["price"], ord_state["sl"], ord_state["tp"]), (1.081, 1.079, 1.086))
        self.assertEqual(self.post(a, "/cancel", {"order": oid}).json()["state"], "cancelled")

        # Close all closes remaining positions cleanly
        call_res = self.post(a, "/close-all", {}).json()
        self.assertEqual((call_res["state"], call_res["closed"]), ("closed", 1))
        self.assertEqual(a.get(API + "/state").json()["positions"], [])

    def test_live_account_supports_all_position_actions_and_token_refresh(self):
        o = self.owner_on_live()
        rv = self.post(o, "/review", self.order(riskPct="0.5"))
        sent = self.post(o, "/send", {"review": rv.json()["review"], "confirmReal": True}).json()
        pid = sent["position"]
        self.live.call(lambda: self.live.prices.update({1: (D("1.08700"), D("1.08710"))}))
        # BE, Trail, partial close work on live host
        self.assertEqual(self.post(o, "/breakeven", {"position": pid}).json()["state"], "amended")
        self.assertTrue(self.post(o, "/trail", {"position": pid, "enabled": True}).json()["trailingStop"])
        half = self.post(o, "/close", {"position": pid, "fraction": 0.5}).json()
        self.assertEqual((half["state"], half["partial"]), ("closed", True))
        # /close-all on live requires confirmReal=True
        no_tick = self.post(o, "/close-all", {})
        self.assertEqual(no_tick.status_code, 409)
        self.assertIn("real-money account", no_tick.json()["error"])
        ok_all = self.post(o, "/close-all", {"confirmReal": True}).json()
        self.assertEqual((ok_all["state"], ok_all["closed"]), ("closed", 1))

        # Near-expiry token refresh also runs on /journal?account=<id>
        with self.store.db() as db:
            db.execute("UPDATE grants SET expires=? WHERE uid='7'", (int(time.time()) + 300,))
        refreshed = {"access": "tok-owner", "refresh": "r-new", "expires_at": int(time.time()) + 30 * 86400}
        with patch.object(FakeGateway, "refresh", return_value=refreshed) as mock_ref:
            j = o.get(API + "/journal?account=9009")
            self.assertEqual(j.status_code, 200)
            mock_ref.assert_called_once()

    def test_quick_order_auto_fits_emergency_stop_for_min_lot_on_small_account(self):
        from ctrader_proto import OpenApiModelMessages_pb2 as m
        sym = m.ProtoOASymbol(
            symbolId=99, digits=2, minVolume=1, maxVolume=10000, stepVolume=1,
            lotSize=100, tradingMode=0, enableShortSelling=True,
        )
        acct = ct.Account(D("204.71"), D("204.71"), D("204.71"), 0, D("0"), [], "USD")
        # Quick order sends unbuffered 1.00% ($205) stop AND a $60 chart-vs-broker quote gap
        intent = ct.Intent.parse({
            "symbol": "cryBTCUSD", "label": "BTC/USD", "side": "buy", "type": "market",
            "entryRef": "45022.86", "sl": "44817.86", "riskPct": "1", "lots": "0.01", "quick": True,
        })
        plan = ct.plan_order(intent, acct, sym, D("45082.00"), D("45083.00"), D("1"))
        self.assertEqual(plan["lots"], "0.01")
        self.assertLessEqual(D(plan["risk"]), D("204.71") * D("0.0095"))
        self.assertEqual(plan["entry"], "45083.00")

    def test_regular_order_min_size_rejection_explains_5pct_reserve(self):
        from ctrader_proto import OpenApiModelMessages_pb2 as m
        sym = m.ProtoOASymbol(
            symbolId=99, digits=2, minVolume=1, maxVolume=10000, stepVolume=1,
            lotSize=100, tradingMode=0, enableShortSelling=True,
        )
        acct = ct.Account(D("204.71"), D("204.71"), D("204.71"), 0, D("0"), [], "USD")
        intent = ct.Intent.parse({
            "symbol": "cryBTCUSD", "label": "BTC/USD", "side": "buy", "type": "market",
            "entryRef": "45022.86", "sl": "44817.86", "riskPct": "1", "lots": "0.01", "quick": False,
        })
        with self.assertRaises(ct.Blocked) as cm:
            ct.plan_order(intent, acct, sym, D("45022.00"), D("45022.86"), D("1"))
        msg = str(cm.exception)
        self.assertIn("5% fee/slippage reserve", msg)
        self.assertIn("0.95%", msg)
        self.assertNotIn("more than the 1% allowed", msg)

    def test_quick_endpoint_mt5_direct_single_hop_and_safety_checks(self):
        # Owner selects live account 9009
        o = self.owner_on_live()
        # 1. Live without confirmReal is refused
        no_ack = self.post(o, "/quick", {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "lots": "0.01"})
        self.assertEqual(no_ack.status_code, 409)
        self.assertIn("approve Live Quick", no_ack.json()["error"])
        self.assertEqual(self.live.new_orders, [])

        # 2. Fat-finger maxLots cap blocks oversized accidental lot entry
        too_big = self.post(o, "/quick", {
            "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy",
            "lots": "1.00", "maxLots": "0.10", "confirmReal": True,
        })
        self.assertEqual(too_big.status_code, 409)
        self.assertIn("max-lot cap", too_big.json()["error"])
        self.assertEqual(self.live.new_orders, [])

        # 3. Single-hop 0.01 lot live buy with NO stop loss fills cleanly
        ok = self.post(o, "/quick", {
            "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy",
            "lots": "0.01", "maxLots": "0.10", "sl": "", "tf": "1h", "confirmReal": True,
        })
        self.assertEqual(ok.status_code, 200, ok.text)
        data = ok.json()
        self.assertEqual((data["state"], data["quick"], data["live"], data["lots"]), ("filled", True, True, "0.01"))
        (acct_id, req_msg), = self.live.new_orders
        self.assertEqual(acct_id, 9009)
        self.assertEqual(req_msg.relativeStopLoss, 0)

        # 4. Linked Prop Mode profile on exact account 9009 STILL blocks orders without SL
        def strict_prop_gate(uid, broker_acct_id, order, snap=None):
            if str(broker_acct_id) == "9009" and order.get("stop_loss") is None:
                return {"decision": "BLOCK", "message": "Prop Mode requires a stop loss on this account."}
            return None

        ct.register_prop_hooks(strict_prop_gate, None, app=self.app)
        blocked = self.post(o, "/quick", {
            "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy",
            "lots": "0.01", "maxLots": "0.10", "confirmReal": True,
        })
        self.assertEqual(blocked.status_code, 409)
        self.assertIn("Prop Mode requires a stop loss", blocked.json()["error"])
        self.assertEqual(len(self.live.new_orders), 1)

        # Personal demo account 5005 is NOT affected by 9009's Prop gate
        self.post(o, "/select", {"account": "5005"})
        demo_ok = self.post(o, "/quick", {
            "symbol": "frxEURUSD", "label": "EUR/USD", "side": "sell",
            "lots": "0.01", "maxLots": "0.10",
        })
        self.assertEqual(demo_ok.status_code, 200, demo_ok.text)
        self.assertEqual(demo_ok.json()["state"], "filled")
        self.assertEqual(demo_ok.json()["live"], False)


class OwnLimitsTests(Base):
    """The trader's own limits (trading_day.py) on the ticket, and Direct's optional safety stop."""

    def setUp(self):
        super().setUp()
        import trading_day
        self.td = trading_day
        p = patch.dict("os.environ", {"DAY_DB": str(self.data / "day.db")})
        p.start()
        self.addCleanup(p.stop)
        ct.register_day_hooks(trading_day.gate, trading_day.note_override, app=self.app)

    def limits(self, uid="student-a", **lim):
        with self.td._db() as db:
            p = self.td.load_prefs(db, uid)
            p["limits"], p["tz"] = self.td.clean_limits(lim), "UTC"
            self.td.save_prefs(db, uid, p)

    def day(self, uid="student-a", account="1001"):
        rows = self.td.export_user_data(uid)["days"]
        return next((r for r in rows if r["account"] == "ctrader:" + account), {})

    def test_the_last_allowed_trade_goes_and_the_next_is_held(self):
        c = self.linked()
        self.limits(maxTrades=1)
        self.review_and_send(c, riskPct="0.2")
        held = self.post(c, "/review", self.order(riskPct="0.2"))
        self.assertEqual(held.status_code, 409)
        self.assertIn("1 of 1 trades", held.json()["error"])
        self.assertIn("still close and protect", held.json()["error"])
        self.assertEqual(len(self.broker.new_orders), 1)
        # closing is never held
        pos = next(iter(self.acct(1001)["positions"]))
        self.assertEqual(self.post(c, "/close", {"position": str(pos)}).status_code, 200)

    def test_a_limit_reached_between_the_check_and_send_still_holds(self):
        c = self.linked()
        r = self.post(c, "/review", self.order(riskPct="0.2"))
        self.limits(maxTrades=1)
        self.review_and_send(c, riskPct="0.2")
        s = self.post(c, "/send", {"review": r.json()["review"]})
        self.assertNotEqual(s.json().get("state"), "filled")
        self.assertEqual(len(self.broker.new_orders), 1)

    def test_write_why_lets_it_through_and_records_it(self):
        c = self.linked()
        self.limits(maxTrades=1, action="reason")
        self.review_and_send(c, riskPct="0.2")
        self.assertEqual(self.post(c, "/review", self.order(riskPct="0.2")).status_code, 409)
        self.review_and_send(c, riskPct="0.2", dayReason="A+ setup, half size")
        (o,) = self.day()["overrides"]
        self.assertEqual((o["ids"], o["why"], o["via"]), (["trades"], "A+ setup, half size", "ticket"))

    def test_warn_never_holds_and_no_limits_means_no_question(self):
        c = self.linked()
        self.review_and_send(c, riskPct="0.2")
        self.assertEqual(self.day(), {})
        self.limits(maxTrades=1, action="warn")
        self.review_and_send(c, riskPct="0.2")
        self.assertEqual(self.day()["overrides"][0]["ids"], ["trades"])

    def test_a_broken_limits_store_never_stops_a_trade(self):
        c = self.linked()
        with patch.object(self.td, "_db", side_effect=OSError("disk")):
            self.review_and_send(c, riskPct="0.2")
        self.assertEqual(len(self.broker.new_orders), 1)

    def test_quick_direct_is_never_asked(self):
        c = self.linked()
        self.limits(maxTrades=1)
        asked = []
        ct.register_day_hooks(lambda *a: asked.append(a) or {"block": True, "message": "no"}, None, app=self.app)
        for _ in range(3):
            r = self.post(c, "/quick", {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "lots": "0.01"})
            self.assertEqual((r.status_code, r.json()["state"]), (200, "filled"))
        self.assertEqual(asked, [])

    def quick(self, c, **kw):
        r = self.post(c, "/quick", {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "lots": "1.00", **kw})
        self.assertEqual(r.status_code, 200, r.text)
        time.sleep(0.6)
        return r.json(), self.acct(1001)["positions"][int(r.json()["position"])]

    def test_safety_stop_goes_on_after_the_fill_at_the_chosen_loss(self):
        c = self.linked()
        c.__enter__()                                  # keep one event loop, as the live server does
        self.addCleanup(c.__exit__, None, None, None)
        r, pos = self.quick(c, safetyPct="10")
        self.assertEqual((r["state"], r["safety"]), ("filled", "placing"))
        loss = (pos["price"] - pos["sl"]) * D(pos["volume"]) / 100
        self.assertAlmostEqual(float(loss), 1000.0, delta=15)        # 10% of the 10,000 account
        r, pos = self.quick(c)
        self.assertNotIn("safety", r)
        self.assertIsNone(pos["sl"])                                 # off unless asked for

    def test_safety_stop_leaves_the_traders_own_stop_and_ignores_nonsense(self):
        c = self.linked()
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)
        r, pos = self.quick(c, safetyPct="10", sl="1.08310")
        self.assertNotIn("safety", r)
        self.assertLess(abs(float(pos["sl"]) - 1.0831), 0.0002)
        for bad in ("", "abc", "-5", "80", "nan"):
            r, pos = self.quick(c, safetyPct=bad)
            self.assertEqual((r["state"], pos["sl"]), ("filled", None), bad)


class BarsTests(Base):
    """The broker's own candles for the trade review's replay: read-only, own account, real prices."""

    def get(self, c, **q):
        return c.get(API + "/bars", params={"account": "1001", "symbol": "EURUSD", "gran": "60", **q})

    def test_the_brokers_candles_come_back_whole_and_in_order(self):
        c, end = self.linked(), int(time.time()) // 60 * 60 - 600
        sid = next(k for k, v in __import__("tests.ctrader_fake_broker", fromlist=["SYMBOLS"]).SYMBOLS.items() if v[0] == "EURUSD")
        self.broker.bars[sid] = {end // 60 - i: (1.0850, 1.0853, 1.0849, 1.0851) for i in range(1300)}
        self.addCleanup(self.broker.bars.clear)
        r = self.get(c, start=end - 1200 * 60, end=end)
        self.assertEqual(r.status_code, 200, r.text)
        b = r.json()["bars"]
        self.assertEqual((len(b), b[0]["t"], b[-1]["t"]), (1201, end - 1200 * 60, end))          # three replies joined, none missing
        self.assertEqual((b[5]["o"], b[5]["h"], b[5]["l"], b[5]["c"]), (1.085, 1.0853, 1.0849, 1.0851))
        self.assertEqual(self.broker.new_orders, [])

    def test_only_the_persons_own_account_and_sensible_ranges(self):
        c, now = self.linked(), int(time.time())
        self.assertEqual(self.client().get(API + "/bars").status_code, 401)
        self.assertEqual(self.get(c, account="2002", start=now - 600, end=now).status_code, 409)       # somebody else's
        self.assertEqual(self.get(c, account="1009", start=now - 600, end=now).status_code, 409)       # a live account
        self.assertEqual(self.get(c, symbol="NOPE", start=now - 600, end=now).status_code, 409)
        for q in ({"gran": "7"}, {"start": now, "end": now - 5}, {"start": "x", "end": now}, {"start": now - 86400 * 30, "end": now}):
            self.assertEqual(self.get(c, **{"start": now - 600, "end": now, **q}).status_code, 400, q)


class ResilienceTests(Base):
    """Session pooling, short-TTL state coalescing, write invalidation, and transient-disconnect fallback."""

    def test_state_reuses_pooled_session_and_invalidates_cache_on_write(self):
        c = self.linked()
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)

        r1 = c.get(API + "/state")
        self.assertEqual(r1.status_code, 200, r1.text)
        self.assertEqual(r1.json()["positions"], [])

        # Immediate second /state returns coalesced fresh snapshot with no cached flag
        r2 = c.get(API + "/state")
        self.assertEqual(r2.status_code, 200, r2.text)
        self.assertEqual(r2.json()["positions"], [])
        self.assertFalse(r2.json().get("cached", False))

        # Write route (/quick) must immediately invalidate the cached fallback snapshot
        q = self.post(c, "/quick", {
            "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "lots": "0.01", "unrestricted": True,
        })
        self.assertEqual(q.status_code, 200, q.text)
        self.assertEqual(q.json()["state"], "filled")

        r3 = c.get(API + "/state")
        self.assertEqual(r3.status_code, 200, r3.text)
        self.assertEqual(len(r3.json()["positions"]), 1, "write must invalidate state cache immediately")

        pid = r3.json()["positions"][0]["id"]
        cl = self.post(c, "/close", {"position": pid, "clientActionId": "res-close-1"})
        self.assertEqual(cl.status_code, 200, cl.text)

        r4 = c.get(API + "/state")
        self.assertEqual(r4.status_code, 200, r4.text)
        self.assertEqual(r4.json()["positions"], [], "close must invalidate state cache immediately")

    def test_state_recovers_from_dropped_pooled_socket_and_falls_back_to_recent_cache(self):
        import asyncio
        from unittest.mock import patch

        c = self.linked()
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)

        # Warm the cache with an initial valid state read
        r1 = c.get(API + "/state")
        self.assertEqual(r1.status_code, 200, r1.text)
        self.assertEqual(float(r1.json()["balance"]), 10000.0)

        # Force bypass of 2s coalesce TTL using a shifted monotonic clock? Better: test via day=1 + read failure
        # First, verify dropped pooled socket transparently retries once on a fresh socket
        orig_read = ct.read_account
        calls = {"n": 0}

        async def flaky_read(gw, s, *, with_history=True, with_quotes=True):
            calls["n"] += 1
            if calls["n"] == 1:
                raise asyncio.IncompleteReadError(b"", 4)
            return await orig_read(gw, s, with_history=with_history, with_quotes=with_quotes)

        with patch.object(ct, "read_account", side_effect=flaky_read):
            r2 = c.get(API + "/state?day=1")
        self.assertEqual(r2.status_code, 200, r2.text)
        self.assertEqual(calls["n"], 2, "must retry once on fresh socket after IncompleteReadError")
        self.assertFalse(r2.json().get("cached", False))

        # Now simulate full broker outage on both pooled & fresh attempts: must fall back to <30s cache with 200
        async def down_read(gw, s, *, with_history=True, with_quotes=True):
            raise OSError("broker unreachable")

        with patch.object(ct, "read_account", side_effect=down_read):
            r3 = c.get(API + "/state?day=1")
        self.assertEqual(r3.status_code, 200, r3.text)
        self.assertTrue(r3.json().get("cached"), "must return recent cached state instead of 502")
        self.assertEqual(float(r3.json()["balance"]), 10000.0)
