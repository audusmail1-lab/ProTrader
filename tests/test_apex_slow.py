"""The slow rule members' accounts follow (apex_slow.py): one decision a day, the stop, and nothing lost while it was away."""
import asyncio
import json
import os
import random
import tempfile
import unittest

import apex_slow as a

DAY, BTC, ETH = 86400, "BTC/USD", "ETH/USD"
T0 = 1_700_006_400                  # a midnight


def candle(i, o, h, l, c):
    return {"epoch": T0 + i * DAY, "open": o, "high": h, "low": l, "close": c}


def walk(n, seed):
    """Prices that rise, fall and crash, with a real range inside each day."""
    r, p, out, drift = random.Random(seed), 1000.0, [], 0.0
    for i in range(n):
        if i % 40 == 0:
            drift = r.uniform(-0.02, 0.025)
        o = p * (1 + r.gauss(0, 0.002)); c = o * (1 + drift + r.gauss(0, 0.03)); crash = r.random() < 0.02
        h, l = max(o, c) * (1 + abs(r.gauss(0, 0.012))), min(o, c) * (0.75 if crash else 1 - abs(r.gauss(0, 0.012)))
        out.append(candle(i, o, h, l, c)); p = c
    return out


def by_hand(cs):
    """The same rule written the long way round, for one coin: [(day in, day out, entry, exit)]."""
    n, trades, i, inside = len(cs), [], a.HIGH + 1, False
    c = [x["close"] for x in cs]
    rising = [False] * n
    for k in range(a.HIGH - 1, n):
        top, bottom = c[k] == max(c[k - a.HIGH + 1:k + 1]), c[k] == min(c[k - a.LOW + 1:k + 1])
        rising[k] = True if top else False if bottom else rising[k - 1]
    k = a.HIGH + 1
    while k < n:
        if not (rising[k - 1] and not rising[k - 2]):
            k += 1
            continue
        tr = [max(cs[q]["high"], c[q - 1]) - min(cs[q]["low"], c[q - 1]) for q in range(k - a.RANGE_DAYS, k)]
        entry = cs[k]["open"]; stop = entry - a.STOP * sum(tr) / a.RANGE_DAYS; q = k
        while q < n:
            if q > k and not rising[q - 1]:
                trades.append((k, q, entry, cs[q]["open"])); break
            if q > k and cs[q]["open"] <= stop:
                trades.append((k, q, entry, cs[q]["open"])); break
            if cs[q]["low"] <= stop:
                trades.append((k, q, entry, stop)); break
            q += 1
        else:
            break
        k += 1                          # the next one needs a new rise, wherever this one ended
        while k < q:
            k += 1
        k = max(k, q)
    return trades


class Base(unittest.TestCase):
    def setUp(self):
        self.t = float(T0)
        self.dir = tempfile.TemporaryDirectory(); self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "s.db")
        self.s = self.new()

    def new(self):
        return a.Slow(self.path, clock=lambda: self.t)

    def flat_then(self, *closes, base=1000.0):
        """25 quiet days around `base`, then these closes. Both coins get them. The clock ends 5 seconds into the next day."""
        cs = [candle(i, base, base + 10, base - 10, base + (i % 3) - 1) for i in range(25)]
        for k, v in enumerate(closes):
            o = cs[-1]["close"]; cs.append(candle(25 + k, o, max(o, v) + 5, min(o, v) - 5, v))
        self.t = T0 + len(cs) * DAY + 5
        for s in a.COINS:
            self.s.on_days(s, cs)
        return cs

    def tick(self, price, s=BTC, after=0):
        self.t += after
        return self.s.on_price(s, price, self.t)


