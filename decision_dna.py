"""
Decision DNA — per-user decision tracking, deterministic behaviour detectors,
process-quality scoring v0, and deterministic advisory interventions.

Shared interface contract:
  - mount(app, accounts_mod=None)
  - record_event_sync(user_id, decision_id=None, account_mode="demo",
                      event_type="order_attempt", payload=None,
                      symbol=None, side=None)
  - export_user_data(user_id) -> dict
  - delete_user_data(user_id) -> int

Design invariants:
  - Strict per-user isolation (user_id) and mandatory account_mode in
    ('replay', 'paper', 'demo', 'live'). Modes are never blended in DNA profiles.
  - Decision quality (process_score) is completely separated from trade P/L:
    a profitable rule-breaker scores low; a disciplined loss scores high.
  - Serious risk violations are flagged separately and are non-offsettable
    (they cap process_score regardless of high reflection or patience scores).
  - DNA profiles explicitly return insufficient_data=True whenever closed
    reviewed trades < 20.
  - Interventions are strictly deterministic and advisory (never block orders,
    never invoke or leak to an LLM).
  - Pre-trade emotional state is stripped server-side unless the user has
    granted emotional-state consent.
"""
from __future__ import annotations

import json
import logging
import math
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool

import stand_aside
import stand_aside_exercise

log = logging.getLogger("decision_dna")
HERE = os.path.dirname(os.path.abspath(__file__))

SCHEMA_VERSION = 1
RUBRIC_VERSION = "v0.1"
VALID_MODES = ("replay", "paper", "demo", "live")
VALID_STATUSES = ("planned", "open", "closed", "rejected", "wait")
MAX_SNAPSHOT_BARS = 250
MIN_SAMPLE_SIZE = 20
TREND_WINDOWS = (20, 50, 100)

DEFAULT_WEIGHTS: dict[str, float] = {
    "risk_discipline": 0.25,
    "strategy_adherence": 0.25,
    "entry_patience": 0.15,
    "emotional_control": 0.15,
    "trade_management": 0.15,
    "quality_of_reflection": 0.05,
}

SERIOUS_RISK_VIOLATIONS = frozenset({
    "stop_widened",
    "exposure_over_cap",
    "no_stop_loss",
    "revenge_pattern",
})
SERIOUS_VIOLATION_CAP_SINGLE = 45.0
SERIOUS_VIOLATION_CAP_MULTIPLE = 30.0

INTERVENTION_CATALOG: dict[str, dict[str, Any]] = {
    "revenge_trading": {
        "key": "revenge_trading",
        "title": "Post-loss cooldown reminder",
        "pattern": "Re-entering within 15 minutes of a losing trade at equal or larger size.",
        "recommendation": (
            "Pause for at least 15 minutes after a losing trade, review your plan, "
            "and keep risk at or below your baseline before planning the next setup."
        ),
        "default_enabled": True,
        "advisory_only": True,
        "blocks_orders": False,
    },
    "premature_entries": {
        "key": "premature_entries",
        "title": "Entry patience & trigger check",
        "pattern": "Repeated entries, plan deviations, or early manual exits before invalidation or target.",
        "recommendation": (
            "Wait for candle-close confirmation and your written trigger before entering, "
            "then let price reach either your stated invalidation or target."
        ),
        "default_enabled": True,
        "advisory_only": True,
        "blocks_orders": False,
    },
    "excessive_risk": {
        "key": "excessive_risk",
        "title": "Risk cap & iron-stop reminder",
        "pattern": "Trade or portfolio risk exceeded cap (1% single / 2% open) or stop was widened.",
        "recommendation": (
            "Lock your stop loss before entry, keep single-trade risk at or below 1% "
            "and combined open risk at or below 2%, and never widen a stop against the trade."
        ),
        "default_enabled": True,
        "advisory_only": True,
        "blocks_orders": False,
    },
}

_lock = threading.Lock()


# ── database helpers ──────────────────────────────────────────────────────────

