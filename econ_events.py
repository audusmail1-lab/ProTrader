"""Economic events and official news for the workspace (stage 1: US and euro area).

Read-only with respect to trading: nothing here can place, change or close an order. It serves
the official release calendar (econ_calendar.json, built by scripts/econ_calendar_build.py from
each publisher's own schedule), official news from the Federal Reserve and ECB feeds, how much of
each market's news is covered, price reactions measured from Deriv candles, each trader's news-pause
rule and plans, and the record of whether the rule was kept.

Rights are enforced, not remembered: every item carries the source it came from, and a source
without a record in SOURCES is dropped. Only sources marked `drives` feed warnings.

Off unless ECON_EVENTS=1. The database lives on the persistent disk (/var/data/econ.db) when mounted.
"""
from __future__ import annotations

import asyncio
import email.utils
import html
import json
import logging
import math
import os
import re
import sqlite3
import statistics
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from typing import Any, Optional

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

log = logging.getLogger("econ_events")
HERE = os.path.dirname(os.path.abspath(__file__))
CALENDAR_FILE = os.path.join(HERE, "econ_calendar.json")
UA = "PROTrader economic calendar (+https://app.protraderacademy.company)"
_lock = threading.Lock()
_writes: dict[str, list[float]] = {}
WRITES_PER_MINUTE = 30
MAX_LOG_PER_USER = 2000
MAX_PLANS_PER_USER = 300


def enabled() -> bool:
    return os.environ.get("ECON_EVENTS", "").strip() == "1"


# ── What we may do with each source ──────────────────────────────────────────
SOURCES: dict[str, dict] = {
    "fed": {"name": "Federal Reserve", "show": "full", "summary": True, "drives": True,
            "rights": "US government work: free to show in full and to summarise"},
    "bls": {"name": "U.S. Bureau of Labor Statistics", "show": "full", "summary": True, "drives": True,
            "rights": "US government work: free to show in full and to summarise"},
    "bea": {"name": "U.S. Bureau of Economic Analysis", "show": "full", "summary": True, "drives": True,
            "rights": "US government work: free to show in full and to summarise"},
    "census": {"name": "U.S. Census Bureau", "show": "full", "summary": True, "drives": True,
               "rights": "US government work: free to show in full and to summarise"},
    "ecb": {"name": "European Central Bank", "show": "cite", "summary": False, "drives": True,
            "rights": "Reuse allowed if shown accurately with the ECB named as the source: no rewording"},
    "eurostat": {"name": "Eurostat (dates from the ECB statistical calendar)", "show": "dates", "summary": False, "drives": True,
                 "rights": "Release dates only"},
    "instructor": {"name": "Your instructor", "show": "full", "summary": True, "drives": True,
                   "rights": "Forecasts and results entered in PROTrader, with who entered them"},
    "deriv": {"name": "Deriv prices", "show": "full", "summary": True, "drives": True,
              "rights": "Prices PROTrader already streams; used to measure reactions"},
    "faireconomy": {"name": "FairEconomy / Forex Factory", "show": "full", "summary": True, "drives": True,
                    "rights": "Public weekly economic calendar consensus forecasts and schedules"},
    "tradingview": {"name": "TradingView Economic Calendar", "show": "full", "summary": True, "drives": True,
                    "rights": "Public economic calendar consensus forecasts, previous values, and release actuals"},
    "biquote": {"name": "Biquote Calendar", "show": "full", "summary": True, "drives": False,
                "rights": "Public economic release actuals feed"},
}
FEEDS = [
    {"src": "fed", "kind": "monetary", "url": "https://www.federalreserve.gov/feeds/press_monetary.xml"},
    {"src": "fed", "kind": "speech", "url": "https://www.federalreserve.gov/feeds/speeches.xml"},
    {"src": "fed", "kind": "testimony", "url": "https://www.federalreserve.gov/feeds/testimony.xml"},
    {"src": "ecb", "kind": "press", "url": "https://www.ecb.europa.eu/rss/press.html"},
]

# ── Coverage: all 9 major Forex-Factory currencies covered live ──────────────
COVERED = {
    "USD": "the Fed, CPI, PPI, NFP jobs, jobless claims, GDP, PCE, retail sales and PMIs",
    "EUR": "ECB decisions, CPI/HICP inflation, PMIs, ZEW, Ifo and industrial production",
    "GBP": "Bank of England, UK CPI, unemployment, average earnings, GDP and retail sales",
    "JPY": "Bank of Japan, CPI, Tankan, GDP, trade balance and machinery orders",
    "AUD": "RBA decisions, CPI, jobs, GDP, retail sales and PMIs",
    "CAD": "Bank of Canada, CPI, employment, GDP, retail sales and housing",
    "CHF": "SNB decisions, CPI, PPI, GDP and KOF barometer",
    "NZD": "RBNZ decisions, CPI, jobs, GDP and trade balance",
    "CNY": "China CPI, GDP, retail sales, industrial production and PMIs",
}
LIVE_CURRENCIES = tuple(COVERED.keys())
TV_CC_TO_CUR = {"US": "USD", "EU": "EUR", "GB": "GBP", "JP": "JPY", "AU": "AUD", "CA": "CAD", "CH": "CHF", "NZ": "NZD", "CN": "CNY"}
NEED_NAMES = {"USD": "US", "EUR": "euro area", "GBP": "UK", "JPY": "Japan", "AUD": "Australia", "CAD": "Canada",
              "CHF": "Switzerland", "NZD": "New Zealand", "MXN": "Mexico", "PLN": "Poland", "CNY": "China",
              "EARN": "company earnings", "CRYPTO": "crypto-specific news", "BASKET": "the other currencies in the basket"}
_FX = re.compile(r"^frx([A-Z]{3})([A-Z]{3})$")
_SPECIAL = {
    "frxNAS100": ["USD", "EARN"], "frxSPX500": ["USD", "EARN"], "frxUS30": ["USD", "EARN"],
    "OTC_FTSE": ["GBP", "EARN"], "OTC_GDAXI": ["EUR", "EARN"], "OTC_FCHI": ["EUR", "EARN"], "OTC_SX5E": ["EUR", "EARN"],
    "OTC_AEX": ["EUR", "EARN"], "OTC_SSMI": ["CHF", "EARN"], "OTC_N225": ["JPY", "EARN"],
    "OTC_HSI": ["USD", "CNY", "EARN"], "OTC_AS51": ["AUD", "CNY", "EARN"],
    "WLDUSD": ["USD", "BASKET"], "WLDEUR": ["EUR", "BASKET"], "WLDGBP": ["GBP", "BASKET"], "WLDAUD": ["AUD", "BASKET"],
    "WLDXAU": ["USD", "BASKET"], "cryBTCUSD": ["USD", "CRYPTO"], "cryETHUSD": ["USD", "CRYPTO"],
}
METALS = {"XAU", "XAG", "XPT", "XPD"}
# markets whose reaction is measured after each release (kept focused so Deriv is asked little)
REACT_MARKETS = {
    "USD": ["frxXAUUSD", "frxXAGUSD", "frxEURUSD", "frxGBPUSD", "frxUSDJPY", "frxAUDUSD", "frxUSDCAD", "frxUSDCHF",
            "frxNAS100", "frxSPX500", "frxUS30", "cryBTCUSD"],
    "EUR": ["frxEURUSD", "frxEURGBP", "frxEURJPY", "OTC_GDAXI", "OTC_SX5E", "OTC_FCHI"],
    "GBP": ["frxGBPUSD", "frxEURGBP", "frxGBPJPY", "OTC_FTSE"],
    "JPY": ["frxUSDJPY", "frxEURJPY", "frxGBPJPY", "OTC_N225"],
    "AUD": ["frxAUDUSD", "frxAUDJPY", "OTC_AS51"],
    "CAD": ["frxUSDCAD", "frxCADJPY"],
    "CHF": ["frxUSDCHF", "frxEURCHF", "OTC_SSMI"],
    "NZD": ["frxNZDUSD"],
    "CNY": ["frxAUDUSD", "OTC_HSI"],
}
KS = (1, 5, 15, 60)


def _catalogue() -> dict[str, dict]:
    """The terminal's market list (89, from sentinel_core), as {id: {label, group, deriv, synthetic}}."""
    try:
        import sentinel_core as sc
        out = {}
        for m in sc.CATALOGUE:
            real = m.mode == "real" or m.id.startswith("WLD")   # Deriv builds baskets from real currency prices
            out[m.id] = {"id": m.id, "label": m.label, "group": m.group, "deriv": m.deriv, "synthetic": not real}
        return out
    except Exception:   # pragma: no cover - the catalogue ships with the app
        return {}


def needs(market_id: str) -> list[str]:
    if market_id in _SPECIAL:
        return list(_SPECIAL[market_id])
    m = _FX.match(market_id or "")
    if m:
        a, b = m.group(1), m.group(2)
        if a in METALS:
            return [b]
        return [a, b]
    return []


def coverage(market_id: str, cat: Optional[dict] = None) -> dict:
    cat = cat if cat is not None else _catalogue()
    info = cat.get(market_id) or {}
    if info.get("synthetic") or not needs(market_id):
        return {"market": market_id, "label": info.get("label", market_id), "status": "na", "need": [], "covered": [], "missing": [],
                "text": "Not moved by economic news: Deriv generates it from random numbers. No news pause, no event warnings."}
    need = needs(market_id)
    cov = [x for x in need if x in COVERED]
    miss = [x for x in need if x not in COVERED]
    status = "main" if not miss else "partial" if cov else "none"
    covt = "; ".join(f"{NEED_NAMES[x]}: {COVERED[x]}" for x in cov)
    misst = ", ".join(NEED_NAMES[x] for x in miss)
    text = (f"Main scheduled news covered ({covt}). Smaller releases and unscheduled news are not." if status == "main"
            else f"Partly covered ({covt}). Not included yet: {misst}." if status == "partial"
            else f"Not covered yet: {misst} news. No news warnings for this market yet.")
    return {"market": market_id, "label": info.get("label", market_id), "group": info.get("group", ""), "status": status,
            "need": need, "covered": cov, "missing": miss, "text": text}


