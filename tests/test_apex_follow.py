"""APEX on members' own cTrader demo accounts (apex_follow.py), against the simulated broker. Nothing here contacts
cTrader or sends an order anywhere real."""
import asyncio
import json
import time
from decimal import Decimal as D
from unittest.mock import patch

import apex_follow as af
import ctrader_trade as ct
from tests.test_ctrader_trade import API, ORIGIN, USERS, Base as Broker

A, B, OWNER = USERS["cookie-a"], USERS["cookie-b"], USERS["cookie-owner"]


class Base(Broker):
    def setUp(self):
        super().setUp()
        self.t = 0.0
        self.follow = self.new()
        self.follow.set_flag("open", True)

    def new(self):
        return af.Follow(self.store, path=str(self.data / "follow.db"), clock=lambda: time.time() + self.t)

    def step(self, n=1, f=None):
        async def go():
            for _ in range(n):
                await (f or self.follow).step()
        asyncio.run(go())

    def later(self, s, n=1):
        self.t += s
        self.step(n)

    def on(self, user=A, account="1001", risk="0.5"):
        self.follow.start(user, account, risk, af.TERMS)

    def book(self, *open_, closed=(), **kw):
        self.follow.ingest({"at": 1, "live": True, "stopped": "", "open": list(open_), "closed": list(closed), "waiting": [], **kw})

    def sig(self, id="pos-1", **kw):
        return {"id": id, "symbol": "EUR/USD", "side": "buy", "entry": 1.0851, "stop0": 1.0831, "stop": 1.0831, "tp1": 1.0879, "tp2": 1.0899, "half": False,
                "opened": (time.time() + self.t) * 1000, "r": 0, "setup": "BOS + Order Block", **kw}

    def end(self, s, r=1.0, **kw):
        return {**s, "exit": s["stop"], "r": r, "closed": (time.time() + self.t) * 1000, **kw}

    def trades(self, uid="student-a"):
        return self.follow.rows("SELECT * FROM trades WHERE uid=? ORDER BY id", uid)

    def positions(self, n=1001):
        return self.broker.call(lambda: [dict(p) for p in self.acct(n)["positions"].values()])

    def price(self, bid, ask, sid=1):
        self.broker.call(lambda: self.broker.prices.update({sid: (D(bid), D(ask))}))


