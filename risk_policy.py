"""Shared deterministic risk policy helpers and persistent News Week flag.

Used across execution paths (cTrader, MT5 bridge, paper/Sentinel) so global
discipline rules are enforced consistently server-side:
  - Persistent News Week switch (SQLite WAL on /var/data when mounted, else
    RISK_POLICY_DB env or alongside accounts.db).
  - News Week NAS100 short block (`check_news_week_block`).
  - Iron Stop widening check (`check_stop_widening`), flagging every stop
    widening event and optionally hard-blocking when IRON_STOP_STRICT=1.
"""
from __future__ import annotations

import logging
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from typing import Any, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request

log = logging.getLogger("risk_policy")

HERE = os.path.dirname(os.path.abspath(__file__))
_lock = threading.Lock()

# Canonical normalized NAS100 / US Tech 100 symbol forms
_NAS100_EXACT = {
    "FRXNAS100",
    "NAS100",
    "USTEC",
    "USTECH100",
    "US100",
    "NDX",
    "NDX100",
    "OTCNDX",
    "NASDAQ",
    "NASDAQ100",
}
_NAS100_PREFIXES = (
    "FRXNAS100",
    "NAS100",
    "USTEC",
    "USTECH100",
    "OTCNDX",
)


def _db_path() -> str:
    want = os.getenv("RISK_POLICY_DB", "").strip()
    if want:
        return want
    if os.path.ismount("/var/data"):
        return "/var/data/risk_policy.db"
    acct_env = os.getenv("ACCOUNTS_DB", "").strip()
    if acct_env:
        return os.path.join(os.path.dirname(os.path.abspath(acct_env)), "risk_policy.db")
    try:
        import accounts as _accounts
        acct_dir = os.path.dirname(os.path.abspath(_accounts.DB_PATH))
        return os.path.join(acct_dir, "risk_policy.db")
    except Exception:
        return os.path.join(HERE, "risk_policy.db")


@contextmanager
def _db():
    path = _db_path()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    con = sqlite3.connect(path, timeout=20)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL;")
        con.execute("PRAGMA synchronous=NORMAL;")
        con.execute("PRAGMA busy_timeout=5000;")
        with con:
            con.execute("""
                CREATE TABLE IF NOT EXISTS policy_flags (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at REAL NOT NULL,
                    updated_by TEXT NOT NULL DEFAULT ''
                )
            """)
            yield con
    finally:
        con.close()


def _same_origin(request: Request) -> None:
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site and fetch_site not in ("same-origin", "none"):
        raise HTTPException(403, "This request must come from the PROTrader app.")
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        host = (request.headers.get("host") or "").strip()
        parsed = urlsplit(origin)
        if (parsed.scheme not in ("http", "https")
                or not parsed.netloc
                or not host
                or parsed.netloc.lower() != host.lower()
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path or parsed.query or parsed.fragment):
            raise HTTPException(403, "This request must come from the PROTrader app.")


def get_news_week_state() -> dict[str, Any]:
    """Return {'newsWeek': bool, 'updatedAt': float | None}."""
    with _lock, _db() as db:
        row = db.execute(
            "SELECT value, updated_at FROM policy_flags WHERE key='news_week'"
        ).fetchone()
    if not row:
        return {"newsWeek": False, "updatedAt": None}
    return {
        "newsWeek": str(row["value"]).strip().lower() in ("1", "true", "yes"),
        "updatedAt": float(row["updated_at"]),
    }


def is_news_week() -> bool:
    """Return whether the global News Week protection switch is currently enabled."""
    return bool(get_news_week_state()["newsWeek"])


def set_news_week(enabled: bool, updated_by: str = "") -> dict[str, Any]:
    """Persist the global News Week switch and return its updated state."""
    flag = bool(enabled)
    now = time.time()
    with _lock, _db() as db:
        db.execute(
            """INSERT INTO policy_flags(key, value, updated_at, updated_by)
               VALUES('news_week', ?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                 value=excluded.value,
                 updated_at=excluded.updated_at,
                 updated_by=excluded.updated_by""",
            ("1" if flag else "0", now, str(updated_by or "")[:64]),
        )
    return {"newsWeek": flag, "updatedAt": now}


def _is_nas100_symbol(symbol: str) -> bool:
    norm = re.sub(r"[^A-Z0-9]", "", str(symbol or "").upper())
    if not norm:
        return False
    if norm in _NAS100_EXACT:
        return True
    return any(norm.startswith(p) for p in _NAS100_PREFIXES)