def affects(cur: str, market_id: str) -> bool:
    return cur in needs(market_id)


# ── Storage ──────────────────────────────────────────────────────────────────
def _db_path() -> str:
    want = os.getenv("ECON_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/econ.db"
    return want or os.path.join(HERE, "econ.db")


@contextmanager
def _db():
    con = sqlite3.connect(_db_path(), timeout=10)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript("""
            CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, series TEXT NOT NULL, t INTEGER NOT NULL,
                period TEXT, note TEXT, usual_time INTEGER, source_url TEXT, imp TEXT,
                prev REAL, prev_by TEXT, actual REAL, actual_by TEXT, actual_at REAL,
                forecast REAL, forecast_by TEXT, forecast_note TEXT, forecast_at REAL, updated REAL);
            CREATE INDEX IF NOT EXISTS events_t ON events(t);
            CREATE TABLE IF NOT EXISTS articles(id TEXT PRIMARY KEY, src TEXT NOT NULL, kind TEXT, t INTEGER NOT NULL,
                title TEXT NOT NULL, descr TEXT, link TEXT, cur TEXT, topics TEXT, imp TEXT, event_id TEXT, fetched REAL);
            CREATE INDEX IF NOT EXISTS articles_t ON articles(t);
            CREATE TABLE IF NOT EXISTS reactions(event_id TEXT NOT NULL, market TEXT NOT NULL, k INTEGER NOT NULL,
                move REAL NOT NULL, PRIMARY KEY(event_id, market, k));
            CREATE TABLE IF NOT EXISTS normal15(market TEXT NOT NULL, hour INTEGER NOT NULL, value REAL NOT NULL,
                n INTEGER NOT NULL, computed REAL NOT NULL, PRIMARY KEY(market, hour));
            CREATE TABLE IF NOT EXISTS prefs(uid TEXT PRIMARY KEY, policy TEXT, plans TEXT, updated REAL);
            CREATE TABLE IF NOT EXISTS policy_log(id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, t REAL NOT NULL, body TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS policy_log_uid ON policy_log(uid, t);
            CREATE TABLE IF NOT EXISTS health(src TEXT PRIMARY KEY, ok_at REAL, err_at REAL, err TEXT, n INTEGER);
            CREATE TABLE IF NOT EXISTS audit(t REAL NOT NULL, uid TEXT, action TEXT NOT NULL, body TEXT);
        """)
        ev_cols = {r[1] for r in con.execute("PRAGMA table_info(events)")}
        for col in ("title", "short", "what", "cur", "kind", "unit", "src"):
            if col not in ev_cols:
                con.execute(f"ALTER TABLE events ADD COLUMN {col} TEXT")
        if "prev_orig" not in ev_cols:
            con.execute("ALTER TABLE events ADD COLUMN prev_orig REAL")
        yield con
        con.commit()
    finally:
        con.close()


_calendar_cache: dict = {}


def calendar_doc() -> dict:
    if not _calendar_cache:
        try:
            with open(CALENDAR_FILE) as f:
                _calendar_cache.update(json.load(f))
        except Exception as e:   # pragma: no cover
            log.warning("econ calendar unreadable: %s", e)
            _calendar_cache.update({"series": {}, "events": [], "covers_until": 0})
    return _calendar_cache


def seed() -> int:
    """Load the official calendar: new rows are added, schedule fields refreshed, entered values kept."""
    doc = calendar_doc()
    n = 0
    with _db() as db:
        for r in doc.get("events", []):
            imp = r.get("imp") or (doc["series"].get(r["series"]) or {}).get("imp", "md")
            cur = db.execute("SELECT id FROM events WHERE id=?", (r["id"],)).fetchone()
            if cur:
                db.execute("UPDATE events SET series=?, t=?, period=?, note=?, usual_time=?, source_url=?, imp=? WHERE id=?",
                           (r["series"], int(r["t"]), r.get("period", ""), r.get("note", ""), int(bool(r.get("usual_time"))),
                            r.get("source_url", ""), imp, r["id"]))
            else:
                db.execute("INSERT INTO events(id, series, t, period, note, usual_time, source_url, imp, updated) VALUES(?,?,?,?,?,?,?,?,?)",
                           (r["id"], r["series"], int(r["t"]), r.get("period", ""), r.get("note", ""), int(bool(r.get("usual_time"))),
                            r.get("source_url", ""), imp, time.time()))
                n += 1
    return n


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and abs(f) < 1e9 else None


def _event_out(row: sqlite3.Row, series: dict) -> dict:
    s = series.get(row["series"]) or {}
    d = {k: row[k] for k in row.keys()}
    d.update({
        "src": s.get("src") or d.get("src") or "faireconomy",
        "cur": s.get("cur") or d.get("cur") or "",
        "kind": s.get("kind") or d.get("kind") or "growth",
        "unit": s.get("unit", "") if s else (d.get("unit") or ""),
        "title": s.get("title") or d.get("title") or row["series"],
        "short": s.get("short") or d.get("short") or d.get("title") or row["series"],
        "what": s.get("what") or d.get("what") or "",
        "usual_time": bool(row["usual_time"]),
    })
    return d


def events_between(t0: int, t1: int) -> list[dict]:
    series = calendar_doc().get("series", {})
    with _db() as db:
        rows = db.execute("SELECT * FROM events WHERE t>=? AND t<=? ORDER BY t, id", (int(t0), int(t1))).fetchall()
        out = [_event_out(r, series) for r in rows]
        ids = [e["id"] for e in out]
        rx: dict[str, dict] = {}
        if ids:
            q = "SELECT event_id, market, k, move FROM reactions WHERE event_id IN (%s)" % ",".join("?" * len(ids))
            for r in db.execute(q, ids):
                rx.setdefault(r["event_id"], {}).setdefault(r["market"], {})[str(r["k"])] = r["move"]
    for e in out:
        e["reactions"] = rx.get(e["id"], {})
    return out


def usual_moves(series_id: str, before_t: int, min_n: int = 3) -> dict:
    """Median absolute 15-minute move after past releases of this series, per market."""
    with _db() as db:
        rows = db.execute("""SELECT r.market, r.move FROM reactions r JOIN events e ON e.id=r.event_id
                             WHERE e.series=? AND e.t<? AND r.k=15 ORDER BY e.t DESC""", (series_id, int(before_t))).fetchall()
    by: dict[str, list[float]] = {}
    for r in rows:
        by.setdefault(r["market"], [])
        if len(by[r["market"]]) < 12:
            by[r["market"]].append(abs(r["move"]))
    return {m: {"median": round(statistics.median(v), 3), "n": len(v)} if len(v) >= min_n else {"median": None, "n": len(v)}
            for m, v in by.items()}


def normal_moves() -> dict:
    with _db() as db:
        return {f'{r["market"]}|{r["hour"]}': {"value": r["value"], "n": r["n"]} for r in db.execute("SELECT * FROM normal15")}


def _audit(db, uid: str, action: str, body: dict) -> None:
    db.execute("INSERT INTO audit(t, uid, action, body) VALUES(?,?,?,?)", (time.time(), uid, action, json.dumps(body)[:2000]))


ACTUAL_HOOKS: list = []


def set_value(event_id: str, field: str, value: Optional[float], by: str, note: Optional[str] = None, uid: str = "") -> bool:
    if field not in ("forecast", "actual", "prev"):
        return False
    fired_row: Optional[dict] = None
    with _db() as db:
        existing = db.execute("SELECT actual FROM events WHERE id=?", (event_id,)).fetchone()
        if not existing:
            return False
        now = time.time()
        if field == "forecast":
            db.execute("UPDATE events SET forecast=?, forecast_by=?, forecast_note=?, forecast_at=?, updated=? WHERE id=?",
                       (value, by if value is not None else None, (note or "")[:160] if value is not None else None, now, now, event_id))
        elif field == "actual":
            old_val = existing["actual"]
            db.execute("UPDATE events SET actual=?, actual_by=?, actual_at=?, updated=? WHERE id=?",
                       (value, by if value is not None else None, now if value is not None else None, now, event_id))
            if value is not None and old_val != value and ACTUAL_HOOKS:
                row = db.execute("SELECT * FROM events WHERE id=?", (event_id,)).fetchone()
                if row:
                    fired_row = dict(row)
        else:
            db.execute("UPDATE events SET prev=?, prev_by=?, updated=? WHERE id=?", (value, by if value is not None else None, now, event_id))
        _audit(db, uid, f"set_{field}", {"event": event_id, "value": value, "by": by, "note": note})
    if fired_row is not None:
        for fn in list(ACTUAL_HOOKS):
            try:
                fn(fired_row)
            except Exception as e:
                log.warning("econ actual hook failed: %s", e)
    return True


# ── Official feeds ───────────────────────────────────────────────────────────
def _txt(el, tag) -> str:
    x = el.find(tag)
    return (x.text or "").strip() if x is not None and x.text else ""


def classify(src: str, kind: str, title: str) -> tuple[str, list[str], str]:
    """(currency, topics, impact) for an official item, from its feed and title."""
    low = title.lower()
    if src == "fed":
        if kind == "monetary":
            imp = ("hi" if ("fomc statement" in low or "economic projections" in low)
                   else "md" if "minutes of the federal open market committee" in low else "lo")
            return "USD", ["cb", "rates"], imp
        return "USD", ["cb"], "md" if kind == "testimony" else "lo"
    if src == "ecb":
        if "monetary policy decision" in low or "monetary policy statement" in low or "monetary policy decisions" in low:
            return "EUR", ["cb", "rates"], "hi"
        if "lagarde" in low:
            return "EUR", ["cb"], "md"
        return "EUR", ["cb"], "lo"
    return "", [], "lo"


def parse_rss(text: str, src: str, kind: str) -> list[dict]:
    if src not in SOURCES:
        return []   # no rights record, no item
    root = ET.fromstring(text.lstrip("﻿").strip())
    out = []
    for it in root.iter("item"):
        title = re.sub(r"\s+", " ", html.unescape(_txt(it, "title")))
        link = _txt(it, "link").replace("europa.eu//", "europa.eu/")
        guid = _txt(it, "guid") or link
        if not title or not link.startswith("https://"):
            continue
        try:
            t = int(email.utils.parsedate_to_datetime(_txt(it, "pubDate")).timestamp())
        except Exception:
            continue
        descr = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", _txt(it, "description")))).strip()
        if descr.strip().lower() == title.strip().lower():
            descr = ""
        cur, topics, imp = classify(src, kind, title)
        out.append({"id": f"{src}:{guid}"[:300], "src": src, "kind": kind, "t": t, "title": title[:300], "descr": descr[:600],
                    "link": link[:500], "cur": cur, "topics": topics, "imp": imp})
    return out


def store_articles(items: list[dict]) -> int:
    n = 0
    with _db() as db:
        evs = db.execute("SELECT id, series, t FROM events WHERE series IN ('fomc','fomc-min','ecb')").fetchall()
        for a in items:
            if a["src"] not in SOURCES:
                continue
            ev = None
            for e in evs:
                fam = "fed" if e["series"].startswith("fomc") else "ecb"
                if fam == a["src"] and abs(e["t"] - a["t"]) <= 1800 and a["imp"] in ("hi", "md"):
                    ev = e["id"]
            if db.execute("SELECT 1 FROM articles WHERE id=?", (a["id"],)).fetchone():
                continue
            db.execute("INSERT INTO articles(id, src, kind, t, title, descr, link, cur, topics, imp, event_id, fetched) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                       (a["id"], a["src"], a["kind"], a["t"], a["title"], a["descr"], a["link"], a["cur"], ",".join(a["topics"]),
                        a["imp"], ev, time.time()))
            n += 1
    return n