class PlacingTests(Base):
    def test_a_new_trade_goes_to_every_member_who_is_on_sized_to_their_own_account(self):
        self.linked(); self.linked("cookie-b", "code-b")
        self.broker.call(lambda: self.acct(2002).update(balance=2_000_00))
        self.on(); self.on(B, "2002", "1")
        self.book(self.sig()); self.step()
        (na, ra), (nb, rb) = sorted(self.broker.new_orders, key=lambda x: x[0])
        self.assertEqual((na, nb), (1001, 2002))
        self.assertEqual((ra.relativeStopLoss, ra.comment), (200, "PROTrader APEX"))        # the stop goes with the order
        self.assertEqual((ra.volume, rb.volume), (2_300_000, 900_000))                       # 0.5% of $10,000 and 1% of $2,000, less the 5% reserve
        a, = self.trades(); b, = self.trades("student-b")
        self.assertEqual((a["state"], b["state"]), ("open", "open"))
        self.assertAlmostEqual(a["stop"], 1.0831, places=5); self.assertAlmostEqual(a["tp"], 1.0899, places=5)
        self.assertEqual(self.positions()[0]["id"], int(a["position"]))
        self.book(self.sig()); self.step(3)
        self.assertEqual(len(self.broker.new_orders), 2)                                     # the same trade is never placed twice

    def test_nobody_is_traded_for_without_asking(self):
        self.linked()
        self.book(self.sig()); self.step()
        self.on(); self.step(); self.assertEqual(len(self.broker.new_orders), 1)             # joined within the same half minute
        self.follow.change(A, "pause", {})
        self.book(self.sig(), self.sig("pos-2", symbol="GBP/USD", entry=1.27015, stop0=1.26815, stop=1.26815, tp2=1.275)); self.step()
        self.assertEqual(len(self.broker.new_orders), 1)
        self.follow.change(A, "resume", {}); self.follow.set_flag("paused", True)
        self.book(self.sig("pos-3", symbol="USD/JPY", entry=150.13, stop0=149.93, stop=149.93, tp2=150.6)); self.step()
        self.assertEqual(len(self.broker.new_orders), 1)

    def test_an_old_or_moved_trade_is_missed_not_chased(self):
        self.linked(); self.on()
        s = self.sig()
        self.book(s); self.later(31)
        self.assertEqual((self.broker.new_orders, self.trades()), ([], []))
        self.price("1.08580", "1.08590")                                                     # 8 of the 20 pips to the target side
        self.book(s, self.sig("pos-2")); self.step()
        self.assertEqual(self.broker.new_orders, [])
        self.assertEqual((self.trades()[0]["state"], self.trades()[0]["why"]), ("skipped", "The price had already moved."))
        self.price("1.08500", "1.08510"); self.book(self.sig("pos-2")); self.step(2)
        self.assertEqual(self.broker.new_orders, [])                                         # missed stays missed

    def test_the_limits_on_the_account_hold_for_apex_too(self):
        a = self.linked(); self.on(risk="1")
        for i in range(3):
            _, sent = self.review_and_send(a, riskPct="0.1"); self.broker.hit_stop(1001, int(sent["position"]))
        n = len(self.broker.new_orders); self.book(self.sig()); self.step()
        self.assertEqual(len(self.broker.new_orders), n)
        self.assertEqual(self.trades()[0]["why"], "Three losing trades today. It starts again tomorrow.")

    def test_it_does_not_mix_with_the_members_own_trade_or_order(self):
        a = self.linked(); self.on()
        self.review_and_send(a, riskPct="0.2"); self.book(self.sig()); self.step()
        self.assertEqual(self.trades()[0]["why"], "You already have a trade in this market.")
        _, w = self.review_and_send(a, symbol="frxGBPUSD", label="GBP/USD", type="limit", price="1.26000", sl="1.25800", tp="", riskPct="0.2")
        self.assertEqual(w["state"], "working")
        self.book(self.sig("pos-2", symbol="GBP/USD", entry=1.27015, stop0=1.26815, stop=1.26815, tp2=1.275)); self.step()
        self.assertEqual(self.trades()[1]["why"], "You already have a trade in this market.")
        self.assertEqual(len(self.broker.new_orders), 2)

    def test_real_money_is_refused_for_everybody(self):
        self.linked("cookie-owner", "code-owner")
        self.assertEqual([x["id"] for x in self.store.demo_accounts("7")["accounts"]], ["5005"])
        with self.assertRaisesRegex(ValueError, "demo accounts"):
            self.on(OWNER, "9009")
        self.on(OWNER, "5005")
        with self.follow.db() as db:                                                         # even if the row itself were wrong
            db.execute("UPDATE members SET account='9009' WHERE uid='7'")
        self.book(self.sig()); self.step()
        self.assertEqual((self.broker.new_orders, self.live.new_orders), ([], []))
        self.assertEqual(self.trades("7")[0]["state"], "skipped")

    def test_the_members_own_choice_of_account_in_the_app_changes_nothing(self):
        self.broker.add_user("tok-a", [(1001, False, 5551001), (1002, False, 5551002)])
        a = self.linked(); self.on(); self.assertEqual(self.post(a, "/select", {"account": "1002"}).status_code, 200)
        self.book(self.sig()); self.step()
        self.assertEqual([n for n, _ in self.broker.new_orders], [1001])

    def test_a_browser_cannot_make_a_server_request(self):
        c = self.client()
        r = c.post(API + "/review", json=self.order(user={"id": "student-a"}, account="1001"), headers={"Origin": ORIGIN, "server_user": "student-a"})
        self.assertEqual(r.status_code, 401)


