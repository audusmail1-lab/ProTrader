"""The trading day: a trader's own limits, morning routine, day records and reviews.

Nothing here can place, change or close an order. The one thing it can do to trading is
answer `gate()`: before a cTrader *ticket* order is checked or sent, the server asks whether
the trader's OWN limits (trades a day, trading hours, a tighter daily loss, a daily profit to
lock in) are already used up. The house limits (1% a trade, 2% open, 3% a day, three losing
trades) live in ctrader_trade.py and are untouched. Quick Execution in Direct mode never
calls the gate: the owner asked for nothing to stand in front of it.

Every limit is off until the trader sets it. Tightening a limit counts at once; loosening one
waits until the next day, because a limit you can lift in the heat of the moment is not a
limit. A change made by mistake can be undone for ten minutes, unless a limit has already
been reached today.

The database lives on the persistent disk (/var/data/day.db) when it is mounted.
"""
from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

HERE = os.path.dirname(os.path.abspath(__file__))
UNDO_S = 600                 # a mistaken change can be undone for this long
MAX_DAYS_PER_USER = 4000
DAYS_RETURNED = 400
WRITES_PER_MINUTE = 60
HOUSE_LOSS_PCT = 3.0         # a trader's own daily loss can only be tighter than the house limit
ACTIONS = ("warn", "reason", "lock")
ROUTINE_KINDS = ("news", "playbook", "htf", "focus", "own")
NO_TRADE = ("No setup came", "Conditions were poor", "Away from the screen", "Chose to rest")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ACCT = re.compile(r"^(me|paper|mt5|ctrader:[A-Za-z0-9._-]{1,40}|import:[a-z0-9_-]{1,48})$")
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
OFF = {"maxTrades": None, "lossPct": None, "profitPct": None,
       "hours": {"on": False, "from": "08:00", "to": "17:00", "days": [1, 2, 3, 4, 5]}, "action": "lock"}
ROUTINE = [
    {"id": "news", "kind": "news", "text": "Check today's news"},
    {"id": "playbook", "kind": "playbook", "text": "Read your playbook"},
    {"id": "htf", "kind": "htf", "text": "Look at a higher timeframe (1H or above)"},
    {"id": "focus", "kind": "focus", "text": "Write today's focus"},
]
_lock = threading.Lock()
_writes: dict[str, list[float]] = {}