def _health(src: str, ok: bool, err: str = "") -> None:
    with _db() as db:
        row = db.execute("SELECT n FROM health WHERE src=?", (src,)).fetchone()
        if ok:
            db.execute("INSERT INTO health(src, ok_at, err_at, err, n) VALUES(?,?,NULL,'',0) ON CONFLICT(src) DO UPDATE SET ok_at=excluded.ok_at, n=0", (src, time.time()))
        else:
            n = (row["n"] if row else 0) + 1
            db.execute("INSERT INTO health(src, ok_at, err_at, err, n) VALUES(?,NULL,?,?,?) ON CONFLICT(src) DO UPDATE SET err_at=excluded.err_at, err=excluded.err, n=?",
                       (src, time.time(), err[:200], n, n))


def health() -> dict:
    with _db() as db:
        return {r["src"]: {"ok_at": r["ok_at"], "err_at": r["err_at"], "err": r["err"], "misses": r["n"]} for r in db.execute("SELECT * FROM health")}


def _get(url: str, timeout: int = 20, data: Optional[bytes] = None, headers: Optional[dict] = None) -> str:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:   # noqa: S310 - fixed official https URLs
        return r.read(2_000_000).decode("utf-8", "replace")


def fetch_feeds() -> int:
    n = 0
    for f in FEEDS:
        key = f"{f['src']}:{f['kind']}"
        try:
            n += store_articles(parse_rss(_get(f["url"]), f["src"], f["kind"]))
            _health(key, True)
        except Exception as e:
            _health(key, False, f"{type(e).__name__}: {e}")
    return n


# ── Results from the BLS public data API (needs BLS_API_KEY; otherwise live feeds/instructor fill them) ──
BLS_SERIES = {
    "us-cpi": ("CUSR0000SA0", "pct"),
    "us-ppi": ("WPSFD4", "pct"),
    "us-jobs": ("CES0000000001", "diff"),
    "us-impx": ("EIUIR", "pct"),
    "us-jolts": ("JTS000000000000000JOL", "millions"),
}
MONTHN = {m: i + 1 for i, m in enumerate(["January", "February", "March", "April", "May", "June", "July", "August",
                                          "September", "October", "November", "December"])}


def bls_values(series_kind: str, data: list[dict]) -> dict:
    """{(year, month): value} series from BLS rows: % m/m to 1 dp, level change (thousands), or level in millions."""
    pts = sorted(((int(r["year"]), int(r["period"][1:]), float(r["value"])) for r in data
                  if str(r.get("period", "")).startswith("M") and r.get("period") != "M13" and _num(r.get("value")) is not None))
    if series_kind == "millions":
        return {(y, m): round(v / 1000.0, 2) for y, m, v in pts}
    out = {}
    for (y0, m0, v0), (y1, m1, v1) in zip(pts, pts[1:]):
        if (y1 * 12 + m1) - (y0 * 12 + m0) != 1:
            continue
        out[(y1, m1)] = round((v1 / v0 - 1) * 100, 1) if series_kind == "pct" else round(v1 - v0)
    return out


def apply_bls(event: dict, changes: dict) -> tuple[Optional[float], Optional[float]]:
    """(actual, previous) for an event from the change series, or None where the month is not out yet."""
    m = re.match(r"^([A-Za-z]+) (\d{4})$", event.get("period") or "")
    if not m or m.group(1) not in MONTHN:
        return None, None
    y, mo = int(m.group(2)), MONTHN[m.group(1)]
    py, pm = (y - 1, 12) if mo == 1 else (y, mo - 1)
    return changes.get((y, mo)), changes.get((py, pm))


def fetch_bls(now: float) -> int:
    key = os.environ.get("BLS_API_KEY", "").strip()
    if not key:
        return 0
    series = calendar_doc().get("series", {})
    s_keys = tuple(BLS_SERIES.keys())
    ph = ",".join("?" * len(s_keys))
    with _db() as db:
        rows = db.execute(f"SELECT * FROM events WHERE series IN ({ph}) AND t>=? AND t<=? AND (actual IS NULL OR prev IS NULL)",
                          (*s_keys, int(now - 86400 * 21), int(now + 86400 * 35))).fetchall()
    evs = [_event_out(r, series) for r in rows]
    if not evs:
        return 0
    ids = sorted({BLS_SERIES[e["series"]][0] for e in evs})
    y = time.gmtime(now).tm_year
    body = json.dumps({"seriesid": ids, "registrationkey": key, "startyear": str(y - 1), "endyear": str(y)}).encode()
    try:
        doc = json.loads(_get("https://api.bls.gov/publicAPI/v2/timeseries/data/", data=body, headers={"Content-Type": "application/json"}))
        if doc.get("status") != "REQUEST_SUCCEEDED":
            raise RuntimeError("; ".join(doc.get("message") or ["BLS API refused the request"]))
        _health("bls:api", True)
    except Exception as e:
        _health("bls:api", False, f"{type(e).__name__}: {e}")
        return 0
    by = {s["seriesID"]: s.get("data", []) for s in (doc.get("Results") or {}).get("series", [])}
    n = 0
    for e in evs:
        sid, kind = BLS_SERIES[e["series"]]
        act, prev = apply_bls(e, bls_values(kind, by.get(sid, [])))
        if prev is not None and e.get("prev") is None:
            set_value(e["id"], "prev", prev, "BLS data API")
        if act is not None and now >= e["t"] and e.get("actual") is None:
            set_value(e["id"], "actual", act, "BLS data API")
            n += 1
    return n


# ── Live weekly consensus forecasts & release actuals (TradingView + FairEconomy + Biquote) ──
TRADINGVIEW_CAL_URL = "https://economic-calendar.tradingview.com/events"
TRADINGVIEW_COUNTRIES = "US,EU,GB,JP,AU,CA,CH,NZ,CN"
FAIRECONOMY_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
BIQUOTE_URL = "https://biquote.io/api/calendar?countries=US,EU,GB,JP,AU,CA,CH,NZ,CN"


def _norm_freq(lo: str) -> str:
    return re.sub(r"\bmom\b", "m/m", re.sub(r"\byoy\b", "y/y", re.sub(r"\bqoq\b", "q/q", lo)))


_OFFICIAL_MATCHERS = {
    "us-ppi": lambda lo: "ppi" in lo and "m/m" in lo and "core" not in lo and "ex food" not in lo,
    "us-cpi": lambda lo: ("cpi" in lo or "inflation rate" in lo) and "m/m" in lo and "core" not in lo and "final" not in lo,
    "us-impx": lambda lo: "import price" in lo and "m/m" in lo,
    "us-jobs": lambda lo: ("non-farm" in lo or "nonfarm" in lo or "non farm" in lo) and "adp" not in lo and ("employment" in lo or "payroll" in lo),
    "us-jolts": lambda lo: "jolts" in lo and "opening" in lo,
    "us-retail": lambda lo: "retail sales" in lo and "m/m" in lo and "core" not in lo and "control" not in lo and "excl" not in lo and "ex autos" not in lo and "ex gas" not in lo,
    "us-pce": lambda lo: "pce" in lo and "m/m" in lo and "core" not in lo,
    "us-gdp": lambda lo: "gdp" in lo and ("q/q" in lo or "advance" in lo or "prelim" in lo or "final" in lo) and "price" not in lo and "deflator" not in lo,
    "ea-hicp": lambda lo: ("cpi" in lo or "hicp" in lo or "inflation rate" in lo) and "y/y" in lo and "core" not in lo,
}