class AnswerTests(Base):
    def test_a_lost_answer_is_looked_up_never_sent_again(self):
        self.linked(); self.on()
        self.broker.lose_next_answer.add(1001)
        self.book(self.sig())
        with patch("ctrader_trade.Session.execute.__defaults__", (1,)):
            self.step()
        self.later(6, 2)
        t, = self.trades()
        self.assertEqual((t["state"], len(self.broker.new_orders)), ("open", 1))
        self.assertAlmostEqual(t["stop"], 1.0831, places=5)

    def test_a_restart_before_sending_misses_the_trade_and_after_sending_finds_it(self):
        self.linked(); self.on(); self.book(self.sig())
        call = self.store.server_call

        async def dies(route, *a, **k):
            if route == "send":
                raise asyncio.CancelledError
            return await call(route, *a, **k)
        with patch.object(self.store, "server_call", dies):
            try:
                self.step()
            except asyncio.CancelledError:
                pass
        self.assertEqual(self.trades()[0]["state"], "sending")
        again = self.new(); self.t += 130; self.step(2, again)
        self.assertEqual((self.trades()[0]["state"], self.broker.new_orders), ("checking", []))   # a check that never left is looked at, never sent
        self.book(self.sig("pos-2", symbol="GBP/USD", entry=1.27015, stop0=1.26815, stop=1.26815, tp2=1.275))
        real = self.follow.opened

        def lost(*a):
            raise RuntimeError("stopped here")
        with patch.object(self.follow, "opened", lost):
            self.step()
        self.follow.opened = real
        self.assertEqual(len(self.broker.new_orders), 1)
        again = self.new(); self.t += 6; self.step(3, again)
        t = [x for x in self.trades() if x["signal"] == "pos-2"][0]
        self.assertEqual((t["state"], len(self.broker.new_orders)), ("open", 1))

    def test_a_refusal_is_told_in_plain_words(self):
        self.linked(); self.on()
        self.broker.reject_next[1001] = "NOT_ENOUGH_MONEY"
        self.book(self.sig()); self.step(3)
        self.assertEqual((self.trades()[0]["state"], len(self.broker.new_orders)), ("skipped", 1))      # asked once, refused, left at that
        self.assertIn("margin", self.trades()[0]["why"])

    def test_a_lost_connection_pauses_the_member_and_keeps_the_trade(self):
        self.linked(); self.on(); self.book(self.sig()); self.step()
        self.broker.call(lambda: self.broker.tokens.pop("tok-a"))
        self.later(25)
        m = self.follow.me(A)
        self.assertEqual((m["me"]["status"], m["me"]["note"], m["ctrader"]["reconnect"]), ("paused", "reconnect", True))
        self.assertEqual(len(m["me"]["openTrades"]), 1); self.assertTrue(self.positions()[0]["sl"])