def _db_path() -> str:
    want = os.getenv("DECISION_DNA_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/decision_dna.db"
    return want or os.path.join(HERE, "decision_dna.db")


@contextmanager
def _db():
    path = _db_path()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    con = sqlite3.connect(path, timeout=20)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA synchronous=NORMAL")
        con.execute("PRAGMA busy_timeout=5000")
        with con:
            _init_schema(con)
            yield con
    finally:
        con.close()


def _init_schema(con: sqlite3.Connection) -> None:
    con.executescript(f"""
        CREATE TABLE IF NOT EXISTS schema_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS decision_records (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            account_mode TEXT NOT NULL CHECK(account_mode IN ('replay','paper','demo','live')),
            symbol TEXT NOT NULL,
            timeframe TEXT NOT NULL DEFAULT '',
            side TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','open','closed','rejected','wait')),
            pre_trade_json TEXT NOT NULL DEFAULT '{{}}',
            oracle_snapshot_json TEXT NOT NULL DEFAULT '{{}}',
            aria_snapshot_json TEXT NOT NULL DEFAULT '{{}}',
            trade_snapshot_json TEXT NOT NULL DEFAULT '{{}}',
            created_at REAL NOT NULL,
            closed_at REAL
        );
        CREATE INDEX IF NOT EXISTS idx_decisions_user_mode_created
            ON decision_records(user_id, account_mode, created_at DESC);

        CREATE TABLE IF NOT EXISTS decision_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            decision_id TEXT,
            user_id INTEGER NOT NULL,
            account_mode TEXT NOT NULL CHECK(account_mode IN ('replay','paper','demo','live')),
            event_type TEXT NOT NULL,
            symbol TEXT NOT NULL DEFAULT '',
            side TEXT NOT NULL DEFAULT '',
            payload_json TEXT NOT NULL DEFAULT '{{}}',
            ts REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_user_decision_ts
            ON decision_events(user_id, decision_id, ts);
        CREATE INDEX IF NOT EXISTS idx_events_user_mode_ts
            ON decision_events(user_id, account_mode, ts);

        CREATE TABLE IF NOT EXISTS decision_reviews (
            decision_id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            account_mode TEXT NOT NULL CHECK(account_mode IN ('replay','paper','demo','live')),
            process_score REAL NOT NULL,
            dimension_scores_json TEXT NOT NULL,
            detector_flags_json TEXT NOT NULL,
            serious_violations_json TEXT NOT NULL,
            rubric_version TEXT NOT NULL,
            pnl REAL,
            r_multiple REAL,
            reflection TEXT NOT NULL DEFAULT '',
            reviewed_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reviews_user_mode_time
            ON decision_reviews(user_id, account_mode, reviewed_at DESC);

        CREATE TABLE IF NOT EXISTS intervention_flags (
            user_id INTEGER NOT NULL,
            flag_key TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            updated_at REAL NOT NULL,
            PRIMARY KEY (user_id, flag_key)
        );

        -- the ten-minute exercise (stand_aside_exercise.py): one try each, every part written once
        CREATE TABLE IF NOT EXISTS exercise_runs (
            user_id INTEGER PRIMARY KEY,
            version TEXT NOT NULL,
            form_order TEXT NOT NULL CHECK(form_order IN ('AB','BA')),
            new_to INTEGER NOT NULL,
            started_at REAL NOT NULL,
            before_json TEXT NOT NULL DEFAULT '',
            tried_at REAL,
            after_json TEXT NOT NULL DEFAULT '',
            completed_at REAL
        );
    """)
    con.execute(
        "INSERT OR REPLACE INTO schema_meta(key, value) VALUES('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    for tbl in ("decision_records", "decision_reviews"):
        cols = {r[1] for r in con.execute(f"PRAGMA table_info({tbl})").fetchall()}
        if "broker_account_id" not in cols:
            con.execute(f"ALTER TABLE {tbl} ADD COLUMN broker_account_id TEXT NOT NULL DEFAULT ''")
    # A Stand Aside is a decision record with status 'wait' and its locked JSON here;
    # client_key makes saving it twice (a double click, a retry) give one record.
    cols = {r[1] for r in con.execute("PRAGMA table_info(decision_records)").fetchall()}
    for col in ("stand_aside_json", "client_key"):
        if col not in cols:
            con.execute(f"ALTER TABLE decision_records ADD COLUMN {col} TEXT NOT NULL DEFAULT ''")
    con.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_decisions_user_client_key ON decision_records(user_id, client_key) WHERE client_key != ''")
    con.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_decisions_user_mode_acct
            ON decision_records(user_id, account_mode, broker_account_id, created_at DESC)
        """
    )


def init() -> None:
    with _lock, _db():
        pass


# ── sanitizers & helpers ──────────────────────────────────────────────────────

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


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    try:
        n = float(v)
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def _norm_side(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    if s in ("buy", "long"):
        return "buy"
    if s in ("sell", "short"):
        return "sell"
    if s == "wait":
        return "wait"
    return ""


def _norm_mode(raw: Any, *, strict: bool = True) -> str:
    m = str(raw or "").strip().lower()
    if m in VALID_MODES:
        return m
    if strict:
        raise HTTPException(400, f"account_mode must be one of {', '.join(VALID_MODES)}")
    return "demo"


def _norm_status(raw: Any, default: str = "planned") -> str:
    s = str(raw or default).strip().lower()
    if s not in VALID_STATUSES:
        raise HTTPException(400, f"status must be one of {', '.join(VALID_STATUSES)}")
    return s


def _json_dumps(obj: Any) -> str:
    return json.dumps(obj if obj is not None else {}, separators=(",", ":"), default=str)


def _json_loads(raw: Optional[str], fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return fallback


def _compact_bars(raw_bars: Any) -> list[list[float]]:
    """Normalize OHLC bars into compact [t, o, h, l, c] tuples capped at 250 bars."""
    if not isinstance(raw_bars, list):
        return []
    out: list[list[float]] = []
    for bar in raw_bars[-MAX_SNAPSHOT_BARS:]:
        if isinstance(bar, (list, tuple)) and len(bar) >= 5:
            vals = [_num(bar[i]) for i in range(5)]
        elif isinstance(bar, dict):
            vals = [
                _num(bar.get("t") if "t" in bar else bar.get("time")),
                _num(bar.get("o") if "o" in bar else bar.get("open")),
                _num(bar.get("h") if "h" in bar else bar.get("high")),
                _num(bar.get("l") if "l" in bar else bar.get("low")),
                _num(bar.get("c") if "c" in bar else bar.get("close")),
            ]
        else:
            continue
        if all(v is not None for v in vals):
            t, o, h, l, c = vals  # type: ignore[misc]
            if h >= max(o, c, l) and l <= min(o, c) and l > 0 and t > 0:
                out.append([int(t) if float(t).is_integer() else t, o, h, l, c])
    return out[-MAX_SNAPSHOT_BARS:]


def _sanitize_trade_snapshot(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    for k in ("entry", "sl0", "tp0", "exit", "sl", "tp", "risk_pct", "open_risk_pct", "lots", "size", "pnl", "r_multiple"):
        if k in raw:
            n = _num(raw.get(k))
            if n is not None:
                out[k] = n
    if "sl0" not in out and "sl" in out:
        out["sl0"] = out["sl"]
    if "tp0" not in out and "tp" in out:
        out["tp0"] = out["tp"]
    for k in ("tf", "timeframe", "symbol", "broker", "close_reason"):
        if isinstance(raw.get(k), str) and raw[k].strip():
            out[k] = raw[k].strip()[:64]
    if "tf" not in out and "timeframe" in out:
        out["tf"] = out["timeframe"]
    if "side" in raw:
        s = _norm_side(raw.get("side"))
        if s:
            out["side"] = s
    if "fromApp" in raw:
        out["fromApp"] = bool(raw["fromApp"])
    if "from_app" in raw and "fromApp" not in out:
        out["fromApp"] = bool(raw["from_app"])
    for k in ("openedAt", "closedAt"):
        n = _num(raw.get(k))
        if n is not None:
            out[k] = n
    if "bars" in raw:
        out["bars"] = _compact_bars(raw.get("bars"))
    return out


def _strip_emotion_fields(pre_trade: dict[str, Any], consent_granted: bool) -> dict[str, Any]:
    cleaned = dict(pre_trade) if isinstance(pre_trade, dict) else {}
    if not consent_granted:
        for key in ("emotion", "emotions", "emotional_state", "emotionalState", "mood"):
            cleaned.pop(key, None)
    return cleaned


def _has_emotional_consent(accounts_mod: Any, user_id: int, body: Optional[dict[str, Any]] = None) -> bool:
    """Resolve emotional-state consent from accounts module (authoritative when available)."""
    if accounts_mod is not None:
        for fn_name in ("has_emotional_consent", "get_emotional_consent", "get_privacy_consent"):
            fn = getattr(accounts_mod, fn_name, None)
            if callable(fn):
                try:
                    res = fn(user_id)
                    if isinstance(res, dict):
                        return bool(res.get("emotional_consent") or res.get("emotionalConsent"))
                    return bool(res)
                except Exception:
                    pass
        db_ctx = getattr(accounts_mod, "_db", None)
        if callable(db_ctx):
            try:
                with db_ctx() as adb:
                    has_tbl = adb.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_privacy'"
                    ).fetchone()
                    if has_tbl:
                        row = adb.execute(
                            "SELECT emotional_consent FROM user_privacy WHERE user_id=?",
                            (user_id,),
                        ).fetchone()
                        return bool(row["emotional_consent"]) if row else False
            except Exception:
                pass
        get_setting = getattr(accounts_mod, "get_setting", None)
        if callable(get_setting):
            try:
                st = get_setting(user_id, "privacy")
                if isinstance(st, dict) and ("emotional_consent" in st or "emotionalConsent" in st):
                    return bool(st.get("emotional_consent") or st.get("emotionalConsent"))
            except Exception:
                pass
    if isinstance(body, dict) and "consentGranted" in body:
        return bool(body.get("consentGranted"))
    return False


# ── Task 3.5: Deterministic In-Trade Behaviour Detectors ───────────────────────

def detect_stop_widened(record: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    side = _norm_side(record.get("side"))
    trade = record.get("trade_snapshot") or {}
    pre = record.get("pre_trade") or {}
    sl0 = _num(trade.get("sl0")) or _num(pre.get("sl")) or _num(pre.get("sl0"))
    cur_sl = sl0
    reasons: list[str] = []

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et in ("stop_widened", "sl_widen_blocked") or p.get("widened") is True:
            reasons.append(f"event:{et}")
            continue
        if p.get("stop_removed") is True or (et in ("sl_modified", "amend", "stop_updated") and p.get("new_sl") is None and "new_sl" in p):
            reasons.append("stop_removed")
            continue
        if et in ("sl_modified", "amend", "stop_updated", "stop"):
            old_sl = _num(p.get("old_sl"))
            if old_sl is None:
                old_sl = cur_sl
            new_sl = _num(p.get("new_sl") if "new_sl" in p else p.get("sl"))
            if old_sl is not None and new_sl is not None and side in ("buy", "sell"):
                widened = (new_sl < old_sl - 1e-12) if side == "buy" else (new_sl > old_sl + 1e-12)
                if widened:
                    reasons.append(f"sl_moved_against:{old_sl}->{new_sl}")
            if new_sl is not None:
                cur_sl = new_sl

    return {"flag": "stop_widened", "triggered": bool(reasons), "serious": True, "details": reasons}


def detect_early_exit(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    review_input: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    reasons: list[str] = []
    ri = review_input or {}
    trade = record.get("trade_snapshot") or {}
    pre = record.get("pre_trade") or {}
    side = _norm_side(record.get("side"))

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et == "early_exit" or p.get("early_exit") is True:
            reasons.append(f"event:{et}")

    close_reason = str(
        ri.get("close_reason")
        or trade.get("close_reason")
        or next((str((e.get("payload") or {}).get("reason") or "") for e in reversed(events) if str(e.get("event_type") or "").lower() in ("position_closed", "close")), "")
    ).lower()

    entry = _num(ri.get("entry")) or _num(trade.get("entry")) or _num(pre.get("entry"))
    sl0 = _num(ri.get("sl0")) or _num(trade.get("sl0")) or _num(pre.get("sl"))
    tp0 = _num(ri.get("tp0")) or _num(trade.get("tp0")) or _num(pre.get("tp"))
    exit_px = _num(ri.get("exit")) or _num(trade.get("exit"))

    if not reasons and close_reason in ("manual", "manual_close", "early", "panic", "user"):
        if entry is not None and sl0 is not None and tp0 is not None and exit_px is not None and side in ("buy", "sell"):
            sign = 1.0 if side == "buy" else -1.0
            risk_dist = sign * (entry - sl0)
            reward_dist = sign * (tp0 - entry)
            realized_dist = sign * (exit_px - entry)
            if risk_dist > 0 and reward_dist > 0:
                progress = realized_dist / reward_dist
                loss_frac = (-realized_dist) / risk_dist if realized_dist < 0 else 0.0
                if (0.0 <= progress < 0.5) and (loss_frac < 0.75):
                    reasons.append(f"manual_exit_at_{round(progress * 100)}pct_of_target")

    return {"flag": "early_exit", "triggered": bool(reasons), "serious": False, "details": reasons}


def detect_unplanned_add(record: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    pre = record.get("pre_trade") or {}
    planned_scale = bool(pre.get("scale_in_planned") or pre.get("allow_scale_in"))
    reasons: list[str] = []
    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et == "unplanned_add":
            reasons.append("event:unplanned_add")
        elif et in ("scale_in", "position_add", "add_position"):
            if p.get("planned") is False or not planned_scale:
                reasons.append(f"unplanned_{et}")
    return {"flag": "unplanned_add", "triggered": bool(reasons), "serious": False, "details": reasons}


def detect_exposure_over_cap(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    review_input: Optional[dict[str, Any]] = None,
    *,
    max_trade_risk_pct: float = 1.0,
    max_open_risk_pct: float = 2.0,
) -> dict[str, Any]:
    reasons: list[str] = []
    ri = review_input or {}
    pre = record.get("pre_trade") or {}
    trade = record.get("trade_snapshot") or {}

    def _check(src: str, obj: dict[str, Any]) -> None:
        r_pct = _num(obj.get("risk_pct") if "risk_pct" in obj else obj.get("riskPct"))
        o_pct = _num(obj.get("open_risk_pct") if "open_risk_pct" in obj else obj.get("openRiskPct"))
        if r_pct is not None and r_pct > max_trade_risk_pct + 1e-6:
            reasons.append(f"{src}:trade_risk_{r_pct:.2f}pct>{max_trade_risk_pct:.2f}pct")
        if o_pct is not None and o_pct > max_open_risk_pct + 1e-6:
            reasons.append(f"{src}:open_risk_{o_pct:.2f}pct>{max_open_risk_pct:.2f}pct")

    _check("pre_trade", pre)
    _check("trade_snapshot", trade)
    _check("review", ri)

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et == "exposure_over_cap" or p.get("exposure_over_cap") is True:
            reasons.append(f"event:{et}")
        _check(f"event:{et}", p)

    return {"flag": "exposure_over_cap", "triggered": bool(reasons), "serious": True, "details": reasons}


def detect_repeated_entries(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    prior_records: Optional[list[dict[str, Any]]] = None,
    *,
    window_seconds: float = 3600.0,
    threshold: int = 3,
) -> dict[str, Any]:
    reasons: list[str] = []
    sym = str(record.get("symbol") or "").upper()
    mode = str(record.get("account_mode") or "").lower()
    created_at = _num(record.get("created_at")) or time.time()
    rec_id = record.get("id")

    same_window = 1
    for pr in prior_records or []:
        if pr.get("id") == rec_id:
            continue
        if str(pr.get("account_mode") or "").lower() != mode:
            continue
        if str(pr.get("symbol") or "").upper() != sym or not sym:
            continue
        if str(pr.get("status") or "").lower() == "wait":
            continue
        pt = _num(pr.get("created_at"))
        if pt is not None and 0.0 <= (created_at - pt) <= window_seconds:
            same_window += 1

    if same_window >= threshold:
        reasons.append(f"{same_window}_entries_on_{sym}_within_{int(window_seconds // 60)}m")

    entry_events = [
        ev for ev in events
        if str(ev.get("event_type") or "").lower() in ("order_filled", "position_opened", "entry", "reentry")
    ]
    if len(entry_events) >= threshold:
        reasons.append(f"{len(entry_events)}_entry_events_in_decision")

    return {"flag": "repeated_entries", "triggered": bool(reasons), "serious": False, "details": reasons}


def detect_revenge_pattern(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    prior_records: Optional[list[dict[str, Any]]] = None,
    *,
    cooldown_seconds: float = 900.0,
) -> dict[str, Any]:
    """Re-entry within 15 minutes of a closed loss at >= prior size/risk."""
    reasons: list[str] = []
    if str(record.get("status") or "").lower() == "wait" or _norm_side(record.get("side")) == "wait":
        return {"flag": "revenge_pattern", "triggered": False, "serious": True, "details": []}

    for ev in events:
        if str(ev.get("event_type") or "").lower() == "revenge_pattern" or (ev.get("payload") or {}).get("revenge_pattern") is True:
            reasons.append("event:revenge_pattern")

    mode = str(record.get("account_mode") or "").lower()
    created_at = _num(record.get("created_at")) or time.time()
    rec_id = record.get("id")

    def _size_metric(rec: dict[str, Any]) -> tuple[Optional[float], Optional[float]]:
        pre = rec.get("pre_trade") or {}
        tr = rec.get("trade_snapshot") or {}
        risk = _num(tr.get("risk_pct")) or _num(pre.get("risk_pct")) or _num(pre.get("riskPct"))
        lots = _num(tr.get("lots")) or _num(tr.get("size")) or _num(pre.get("lots")) or _num(pre.get("size"))
        return risk, lots

    cur_risk, cur_lots = _size_metric(record)

    for pr in prior_records or []:
        if pr.get("id") == rec_id:
            continue
        if str(pr.get("account_mode") or "").lower() != mode:
            continue
        pnl = _num(pr.get("pnl"))
        r_mult = _num(pr.get("r_multiple"))
        if pnl is None:
            pnl = _num((pr.get("trade_snapshot") or {}).get("pnl"))
        if r_mult is None:
            r_mult = _num((pr.get("trade_snapshot") or {}).get("r_multiple"))
        is_loss = (pnl is not None and pnl < 0) or (r_mult is not None and r_mult < 0) or str(pr.get("outcome") or "").lower() == "loss"
        if not is_loss:
            continue
        closed_at = _num(pr.get("closed_at")) or _num(pr.get("reviewed_at")) or _num(pr.get("created_at"))
        if closed_at is None:
            continue
        dt = created_at - closed_at
        if 0.0 <= dt <= cooldown_seconds:
            pr_risk, pr_lots = _size_metric(pr)
            if cur_risk is not None and pr_risk is not None:
                size_gte = cur_risk >= pr_risk - 1e-6
            elif cur_lots is not None and pr_lots is not None:
                size_gte = cur_lots >= pr_lots - 1e-6
            else:
                size_gte = True
            if size_gte:
                reasons.append(f"reentry_{int(dt)}s_after_loss_at_gte_size")
                break

    return {"flag": "revenge_pattern", "triggered": bool(reasons), "serious": True, "details": reasons}


def detect_bias_abandonment(record: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    reasons: list[str] = []
    side = _norm_side(record.get("side"))
    pre = record.get("pre_trade") or {}
    oracle = record.get("oracle_snapshot") or {}

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et in ("bias_abandonment", "bias_flipped") or p.get("bias_abandoned") is True:
            reasons.append(f"event:{et}")

    if side in ("buy", "sell"):
        stated_bias = str(pre.get("bias") or pre.get("stated_bias") or "").strip().lower()
        if stated_bias in ("bullish", "buy", "long") and side == "sell" and not pre.get("reassessment"):
            reasons.append("entered_sell_against_stated_bullish_bias")
        elif stated_bias in ("bearish", "sell", "short") and side == "buy" and not pre.get("reassessment"):
            reasons.append("entered_buy_against_stated_bearish_bias")

        oracle_bias = str(oracle.get("bias") or "").strip().lower()
        oracle_align = str(oracle.get("alignment") or "").strip().lower()
        if oracle_align == "aligned" and not pre.get("countertrend_acknowledged") and not pre.get("reassessment"):
            if oracle_bias == "bullish" and side == "sell":
                reasons.append("entered_sell_against_aligned_bullish_oracle")
            elif oracle_bias == "bearish" and side == "buy":
                reasons.append("entered_buy_against_aligned_bearish_oracle")

    return {"flag": "bias_abandonment", "triggered": bool(reasons), "serious": False, "details": reasons}


def detect_plan_deviation(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    review_input: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    reasons: list[str] = []
    ri = review_input or {}
    pre = record.get("pre_trade") or {}
    trade = record.get("trade_snapshot") or {}
    side = _norm_side(record.get("side"))
    status = str(record.get("status") or "").lower()

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et == "plan_deviation" or p.get("plan_deviation") is True:
            reasons.append(f"event:{et}")

    if status != "wait" and side in ("buy", "sell"):
        has_reason = bool(pre.get("reason") or pre.get("reasons") or pre.get("thesis") or pre.get("setup"))
        if not has_reason:
            reasons.append("missing_pre_trade_reason")
        planned_sl = _num(pre.get("sl")) or _num(pre.get("sl0")) or _num(trade.get("sl0"))
        if planned_sl is None:
            reasons.append("missing_stop_loss")
        planned_side = _norm_side(pre.get("planned_side"))
        if planned_side and planned_side != side:
            reasons.append(f"side_changed:{planned_side}->{side}")
        planned_entry = _num(pre.get("planned_entry"))
        actual_entry = _num(ri.get("entry")) or _num(trade.get("entry"))
        if planned_entry is not None and actual_entry is not None and planned_sl is not None:
            risk_dist = abs(planned_entry - planned_sl)
            if risk_dist > 0 and abs(actual_entry - planned_entry) > 0.75 * risk_dist:
                reasons.append("entry_deviated_from_plan")

    return {"flag": "plan_deviation", "triggered": bool(reasons), "serious": False, "details": reasons}


def detect_unplanned_external_entry(record: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    reasons: list[str] = []
    pre = record.get("pre_trade") or {}
    trade = record.get("trade_snapshot") or {}

    if pre.get("external_entry") is True or trade.get("fromApp") is False:
        reasons.append("opened_outside_protrader")

    for ev in events:
        et = str(ev.get("event_type") or "").lower()
        p = ev.get("payload") or {}
        if et == "unplanned_external_entry" or p.get("from_app") is False or p.get("fromApp") is False or p.get("external") is True:
            reasons.append(f"event:{et}")

    return {"flag": "unplanned_external_entry", "triggered": bool(reasons), "serious": False, "details": reasons}


def run_detectors(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    prior_records: Optional[list[dict[str, Any]]] = None,
    review_input: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    results = [
        detect_stop_widened(record, events),
        detect_early_exit(record, events, review_input),
        detect_unplanned_add(record, events),
        detect_exposure_over_cap(record, events, review_input),
        detect_repeated_entries(record, events, prior_records),
        detect_revenge_pattern(record, events, prior_records),
        detect_bias_abandonment(record, events),
        detect_plan_deviation(record, events, review_input),
        detect_unplanned_external_entry(record, events),
    ]
    triggered = [r["flag"] for r in results if r["triggered"]]
    serious = [r["flag"] for r in results if r["triggered"] and r["flag"] in SERIOUS_RISK_VIOLATIONS]

    # Also catch explicit no-stop-loss on an active/closed trade
    status = str(record.get("status") or "").lower()
    side = _norm_side(record.get("side"))
    pre = record.get("pre_trade") or {}
    trade = record.get("trade_snapshot") or {}
    has_sl = (_num(trade.get("sl0")) is not None) or (_num(pre.get("sl")) is not None) or (_num(pre.get("sl0")) is not None)
    if status != "wait" and side in ("buy", "sell") and not has_sl:
        if "no_stop_loss" not in serious:
            serious.append("no_stop_loss")

    return {
        "flags": triggered,
        "serious_violations": serious,
        "details": {r["flag"]: r for r in results},
    }


# ── Task 3.7: Scoring Engine v0 ──────────────────────────────────────────────

def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return round(max(lo, min(hi, float(val))), 2)


def score_decision(
    record: dict[str, Any],
    events: list[dict[str, Any]],
    prior_records: Optional[list[dict[str, Any]]] = None,
    review_input: Optional[dict[str, Any]] = None,
    weights: Optional[dict[str, float]] = None,
) -> dict[str, Any]:
    """
    Deterministic Process-Quality Scoring Engine v0 (RUBRIC_VERSION = 'v0.1').
    Strictly independent of P/L and R-multiple.
    """
    w = dict(DEFAULT_WEIGHTS)
    if isinstance(weights, dict):
        for k, v in weights.items():
            if k in w and _num(v) is not None and float(v) >= 0:
                w[k] = float(v)
    total_w = sum(w.values()) or 1.0
    w = {k: v / total_w for k, v in w.items()}

    det = run_detectors(record, events, prior_records=prior_records, review_input=review_input)
    flags = set(det["flags"])
    serious = list(det["serious_violations"])
    pre = record.get("pre_trade") or {}
    trade = record.get("trade_snapshot") or {}
    ri = review_input or {}
    reflection = str(ri.get("reflection") or "").strip()
    is_wait = str(record.get("status") or "").lower() == "wait" or _norm_side(record.get("side")) == "wait"

    # 1. Risk Discipline (0.25)
    risk = 100.0
    if "no_stop_loss" in serious:
        risk -= 70.0
    if "stop_widened" in flags:
        risk -= 60.0
    if "exposure_over_cap" in flags:
        risk -= 55.0
    if "unplanned_add" in flags:
        risk -= 25.0
    risk = _clamp(risk)

    # 2. Strategy Adherence (0.25)
    strat = 100.0
    if "plan_deviation" in flags:
        strat -= 35.0
    if "bias_abandonment" in flags:
        strat -= 35.0
    if "unplanned_external_entry" in flags:
        strat -= 45.0
    if not is_wait and not (pre.get("reason") or pre.get("reasons") or pre.get("thesis") or pre.get("setup")):
        strat -= 20.0
    strat = _clamp(strat)

    # 3. Entry Patience (0.15)
    patience = 100.0
    if "repeated_entries" in flags:
        patience -= 40.0
    if "revenge_pattern" in flags:
        patience -= 45.0
    if "unplanned_external_entry" in flags:
        patience -= 30.0
    if "plan_deviation" in flags and "entry_deviated_from_plan" in (det["details"]["plan_deviation"]["details"]):
        patience -= 25.0
    patience = _clamp(patience)

    # 4. Emotional Control (0.15)
    emo = 100.0
    if "revenge_pattern" in flags:
        emo -= 60.0
    if "stop_widened" in flags:
        emo -= 35.0
    if "early_exit" in flags:
        emo -= 25.0
    if "repeated_entries" in flags:
        emo -= 25.0
    emo = _clamp(emo)

    # 5. Trade Management (0.15)
    mgmt = 100.0
    if "stop_widened" in flags:
        mgmt -= 50.0
    if "early_exit" in flags:
        mgmt -= 30.0
    if "unplanned_add" in flags:
        mgmt -= 35.0
    if "no_stop_loss" in serious:
        mgmt -= 50.0
    mgmt = _clamp(mgmt)

    # 6. Quality of Reflection (0.05)
    refl_len = len(reflection)
    if refl_len >= 80:
        refl = 100.0
    elif refl_len >= 30:
        refl = 80.0
    elif refl_len >= 10:
        refl = 55.0
    elif refl_len > 0:
        refl = 30.0
    else:
        refl = 20.0
    if pre.get("invalidation") or pre.get("thesis"):
        refl = _clamp(refl + 10.0)
    else:
        refl = _clamp(refl)

    dims = {
        "risk_discipline": risk,
        "strategy_adherence": strat,
        "entry_patience": patience,
        "emotional_control": emo,
        "trade_management": mgmt,
        "quality_of_reflection": refl,
    }
    raw_score = sum(dims[k] * w[k] for k in DEFAULT_WEIGHTS)
    capped = False
    final_score = raw_score
    if len(serious) >= 2:
        final_score = min(raw_score, SERIOUS_VIOLATION_CAP_MULTIPLE)
        capped = raw_score > final_score
    elif len(serious) == 1:
        final_score = min(raw_score, SERIOUS_VIOLATION_CAP_SINGLE)
        capped = raw_score > final_score

    return {
        "rubric_version": RUBRIC_VERSION,
        "process_score": _clamp(final_score),
        "raw_process_score": _clamp(raw_score),
        "capped_by_serious_violation": capped,
        "weights": {k: round(v, 4) for k, v in w.items()},
        "dimension_scores": dims,
        "detector_flags": det["flags"],
        "serious_violations": serious,
        "detector_details": det["details"],
        "pnl": _num(ri.get("pnl")) if "pnl" in ri else _num(trade.get("pnl")),
        "r_multiple": _num(ri.get("r_multiple")) if "r_multiple" in ri else _num(trade.get("r_multiple")),
    }


# ── Task 3.9: Deterministic Interventions ────────────────────────────────────

def evaluate_interventions(
    reviews: list[dict[str, Any]],
    user_flags: Optional[dict[str, bool]] = None,
) -> list[dict[str, Any]]:
    """
    Deterministic mapping of detected patterns to plain-English advisory
    recommendations. Never blocks orders; zero LLM involvement.
    """
    enabled_map = {k: meta["default_enabled"] for k, meta in INTERVENTION_CATALOG.items()}
    if isinstance(user_flags, dict):
        for k, v in user_flags.items():
            if k in enabled_map:
                enabled_map[k] = bool(v)

    recent = reviews[:20]  # newest first
    n = len(recent)
    flag_counts: dict[str, int] = {}
    for r in recent:
        for fl in r.get("detector_flags") or []:
            flag_counts[fl] = flag_counts.get(fl, 0) + 1
        for sv in r.get("serious_violations") or []:
            flag_counts[sv] = flag_counts.get(sv, 0) + 1

    active: list[dict[str, Any]] = []

    def _add(key: str, hits: int, triggered: bool) -> None:
        meta = INTERVENTION_CATALOG[key]
        active.append({
            "key": key,
            "title": meta["title"],
            "pattern": meta["pattern"],
            "recommendation": meta["recommendation"],
            "enabled": enabled_map[key],
            "active": bool(triggered and enabled_map[key]),
            "triggered": bool(triggered),
            "recent_hits": hits,
            "recent_window": n,
            "advisory_only": True,
            "blocks_orders": False,
        })

    revenge_hits = flag_counts.get("revenge_pattern", 0)
    _add("revenge_trading", revenge_hits, revenge_hits >= 1)

    premature_hits = (
        flag_counts.get("early_exit", 0)
        + flag_counts.get("repeated_entries", 0)
        + flag_counts.get("plan_deviation", 0)
    )
    _add("premature_entries", premature_hits, premature_hits >= 2)

    risk_hits = (
        flag_counts.get("exposure_over_cap", 0)
        + flag_counts.get("stop_widened", 0)
        + flag_counts.get("no_stop_loss", 0)
    )
    _add("excessive_risk", risk_hits, risk_hits >= 1)

    return active


# ── DNA Profile Aggregation ──────────────────────────────────────────────────

def _avg_dims(items: list[dict[str, Any]]) -> dict[str, Optional[float]]:
    if not items:
        return {k: None for k in DEFAULT_WEIGHTS}
    out: dict[str, Optional[float]] = {}
    for k in DEFAULT_WEIGHTS:
        vals = [
            float(it["dimension_scores"][k])
            for it in items
            if isinstance(it.get("dimension_scores"), dict) and _num(it["dimension_scores"].get(k)) is not None
        ]
        out[k] = round(sum(vals) / len(vals), 2) if vals else None
    return out


def compute_dna_profile(
    user_id: int,
    account_mode: str = "paper",
    broker_account_id: Optional[str] = None,
) -> dict[str, Any]:
    raw_mode = str(account_mode or "paper").strip().lower()
    mode = "all" if raw_mode == "all" else _norm_mode(account_mode, strict=True)
    acct_filter = str(broker_account_id or "").strip()[:64]
    if acct_filter.lower() == "all":
        acct_filter = ""
    clauses = ["r.user_id = ?", "d.status = 'closed'"]
    params: list[Any] = [user_id]
    if mode != "all":
        clauses.append("r.account_mode = ?")
        params.append(mode)
    if acct_filter:
        clauses.append("d.broker_account_id = ?")
        params.append(acct_filter)
    with _db() as db:
        rows = db.execute(
            f"""
            SELECT r.*, d.status AS decision_status
            FROM decision_reviews r
            JOIN decision_records d ON d.id = r.decision_id
            WHERE {' AND '.join(clauses)}
            ORDER BY r.reviewed_at DESC
            """,
            params,
        ).fetchall()
        flag_rows = db.execute(
            "SELECT flag_key, enabled FROM intervention_flags WHERE user_id = ?",
            (user_id,),
        ).fetchall()

    reviews: list[dict[str, Any]] = []
    detector_counts: dict[str, int] = {}
    serious_total = 0
    for row in rows:
        dims = _json_loads(row["dimension_scores_json"], {})
        dflags = _json_loads(row["detector_flags_json"], [])
        sviols = _json_loads(row["serious_violations_json"], [])
        for fl in dflags:
            detector_counts[fl] = detector_counts.get(fl, 0) + 1
        serious_total += len(sviols)
        reviews.append({
            "decision_id": row["decision_id"],
            "process_score": float(row["process_score"]),
            "dimension_scores": dims,
            "detector_flags": dflags,
            "serious_violations": sviols,
            "rubric_version": row["rubric_version"],
            "pnl": row["pnl"],
            "r_multiple": row["r_multiple"],
            "reviewed_at": row["reviewed_at"],
        })

    user_flags = {r["flag_key"]: bool(r["enabled"]) for r in flag_rows}
    sample_size = len(reviews)
    insufficient = sample_size < MIN_SAMPLE_SIZE

    trends: dict[str, dict[str, Any]] = {}
    for win in TREND_WINDOWS:
        slice_cur = reviews[:win]
        slice_prev = reviews[win:win * 2]
        avg_cur = round(sum(r["process_score"] for r in slice_cur) / len(slice_cur), 2) if slice_cur else None
        avg_prev = round(sum(r["process_score"] for r in slice_prev) / len(slice_prev), 2) if slice_prev else None
        delta = round(avg_cur - avg_prev, 2) if (avg_cur is not None and avg_prev is not None) else None
        trends[str(win)] = {
            "window": win,
            "count": len(slice_cur),
            "available": len(slice_cur) >= win,
            "avg_process_score": avg_cur,
            "delta_vs_prior": delta,
            "dimension_averages": _avg_dims(slice_cur),
        }

    overall_score = round(sum(r["process_score"] for r in reviews) / sample_size, 2) if sample_size else None
    interventions = evaluate_interventions(reviews, user_flags=user_flags)

    scope_label = "combined" if mode == "all" else mode
    return {
        "account_mode": mode,
        "broker_account_id": acct_filter,
        "rubric_version": RUBRIC_VERSION,
        "schema_version": SCHEMA_VERSION,
        "sample_size": sample_size,
        "min_sample_size": MIN_SAMPLE_SIZE,
        "insufficient_data": insufficient,
        "remaining_for_profile": max(0, MIN_SAMPLE_SIZE - sample_size),
        "notice": (
            f"Decision DNA needs at least {MIN_SAMPLE_SIZE} closed reviewed {scope_label} trades "
            f"({sample_size}/{MIN_SAMPLE_SIZE} so far). Per-trade process reviews remain visible."
            if insufficient else
            f"Decision DNA computed from {sample_size} closed reviewed {scope_label} trades."
        ),
        "process_score": overall_score,
        "dimensions": _avg_dims(reviews),
        "weights": dict(DEFAULT_WEIGHTS),
        "trends": trends,
        "detector_counts": detector_counts,
        "serious_violation_count": serious_total,
        "interventions": interventions,
    }


# ── Shared Interface Contract Functions ──────────────────────────────────────

def record_event_sync(
    user_id: int,
    decision_id: Optional[str] = None,
    account_mode: str = "demo",
    event_type: str = "order_attempt",
    payload: Optional[dict[str, Any]] = None,
    symbol: Optional[str] = None,
    side: Optional[str] = None,
) -> Optional[int]:
    """
    Synchronously append a decision event without ever raising into broker
    execution callers. Safe to invoke from ctrader_trade.py and mt5_bridge.py.
    """
    try:
        uid = int(user_id)
        mode = _norm_mode(account_mode, strict=False)
        etype = str(event_type or "order_attempt").strip()[:64] or "order_attempt"
        dec_id = str(decision_id).strip()[:80] if decision_id else None
        sym = str(symbol or "").strip()[:48]
        s = _norm_side(side)
        pl = payload if isinstance(payload, dict) else ({"value": payload} if payload is not None else {})
        now = time.time()

        with _lock, _db() as db:
            cur = db.execute(
                """
                INSERT INTO decision_events(decision_id, user_id, account_mode, event_type, symbol, side, payload_json, ts)
                VALUES(?,?,?,?,?,?,?,?)
                """,
                (dec_id, uid, mode, etype, sym, s, _json_dumps(pl), now),
            )
            ev_id = int(cur.lastrowid) if cur.lastrowid is not None else None
            if dec_id:
                row = db.execute(
                    "SELECT status FROM decision_records WHERE id=? AND user_id=?",
                    (dec_id, uid),
                ).fetchone()
                if row:
                    el = etype.lower()
                    if el in ("order_filled", "position_opened", "filled"):
                        db.execute(
                            "UPDATE decision_records SET status='open' WHERE id=? AND user_id=? AND status='planned'",
                            (dec_id, uid),
                        )
                    elif el in ("position_closed", "closed", "close"):
                        db.execute(
                            "UPDATE decision_records SET status='closed', closed_at=COALESCE(closed_at, ?) WHERE id=? AND user_id=? AND status!='wait'",
                            (now, dec_id, uid),
                        )
                    elif el in ("order_rejected", "rejected"):
                        db.execute(
                            "UPDATE decision_records SET status='rejected' WHERE id=? AND user_id=? AND status='planned'",
                            (dec_id, uid),
                        )
        return ev_id
    except Exception as exc:
        log.warning("decision_dna.record_event_sync failed safely: %s", exc)
        return None


def export_user_data(user_id: int) -> dict[str, Any]:
    """Export all Decision DNA data owned by user_id (Task 2.4 privacy export)."""
    uid = int(user_id)
    with _db() as db:
        decisions = [
            _row_to_decision(r)
            for r in db.execute(
                "SELECT * FROM decision_records WHERE user_id=? ORDER BY created_at DESC",
                (uid,),
            ).fetchall()
        ]
        events = [
            _row_to_event(r)
            for r in db.execute(
                "SELECT * FROM decision_events WHERE user_id=? ORDER BY ts ASC",
                (uid,),
            ).fetchall()
        ]
        reviews = [
            _row_to_review(r)
            for r in db.execute(
                "SELECT * FROM decision_reviews WHERE user_id=? ORDER BY reviewed_at DESC",
                (uid,),
            ).fetchall()
        ]
        flags = {
            r["flag_key"]: {"enabled": bool(r["enabled"]), "updated_at": r["updated_at"]}
            for r in db.execute(
                "SELECT flag_key, enabled, updated_at FROM intervention_flags WHERE user_id=?",
                (uid,),
            ).fetchall()
        }
        exercise = _row_to_run(db.execute("SELECT * FROM exercise_runs WHERE user_id=?", (uid,)).fetchone())
    return {
        "schema_version": SCHEMA_VERSION,
        "rubric_version": RUBRIC_VERSION,
        "exported_at": time.time(),
        "decisions": decisions,
        "events": events,
        "reviews": reviews,
        "intervention_flags": flags,
        "stand_aside_exercise": exercise,
    }


def delete_user_data(user_id: int) -> int:
    """Cascade-delete all Decision DNA rows owned by user_id. Returns deleted row count."""
    uid = int(user_id)
    deleted = 0
    with _lock, _db() as db:
        for tbl in ("decision_reviews", "decision_events", "decision_records", "intervention_flags", "exercise_runs"):
            cur = db.execute(f"DELETE FROM {tbl} WHERE user_id=?", (uid,))
            deleted += max(0, cur.rowcount or 0)
    return deleted


# ── Row serializers ──────────────────────────────────────────────────────────

def _row_to_decision(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys() if hasattr(row, "keys") else ()
    locked = _json_loads(row["stand_aside_json"], None) if "stand_aside_json" in keys and row["stand_aside_json"] else None
    return {
        **({"stand_aside": locked} if locked else {}),
        "id": row["id"],
        "user_id": row["user_id"],
        "account_mode": row["account_mode"],
        "broker_account_id": row["broker_account_id"] if "broker_account_id" in keys else "",
        "symbol": row["symbol"],
        "timeframe": row["timeframe"],
        "side": row["side"],
        "status": row["status"],
        "pre_trade": _json_loads(row["pre_trade_json"], {}),
        "oracle_snapshot": _json_loads(row["oracle_snapshot_json"], {}),
        "aria_snapshot": _json_loads(row["aria_snapshot_json"], {}),
        "trade_snapshot": _json_loads(row["trade_snapshot_json"], {}),
        "created_at": row["created_at"],
        "closed_at": row["closed_at"],
    }


def _row_to_event(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "decision_id": row["decision_id"],
        "user_id": row["user_id"],
        "account_mode": row["account_mode"],
        "event_type": row["event_type"],
        "symbol": row["symbol"],
        "side": row["side"],
        "payload": _json_loads(row["payload_json"], {}),
        "ts": row["ts"],
    }


def _row_to_review(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "decision_id": row["decision_id"],
        "user_id": row["user_id"],
        "account_mode": row["account_mode"],
        "process_score": row["process_score"],
        "dimension_scores": _json_loads(row["dimension_scores_json"], {}),
        "detector_flags": _json_loads(row["detector_flags_json"], []),
        "serious_violations": _json_loads(row["serious_violations_json"], []),
        "rubric_version": row["rubric_version"],
        "pnl": row["pnl"],
        "r_multiple": row["r_multiple"],
        "reflection": row["reflection"],
        "reviewed_at": row["reviewed_at"],
    }


def _row_to_run(row: Optional[sqlite3.Row]) -> Optional[dict[str, Any]]:
    if row is None:
        return None
    return {
        "version": row["version"], "order": row["form_order"], "new_to": bool(row["new_to"]), "started_at": row["started_at"],
        "before": _json_loads(row["before_json"], None) if row["before_json"] else None, "tried_at": row["tried_at"],
        "after": _json_loads(row["after_json"], None) if row["after_json"] else None, "completed_at": row["completed_at"],
    }


def _row_to_stand_aside(row: sqlite3.Row, later: Optional[list[dict[str, Any]]] = None) -> dict[str, Any]:
    """What was known then (locked) and, apart from it, anything the trader wrote afterwards."""
    return {
        "id": row["id"], "symbol": row["symbol"], "timeframe": row["timeframe"], "account_mode": row["account_mode"],
        "created_at": row["created_at"], **_json_loads(row["stand_aside_json"], {}), "later": later or [],
    }


# ── Authenticated FastAPI router ─────────────────────────────────────────────

def _resolve_user(request: Request, accounts_mod: Any) -> dict[str, Any]:
    mod = accounts_mod
    if mod is None:
        try:
            import accounts as mod  # type: ignore[no-redef]
        except ImportError:
            mod = None
    if mod is None:
        raise HTTPException(401, "Sign in with your Academy account to access Decision DNA.")
    fn = getattr(mod, "user_from_request", None) or getattr(mod, "get_user_from_request", None)
    if callable(fn):
        user = fn(request)
        if not user:
            raise HTTPException(401, "Sign in with your Academy account to access Decision DNA.")
        return user
    need = getattr(mod, "_need_user", None)
    if callable(need):
        return need(request)
    raise HTTPException(401, "Sign in with your Academy account to access Decision DNA.")


def build_router(accounts_mod: Any = None) -> APIRouter:
    r = APIRouter(prefix="/api/decisions", tags=["decision-dna"])

    @r.post("")
    async def create_decision(request: Request) -> dict[str, Any]:
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON body")
        if not isinstance(body, dict):
            raise HTTPException(400, "Send JSON object")

        mode = _norm_mode(body.get("account_mode") or body.get("mode") or "paper", strict=True)
        broker_account_id = str(body.get("broker_account_id") or body.get("brokerAccountId") or "").strip()[:64]
        symbol = str(body.get("symbol") or "").strip()[:48]
        if not symbol:
            raise HTTPException(400, "symbol is required")
        timeframe = str(body.get("timeframe") or body.get("tf") or "").strip()[:16]
        side = _norm_side(body.get("side"))
        default_status = "wait" if side == "wait" else "planned"
        status = _norm_status(body.get("status"), default=default_status)
        if status == "wait" or side == "wait":
            # one way in: a reason, the server's clock, one record per press, no score
            raise HTTPException(400, "Save a decision not to trade with Stand Aside.")

        consent_ok = _has_emotional_consent(accounts_mod, u["id"], body)
        raw_pre = body.get("pre_trade") if isinstance(body.get("pre_trade"), dict) else {}
        pre_trade = _strip_emotion_fields(raw_pre, consent_ok)
        oracle_snap = body.get("oracle_snapshot") if isinstance(body.get("oracle_snapshot"), dict) else {}
        aria_snap = body.get("aria_snapshot") if isinstance(body.get("aria_snapshot"), dict) else {}
        trade_snap = _sanitize_trade_snapshot(body.get("trade_snapshot"))

        dec_id = "dec_" + secrets.token_hex(12)
        now = _num(body.get("created_at")) or time.time()
        closed_at = _num(body.get("closed_at"))
        if status == "closed" and closed_at is None:
            closed_at = now

        with _lock, _db() as db:
            db.execute(
                """
                INSERT INTO decision_records(
                    id, user_id, account_mode, broker_account_id, symbol, timeframe, side, status,
                    pre_trade_json, oracle_snapshot_json, aria_snapshot_json,
                    trade_snapshot_json, created_at, closed_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    dec_id, u["id"], mode, broker_account_id, symbol, timeframe, side, status,
                    _json_dumps(pre_trade), _json_dumps(oracle_snap),
                    _json_dumps(aria_snap), _json_dumps(trade_snap),
                    now, closed_at,
                ),
            )
            row = db.execute("SELECT * FROM decision_records WHERE id=?", (dec_id,)).fetchone()
        return {"ok": True, "id": dec_id, "decision": _row_to_decision(row), "emotion_stored": consent_ok}

    @r.post("/stand-aside")
    async def create_stand_aside(request: Request) -> dict[str, Any]:
        """Lock one deliberate decision not to trade. Paper only; written once, never scored."""
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON body")
        if not isinstance(body, dict):
            raise HTTPException(400, "Send JSON object")
        if str(body.get("account_mode") or "paper").strip().lower() != "paper":
            raise HTTPException(400, "Stand Aside works on the Paper account only.")
        symbol = str(body.get("symbol") or "").strip()[:48]
        if not symbol:
            raise HTTPException(400, "symbol is required")
        key = str(body.get("client_key") or "")
        if not (8 <= len(key) <= 64 and key.replace("-", "").replace("_", "").isalnum()):
            raise HTTPException(400, "client_key is required")
        timeframe = str(body.get("timeframe") or "").strip()[:16]
        now = time.time()                 # always the server's clock: no backdating

        def save() -> dict[str, Any]:
            consent_ok = _has_emotional_consent(accounts_mod, u["id"], body)
            rec = stand_aside.prepare(body, consent_ok)
            with _lock, _db() as db:
                cur = db.execute(
                    """
                    INSERT INTO decision_records(
                        id, user_id, account_mode, symbol, timeframe, side, status, stand_aside_json, client_key, created_at
                    ) VALUES(?,?,'paper',?,?,?,'wait',?,?,?)
                    ON CONFLICT(user_id, client_key) WHERE client_key != '' DO NOTHING
                    """,
                    ("dec_" + secrets.token_hex(12), u["id"], symbol, timeframe, rec["side"], _json_dumps(rec), key, now),
                )
                row = db.execute("SELECT * FROM decision_records WHERE user_id=? AND client_key=?", (u["id"], key)).fetchone()
            return {"ok": True, "duplicate": cur.rowcount == 0, "stand_aside": _row_to_stand_aside(row)}

        try:
            return await run_in_threadpool(save)
        except ValueError as exc:
            raise HTTPException(400, str(exc))

    @r.get("/stand-aside")
    def list_stand_asides(
        request: Request,
        limit: int = Query(default=200, ge=1, le=500),
        days: int = Query(default=365, ge=1, le=365),
    ) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        with _db() as db:
            rows = db.execute(
                "SELECT * FROM decision_records WHERE user_id=? AND stand_aside_json!='' AND created_at>=? ORDER BY created_at DESC LIMIT ?",
                (u["id"], time.time() - days * 86400.0, limit),
            ).fetchall()
            later: dict[str, list[dict[str, Any]]] = {}
            for e in db.execute(
                "SELECT decision_id, payload_json, ts FROM decision_events WHERE user_id=? AND event_type='later_note' ORDER BY ts ASC, id ASC",
                (u["id"],),
            ).fetchall():
                later.setdefault(e["decision_id"], []).append({"text": _json_loads(e["payload_json"], {}).get("text", ""), "ts": e["ts"]})
        return {"stand_asides": [_row_to_stand_aside(r, later.get(r["id"])) for r in rows], "count": len(rows)}

    @r.get("/exercise")
    def get_exercise(request: Request) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        with _db() as db:
            return {"run": _row_to_run(db.execute("SELECT * FROM exercise_runs WHERE user_id=?", (u["id"],)).fetchone())}

    @r.post("/exercise")
    async def step_exercise(request: Request) -> dict[str, Any]:
        """One step of the ten-minute exercise, in order and on the server's clock. Sending a step twice changes nothing."""
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON body")
        step = body.get("step") if isinstance(body, dict) else None
        if step not in ("start", "before", "tried", "after"):
            raise HTTPException(400, "Unknown step.")
        if step == "start" and not isinstance(body.get("new_to"), bool):
            raise HTTPException(400, "Say whether ARIA's checks are new to you.")

        def save() -> dict[str, Any]:
            now, uid, ex = time.time(), u["id"], stand_aside_exercise
            read = "SELECT * FROM exercise_runs WHERE user_id=?"
            with _lock, _db() as db:
                run = _row_to_run(db.execute(read, (uid,)).fetchone())
                if step == "start" and run is None:
                    # every other person gets the two sets the other way round, so a harder set cannot look like progress
                    order = ex.ORDERS[db.execute("SELECT COUNT(*) FROM exercise_runs").fetchone()[0] % 2]
                    db.execute("INSERT INTO exercise_runs(user_id, version, form_order, new_to, started_at) VALUES(?,?,?,?,?)",
                               (uid, ex.VERSION, order, int(body["new_to"]), now))
                elif step != "start":
                    if run is None:
                        raise HTTPException(409, "Start the exercise first.")
                    if step == "before" and not run["before"]:
                        db.execute("UPDATE exercise_runs SET before_json=? WHERE user_id=?",
                                   (_json_dumps(ex.clean_answers(run["order"], "before", body.get("answers"))), uid))
                    elif step == "tried" and not run["tried_at"]:
                        if not run["before"]:
                            raise HTTPException(409, "Finish the first five charts first.")
                        db.execute("UPDATE exercise_runs SET tried_at=? WHERE user_id=?", (now, uid))
                    elif step == "after" and not run["after"]:
                        if not run["tried_at"]:
                            raise HTTPException(409, "Try it in the workspace first.")
                        db.execute("UPDATE exercise_runs SET after_json=?, completed_at=? WHERE user_id=?",
                                   (_json_dumps(ex.clean_answers(run["order"], "after", body.get("answers"))), now, uid))
                return {"run": _row_to_run(db.execute(read, (uid,)).fetchone())}

        try:
            return await run_in_threadpool(save)
        except ValueError as exc:
            raise HTTPException(400, str(exc))

    @r.get("/exercise/report")
    def exercise_report(request: Request) -> dict[str, Any]:
        """The owner's totals: sign-ups, starts and completions, each counted on its own."""
        if _resolve_user(request, accounts_mod).get("role") != "teacher":
            raise HTTPException(403, "Only the instructor can see these totals.")
        ids = getattr(accounts_mod, "member_ids", None)
        members = ids() if callable(ids) else None          # unknown is not zero
        with _db() as db:
            rows = db.execute("SELECT * FROM exercise_runs").fetchall()
        runs = [_row_to_run(r) for r in rows if members is None or r["user_id"] in members]
        return stand_aside_exercise.report(runs, None if members is None else len(members), None if members is None else sum(members.values()))

    @r.get("")
    def list_decisions(
        request: Request,
        mode: Optional[str] = Query(default=None),
        broker_account_id: Optional[str] = Query(default=None),
        status: Optional[str] = Query(default=None),
        symbol: Optional[str] = Query(default=None),
        limit: int = Query(default=50, ge=1, le=200),
        days: int = Query(default=90, ge=1, le=365),
    ) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        cutoff = time.time() - days * 86400.0
        # Stand Asides have their own list, so they never push a trade out of this one
        clauses = ["d.user_id = ?", "d.created_at >= ?", "d.stand_aside_json = ''"]
        params: list[Any] = [u["id"], cutoff]
        if mode and mode.strip().lower() != "all":
            clauses.append("d.account_mode = ?")
            params.append(_norm_mode(mode, strict=True))
        acct_filter = str(broker_account_id or "").strip()[:64]
        if acct_filter and acct_filter.lower() != "all":
            clauses.append("d.broker_account_id = ?")
            params.append(acct_filter)
        if status:
            clauses.append("d.status = ?")
            params.append(_norm_status(status))
        if symbol:
            clauses.append("UPPER(d.symbol) = UPPER(?)")
            params.append(symbol.strip()[:48])
        params.append(limit)
        sql = f"""
            SELECT d.*, r.process_score AS rev_score, r.detector_flags_json AS rev_flags,
                   r.serious_violations_json AS rev_serious, r.pnl AS rev_pnl,
                   r.r_multiple AS rev_r, r.reviewed_at AS rev_at
            FROM decision_records d
            LEFT JOIN decision_reviews r ON r.decision_id = d.id AND r.user_id = d.user_id
            WHERE {' AND '.join(clauses)}
            ORDER BY d.created_at DESC
            LIMIT ?
        """
        with _db() as db:
            rows = db.execute(sql, params).fetchall()
        items = []
        for row in rows:
            item = _row_to_decision(row)
            if row["rev_at"] is not None:
                item["review_summary"] = {
                    "process_score": row["rev_score"],
                    "detector_flags": _json_loads(row["rev_flags"], []),
                    "serious_violations": _json_loads(row["rev_serious"], []),
                    "pnl": row["rev_pnl"],
                    "r_multiple": row["rev_r"],
                    "reviewed_at": row["rev_at"],
                }
            else:
                item["review_summary"] = None
            items.append(item)
        return {"decisions": items, "count": len(items), "days": days}

    @r.get("/dna")
    def get_dna(
        request: Request,
        mode: str = Query(default="paper"),
        broker_account_id: Optional[str] = Query(default=None),
    ) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        return compute_dna_profile(u["id"], account_mode=mode, broker_account_id=broker_account_id)

    @r.get("/interventions")
    def get_interventions(request: Request) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        with _db() as db:
            rows = db.execute(
                "SELECT flag_key, enabled, updated_at FROM intervention_flags WHERE user_id=?",
                (u["id"],),
            ).fetchall()
        saved = {r["flag_key"]: {"enabled": bool(r["enabled"]), "updated_at": r["updated_at"]} for r in rows}
        flags = {}
        catalog = []
        for key, meta in INTERVENTION_CATALOG.items():
            en = saved[key]["enabled"] if key in saved else meta["default_enabled"]
            flags[key] = en
            catalog.append({**meta, "enabled": en, "updated_at": saved.get(key, {}).get("updated_at")})
        return {"flags": flags, "interventions": catalog}

    @r.post("/interventions")
    async def set_interventions(request: Request) -> dict[str, Any]:
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON body")
        if not isinstance(body, dict):
            raise HTTPException(400, "Send JSON object")

        updates: dict[str, bool] = {}
        if isinstance(body.get("flags"), dict):
            for k, v in body["flags"].items():
                if k not in INTERVENTION_CATALOG:
                    raise HTTPException(400, f"Unknown intervention flag: {k}")
                updates[k] = bool(v)
        elif "flag_key" in body:
            k = str(body.get("flag_key") or "")
            if k not in INTERVENTION_CATALOG:
                raise HTTPException(400, f"Unknown intervention flag: {k}")
            updates[k] = bool(body.get("enabled", True))
        else:
            raise HTTPException(400, "Send {flags: {...}} or {flag_key, enabled}")

        now = time.time()
        with _lock, _db() as db:
            for k, en in updates.items():
                db.execute(
                    """
                    INSERT INTO intervention_flags(user_id, flag_key, enabled, updated_at)
                    VALUES(?,?,?,?)
                    ON CONFLICT(user_id, flag_key) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at
                    """,
                    (u["id"], k, int(en), now),
                )
        return {"ok": True, **get_interventions(request)}

    @r.get("/{decision_id}")
    def get_decision(decision_id: str, request: Request) -> dict[str, Any]:
        u = _resolve_user(request, accounts_mod)
        with _db() as db:
            row = db.execute(
                "SELECT * FROM decision_records WHERE id=? AND user_id=?",
                (decision_id, u["id"]),
            ).fetchone()
            if not row:
                raise HTTPException(404, "Decision not found")
            ev_rows = db.execute(
                "SELECT * FROM decision_events WHERE decision_id=? AND user_id=? ORDER BY ts ASC, id ASC",
                (decision_id, u["id"]),
            ).fetchall()
            rev_row = db.execute(
                "SELECT * FROM decision_reviews WHERE decision_id=? AND user_id=?",
                (decision_id, u["id"]),
            ).fetchone()
        return {
            "decision": _row_to_decision(row),
            "events": [_row_to_event(e) for e in ev_rows],
            "review": _row_to_review(rev_row) if rev_row else None,
        }

    @r.post("/{decision_id}/events")
    async def append_event(decision_id: str, request: Request) -> dict[str, Any]:
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Send JSON body")
        if not isinstance(body, dict):
            raise HTTPException(400, "Send JSON object")
        event_type = str(body.get("event_type") or "").strip()[:64]
        if not event_type:
            raise HTTPException(400, "event_type is required")
        payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
        ts = _num(body.get("ts")) or time.time()

        with _lock, _db() as db:
            dec = db.execute(
                "SELECT id, account_mode, symbol, side, status, stand_aside_json FROM decision_records WHERE id=? AND user_id=?",
                (decision_id, u["id"]),
            ).fetchone()
            if not dec:
                raise HTTPException(404, "Decision not found")
            if dec["status"] == "wait":
                text = " ".join(str(payload.get("text") or "").split())[:stand_aside.MAX_NOTE]
                if event_type != "later_note" or not text or _json_loads(dec["stand_aside_json"], {}).get("reason") == "personal":
                    raise HTTPException(409, "A Stand Aside is locked. Only a later note can be added to it.")
                payload, ts = {"text": text}, time.time()
            cur = db.execute(
                """
                INSERT INTO decision_events(decision_id, user_id, account_mode, event_type, symbol, side, payload_json, ts)
                VALUES(?,?,?,?,?,?,?,?)
                """,
                (
                    decision_id, u["id"], dec["account_mode"], event_type,
                    str(body.get("symbol") or dec["symbol"])[:48],
                    _norm_side(body.get("side")) or dec["side"],
                    _json_dumps(payload), ts,
                ),
            )
            ev_id = int(cur.lastrowid)
            ev_row = db.execute("SELECT * FROM decision_events WHERE id=?", (ev_id,)).fetchone()
        return {"ok": True, "event": _row_to_event(ev_row)}

    @r.post("/{decision_id}/review")
    async def review_decision(decision_id: str, request: Request) -> dict[str, Any]:
        _same_origin(request)
        u = _resolve_user(request, accounts_mod)
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            raise HTTPException(400, "Send JSON object")

        reflection = str(body.get("reflection") or "").strip()[:4000]
        now = time.time()

        with _lock, _db() as db:
            row = db.execute(
                "SELECT * FROM decision_records WHERE id=? AND user_id=?",
                (decision_id, u["id"]),
            ).fetchone()
            if not row:
                raise HTTPException(404, "Decision not found")
            dec = _row_to_decision(row)
            if dec["status"] == "wait":
                raise HTTPException(409, "A Stand Aside is locked. It has a verdict, not a score or a result.")

            # Merge any updated trade snapshot (e.g. exit price, compact bars)
            if isinstance(body.get("trade_snapshot"), dict):
                merged = dict(dec["trade_snapshot"])
                merged.update(_sanitize_trade_snapshot(body["trade_snapshot"]))
                dec["trade_snapshot"] = merged
            if "exit" in body and _num(body.get("exit")) is not None:
                dec["trade_snapshot"]["exit"] = _num(body.get("exit"))
            if "close_reason" in body and isinstance(body.get("close_reason"), str):
                dec["trade_snapshot"]["close_reason"] = body["close_reason"].strip()[:64]
            if "pnl" in body and _num(body.get("pnl")) is not None:
                dec["trade_snapshot"]["pnl"] = _num(body.get("pnl"))
            if "r_multiple" in body and _num(body.get("r_multiple")) is not None:
                dec["trade_snapshot"]["r_multiple"] = _num(body.get("r_multiple"))

            # Mark closed if outcome/exit is provided and not a deliberate wait
            next_status = dec["status"]
            closed_at = dec["closed_at"]
            if body.get("status"):
                next_status = _norm_status(body.get("status"), default=next_status)
            elif dec["status"] != "wait" and (
                body.get("close_trade") is True
                or "exit" in body
                or "pnl" in body
                or "r_multiple" in body
                or dec["status"] in ("planned", "open")
            ):
                next_status = "closed"
            if next_status == "closed" and closed_at is None:
                closed_at = _num(body.get("closed_at")) or now
            dec["status"] = next_status
            dec["closed_at"] = closed_at

            db.execute(
                "UPDATE decision_records SET status=?, closed_at=?, trade_snapshot_json=? WHERE id=? AND user_id=?",
                (next_status, closed_at, _json_dumps(dec["trade_snapshot"]), decision_id, u["id"]),
            )

            ev_rows = db.execute(
                "SELECT * FROM decision_events WHERE decision_id=? AND user_id=? ORDER BY ts ASC, id ASC",
                (decision_id, u["id"]),
            ).fetchall()
            events = [_row_to_event(e) for e in ev_rows]

            prior_rows = db.execute(
                """
                SELECT d.*, r.pnl AS rev_pnl, r.r_multiple AS rev_r, r.reviewed_at AS rev_at
                FROM decision_records d
                LEFT JOIN decision_reviews r ON r.decision_id = d.id AND r.user_id = d.user_id
                WHERE d.user_id = ? AND d.account_mode = ? AND d.id != ? AND d.created_at <= ? AND d.stand_aside_json = ''
                ORDER BY d.created_at DESC
                LIMIT 40
                """,
                (u["id"], dec["account_mode"], decision_id, dec["created_at"]),
            ).fetchall()
            priors = []
            for pr in prior_rows:
                pdec = _row_to_decision(pr)
                pdec["pnl"] = pr["rev_pnl"] if pr["rev_pnl"] is not None else _num(pdec["trade_snapshot"].get("pnl"))
                pdec["r_multiple"] = pr["rev_r"] if pr["rev_r"] is not None else _num(pdec["trade_snapshot"].get("r_multiple"))
                pdec["reviewed_at"] = pr["rev_at"]
                priors.append(pdec)

            scored = score_decision(dec, events, prior_records=priors, review_input=body)
            db.execute(
                """
                INSERT INTO decision_reviews(
                    decision_id, user_id, account_mode, broker_account_id, process_score,
                    dimension_scores_json, detector_flags_json, serious_violations_json,
                    rubric_version, pnl, r_multiple, reflection, reviewed_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(decision_id) DO UPDATE SET
                    process_score=excluded.process_score,
                    broker_account_id=excluded.broker_account_id,
                    dimension_scores_json=excluded.dimension_scores_json,
                    detector_flags_json=excluded.detector_flags_json,
                    serious_violations_json=excluded.serious_violations_json,
                    rubric_version=excluded.rubric_version,
                    pnl=excluded.pnl,
                    r_multiple=excluded.r_multiple,
                    reflection=excluded.reflection,
                    reviewed_at=excluded.reviewed_at
                """,
                (
                    decision_id, u["id"], dec["account_mode"], dec.get("broker_account_id", ""),
                    scored["process_score"],
                    _json_dumps(scored["dimension_scores"]),
                    _json_dumps(scored["detector_flags"]),
                    _json_dumps(scored["serious_violations"]),
                    scored["rubric_version"], scored["pnl"], scored["r_multiple"],
                    reflection, now,
                ),
            )
            rev_row = db.execute("SELECT * FROM decision_reviews WHERE decision_id=?", (decision_id,)).fetchone()

        return {
            "ok": True,
            "review": _row_to_review(rev_row),
            "score": scored,
        }

    return r


def mount(app, accounts_mod=None) -> None:
    """Mount /api/decisions/* endpoints onto a FastAPI app."""
    init()
    app.include_router(build_router(accounts_mod))