_TV_MED_ALLOW = (
    "core ppi", "core cpi", "core pce", "retail sales", "retail sales ex autos",
    "initial jobless claims", "claimant count", "unemployment rate", "employment change",
    "average earnings", "hmrc payrolls", "philadelphia fed manufacturing",
    "ny empire state manufacturing", "michigan consumer sentiment",
    "ism manufacturing pmi", "ism services pmi", "s&p global manufacturing pmi",
    "s&p global services pmi", "adp employment", "cb consumer confidence",
    "existing home sales", "new home sales", "pending home sales", "housing starts",
    "building permits", "durable goods orders", "industrial production",
    "zew economic sentiment", "ifo business climate", "inflation rate", "core inflation rate",
    "ppi mom", "cpi mom", "cpi yoy", "gdp", "balance of trade", "trade balance",
    "current account", "machinery orders", "tankan", "kof", "businessnz",
    "westpac consumer", "gfk consumer", "wholesale sales", "interest rate decision",
    "cash rate", "bank rate", "official cash rate", "policy rate",
)

_SKIP_BEFORE_MATCH = ("ytd", "annual", "excluding bonus", "private sector", "votes")

_SKIP_LIVE_WORDS = (
    "speaks", "speech", "summit", "auction", "bulletin", "storage", "inventories",
    "rig count", "cftc", "press conference", "monetary policy statement", "holiday",
    "treasury", "tic ", "bond", "note", "bill", "ytd", "annual", "3-month", "6-month",
    "excluding bonus", "private sector pay", "job vacancies", "corn ", "soybean", "wheat",
)


def _set_prev_revision(event_id: str, new_prev: float, orig_prev: float, by: str) -> None:
    if new_prev == orig_prev:
        return
    # Reject implausible cross-unit revisions (e.g. continuing claims 1712k vs initial claims 181k)
    if abs(orig_prev) >= 2.0 and abs(new_prev - orig_prev) > max(5.0, abs(orig_prev) * 1.5):
        return
    with _db() as db:
        db.execute(
            "UPDATE events SET prev=?, prev_orig=COALESCE(prev_orig, ?), prev_by=?, updated=? WHERE id=?",
            (new_prev, orig_prev, by, time.time(), event_id),
        )


def _is_instructor(by: Optional[str]) -> bool:
    return bool(by and "(instructor)" in by)


def _parse_iso_epoch(s: Any) -> Optional[int]:
    if not isinstance(s, str) or not s.strip():
        return None
    try:
        from datetime import datetime
        dt = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
        return int(dt.timestamp())
    except Exception:
        return None


def _parse_cal_val(raw: Any, target_unit: Optional[str] = None) -> tuple[Optional[float], str]:
    if raw is None or isinstance(raw, bool):
        return None, target_unit or ""
    if isinstance(raw, (int, float)):
        return (_num(raw), target_unit or "")
    s = str(raw).strip().replace(",", "")
    if not s or s in ("-", "—", "N/A"):
        return None, target_unit or ""
    m = re.match(r"^([+-]?\d+(?:\.\d+)?)\s*(%|K|k|M|m|B|b)?$", s)
    if not m:
        return None, target_unit or ""
    val = _num(m.group(1))
    if val is None:
        return None, target_unit or ""
    suf = (m.group(2) or "").lower()
    if suf == "%":
        return val, target_unit or "%"
    if suf == "k":
        if target_unit == "m":
            return round(val / 1000.0, 3), "m"
        return val, target_unit or "k"
    if suf == "m":
        if target_unit == "k":
            return round(val * 1000.0, 1), "k"
        return val, target_unit or "m"
    if suf == "b":
        return val, target_unit or "B"
    return val, target_unit or ""


def _infer_kind_and_what(cur: str, title: str) -> tuple[str, str]:
    lo = title.lower()
    area = NEED_NAMES.get(cur, cur)
    area_cap = area if area.isupper() else area[:1].upper() + area[1:]
    if any(k in lo for k in ("cpi", "ppi", "pce", "inflation", "hicp", "import price", "export price", "wpi")):
        if "core" in lo:
            return "infl", f"{area_cap} inflation excluding volatile food and energy prices."
        return "infl", f"{area_cap} price-pressure release watched closely for interest-rate direction."
    if any(k in lo for k in ("unemploy", "jobless", "claims", "claimant", "payroll", "nfp", "adp", "employment", "jolts", "wage", "earnings")):
        if "claim" in lo:
            return "jobs", f"Count of new {area_cap} jobless benefit filings — lower is stronger for {cur}."
        return "jobs", f"{area_cap} labour-market release watched for interest-rate expectations."
    if any(k in lo for k in ("pmi", "philly", "philadelphia", "empire", "ism", "zew", "ifo", "tankan", "manufacturing", "industrial", "machinery")):
        return "growth", f"{area_cap} business-activity survey tracking expansion or contraction."
    if any(k in lo for k in ("rate decision", "cash rate", "bank rate", "policy rate", "fomc", "ecb", "boe", "boj", "rba", "rbnz", "boc", "snb", "monetary", "refinancing")) or ("fed" in lo and "philly" not in lo and "philadelphia" not in lo and "empire" not in lo):
        return "cb", f"{area_cap} central-bank interest-rate release."
    if "retail" in lo or "wholesale" in lo:
        return "growth", f"How much {area_cap} consumers spent — a primary gauge of economic demand."
    if "trade" in lo or "current account" in lo or "exports" in lo:
        return "growth", f"{area_cap} external trade balance reflecting demand for {cur}."
    if "housing" in lo or "building permits" in lo or "home sales" in lo:
        return "growth", f"{area_cap} housing-sector activity sensitive to interest rates."
    if "sentiment" in lo or "confidence" in lo or "climate" in lo:
        return "growth", f"{area_cap} confidence survey linked to future spending and growth."
    return "growth", f"{area_cap} economic indicator tracked for {cur} direction."


def _canon_title(title: str) -> str:
    lo = _norm_freq((title or "").lower())
    lo = re.sub(r"\([^)]*\)", " ", lo)
    reps = (
        ("retail sales ex autos", "core retail sales"),
        ("retail sales excl autos", "core retail sales"),
        ("initial jobless claims", "unemployment claims"),
        ("jobless claims", "unemployment claims"),
        ("average earnings incl. bonus", "average earnings"),
        ("average earnings incl bonus", "average earnings"),
        ("average earnings index", "average earnings"),
        ("balance of trade", "trade balance"),
        ("ny fed empire state", "empire state"),
        ("ny empire state", "empire state"),
        ("philadelphia fed", "philly fed"),
        ("michigan consumer sentiment", "uom consumer sentiment"),
        ("revised uom consumer sentiment", "uom consumer sentiment"),
        ("inflation rate", "cpi"),
        ("s&p global", "flash"),
        ("nonfarm", "non farm"),
    )
    for a, b in reps:
        lo = lo.replace(a, b)
    return re.sub(r"\s+", " ", lo).strip()


def _norm_title_tokens(title: str) -> set[str]:
    lo = re.sub(r"[^a-z0-9/]+", " ", _canon_title(title))
    stop = {"us", "uk", "eu", "jp", "au", "ca", "ch", "nz", "cn", "euro", "area", "fed", "ny",
            "index", "indicator", "revised", "flash", "final", "prel", "prelim", "advance",
            "the", "of", "and", "3m/y", "3mo/yr", "change"}
    return {w for w in lo.split() if len(w) >= 2 and w not in stop}


_DISCRIMINATOR_WORDS = (
    "core", "french", "german", "italian", "spanish", "belgian",
    "services", "manufacturing", "composite", "import", "export",
    "deposit", "lending", "refinancing", "control", "excl",
    "ex food", "ex gas", "ex transport", "weekly", "expectations", "sentiment",
    "building", "housing", "permits", "starts", "claimant", "payroll", "unemployment",
    "continuing", "4-week", "goods", "non-eu", "non eu",
)


def _match_existing_event(evs: list[dict], cur: str, t: int, title: str, unit: str = "") -> Optional[dict]:
    lo = _canon_title(title)
    near = [e for e in evs if e.get("cur") == cur and abs(int(e["t"]) - t) <= 1800]
    if not near:
        return None
    for e in near:
        fn = _OFFICIAL_MATCHERS.get(e["series"])
        if fn and fn(_norm_freq((title or "").lower())):
            return e
    # Match live-added events tightly: within 5 minutes, same qualifiers/units/periodicity, and strong Jaccard overlap
    want = _norm_title_tokens(title)
    best, best_score = None, 0.0
    official_series = set(calendar_doc().get("series", {}).keys())
    for e in near:
        if e["series"] in official_series:
            continue
        if abs(int(e["t"]) - t) > 300:
            continue
        eu = e.get("unit") or ""
        if unit and eu and unit != eu:
            continue
        elo = _canon_title(e.get("title") or "")
        if any((w in lo) != (w in elo) for w in _DISCRIMINATOR_WORDS):
            continue
        if ("m/m" in lo) != ("m/m" in elo) or ("y/y" in lo) != ("y/y" in elo) or ("q/q" in lo) != ("q/q" in elo):
            continue
        etok = _norm_title_tokens(e.get("title") or "")
        if not want or not etok:
            continue
        jaccard = len(want & etok) / max(1, len(want | etok))
        if jaccard >= 0.55 and jaccard > best_score:
            best, best_score = e, jaccard
    return best