class LookingAfterTests(Base):
    def setUp(self):
        super().setUp()
        self.linked(); self.on(); self.s = self.sig(); self.book(self.s); self.step()
        self.pid = int(self.trades()[0]["position"])

    def pos(self):
        return next((p for p in self.positions() if p["id"] == self.pid), None)

    def test_the_stop_follows_and_only_towards_safety(self):
        self.price("1.08650", "1.08660")
        self.book({**self.s, "stop": 1.0844}); self.later(1)
        self.assertAlmostEqual(float(self.pos()["sl"]), 1.0844, places=5); self.assertAlmostEqual(float(self.pos()["tp"]), 1.0899, places=5)      # the target stays on
        self.book({**self.s, "stop": 1.0841}); self.later(11)
        self.assertAlmostEqual(float(self.pos()["sl"]), 1.0844, places=5)
        self.book({**self.s, "stop": 1.0851}); self.later(11)
        self.assertAlmostEqual(float(self.pos()["sl"]), 1.0851, places=5)
        self.assertTrue(self.follow.me(A)["me"]["openTrades"][0]["safe"])
        self.assertIn("the stop moved to where you got in", self.follow.me(A)["me"]["log"][0]["text"])

    def test_the_stop_keeps_its_distance_from_this_accounts_own_price(self):
        self.price("1.08630", "1.08640"); self.book(closed=[self.end(self.s)]); self.step(); self.later(3)
        s = self.sig("pos-9"); s.update(entry=1.0862, stop0=1.0842, stop=1.0842, tp2=1.0910); self.book(s, closed=[self.end(self.s)]); self.step()
        t = self.trades()[-1]; self.assertAlmostEqual(t["entry"], 1.0864, places=5); self.assertAlmostEqual(t["stop"], 1.0844, places=5)
        self.price("1.08900", "1.08910"); self.book({**s, "stop": 1.0862}, closed=[self.end(self.s)]); self.later(1)
        self.assertAlmostEqual(self.trades()[-1]["stop"], 1.0864, places=5)

    def test_half_comes_off_once_even_when_the_answer_is_lost(self):
        self.price("1.08800", "1.08810"); vol, call, asked = self.pos()["volume"], self.store.server_call, []

        async def lost(route, *a, **k):
            out = await call(route, *a, **k)
            if route == "close":
                asked.append(1); return 200, {"state": "checking"}
            return out
        self.book({**self.s, "half": True, "stop": 1.0851})
        with patch.object(self.store, "server_call", lost):
            for _ in range(5):
                self.later(21)
        self.assertEqual((len(asked), self.trades()[0]["half"]), (1, 2))
        self.assertGreaterEqual(self.pos()["volume"], vol // 2 - 100_000)

    def test_half_and_then_the_end(self):
        self.price("1.08800", "1.08810"); vol = self.pos()["volume"]
        self.book({**self.s, "half": True, "stop": 1.0851}); self.later(1)
        self.assertLess(self.pos()["volume"], vol * 0.6); self.assertAlmostEqual(float(self.pos()["sl"]), 1.0851, places=5)
        self.book(closed=[self.end(self.s, 1.6)]); self.later(1); self.later(3)
        self.assertIsNone(self.pos()); t, = self.trades()
        self.assertEqual((t["state"], t["why"], t["half"]), ("closed", "APEX closed it.", 1))
        self.assertAlmostEqual(t["pnl"], 0.0029 * vol / 100, delta=0.02)                       # both halves counted
        self.assertAlmostEqual(t["r"], t["pnl"] / t["risk"], places=2)
        self.assertEqual(self.follow.me(A)["me"]["total"]["n"], 1)

    def test_a_trade_that_ended_at_the_broker_is_written_down(self):
        self.broker.hit_stop(1001, self.pid); self.later(21)
        t, = self.trades(); self.assertEqual((t["state"], t["why"]), ("closed", "Closed at cTrader.")); self.assertLess(t["pnl"], 0); self.assertAlmostEqual(t["r"], -1, delta=0.1)

    def test_stop_closes_only_what_apex_opened(self):
        own = self.linked(); _, mine = self.review_and_send(own, symbol="frxGBPUSD", label="GBP/USD", entryRef="1.27015", sl="1.26815", tp="", riskPct="0.2")
        self.follow.change(A, "stop", {}); self.step(); self.later(3)
        self.assertEqual([p["id"] for p in self.positions()], [int(mine["position"])])
        self.assertEqual(self.follow.me(A)["me"]["status"], "off"); self.assertEqual(self.trades()[0]["why"], "You closed it with Stop.")
        self.book(self.sig("pos-2")); self.step(); self.assertEqual(len(self.broker.new_orders), 2)

    def test_a_close_that_fails_is_tried_again_until_it_is_closed(self):
        call, n = self.store.server_call, []

        async def flaky(route, *a, **k):
            if route == "close" and len(n) < 2:
                n.append(1); return 502, {"error": "cTrader could not be reached. Nothing was changed; try again."}
            return await call(route, *a, **k)
        with patch.object(self.store, "server_call", flaky):
            self.book(closed=[self.end(self.s, -0.4)]); self.later(1); self.assertIsNotNone(self.pos()); self.later(16); self.later(16); self.later(3)
        self.assertIsNone(self.pos()); self.assertEqual(self.trades()[0]["state"], "closed")

    def test_a_trade_apex_lost_track_of_is_closed_but_a_silent_apex_leaves_it_alone(self):
        self.later(600); self.assertIsNotNone(self.pos()); self.assertFalse(self.follow.me(A)["engine"]["on"])
        self.book(); self.later(1); self.assertIsNotNone(self.pos())
        self.t += 31; self.book(); self.later(1); self.later(3)
        self.assertIsNone(self.pos())

    def test_a_stop_taken_off_at_the_broker_is_put_back(self):
        self.broker.call(lambda: self.acct(1001)["positions"][self.pid].update(sl=None)); self.later(21); self.later(1)
        self.assertAlmostEqual(float(self.pos()["sl"]), 1.0831, places=5)

    def test_the_owner_can_close_everyones_and_take_someone_off(self):
        self.follow.admin("closeall", {}); self.step(); self.later(3)
        self.assertIsNone(self.pos()); self.assertTrue(self.follow.flag("paused"))
        self.follow.admin("remove", {"uid": "student-a"}); self.assertEqual(self.follow.owner_view()["members"][0]["status"], "off")

    def test_the_account_going_away_takes_everything_with_it(self):
        self.assertGreater(self.follow.forget("student-a"), 2)
        self.assertEqual((self.trades(), self.follow.me(A)["me"]), ([], None))


class NobodyWaitsTests(Base):
    def test_a_members_own_direct_order_never_waits_for_apex(self):
        import httpx
        self.linked(); self.on(); self.book(self.sig()); self.step()
        read, slow = ct.read_account, []

        async def reading(gw, s, **k):
            if len(slow) < 1:
                slow.append(1); await asyncio.sleep(3)
            return await read(gw, s, **k)

        async def go():
            with patch.object(ct, "read_account", reading):
                work = asyncio.create_task(self.store.server_call("state", A, "1001"))
                await asyncio.sleep(0.5); t0 = time.monotonic()
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url=ORIGIN, cookies={"pt_session": "cookie-a"}) as c:
                    r = await c.post(API + "/quick", json={"symbol": "frxGBPUSD", "label": "GBP/USD", "side": "buy", "lots": 0.01, "unrestricted": True}, headers={"Origin": ORIGIN})
                took = time.monotonic() - t0; self.assertFalse(work.done()); await work
                return r.json(), took
        out, took = asyncio.run(go())
        self.assertEqual(out["state"], "filled"); self.assertLess(took, 2)

    def test_one_slow_account_does_not_make_another_miss_the_trade(self):
        self.linked(); self.linked("cookie-b", "code-b"); self.on(); self.on(B, "2002"); call = self.store.server_call

        async def one_hangs(route, user, *a, **k):
            if user["id"] == "student-a":
                await asyncio.sleep(30)
            return await call(route, user, *a, **k)

        async def go():
            with patch.object(self.store, "server_call", one_hangs):
                run = asyncio.create_task(self.follow.run()); await asyncio.sleep(0.2)
                self.book(self.sig()); await asyncio.sleep(2.5); self.book(self.sig(), self.sig("pos-2", symbol="GBP/USD", entry=1.27015, stop0=1.26815, stop=1.26815, tp2=1.275)); await asyncio.sleep(2.5)
                run.cancel()
        asyncio.run(go())
        self.assertEqual([n for n, _ in self.broker.new_orders], [2002, 2002])