class RuleTests(Base):
    def test_it_trades_exactly_as_the_rule_written_out_by_hand(self):
        total = 0
        for seed in (1, 2, 3, 4):
            cs = walk(700, seed); self.s = a.Slow(os.path.join(self.dir.name, f"{seed}.db"), clock=lambda: self.t); got = []
            real = self.s._end
            self.s._end = lambda *x: (real(*x), got.append(self.s.closed[0]))
            for i, c in enumerate(cs):
                self.t = c["epoch"] + 5
                if i:
                    self.s.on_days(BTC, cs[max(0, i - 30):i])
                self.s.on_price(BTC, c["open"], self.t); self.s.decide()
                q = self.s.open.get(BTC)
                for hour, p in ((8, c["low"]), (16, c["high"]), (23, c["close"])):
                    self.t = c["epoch"] + hour * 3600
                    if q and p < q["stop"] and BTC in self.s.open:
                        self.s.on_price(BTC, q["stop"], self.t)              # price passes through the stop on its way down
                    self.s.on_price(BTC, p, self.t)
            want = by_hand(cs); have = [(int(g["opened"] - T0) // DAY, int(g["closed"] - T0) // DAY, g["entry"], g["exit"]) for g in got]
            self.assertEqual([w[:2] for w in want], [h[:2] for h in have], seed)
            for w, h in zip(want, have):
                self.assertAlmostEqual(w[2], h[2], places=6); self.assertAlmostEqual(w[3], h[3], places=6)
            total += len(want)
        self.assertGreater(total, 25)

    def test_the_name_goes_with_the_settings_and_the_history_with_the_name(self):
        # The page quotes HISTORY as this rule's own. Other settings need a new name and a new test on real prices.
        self.assertEqual((a.RULE, a.HIGH, a.LOW, a.RANGE_DAYS, a.STOP, sorted(a.COINS)), ("slow-1", 20, 10, 20, 3.0, [BTC, ETH]))
        self.assertEqual(a.HISTORY["rule"], a.RULE); self.assertIn("2025", a.HISTORY["years"]); self.assertLess(a.HISTORY["years"]["2025"], 0)

    def test_it_buys_a_new_high_once_with_the_stop_three_ranges_away(self):
        cs = self.flat_then(1040)
        self.tick(1041); self.tick(500, ETH); self.assertTrue(self.s.decide())
        q = self.s.open[BTC]; rng = a.read(a.whole_days(cs, self.t))["range"]
        self.assertAlmostEqual(q["entry"] - q["stop"], 3 * rng); self.assertEqual(q["entry"], 1041)
        self.assertFalse(self.s.decide()); self.tick(1200, after=3600); self.s.decide(); self.assertEqual(self.s.open[BTC], q)

    def test_a_quiet_day_does_nothing(self):
        self.flat_then(1000); self.tick(1000); self.tick(1000, ETH); self.s.decide()
        self.assertEqual((self.s.open, self.s.closed), ({}, []))

    def test_it_never_joins_a_rise_that_began_without_it(self):
        self.flat_then(1040, 1060); self.tick(1062); self.tick(1062, ETH); self.s.decide()
        self.assertEqual(self.s.open, {}); self.assertTrue(all(w["resting"] for w in self.s.watch()))

    def test_it_waits_for_the_day_and_for_a_live_price(self):
        self.flat_then(1040); self.assertFalse(self.s.decide())                                            # no price yet
        self.tick(1041); self.tick(1041, ETH); self.t += a.QUIET_S + 1; self.assertFalse(self.s.decide())   # the price is old
        self.s.days[BTC].pop(); self.s.days[ETH].pop(); self.tick(1041); self.tick(1041, ETH); self.assertFalse(self.s.decide())      # yesterday is missing
        self.assertEqual(self.s.open, {})

    def test_late_is_fine_up_to_half_a_day_and_then_missed(self):
        self.flat_then(1040); self.t += a.LATE_S - 60; self.tick(1050); self.s.decide(); self.assertIn(BTC, self.s.open)
        self.t += 120; self.tick(1050, ETH); self.s.decide(); self.assertNotIn(ETH, self.s.open)
        self.t += 60; self.tick(1050, ETH); self.assertFalse(self.s.decide())

    def test_days_with_a_hole_in_them_decide_nothing(self):
        cs = [candle(i, 1000, 1010, 990, 1000 + i) for i in range(30)]; del cs[20]
        self.assertIsNone(a.read(a.whole_days(cs, T0 + 40 * DAY)))
        bad = [dict(cs[0], low=0), dict(cs[1], close="x"), {"epoch": 5}, dict(cs[2], high=1)]
        self.assertEqual(a.whole_days(bad, T0 + 40 * DAY), []); self.assertEqual(a.whole_days([candle(3, 1, 2, 1, 2)], T0 + 3 * DAY + 80000), [])      # a day still running


class AwayTests(Base):
    def bought(self):
        self.cs = self.flat_then(1040); self.tick(1041); self.tick(1041, ETH); self.s.decide(); return dict(self.s.open[BTC])

    def test_the_stop_ends_it_and_the_result_is_after_costs(self):
        q = self.bought(); self.assertFalse(self.tick(q["stop"] + 0.5, after=DAY)); self.assertTrue(self.tick(q["stop"] - 1, after=DAY))
        x = self.s.closed[0]; one = 1 - q["stop"] / q["entry"]
        self.assertEqual(x["why"], "stop"); self.assertAlmostEqual(x["r"], ((q["stop"] - 1) / q["entry"] - 1 - a.SPREAD - a.YEAR * 2 / 365) / one, places=3); self.assertLess(x["r"], -1)
        self.s.decide(); self.assertNotIn(BTC, self.s.open)                                   # not bought back in the same rise

    def test_a_restart_keeps_the_trade_and_its_name(self):
        q = self.bought(); again = self.new(); self.assertEqual(again.open[BTC], q); again.on_days(BTC, self.cs); again.on_price(BTC, 1042, self.t); again.decide(); self.assertEqual(again.open[BTC], q)

    def test_a_stop_reached_while_it_was_away_is_found_in_the_minutes(self):
        q = self.bought(); self.t += 7200; s = self.new()
        m = lambda k, low: {"epoch": q["opened"] // 60 * 60 + 60 * k, "open": 1040, "high": 1041, "low": low, "close": 1040}
        self.assertFalse(s.on_minutes(BTC, [m(-3, 1), m(3, q["stop"] + 1)])); self.assertTrue(s.on_minutes(BTC, [m(5, q["stop"] - 3)])); self.assertEqual(s.closed[0]["exit"], q["stop"])

    def test_or_in_the_days_when_it_was_away_longer(self):
        q = self.bought(); self.cs += [candle(26, 1040, 1045, 1035, 1042), candle(27, 1042, 1045, q["stop"] - 20, 1041)]; self.t = T0 + 28 * DAY + 100; s = self.new()
        self.assertTrue(s.on_days(BTC, self.cs)); self.assertEqual((s.closed[0]["why"], s.closed[0]["exit"]), ("stop", q["stop"]))

    def test_a_low_close_ends_it_even_on_a_day_it_was_away(self):
        q = self.bought(); base = self.cs[-1]["close"]
        self.cs += [candle(26 + k, base - k, base - k + 2, base - k - 4, base - k - 2) for k in range(12)]          # sinks slowly, never as far as the stop
        self.assertGreater(min(c["low"] for c in self.cs[26:]), q["stop"])
        self.t = T0 + 38 * DAY + 30; s = self.new(); s.on_days(BTC, self.cs); s.on_price(BTC, 1027.5, self.t); s.decide()
        self.assertEqual((s.closed[0]["why"], s.closed[0]["exit"]), ("low", 1027.5))


class LineTests(Base):
    """The connection to Deriv's public prices, against a stand-in on this machine."""

    def play(self, seconds=2.0, **kw):
        import websockets
        cs, got, asked = self.cs, [], []

        async def deriv(ws, *_):
            async for raw in ws:
                q = json.loads(raw); asked.append(q)
                if kw.get("error"):
                    await ws.send(json.dumps({"error": {"message": "RateLimit"}, "echo_req": q}))
                elif "ticks" in q:
                    await ws.send(json.dumps({"msg_type": "tick", "tick": {"symbol": q["ticks"], "quote": 1041.5, "epoch": int(self.t)}, "echo_req": q}))
                elif q.get("granularity") == DAY:
                    await ws.send(json.dumps({"msg_type": "candles", "candles": cs, "echo_req": q}))
                else:
                    await ws.send(json.dumps({"msg_type": "candles", "candles": kw.get("minutes", []), "echo_req": q}))

        async def go():
            async with websockets.serve(deriv, "127.0.0.1", 0) as srv:
                task = asyncio.create_task(self.s.run(got.append, f"ws://127.0.0.1:{srv.sockets[0].getsockname()[1]}"))
                await asyncio.sleep(seconds); task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        asyncio.run(go())
        return got, asked

    def test_from_prices_to_the_book(self):
        self.cs = self.flat_then(1040); self.s = self.new(); got, _ = self.play()
        b = got[-1]; self.assertEqual({p["symbol"] for p in b["open"]}, {BTC, ETH}); self.assertTrue(b["live"]); self.assertEqual((b["rule"], b["open"][0]["window"]), (a.RULE, a.WINDOW_S))
        self.assertTrue(b["open"][0]["id"].startswith(a.RULE + "-BTC-")); self.assertEqual(b["open"][0]["stop"], b["open"][0]["stop0"])

    def test_back_after_a_break_it_looks_at_the_minutes_first(self):
        self.cs = self.flat_then(1040); self.tick(1041); self.tick(1041, ETH); self.s.decide(); q = self.s.open[BTC]; self.t += 3600; self.s = self.new()
        got, asked = self.play(minutes=[{"epoch": q["opened"] // 60 * 60 + 600, "open": 1030, "high": 1031, "low": 1, "close": 1029}])
        self.assertEqual(asked[0]["granularity"], 60); self.assertEqual([x["why"] for x in self.s.closed], ["stop", "stop"]); self.assertEqual(len(got[-1]["closed"]), 2)

    def test_when_deriv_refuses_it_says_not_live_and_keeps_going(self):
        self.cs = self.flat_then(1040); self.s = self.new(); got, _ = self.play(seconds=1.0, error=True)
        self.assertTrue(got); self.assertFalse(got[-1]["live"]); self.assertEqual(got[-1]["open"], [])


if __name__ == "__main__":
    unittest.main()