def _cur_prefix(cur: str, title: str) -> str:
    lo = (title or "").lower()
    if cur == "USD":
        return "" if lo.startswith("us ") else "US "
    if cur == "EUR":
        return "" if any(lo.startswith(p) for p in ("euro", "ecb", "german", "french", "italian", "spanish", "belgian", "s&p")) else "Euro-area "
    prefixes = {"GBP": "UK ", "JPY": "Japan ", "AUD": "Australia ", "CAD": "Canada ", "CHF": "Swiss ", "NZD": "NZ ", "CNY": "China "}
    p = prefixes.get(cur, "")
    if not p:
        return ""
    checks = {"GBP": ("uk ", "boe", "hmrc", "rightmove", "gfk"), "JPY": ("japan", "boj", "tankan"),
              "AUD": ("australia", "rba", "westpac", "nab "), "CAD": ("canada", "boc", "ivey"),
              "CHF": ("swiss", "snb", "seco", "kof"), "NZD": ("nz ", "new zealand", "rbnz", "businessnz", "gdt", "westpac"),
              "CNY": ("china", "pboc", "caixin")}
    return "" if any(lo.startswith(c) for c in checks.get(cur, ())) else p


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")[:36] or "event"


def apply_faireconomy(items: list[dict], now: float) -> int:
    """Apply FairEconomy / Forex Factory weekly consensus forecasts, previous values, and missing USD/EUR events."""
    if not isinstance(items, list):
        return 0
    series = calendar_doc().get("series", {})
    with _db() as db:
        rows = db.execute("SELECT * FROM events WHERE t>=? AND t<=?", (int(now - 86400 * 10), int(now + 86400 * 14))).fetchall()
    evs = [_event_out(r, series) for r in rows]
    changed = 0
    for it in items:
        if not isinstance(it, dict):
            continue
        cur = str(it.get("country") or "").upper()
        if cur not in LIVE_CURRENCIES:
            continue
        title = str(it.get("title") or "").strip()
        t = _parse_iso_epoch(it.get("date"))
        if not title or t is None:
            continue
        imp_raw = str(it.get("impact") or "").lower()
        imp = "hi" if imp_raw == "high" else "md" if imp_raw == "medium" else "lo"
        lo = title.lower()
        if any(w in lo for w in _SKIP_BEFORE_MATCH):
            continue

        _, it_u = _parse_cal_val(it.get("forecast") or it.get("previous"))
        matched = _match_existing_event(evs, cur, t, title, it_u)
        if matched:
            target_unit = matched.get("unit") or None
            fc, _ = _parse_cal_val(it.get("forecast"), target_unit)
            pv, _ = _parse_cal_val(it.get("previous"), target_unit)
            if fc is not None and not _is_instructor(matched.get("forecast_by")) and matched.get("forecast") != fc:
                set_value(matched["id"], "forecast", fc, "FairEconomy consensus", "Market consensus forecast")
                matched["forecast"] = fc
                matched["forecast_by"] = "FairEconomy consensus"
                changed += 1
            if pv is not None and matched.get("prev") is None and not _is_instructor(matched.get("prev_by")):
                set_value(matched["id"], "prev", pv, "FairEconomy calendar")
                matched["prev"] = pv
                matched["prev_by"] = "FairEconomy calendar"
                changed += 1
            continue

        # Auto-add missing High/Medium impact USD/EUR economic releases (plus Unemployment Claims)
        is_key_claims = cur == "USD" and "unemployment claims" in lo
        if imp == "lo" and not is_key_claims:
            continue
        if any(w in lo for w in _SKIP_LIVE_WORDS):
            continue
        # Skip duplicate ECB rate/statement rows if official ECB event is already at this timestamp
        if cur == "EUR" and any(e["series"] == "ecb" and abs(int(e["t"]) - t) <= 1800 for e in evs):
            if "rate" not in lo:
                continue

        fc, fc_u = _parse_cal_val(it.get("forecast"))
        pv, pv_u = _parse_cal_val(it.get("previous"))
        unit = fc_u or pv_u or ("%" if ("m/m" in lo or "y/y" in lo or "q/q" in lo or "rate" in lo) else "")
        kind, what = _infer_kind_and_what(cur, title)
        day_str = time.strftime("%Y%m%d", time.gmtime(t))
        eid = f"live-{cur.lower()}-{day_str}-{_slug(title)}"
        prefix = _cur_prefix(cur, title)
        disp_title = ("ECB Main Refinancing Rate" if cur == "EUR" and lo == "ecb interest rate decision" else (prefix + title))[:120]
        short_title = disp_title
        eff_imp = "md" if is_key_claims and imp == "lo" else imp
        with _db() as db:
            exists = db.execute("SELECT id, forecast, forecast_by, prev, prev_by FROM events WHERE id=?", (eid,)).fetchone()
            if not exists:
                db.execute(
                    """INSERT INTO events(id, series, t, period, note, usual_time, source_url, imp,
                                          prev, prev_by, forecast, forecast_by, forecast_note, forecast_at,
                                          updated, title, short, what, cur, kind, unit, src)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (eid, f"live-{_slug(title)}", t, "", "", 0, "https://www.forexfactory.com/calendar", eff_imp,
                     pv, "FairEconomy calendar" if pv is not None else None,
                     fc, "FairEconomy consensus" if fc is not None else None,
                     "Market consensus forecast" if fc is not None else None,
                     time.time() if fc is not None else None,
                     time.time(), disp_title, short_title, what, cur, kind, unit, "faireconomy"),
                )
                evs.append({
                    "id": eid, "series": f"live-{_slug(title)}", "t": t, "cur": cur, "kind": kind,
                    "unit": unit, "title": disp_title, "short": short_title, "what": what,
                    "imp": eff_imp, "src": "faireconomy", "forecast": fc, "prev": pv,
                    "forecast_by": "FairEconomy consensus" if fc is not None else None,
                    "prev_by": "FairEconomy calendar" if pv is not None else None,
                })
                changed += 1
            else:
                if fc is not None and not _is_instructor(exists["forecast_by"]) and exists["forecast"] != fc:
                    set_value(eid, "forecast", fc, "FairEconomy consensus", "Market consensus forecast")
                    changed += 1
                if pv is not None and exists["prev"] is None and not _is_instructor(exists["prev_by"]):
                    set_value(eid, "prev", pv, "FairEconomy calendar")
                    changed += 1
    return changed


def apply_biquote_actuals(items: list[dict], now: float) -> int:
    """Apply live release actuals (and fallback previous values) from Biquote once released. Never sets forecasts or overwrites BLS/instructor values."""
    if not isinstance(items, list):
        return 0
    series = calendar_doc().get("series", {})
    with _db() as db:
        rows = db.execute("SELECT * FROM events WHERE t>=? AND t<=?", (int(now - 86400 * 10), int(now + 86400 * 7))).fetchall()
    evs = [_event_out(r, series) for r in rows]
    changed = 0
    for it in items:
        if not isinstance(it, dict):
            continue
        cur = str(it.get("currency") or "").upper()
        if cur not in LIVE_CURRENCIES:
            continue
        title = str(it.get("name") or "").strip()
        t = _parse_iso_epoch(it.get("time"))
        if not title or t is None:
            continue
        bq_u = "%" if str(it.get("unit") or "").lower() == "percent" else ""
        matched = _match_existing_event(evs, cur, t, title, bq_u)
        if not matched:
            continue
        act_raw = it.get("actual")
        prev_raw = it.get("previous")
        mult = str(it.get("multiplier") or "none").lower()
        target_unit = matched.get("unit") or ""

        def _scale(v: Any) -> Optional[float]:
            n = _num(v)
            if n is None:
                return None
            if mult == "thousand" and target_unit == "m":
                return round(n / 1000.0, 3)
            if mult == "million" and target_unit == "k":
                return round(n * 1000.0, 1)
            return n

        act = _scale(act_raw)
        pv = _scale(prev_raw)
        rev_pv = _scale(it.get("revisedPrevious"))
        if act is not None and now >= int(matched["t"]):
            if not _is_instructor(matched.get("actual_by")) and matched.get("actual_by") != "BLS data API":
                if matched.get("actual") != act:
                    set_value(matched["id"], "actual", act, "Biquote live feed")
                    matched["actual"] = act
                    matched["actual_by"] = "Biquote live feed"
                    changed += 1
        if rev_pv is not None and pv is not None and rev_pv != pv and not _is_instructor(matched.get("prev_by")):
            _set_prev_revision(matched["id"], rev_pv, pv, "Biquote live feed")
            matched["prev"] = rev_pv
            matched["prev_orig"] = pv
            changed += 1
        elif pv is not None and matched.get("prev") is None and not _is_instructor(matched.get("prev_by")):
            set_value(matched["id"], "prev", pv, "Biquote live feed")
            matched["prev"] = pv
            matched["prev_by"] = "Biquote live feed"
            changed += 1
    return changed


def apply_tradingview(items: list[dict], now: float) -> int:
    """Apply TradingView Economic Calendar consensus forecasts, previous values, actuals, and key USD/EUR releases."""
    if not isinstance(items, list):
        return 0
    series = calendar_doc().get("series", {})
    with _db() as db:
        rows = db.execute("SELECT * FROM events WHERE t>=? AND t<=?", (int(now - 86400 * 10), int(now + 86400 * 18))).fetchall()
    evs = [_event_out(r, series) for r in rows]
    changed = 0
    for it in items:
        if not isinstance(it, dict):
            continue
        cc = str(it.get("country") or "").upper()
        cur = TV_CC_TO_CUR.get(cc, "")
        if not cur:
            continue
        title = str(it.get("title") or "").strip()
        t = _parse_iso_epoch(it.get("date"))
        if not title or t is None:
            continue
        lo = title.lower()
        if any(w in lo for w in _SKIP_BEFORE_MATCH):
            continue
        imp_num = it.get("importance")
        imp = "hi" if imp_num == 1 else "md" if imp_num == 0 else "lo"

        tv_unit = str(it.get("unit") or "").strip()
        tv_scale = str(it.get("scale") or "").strip().lower()
        unit = "%" if tv_unit == "%" else ("k" if tv_scale == "k" else "m" if tv_scale == "m" else "B" if tv_scale == "b" else "")

        def _tv_val(raw: Any, target_u: str) -> Optional[float]:
            n = _num(raw)
            if n is None:
                return None
            if tv_scale == "k" and target_u == "m":
                return round(n / 1000.0, 3)
            if tv_scale == "m" and target_u == "k":
                return round(n * 1000.0, 1)
            return n

        matched = _match_existing_event(evs, cur, t, title, unit)
        if matched:
            tu = matched.get("unit") or unit
            fc = _tv_val(it.get("forecast"), tu)
            pv = _tv_val(it.get("previous"), tu)
            act = _tv_val(it.get("actual"), tu)
            if fc is not None and not _is_instructor(matched.get("forecast_by")) and matched.get("forecast_by") != "FairEconomy consensus":
                if matched.get("forecast") != fc:
                    set_value(matched["id"], "forecast", fc, "TradingView consensus", "Market consensus forecast")
                    matched["forecast"] = fc
                    matched["forecast_by"] = "TradingView consensus"
                    changed += 1
            if pv is not None and not _is_instructor(matched.get("prev_by")):
                if matched.get("prev") is None:
                    set_value(matched["id"], "prev", pv, "TradingView calendar")
                    matched["prev"] = pv
                    matched["prev_by"] = "TradingView calendar"
                    changed += 1
                elif matched.get("prev") != pv and now >= int(matched["t"]):
                    # Official post-release revision of the prior month's figure (e.g. PPI 0.3% -> 0.1%)
                    _set_prev_revision(matched["id"], pv, float(matched["prev"]), "TradingView calendar")
                    matched["prev_orig"] = matched.get("prev_orig") if matched.get("prev_orig") is not None else matched["prev"]
                    matched["prev"] = pv
                    changed += 1
            if act is not None and now >= int(matched["t"]):
                if not _is_instructor(matched.get("actual_by")) and matched.get("actual_by") != "BLS data API":
                    if matched.get("actual") != act:
                        set_value(matched["id"], "actual", act, "TradingView live feed")
                        matched["actual"] = act
                        matched["actual_by"] = "TradingView live feed"
                        changed += 1
            continue

        # Only auto-add High impact (imp==1) or well-known Medium impact macro movers with a forecast or actual
        if imp == "lo":
            continue
        if imp == "md":
            if it.get("forecast") is None and it.get("actual") is None:
                continue
            if not any(k in lo for k in _TV_MED_ALLOW):
                continue
        if any(w in lo for w in _SKIP_LIVE_WORDS):
            continue
        if cur == "EUR" and "deposit facility" in lo:
            continue  # avoid duplicate alongside ECB Interest Rate Decision

        fc = _tv_val(it.get("forecast"), unit)
        pv = _tv_val(it.get("previous"), unit)
        act = _tv_val(it.get("actual"), unit) if now >= t else None
        kind, what = _infer_kind_and_what(cur, title)
        day_str = time.strftime("%Y%m%d", time.gmtime(t))
        eid = f"live-{cur.lower()}-{day_str}-{_slug(title)}"
        prefix = _cur_prefix(cur, title)
        disp_title = ("ECB Main Refinancing Rate" if cur == "EUR" and lo == "ecb interest rate decision" else (prefix + title))[:120]
        src_url = str(it.get("source_url") or "https://www.tradingview.com/economic-calendar/").strip()
        if not src_url.startswith("https://"):
            src_url = "https://www.tradingview.com/economic-calendar/"
        period = str(it.get("period") or "")[:60]
        with _db() as db:
            exists = db.execute("SELECT id, forecast, forecast_by, prev, prev_by, actual, actual_by FROM events WHERE id=?", (eid,)).fetchone()
            if not exists:
                db.execute(
                    """INSERT INTO events(id, series, t, period, note, usual_time, source_url, imp,
                                          prev, prev_by, actual, actual_by, actual_at,
                                          forecast, forecast_by, forecast_note, forecast_at,
                                          updated, title, short, what, cur, kind, unit, src)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (eid, f"live-{_slug(title)}", t, period, "", 0, src_url, imp,
                     pv, "TradingView calendar" if pv is not None else None,
                     act, "TradingView live feed" if act is not None else None,
                     time.time() if act is not None else None,
                     fc, "TradingView consensus" if fc is not None else None,
                     "Market consensus forecast" if fc is not None else None,
                     time.time() if fc is not None else None,
                     time.time(), disp_title, disp_title, what, cur, kind, unit, "tradingview"),
                )
                evs.append({
                    "id": eid, "series": f"live-{_slug(title)}", "t": t, "cur": cur, "kind": kind,
                    "unit": unit, "title": disp_title, "short": disp_title, "what": what,
                    "imp": imp, "src": "tradingview", "forecast": fc, "prev": pv, "actual": act,
                    "forecast_by": "TradingView consensus" if fc is not None else None,
                    "prev_by": "TradingView calendar" if pv is not None else None,
                    "actual_by": "TradingView live feed" if act is not None else None,
                })
                changed += 1
            else:
                if fc is not None and not _is_instructor(exists["forecast_by"]) and exists["forecast_by"] != "FairEconomy consensus" and exists["forecast"] != fc:
                    set_value(eid, "forecast", fc, "TradingView consensus", "Market consensus forecast")
                    changed += 1
                if pv is not None and exists["prev"] is None and not _is_instructor(exists["prev_by"]):
                    set_value(eid, "prev", pv, "TradingView calendar")
                    changed += 1
                if act is not None and not _is_instructor(exists["actual_by"]) and exists["actual_by"] != "BLS data API" and exists["actual"] != act:
                    set_value(eid, "actual", act, "TradingView live feed")
                    changed += 1
    return changed


