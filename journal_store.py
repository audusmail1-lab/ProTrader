"""Journal store: every closed paper trade, trade notes, day notes, weekly rules,
custom Playbooks, Missed Trades, universal MT4/MT5/cTrader/CSV statement imports,
and Academy Mentor Mode (cohort view + inline trade feedback + sharing opt-in).

Read-only with respect to trading: nothing here can place, change or close an order.
The database lives on the persistent disk (/var/data/journal.db) when it is mounted.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Any, Optional

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_FILLS_PER_USER = 20000
MAX_FILLS_PER_POST = 500
MAX_NOTES_PER_USER = 5000
MAX_PLAYBOOKS_PER_USER = 50
MAX_MISSED_PER_USER = 2000
MAX_IMPORTS_PER_COMMIT = 2000
MAX_IMPORT_BYTES = 2 * 1024 * 1024
WRITES_PER_MINUTE = 40
_lock = threading.Lock()
_writes: dict[str, list[float]] = {}

NUM_KEYS = ("volume", "entry", "exit", "pnl", "sl0", "tp0", "risk0", "r", "mx", "mn", "bal0", "spread0", "aria0")
INT_KEYS = ("openTime", "closeTime")
STR_KEYS = {"sym": 32, "pair": 32, "reason": 24, "tf": 8, "decisionId": 64, "setupName": 80}
NOTE_KEY = re.compile(
    r"^(trade:[A-Za-z0-9|@._:-]{1,120}|day:(?:[A-Za-z0-9._:-]{1,64}:)?\d{4}-\d{2}-\d{2}|rule:\d{4}-\d{2}-\d{2}"
    r"|review:[A-Za-z0-9._:-]{1,64}:[dwm]:\d{4}-\d{2}-\d{2})$"
)
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
ACCT_SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
TAG = re.compile(r"^[A-Za-z0-9 .,'/&()+-]{1,40}$")
FOLLOW = {"Yes", "Partly", "No"}
WHY = {"Target too far", "News", "Structure changed", "Fear", "Other"}
EXECUTION = {"Excellent", "Good", "Average", "Poor"}
FEELINGS = {"Calm", "Focused", "Cautious", "Anxious", "FOMO", "Frustrated", "Happy"}
PLAN_TF = ("1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w")
GRADES = {"A+", "A", "B", "C", "F"}
RATINGS = {"Excellent", "Good", "Needs work", "Rule breach", "Note"}
MISSED_REASONS = {"Hesitated", "Away from screen", "Missed limit", "Spread / news", "Distracted", "Early cancel", "Other"}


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
            CREATE TABLE IF NOT EXISTS fills(
                uid TEXT NOT NULL, k TEXT NOT NULL, close_time INTEGER NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY(uid, k)
            );
            CREATE INDEX IF NOT EXISTS fills_uid_time ON fills(uid, close_time);
            CREATE TABLE IF NOT EXISTS notes(
                uid TEXT NOT NULL, k TEXT NOT NULL, body TEXT NOT NULL,
                updated REAL NOT NULL, PRIMARY KEY(uid, k)
            );
            CREATE TABLE IF NOT EXISTS playbooks(
                uid TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
                updated REAL NOT NULL, PRIMARY KEY(uid, id)
            );
            CREATE TABLE IF NOT EXISTS missed_trades(
                uid TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY(uid, id)
            );
            CREATE INDEX IF NOT EXISTS missed_uid_ts ON missed_trades(uid, ts DESC);
            CREATE TABLE IF NOT EXISTS imported_fills(
                uid TEXT NOT NULL, acct_slug TEXT NOT NULL, acct_label TEXT NOT NULL,
                k TEXT NOT NULL, close_time INTEGER NOT NULL, body TEXT NOT NULL,
                PRIMARY KEY(uid, acct_slug, k)
            );
            CREATE INDEX IF NOT EXISTS imported_uid_time ON imported_fills(uid, acct_slug, close_time);
            CREATE TABLE IF NOT EXISTS mentor_feedback(
                id TEXT PRIMARY KEY, student_uid TEXT NOT NULL, trade_key TEXT NOT NULL,
                author_uid TEXT NOT NULL, author_name TEXT NOT NULL, author_role TEXT NOT NULL,
                rating TEXT, comment TEXT NOT NULL, created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mentor_fb_student ON mentor_feedback(student_uid, trade_key, created_at);
            CREATE TABLE IF NOT EXISTS mentor_sharing(
                uid TEXT PRIMARY KEY, share_enabled INTEGER NOT NULL DEFAULT 1,
                updated REAL NOT NULL
            );
        """)
        yield con
        con.commit()
    finally:
        con.close()


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, str):
        s = v.strip().replace("\u00a0", "").replace(" ", "").replace(",", "")
        s = s.replace("$", "").replace("€", "").replace("£", "").replace("−", "-")
        if not s or s in ("-", "--", "—", "n/a", "N/A"):
            return None
        v = s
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
    out["final"] = raw.get("final") is not False
    if raw.get("mode") in ("quick", "guided", "apex"):   # Quick, Guided and APEX Autonomous trades are tracked & compared
        out["mode"] = raw["mode"]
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
    if k.startswith("review:"):          # the trader's words on a day, week or month; the numbers are never stored
        if not isinstance(raw, dict):
            return None
        rv = {f: raw[f].strip()[:1000] for f in ("well", "fix", "rule") if isinstance(raw.get(f), str) and raw[f].strip()}
        return rv or None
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
    pbid = raw.get("playbookId")
    if isinstance(pbid, str) and SAFE_ID.fullmatch(pbid.strip()):
        out["playbookId"] = pbid.strip()
    cr = raw.get("checkedRules")
    if isinstance(cr, list):
        clean_cr = []
        for x in cr[:20]:
            if isinstance(x, str) and SAFE_ID.fullmatch(x.strip()) and x.strip() not in clean_cr:
                clean_cr.append(x.strip())
        if clean_cr:
            out["checkedRules"] = clean_cr
    pl = raw.get("plan")                       # a setup put on the ticket by "Apply to trade": its timeframe, the spread as a share of the stop, seconds from complete to sent
    if isinstance(pl, dict) and pl.get("tf") in PLAN_TF:
        keep: dict[str, Any] = {"tf": pl["tf"]}
        cost, lag = _num(pl.get("cost")), _num(pl.get("lag"))
        if cost is not None and 0 <= cost <= 100:
            keep["cost"] = round(cost, 3)
        if lag is not None and 0 <= lag <= 86400:
            keep["lag"] = int(lag)
        if pl.get("grade") in ("strong", "weak", "unknown"):      # what the playbook score said when it was applied
            keep["grade"] = pl["grade"]
        out["plan"] = keep
    if raw.get("grade") in GRADES:
        out["grade"] = raw["grade"]
    if raw.get("exec") in EXECUTION:
        out["exec"] = raw["exec"]
    for f in ("feelIn", "feelOut"):              # sent only by a trader who switched feelings on
        if raw.get(f) in FEELINGS:
            out[f] = raw[f]
    for f in ("noBook", "done"):                 # "none of my playbooks", and a finished review
        if raw.get(f) is True:
            out[f] = True
    return out or None


