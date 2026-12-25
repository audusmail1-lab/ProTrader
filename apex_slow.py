"""The APEX that members' accounts follow: it trades Bitcoin and Ether slowly.

One decision a day, on the day that has just ended (00:00 UTC):
  buy    when the day closes at its highest close of 20 days, after a time in which it was out
  sell   when a day closes at its lowest close of 10 days
  stop   3 times the 20-day average daily range under the price paid, on the order itself, never moved
Nothing else opens or closes a trade. These are published, decades-old settings and were not tuned.

Why slow: the faster rules lost what they paid in spread, and trades held for months lose what they pay overnight
(claude/apex-earning-search-2026-12-24.md and apex-slow-2026-12-24.md in the project). HISTORY below is what this rule did
on real prices, after costs; the members' page shows it, the losing years included.

This is a practice book: it sends no orders and knows no members. It hands its whole book to apex_follow.Follow.ingest,
which places and manages each trade on every member's own demo account.
"""
from __future__ import annotations

import asyncio
import json
import math
import sqlite3
import time
from typing import Any, Callable, Optional

COINS = {"BTC/USD": "cryBTCUSD", "ETH/USD": "cryETHUSD"}
HIGH, LOW, RANGE_DAYS, STOP = 20, 10, 20, 3.0
SPREAD, YEAR = 0.0006, 0.20       # estimates in its own record: round trip, and overnight a year, as shares of the position
LATE_S = 12 * 3600                # a buy may still go in this long after the day ended (tested: up to 18 hours late changes little)
WINDOW_S = 6 * 3600               # and a member's account may take it this long after APEX did
DAY, KEEP_DAYS, BEAT_S, QUIET_S = 86400, 400, 10, 120
RULE = "slow-1"                   # the name of these settings: the page quotes HISTORY for this name only

# 1% of the account at risk in each trade, both coins, after 0.06% spread and 20% a year overnight. Coinbase daily prices,
# checked again with this file (tests/test_apex_slow.py and the project note). "unseen" years were opened once, last.
HISTORY: dict[str, Any] = {"rule": RULE, "risk": 1, "perYear": 6.8, "worst": 7.5, "trades": 147, "won": 64, "unseenFrom": 2024, "unseen": {"trades": 51, "won": 18},
                           "years": {"2018": 0.0, "2019": 9.8, "2020": 24.2, "2021": 14.5, "2022": -4.7, "2023": 13.9, "2024": 8.7, "2025": -1.7, "2026": -0.3}}


def whole_days(candles: list[dict], now: float) -> list[dict]:
    """Finished days only, oldest first."""
    out = {}
    for c in candles:
        try:
            e = int(c["epoch"])
            row = {"epoch": e, "o": float(c["open"]), "h": float(c["high"]), "l": float(c["low"]), "c": float(c["close"])}
        except (KeyError, TypeError, ValueError):
            continue
        if e % DAY == 0 and e + DAY <= now and 0 < row["l"] <= min(row["o"], row["c"]) and row["h"] >= max(row["o"], row["c"]) and math.isfinite(row["h"]):
            out[e] = row
    return [out[e] for e in sorted(out)]


def read(days: list[dict]) -> Optional[dict]:
    """What the last finished day says. None until there are enough days in a row."""
    if len(days) < HIGH + 2 or any(b["epoch"] - a["epoch"] != DAY for a, b in zip(days[-HIGH - 2:], days[-HIGH - 1:])):
        return None
    c = [d["c"] for d in days]
    rising = was = False
    for i in range(HIGH - 1, len(c)):
        was = rising
        if c[i] >= max(c[i - HIGH + 1:i + 1]):
            rising = True
        elif c[i] <= min(c[i - LOW + 1:i + 1]):
            rising = False
    rng = sum(max(d["h"], p["c"]) - min(d["l"], p["c"]) for p, d in zip(days[-RANGE_DAYS - 1:-1], days[-RANGE_DAYS:])) / RANGE_DAYS
    return {"day": days[-1]["epoch"], "close": c[-1], "range": rng, "rising": rising, "buy": rising and not was,
            # the close of the day now running has to be beyond these
            "high": max(c[-HIGH + 1:]), "low": min(c[-LOW + 1:])}