def _dedupe_live_events() -> int:
    """Merge synonym duplicate live-* rows and repair any prior cross-unit mismatch rows."""
    removed = 0
    with _db() as db:
        # Self-heal any earlier cross-unit prev_orig anomalies (e.g. Continuing vs Initial Claims or m/m vs level)
        db.execute("DELETE FROM events WHERE id LIKE 'live-%' AND prev_orig IS NOT NULL AND ABS(prev_orig) >= 2.0 AND ABS(prev - prev_orig) > MAX(5.0, ABS(prev_orig) * 1.5)")
        rows = db.execute("SELECT * FROM events WHERE id LIKE 'live-%' ORDER BY t, id").fetchall()
        kept: list[dict] = []
        for r in rows:
            d = dict(r)
            dup = _match_existing_event(kept, d.get("cur") or "", int(d["t"]), d.get("title") or "", d.get("unit") or "")
            if dup and dup["id"] != d["id"]:
                # Merge any missing values into the kept row before removing the synonym duplicate
                updates, vals = [], []
                for col, by_col in (("forecast", "forecast_by"), ("prev", "prev_by"), ("actual", "actual_by")):
                    if dup.get(col) is None and d.get(col) is not None:
                        updates.extend([f"{col}=?", f"{by_col}=?"])
                        vals.extend([d[col], d[by_col]])
                        dup[col] = d[col]
                if dup.get("imp") != "hi" and d.get("imp") == "hi":
                    updates.append("imp=?")
                    vals.append("hi")
                    dup["imp"] = "hi"
                if updates:
                    vals.append(dup["id"])
                    db.execute(f"UPDATE events SET {', '.join(updates)} WHERE id=?", vals)
                db.execute("DELETE FROM events WHERE id=?", (d["id"],))
                removed += 1
            else:
                kept.append(d)
    return removed


def fetch_calendar_live(now: float) -> int:
    """Sync live consensus forecasts, missing weekly releases, and release actuals across all 9 major economies."""
    total = 0
    try:
        from datetime import datetime, timezone
        f_iso = datetime.fromtimestamp(int(now - 7 * 86400), tz=timezone.utc).strftime("%Y-%m-%dT00:00:00.000Z")
        t_iso = datetime.fromtimestamp(int(now + 14 * 86400), tz=timezone.utc).strftime("%Y-%m-%dT23:59:59.000Z")
        tv_url = f"{TRADINGVIEW_CAL_URL}?from={f_iso}&to={t_iso}&countries={TRADINGVIEW_COUNTRIES}"
        tv_doc = json.loads(_get(tv_url, timeout=15, headers={
            "Origin": "https://www.tradingview.com",
            "Referer": "https://www.tradingview.com/",
            "Accept": "application/json",
        }))
        tv_items = tv_doc.get("result") if isinstance(tv_doc, dict) else tv_doc
        total += apply_tradingview(tv_items, now)
        _health("calendar:tradingview", True)
    except Exception as e:
        _health("calendar:tradingview", False, f"{type(e).__name__}: {e}")

    # FairEconomy (rate-limited on some cloud IPs -> poll at most every 15m and gracefully back off on 429)
    if now - _last.get("faireconomy_try", 0) >= 900:
        _last["faireconomy_try"] = now
        try:
            ff_raw = json.loads(_get(FAIRECONOMY_URL, timeout=15))
            total += apply_faireconomy(ff_raw, now)
            _health("calendar:faireconomy", True)
        except Exception as e:
            _health("calendar:faireconomy", False, f"{type(e).__name__}: {e}")

    try:
        bq_raw = json.loads(_get(BIQUOTE_URL, timeout=15))
        total += apply_biquote_actuals(bq_raw, now)
        _health("calendar:biquote", True)
    except Exception as e:
        _health("calendar:biquote", False, f"{type(e).__name__}: {e}")
    total += _dedupe_live_events()
    return total