def clean_playbook(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    name = str(raw.get("name") or "").strip()[:64]
    if not name:
        return None
    pid = str(raw.get("id") or "").strip()
    if not pid or not SAFE_ID.fullmatch(pid):
        pid = "pb_" + secrets.token_hex(6)
    rules_raw = raw.get("rules") if isinstance(raw.get("rules"), list) else []
    rules = []
    for idx, r in enumerate(rules_raw[:20]):
        if isinstance(r, str):
            text = r.strip()[:120]
            if text:
                rules.append({"id": f"r{idx + 1}", "text": text, "required": True})
        elif isinstance(r, dict):
            text = str(r.get("text") or "").strip()[:120]
            if not text:
                continue
            rid = str(r.get("id") or f"r{idx + 1}").strip()
            if not SAFE_ID.fullmatch(rid):
                rid = f"r{idx + 1}"
            row = {"id": rid, "text": text, "required": r.get("required") is not False}
            if r.get("auto") is False:       # the trader wants to tick this one by hand
                row["auto"] = False
            rules.append(row)
    if not rules:
        return None
    markets_raw = raw.get("markets") if isinstance(raw.get("markets"), list) else []
    markets = [str(m).strip()[:20] for m in markets_raw[:12] if isinstance(m, str) and m.strip()]
    sessions_raw = raw.get("sessions") if isinstance(raw.get("sessions"), list) else []
    sessions = [str(s).strip()[:20] for s in sessions_raw[:8] if isinstance(s, str) and s.strip()]
    rr = _num(raw.get("minRR"))

    def lines(key: str, most: int, size: int) -> list[str]:
        v = raw.get(key)
        v = v.splitlines() if isinstance(v, str) else v if isinstance(v, list) else []
        return [str(x).strip()[:size] for x in v if str(x).strip()][:most]

    return {
        "process": lines("process", 8, 140),        # how to read the chart, in order
        "manage": lines("manage", 8, 140),          # what to do once in the trade
        "exit": lines("exit", 6, 140),              # when to get out
        "id": pid,
        "name": name,
        "description": str(raw.get("description") or "").strip()[:400],
        "timeframe": str(raw.get("timeframe") or "").strip()[:12],
        "markets": markets,
        "sessions": sessions,
        "minRR": round(max(0.1, min(20.0, rr)), 2) if rr is not None else 2.0,
        "color": str(raw.get("color") or "emerald").strip()[:16]
        if str(raw.get("color") or "emerald").strip() in ("emerald", "blue", "amber", "violet", "rose")
        else "emerald",
        "rules": rules,
        "updatedAt": int(time.time() * 1000),
    }


def clean_missed(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    pair = str(raw.get("pair") or raw.get("sym") or "").strip()[:32]
    if not pair:
        return None
    side = str(raw.get("side") or "buy").lower()
    if side not in ("buy", "sell"):
        side = "buy"
    mid = str(raw.get("id") or "").strip()
    if not mid or not SAFE_ID.fullmatch(mid):
        mid = "ms_" + secrets.token_hex(6)
    ts_raw = _num(raw.get("ts"))
    ts = int(ts_raw) if ts_raw and 0 < ts_raw < 1e14 else int(time.time() * 1000)
    est_r = _num(raw.get("estimatedR"))
    reason = str(raw.get("reason") or "Hesitated").strip()[:40]
    if reason not in MISSED_REASONS:
        reason = "Other"
    pbid = str(raw.get("playbookId") or "").strip()
    if pbid and not SAFE_ID.fullmatch(pbid):
        pbid = ""
    out: dict[str, Any] = {
        "id": mid,
        "ts": ts,
        "sym": str(raw.get("sym") or pair).strip()[:32],
        "pair": pair,
        "side": side,
        "tf": str(raw.get("tf") or "").strip()[:8],
        "playbookId": pbid or None,
        "reason": reason,
        "estimatedR": round(max(-5.0, min(25.0, est_r)), 2) if est_r is not None else None,
        "note": str(raw.get("note") or "").strip()[:600],
    }
    for k in ("entry", "sl", "tp"):
        v = _num(raw.get(k))
        if v is not None and v > 0:
            out[k] = v
    return out


# ── Universal MT4 / MT5 / cTrader / Generic CSV statement parser ────────────

_KNOWN_PREFIX = {
    "EURUSD": ("frxEURUSD", "EUR/USD"), "GBPUSD": ("frxGBPUSD", "GBP/USD"),
    "USDJPY": ("frxUSDJPY", "USD/JPY"), "USDCHF": ("frxUSDCHF", "USD/CHF"),
    "USDCAD": ("frxUSDCAD", "USD/CAD"), "AUDUSD": ("frxAUDUSD", "AUD/USD"),
    "NZDUSD": ("frxNZDUSD", "NZD/USD"), "EURGBP": ("frxEURGBP", "EUR/GBP"),
    "EURJPY": ("frxEURJPY", "EUR/JPY"), "GBPJPY": ("frxGBPJPY", "GBP/JPY"),
    "XAUUSD": ("frxXAUUSD", "XAU/USD"), "GOLD": ("frxXAUUSD", "XAU/USD"),
    "XAGUSD": ("frxXAGUSD", "XAG/USD"), "SILVER": ("frxXAGUSD", "XAG/USD"),
    "BTCUSD": ("cryBTCUSD", "BTC/USD"), "BTCUSDT": ("cryBTCUSD", "BTC/USD"),
    "ETHUSD": ("cryETHUSD", "ETH/USD"), "ETHUSDT": ("cryETHUSD", "ETH/USD"),
    "NAS100": ("OTC_NDX", "US Tech 100"), "USTEC": ("OTC_NDX", "US Tech 100"),
    "NDX": ("OTC_NDX", "US Tech 100"), "US100": ("OTC_NDX", "US Tech 100"),
    "US30": ("OTC_DJI", "Wall Street 30"), "DJ30": ("OTC_DJI", "Wall Street 30"),
    "SPX500": ("OTC_SPC", "US 500"), "US500": ("OTC_SPC", "US 500"),
    "GER40": ("OTC_GDAXI", "Germany 40"), "DE40": ("OTC_GDAXI", "Germany 40"),
}


def normalize_symbol(raw: str) -> tuple[str, str]:
    s = re.sub(r"[^A-Za-z0-9]", "", str(raw or "").upper())
    # strip common broker suffixes like .r, .pro, _SB, m
    base = re.sub(r"(PRO|RAW|ECN|STD|MIC|MINI|CASH|SB)$", "", s)
    if s in _KNOWN_PREFIX:
        return _KNOWN_PREFIX[s]
    if base in _KNOWN_PREFIX:
        return _KNOWN_PREFIX[base]
    # 6-letter FX pair with optional single-char suffix
    m6 = re.match(r"^([A-Z]{6})[A-Z]?$", base)
    if m6 and m6.group(1) in _KNOWN_PREFIX:
        return _KNOWN_PREFIX[m6.group(1)]
    if re.fullmatch(r"[A-Z]{6}", s):
        return ("frx" + s, f"{s[:3]}/{s[3:]}")
    if re.fullmatch(r"(XAU|XAG)[A-Z]{3}", s):
        return ("frx" + s, f"{s[:3]}/{s[3:]}")
    clean = str(raw or "UNKNOWN").strip()[:24]
    return (s[:32] or "UNKNOWN", clean)


def _parse_ts_ms(raw: Any) -> Optional[int]:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    num = _num(s)
    if num is not None and num > 1e8:
        return int(num if num > 1e11 else num * 1000)
    # Remove trailing timezone label like "UTC" or "EET" after full datetime
    s_norm = re.sub(r"\s+(UTC|GMT|EET|EEST|EST|EDT|CET|CEST)$", "", s, flags=re.I)
    s_norm = s_norm.replace("T", " ").replace("Z", "")
    fmts = (
        "%Y.%m.%d %H:%M:%S.%f", "%Y.%m.%d %H:%M:%S", "%Y.%m.%d %H:%M",
        "%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M",
        "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M",
        "%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M",
        "%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M",
        "%Y-%m-%d", "%Y.%m.%d",
    )
    for fmt in fmts:
        try:
            dt = datetime.strptime(s_norm.strip(), fmt).replace(tzinfo=timezone.utc)
            return int(dt.timestamp() * 1000)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


class _TableExtractor(HTMLParser):
    """Lightweight HTML table row extractor for MT4 / MT5 statements."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self._in_tr = False
        self._in_cell = False
        self._cur_row: list[str] = []
        self._cur_cell: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        if t == "tr":
            self._in_tr = True
            self._cur_row = []
        elif t in ("td", "th") and self._in_tr:
            self._in_cell = True
            self._cur_cell = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("td", "th") and self._in_cell:
            self._in_cell = False
            txt = " ".join("".join(self._cur_cell).split())
            self._cur_row.append(txt)
        elif t == "tr" and self._in_tr:
            self._in_tr = False
            if any(c for c in self._cur_row):
                self.rows.append(self._cur_row)

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._cur_cell.append(data)


def _slugify(label: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(label or "imported").lower()).strip("-")
    return (s or "imported")[:40]


def _make_import_fill(
    ticket: str, sym_raw: str, side_raw: str, vol: float,
    entry: float, exit_px: float, pnl_gross: float,
    open_ms: int, close_ms: int,
    sl: Optional[float] = None, tp: Optional[float] = None,
    comm: float = 0.0, swap: float = 0.0, fee: float = 0.0,
    net_override: Optional[float] = None, tf: str = "",
) -> Optional[dict]:
    side = "buy" if str(side_raw).strip().lower().startswith(("b", "long")) else (
        "sell" if str(side_raw).strip().lower().startswith(("s", "short")) else ""
    )
    if not side or vol <= 0 or entry <= 0 or exit_px <= 0 or close_ms <= 0:
        return None
    sym, pair = normalize_symbol(sym_raw)
    net = round(net_override if net_override is not None else (pnl_gross + comm + swap + fee), 2)
    tid = re.sub(r"[^A-Za-z0-9_-]", "", str(ticket or ""))[:28]
    if not tid:
        sig = f"{sym}|{side}|{vol}|{entry}|{exit_px}|{open_ms}|{close_ms}|{net}"
        tid = "imp_" + hashlib.sha1(sig.encode("utf-8")).hexdigest()[:12]
    reason = "Manual"
    if sl is not None and abs(exit_px - sl) <= max(1e-6, abs(entry) * 0.0002):
        reason = "Stop loss"
    elif tp is not None and abs(exit_px - tp) <= max(1e-6, abs(entry) * 0.0002):
        reason = "Take profit"
    out: dict[str, Any] = {
        "id": tid,
        "sym": sym,
        "pair": pair,
        "type": side,
        "volume": round(vol, 4),
        "entry": entry,
        "exit": exit_px,
        "pnl": net,
        "gross": round(pnl_gross, 2),
        "commission": round(comm, 2),
        "swap": round(swap, 2),
        "openTime": int(open_ms if open_ms > 0 else close_ms),
        "closeTime": int(close_ms),
        "reason": reason,
        "final": True,
        "mode": "guided",
        "fromImport": True,
    }
    if sl is not None and sl > 0:
        out["sl0"] = sl
    if tp is not None and tp > 0:
        out["tp0"] = tp
    if tf and re.fullmatch(r"(1m|5m|15m|30m|1h|4h|1d|1w)", tf.lower()):
        out["tf"] = tf.lower()
    return out


def _parse_mt4_html(rows: list[list[str]]) -> list[dict]:
    out: list[dict] = []
    in_closed = False
    for row in rows:
        joined = " ".join(row).lower()
        if "closed transactions" in joined:
            in_closed = True
            continue
        if in_closed and ("open trades" in joined or "working orders" in joined or "summary:" in joined or "closed p/l" in joined):
            break
        if len(row) < 13:
            continue
        t_type = row[2].strip().lower()
        if t_type not in ("buy", "sell"):
            continue
        open_ms = _parse_ts_ms(row[1])
        close_ms = _parse_ts_ms(row[8])
        vol = _num(row[3])
        entry = _num(row[5])
        sl = _num(row[6])
        tp = _num(row[7])
        exit_px = _num(row[9])
        if len(row) >= 14:
            comm = _num(row[10]) or 0.0
            swap = _num(row[12]) or 0.0
            gross = _num(row[13]) or 0.0
        else:
            comm = _num(row[10]) or 0.0
            swap = _num(row[11]) or 0.0
            gross = _num(row[12]) or 0.0
        if not (open_ms and close_ms and vol and entry and exit_px):
            continue
        rec = _make_import_fill(row[0], row[4], t_type, vol, entry, exit_px, gross, open_ms, close_ms, sl, tp, comm, swap)
        if rec:
            out.append(rec)
    return out


def _parse_mt5_html(rows: list[list[str]]) -> list[dict]:
    out: list[dict] = []
    in_positions = False
    for row in rows:
        joined = " ".join(row).lower()
        if joined.strip() == "positions":
            in_positions = True
            continue
        if in_positions and joined.strip() in ("orders", "deals", "open positions", "working orders", "results", "summary"):
            break
        if not in_positions or len(row) < 12:
            continue
        t_type = row[3].strip().lower()
        if t_type not in ("buy", "sell"):
            continue
        open_ms = _parse_ts_ms(row[0])
        vol = _num(row[4])
        entry = _num(row[5])
        sl = _num(row[6])
        tp = _num(row[7])
        close_ms = _parse_ts_ms(row[8])
        exit_px = _num(row[9])
        comm = _num(row[10]) or 0.0
        swap = _num(row[11]) or 0.0
        gross = _num(row[12]) if len(row) > 12 else (0.0)
        if gross is None:
            gross = 0.0
        if not (open_ms and close_ms and vol and entry and exit_px):
            continue
        rec = _make_import_fill(row[1], row[2], t_type, vol, entry, exit_px, gross, open_ms, close_ms, sl, tp, comm, swap)
        if rec:
            out.append(rec)
    return out


def _find_col(headers: list[str], candidates: tuple[str, ...]) -> Optional[int]:
    norm = [re.sub(r"[^a-z0-9]+", " ", h.lower()).strip() for h in headers]
    for c in candidates:
        for i, h in enumerate(norm):
            if h == c:
                return i
    for c in candidates:
        for i, h in enumerate(norm):
            if c in h:
                return i
    return None


def _parse_csv(text: str) -> tuple[str, list[dict]]:
    # Auto-detect delimiter (comma, semicolon, tab)
    sample = text[:4096]
    delim = ","
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
        delim = dialect.delimiter
    except Exception:
        if sample.count(";") > sample.count(","):
            delim = ";"
        elif sample.count("\t") > sample.count(","):
            delim = "\t"
    reader = list(csv.reader(io.StringIO(text.lstrip("\ufeff")), delimiter=delim))
    if len(reader) < 2:
        return ("csv", [])
    headers = reader[0]
    hlow = " ".join(headers).lower()
    is_ctrader = ("closing deal" in hlow or "closing price" in hlow or "opening direction" in hlow)
    fmt = "ctrader_csv" if is_ctrader else "csv"

    c_id = _find_col(headers, ("position id", "ticket", "deal id", "closing deal id", "order id", "id"))
    c_sym = _find_col(headers, ("symbol", "instrument", "pair", "market", "asset", "ticker"))
    c_side = _find_col(headers, ("opening direction", "direction", "side", "type", "action", "cmd"))
    c_vol = _find_col(headers, ("closing quantity", "volume", "lots", "lot", "quantity", "size", "qty"))
    c_entry = _find_col(headers, ("entry price", "open price", "opening price", "avg entry", "entry"))
    c_exit = _find_col(headers, ("closing price", "close price", "exit price", "exit"))
    c_sl = _find_col(headers, ("stop loss", "sl", "s/l", "initial sl"))
    c_tp = _find_col(headers, ("take profit", "tp", "t/p", "initial tp"))
    c_open = _find_col(headers, ("opening time", "open time", "entry time", "opened", "open date"))
    c_close = _find_col(headers, ("closing time", "close time", "exit time", "closed", "close date", "time", "date"))
    c_pnl = _find_col(headers, ("net usd", "net profit", "net pnl", "net", "profit", "pnl", "p l", "pl"))
    c_gross = _find_col(headers, ("gross usd", "gross profit", "gross pnl", "gross"))
    c_comm = _find_col(headers, ("commission", "comm", "fee", "fees"))
    c_swap = _find_col(headers, ("swap", "swaps", "rollover"))
    c_tf = _find_col(headers, ("timeframe", "tf"))

    if c_sym is None or c_side is None or c_entry is None or c_exit is None:
        return (fmt, [])

    out: list[dict] = []
    for row in reader[1:]:
        if not row or len(row) < 4:
            continue
        def get(idx: Optional[int]) -> str:
            return row[idx].strip() if idx is not None and idx < len(row) else ""

        side_s = get(c_side).lower()
        # cTrader CSV often writes "Closing direction" vs "Opening direction"
        if side_s not in ("buy", "sell", "long", "short") and not side_s.startswith(("buy", "sell", "long", "short")):
            continue
        vol = _num(get(c_vol)) if c_vol is not None else 0.01
        entry = _num(get(c_entry))
        exit_px = _num(get(c_exit))
        close_ms = _parse_ts_ms(get(c_close)) or _parse_ts_ms(get(c_open))
        open_ms = _parse_ts_ms(get(c_open)) or close_ms
        if not (vol and entry and exit_px and close_ms):
            continue
        net_val = _num(get(c_pnl))
        gross_val = _num(get(c_gross))
        comm_val = _num(get(c_comm)) or 0.0
        swap_val = _num(get(c_swap)) or 0.0
        if net_val is None and gross_val is not None:
            net_val = gross_val + comm_val + swap_val
        if gross_val is None and net_val is not None:
            gross_val = net_val - comm_val - swap_val
        if net_val is None:
            net_val = 0.0
            gross_val = 0.0
        rec = _make_import_fill(
            get(c_id), get(c_sym), side_s, vol, entry, exit_px, gross_val or 0.0,
            open_ms or close_ms, close_ms,
            _num(get(c_sl)), _num(get(c_tp)),
            comm_val, swap_val, net_override=net_val, tf=get(c_tf),
        )
        if rec:
            out.append(rec)
    return (fmt, out)


def parse_statement_import(filename: str, content: str, source_hint: str = "") -> dict[str, Any]:
    """Parse MT4 HTML, MT5 HTML, cTrader CSV, or generic CSV into normalized trade fills."""
    raw = str(content or "")
    if len(raw.encode("utf-8", errors="ignore")) > MAX_IMPORT_BYTES:
        return {"format": "unknown", "trades": [], "skipped": 0, "error": "File is too large (max 2 MB)."}
    low_name = str(filename or "").lower()
    low_head = raw[:8192].lower()
    is_html = low_name.endswith((".htm", ".html")) or ("<table" in low_head and "<tr" in low_head)
    trades: list[dict] = []
    fmt = "csv"

    if is_html:
        parser = _TableExtractor()
        parser.feed(raw)
        if "closed transactions" in low_head or source_hint == "mt4":
            fmt = "mt4_html"
            trades = _parse_mt4_html(parser.rows)
        if not trades and ("positions" in low_head or source_hint == "mt5"):
            fmt = "mt5_html"
            trades = _parse_mt5_html(parser.rows)
        if not trades:
            # Try both parsers as fallback
            mt5_try = _parse_mt5_html(parser.rows)
            mt4_try = _parse_mt4_html(parser.rows)
            if len(mt5_try) >= len(mt4_try) and mt5_try:
                fmt, trades = "mt5_html", mt5_try
            elif mt4_try:
                fmt, trades = "mt4_html", mt4_try
    else:
        fmt, trades = _parse_csv(raw)

    # Deduplicate inside the uploaded file
    seen = set()
    uniq: list[dict] = []
    for t in trades:
        k = fill_key(t)
        if k in seen:
            continue
        seen.add(k)
        uniq.append(t)
    uniq.sort(key=lambda x: x["closeTime"])
    return {
        "format": fmt,
        "trades": uniq[:MAX_IMPORTS_PER_COMMIT],
        "count": len(uniq),
        "skipped": max(0, len(trades) - len(uniq)),
    }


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


def _student_sharing_enabled(db: sqlite3.Connection, student_uid: str) -> bool:
    row = db.execute("SELECT share_enabled FROM mentor_sharing WHERE uid=?", (str(student_uid),)).fetchone()
    return True if row is None else bool(row["share_enabled"])


def _compute_cohort_summary(db: sqlite3.Connection, student_uid: str) -> dict[str, Any]:
    fills = [json.loads(x["body"]) for x in db.execute(
        "SELECT body FROM fills WHERE uid=? ORDER BY close_time", (student_uid,))]
    imp = [json.loads(x["body"]) for x in db.execute(
        "SELECT body FROM imported_fills WHERE uid=? ORDER BY close_time", (student_uid,))]
    # `fills` and `imp` are each sorted by close_time within their own query,
    # but concatenating them does not interleave the two by time — a student
    # with both paper fills and an imported statement would have the tail of
    # `all_t` dominated by whichever list comes second, not their most recent
    # trades overall. Sort once here so every "most recent N" slice below is
    # correct regardless of which source a trade came from.
    all_t = sorted(fills + imp, key=lambda t: int(t.get("closeTime") or 0))
    total_pnl = round(sum(float(t.get("pnl") or 0) for t in all_t), 2)
    wins = sum(1 for t in all_t if float(t.get("pnl") or 0) > 0)
    losses = sum(1 for t in all_t if float(t.get("pnl") or 0) < 0)
    n = len(all_t)
    last_ts = max((int(t.get("closeTime") or 0) for t in all_t), default=0)
    now_ms = int(time.time() * 1000)
    recent_3 = all_t[-3:]
    alerts = []
    if len(recent_3) == 3 and all(float(t.get("pnl") or 0) < 0 for t in recent_3):
        alerts.append("3 losses in a row")
    if any(t.get("sl0") is None for t in all_t[-10:]):
        alerts.append("No-stop trade")
    day_loss = sum(
        float(t.get("pnl") or 0) for t in all_t
        if now_ms - int(t.get("closeTime") or 0) < 86400 * 1000
    )
    if day_loss < -250:
        alerts.append("Heavy 24h dip")
    fb_cnt = db.execute("SELECT COUNT(*) FROM mentor_feedback WHERE student_uid=?", (student_uid,)).fetchone()[0]
    pb_cnt = db.execute("SELECT COUNT(*) FROM playbooks WHERE uid=?", (student_uid,)).fetchone()[0]
    return {
        "trades": n,
        "wins": wins,
        "losses": losses,
        "winRate": round(100 * wins / n) if n else 0,
        "netPnl": total_pnl,
        "lastTradeAt": last_ts,
        "alerts": alerts,
        "feedbackCount": fb_cnt,
        "playbookCount": pb_cnt,
    }


def export_user_data(user_id) -> dict:
    """Everything the journal keeps for one user (for the account data export)."""
    uid = str(user_id)
    with _db() as db:
        return {
            "paper": [json.loads(x["body"]) for x in db.execute("SELECT body FROM fills WHERE uid=? ORDER BY close_time", (uid,))],
            "notes": {x["k"]: json.loads(x["body"]) for x in db.execute("SELECT k, body FROM notes WHERE uid=?", (uid,))},
            "playbooks": [json.loads(x["body"]) for x in db.execute("SELECT body FROM playbooks WHERE uid=? ORDER BY updated DESC", (uid,))],
            "missed": [json.loads(x["body"]) for x in db.execute("SELECT body FROM missed_trades WHERE uid=? ORDER BY ts DESC", (uid,))],
            "imports": [
                {"acctSlug": x["acct_slug"], "acctLabel": x["acct_label"], "fill": json.loads(x["body"])}
                for x in db.execute("SELECT acct_slug, acct_label, body FROM imported_fills WHERE uid=? ORDER BY close_time", (uid,))
            ],
            "feedback": [dict(x) for x in db.execute(
                "SELECT id, student_uid, trade_key, author_uid, author_name, author_role, rating, comment, created_at "
                "FROM mentor_feedback WHERE student_uid=? OR author_uid=? ORDER BY created_at", (uid, uid))],
        }


def delete_user_data(user_id) -> int:
    """Delete every journal row for one user (account deletion)."""
    if user_id is None:
        return 0
    uid = str(user_id)
    with _db() as db:
        total = 0
        for t in ("fills", "notes", "playbooks", "missed_trades", "imported_fills"):
            total += max(0, db.execute(f"DELETE FROM {t} WHERE uid=?", (uid,)).rowcount or 0)
        total += max(0, db.execute("DELETE FROM mentor_feedback WHERE student_uid=? OR author_uid=?", (uid, uid)).rowcount or 0)
        total += max(0, db.execute("DELETE FROM mentor_sharing WHERE uid=?", (uid,)).rowcount or 0)
        return total


def mount(app: FastAPI, accounts_mod) -> APIRouter:
    r = APIRouter(prefix="/api/journal")

    def who_user(request: Request):
        try:
            u = accounts_mod.user_from_request(request)
        except Exception:
            u = None
        if not u:
            return None, JSONResponse({"error": "Sign in to keep your journal on the server."}, status_code=401)
        return u, None

    def who(request: Request):
        u, bad = who_user(request)
        if bad:
            return None, bad
        return str(u["id"]), None

    def check_origin(request: Request):
        fn = getattr(accounts_mod, "_same_origin", None)
        if fn and request.headers.get("origin"):
            fn(request)

    def _is_teacher(u: dict) -> bool:
        return str(u.get("role") or "").lower() == "teacher"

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
        check_origin(request)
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
        check_origin(request)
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

    # ── Playbooks ───────────────────────────────────────────────────────────
    @r.get("/playbooks", include_in_schema=False)
    def get_playbooks(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        with _db() as db:
            rows = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM playbooks WHERE uid=? ORDER BY updated DESC", (uid,))]
        return JSONResponse({"playbooks": rows}, headers={"Cache-Control": "no-store"})

    @r.post("/playbooks", include_in_schema=False)
    async def save_playbook(request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        pb = clean_playbook(body)
        if not pb:
            return JSONResponse({"error": "Playbook needs a name and at least one rule."}, status_code=400)
        with _db() as db:
            exists = db.execute("SELECT 1 FROM playbooks WHERE uid=? AND id=?", (uid, pb["id"])).fetchone()
            cnt = db.execute("SELECT COUNT(*) FROM playbooks WHERE uid=?", (uid,)).fetchone()[0]
            if not exists and cnt >= MAX_PLAYBOOKS_PER_USER:
                return JSONResponse({"error": f"Maximum {MAX_PLAYBOOKS_PER_USER} playbooks reached."}, status_code=400)
            db.execute("INSERT OR REPLACE INTO playbooks(uid, id, body, updated) VALUES(?,?,?,?)",
                       (uid, pb["id"], json.dumps(pb, separators=(",", ":")), time.time()))
        return {"ok": True, "playbook": pb}

    @r.delete("/playbooks/{pb_id}", include_in_schema=False)
    def del_playbook(pb_id: str, request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if not SAFE_ID.fullmatch(pb_id):
            return JSONResponse({"error": "Invalid playbook ID."}, status_code=400)
        with _db() as db:
            db.execute("DELETE FROM playbooks WHERE uid=? AND id=?", (uid, pb_id))
        return {"ok": True}

    # ── Missed trades ───────────────────────────────────────────────────────
    @r.get("/missed", include_in_schema=False)
    def get_missed(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        with _db() as db:
            rows = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM missed_trades WHERE uid=? ORDER BY ts DESC LIMIT 500", (uid,))]
        return JSONResponse({"missed": rows}, headers={"Cache-Control": "no-store"})

    @r.post("/missed", include_in_schema=False)
    async def save_missed(request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        ms = clean_missed(body)
        if not ms:
            return JSONResponse({"error": "Enter a market pair."}, status_code=400)
        with _db() as db:
            exists = db.execute("SELECT 1 FROM missed_trades WHERE uid=? AND id=?", (uid, ms["id"])).fetchone()
            cnt = db.execute("SELECT COUNT(*) FROM missed_trades WHERE uid=?", (uid,)).fetchone()[0]
            if not exists and cnt >= MAX_MISSED_PER_USER:
                return JSONResponse({"error": "Missed trade limit reached."}, status_code=400)
            db.execute("INSERT OR REPLACE INTO missed_trades(uid, id, ts, body) VALUES(?,?,?,?)",
                       (uid, ms["id"], ms["ts"], json.dumps(ms, separators=(",", ":"))))
        return {"ok": True, "missed": ms}

    @r.delete("/missed/{mid}", include_in_schema=False)
    def del_missed(mid: str, request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if not SAFE_ID.fullmatch(mid):
            return JSONResponse({"error": "Invalid missed trade ID."}, status_code=400)
        with _db() as db:
            db.execute("DELETE FROM missed_trades WHERE uid=? AND id=?", (uid, mid))
        return {"ok": True}

    # ── Universal Statement Importer ────────────────────────────────────────
    @r.get("/imports", include_in_schema=False)
    def get_imports(request: Request):
        uid, bad = who(request)
        if bad:
            return bad
        with _db() as db:
            accts: dict[str, dict[str, Any]] = {}
            fills_by_acct: dict[str, list[dict]] = {}
            for row in db.execute(
                "SELECT acct_slug, acct_label, body FROM imported_fills WHERE uid=? ORDER BY close_time, k", (uid,)
            ):
                slug = row["acct_slug"]
                if slug not in accts:
                    accts[slug] = {"slug": slug, "label": row["acct_label"], "count": 0}
                    fills_by_acct[slug] = []
                accts[slug]["count"] += 1
                fills_by_acct[slug].append(json.loads(row["body"]))
        return JSONResponse({"accounts": list(accts.values()), "fillsByAccount": fills_by_acct}, headers={"Cache-Control": "no-store"})

    @r.post("/import/preview", include_in_schema=False)
    async def import_preview(request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        filename = str(body.get("filename") or "statement.csv")[:120]
        content = str(body.get("content") or "")
        hint = str(body.get("source") or "").lower()
        parsed = parse_statement_import(filename, content, hint)
        if parsed.get("error"):
            return JSONResponse({"error": parsed["error"]}, status_code=400)
        slug = _slugify(body.get("accountLabel") or os.path.splitext(filename)[0] or "imported")
        with _db() as db:
            existing = {x["k"] for x in db.execute(
                "SELECT k FROM imported_fills WHERE uid=? AND acct_slug=?", (uid, slug))}
        dups = sum(1 for t in parsed["trades"] if fill_key(t) in existing)
        return {
            "format": parsed["format"],
            "accountSlug": slug,
            "total": len(parsed["trades"]),
            "duplicates": dups,
            "newCount": max(0, len(parsed["trades"]) - dups),
            "sample": parsed["trades"][:8],
        }

    @r.post("/import/commit", include_in_schema=False)
    async def import_commit(request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        label = str(body.get("accountLabel") or "Imported Broker").strip()[:48] or "Imported Broker"
        slug = _slugify(body.get("accountSlug") or label)
        if not ACCT_SLUG.fullmatch(slug):
            return JSONResponse({"error": "Invalid account name."}, status_code=400)
        if isinstance(body.get("content"), str) and body["content"].strip():
            parsed = parse_statement_import(str(body.get("filename") or "statement.csv"), body["content"], str(body.get("source") or ""))
            if parsed.get("error"):
                return JSONResponse({"error": parsed["error"]}, status_code=400)
            trades = parsed["trades"]
            fmt = parsed["format"]
        else:
            raw_t = body.get("trades") if isinstance(body.get("trades"), list) else []
            trades = [f for f in (clean_fill(x) for x in raw_t[:MAX_IMPORTS_PER_COMMIT]) if f]
            fmt = str(body.get("format") or "csv")[:24]
        if not trades:
            return JSONResponse({"error": "No valid closed trades found in that file."}, status_code=400)
        stored = 0
        dups = 0
        with _db() as db:
            have = db.execute("SELECT COUNT(*) FROM imported_fills WHERE uid=?", (uid,)).fetchone()[0]
            for f in trades:
                k = fill_key(f)
                if db.execute("SELECT 1 FROM imported_fills WHERE uid=? AND acct_slug=? AND k=?", (uid, slug, k)).fetchone():
                    dups += 1
                    continue
                if have >= MAX_FILLS_PER_USER:
                    break
                db.execute(
                    "INSERT INTO imported_fills(uid, acct_slug, acct_label, k, close_time, body) VALUES(?,?,?,?,?,?)",
                    (uid, slug, label, k, f["closeTime"], json.dumps(f, separators=(",", ":"))),
                )
                have += 1
                stored += 1
        return {"ok": True, "format": fmt, "accountSlug": slug, "accountLabel": label, "stored": stored, "duplicates": dups}

    @r.delete("/imports/{acct_slug}", include_in_schema=False)
    def del_import_account(acct_slug: str, request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        if not ACCT_SLUG.fullmatch(acct_slug):
            return JSONResponse({"error": "Invalid imported account."}, status_code=400)
        with _db() as db:
            deleted = db.execute("DELETE FROM imported_fills WHERE uid=? AND acct_slug=?", (uid, acct_slug)).rowcount or 0
        return {"ok": True, "deleted": deleted}

    # ── Academy Mentor Mode ─────────────────────────────────────────────────
    @r.get("/mentor/students", include_in_schema=False)
    def mentor_students(request: Request):
        u, bad = who_user(request)
        if bad:
            return bad
        if not _is_teacher(u):
            return JSONResponse({"error": "Mentor cohort view is for Academy instructors."}, status_code=403)
        list_fn = getattr(accounts_mod, "list_academy_students", None)
        students = list_fn() if callable(list_fn) else []
        out = []
        with _db() as db:
            for s in students:
                suid = str(s["id"])
                if not _student_sharing_enabled(db, suid):
                    continue
                summary = _compute_cohort_summary(db, suid)
                out.append({**s, **summary})
        return JSONResponse({"students": out}, headers={"Cache-Control": "no-store"})

    @r.get("/mentor/student/{student_uid}", include_in_schema=False)
    def mentor_student_detail(student_uid: str, request: Request):
        u, bad = who_user(request)
        if bad:
            return bad
        if not _is_teacher(u):
            return JSONResponse({"error": "Mentor view is for Academy instructors."}, status_code=403)
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", student_uid):
            return JSONResponse({"error": "Invalid student ID."}, status_code=400)
        get_fn = getattr(accounts_mod, "get_user_by_id", None)
        stu = None
        if callable(get_fn):
            try:
                stu = get_fn(int(student_uid)) if student_uid.isdigit() else None
            except Exception:
                stu = None
        with _db() as db:
            if not _student_sharing_enabled(db, student_uid):
                return JSONResponse({"error": "This student has paused Academy journal sharing."}, status_code=403)
            fills = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM fills WHERE uid=? ORDER BY close_time, k", (student_uid,))]
            notes = {x["k"]: {f: v for f, v in json.loads(x["body"]).items() if f not in ("feelIn", "feelOut")}      # feelings stay with the trader
                     for x in db.execute("SELECT k, body FROM notes WHERE uid=?", (student_uid,))}
            pbs = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM playbooks WHERE uid=? ORDER BY updated DESC", (student_uid,))]
            missed = [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM missed_trades WHERE uid=? ORDER BY ts DESC LIMIT 500", (student_uid,))]
            accts: dict[str, dict[str, Any]] = {}
            fills_by_acct: dict[str, list[dict]] = {}
            for row in db.execute(
                "SELECT acct_slug, acct_label, body FROM imported_fills WHERE uid=? ORDER BY close_time, k", (student_uid,)
            ):
                sl = row["acct_slug"]
                if sl not in accts:
                    accts[sl] = {"slug": sl, "label": row["acct_label"], "count": 0}
                    fills_by_acct[sl] = []
                accts[sl]["count"] += 1
                fills_by_acct[sl].append(json.loads(row["body"]))
            fb = [dict(x) for x in db.execute(
                "SELECT id, student_uid, trade_key, author_uid, author_name, author_role, rating, comment, created_at "
                "FROM mentor_feedback WHERE student_uid=? ORDER BY created_at", (student_uid,))]
        stu_info = {
            "id": student_uid,
            "name": (stu or {}).get("name") or f"Student {student_uid}",
            "email": (stu or {}).get("email") or "",
        }
        return JSONResponse({
            "student": stu_info,
            "paper": fills,
            "notes": notes,
            "playbooks": pbs,
            "missed": missed,
            "imports": {"accounts": list(accts.values()), "fillsByAccount": fills_by_acct},
            "feedback": fb,
        }, headers={"Cache-Control": "no-store"})

    @r.get("/mentor/feedback", include_in_schema=False)
    def my_mentor_feedback(request: Request):
        u, bad = who_user(request)
        if bad:
            return bad
        uid = str(u["id"])
        with _db() as db:
            fb = [dict(x) for x in db.execute(
                "SELECT id, student_uid, trade_key, author_uid, author_name, author_role, rating, comment, created_at "
                "FROM mentor_feedback WHERE student_uid=? ORDER BY created_at", (uid,))]
            share = _student_sharing_enabled(db, uid)
        return JSONResponse({"feedback": fb, "shareEnabled": share}, headers={"Cache-Control": "no-store"})

    @r.post("/mentor/feedback", include_in_schema=False)
    async def post_mentor_feedback(request: Request):
        check_origin(request)
        u, bad = who_user(request)
        if bad:
            return bad
        uid = str(u["id"])
        if _limited(uid):
            return JSONResponse({"error": "Posting too often."}, status_code=429)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        is_t = _is_teacher(u)
        student_uid = str(body.get("studentUid") or ("" if is_t else uid)).strip()
        if not student_uid or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", student_uid):
            return JSONResponse({"error": "Invalid student ID."}, status_code=400)
        if not is_t and student_uid != uid:
            return JSONResponse({"error": "Students can only reply on their own journal."}, status_code=403)
        trade_key = str(body.get("tradeKey") or "").strip()[:140]
        if not trade_key or not re.fullmatch(r"[A-Za-z0-9|@._:-]{1,140}", trade_key):
            return JSONResponse({"error": "Invalid trade reference."}, status_code=400)
        comment = str(body.get("comment") or "").strip()[:2000]
        if not comment:
            return JSONResponse({"error": "Write a comment first."}, status_code=400)
        rating = str(body.get("rating") or "").strip() if is_t else ""
        if rating and rating not in RATINGS:
            rating = "Note"
        with _db() as db:
            if is_t and not _student_sharing_enabled(db, student_uid):
                return JSONResponse({"error": "This student has paused Academy journal sharing."}, status_code=403)
            fid = "mf_" + secrets.token_hex(8)
            now = time.time()
            db.execute(
                "INSERT INTO mentor_feedback(id, student_uid, trade_key, author_uid, author_name, author_role, rating, comment, created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    fid, student_uid, trade_key, uid,
                    str(u.get("name") or u.get("email") or ("Instructor" if is_t else "Student"))[:80],
                    "teacher" if is_t else "student",
                    rating or None, comment, now,
                ),
            )
        return {
            "ok": True,
            "item": {
                "id": fid, "student_uid": student_uid, "trade_key": trade_key,
                "author_uid": uid,
                "author_name": str(u.get("name") or u.get("email") or ("Instructor" if is_t else "Student"))[:80],
                "author_role": "teacher" if is_t else "student",
                "rating": rating or None, "comment": comment, "created_at": now,
            },
        }

    @r.post("/mentor/sharing", include_in_schema=False)
    async def set_mentor_sharing(request: Request):
        check_origin(request)
        uid, bad = who(request)
        if bad:
            return bad
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        enabled = bool(body.get("shareEnabled", True))
        with _db() as db:
            db.execute("INSERT OR REPLACE INTO mentor_sharing(uid, share_enabled, updated) VALUES(?,?,?)",
                       (uid, 1 if enabled else 0, time.time()))
        return {"ok": True, "shareEnabled": enabled}

    app.include_router(r)
    return r