class Slow:
    def __init__(self, path: str, clock: Callable[[], float] = time.time):
        self.path, self.now, self._saved = path, clock, 0.0
        self.days: dict[str, list[dict]] = {s: [] for s in COINS}
        self.price: dict[str, tuple[float, float]] = {}
        with self._db() as db:
            db.execute("CREATE TABLE IF NOT EXISTS slow(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
            row = db.execute("SELECT v FROM slow WHERE k='book'").fetchone()
        kept = json.loads(row[0]) if row else {}
        self.open: dict[str, dict] = kept.get("open", {})
        self.closed: list[dict] = kept.get("closed", [])
        self.acted: dict[str, int] = kept.get("acted", {})          # the last day each coin was decided on
        self.seen: dict[str, float] = kept.get("seen", {})          # up to when each open trade's stop has been watched

    def _db(self) -> sqlite3.Connection:
        return sqlite3.connect(self.path, timeout=10, isolation_level=None)

    def _save(self) -> None:
        db, self._saved = self._db(), self.now()
        try:
            db.execute("INSERT OR REPLACE INTO slow(k, v) VALUES('book', ?)",
                       (json.dumps({"open": self.open, "closed": self.closed[:60], "acted": self.acted, "seen": self.seen}),))
        finally:
            db.close()

    # ── what comes in ──
    def on_days(self, symbol: str, candles: list[dict]) -> bool:
        """Finished days. Returns whether one of them shows that an open trade had reached its stop while nobody watched."""
        got = {d["epoch"]: d for d in self.days[symbol]}
        got.update({d["epoch"]: d for d in whole_days(candles, self.now())})
        self.days[symbol] = [got[e] for e in sorted(got)][-KEEP_DAYS:]
        q = self.open.get(symbol)
        for d in self.days[symbol] if q else []:
            if d["epoch"] >= q["opened"] and d["epoch"] >= self.seen.get(symbol, 0.0) and d["l"] <= q["stop"]:
                self._end(symbol, min(q["stop"], d["o"]), d["epoch"], "stop")
                return True
        return False

    def on_price(self, symbol: str, price: Any, at: Any) -> bool:
        """A live price. Returns whether it ended a trade."""
        try:
            p, t = float(price), float(at)
        except (TypeError, ValueError):
            return False
        if not (math.isfinite(p) and p > 0) or t > self.now() + 60:
            return False
        if t >= self.price.get(symbol, (0.0, 0.0))[1]:
            self.price[symbol] = (p, t)
        q = self.open.get(symbol)
        if not q or t < q["opened"]:
            return False
        if p <= q["stop"]:
            self._end(symbol, p, t, "stop")
            return True
        self.seen[symbol] = max(self.seen.get(symbol, 0.0), t)
        if self.now() - self._saved > 300:
            self._save()
        return False

    def on_minutes(self, symbol: str, candles: list[dict]) -> bool:
        """The minutes APEX was away: did price reach the stop in them? Only whole minutes after the trade opened count."""
        q = self.open.get(symbol)
        if not q:
            return False
        for c in sorted(candles, key=lambda x: int(x["epoch"])):
            t = int(c["epoch"])
            if t < q["opened"] or t < self.seen.get(symbol, 0.0) - 60:
                continue
            if float(c["low"]) <= q["stop"]:
                self._end(symbol, min(q["stop"], float(c["open"])), t, "stop")
                return True
        return False

    # ── the one decision a day ──
    def decide(self) -> bool:
        """Act on the day that just ended, once. Returns whether the book changed."""
        now, changed = self.now(), False
        for s in COINS:
            r, px = read(self.days[s]), self.price.get(s)
            if not r or r["day"] + DAY != int(now // DAY) * DAY or self.acted.get(s) == r["day"]:
                continue                                         # yesterday's candle is not here yet, or it is already done
            if not px or now - px[1] > QUIET_S:
                continue                                         # no live price: wait for one
            q = self.open.get(s)
            if q:
                if not r["rising"]:                              # a low close, also one from a day it was away
                    self._end(s, px[0], now, "low")
            elif r["buy"] and now - (r["day"] + DAY) <= LATE_S and STOP * r["range"] < 0.6 * px[0]:
                gap = STOP * r["range"]
                self.open[s] = {"id": f"{RULE}-{s[:3]}-{r['day'] + DAY}", "entry": px[0], "stop": px[0] - gap, "opened": now}
                self.seen[s] = now
            self.acted[s] = r["day"]
            changed = True
        if changed:
            self._save()
        return changed

    def _end(self, s: str, price: float, at: float, why: str) -> None:
        q = self.open.pop(s)
        self.seen.pop(s, None)
        self.closed.insert(0, {**q, "symbol": s, "exit": price, "closed": at, "why": why, "r": self.worth(q, price, at)})
        self._save()

    @staticmethod
    def worth(q: dict, price: float, at: float) -> float:
        """In R, after the spread and the nights."""
        net = price / q["entry"] - 1 - SPREAD - YEAR * max(0.0, at - q["opened"]) / DAY / 365
        return round(net / (1 - q["stop"] / q["entry"]), 3)

    # ── what goes out ──
    def live(self) -> bool:
        now = self.now()
        return all(s in self.price and now - self.price[s][1] <= QUIET_S for s in COINS) and all(self._current(s) for s in COINS)

    def _current(self, s: str) -> bool:
        """Its days reach to yesterday (or to the day before, in the first half hour, while the new candle is on its way)."""
        d = self.days[s]
        return bool(d) and self.now() - (d[-1]["epoch"] + DAY) < DAY + 1800

    def watch(self) -> list[dict]:
        out = []
        for s in COINS:
            r, px, q = read(self.days[s]), self.price.get(s), self.open.get(s)
            if r:
                out.append({"symbol": s, "price": px[0] if px else None, "high": r["high"], "low": r["low"], "in": bool(q),
                            "resting": not q and r["rising"]})   # a rise it is not in: it waits for the next one
        return out

    def book(self) -> dict:
        row = lambda s, q: {"id": q["id"], "symbol": s, "side": "buy", "entry": q["entry"], "stop0": q["stop"], "stop": q["stop"], "opened": q["opened"] * 1000,
                            "window": WINDOW_S, "setup": "20-day high"}
        return {"live": self.live(), "stopped": "", "waiting": [], "tradesToday": 0, "rule": RULE, "watch": self.watch(),
                "open": [row(s, q) for s, q in self.open.items()],
                "closed": [{**row(q["symbol"], q), "exit": q["exit"], "r": q["r"], "closed": q["closed"] * 1000} for q in self.closed[:40]]}

    # ── Deriv's public prices ──
    async def run(self, send: Callable[[dict], Any], url: str) -> None:
        """Keeps one connection open, and hands the book over whenever it changes and every BEAT_S seconds."""
        wait = 2
        while True:
            try:
                async for _ in self._connected(send, url):
                    wait = 2
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                print(f"[ProTrader] APEX prices: {type(exc).__name__}: {exc}")
            await self._hand(send)
            await asyncio.sleep(wait)
            wait = min(60, wait * 2)

    async def _hand(self, send) -> None:
        try:
            await asyncio.to_thread(send, self.book())
        except Exception as exc:
            print(f"[ProTrader] APEX book: {type(exc).__name__}: {exc}")

    async def _connected(self, send, url: str):
        import websockets
        async with websockets.connect(url, max_size=2 ** 22, open_timeout=15, ping_interval=20) as ws:
            by = {v: k for k, v in COINS.items()}
            asked = 0.0

            async def ask(**kw):
                await ws.send(json.dumps(kw))

            for s, d in COINS.items():
                q = self.open.get(s)
                if q:                                            # the minutes it was away first, so a stop that was hit is not missed
                    back = int((self.now() - max(q["opened"], self.seen.get(s, 0.0))) / 60) + 5
                    await ask(ticks_history=d, end="latest", count=min(5000, back), style="candles", granularity=60)
                await ask(ticks_history=d, end="latest", count=KEEP_DAYS, style="candles", granularity=DAY)
                await ask(ticks=d, subscribe=1)
            asked = beat = pinged = self.now()
            while True:
                changed = False
                try:
                    m = json.loads(await asyncio.wait_for(ws.recv(), 5))
                except (asyncio.TimeoutError, TimeoutError):
                    m = {}
                e, kind = m.get("echo_req") or {}, m.get("msg_type")
                if m.get("error"):
                    raise RuntimeError(str(m["error"].get("message") or "Deriv refused a request")[:160])
                if kind == "tick":
                    t = m.get("tick") or {}
                    if t.get("symbol") in by:
                        changed = self.on_price(by[t["symbol"]], t.get("quote"), t.get("epoch"))
                elif kind == "candles" and e.get("ticks_history") in by:
                    s = by[e["ticks_history"]]
                    if e.get("granularity") == DAY:
                        changed = self.on_days(s, m.get("candles") or [])
                    else:
                        changed = self.on_minutes(s, m.get("candles") or [])
                now = self.now()
                if now - pinged >= 25:                               # Deriv hangs up on a client it has not heard from for two minutes
                    pinged = now
                    await ask(ping=1)
                # a new day has ended: ask for its candle until it is here
                if now - asked >= (15 if any(not self.days[s] or self.days[s][-1]["epoch"] + 2 * DAY <= now for s in COINS) else 3600):
                    asked = now
                    for d in COINS.values():
                        await ask(ticks_history=d, end="latest", count=30, style="candles", granularity=DAY)
                if all(self.days.values()) and all(now - self.price.get(s, (0, 0))[1] > 300 for s in COINS):
                    raise RuntimeError("no prices for five minutes")
                changed = await asyncio.to_thread(self.decide) or changed
                if changed or now - beat >= BEAT_S:
                    beat = now
                    await self._hand(send)
                    yield changed