# ── Reactions from Deriv candles ─────────────────────────────────────────────
def reaction_moves(t: int, candles: list[dict]) -> dict[int, float]:
    """Move in % from the price at the release minute to the close k minutes later."""
    by = {int(c["time"]): c for c in candles}
    base = by.get(t)
    if not base or not base.get("open"):
        return {}
    p0 = float(base["open"])
    out = {}
    for k in KS:
        c = by.get(t + (k - 1) * 60)
        if c:
            out[k] = round((float(c["close"]) / p0 - 1) * 100, 3)
    return out


def normal_from(candles15: list[dict], hour: int) -> Optional[tuple[float, int]]:
    """Median absolute 15-minute move (%) in this UTC hour on the days given."""
    vals = [abs(c["close"] / c["open"] - 1) * 100 for c in candles15
            if time.gmtime(c["time"]).tm_hour == hour and c["open"] and time.gmtime(c["time"]).tm_wday < 5]
    return (round(statistics.median(vals), 4), len(vals)) if len(vals) >= 8 else None


async def _deriv_many(reqs: list[tuple[str, dict]]) -> dict[str, list[dict]]:
    import websockets
    from sentinel_core import DERIV_WS_URL
    out: dict[str, list[dict]] = {}
    async with websockets.connect(DERIV_WS_URL, max_size=2 ** 24, open_timeout=15) as ws:
        for key, q in reqs:
            await ws.send(json.dumps(q))
            msg = json.loads(await asyncio.wait_for(ws.recv(), 20))
            if msg.get("error"):
                out[key] = []
                continue
            out[key] = [{"time": int(c["epoch"]), "open": float(c["open"]), "high": float(c["high"]),
                         "low": float(c["low"]), "close": float(c["close"])} for c in msg.get("candles", [])]
    return out


_react_tried: dict[str, float] = {}


def measure_reactions(now: float) -> int:
    """For releases in the last 3 days, fill +1/+5/+15/+60 minute moves once each mark has passed."""
    cat = _catalogue()
    series = calendar_doc().get("series", {})
    with _db() as db:
        rows = db.execute("SELECT * FROM events WHERE t<=? AND t>=?", (int(now - 120), int(now - 3 * 86400))).fetchall()
        have = {(r["event_id"], r["market"], r["k"]) for r in db.execute(
            "SELECT event_id, market, k FROM reactions WHERE event_id IN (SELECT id FROM events WHERE t>=?)", (int(now - 3 * 86400),))}
        normals = {(r["market"], r["hour"]): r["computed"] for r in db.execute("SELECT market, hour, computed FROM normal15")}
    done = 0
    for r in rows:
        e = _event_out(r, series)
        mkts = [m for m in REACT_MARKETS.get(e["cur"] or "", []) if m in cat]
        due = [k for k in KS if now >= e["t"] + k * 60 + 60]
        missing = [m for m in mkts if any((e["id"], m, k) not in have for k in due)]
        if not missing or now - _react_tried.get(e["id"], 0) < 120:
            continue
        _react_tried[e["id"]] = now
        end = min(int(now), e["t"] + 61 * 60)
        reqs = [(m, {"ticks_history": cat[m]["deriv"], "adjust_start_time": 1, "start": e["t"] - 600, "end": end,
                     "granularity": 60, "style": "candles"}) for m in missing]
        hour = time.gmtime(e["t"]).tm_hour
        reqs += [(f"n15:{m}", {"ticks_history": cat[m]["deriv"], "adjust_start_time": 1, "count": 2000, "end": "latest",
                               "granularity": 900, "style": "candles"})
                 for m in missing if now - normals.get((m, hour), 0) > 86400]
        try:
            got = asyncio.run(_deriv_many(reqs))
            _health("deriv:reactions", True)
        except Exception as ex:
            _health("deriv:reactions", False, f"{type(ex).__name__}: {ex}")
            continue
        with _db() as db:
            for m in missing:
                for k, mv in reaction_moves(e["t"], got.get(m, [])).items():
                    if k not in due or (e["id"], m, k) in have:   # not closed yet, or already measured
                        continue
                    db.execute("INSERT OR REPLACE INTO reactions(event_id, market, k, move) VALUES(?,?,?,?)", (e["id"], m, k, mv))
                    done += 1
                nm = normal_from(got.get(f"n15:{m}", []), hour) if f"n15:{m}" in got else None
                if nm:
                    db.execute("INSERT OR REPLACE INTO normal15(market, hour, value, n, computed) VALUES(?,?,?,?,?)", (m, hour, nm[0], nm[1], now))
        break   # one release per pass keeps each pass short
    return done


# ── Background loop ──────────────────────────────────────────────────────────
_started = False
_last: dict[str, float] = {}


def _near_release(now: float, fams: tuple[str, ...]) -> bool:
    with _db() as db:
        q = "SELECT series FROM events WHERE t>=? AND t<=?"
        return any(r["series"].split("-")[0] in fams for r in db.execute(q, (int(now - 600), int(now + 180))))


def pulse_state(now: Optional[float] = None) -> dict:
    """Lightweight revision pulse so open Events & News tabs auto-update as soon as a release or forecast lands."""
    t = now or time.time()
    with _db() as db:
        n_row = db.execute("SELECT COUNT(*) AS n, COALESCE(MAX(t),0) AS mx, COALESCE(MAX(fetched),0) AS mf FROM articles").fetchone()
        e_row = db.execute("SELECT COUNT(*) AS ne, COUNT(actual) AS na, COUNT(forecast) AS nf, COUNT(prev) AS np, COALESCE(MAX(updated),0) AS mu FROM events").fetchone()
        r_row = db.execute("SELECT COUNT(*) AS nr FROM reactions").fetchone()
    n_cnt = int(n_row["n"] or 0)
    n_max = int(n_row["mx"] or 0)
    n_fet = int(n_row["mf"] or 0)
    e_cnt = int(e_row["ne"] or 0)
    e_act = int(e_row["na"] or 0)
    e_fc = int(e_row["nf"] or 0)
    e_pv = int(e_row["np"] or 0)
    e_upd = int(e_row["mu"] or 0)
    r_cnt = int(r_row["nr"] or 0)
    rev = f"{n_cnt}:{n_max}:{n_fet}:{e_cnt}:{e_act}:{e_fc}:{e_pv}:{e_upd}:{r_cnt}"
    near = _near_release(t, ("fomc", "ecb", "us", "eu", "boe", "uk", "live"))
    return {
        "rev": rev,
        "items_count": n_cnt,
        "latest_item_t": n_max,
        "events_count": e_cnt,
        "events_actuals": e_act,
        "events_forecasts": e_fc,
        "events_prevs": e_pv,
        "reactions_count": r_cnt,
        "near_release": near,
        "server_t": t,
    }


def tick(now: Optional[float] = None) -> None:
    now = now or time.time()
    near_any = _near_release(now, ("fomc", "ecb", "us", "eu", "boe", "uk", "live"))
    feed_every = 20 if near_any else 90
    if now - _last.get("feeds", 0) >= feed_every:
        _last["feeds"] = now
        fetch_feeds()
    cal_every = 30 if near_any else 300
    if now - _last.get("cal_live", 0) >= cal_every:
        _last["cal_live"] = now
        fetch_calendar_live(now)
    bls_every = 45 if _near_release(now, ("us",)) else 1800
    if now - _last.get("bls", 0) >= bls_every:
        _last["bls"] = now
        fetch_bls(now)
    if now - _last.get("react", 0) >= 25:
        _last["react"] = now
        measure_reactions(now)


def start() -> None:
    global _started
    if _started or not enabled() or os.environ.get("PROTRADER_LOCAL_PREVIEW") == "1":
        return
    _started = True

    def loop():
        try:
            seed()
        except Exception as e:   # pragma: no cover
            log.warning("econ seed failed: %s", e)
        while True:
            try:
                tick()
            except Exception as e:   # pragma: no cover
                log.warning("econ tick failed: %s", e)
            time.sleep(15)
    threading.Thread(target=loop, name="econ-events", daemon=True).start()


# ── Per-user rule, plans and the kept/broken record ─────────────────────────
DEFAULT_POLICY = {"before": 30, "after": 15, "thr": "hi", "action": "warn", "evMax": 1.0}
_CHOICES = {"before": (15, 30, 60), "after": (5, 15, 30), "thr": ("hi", "md"), "action": ("warn", "tick", "block"), "evMax": (0.5, 1.0)}
ACTS = ("out", "after", "half", "close")


def clean_policy(raw: Any) -> dict:
    out = dict(DEFAULT_POLICY)
    if isinstance(raw, dict):
        for k, opts in _CHOICES.items():
            v = raw.get(k)
            if k in ("before", "after"):
                v = int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else v
            if k == "evMax":
                v = float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else v
            if v in opts:
                out[k] = v
    return out


def clean_plan(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict) or raw.get("act") not in ACTS:
        return None
    out = {"act": raw["act"], "saved": time.time()}
    for k in ("hot", "cool", "inline"):
        v = raw.get(k)
        if isinstance(v, str) and v.strip():
            out[k] = v.strip()[:200]
    return out