class PageDataTests(Base):
    def test_starting_needs_the_box_the_risk_and_an_own_demo_account(self):
        self.linked()
        for args, words in (((A, "1001", "0.5", "x"), "Tick the box"), ((A, "1001", "5", af.TERMS), "how much"), ((A, "2002", "0.5", af.TERMS), "one of your"), ((B, "1001", "0.5", af.TERMS), "one of your")):
            with self.assertRaisesRegex(ValueError, words):
                self.follow.start(*args)
        self.follow.set_flag("open", False)
        with self.assertRaisesRegex(ValueError, "not open"):
            self.on()
        with patch.object(af, "PLACES", 0):
            self.follow.set_flag("open", True)
            with self.assertRaisesRegex(ValueError, "places"):
                self.on()

    def test_the_record_is_apexs_own_with_nothing_left_out(self):
        s, q = self.sig(), self.sig("pos-2", symbol="XAU/USD", entry=2650, stop0=2640, stop=2640, tp2=2680)
        self.book(s, q); self.book(closed=[self.end(s, -1.04), self.end(q, 0.5)])
        r = self.follow.record(); self.assertEqual((r["n"], r["won"], r["lost"], r["avgR"]), (2, 1, 1, -0.27))
        self.book(closed=[self.end(s, 9), self.end(q, 9)]); self.assertEqual(self.follow.record()["avgR"], -0.27)      # written once

    def test_a_broken_book_changes_nothing(self):
        for bad in ([], {"open": 1, "closed": []}, None):
            with self.assertRaises(ValueError):
                self.follow.ingest(bad)
        self.book({"id": "x y", "symbol": "EUR/USD"}, {**self.sig(), "symbol": "R_75"}, {**self.sig(), "stop0": 1.2}, {**self.sig(), "entry": "nan"})
        self.assertEqual(self.follow.rows("SELECT * FROM signals"), [])

    def test_what_a_member_gets_has_nobody_else_in_it(self):
        self.linked(); self.linked("cookie-b", "code-b"); self.on(); self.on(B, "2002"); self.book(self.sig()); self.step()
        me = json.dumps(self.follow.me(A)); self.assertNotIn("2002", me); self.assertNotIn("student-b", me); self.assertNotIn("tok-", me)
        out = self.follow.me(None); self.assertIsNone(out["me"]); self.assertNotIn("ctrader", out)