def check_news_week_block(symbol: str, side: str) -> Optional[str]:
    """Return a refusal message if News Week blocks this order, else None.

    Blocks selling/shorting NAS100 / US Tech 100 (`frxNAS100`, `NAS100`,
    `USTEC`, `US Tech 100`, `OTC_NDX`, etc.) whenever News Week is enabled.
    """
    if not is_news_week():
        return None
    s = str(side or "").strip().lower()
    if s not in ("sell", "short"):
        return None
    if _is_nas100_symbol(symbol):
        return (
            "News Week protection is active: shorting NAS100 / US Tech 100 is "
            "blocked during high-impact news weeks."
        )
    return None


def iron_stop_strict() -> bool:
    """Whether Iron Stop widening should hard-block (env IRON_STOP_STRICT=1)."""
    return os.getenv("IRON_STOP_STRICT", "0").strip().lower() in ("1", "true", "yes", "on")


def _to_decimal(v: Any) -> Optional[Decimal]:
    if v is None or v == "" or isinstance(v, bool):
        return None
    try:
        d = Decimal(str(v).strip())
    except InvalidOperation:
        return None
    if not d.is_finite():
        return None
    return d


def check_stop_widening(
    old_sl: Any,
    new_sl: Any,
    side: str,
    strict: Optional[bool] = None,
) -> dict[str, bool]:
    """Check whether moving a stop from `old_sl` to `new_sl` widens risk.

    Returns `{"widened": bool, "blocked": bool}`.
    When `strict` is None, defaults to `IRON_STOP_STRICT` env (default `0` / False)
    so existing <=1%/2% widening tests remain green while every widening event is
    explicitly flagged for audit / Decision DNA telemetry.
    """
    use_strict = iron_stop_strict() if strict is None else bool(strict)
    old_d = _to_decimal(old_sl)
    new_d = _to_decimal(new_sl)
    if old_d is None or old_d <= 0:
        return {"widened": False, "blocked": False}
    if new_d is None or new_d <= 0:
        return {"widened": True, "blocked": bool(use_strict)}

    eps = Decimal("1e-12")
    s = str(side or "").strip().lower()
    if s in ("buy", "long"):
        widened = (old_d - new_d) > eps
    elif s in ("sell", "short"):
        widened = (new_d - old_d) > eps
    else:
        widened = False
    return {"widened": widened, "blocked": bool(widened and use_strict)}


def mount(app, accounts_mod=None) -> APIRouter:
    """Mount `/api/risk/news-week` GET (public) and POST (teacher-only) routes."""
    if getattr(app.state, "_risk_policy_mounted", False):
        return app.state._risk_policy_router

    r = APIRouter(prefix="/api/risk", tags=["risk-policy"])

    def _resolve_accounts():
        if accounts_mod is not None:
            return accounts_mod
        try:
            import accounts as _a
            return _a
        except Exception:
            return None

    @r.get("/news-week")
    def get_news_week() -> dict[str, Any]:
        return get_news_week_state()

    @r.post("/news-week")
    async def post_news_week(request: Request) -> dict[str, Any]:
        acc = _resolve_accounts()
        if acc is not None and hasattr(acc, "_same_origin"):
            acc._same_origin(request)
        else:
            _same_origin(request)

        user = None
        if acc is not None:
            fn = getattr(acc, "user_from_request", None) or getattr(acc, "get_user_from_request", None)
            if callable(fn):
                user = fn(request)
        if not user:
            raise HTTPException(401, "Sign in with an instructor account to update News Week.")
        if user.get("role") != "teacher":
            raise HTTPException(403, "Only instructors can update the News Week flag.")

        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON with {newsWeek: true|false}")
        if not isinstance(body, dict) or ("newsWeek" not in body and "news_week" not in body):
            raise HTTPException(400, "Send {newsWeek: true|false}")
        raw_val = body["newsWeek"] if "newsWeek" in body else body["news_week"]
        if not isinstance(raw_val, bool):
            raise HTTPException(400, "newsWeek must be a boolean")

        state = set_news_week(raw_val, updated_by=str(user.get("id", "")))
        return {"newsWeek": state["newsWeek"], "updatedAt": state["updatedAt"]}

    app.include_router(r)
    app.state._risk_policy_mounted = True
    app.state._risk_policy_router = r
    return r
