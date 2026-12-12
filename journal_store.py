"""Journal store: every closed paper trade, plus trade notes, day notes and weekly rules,
kept per signed-in user so the journal is not limited to the last 500 fills in the browser.

Read-only with respect to trading: nothing here can place, change or close an order.
The database lives on the persistent disk (/var/data/journal.db) when it is mounted.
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
from typing import Any, Optional

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_FILLS_PER_USER = 20000
MAX_FILLS_PER_POST = 500
MAX_NOTES_PER_USER = 5000
WRITES_PER_MINUTE = 40
_lock = threading.Lock()
_writes: dict[str, list[float]] = {}

NUM_KEYS = ("volume", "entry", "exit", "pnl", "sl0", "tp0", "risk0", "r", "mx", "mn", "bal0", "spread0", "aria0")
INT_KEYS = ("openTime", "closeTime")
STR_KEYS = {"sym": 32, "pair": 32, "reason": 24, "tf": 8, "decisionId": 64}
NOTE_KEY = re.compile(r"^(trade:[A-Za-z0-9|@._:-]{1,120}|day:\d{4}-\d{2}-\d{2}|rule:\d{4}-\d{2}-\d{2})$")
TAG = re.compile(r"^[A-Za-z0-9 .,'/&()+-]{1,40}$")
FOLLOW = {"Yes", "Partly", "No"}
WHY = {"Target too far", "News", "Structure changed", "Fear", "Other"}


def _db_path() -> str:
    want = os.getenv("JOURNAL_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/journal.db"
    return want or os.path.join(HERE, "journal.db")


@contextmanager
def _db():
    con = sqlite3.connect(_db_path(), timeout=10)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript("""
            CREATE TABLE IF NOT EXISTS fills(uid TEXT NOT NULL, k TEXT NOT NULL, close_time INTEGER NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY(uid, k));
            CREATE INDEX IF NOT EXISTS fills_uid_time ON fills(uid, close_time);
            CREATE TABLE IF NOT EXISTS notes(uid TEXT NOT NULL, k TEXT NOT NULL, body TEXT NOT NULL,
                updated REAL NOT NULL, PRIMARY KEY(uid, k));
        """)
        yield con
        con.commit()
    finally:
        con.close()


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and abs(f) < 1e15 else None


def clean_fill(raw: Any) -> Optional[dict]:
    """Keep only the fields the journal uses, with safe types and sizes. None if unusable."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    fid = raw.get("id")
    if isinstance(fid, bool) or not isinstance(fid, (int, float, str)) or len(str(fid)) > 40:
        return None
    out["id"] = fid if not isinstance(fid, float) else int(fid)
    if raw.get("type") not in ("buy", "sell"):
        return None
    out["type"] = raw["type"]
    for k in NUM_KEYS:
        v = _num(raw.get(k))
        if v is not None:
            out[k] = v
    for k in INT_KEYS:
        v = _num(raw.get(k))
        if v is not None and 0 < v < 1e14:
            out[k] = int(v)
    for k, n in STR_KEYS.items():
        v = raw.get(k)
        if isinstance(v, str) and v.strip():
            out[k] = v.strip()[:n]
    if raw.get("mode") in ("quick", "guided"):
        out["mode"] = raw["mode"]          # how it was entered: one-tap Quick or the guided flow
    out["final"] = raw.get("final") is not False
    if not all(k in out for k in ("entry", "exit", "pnl", "closeTime", "volume", "sym")):
        return None
    return out


def fill_key(f: dict) -> str:
    return f"{f['id']}|{f['entry']}|{f['closeTime']}|{f['volume']}"


def clean_note(k: str, raw: Any) -> Optional[dict]:
    if raw is None:
        return None
    if k.startswith("day:"):
        txt = raw.get("text") if isinstance(raw, dict) else None
        return {"text": txt.strip()[:1000]} if isinstance(txt, str) and txt.strip() else None
    if k.startswith("rule:"):
        rid = raw.get("rule") if isinstance(raw, dict) else None
        return {"rule": rid} if isinstance(rid, str) and re.fullmatch(r"[a-z]{2,12}", rid) else None
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    tags = raw.get("tags")
    if isinstance(tags, list):
        out["tags"] = [t for t in tags if isinstance(t, str) and TAG.fullmatch(t)][:12]
    if isinstance(raw.get("note"), str) and raw["note"].strip():
        out["note"] = raw["note"].strip()[:2000]
    if raw.get("follow") in FOLLOW:
        out["follow"] = raw["follow"]
    if raw.get("why") in WHY:
        out["why"] = raw["why"]
    a = _num(raw.get("aria"))
    if a is not None and 0 <= a <= 10:
        out["aria"] = int(round(a))
    return out or None


