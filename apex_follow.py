"""APEX trades a member's own cTrader DEMO account.

One APEX (apex_slow.py) keeps a practice book of its own. It hands that book over here: what is open, where the stop is
now, what it closed. This module copies each new trade onto the demo account of every member who switched it on, then
keeps those trades in step: moves the stop, takes half off, closes.

What holds here, whatever else changes:
  * Demo only. Orders go through ctrader_trade.ServerRequest, which refuses real-money accounts for everybody.
  * The server decides the size and the limits: the same review and send a member's own order goes through (at most 1% a
    trade, 2% open, 3% a day, three losses), with the stop on the order itself.
  * An opening order is sent once. The claim is written down before anything is sent, so a restart cannot send it again,
    and a lost answer is looked up at cTrader. A trade that could not be placed in its time is missed. Only an order that
    was never sent, because cTrader could not be reached to check it, is tried again within that time.
  * It only ever touches positions it opened, by their number, and a stop only ever moves towards safety.
  * If APEX or PROTrader stops, each trade keeps its stop and its target at cTrader.

The database lives on the persistent disk (/var/data/apex_follow.db) when it is mounted.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Optional

import apex_slow

HERE = os.path.dirname(os.path.abspath(__file__))
TERMS = "2026-12-24"              # the wording of the box a member ticks (static/apex-follow.js); change both together
PLACES = 25                       # members at once: each trade is a separate order, on a connection of its own
RISKS = ("0.25", "0.5", "1")      # % of the account a trade may lose
FRESH_S = 30                      # a trade APEX opened longer ago than this is missed, not chased, unless APEX gives it longer
AGAIN_S = 60                      # how long until an order that could not be checked is tried again
BUSY = (429, 500, 502, 503, 504)  # answers that say nothing about the order itself
MOVED = 0.3                       # and so is one whose price has moved this much of the way to its stop
ENGINE_S = 40                     # no word from APEX for this long: it is not running
LOOK_S = 20                       # how often a member's open trades are read back from cTrader
STEP_S = 10                       # a stop is not moved more often than this
STEP = 0.08                       # nor by less than this share of the first stop distance
GONE_S = 30                       # a trade missing from APEX's book this long is no longer looked after: close it
SYMBOLS = {"XAU/USD": "frxXAUUSD", "EUR/USD": "frxEURUSD", "GBP/USD": "frxGBPUSD", "USD/JPY": "frxUSDJPY", "BTC/USD": "cryBTCUSD",
           "ETH/USD": "cryETHUSD"}
NAMES = {"XAU/USD": "Gold", "BTC/USD": "Bitcoin", "ETH/USD": "Ether"}
OPEN_STATES = ("sending", "checking", "open", "closing")


def _db_path() -> str:
    want = os.getenv("APEX_FOLLOW_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/apex_follow.db"
    return want or os.path.join(HERE, "apex_follow.db")


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def name(symbol: str) -> str:
    return NAMES.get(symbol, symbol)


def plain(reason: Any) -> str:
    """cTrader's and the server's reasons in the words a beginner uses."""
    t = re.sub(r"\s+", " ", str(reason or "")).strip()
    for has, say in (("smallest size", "The smallest trade in this market is too big for this account."),
                     ("Minimum lot", "The smallest trade in this market is too big for this account."),
                     ("Three losing trades", "Three losing trades today. It starts again tomorrow."),
                     ("3% daily loss", "The account is down 3% today. It starts again tomorrow."),
                     ("Open risk is already", "Enough is already at risk on this account."),
                     ("Set a stop loss on", "One of your own trades has no stop. Give it one and APEX can trade again."),
                     ("There is already a trade", "You already have a trade in this market."),
                     ("not available on your cTrader", "Your broker does not offer this market."),
                     ("far from the chart", "The price had already moved."),
                     ("did not send a live price", "Your broker sent no price for it."),
                     ("could not be reached", "cTrader could not be reached."),
                     ("inside the spread", "Your broker's spread was too wide.")):
        if has in t:
            return say
    return t[:160] or "cTrader did not take the order."


class Follow:
    def __init__(self, broker: Any, path: Optional[str] = None, clock=time.time):
        self.broker, self.path, self.now = broker, path or _db_path(), clock
        self.engine: dict[str, Any] = {"at": 0.0}
        self.missing: dict[str, float] = {}
        self.looked: dict[str, float] = {}
        self.wake: Optional[asyncio.Event] = None
        self.tasks: dict[str, asyncio.Task] = {}
        self._loop: Any = None
        self._lock = threading.Lock()
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS members(uid TEXT PRIMARY KEY, name TEXT NOT NULL, account TEXT NOT NULL, login TEXT NOT NULL, broker TEXT NOT NULL,
                    currency TEXT NOT NULL DEFAULT 'USD', risk TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', terms TEXT NOT NULL,
                    joined REAL NOT NULL, changed REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS signals(id TEXT PRIMARY KEY, symbol TEXT NOT NULL, side TEXT NOT NULL, entry REAL NOT NULL, stop0 REAL NOT NULL, stop REAL NOT NULL,
                    tp REAL, half INTEGER NOT NULL DEFAULT 0, opened REAL NOT NULL, closed REAL, exit REAL, r REAL, state TEXT NOT NULL, setup TEXT NOT NULL DEFAULT '');
                CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, signal TEXT NOT NULL, account TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL,
                    state TEXT NOT NULL, why TEXT NOT NULL DEFAULT '', review TEXT, position TEXT, lots TEXT, entry REAL, stop0 REAL, stop REAL, tp REAL, risk REAL,
                    half INTEGER NOT NULL DEFAULT 0, want TEXT NOT NULL DEFAULT '', acted REAL NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
                    live REAL, px REAL, opened REAL, closed REAL, exit REAL, pnl REAL, r REAL, made REAL NOT NULL, UNIQUE(uid, signal));
                CREATE INDEX IF NOT EXISTS trades_state ON trades(state);
                CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, at REAL NOT NULL, text TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS log_uid ON log(uid, id);
            """)
            if "window" not in {r["name"] for r in db.execute("PRAGMA table_info(signals)")}:
                db.execute(f"ALTER TABLE signals ADD COLUMN window REAL NOT NULL DEFAULT {FRESH_S}")
            # Not sent before the last stop: tried again if APEX gives the trade longer, else missed. Sent, answer unknown: looked up.
            db.execute("UPDATE trades SET state='later', acted=0 WHERE state='sending' AND review IS NULL AND signal IN (SELECT id FROM signals WHERE window>?)", (FRESH_S,))
            db.execute("UPDATE trades SET state='skipped', why='PROTrader restarted before it was sent.' WHERE state='sending' AND review IS NULL")
            db.execute("UPDATE trades SET state='checking' WHERE state='sending'")

    @contextmanager
    def db(self):
        con = sqlite3.connect(self.path, timeout=10)
        con.row_factory = sqlite3.Row
        try:
            con.execute("PRAGMA journal_mode=WAL")
            with con:
                yield con
        finally:
            con.close()

    def rows(self, sql: str, *a) -> list[dict]:
        with self.db() as db:
            return [dict(r) for r in db.execute(sql, a)]

    def row(self, sql: str, *a) -> Optional[dict]:
        return (self.rows(sql, *a) or [None])[0]

    def put(self, tid: int, **kv) -> None:
        with self.db() as db:
            db.execute(f"UPDATE trades SET {', '.join(k + '=?' for k in kv)} WHERE id=?", (*kv.values(), tid))

    def say(self, uid: str, text: str) -> None:
        with self.db() as db:
            db.execute("INSERT INTO log(uid, at, text) VALUES(?,?,?)", (uid, self.now(), text))
            db.execute("DELETE FROM log WHERE uid=? AND id NOT IN (SELECT id FROM log WHERE uid=? ORDER BY id DESC LIMIT 60)", (uid, uid))

    def flag(self, k: str) -> bool:
        return (self.row("SELECT v FROM settings WHERE k=?", k) or {}).get("v") == "1"

    def set_flag(self, k: str, on: bool) -> None:
        with self.db() as db:
            db.execute("INSERT OR REPLACE INTO settings(k, v) VALUES(?,?)", (k, "1" if on else "0"))

    def nudge(self) -> None:
        if self.wake is not None and self._loop is not None:
            self._loop.call_soon_threadsafe(self.wake.set)

    # ── what APEX says ──
    def engine_state(self) -> dict:
        e, on = self.engine, self.now() - self.engine["at"] < ENGINE_S
        return {"on": on, "live": on and bool(e.get("live")), "stopped": bool(e.get("stopped")) and on, "waiting": e.get("waiting", []) if on else [],
                "today": e.get("today", 0), "rule": e.get("rule", ""), "watch": e.get("watch", []), "next": (int(self.now()) // 86400 + 1) * 86400}

    def ingest(self, book: dict) -> bool:
        """Take in APEX's whole book. Returns whether anything changed that members' accounts must follow."""
        if not isinstance(book, dict) or not isinstance(book.get("open"), list) or not isinstance(book.get("closed"), list):
            raise ValueError("That is not APEX's book.")
        now, changed, here = self.now(), False, set()
        waiting = [{"symbol": str(w.get("symbol")), "side": "sell" if w.get("side") == "sell" else "buy", "price": _num(w.get("price"))}
                   for w in book.get("waiting") or [] if isinstance(w, dict) and w.get("symbol") in SYMBOLS][:5]
        with self._lock:
            self.engine = {"at": now, "live": book.get("live") is True, "stopped": str(book.get("stopped") or ""), "waiting": waiting,
                           "today": int(_num(book.get("tradesToday")) or 0),
                           "rule": re.sub(r"[^\w.-]", "", str(book.get("rule") or ""))[:20], "watch": self._watch(book.get("watch"))}
            with self.db() as db:
                known = {r["id"]: r for r in db.execute("SELECT * FROM signals ORDER BY opened DESC LIMIT 400")}
                for p in book["open"][:20]:
                    s = self._signal(p, now)
                    if not s:
                        continue
                    here.add(s["id"])
                    old = known.get(s["id"])
                    if old is None:
                        db.execute("INSERT INTO signals(id, symbol, side, entry, stop0, stop, tp, half, opened, state, setup, window) VALUES(?,?,?,?,?,?,?,?,?,'open',?,?)",
                                   (s["id"], s["symbol"], s["side"], s["entry"], s["stop0"], s["stop"], s["tp"], s["half"], s["opened"], s["setup"], s["window"]))
                        changed = True
                    elif old["state"] == "open" and (old["stop"] != s["stop"] or old["half"] != s["half"]):
                        db.execute("UPDATE signals SET stop=?, half=MAX(half, ?) WHERE id=?", (s["stop"], s["half"], s["id"]))
                        changed = True
                for p in book["closed"][:60]:
                    s, r = self._signal(p, now), _num(p.get("r") if isinstance(p, dict) else None)
                    if not s or r is None:
                        continue
                    here.add(s["id"])
                    old = known.get(s["id"])
                    end = min(now, (_num(p.get("closed")) or now * 1000) / 1000)
                    if old is None:
                        db.execute("INSERT INTO signals(id, symbol, side, entry, stop0, stop, tp, half, opened, closed, exit, r, state, setup) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'closed',?)",
                                   (s["id"], s["symbol"], s["side"], s["entry"], s["stop0"], s["stop"], s["tp"], s["half"], s["opened"], end, _num(p.get("exit")), r, s["setup"]))
                    elif old["state"] != "closed":
                        db.execute("UPDATE signals SET state='closed', closed=?, exit=?, r=? WHERE id=?", (end, _num(p.get("exit")), r, s["id"]))
                        changed = True
                for sid, old in known.items():
                    if old["state"] != "open" or sid in here:
                        self.missing.pop(sid, None)
                        continue
                    if now - self.missing.setdefault(sid, now) >= GONE_S:       # APEX no longer looks after it
                        db.execute("UPDATE signals SET state='gone', closed=? WHERE id=?", (now, sid))
                        self.missing.pop(sid, None)
                        changed = True
        if changed:
            self.nudge()
        return changed

    @staticmethod
    def _watch(rows: Any) -> list[dict]:
        """What APEX is waiting for in each market, for the page: the price now and the two closes that would make it act."""
        out = []
        for w in rows[:6] if isinstance(rows, list) else []:
            if isinstance(w, dict) and w.get("symbol") in SYMBOLS and _num(w.get("high")) and _num(w.get("low")):
                out.append({"symbol": w["symbol"], "price": _num(w.get("price")), "high": _num(w["high"]), "low": _num(w["low"]), "in": w.get("in") is True, "resting": w.get("resting") is True})
        return out

    @staticmethod
    def _signal(p: Any, now: float) -> Optional[dict]:
        if not isinstance(p, dict) or p.get("symbol") not in SYMBOLS or p.get("side") not in ("buy", "sell") or not re.fullmatch(r"[\w.:-]{3,80}", str(p.get("id") or "")):
            return None
        entry, stop0, opened = _num(p.get("entry")), _num(p.get("stop0")), _num(p.get("opened"))
        if not entry or not stop0 or entry <= 0 or stop0 <= 0 or entry == stop0 or (entry > stop0) != (p["side"] == "buy"):
            return None
        return {"id": str(p["id"]), "symbol": p["symbol"], "side": p["side"], "entry": entry, "stop0": stop0, "stop": _num(p.get("stop")) or stop0, "tp": _num(p.get("tp2")),
                "window": max(FRESH_S, min(86400.0, _num(p.get("window")) or FRESH_S)), "half": 1 if p.get("half") else 0, "opened": min(now, opened / 1000) if opened else now, "setup": re.sub(r"[^\w +&/-]", "", str(p.get("setup") or ""))[:60]}

    # ── the work ──
    async def run(self) -> None:
        self._loop, self.wake = asyncio.get_running_loop(), asyncio.Event()
        while True:
            try:
                await asyncio.wait_for(self.wake.wait(), 2.0)
            except (asyncio.TimeoutError, TimeoutError):
                pass
            self.wake.clear()
            try:
                await self.step(wait=False)
            except asyncio.CancelledError:
                for task in self.tasks.values():
                    task.cancel()
                raise
            except Exception as exc:                       # one bad pass must not end the work for everyone
                print(f"[ProTrader] APEX follow: {type(exc).__name__}: {exc}")
                await asyncio.sleep(2)

    async def step(self, wait: bool = True) -> None:
        """One pass: new trades first, then the ones that are open. Each member is a piece of work of its own, so one slow
        account never makes another miss a trade."""
        now = self.now()
        fresh = [] if self.flag("paused") else self.rows("SELECT * FROM signals WHERE state='open' AND opened+window>? ORDER BY opened", now)
        with self.db() as db:                                # its time ran out before cTrader could be reached
            db.execute("UPDATE trades SET state='skipped', closed=? WHERE state='later' AND signal NOT IN (SELECT id FROM signals WHERE state='open' AND opened+window>?)", (now, now))
        busy = {t["uid"] for t in self.rows("SELECT DISTINCT uid FROM trades WHERE state IN ('sending','checking','open','closing')")}
        on = {m["uid"]: m for m in self.rows("SELECT * FROM members WHERE status='on'")} if fresh else {}
        self.tasks = {u: task for u, task in self.tasks.items() if not task.done()}
        for uid in busy | set(on):
            if uid not in self.tasks:
                self.tasks[uid] = asyncio.create_task(self.one(uid, on.get(uid), fresh))
        if wait and self.tasks:
            await asyncio.gather(*self.tasks.values())

    async def one(self, uid: str, member: Optional[dict], fresh: list[dict]) -> None:
        try:
            for s in fresh if member else []:
                await self.open_for(member, s)
            await self.manage(uid)
        except Exception as exc:                           # their next pass starts again from what is written down
            print(f"[ProTrader] APEX follow, one member: {type(exc).__name__}: {exc}")

    async def call(self, uid: str, route: str, account: str, data=None, query=None) -> tuple[int, dict]:
        code, out = await self.broker.server_call(route, {"id": uid}, account, data, query)
        if out.get("reconnect"):
            with self.db() as db:
                hit = db.execute("UPDATE members SET status='paused', note='reconnect', changed=? WHERE uid=? AND status='on'", (self.now(), uid)).rowcount
            if hit:
                self.say(uid, "cTrader needs connecting again. Open trades keep their stop and target there.")
        return code, out

    async def open_for(self, m: dict, s: dict) -> None:
        uid, account, now = m["uid"], m["account"], self.now()
        with self.db() as db:                                # the claim comes first: after this, this trade is never tried again
            cur = db.execute("INSERT OR IGNORE INTO trades(uid, signal, account, symbol, side, state, made) SELECT ?,?,?,?,?,'sending',? WHERE EXISTS(SELECT 1 FROM members WHERE uid=? AND status='on' AND account=?)",
                             (uid, s["id"], account, s["symbol"], s["side"], now, uid, account))
            tid = cur.lastrowid
            if not cur.rowcount:                              # tried before: only one that was never sent may go again
                old = db.execute("SELECT id FROM trades WHERE uid=? AND signal=? AND account=? AND state='later' AND acted<=?", (uid, s["id"], account, now - AGAIN_S)).fetchone()
                if not old or not db.execute("UPDATE trades SET state='sending', why='' WHERE id=? AND state='later'", (old["id"],)).rowcount:
                    return
                tid = old["id"]

        def skip(why: str) -> None:
            self.put(tid, state="skipped", why=plain(why), closed=self.now())

        ref = s["entry"]                                      # a trade with a long time to get in is measured from the price now
        if s["window"] > FRESH_S and now - s["opened"] > FRESH_S:
            ref = next((w["price"] for w in self.engine.get("watch", []) if w["symbol"] == s["symbol"] and w["price"]), ref)
        by = ref - s["entry"]
        order = {"symbol": SYMBOLS[s["symbol"]], "label": s["symbol"], "side": s["side"], "type": "market", "entryRef": repr(ref), "sl": repr(s["stop0"] + by),
                 "tp": repr(s["tp"] + by) if s["tp"] else "", "riskPct": m["risk"], "tf": "15m"}
        code, plan = await self.call(uid, "review", account, order)
        if s["window"] > FRESH_S and (code in BUSY or "did not send a live price" in str(plan.get("error"))):      # nothing was sent: it could not be asked, or was shut
            return self.put(tid, state="later", why=plain(plan.get("error")), acted=self.now())
        if code != 200:
            return skip(plan.get("error"))
        price = _num(plan.get("ask" if s["side"] == "buy" else "bid")) or ref
        if abs(price - ref) > MOVED * abs(s["entry"] - s["stop0"]):
            return skip("The price had already moved.")
        still = self.row("SELECT state FROM signals WHERE id=?", s["id"])
        member = self.row("SELECT status, account FROM members WHERE uid=?", uid)
        if self.now() - s["opened"] > s["window"] or not still or still["state"] != "open":
            return skip("It could not be placed in time.")
        if not member or member["status"] != "on" or member["account"] != account or self.flag("paused"):
            return skip("APEX was paused.")
        self.put(tid, review=plan["review"], risk=_num(plan.get("risk")))      # written down before it is sent
        code, res = await self.call(uid, "send", account, {"review": plan["review"]})
        if code == 200 and res.get("state") == "filled" and res.get("position"):
            return self.opened(tid, uid, s, res)
        if code == 200 and res.get("state") == "rejected":
            return skip(res.get("reason"))
        left = (self.broker.review(plan["review"], uid) or {}).get("state")
        if code != 200 and left in ("reviewed", "refused", "rejected"):
            return skip(res.get("error"))
        self.put(tid, state="checking")                        # sent, answer not clear: looked up, not sent again

    def opened(self, tid: int, uid: str, s: dict, res: dict) -> None:
        entry = _num(res.get("price")) or s["entry"]
        gap = s["stop0"] - s["entry"]
        stop, tp = _num(res.get("sl")), _num(res.get("tp"))
        t = self.row("SELECT * FROM trades WHERE id=?", tid)
        self.put(tid, state="open", position=str(res["position"]), lots=str(res.get("lots") or t["lots"] or ""), entry=entry, stop=stop, stop0=stop or entry + gap,
                 tp=tp or (entry + s["tp"] - s["entry"] if s["tp"] else None), opened=self.now(), acted=0, tries=0)
        self.say(uid, f"{'Bought' if s['side'] == 'buy' else 'Sold'} {name(s['symbol'])}. The stop is on it.")

    async def manage(self, uid: str) -> None:
        trades = self.rows("SELECT * FROM trades WHERE uid=? AND state IN ('checking','open','closing') ORDER BY id", uid)
        if not trades:
            return
        for account in {t["account"] for t in trades}:
            mine = [t for t in trades if t["account"] == account]
            for t in mine:
                if t["state"] == "open":
                    await self.follow(uid, t)
            key, now = f"{uid}/{account}", self.now()
            due = LOOK_S if not any(t["state"] == "checking" for t in mine) else 5
            closing = any(x["state"] == "closing" for x in self.rows("SELECT state FROM trades WHERE uid=? AND account=? AND state='closing'", uid, account))
            if now - self.looked.get(key, 0) >= (2 if closing else due):
                self.looked[key] = now
                await self.look(uid, account)

    async def follow(self, uid: str, t: dict) -> None:
        """Bring one open trade in step with APEX."""
        s, now = self.row("SELECT * FROM signals WHERE id=?", t["signal"]), self.now()
        buy = t["side"] == "buy"
        if t["want"] == "close" or not s or s["state"] != "open":
            if now - t["acted"] < (0 if not t["tries"] else 15 if t["tries"] < 5 else 60):
                return
            self.put(t["id"], acted=now, tries=t["tries"] + 1)
            code, res = await self.call(uid, "close", t["account"], {"position": t["position"], "clientActionId": f"apex-{t['id']}-close-{t['tries']}"})
            if (code == 200 and res.get("state") in ("closed", "checking")) or "no longer has that position" in str(res.get("error")):
                self.put(t["id"], state="closing", exit=_num(res.get("price")))
            elif not t["tries"]:
                self.say(uid, f"{name(t['symbol'])} could not be closed yet: {plain(res.get('reason') or res.get('error'))} APEX keeps trying.")
            return
        halved = False
        if s["half"] and not t["half"]:
            # Half is asked for once. If the answer is lost the rest stays as it is: asking again could close too much.
            self.put(t["id"], half=2, acted=now)
            code, res = await self.call(uid, "close", t["account"], {"position": t["position"], "fraction": 0.5, "clientActionId": f"apex-{t['id']}-half"})
            if code == 200 and res.get("state") == "closed":
                self.put(t["id"], half=1, lots=str(res.get("remainingLots") or t["lots"]))
                self.say(uid, f"{name(t['symbol'])} reached the first target. Half was closed in profit.")
            else:
                self.say(uid, f"{name(t['symbol'])} reached the first target. Half could not be closed, so the whole trade runs on.")
            now, halved = self.now(), True
        want = t["entry"] + (s["stop"] - s["entry"])                              # the same distance from this account's own entry
        first = abs(t["entry"] - t["stop0"]) or 1e-9
        have = t["stop"]
        better = have is None or (want > have if buy else want < have)
        if not better or (have is not None and abs(want - have) < STEP * first):
            return
        if have is not None and not halved and now - t["acted"] < STEP_S:
            return
        self.put(t["id"], acted=now)
        data = {"position": t["position"], "sl": f"{want:.8f}", "clientActionId": f"apex-{t['id']}-sl-{int(now)}"}
        if t["tp"]:
            data["tp"] = f"{t['tp']:.8f}"
        code, res = await self.call(uid, "amend", t["account"], data)
        if code == 200 and res.get("state") == "amended":
            self.put(t["id"], stop=_num(res.get("sl")) or want)
            safe = (want >= t["entry"]) if buy else (want <= t["entry"])
            was = have is not None and ((have >= t["entry"]) if buy else (have <= t["entry"]))
            if safe and not was:
                self.say(uid, f"{name(t['symbol'])}: the stop moved to where you got in.")
        elif "no longer has that position" in str(res.get("error")):
            self.put(t["id"], state="closing")

    async def look(self, uid: str, account: str) -> None:
        """Read the account back: what is still open there, and how the closed ones ended."""
        code, acct = await self.call(uid, "state", account, None, {"day": "1"})
        if code != 200:
            return
        if acct.get("currency"):
            with self.db() as db:
                db.execute("UPDATE members SET currency=? WHERE uid=? AND account=?", (str(acct["currency"])[:6], uid, account))
        there = {str(p.get("id")): p for p in acct.get("positions") or []}
        done: dict[str, float] = {}
        for c in acct.get("closedToday") or []:
            if _num(c.get("pnl")) is not None:
                done[str(c.get("position"))] = done.get(str(c.get("position")), 0.0) + float(c["pnl"])
        older: Optional[dict] = None
        for t in self.rows("SELECT * FROM trades WHERE uid=? AND account=? AND state IN ('checking','open','closing')", uid, account):
            s = self.row("SELECT * FROM signals WHERE id=?", t["signal"])
            if t["state"] == "checking":
                r = self.broker.review(t["review"], uid) or {}
                pos = str(r.get("position") or "")
                if r.get("state") == "filled" and pos in there:
                    p = there[pos]
                    self.opened(t["id"], uid, s, {"position": pos, "price": p.get("entry"), "sl": p.get("sl"), "tp": p.get("tp"), "lots": p.get("lots")})
                elif r.get("state") in ("filled", "filled_closed") and pos:
                    self.put(t["id"], state="closing", position=pos, opened=t["made"])
                    t = dict(t, state="closing", position=pos)
                elif r.get("state") == "filled_closed" or r.get("state") in ("not_filled", "not_found", "rejected", "refused"):
                    self.put(t["id"], state="skipped", why="cTrader did not fill the order.", closed=self.now())
                if t["state"] != "closing":
                    continue
            p = there.get(str(t["position"]))
            if p is not None:
                kv: dict[str, Any] = {"live": _num(p.get("pnl")), "px": _num(p.get("currentPrice")), "lots": str(p.get("lots") or t["lots"] or "")}
                if _num(p.get("sl")) is not None:
                    kv["stop"] = _num(p["sl"])
                else:
                    kv["stop"] = None                          # never without a stop: the next pass puts it back
                if t["state"] == "closing" and self.now() - t["acted"] > 15:
                    kv["state"] = "open"                       # cTrader still has it: close it again
                self.put(t["id"], **kv)
                continue
            pnl = done.get(str(t["position"]))
            if older is None and (pnl is None or (t["opened"] or 0) < self.now() - 20 * 3600):
                code, h = await self.call(uid, "history", account, None, {"days": "14"})
                older = {}
                for d in (h.get("deals") or []) if code == 200 else []:
                    if d.get("kind") == "close" and _num(d.get("pnl")) is not None:
                        older[str(d["position"])] = older.get(str(d["position"]), 0.0) + float(d["pnl"])
                        older[str(d["position"]) + "@"] = max(older.get(str(d["position"]) + "@", 0.0), _num(d.get("time")) or 0.0)
            pnl = (older or {}).get(str(t["position"]), pnl)
            if pnl is None and t["tries"] < 20:
                self.put(t["id"], state="closing", tries=t["tries"] + 1)
                continue
            self.finish(uid, t, s, pnl)

    def finish(self, uid: str, t: dict, s: Optional[dict], pnl: Optional[float]) -> None:
        ours = t["want"] == "close" or not s or s["state"] != "open"
        why = "You closed it with Stop." if t["want"] == "close" else "APEX closed it." if ours else "Closed at cTrader."
        r = round(pnl / t["risk"], 2) if pnl is not None and t["risk"] else None
        self.put(t["id"], state="closed", closed=self.now(), pnl=round(pnl, 2) if pnl is not None else None, r=r, live=None, why=why)
        cur = (self.row("SELECT currency FROM members WHERE uid=?", uid) or {}).get("currency", "USD")
        self.say(uid, f"{name(t['symbol'])} is closed" + (f": {'+' if pnl > 0 else '−' if pnl < 0 else ''}{abs(pnl):,.2f} {cur}." if pnl is not None else "."))

    # ── what a member does ──
    def start(self, user: dict, account: Any, risk: Any, terms: Any) -> None:
        uid, now = str(user["id"]), self.now()
        me = self.row("SELECT * FROM members WHERE uid=?", uid)
        if not self.flag("open") and user.get("role") != "teacher":
            raise ValueError("APEX is not open to members right now.")
        if str(terms) != TERMS:
            raise ValueError("Tick the box first: it says what APEX can and cannot do.")
        if str(risk) not in RISKS:
            raise ValueError("Choose how much a trade may lose.")
        have = self.broker.demo_accounts(uid) if self.broker else {"accounts": [], "connected": False}
        acct = next((a for a in have["accounts"] if str(a["id"]) == str(account)), None)
        if not acct:
            raise ValueError("Choose one of your cTrader demo accounts.")
        if me and me["account"] != str(account) and self.rows("SELECT 1 FROM trades WHERE uid=? AND state IN ('sending','checking','open','closing')", uid):
            raise ValueError("APEX still has a trade open on your other account. Close it first.")
        with self._lock:
            n = self.row("SELECT COUNT(*) AS n FROM members WHERE status!='off' AND uid!=?", uid)["n"]
            if n >= PLACES:
                raise ValueError("All places are taken for now.")
            with self.db() as db:
                db.execute("""INSERT INTO members(uid, name, account, login, broker, risk, status, note, terms, joined, changed) VALUES(?,?,?,?,?,?,'on','',?,?,?)
                    ON CONFLICT(uid) DO UPDATE SET name=excluded.name, account=excluded.account, login=excluded.login, broker=excluded.broker, risk=excluded.risk,
                        status='on', note='', terms=excluded.terms, changed=excluded.changed""",
                           (uid, str(user.get("name") or "")[:60], str(account), str(acct.get("login") or "")[:30], str(acct.get("name") or "cTrader")[:60], str(risk), TERMS, now, now))
        self.say(uid, "APEX is on. It takes its next trade on this account.")
        self.nudge()

    def change(self, user: dict, action: str, body: dict) -> None:
        uid, now = str(user["id"]), self.now()
        me = self.row("SELECT * FROM members WHERE uid=?", uid)
        if not me or me["status"] == "off" and action != "stop":
            raise ValueError("APEX is not on for this account.")
        if action == "pause":
            kv, text = {"status": "paused", "note": ""}, "Paused. No new trades. Open ones are still looked after."
        elif action == "resume":
            have = self.broker.demo_accounts(uid) if self.broker else {"accounts": []}
            if not any(str(a["id"]) == me["account"] for a in have["accounts"]):
                raise ValueError("Connect that cTrader demo account again first.")
            if not self.flag("open") and user.get("role") != "teacher":
                raise ValueError("APEX is not open to members right now.")
            kv, text = {"status": "on", "note": ""}, "APEX is on again."
        elif action == "risk":
            if str(body.get("risk")) not in RISKS:
                raise ValueError("Choose how much a trade may lose.")
            kv, text = {"risk": str(body["risk"])}, f"New trades may lose up to {body['risk']}% of the account."
        elif action == "stop":
            kv, text = {"status": "off", "note": ""}, "APEX is off. It is closing the trades it opened."
            with self.db() as db:
                n = db.execute("UPDATE trades SET want='close', acted=0, tries=0 WHERE uid=? AND state IN ('sending','checking','open')", (uid,)).rowcount
            if not n:
                text = "APEX is off."
        else:
            raise ValueError("Unknown action.")
        with self.db() as db:
            db.execute(f"UPDATE members SET {', '.join(k + '=?' for k in kv)}, changed=? WHERE uid=?", (*kv.values(), now, uid))
        self.say(uid, text)
        self.nudge()

    # ── what the owner does ──
    def admin(self, action: str, body: dict) -> None:
        if action == "open":
            self.set_flag("open", body.get("on") is True)
        elif action == "pause":
            self.set_flag("paused", body.get("on") is True)
        elif action in ("remove", "closeall"):
            who = [str(body.get("uid") or "")] if action == "remove" else [m["uid"] for m in self.rows("SELECT uid FROM members")]
            if action == "closeall":
                self.set_flag("paused", True)
            for uid in who:
                if not self.row("SELECT 1 FROM members WHERE uid=?", uid):
                    raise ValueError("That person is not on the list.")
                with self.db() as db:
                    db.execute("UPDATE trades SET want='close', acted=0, tries=0 WHERE uid=? AND state IN ('sending','checking','open')", (uid,))
                    if action == "remove":
                        db.execute("UPDATE members SET status='off', note='removed', changed=? WHERE uid=?", (self.now(), uid))
                self.say(uid, "PROTrader switched APEX off for this account and is closing its trades." if action == "remove" else "PROTrader is closing all APEX trades.")
        else:
            raise ValueError("Unknown action.")
        self.nudge()

    def record(self) -> dict:
        """APEX's own finished trades in the book members follow, after costs. Nothing left out, but another rule's trades are not its own."""
        rule = self.engine.get("rule") or ("" if self.engine["at"] else apex_slow.RULE)
        rs = self.rows("SELECT symbol, side, r, opened, closed FROM signals WHERE state='closed' AND r IS NOT NULL AND substr(id, 1, ?)=? ORDER BY closed DESC", len(rule), rule)
        n = len(rs)
        return {"n": n, "won": sum(x["r"] > 0 for x in rs), "lost": sum(x["r"] < 0 for x in rs), "avgR": round(sum(x["r"] for x in rs) / n, 3) if n else None,
                "totalR": round(sum(x["r"] for x in rs), 2) if n else None, "since": min((x["opened"] for x in rs), default=None), "last": rs[:12]}

    def me(self, user: Optional[dict]) -> dict:
        owner = bool(user) and user.get("role") == "teacher"
        out: dict[str, Any] = {"signedIn": bool(user), "owner": owner, "open": self.flag("open") or owner, "paused": self.flag("paused"), "engine": self.engine_state(), "record": self.record(),
                               "risks": list(RISKS), "enabled": self.broker is not None, "me": None, "test": apex_slow.HISTORY}
        if not user:
            return out
        uid = str(user["id"])
        out["ctrader"] = self.broker.demo_accounts(uid) if self.broker else {"connected": False, "reconnect": False, "accounts": []}
        out["full"] = self.row("SELECT COUNT(*) AS n FROM members WHERE status!='off' AND uid!=?", uid)["n"] >= PLACES
        m = self.row("SELECT * FROM members WHERE uid=?", uid)
        if not m:
            return out
        ts = self.rows("SELECT * FROM trades WHERE uid=? ORDER BY id DESC LIMIT 200", uid)
        shut = [t for t in ts if t["state"] == "closed"]
        known = [t for t in shut if t["pnl"] is not None]
        sig = {s["id"]: s for s in self.rows("SELECT id, half FROM signals WHERE state='open'")}

        def show(t: dict) -> dict:
            buy = t["side"] == "buy"
            safe = t["stop"] is not None and t["entry"] is not None and (t["stop"] >= t["entry"] if buy else t["stop"] <= t["entry"])
            return {"id": t["id"], "symbol": t["symbol"], "side": t["side"], "state": t["state"], "entry": t["entry"], "stop": t["stop"], "stop0": t["stop0"], "price": t["px"], "target": t["tp"], "lots": t["lots"], "risk": t["risk"],
                    "pnl": t["live"] if t["state"] != "closed" else t["pnl"], "r": t["r"], "half": t["half"] == 1, "safe": safe, "opened": t["opened"] or t["made"], "closed": t["closed"],
                    "why": t["why"], "closing": t["state"] == "closing" or t["want"] == "close" or (t["state"] == "open" and t["signal"] not in sig)}
        out["me"] = {"status": m["status"], "note": m["note"], "account": m["account"], "login": m["login"], "broker": m["broker"], "currency": m["currency"], "risk": m["risk"], "joined": m["joined"],
                     "openTrades": [show(t) for t in ts if t["state"] in OPEN_STATES], "closed": [show(t) for t in shut[:20]],
                     "skipped": [{"symbol": t["symbol"], "side": t["side"], "why": t["why"], "at": t["made"]} for t in ts if t["state"] == "skipped"][:6],
                     "total": {"n": len(shut), "won": sum(t["pnl"] > 0 for t in known), "lost": sum(t["pnl"] < 0 for t in known), "pnl": round(sum(t["pnl"] for t in known), 2)},
                     "log": self.rows("SELECT at, text FROM log WHERE uid=? ORDER BY id DESC LIMIT 12", uid)}
        return out

    def badge(self, uid: str) -> Optional[dict]:
        """For the APEX button in the app: on or off, and how many trades are open."""
        m = self.row("SELECT status FROM members WHERE uid=?", uid)
        if not m or m["status"] == "off":
            return None
        n = self.row("SELECT COUNT(*) AS n FROM trades WHERE uid=? AND state IN ('checking','open','closing')", uid)["n"]
        return {"mode": "AUTOPILOT" if m["status"] == "on" else "SHADOW", "openPositions": n, "ctraderArmed": True}

    def owner_view(self) -> dict:
        ms = []
        for m in self.rows("SELECT * FROM members ORDER BY CASE status WHEN 'on' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, changed DESC"):
            t = self.row("SELECT SUM(state IN ('sending','checking','open','closing')) AS o, SUM(state='closed') AS n, SUM(CASE WHEN state='closed' THEN pnl END) AS pnl, SUM(state='skipped') AS k FROM trades WHERE uid=?", m["uid"])
            ms.append({"uid": m["uid"], "name": m["name"], "status": m["status"], "note": m["note"], "risk": m["risk"], "currency": m["currency"], "joined": m["joined"],
                       "open": t["o"] or 0, "closed": t["n"] or 0, "missed": t["k"] or 0, "pnl": round(t["pnl"], 2) if t["pnl"] is not None else None})
        return {"open": self.flag("open"), "paused": self.flag("paused"), "engine": self.engine_state(), "record": self.record(), "members": ms, "places": PLACES, "enabled": self.broker is not None,
                "signals": [dict(symbol=s["symbol"], side=s["side"], entry=s["entry"], stop=s["stop"], half=bool(s["half"]), opened=s["opened"]) for s in self.rows("SELECT * FROM signals WHERE state='open' ORDER BY opened DESC")]}

    def forget(self, uid: Any) -> int:
        n = 0
        with self.db() as db:
            for table in ("members", "trades", "log"):
                n += db.execute(f"DELETE FROM {table} WHERE uid=?", (str(uid),)).rowcount
        return n


SELF: Optional[Follow] = None


def delete_user_data(uid: Any) -> int:
    """An account is being deleted: everything about that person here goes too."""
    if SELF is not None:
        return SELF.forget(uid)
    if not os.path.exists(_db_path()):
        return 0
    return Follow(None).forget(uid)