def _db_path() -> str:
    want = os.getenv("DAY_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/day.db"
    return want or os.path.join(HERE, "day.db")


@contextmanager
def _db():
    con = sqlite3.connect(_db_path(), timeout=10)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript("""
            CREATE TABLE IF NOT EXISTS day_prefs(uid TEXT PRIMARY KEY, body TEXT NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS day_records(
                uid TEXT NOT NULL, acct TEXT NOT NULL, date TEXT NOT NULL, body TEXT NOT NULL,
                updated REAL NOT NULL, PRIMARY KEY(uid, acct, date));
            CREATE INDEX IF NOT EXISTS day_records_uid ON day_records(uid, date DESC);
        """)
        yield con
        con.commit()
    finally:
        con.close()


# ── pure rules (mirrored in static/day-v1.js; both run tests/fixtures/day_limits.json) ──

def zone(name: Any) -> ZoneInfo | timezone:
    try:
        return ZoneInfo(str(name)) if name and re.fullmatch(r"[A-Za-z0-9_+/-]{1,64}", str(name)) else timezone.utc
    except Exception:
        return timezone.utc


def day_key(ts: float, tz: Any) -> str:
    return datetime.fromtimestamp(ts, zone(tz)).strftime("%Y-%m-%d")


def next_day(key: str) -> str:
    return (datetime.strptime(key, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def clean_limits(raw: Any) -> dict:
    r = raw if isinstance(raw, dict) else {}
    out = json.loads(json.dumps(OFF))
    n = _num(r.get("maxTrades"))
    if n is not None and 1 <= n <= 50 and n == int(n):
        out["maxTrades"] = int(n)
    n = _num(r.get("lossPct"))
    if n is not None and 0.1 <= n <= HOUSE_LOSS_PCT:
        out["lossPct"] = round(n, 2)
    n = _num(r.get("profitPct"))
    if n is not None and 0.1 <= n <= 100:
        out["profitPct"] = round(n, 2)
    h = r.get("hours") if isinstance(r.get("hours"), dict) else {}
    frm, to = str(h.get("from") or ""), str(h.get("to") or "")
    if HHMM.match(frm) and HHMM.match(to) and frm != to:
        out["hours"]["from"], out["hours"]["to"] = frm, to
        out["hours"]["on"] = h.get("on") is True
    days = h.get("days")
    if isinstance(days, list):
        d = sorted({int(x) for x in days if isinstance(x, (int, float)) and not isinstance(x, bool) and 1 <= int(x) <= 7})
        if d:
            out["hours"]["days"] = d
    if r.get("action") in ACTIONS:
        out["action"] = r["action"]
    return out


def any_limit(lim: dict) -> bool:
    return bool(lim["maxTrades"] or lim["lossPct"] or lim["profitPct"] or lim["hours"]["on"])


def _mins(hhmm: str) -> int:
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def in_hours(h: dict, ts: float, tz: Any) -> bool:
    """Inside the trader's hours. A window that passes midnight belongs to the day it starts on."""
    if not h.get("on"):
        return True
    d = datetime.fromtimestamp(ts, zone(tz))
    m, a, b, wd = d.hour * 60 + d.minute, _mins(h["from"]), _mins(h["to"]), d.isoweekday()
    if a < b:
        return wd in h["days"] and a <= m < b
    prev = 7 if wd == 1 else wd - 1
    return (wd in h["days"] and m >= a) or (prev in h["days"] and m < b)


def _slots(h: dict) -> set:
    if not h["on"]:
        return set(range(7 * 1440))
    a, b, out = _mins(h["from"]), _mins(h["to"]), set()
    for d in h["days"]:
        base = (d - 1) * 1440
        span = range(a, b) if a < b else range(a, b + 1440)
        out.update((base + m) % 10080 for m in span)
    return out


def looser(field: str, old: dict, new: dict) -> bool:
    """Would `new` allow something `old` did not?"""
    if field == "hours":
        if not old["hours"]["on"]:
            return False
        return bool(_slots(new["hours"]) - _slots(old["hours"]))
    if field == "action":
        return any_limit(old) and ACTIONS.index(new["action"]) < ACTIONS.index(old["action"])
    a, b = old[field], new[field]
    return a is not None and (b is None or b > a)


FIELDS = ("maxTrades", "lossPct", "profitPct", "hours", "action")


def change_limits(prefs: dict, wanted: Any, now: float, tz: Any, reached: bool) -> dict:
    """Apply what tightens now; hold what loosens until tomorrow. Returns the new prefs."""
    new, old = clean_limits(wanted), clean_limits(prefs.get("limits"))
    prev = prefs.get("prev") if isinstance(prefs.get("prev"), dict) else None
    undo = bool(prev and not reached and now - float(prev.get("at") or 0) <= UNDO_S)
    base = clean_limits(prev["limits"]) if undo else None
    eff, held = json.loads(json.dumps(old)), []
    for f in FIELDS:
        if looser(f, old, new) and not (base is not None and not looser(f, base, new)):
            held.append(f)
        else:
            eff[f] = new[f]
    out = dict(prefs)
    if eff != old:
        # keep the settings from before this burst of changes, so one mistake can be undone
        out["prev"] = {"limits": base if undo else old, "at": float(prev["at"]) if undo else now}
    out["limits"] = eff
    out["pending"] = {"from": next_day(day_key(now, tz)), "limits": new} if held else None
    out["held"] = held
    return out


def settle(prefs: dict, now: float, tz: Any) -> dict:
    """Bring yesterday's held changes in once their day has come."""
    p = prefs.get("pending")
    if isinstance(p, dict) and DATE.match(str(p.get("from") or "")) and p["from"] <= day_key(now, tz):
        out = dict(prefs)
        out["limits"], out["pending"], out["held"] = clean_limits(p.get("limits")), None, []
        return out
    return prefs


def reached_limits(lim: dict, facts: dict, now: float, tz: Any) -> list[dict]:
    """Which of the trader's own limits a NEW trade would break right now."""
    out = []
    n, mx = int(facts.get("trades") or 0), lim["maxTrades"]
    seen = facts.get("hits") or ()              # a loss or profit limit touched earlier today stays reached
    if mx and n >= mx:
        out.append({"id": "trades", "text": f"You have taken {n} of {mx} trades today."})
    start, net = _num(facts.get("start")), _num(facts.get("net")) or 0.0
    known = bool(start and start > 0)
    if lim["lossPct"] and ("loss" in seen or (known and net <= -(start * lim["lossPct"] / 100) + 0.005)):
        out.append({"id": "loss", "text": f"Your daily loss limit ({lim['lossPct']:g}%) is reached."})
    realized = _num(facts.get("realized"))
    done = net if realized is None else realized
    if lim["profitPct"] and ("profit" in seen or (known and done >= start * lim["profitPct"] / 100 - 0.005)):
        out.append({"id": "profit", "text": f"Your daily target ({lim['profitPct']:g}%) is reached. Lock it in."})
    if not in_hours(lim["hours"], now, tz):
        out.append({"id": "hours", "text": f"Your trading hours are {lim['hours']['from']}–{lim['hours']['to']}."})
    return out


# ── stored shapes ──

def clean_routine(raw: Any) -> list[dict]:
    out, seen = [], set()
    for x in (raw if isinstance(raw, list) else [])[:6]:
        if not isinstance(x, dict):
            continue
        text, rid, kind = str(x.get("text") or "").strip()[:80], str(x.get("id") or ""), x.get("kind")
        if not text or not SAFE_ID.fullmatch(rid) or rid in seen or kind not in ROUTINE_KINDS:
            continue
        seen.add(rid)
        out.append({"id": rid, "kind": kind, "text": text})
    return out


def clean_record(old: dict, patch: Any) -> dict:
    """Merge one change into a day. Times are milliseconds; unknown keys are dropped."""
    p, out = patch if isinstance(patch, dict) else {}, dict(old)

    def ms(v):
        n = _num(v)
        return int(n) if n is not None and 1.5e12 < n < 4.1e12 else None

    if isinstance(p.get("done"), dict):
        done = dict(out.get("done") or {})
        for k, v in list(p["done"].items())[:12]:
            if isinstance(k, str) and SAFE_ID.fullmatch(k):
                t = ms(v)
                if t:
                    done.setdefault(k, t)          # the first time counts
                elif v is None:
                    done.pop(k, None)              # un-ticking a step the trader ticks by hand
        out["done"] = dict(list(done.items())[:12])
    for k in ("start", "end"):
        if k in p:
            if p[k] is None:
                out.pop(k, None)
            elif ms(p[k]):
                out[k] = ms(p[k])
    if "auto" in p:
        out["auto"] = p["auto"] is True
    if "focus" in p:
        t = str(p.get("focus") or "").strip()[:200]
        if t:
            out["focus"] = t
        else:
            out.pop("focus", None)
    if "markets" in p and isinstance(p["markets"], list):
        out["markets"] = [str(m)[:24] for m in p["markets"][:3] if isinstance(m, str) and re.fullmatch(r"[A-Za-z0-9_]{2,24}", m)]
    if p.get("noTrade") in NO_TRADE:
        out["noTrade"] = p["noTrade"]
    elif "noTrade" in p and p["noTrade"] is None:
        out.pop("noTrade", None)
    if p.get("hit") in ("loss", "profit"):          # touched once: reached for the rest of the day
        hits = dict(out.get("hits") or {})
        hits.setdefault(p["hit"], int(time.time() * 1000))
        out["hits"] = hits
    if isinstance(p.get("override"), dict):
        o = p["override"]
        row = {"t": ms(o.get("t")) or int(time.time() * 1000),
               "ids": [i for i in (o.get("ids") or []) if i in ("trades", "loss", "profit", "hours")][:4],
               "why": str(o.get("why") or "").strip()[:200], "via": "direct" if o.get("via") == "direct" else "ticket"}
        out["overrides"] = ((out.get("overrides") or []) + [row])[-50:]
    if isinstance(p.get("sum"), dict):              # the finished day, as the app counted it
        s = p["sum"]
        keep = {}
        for k in ("trades", "answered", "breaks"):
            n = _num(s.get(k))
            if n is not None and 0 <= n <= 1000:
                keep[k] = int(n)
        n = _num(s.get("netC"))
        if n is not None and abs(n) < 1e12:
            keep["netC"] = int(n)
        out["sum"] = keep
    return out


def clean_prefs(old: dict, body: dict) -> dict:
    out = dict(old)
    if "routine" in body:
        out["routine"] = clean_routine(body["routine"]) or [dict(x) for x in ROUTINE]
    if "active" in body:
        a = body["active"]
        out["active"] = a if isinstance(a, str) and SAFE_ID.fullmatch(a) else None
    for k in ("prompt", "bar", "talk"):
        if k in body:
            out[k] = body[k] is not False
    if "feel" in body:                           # noting feelings is something a trader switches on
        out["feel"] = body["feel"] is True
    return out


def load_prefs(db, uid: str) -> dict:
    row = db.execute("SELECT body FROM day_prefs WHERE uid=?", (uid,)).fetchone()
    p = json.loads(row["body"]) if row else {}
    p["limits"] = clean_limits(p.get("limits"))
    p.setdefault("routine", [dict(x) for x in ROUTINE])
    return p


def save_prefs(db, uid: str, p: dict) -> None:
    db.execute("INSERT OR REPLACE INTO day_prefs(uid, body, updated) VALUES(?,?,?)",
               (uid, json.dumps(p, separators=(",", ":")), time.time()))


def public_prefs(p: dict) -> dict:
    prev = p.get("prev") if isinstance(p.get("prev"), dict) else None
    return {"limits": p["limits"], "pending": p.get("pending"), "held": p.get("held") or [],
            "prev": {"limits": clean_limits(prev.get("limits")), "at": int(float(prev["at"]) * 1000)}
                    if prev and time.time() - float(prev["at"]) <= UNDO_S else None,
            "routine": p["routine"], "active": p.get("active"), "prompt": p.get("prompt", True), "bar": p.get("bar", True),
            "talk": p.get("talk", True), "feel": p.get("feel") is True}


def gate(uid: str, account: str, facts: dict, reason: str = "") -> Optional[dict]:
    """The trader's own limits, for one new cTrader ticket order.

    None = nothing to say. {"block": True, "message": …} stops the order;
    {"block": False, "ids": …} lets it through as a recorded break of their own rule.
    A storage problem never stops a trade: the house limits still apply in full.
    """
    try:
        now = time.time()
        with _db() as db:
            p = load_prefs(db, uid)
            tz = p.get("tz") or "UTC"
            p = settle(p, now, tz)
            lim = p["limits"]
            if not any_limit(lim):
                return None
            midnight = datetime.fromtimestamp(now, zone(tz)).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000
            f = dict(facts)
            f["trades"] = sum(1 for t in facts.get("opened") or [] if t and t >= midnight)
            acct, today = "ctrader:" + str(account), day_key(now, tz)
            row = db.execute("SELECT body FROM day_records WHERE uid=? AND acct=? AND date=?", (uid, acct, today)).fetchone()
            f["hits"] = list((json.loads(row["body"]) if row else {}).get("hits") or {})
            hits = reached_limits(lim, f, now, tz)
            for h in hits:
                if h["id"] in ("loss", "profit") and h["id"] not in f["hits"]:
                    _merge(db, uid, acct, today, {"hit": h["id"]})
            if not hits:
                return None
            ids, text = [h["id"] for h in hits], " ".join(h["text"] for h in hits)
            why = str(reason or "").strip()[:200]
            if lim["action"] == "lock":
                tail = " Your lock holds until tomorrow." if set(ids) - {"hours"} else " New trades open again in your hours."
                return {"block": True, "ids": ids, "message": f"My limits: {text}{tail} You can still close and protect trades."}
            if lim["action"] == "reason" and len(why) < 3:
                return {"block": True, "ids": ids, "message": f"My limits: {text} Write why you are taking this trade first."}
            return {"block": False, "ids": ids, "why": why}
    except Exception:
        return None


def note_override(uid: str, account: str, hit: dict) -> None:
    """Record that a cTrader ticket order went through past the trader's own limit."""
    try:
        now = time.time()
        with _db() as db:
            tz = load_prefs(db, uid).get("tz") or "UTC"
            _merge(db, uid, "ctrader:" + str(account), day_key(now, tz),
                   {"override": {"t": now * 1000, "ids": hit.get("ids"), "why": hit.get("why"), "via": "ticket"}})
    except Exception:
        pass


def _merge(db, uid: str, acct: str, date: str, patch: dict) -> dict:
    row = db.execute("SELECT body FROM day_records WHERE uid=? AND acct=? AND date=?", (uid, acct, date)).fetchone()
    rec = clean_record(json.loads(row["body"]) if row else {}, patch)
    if not row and db.execute("SELECT COUNT(*) FROM day_records WHERE uid=?", (uid,)).fetchone()[0] >= MAX_DAYS_PER_USER:
        raise ValueError("Too many days.")
    db.execute("INSERT OR REPLACE INTO day_records(uid, acct, date, body, updated) VALUES(?,?,?,?,?)",
               (uid, acct, date, json.dumps(rec, separators=(",", ":")), time.time()))
    return rec


def _limited(uid: str) -> bool:
    now = time.time()
    with _lock:
        q = [t for t in _writes.get(uid, []) if now - t < 60]
        if len(q) >= WRITES_PER_MINUTE:
            _writes[uid] = q
            return True
        q.append(now)
        _writes[uid] = q
        if len(_writes) > 5000:
            _writes.clear()
    return False


def export_user_data(user_id) -> dict:
    uid = str(user_id)
    with _db() as db:
        rows = db.execute("SELECT acct, date, body FROM day_records WHERE uid=? ORDER BY date", (uid,)).fetchall()
        row = db.execute("SELECT body FROM day_prefs WHERE uid=?", (uid,)).fetchone()
    return {"prefs": json.loads(row["body"]) if row else {},
            "days": [{"account": r["acct"], "date": r["date"], **json.loads(r["body"])} for r in rows]}


def delete_user_data(user_id) -> int:
    uid = str(user_id)
    with _db() as db:
        n = db.execute("DELETE FROM day_records WHERE uid=?", (uid,)).rowcount
        n += db.execute("DELETE FROM day_prefs WHERE uid=?", (uid,)).rowcount
    return n


def mount(app: FastAPI, accounts_mod, ctrader_mod=None) -> APIRouter:
    r = APIRouter(prefix="/api/day")
    no_store = {"Cache-Control": "no-store"}

    def who(request: Request):
        try:
            u = accounts_mod.user_from_request(request)
        except Exception:
            u = None
        if not u:
            return None, JSONResponse({"error": "Sign in to keep your trading day on the server."}, status_code=401)
        return str(u["id"]), None

    async def write(request: Request):
        fn = getattr(accounts_mod, "_same_origin", None)
        if fn and request.headers.get("origin"):
            fn(request)
        uid, bad = who(request)
        if bad:
            return None, None, bad
        if _limited(uid):
            return None, None, JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            body = None
        if not isinstance(body, dict):
            return None, None, JSONResponse({"error": "Send JSON."}, status_code=400)
        return uid, body, None

    @r.get("/state", include_in_schema=False)
    def state(request: Request, tz: str = ""):
        uid, bad = who(request)
        if bad:
            return bad
        now = time.time()
        with _db() as db:
            p = load_prefs(db, uid)
            # the first device to open the app sets the day's clock; later ones follow it
            known = p.get("tz")
            if tz and str(zone(tz)) != "UTC" and not known:
                p["tz"] = tz
                save_prefs(db, uid, p)
            use = p.get("tz") or tz or "UTC"
            q = settle(p, now, use)
            if q is not p:
                save_prefs(db, uid, q)
            rows = db.execute("SELECT acct, date, body FROM day_records WHERE uid=? ORDER BY date DESC LIMIT ?",
                              (uid, DAYS_RETURNED)).fetchall()
        return JSONResponse({"prefs": public_prefs(q), "tz": use, "today": day_key(now, use),
                             "days": [{"acct": x["acct"], "date": x["date"], **json.loads(x["body"])} for x in rows]},
                            headers=no_store)

    @r.post("/prefs", include_in_schema=False)
    async def prefs(request: Request):
        uid, body, bad = await write(request)
        if bad:
            return bad
        now = time.time()
        with _db() as db:
            p = load_prefs(db, uid)
            if isinstance(body.get("tz"), str) and str(zone(body["tz"])) == body["tz"]:
                p["tz"] = body["tz"]
            tz = p.get("tz") or "UTC"
            p = clean_prefs(settle(p, now, tz), body)
            if "limits" in body:
                p = change_limits(p, body["limits"], now, tz, body.get("reached") is True)
            save_prefs(db, uid, p)
        return JSONResponse({"ok": True, "prefs": public_prefs(p)}, headers=no_store)

    @r.post("/record", include_in_schema=False)
    async def record(request: Request):
        uid, body, bad = await write(request)
        if bad:
            return bad
        acct, date = str(body.get("acct") or ""), str(body.get("date") or "")
        if not ACCT.match(acct) or not DATE.match(date):
            return JSONResponse({"error": "Unknown day."}, status_code=400)
        try:
            datetime.strptime(date, "%Y-%m-%d")
            with _db() as db:
                rec = _merge(db, uid, acct, date, body.get("patch"))
        except ValueError as e:
            return JSONResponse({"error": str(e) or "Unknown day."}, status_code=400)
        return JSONResponse({"ok": True, "day": {"acct": acct, "date": date, **rec}}, headers=no_store)

    app.include_router(r)
    if ctrader_mod is not None and hasattr(ctrader_mod, "register_day_hooks"):
        ctrader_mod.register_day_hooks(gate, note_override, app=app)
    return r