def _limited(uid: str) -> bool:
    now = time.time()
    with _lock:
        q = [t for t in _writes.get(uid, []) if now - t < 60]
        if len(q) >= WRITES_PER_MINUTE:
            _writes[uid] = q
            return True
        q.append(now)
        _writes[uid] = q
    return False


def export_user_data(user_id) -> dict:
    """Everything the journal keeps for one user (for the account data export)."""
    uid = str(user_id)
    with _db() as db:
        return {"paper": [json.loads(x["body"]) for x in db.execute("SELECT body FROM fills WHERE uid=? ORDER BY close_time", (uid,))],
                "notes": {x["k"]: json.loads(x["body"]) for x in db.execute("SELECT k, body FROM notes WHERE uid=?", (uid,))}}


def delete_user_data(user_id) -> int:
    """Delete every journal row for one user (account deletion)."""
    if user_id is None:
        return 0
    uid = str(user_id)
    with _db() as db:
        return sum(max(0, db.execute(f"DELETE FROM {t} WHERE uid=?", (uid,)).rowcount or 0) for t in ("fills", "notes"))


def mount(app: FastAPI, accounts_mod) -> APIRouter:
    r = APIRouter(prefix="/api/journal")

    def who(request: Request):
        try:
            u = accounts_mod.user_from_request(request)
        except Exception:
            u = None
        if not u:
            return None, JSONResponse({"error": "Sign in to keep your journal on the server."}, status_code=401)
        return str(u["id"]), None

    @r.get("/data", include_in_schema=False)
    def data(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        with _db() as db:
            fills = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM fills WHERE uid=? ORDER BY close_time, k", (uid,))]
            notes = {x["k"]: json.loads(x["body"]) for x in db.execute("SELECT k, body FROM notes WHERE uid=?", (uid,))}
        return JSONResponse({"paper": fills, "notes": notes, "count": len(fills)}, headers={"Cache-Control": "no-store"})

    @r.post("/paper", include_in_schema=False)
    async def paper(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        raw = body.get("fills") if isinstance(body, dict) else None
        if not isinstance(raw, list) or len(raw) > MAX_FILLS_PER_POST:
            return JSONResponse({"error": f"Send up to {MAX_FILLS_PER_POST} fills."}, status_code=400)
        rows = [f for f in (clean_fill(x) for x in raw) if f]
        stored = 0
        with _db() as db:
            have = db.execute("SELECT COUNT(*) FROM fills WHERE uid=?", (uid,)).fetchone()[0]
            for f in rows:
                k = fill_key(f)
                if db.execute("SELECT 1 FROM fills WHERE uid=? AND k=?", (uid, k)).fetchone():
                    continue
                if have >= MAX_FILLS_PER_USER:
                    break
                db.execute("INSERT INTO fills(uid, k, close_time, body) VALUES(?,?,?,?)", (uid, k, f["closeTime"], json.dumps(f, separators=(",", ":"))))
                have += 1
                stored += 1
        return {"stored": stored, "total": have, "rejected": len(raw) - len(rows)}

    @r.post("/note", include_in_schema=False)
    async def note(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        k = body.get("k") if isinstance(body, dict) else None
        if not isinstance(k, str) or not NOTE_KEY.fullmatch(k):
            return JSONResponse({"error": "Unknown note."}, status_code=400)
        val = clean_note(k, body.get("body"))
        with _db() as db:
            if val is None:
                db.execute("DELETE FROM notes WHERE uid=? AND k=?", (uid, k))
            else:
                n = db.execute("SELECT COUNT(*) FROM notes WHERE uid=?", (uid,)).fetchone()[0]
                exists = db.execute("SELECT 1 FROM notes WHERE uid=? AND k=?", (uid, k)).fetchone()
                if not exists and n >= MAX_NOTES_PER_USER:
                    return JSONResponse({"error": "Too many notes."}, status_code=400)
                db.execute("INSERT OR REPLACE INTO notes(uid, k, body, updated) VALUES(?,?,?,?)", (uid, k, json.dumps(val), time.time()))
        return {"ok": True, "saved": val}

    app.include_router(r)
    return r