class SlowTests(Base):
    """The slow rule's trades (apex_slow.py): members have hours to get in, so a short outage does not cost them the trade."""

    def slow(self, **kw):
        return self.sig("slow-1-BTC-1", symbol="BTC/USD", entry=97_010.0, stop0=87_010.0, stop=87_010.0, tp1=None, tp2=None, window=6 * 3600, **kw)

    def watch(self, price=97_010.0):
        return [{"symbol": "BTC/USD", "price": price, "high": 96_000.0, "low": 90_000.0, "in": True, "resting": False}]

    def setUp(self):
        super().setUp()
        self.linked(); self.broker.call(lambda: self.acct(1001).update(balance=50_000_00))

    def away(self, times):
        """cTrader cannot be reached for the first `times` checks."""
        real, left = self.follow.call, [times]

        async def call(uid, route, *a, **k):
            if route == "review" and left[0] > 0:
                left[0] -= 1
                return 502, {"error": "cTrader could not be reached. Nothing was changed; try again."}
            return await real(uid, route, *a, **k)
        self.follow.call = call

    def test_it_goes_on_with_its_stop_and_no_target(self):
        self.on(risk="1"); self.book(self.slow()); self.step()
        t, = self.trades(); (n, r), = self.broker.new_orders
        self.assertEqual((t["state"], t["tp"]), ("open", None)); self.assertFalse(r.relativeTakeProfit); self.assertEqual(r.relativeStopLoss, 10_000 * 100_000)
        self.assertEqual(t["risk"], 400)                                                      # 1% of $50,000 less the reserve is $475: 0.04 lots, never rounded up
        self.book(closed=[self.end(self.slow(), 2.0)]); self.step(3); self.later(3, 2); self.assertEqual(self.trades()[0]["state"], "closed"); self.assertEqual(self.positions(), [])

    def test_two_hours_later_it_still_goes_on_measured_from_the_price_now(self):
        self.book(self.slow()); self.t += 7200; self.price("101000", "101020", 4); self.on(); self.book(self.slow(opened=(time.time() + self.t - 7200) * 1000), watch=self.watch(101_010.0)); self.step()
        t, = self.trades(); self.assertEqual(t["state"], "open"); self.assertAlmostEqual(t["entry"] - t["stop"], 10_000, delta=30)
        self.step(); self.assertAlmostEqual(self.trades()[0]["stop"], t["stop"])              # and following it moves nothing

    def test_an_outage_is_waited_out_and_only_one_order_is_sent(self):
        self.on(); self.away(2); self.book(self.slow(), watch=self.watch()); self.step(3)
        self.assertEqual((self.trades()[0]["state"], self.broker.new_orders), ("later", []))
        self.later(61); self.assertEqual(self.trades()[0]["state"], "later"); self.later(61); self.step(3)
        self.assertEqual((self.trades()[0]["state"], len(self.trades()), len(self.broker.new_orders)), ("open", 1, 1))

    def test_an_outage_longer_than_its_time_is_told(self):
        self.on(); self.away(99); s = self.slow(); self.book(s); self.step(); self.later(6 * 3600 + 5)
        t, = self.trades(); self.assertEqual((t["state"], t["why"], self.broker.new_orders), ("skipped", "cTrader could not be reached.", []))
        self.away(0); self.later(120); self.assertEqual(self.broker.new_orders, [])

    def test_a_shut_market_is_tried_again_and_a_real_refusal_is_not(self):
        self.on(); self.broker.call(lambda: self.broker.closed_market.add(4)); self.book(self.slow(), watch=self.watch())
        with patch("ctrader_trade.Session.quotes.__defaults__", (0.5,)):
            self.step()
        self.assertEqual(self.trades()[0]["state"], "later")
        self.broker.call(lambda: self.broker.closed_market.clear()); self.later(61); self.assertEqual(self.trades()[0]["state"], "open")
        self.linked("cookie-b", "code-b"); self.broker.call(lambda: self.acct(2002).update(balance=100_00)); self.on(B, "2002", "0.25"); self.step(); self.later(61, 2)
        t, = self.trades("student-b"); self.assertEqual((t["state"], t["why"]), ("skipped", "The smallest trade in this market is too big for this account."))

    def test_a_restart_before_sending_tries_again_and_after_a_pause_it_does_not(self):
        self.on(); self.away(1); self.book(self.slow(), watch=self.watch()); self.step()
        with self.follow.db() as db:
            db.execute("UPDATE trades SET state='sending'")                                     # stopped between the claim and the check
        self.follow = self.new(); self.assertEqual(self.trades()[0]["state"], "later")
        self.follow.change(A, "pause", {}); self.book(self.slow(), watch=self.watch()); self.later(61); self.assertEqual(self.broker.new_orders, [])
        self.follow.change(A, "resume", {}); self.step(); self.assertEqual((self.trades()[0]["state"], len(self.broker.new_orders)), ("open", 1))

    def test_an_older_database_is_brought_along_and_another_rules_trades_are_not_its_record(self):
        old = self.sig("pos-1"); self.book(old); self.book(closed=[self.end(old, -1.0)])
        with self.follow.db() as db:
            db.execute("ALTER TABLE signals DROP COLUMN window")
        self.follow = self.new(); self.assertEqual(self.follow.record()["n"], 0)               # also before APEX has spoken
        self.book(closed=[self.end(self.slow(), 1.5)], rule="slow-1"); r = self.follow.record(); self.assertEqual((r["n"], r["avgR"]), (1, 1.5))

    def test_the_page_gets_what_it_waits_for_and_the_test_with_its_bad_years(self):
        self.book(watch=self.watch() + [{"symbol": "BTC/USD", "high": "x", "low": 1}, 5], rule="slow-1")
        e = self.follow.me(A)["engine"]; self.assertEqual((len(e["watch"]), e["watch"][0]["high"], e["next"] % 86400), (1, 96_000.0, 0)); self.assertGreater(e["next"], self.follow.now())
        self.assertLess(self.follow.me(None)["test"]["years"]["2025"], 0)


class ShortNameTests(Base):
    def test_ct_paths(self):
        self.assertIn("/apex/", ct.RETURN_PATHS)