def clean_log(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    mk = raw.get("market")
    if not isinstance(mk, str) or not re.match(r"^[A-Za-z0-9_]{2,24}$", mk):
        return None
    out: dict[str, Any] = {"market": mk, "inWindow": bool(raw.get("inWindow")), "kept": bool(raw.get("kept"))}
    for k in ("event", "side", "account", "decisionId", "posId", "action"):
        v = raw.get(k)
        if isinstance(v, str) and re.match(r"^[A-Za-z0-9_.:@|-]{1,80}$", v):
            out[k] = v
    m = _num(raw.get("minutes"))
    if m is not None:
        out["minutes"] = int(max(-100000, min(100000, m)))
    rp = _num(raw.get("riskPct"))
    if rp is not None:
        out["riskPct"] = round(max(0, min(100, rp)), 3)
    return out


def _limited(uid: str) -> bool:
    now = time.time()
    with _lock:
        w = [t for t in _writes.get(uid, []) if now - t < 60]
        if len(w) >= WRITES_PER_MINUTE:
            _writes[uid] = w
            return True
        w.append(now)
        _writes[uid] = w
    return False


def get_prefs(uid: str) -> dict:
    with _db() as db:
        r = db.execute("SELECT policy, plans FROM prefs WHERE uid=?", (uid,)).fetchone()
    return {"policy": clean_policy(json.loads(r["policy"]) if r and r["policy"] else None),
            "plans": json.loads(r["plans"]) if r and r["plans"] else {}}


def export_user_data(user_id) -> dict:
    uid = str(user_id)
    p = get_prefs(uid)
    with _db() as db:
        lg = [json.loads(r["body"]) | {"t": r["t"]} for r in db.execute("SELECT t, body FROM policy_log WHERE uid=? ORDER BY t", (uid,))]
    return {"newsPolicy": p["policy"], "newsPlans": p["plans"], "newsPolicyLog": lg}


def delete_user_data(user_id) -> int:
    uid = str(user_id)
    with _db() as db:
        n = db.execute("DELETE FROM policy_log WHERE uid=?", (uid,)).rowcount
        n += db.execute("DELETE FROM prefs WHERE uid=?", (uid,)).rowcount
    return n


# ── News feed: official articles plus released calendar events ──────────────
def news_items(since: int, until: int, limit: int = 200) -> list[dict]:
    with _db() as db:
        arts = [dict(r) for r in db.execute("SELECT * FROM articles WHERE t>=? AND t<=? ORDER BY t DESC LIMIT ?", (since, until, limit))]
    for a in arts:
        a["topics"] = [x for x in (a.get("topics") or "").split(",") if x]
        a["type"] = "official"
        a["rights"] = SOURCES.get(a["src"], {}).get("show", "")
        a.pop("fetched", None)
    return arts


# ── HTTP ─────────────────────────────────────────────────────────────────────
def mount(app: FastAPI, accounts_mod) -> APIRouter:
    r = APIRouter()

    def user(request: Request):
        try:
            return accounts_mod.user_from_request(request)
        except Exception:
            return None

    def off():
        return JSONResponse({"enabled": False}, headers={"Cache-Control": "no-store"})

    def cross(request: Request) -> bool:
        site = (request.headers.get("sec-fetch-site") or "").lower()
        return bool(site) and site not in ("same-origin", "none")

    @r.get("/api/events/status", include_in_schema=False)
    def status(request: Request):
        if not enabled():
            return off()
        u = user(request)
        doc = calendar_doc()
        return JSONResponse({"enabled": True, "now": time.time(), "covered": COVERED, "coversUntil": doc.get("covers_until"),
                             "calendarBuilt": doc.get("built"), "health": health(), "signedIn": bool(u),
                             "instructor": bool(u and u.get("role") == "teacher"),
                             "blsApi": bool(os.environ.get("BLS_API_KEY", "").strip()),
                             "sources": SOURCES}, headers={"Cache-Control": "no-store"})

    @r.get("/api/events/coverage", include_in_schema=False)
    def cov():
        if not enabled():
            return off()
        cat = _catalogue()
        return JSONResponse({"markets": {m: coverage(m, cat) for m in cat}, "needNames": NEED_NAMES, "covered": COVERED},
                            headers={"Cache-Control": "public, max-age=300"})

    @r.get("/api/events/calendar", include_in_schema=False)
    def cal(request: Request, start: int = 0, end: int = 0):
        if not enabled():
            return off()
        now = int(time.time())
        start = start or now - 7 * 86400
        end = end or now + 14 * 86400
        if end - start > 120 * 86400:
            end = start + 120 * 86400
        evs = events_between(start, end)
        usual = {s: usual_moves(s, now) for s in {e["series"] for e in evs}}
        return JSONResponse({"events": evs, "usual": usual, "normal": normal_moves(), "now": time.time()},
                            headers={"Cache-Control": "no-store"})

    @r.get("/api/news/feed", include_in_schema=False)
    def feed(request: Request, since: int = 0, until: int = 0):
        if not enabled():
            return off()
        now = int(time.time())
        return JSONResponse({"items": news_items(since or now - 21 * 86400, until or now), "health": health(), "rev": pulse_state()["rev"], "now": time.time()},
                            headers={"Cache-Control": "no-store"})

    @r.get("/api/events/pulse", include_in_schema=False)
    def pulse(request: Request):
        if not enabled():
            return off()
        return JSONResponse(pulse_state(), headers={"Cache-Control": "no-store"})

    async def body_of(request: Request):
        try:
            return await request.json()
        except Exception:
            return None

    @r.post("/api/events/value", include_in_schema=False)
    async def value(request: Request):
        if not enabled():
            return off()
        u = user(request)
        if not u or u.get("role") != "teacher":
            return JSONResponse({"error": "Only an instructor can enter forecasts and results."}, status_code=403)
        if cross(request):
            return JSONResponse({"error": "Cross-site request refused."}, status_code=403)
        if _limited(str(u["id"])):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        b = await body_of(request)
        if not isinstance(b, dict) or not isinstance(b.get("id"), str) or b.get("field") not in ("forecast", "actual", "prev"):
            return JSONResponse({"error": "Send id, field and value."}, status_code=400)
        v = None if b.get("value") in (None, "") else _num(b.get("value"))
        if b.get("value") not in (None, "") and v is None:
            return JSONResponse({"error": "That is not a number."}, status_code=400)
        name = (u.get("name") or "Instructor").split(" ")[0][:40] + " (instructor)"
        note = b.get("note") if isinstance(b.get("note"), str) else None
        if not set_value(b["id"], b["field"], v, name, note, str(u["id"])):
            return JSONResponse({"error": "No such event."}, status_code=404)
        return JSONResponse({"ok": True})

    @r.get("/api/events/prefs", include_in_schema=False)
    def prefs_get(request: Request):
        if not enabled():
            return off()
        u = user(request)
        if not u:
            return JSONResponse({"error": "Sign in to keep your rule on every device."}, status_code=401)
        uid = str(u["id"])
        p = get_prefs(uid)
        with _db() as db:
            lg = [json.loads(x["body"]) | {"t": x["t"]} for x in db.execute(
                "SELECT t, body FROM policy_log WHERE uid=? ORDER BY t DESC LIMIT 200", (uid,))]
        return JSONResponse({**p, "log": lg}, headers={"Cache-Control": "no-store"})

    @r.post("/api/events/prefs", include_in_schema=False)
    async def prefs_set(request: Request):
        if not enabled():
            return off()
        u = user(request)
        if not u:
            return JSONResponse({"error": "Sign in to keep your rule on every device."}, status_code=401)
        if cross(request):
            return JSONResponse({"error": "Cross-site request refused."}, status_code=403)
        uid = str(u["id"])
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        b = await body_of(request)
        if not isinstance(b, dict):
            return JSONResponse({"error": "Send JSON."}, status_code=400)
        cur = get_prefs(uid)
        pol = clean_policy(b["policy"]) if "policy" in b else cur["policy"]
        plans = cur["plans"]
        if isinstance(b.get("plan"), dict) and isinstance(b["plan"].get("event"), str) and re.match(r"^[a-z0-9-]{3,40}$", b["plan"]["event"]):
            pl = clean_plan(b["plan"])
            if pl:
                plans[b["plan"]["event"]] = pl
            else:
                plans.pop(b["plan"]["event"], None)
            if len(plans) > MAX_PLANS_PER_USER:
                for k in sorted(plans, key=lambda k: plans[k].get("saved", 0))[:len(plans) - MAX_PLANS_PER_USER]:
                    plans.pop(k, None)
        with _db() as db:
            db.execute("INSERT INTO prefs(uid, policy, plans, updated) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET policy=excluded.policy, plans=excluded.plans, updated=excluded.updated",
                       (uid, json.dumps(pol), json.dumps(plans), time.time()))
        return JSONResponse({"ok": True, "policy": pol, "plans": plans})

    @r.post("/api/events/log", include_in_schema=False)
    async def log_order(request: Request):
        if not enabled():
            return off()
        u = user(request)
        if not u:
            return JSONResponse({"error": "Sign in to keep this record."}, status_code=401)
        if cross(request):
            return JSONResponse({"error": "Cross-site request refused."}, status_code=403)
        uid = str(u["id"])
        if _limited(uid):
            return JSONResponse({"error": "Saving too often."}, status_code=429)
        row = clean_log(await body_of(request))
        if not row:
            return JSONResponse({"error": "Send market, inWindow and kept."}, status_code=400)
        with _db() as db:
            db.execute("INSERT INTO policy_log(uid, t, body) VALUES(?,?,?)", (uid, time.time(), json.dumps(row)))
            n = db.execute("SELECT COUNT(*) FROM policy_log WHERE uid=?", (uid,)).fetchone()[0]
            if n > MAX_LOG_PER_USER:
                db.execute("DELETE FROM policy_log WHERE id IN (SELECT id FROM policy_log WHERE uid=? ORDER BY t LIMIT ?)", (uid, n - MAX_LOG_PER_USER))
        return JSONResponse({"ok": True})

    app.include_router(r)
    if enabled():
        try:
            seed()
        except Exception as e:   # pragma: no cover
            log.warning("econ seed failed: %s", e)
        start()
    return r
