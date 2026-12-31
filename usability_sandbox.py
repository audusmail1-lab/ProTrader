"""Isolated, server-enforced Guest Usability Beta Sandbox for PROTrader.

Run locally or on a free ephemeral container:
    python3 -m usability_sandbox --host 127.0.0.1 --port 8088 --ttl-hours 72

Security model (all enforced server-side before dashboard.app sees a request):
  1. Scrubs every broker, AI, billing, push, Telegram, R2, and admin env var
     BEFORE importing dashboard, and points all 18 DB/state paths into a
     disposable temporary directory deleted on exit.
  2. Rejects EVERY WebSocket upgrade on every path with HTTP 403 before accept.
  3. Denies broker (cTrader, MT5), execution, APEX, Sentinel live/admin/research,
     auth/SSO/account, notifications, voice, support, community, prop, journal,
     and external Yahoo-scraping routes with HTTP 403 JSON.
  4. Serves deterministic synthetic OHLCV candles and quotes (zero outbound
     network calls) and clearly labeled simulated fixtures for Oracle AI,
     Sentinel board/feed/stats, and ARIA AI (via aria_ai.MockProvider).
  5. Enforces per-IP rate limits (429 + Retry-After), optional time-limited
     expiry (SANDBOX_EXPIRES_AT -> 410 Gone), and strict CSP (connect-src 'self').
"""
from __future__ import annotations

import argparse
import atexit
from collections import OrderedDict, deque
from datetime import datetime, timezone
import hashlib
import hmac
from http.cookies import SimpleCookie
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parent

# ── Environment scrubbing & disposable state ─────────────────────────────────

SCRUB_ENV_KEYS = (
    # AI & Voice providers
    "GEMINI_API_KEY",
    "GEMINI_FREE_TIER_CONFIRMED",
    "ANTHROPIC_API_KEY",
    "ELEVENLABS_API_KEY",
    "ORACLE_ELEVENLABS_AGENT_ID",
    "ELEVENLABS_AGENT_ID",
    # cTrader broker & pilot credentials
    "CTRADER_TRADE",
    "CTRADER_TRADE_CLIENT_ID",
    "CTRADER_TRADE_CLIENT_SECRET",
    "CTRADER_TRADE_TOKEN_KEY",
    "CTRADER_TRADE_LIVE_OWNER",
    "CTRADER_CLIENT_ID",
    "CTRADER_CLIENT_SECRET",
    "CTRADER_TOKEN_KEY",
    "CTRADER_LINK_MODE",
    "CTRADER_DEMO_ORDERS",
    "CTRADER_HOSTED_ONE_SEND_UNTIL",
    "CTRADER_PREVIEW_OWNER_KEY",
    "CTRADER_DEMO_USER_ID",
    "CTRADER_DEMO_ACCOUNT_ID",
    # MT5 & Academy / Auth secrets
    "MT5_BRIDGE_KEY",
    "MT5_BINDING_KEY",
    "ACCOUNTS_SECRET",
    "ACADEMY_API_KEY",
    "ACADEMY_WEBHOOK_SECRET",
    # Sentinel live / admin
    "SENTINEL_ADMIN_KEY",
    "SENTINEL_LIVE_ENABLED",
    "SENTINEL_DRIFT_ENABLED",
    # Outbound notifications, push, storage, external data
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "VAPID_PUBLIC_KEY",
    "VAPID_PRIVATE_KEY",
    "VAPID_SUBJECT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_PUBLIC_URL",
    "BLS_API_KEY",
    "APEX_INTERNAL_TOKEN",
    # ARIA provider overrides that might point at paid endpoints
    "ARIA_AI_SALT",
    "ARIA_LIVE_WS_URL",
    "ARIA_ELEVEN_API_ROOT",
    "ORACLE_PUBLIC_ORIGIN",
    "ORACLE_ALLOWED_USER_IDS",
    # Tester access token (read before scrubbing and kept in memory only)
    "SANDBOX_ACCESS_TOKEN",
)

STATE_DB_ENV_MAP = {
    "ACCOUNTS_DB": "accounts.db",
    "SENTINEL_DB": "sentinel.db",
    "SENTINEL_RESEARCH_DB": "sentinel_research.db",
    "NOTIFY_STATE": "notify.json",
    "ARIA_AI_DB": "aria_ai.db",
    "ARIA_CLAUDE_BUDGET_DB": "aria_claude_budget.db",
    "ARIA_ELEVEN_LEDGER_DB": "aria_eleven_ledger.db",
    "RISK_POLICY_DB": "risk_policy.db",
    "DECISION_DNA_DB": "decision_dna.db",
    "JOURNAL_DB": "journal.db",
    "DAY_DB": "day.db",
    "ECON_DB": "econ_events.db",
    "PROP_DB": "prop_mode.db",
    "COMMUNITY_DB": "community.db",
    "COMMUNITY_SNAPSHOT_DIR": "community_snapshots",
    "COMMUNITY_VIDEO_DIR": "community_videos",
    "APEX_FOLLOW_DB": "apex_follow.db",
    "SUPPORT_REPORTS_DB": "support_reports.db",
}

_CLEANUP_REGISTERED: set[str] = set()


def configure_sandbox_environment(state_dir: Path | None = None) -> Path:
    """Scrub all secrets and point every DB/state var at a disposable temp dir."""
    if state_dir is None:
        raw_dir = tempfile.mkdtemp(prefix="pt-usability-sandbox-")
        directory = Path(raw_dir).resolve()
        if raw_dir not in _CLEANUP_REGISTERED:
            _CLEANUP_REGISTERED.add(raw_dir)
            atexit.register(lambda p=raw_dir: shutil.rmtree(p, ignore_errors=True))
    else:
        directory = Path(state_dir).resolve()
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)

    for key in SCRUB_ENV_KEYS:
        os.environ.pop(key, None)

    (directory / "community_snapshots").mkdir(parents=True, exist_ok=True)
    (directory / "community_videos").mkdir(parents=True, exist_ok=True)

    for env_key, rel_name in STATE_DB_ENV_MAP.items():
        os.environ[env_key] = str(directory / rel_name)

    os.environ.update({
        "PROTRADER_USABILITY_SANDBOX": "1",
        "PROTRADER_LOCAL_PREVIEW": "1",
        "SENTINEL_ENABLED": "0",
        "ORACLE_REMOTE_ENABLED": "0",
        "ORACLE_GEMINI_ENABLED": "0",
        "ARIA_AI_ENABLED": "1",
        "ARIA_AI_PROVIDER": "mock",
        "ARIA_AI_ALLOW_MOCK": "1",
        "ARIA_AI_GUESTS": "1",
        "ARIA_CLAUDE_ENABLED": "0",
        "ARIA_ELEVEN_ENABLED": "0",
        "ARIA_GEMINI_VOICE": "0",
        "ARIA_LIVE_VOICE": "off",
        "CTRADER_TRADE": "0",
        "COMMUNITY_ENABLED": "0",
        "PROP_WORKER_ENABLED": "0",
        "ECON_EVENTS": "0",
    })
    return directory


def get_build_sha() -> str:
    env_sha = (os.getenv("SANDBOX_BUILD_SHA") or os.getenv("RENDER_GIT_COMMIT") or "").strip()
    if env_sha:
        return env_sha[:12]
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short=12", "HEAD"],
            cwd=str(ROOT),
            stderr=subprocess.DEVNULL,
            timeout=3,
        )
        return out.decode("utf-8", "ignore").strip() or "unknown"
    except Exception:
        return "unknown"


def parse_expires_at(raw: str | None = None, *, default_ttl_hours: float = 72.0) -> float:
    text = (raw if raw is not None else os.getenv("SANDBOX_EXPIRES_AT", "")).strip()
    if not text:
        return time.time() + max(0.01, default_ttl_hours) * 3600.0
    try:
        return float(text)
    except ValueError:
        pass
    try:
        norm = text.replace("Z", "+00:00")
        return datetime.fromisoformat(norm).timestamp()
    except ValueError:
        return time.time() + max(0.01, default_ttl_hours) * 3600.0


# ── Deterministic synthetic market data (zero outbound network calls) ────────

# (base_price, decimals, vol_per_bar_pct, spread_abs, display_label, asset_class)
SYNTHETIC_INSTRUMENTS: dict[str, tuple[float, int, float, float, str, str]] = {
    "frxEURUSD": (1.08420, 5, 0.0014, 0.00010, "EUR/USD", "forex"),
    "frxGBPUSD": (1.26840, 5, 0.0016, 0.00012, "GBP/USD", "forex"),
    "frxUSDJPY": (154.320, 3, 0.0018, 0.014, "USD/JPY", "forex"),
    "frxUSDCHF": (0.88650, 5, 0.0014, 0.00012, "USD/CHF", "forex"),
    "frxGBPJPY": (195.740, 3, 0.0021, 0.022, "GBP/JPY", "forex"),
    "frxEURJPY": (167.320, 3, 0.0018, 0.018, "EUR/JPY", "forex"),
    "frxEURGBP": (0.85480, 5, 0.0011, 0.00010, "EUR/GBP", "forex"),
    "frxEURCHF": (0.96120, 5, 0.0012, 0.00014, "EUR/CHF", "forex"),
    "frxEURCAD": (1.50850, 5, 0.0015, 0.00018, "EUR/CAD", "forex"),
    "frxEURAUD": (1.65720, 5, 0.0017, 0.00020, "EUR/AUD", "forex"),
    "frxEURNZD": (1.84250, 5, 0.0018, 0.00024, "EUR/NZD", "forex"),
    "frxGBPCAD": (1.76520, 5, 0.0017, 0.00022, "GBP/CAD", "forex"),
    "frxGBPAUD": (1.93880, 5, 0.0019, 0.00024, "GBP/AUD", "forex"),
    "frxGBPCHF": (1.12460, 5, 0.0016, 0.00020, "GBP/CHF", "forex"),
    "frxGBPNZD": (2.15600, 5, 0.0020, 0.00028, "GBP/NZD", "forex"),
    "frxUSDCAD": (1.39150, 5, 0.0014, 0.00012, "USD/CAD", "forex"),
    "frxAUDUSD": (0.65420, 5, 0.0016, 0.00012, "AUD/USD", "forex"),
    "frxAUDJPY": (100.950, 3, 0.0019, 0.018, "AUD/JPY", "forex"),
    "frxAUDCAD": (0.91020, 5, 0.0014, 0.00016, "AUD/CAD", "forex"),
    "frxAUDCHF": (0.58000, 5, 0.0015, 0.00016, "AUD/CHF", "forex"),
    "frxAUDNZD": (1.11160, 5, 0.0013, 0.00018, "AUD/NZD", "forex"),
    "frxNZDUSD": (0.58850, 5, 0.0017, 0.00014, "NZD/USD", "forex"),
    "frxNZDJPY": (90.820, 3, 0.0019, 0.020, "NZD/JPY", "forex"),
    "frxCADJPY": (110.900, 3, 0.0017, 0.018, "CAD/JPY", "forex"),
    "frxCHFJPY": (174.080, 3, 0.0018, 0.022, "CHF/JPY", "forex"),
    "frxXAUUSD": (2648.50, 2, 0.0028, 0.25, "XAU/USD (Gold)", "metal"),
    "frxXAGUSD": (30.840, 3, 0.0036, 0.025, "XAG/USD (Silver)", "metal"),
    "cryBTCUSD": (96420.0, 2, 0.0075, 18.0, "BTC/USD", "crypto"),
    "cryETHUSD": (3420.50, 2, 0.0085, 1.8, "ETH/USD", "crypto"),
    "crySOLUSD": (198.40, 2, 0.0110, 0.18, "SOL/USD", "crypto"),
    "cryXRPUSD": (2.3450, 4, 0.0120, 0.0025, "XRP/USD", "crypto"),
    "frxNAS100": (21480.0, 2, 0.0032, 1.5, "NAS100", "index"),
    "OTC_NDX": (21480.0, 2, 0.0032, 1.5, "NAS100", "index"),
    "frxSPX500": (6012.50, 2, 0.0022, 0.6, "SPX500", "index"),
    "OTC_SPC": (6012.50, 2, 0.0022, 0.6, "SPX500", "index"),
    "frxUS30": (43890.0, 2, 0.0024, 3.0, "US30", "index"),
    "OTC_DJI": (43890.0, 2, 0.0024, 3.0, "US30", "index"),
    "frxUK100": (8240.0, 2, 0.0020, 1.2, "UK100", "index"),
    "OTC_FTSE": (8240.0, 2, 0.0020, 1.2, "UK100", "index"),
    "frxGER40": (19980.0, 2, 0.0022, 1.4, "GER40", "index"),
    "OTC_GDAXI": (19980.0, 2, 0.0022, 1.4, "GER40", "index"),
    "R_10": (6420.50, 2, 0.0018, 0.35, "Volatility 10 Index", "synthetic"),
    "R_25": (2318.40, 2, 0.0028, 0.25, "Volatility 25 Index", "synthetic"),
    "R_50": (214.850, 3, 0.0040, 0.04, "Volatility 50 Index", "synthetic"),
    "R_75": (384200.0, 2, 0.0055, 65.0, "Volatility 75 Index", "synthetic"),
    "R_100": (1482.30, 2, 0.0058, 0.35, "Volatility 100 Index", "synthetic"),
    "1HZ10V": (9180.20, 2, 0.0019, 0.45, "Volatility 10 (1s)", "synthetic"),
    "1HZ25V": (4820.60, 2, 0.0030, 0.40, "Volatility 25 (1s)", "synthetic"),
    "1HZ50V": (182.420, 3, 0.0042, 0.04, "Volatility 50 (1s)", "synthetic"),
    "1HZ75V": (7142.30, 2, 0.0055, 1.20, "Volatility 75 (1s)", "synthetic"),
    "1HZ100V": (612.80, 2, 0.0060, 0.18, "Volatility 100 (1s)", "synthetic"),
    "CRASH500": (4285.60, 2, 0.0038, 0.45, "Crash 500 Index", "synthetic"),
    "CRASH1000": (6120.40, 2, 0.0032, 0.55, "Crash 1000 Index", "synthetic"),
    "BOOM500": (11842.4, 2, 0.0038, 0.90, "Boom 500 Index", "synthetic"),
    "BOOM1000": (14280.6, 2, 0.0032, 1.10, "Boom 1000 Index", "synthetic"),
}

ALLOWED_GRANULARITIES = (60, 300, 900, 3600, 14400, 86400)
_VALID_SYMBOL_RE = re.compile(r"^[A-Za-z0-9_.-]{1,24}$")

SYMBOL_ALIASES = {
    "OTC_NDX": "frxNAS100",
    "OTC_SPC": "frxSPX500",
    "OTC_DJI": "frxUS30",
}


def _symbol_spec(symbol: str) -> tuple[float, int, float, float, str, str]:
    canon = SYMBOL_ALIASES.get(symbol, symbol)
    if canon in SYNTHETIC_INSTRUMENTS:
        return SYNTHETIC_INSTRUMENTS[canon]
    digest = int(hashlib.sha256(canon.encode("utf-8")).hexdigest()[:8], 16)
    base = 50.0 + (digest % 4000) / 10.0
    dp = 2 if base >= 10 else 4
    return (base, dp, 0.0025, round(base * 0.0002, dp), canon, "synthetic")


def _det_rand(seed_bytes: bytes) -> float:
    """Deterministic float in [-1.0, 1.0]."""
    val = int.from_bytes(hashlib.blake2b(seed_bytes, digest_size=4).digest(), "big")
    return (val / 0xFFFFFFFF) * 2.0 - 1.0


def _wave_price(canon: str, t_sec: float) -> float:
    """Continuous deterministic price curve in Unix seconds so ALL timeframes and
    the live quote endpoint agree seamlessly with zero cliff jumps."""
    base, _dp, vol_pct, _spread, _label, _cls = _symbol_spec(canon)
    amp = base * vol_pct
    sym_hash = int(hashlib.sha256(canon.encode("utf-8")).hexdigest()[:6], 16)
    phase1 = (sym_hash % 628) / 100.0
    phase2 = ((sym_hash >> 8) % 628) / 100.0
    bias = 1.0 if (sym_hash % 2 == 0) else -1.0

    # Express frequencies in cycles per real hour / day / 15m so every TF sees coherent swings.
    hrs = t_sec / 3600.0
    w_macro = bias * math.sin(hrs * 0.08 + phase1) * 4.0
    w_swing = math.sin(hrs * 0.42 + phase2) * 2.1
    w_mid = math.cos(hrs * 1.45 + phase1) * 0.95
    w_micro = math.sin(hrs * 5.20 + phase2) * 0.42
    w_tick = math.sin(t_sec * 0.09 + sym_hash) * 0.08
    return max(base * 0.55, base + (w_macro + w_swing + w_mid + w_micro + w_tick) * amp)


def generate_candles(
    symbol: str,
    granularity: int = 900,
    count: int = 300,
    *,
    now: float | None = None,
) -> list[dict[str, float | int]]:
    """Generate deterministic OHLC candles aligned to the granularity grid.

    Every bar samples the continuous `_wave_price` curve so 1m/5m/15m/1h/4h/1d
    and `/quotes` share the exact same live price without cliff gaps.
    """
    gran = int(granularity) if int(granularity) in ALLOWED_GRANULARITIES else 900
    n = max(30, min(int(count), 1000))
    now_f = float(now if now is not None else time.time())
    now_s = int(now_f)
    latest_epoch = (now_s // gran) * gran
    canon = SYMBOL_ALIASES.get(symbol, symbol)
    base, dp, vol_pct, _spread, _label, _cls = _symbol_spec(canon)

    tf_scale = math.sqrt(gran / 900.0)
    wick_vol = base * vol_pct * max(0.18, min(tf_scale * 0.35, 1.4))

    start_epoch = latest_epoch - (n - 1) * gran
    candles: list[dict[str, float | int]] = []

    for i in range(n):
        ep = start_epoch + i * gran
        t_open = float(ep)
        t_close = now_f if i == n - 1 else float(ep + gran)
        raw_open = _wave_price(canon, t_open)
        raw_close = _wave_price(canon, t_close)

        # Sample intra-bar checkpoints so wicks naturally match the curve path.
        mids = [_wave_price(canon, t_open + (t_close - t_open) * k / 4.0) for k in (1, 2, 3)]
        up_wick = (abs(_det_rand(f"{canon}:{gran}:{ep}:h".encode())) * 0.55 + 0.08) * wick_vol
        dn_wick = (abs(_det_rand(f"{canon}:{gran}:{ep}:l".encode())) * 0.55 + 0.08) * wick_vol

        o = round(raw_open, dp)
        c = round(raw_close, dp)
        h = round(max([raw_open, raw_close, *mids]) + up_wick, dp)
        l = round(max(10 ** (-dp), min([raw_open, raw_close, *mids]) - dn_wick), dp)

        if h < max(o, c):
            h = max(o, c)
        if l > min(o, c):
            l = min(o, c)
        if h == l:
            h = round(h + 10 ** (-dp), dp)

        candles.append({
            "epoch": ep,
            "open": o,
            "high": h,
            "low": l,
            "close": c,
        })

    return candles


def generate_quote(symbol: str, *, now: float | None = None) -> dict[str, Any]:
    """Generate a live-breathing synthetic bid/ask quote from the same continuous curve."""
    canon = SYMBOL_ALIASES.get(symbol, symbol)
    _base, dp, _vol_pct, spread, label, asset_class = _symbol_spec(canon)
    now_f = float(now if now is not None else time.time())
    last = _wave_price(canon, now_f)
    open_day = _wave_price(canon, now_f - 86400.0)
    half_spread = spread / 2.0
    bid = round(max(10 ** (-dp), last - half_spread), dp)
    ask = round(bid + spread, dp)
    mid = round((bid + ask) / 2.0, dp)
    chg_pct = round(((mid - open_day) / open_day) * 100.0, 3) if open_day else 0.0
    return {
        "symbol": symbol,
        "label": label,
        "assetClass": asset_class,
        "bid": bid,
        "ask": ask,
        "quote": mid,
        "last": mid,
        "spread": round(ask - bid, dp),
        "changePct": chg_pct,
        "epoch": int(now_f),
        "simulated": True,
        "source": "Simulated (Guest Beta)",
    }


# ── Sanitized Oracle & Sentinel fixtures ─────────────────────────────────────

_ORACLE_LOCK = threading.Lock()
_ORACLE_SESSIONS: OrderedDict[str, dict[str, Any]] = OrderedDict()
_ORACLE_MAX_SESSIONS = 32
_ORACLE_TTL_S = 1800
_ORACLE_CONV_RE = re.compile(r"^conv_sbx_[a-f0-9]{16}$")
_ORACLE_IMG_TYPES = {"image/png", "image/jpeg", "image/webp"}
_ORACLE_IMG_MAX_BYTES = 5 * 1024 * 1024


def _prune_oracle_sessions(now: float) -> None:
    expired = [cid for cid, s in _ORACLE_SESSIONS.items() if now - s["created"] > _ORACLE_TTL_S]
    for cid in expired:
        _ORACLE_SESSIONS.pop(cid, None)
    while len(_ORACLE_SESSIONS) > _ORACLE_MAX_SESSIONS:
        _ORACLE_SESSIONS.popitem(last=False)


def _valid_image_magic(data: bytes, content_type: str) -> bool:
    if content_type == "image/png":
        return len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n"
    if content_type == "image/jpeg":
        return len(data) >= 3 and data[:3] == b"\xff\xd8\xff"
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


def _oracle_simulated_reply(text: str, evidence: dict[str, Any] | None, purpose: str) -> str:
    ev = evidence if isinstance(evidence, dict) else {}
    sym = str(ev.get("symbol") or "active chart")[:32]
    tf = str(ev.get("timeframe") or "15m")[:12]
    frames = ev.get("frames") if isinstance(ev.get("frames"), dict) else {}
    tf_frame = frames.get(tf) if isinstance(frames.get(tf), dict) else {}
    last_close = tf_frame.get("lastClose")
    st = tf_frame.get("structure") if isinstance(tf_frame.get("structure"), dict) else {}
    trend = str(st.get("trend") or "developing")
    pos = str(tf_frame.get("lastClosePosition") or "inside")
    q_preview = text.strip().replace("\n", " ")[:120]

    header = "**[Simulated Oracle AI Fixture — No Live AI Key]**"
    if purpose == "review":
        return (
            f"{header}\n\n"
            f"**Simulated Review · {sym} ({tf})**\n"
            f"- **Closed-bar snapshot:** Last close `{last_close if last_close is not None else 'n/a'}`, "
            f"confirmed swing structure `{trend}`, price position vs prior 20-bar range `{pos}`.\n"
            f"- **What supports caution:** This fixture summarizes submitted evidence shape only and does "
            f"not run a live language model or forecast price direction.\n"
            f"- **Paper planning reminder:** Define your entry trigger, invalidation (stop loss), and target "
            f"on the chart before sizing risk. Order submission is disabled in this Guest Usability Beta."
        )
    return (
        f"{header}\n\n"
        f"Received your question for **{sym} ({tf})**: *\"{q_preview}\"*\n\n"
        f"- **Evidence read (simulated):** Swing structure `{trend}` · Close position `{pos}`"
        f"{f' · Last close `{last_close}`' if last_close is not None else ''}.\n"
        f"- **Educational note:** Treat missing higher-timeframe or news context as unknown. "
        f"In this Guest Usability Beta, Oracle uses a deterministic fixture instead of a live AI API key.\n"
        f"- **Safety:** Paper planning only — no broker connection or order execution is available."
    )


def _sentinel_markets_fixture() -> dict[str, Any]:
    groups_map: dict[str, list[dict[str, str]]] = {}
    for sym, (_base, _dp, _vol, _sp, label, asset_class) in SYNTHETIC_INSTRUMENTS.items():
        if sym in SYMBOL_ALIASES:
            continue
        grp = asset_class.capitalize()
        mode = "synthetic" if asset_class == "synthetic" else "real"
        groups_map.setdefault(grp, []).append({"id": sym, "label": label, "mode": mode})
    return {
        "simulated": True,
        "groups": [{"name": k, "markets": v} for k, v in groups_map.items()],
        "focus": [
            {"id": "frxEURUSD", "tfs": ["15m", "1h"]},
            {"id": "frxGBPUSD", "tfs": ["15m", "1h"]},
            {"id": "frxXAUUSD", "tfs": ["15m", "1h"]},
            {"id": "cryBTCUSD", "tfs": ["15m", "1h"]},
            {"id": "frxNAS100", "tfs": ["15m", "1h"]},
            {"id": "R_75", "tfs": ["15m", "1h"]},
        ],
        "max": 12,
        "total": sum(len(v) for v in groups_map.values()),
        "supported_tfs": ["15m", "1h"],
    }


def _sentinel_board_fixture() -> dict[str, Any]:
    now = time.time()
    specs = [
        ("frxEURUSD", "15m", "real", "QUALIFIED", "buy", 8, "A", 1.08420, 1.08210, 1.08860, "unproven"),
        ("frxGBPUSD", "1h", "real", "WAITING", "buy", 7, None, 1.26840, 1.26490, 1.27560, "unproven"),
        ("frxXAUUSD", "15m", "real", "QUALIFIED", "sell", 8, "A", 2648.50, 2659.20, 2627.10, "unproven"),
        ("cryBTCUSD", "1h", "real", "WAITING", "buy", 6, None, 96420.0, 95280.0, 98750.0, "unproven"),
        ("frxNAS100", "15m", "real", "OBSERVER", "sell", 5, None, 21480.0, 21545.0, 21350.0, "unproven"),
        ("R_75", "15m", "synthetic", "OBSERVER", "buy", 5, None, 384200.0, 381900.0, 388900.0, "unproven"),
    ]
    rows = []
    for sym, tf, mode, verdict, side, score, grade, entry, sl, tp, evidence in specs:
        sec = 900 if tf == "15m" else 3600
        bar_open = (int(now) // sec) * sec - sec
        rows.append({
            "market": sym,
            "tf": tf,
            "mode": mode,
            "verdict": verdict,
            "dir": side,
            "score": score,
            "gates": [i < score for i in range(10)],
            "grade": grade,
            "bar": bar_open,
            "entry": entry,
            "sl": sl,
            "tp": tp,
            "sl_dist": abs(entry - sl),
            "htf_status": "available",
            "block": None,
            "age_seconds": 45.0,
            "entry_fresh": verdict == "QUALIFIED",
            "entry_eligible": False,  # Sandbox never marks orders executable
            "evidence": evidence,
            "simulated": True,
            "note": "Simulated fixture setup (not live scanner output).",
        })
    return {
        "updated": now,
        "simulated": True,
        "note": "Simulated Sentinel board — live scanner disabled in Guest Usability Beta.",
        "rows": rows,
    }


def _sentinel_feed_fixture() -> dict[str, Any]:
    now = time.time()
    closed = [
        {
            "id": "sbx-sample-1",
            "market": "frxEURUSD",
            "tf": "15m",
            "mode": "real",
            "dir": "buy",
            "score": 8,
            "gates": [True] * 8 + [False, False],
            "grade": "A",
            "status": "closed",
            "outcome": "win",
            "r": 1.8,
            "entry": 1.08120,
            "sl": 1.07940,
            "tp": 1.08480,
            "sl_dist": 0.00180,
            "opened_at": now - 18000,
            "closed_at": now - 10800,
            "engine": "sandbox-fixture",
            "model": "simulated",
            "stage": "target",
            "simulated": True,
        },
        {
            "id": "sbx-sample-2",
            "market": "frxXAUUSD",
            "tf": "1h",
            "mode": "real",
            "dir": "sell",
            "score": 7,
            "gates": [True] * 7 + [False] * 3,
            "grade": None,
            "status": "closed",
            "outcome": "loss",
            "r": -1.0,
            "entry": 2655.40,
            "sl": 2663.90,
            "tp": 2638.40,
            "sl_dist": 8.50,
            "opened_at": now - 46800,
            "closed_at": now - 39600,
            "engine": "sandbox-fixture",
            "model": "simulated",
            "stage": "stop",
            "simulated": True,
        },
        {
            "id": "sbx-sample-3",
            "market": "cryBTCUSD",
            "tf": "1h",
            "mode": "real",
            "dir": "buy",
            "score": 8,
            "gates": [True] * 8 + [False, False],
            "grade": "A",
            "status": "closed",
            "outcome": "win",
            "r": 1.2,
            "entry": 95180.0,
            "sl": 94380.0,
            "tp": 96780.0,
            "sl_dist": 800.0,
            "opened_at": now - 86400,
            "closed_at": now - 72000,
            "engine": "sandbox-fixture",
            "model": "simulated",
            "stage": "trail",
            "simulated": True,
        },
    ]
    return {
        "simulated": True,
        "note": "Simulated sample paper records (zero real trades or owner data).",
        "open": [],
        "closed": closed,
        "current": {"open": [], "closed": closed},
        "cohort": {"engine": "sandbox-fixture", "model": "simulated"},
        "includes_legacy": False,
    }


def _sentinel_stats_fixture() -> dict[str, Any]:
    summary = {
        "n": 3,
        "wins": 2,
        "losses": 1,
        "win_rate": 66.7,
        "avg_r": 0.67,
        "total_r": 2.0,
        "profit_factor": 3.0,
        "expectancy_r": 0.67,
    }
    return {
        "simulated": True,
        "note": "Simulated Sentinel statistics (zero real trades or owner data).",
        "journal": {
            "all": summary,
            "exec": summary,
            "real": summary,
            "synthetic": {"n": 0, "wins": 0, "losses": 0, "win_rate": 0.0, "avg_r": 0.0, "total_r": 0.0},
            "by_slice": [],
            "by_elliott": [],
            "management": {},
            "shadow": {},
            "by_grade": [],
        },
        "evidence": {},
        "baseline": None,
        "cohort": {"engine": "sandbox-fixture", "model": "simulated"},
    }


def _sentinel_status_fixture() -> dict[str, Any]:
    return {
        "enabled": False,
        "running": False,
        "simulated": True,
        "note": "Simulated Sentinel snapshot — live scanner and execution disabled in Guest Usability Beta.",
        "started_at": None,
        "last_cycle": time.time(),
        "cycles": 0,
        "last_error": None,
        "timeframes": ["15m", "1h"],
        "news_week": False,
        "markets": _sentinel_markets_fixture()["focus"],
        "supported_tfs": ["15m", "1h"],
        "engine": "sandbox-fixture",
        "model": "simulated",
        "model_rules": {"label": "Simulated read-only fixture"},
        "gate_count": 10,
        "evidence_z": 0.0,
        "max_markets": 12,
        "open_trades": 0,
        "alerts": False,
        "owner_key_set": False,
        "journal": {"persistent": False, "warning": "Simulated fixture only", "trades": 3},
    }


# ── HTML transformation ──────────────────────────────────────────────────────

_EXTERNAL_LINK_RE = re.compile(
    r'<link[^>]+href=["\']https://(?:api\.derivws\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)[^"\']*["\'][^>]*/?>\s*',
    re.IGNORECASE,
)
_HTML_TAG_RE = re.compile(r"<html(?=[\s>])", re.IGNORECASE)
_ASSET_REF_RE = re.compile(r'(?:src|href)=["\']/(static|vendor)/([A-Za-z0-9._-]+)(?:\?[^"\']*)?["\']')
_STATIC_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}
_STATIC_EXCLUDED_PREFIXES = ("apex-", "elevenlabs-client-", "landing-terminal")
_STATIC_EXCLUDED_SUFFIXES = (".LICENSE", ".md", ".map")
_EXTRA_PUBLIC_STATIC = frozenset({
    "usability-sandbox.css",
    "usability-sandbox.js",
    "manifest.webmanifest",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
    "academy-catalog.json",
    "stand-aside-exercise.json",
    "plan-score-btc.json",
    "barlow-400.woff2",
    "barlow-500.woff2",
    "barlow-700.woff2",
    "barlow-condensed-400.woff2",
    "barlow-condensed-600.woff2",
})
_ACCESS_COOKIE_NAME = "pt_sbx_access"

SANDBOX_SW_JS = (
    "/* Usability Sandbox: unregister any stale service worker */\n"
    "self.addEventListener('install',()=>self.skipWaiting());\n"
    "self.addEventListener('activate',e=>e.waitUntil("
    "caches.keys().then(ks=>Promise.all(ks.map(k=>caches.delete(k))))"
    ".then(()=>self.registration.unregister())"
    "));\n"
)


def _is_disallowed_asset_name(name: str) -> bool:
    if not name or name.startswith(".") or "/" in name or "\\" in name or ".." in name or "%" in name or "\x00" in name:
        return True
    if name.startswith(_STATIC_EXCLUDED_PREFIXES) or name.endswith(_STATIC_EXCLUDED_SUFFIXES):
        return True
    return Path(name).suffix.lower() not in _STATIC_TYPES


def build_public_asset_allowlist(root: Path = ROOT) -> dict[str, frozenset[str]]:
    """Build exact allowlists of public client assets referenced by protrader_mobile.html."""
    html = (root / "protrader_mobile.html").read_text("utf-8")
    static_names = set(_EXTRA_PUBLIC_STATIC)
    vendor_names: set[str] = set()
    for folder, fname in _ASSET_REF_RE.findall(html):
        if _is_disallowed_asset_name(fname):
            continue
        if folder == "static":
            static_names.add(fname)
        else:
            vendor_names.add(fname)
    return {
        "static": frozenset(n for n in static_names if not _is_disallowed_asset_name(n)),
        "vendor": frozenset(n for n in vendor_names if not _is_disallowed_asset_name(n)),
    }


def _safe_asset_path(base_dir: Path, name: str, allowlist: frozenset[str]) -> tuple[Path | None, int]:
    """Return (resolved_path, 200) or (None, 403/404). Blocks traversal, dotfiles, and symlinks."""
    if not name or name.startswith(".") or "/" in name or "\\" in name or ".." in name or "%" in name or "\x00" in name:
        return None, 403
    if name not in allowlist:
        return None, 404
    base_resolved = base_dir.resolve()
    candidate = base_dir / name
    if candidate.is_symlink():
        return None, 404
    try:
        resolved = candidate.resolve(strict=True)
    except (FileNotFoundError, OSError):
        return None, 404
    if resolved.parent != base_resolved or not resolved.is_file():
        return None, 404
    return resolved, 200


def render_sandbox_html(source: str) -> str:
    html = _EXTERNAL_LINK_RE.sub("", source)
    html = _HTML_TAG_RE.sub('<html data-usability-sandbox="1"', html, count=1)
    css_tag = '<link rel="stylesheet" href="/static/usability-sandbox.css?v=sbx2"/>\n'
    js_tag = '<script src="/static/usability-sandbox.js?v=sbx2"></script>\n'
    if "</head>" in html:
        html = html.replace("</head>", css_tag + "</head>", 1)
    if "</body>" in html:
        html = html.replace("</body>", js_tag + "</body>", 1)
    return html


# ── Security headers & rate limiting ─────────────────────────────────────────

SANDBOX_CSP = (
    "default-src 'self'; "
    "script-src 'self' 'unsafe-inline'; "
    "style-src 'self' 'unsafe-inline'; "
    "connect-src 'self'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "media-src 'none'; "
    "object-src 'none'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "worker-src 'self'"
)

BASE_SECURITY_HEADERS: list[tuple[bytes, bytes]] = [
    (b"content-security-policy", SANDBOX_CSP.encode("ascii")),
    (b"x-frame-options", b"DENY"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-robots-tag", b"noindex, nofollow, noarchive"),
    (b"x-protrader-sandbox", b"guest-paper-beta"),
]

BLOCKED_PREFIXES = (
    "/api/brokers/",
    "/api/ctrader/",
    "/broker-connections/",
    "/brokers/",
    "/workspace-preview",
    "/pilot-preview",
    "/api/bridge/",
    "/api/account/mt5-binding",
    "/apex/",
    "/api/apex/",
    "/api/sentinel/live",
    "/api/sentinel/drift",
    "/api/sentinel/managed",
    "/api/sentinel/config",
    "/api/sentinel/costs",
    "/api/sentinel/focus",
    "/api/sentinel/research",
    "/api/sentinel/twin",
    "/api/sentinel/contracts",
    "/api/sentinel/paper",
    "/auth/",
    "/api/account/workspace",
    "/api/account/telegram/",
    "/api/account/sessions",
    "/api/notify/",
    "/api/aria/voice/",
    "/api/aria/ai/voice/",
    "/api/community/",
    "/s/",
    "/i/",
    "/v/",
    "/api/prop/",
    "/api/journal/",
    "/api/chart/",
    "/api/analyze/",
    "/api/sr/",
    "/api/mtf/",
    "/api/backtest/",
    "/api/stream/",
)

BLOCKED_EXACT = frozenset({
    "/apex",
    "/unlock",
    "/api/account/switch",
    "/api/account/logout",
    "/api/account/handoff",
    "/api/account/privacy-consent",
    "/api/account/export",
    "/api/account/data",
    "/api/support/report",
    "/api/quotes",
    "/api/watchlist",
    "/api/history",
    "/dashboard",
    "/lab",
    "/welcome",
})

ALLOWED_SENTINEL_GET = {
    "/api/sentinel/status": _sentinel_status_fixture,
    "/api/sentinel/markets": _sentinel_markets_fixture,
    "/api/sentinel/board": _sentinel_board_fixture,
    "/api/sentinel/feed": _sentinel_feed_fixture,
    "/api/sentinel/stats": _sentinel_stats_fixture,
}


class SlidingRateLimiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def check_and_record(self, key: str, limit: int, window_s: float, *, now: float | None = None) -> tuple[bool, int]:
        ts = now if now is not None else time.monotonic()
        cutoff = ts - window_s
        with self._lock:
            if len(self._buckets) > 2000:
                stale = [k for k, q in self._buckets.items() if not q or q[-1] < cutoff]
                for k in stale:
                    self._buckets.pop(k, None)
            q = self._buckets.setdefault(key, deque())
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                retry = max(1, int(math.ceil(window_s - (ts - q[0]))))
                return False, retry
            q.append(ts)
            return True, 0


def _client_ip(scope: dict[str, Any]) -> str:
    headers = dict(scope.get("headers") or [])
    cf_ip = headers.get(b"cf-connecting-ip", b"").decode("latin1", "ignore").strip()
    if cf_ip:
        return cf_ip[:64]
    xff = headers.get(b"x-forwarded-for", b"").decode("latin1", "ignore").strip()
    if xff:
        # Take the first hop only as a rate-limit bucket key.
        return xff.split(",", 1)[0].strip()[:64]
    client = scope.get("client")
    return str(client[0]) if client and len(client) >= 1 else "unknown"


def _is_blocked_path(path: str) -> bool:
    if path in BLOCKED_EXACT:
        return True
    return any(path.startswith(pfx) for pfx in BLOCKED_PREFIXES)


async def _send_bytes(
    send: Any,
    status: int,
    body: bytes,
    content_type: str,
    *,
    extra_headers: list[tuple[bytes, bytes]] | None = None,
    no_store: bool = True,
) -> None:
    headers = list(BASE_SECURITY_HEADERS)
    headers.append((b"content-type", content_type.encode("ascii")))
    headers.append((b"content-length", str(len(body)).encode("ascii")))
    if no_store:
        headers.append((b"cache-control", b"no-store, private"))
    if extra_headers:
        headers.extend(extra_headers)
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


async def _send_json(
    send: Any,
    status: int,
    payload: dict[str, Any] | list[Any],
    *,
    extra_headers: list[tuple[bytes, bytes]] | None = None,
) -> None:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    await _send_bytes(send, status, raw, "application/json; charset=utf-8", extra_headers=extra_headers, no_store=True)


async def _read_body(receive: Any, max_bytes: int) -> tuple[bytes, bool]:
    chunks: list[bytes] = []
    total = 0
    while True:
        msg = await receive()
        if msg["type"] == "http.disconnect":
            break
        data = msg.get("body", b"") or b""
        total += len(data)
        if total > max_bytes:
            return b"", True
        chunks.append(data)
        if not msg.get("more_body", False):
            break
    return b"".join(chunks), False


def _header_map(scope: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in scope.get("headers") or []:
        out[k.decode("latin1").lower()] = v.decode("latin1")
    return out


class UsabilitySandboxASGI:
    """Pure ASGI wrapper enforcing all Guest Usability Beta boundaries."""

    def __init__(
        self,
        inner_app: Any,
        *,
        expires_at: float | None = None,
        build_sha: str | None = None,
        general_rpm: int = 120,
        ai_rpm: int = 20,
        ai_rph: int = 100,
        access_token: str | None = None,
        static_root: Path | None = None,
        vendor_root: Path | None = None,
        asset_allowlist: dict[str, frozenset[str]] | None = None,
    ) -> None:
        self.inner = inner_app
        self.expires_at = expires_at if expires_at is not None else parse_expires_at()
        self.build_sha = build_sha or get_build_sha()
        self.general_rpm = general_rpm
        self.ai_rpm = ai_rpm
        self.ai_rph = ai_rph
        self._access_token = (access_token or "").strip()
        self._cookie_secret = secrets.token_bytes(32)
        self._cookie_sig = (
            hmac.new(self._cookie_secret, self._access_token.encode("utf-8"), hashlib.sha256).hexdigest()
            if self._access_token
            else ""
        )
        self._static_root = Path(static_root) if static_root is not None else (ROOT / "static")
        self._vendor_root = Path(vendor_root) if vendor_root is not None else (ROOT / "vendor")
        self._assets = asset_allowlist if asset_allowlist is not None else build_public_asset_allowlist(ROOT)
        self._limiter = SlidingRateLimiter()
        self._html_cache: str | None = None
        self._html_mtime: int = -1

    def _get_sandbox_html(self) -> bytes:
        html_path = ROOT / "protrader_mobile.html"
        st = html_path.stat()
        if self._html_cache is None or st.st_mtime_ns != self._html_mtime:
            self._html_cache = render_sandbox_html(html_path.read_text("utf-8"))
            self._html_mtime = st.st_mtime_ns
        return self._html_cache.encode("utf-8")

    def _is_expired(self) -> bool:
        return time.time() >= self.expires_at

    def _expires_iso(self) -> str:
        dt = datetime.fromtimestamp(self.expires_at, tz=timezone.utc).replace(microsecond=0)
        return dt.isoformat().replace("+00:00", "Z")

    def _cookie_valid(self, hdrs: dict[str, str]) -> bool:
        if not self._access_token:
            return True
        raw_cookie = hdrs.get("cookie", "")
        if not raw_cookie:
            return False
        parsed = SimpleCookie()
        try:
            parsed.load(raw_cookie)
        except Exception:
            return False
        morsel = parsed.get(_ACCESS_COOKIE_NAME)
        if not morsel or not morsel.value:
            return False
        return hmac.compare_digest(morsel.value, self._cookie_sig)

    def _is_https(self, scope: dict[str, Any], hdrs: dict[str, str]) -> bool:
        proto = hdrs.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
        return scope.get("scheme") == "https" or proto == "https"

    async def _forward_with_headers(self, scope: dict[str, Any], receive: Any, send: Any, *, no_store: bool) -> None:
        async def send_wrapped(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                existing = list(message.get("headers") or [])
                drop = {b"content-security-policy", b"x-frame-options", b"x-content-type-options", b"referrer-policy", b"x-robots-tag", b"x-protrader-sandbox"}
                if no_store:
                    drop.add(b"cache-control")
                filtered = [(k, v) for k, v in existing if k.lower() not in drop]
                filtered.extend(BASE_SECURITY_HEADERS)
                if no_store:
                    filtered.append((b"cache-control", b"no-store, private"))
                message = {**message, "headers": filtered}
            await send(message)

        await self.inner(scope, receive, send_wrapped)

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        stype = scope.get("type")

        # 1. Lifespan events pass through cleanly.
        if stype == "lifespan":
            await self.inner(scope, receive, send)
            return

        # 2. Hard reject ALL WebSockets on every path before accept.
        if stype == "websocket":
            # Use ASGI websocket.http.response denial if supported; fall back to close 1008.
            await send({
                "type": "websocket.http.response.start",
                "status": 403,
                "headers": list(BASE_SECURITY_HEADERS) + [(b"content-type", b"application/json")],
            })
            await send({
                "type": "websocket.http.response.body",
                "body": b'{"detail":"WebSocket connections are disabled in the Guest Usability Beta Sandbox.","sandboxBlocked":true}',
            })
            return

        if stype != "http":
            return

        path = scope.get("path") or "/"
        method = (scope.get("method") or "GET").upper()
        query = parse_qs((scope.get("query_string") or b"").decode("latin1", "ignore"))
        now_f = time.time()

        # 3. Health endpoint remains accessible even when expired.
        if method in ("GET", "HEAD") and path == "/api/health":
            await _send_json(send, 200, {
                "ok": True,
                "sandbox": True,
                "mode": "guest-paper-beta",
                "buildSha": self.build_sha,
                "expiresAt": self._expires_iso(),
                "expired": self._is_expired(),
                "persistent": False,
                "brokersDisabled": True,
                "websocketsDisabled": True,
                "accessGateEnabled": bool(self._access_token),
                "aiMode": "simulated-fixture",
                "marketDataMode": "simulated",
                "rateLimits": {
                    "generalPerMinute": self.general_rpm,
                    "staticAndMarketPerMinute": 600,
                    "aiPerMinute": self.ai_rpm,
                    "aiPerHour": self.ai_rph,
                },
                "time": now_f,
            })
            return

        # 4. Time-limited expiry gate.
        if self._is_expired():
            if path.startswith("/api/"):
                await _send_json(send, 410, {
                    "detail": "This temporary Guest Usability Beta preview has expired.",
                    "expired": True,
                    "expiresAt": self._expires_iso(),
                })
            else:
                body = (
                    "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                    "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                    "<title>PROTrader Preview Expired</title>"
                    "<style>body{font-family:system-ui,sans-serif;background:#0b1018;color:#e2e8f0;"
                    "display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}"
                    "main{max-width:460px;background:#111827;border:1px solid #1f2937;"
                    "border-radius:12px;padding:24px}</style></head><body><main>"
                    "<h1>Preview Expired</h1>"
                    "<p>This temporary PROTrader Guest Usability Beta link expired on "
                    f"<strong>{self._expires_iso()}</strong>.</p>"
                    "<p>Contact Joel for a fresh sandbox link if testing is still active.</p>"
                    "</main></body></html>"
                ).encode("utf-8")
                await _send_bytes(send, 410, body, "text/html; charset=utf-8")
            return

        # 5. Scoped per-IP rate limiting (static assets and local synthetic market
        #    reads get their own bucket so a cold page load of ~60 assets + watchlist
        #    quotes never starves the 120/min API or 20/min AI budgets).
        ip = _client_ip(scope)
        if method in ("GET", "HEAD") and path.startswith(("/static/", "/vendor/", "/api/sandbox/market/")):
            ok, retry = self._limiter.check_and_record(f"asset:{ip}", 600, 60.0)
        else:
            ok, retry = self._limiter.check_and_record(f"gen:{ip}", self.general_rpm, 60.0)
        if not ok:
            await _send_json(
                send,
                429,
                {"detail": "Rate limit exceeded in Guest Usability Beta Sandbox. Please wait a moment."},
                extra_headers=[(b"retry-after", str(retry).encode("ascii"))],
            )
            return

        is_ai_post = method == "POST" and (
            path == "/api/aria/ai/chat" or path.startswith("/api/oracle/conversation/")
        )
        if is_ai_post:
            ok_m, retry_m = self._limiter.check_and_record(f"ai_m:{ip}", self.ai_rpm, 60.0)
            if not ok_m:
                await _send_json(
                    send,
                    429,
                    {"detail": "AI fixture rate limit reached (20 requests/min). Please wait before retrying."},
                    extra_headers=[(b"retry-after", str(retry_m).encode("ascii"))],
                )
                return
            ok_h, retry_h = self._limiter.check_and_record(f"ai_h:{ip}", self.ai_rph, 3600.0)
            if not ok_h:
                await _send_json(
                    send,
                    429,
                    {"detail": "AI fixture hourly limit reached (100 requests/hour)."},
                    extra_headers=[(b"retry-after", str(retry_h).encode("ascii"))],
                )
                return

        # 6. Hard-deny broker, execution, APEX, auth, admin, outbound, legacy routes.
        if ".." in path or "\\" in path or "\x00" in path or _is_blocked_path(path):
            await _send_json(send, 403, {
                "detail": "This endpoint is disabled in the Guest Usability Beta Sandbox.",
                "sandboxBlocked": True,
                "path": path,
            })
            return

        # 6b. Lightweight time-limited tester access gate (no sign-up, fresh-browser compatible).
        if self._access_token:
            hdrs = _header_map(scope)
            if method in ("GET", "HEAD") and path in ("/", "/mobile", "/app") and "access" in query:
                supplied = (query.get("access", [""])[0] or "").strip()
                if supplied and hmac.compare_digest(supplied, self._access_token):
                    max_age = max(60, int(self.expires_at - now_f))
                    cookie_parts = [
                        f"{_ACCESS_COOKIE_NAME}={self._cookie_sig}",
                        "HttpOnly",
                        "SameSite=Lax",
                        "Path=/",
                        f"Max-Age={max_age}",
                    ]
                    if self._is_https(scope, hdrs):
                        cookie_parts.append("Secure")
                    headers = list(BASE_SECURITY_HEADERS) + [
                        (b"location", b"/"),
                        (b"set-cookie", "; ".join(cookie_parts).encode("ascii")),
                        (b"cache-control", b"no-store, private"),
                        (b"content-length", b"0"),
                    ]
                    await send({"type": "http.response.start", "status": 302, "headers": headers})
                    await send({"type": "http.response.body", "body": b""})
                    return
                ok_auth, retry_auth = self._limiter.check_and_record(f"authfail:{ip}", 10, 60.0)
                if not ok_auth:
                    await _send_json(
                        send,
                        429,
                        {"detail": "Too many invalid tester access attempts. Wait a minute before retrying."},
                        extra_headers=[(b"retry-after", str(retry_auth).encode("ascii"))],
                    )
                    return
                await _send_json(send, 401, {"detail": "Invalid temporary tester access link."})
                return

            if not self._cookie_valid(hdrs):
                if path.startswith(("/api/", "/static/", "/vendor/")):
                    await _send_json(send, 401, {"detail": "Valid temporary tester access link required."})
                else:
                    body = (
                        "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                        "<title>PROTrader Usability Preview — Access Link Required</title>"
                        "<style>body{font-family:system-ui,sans-serif;background:#0b1018;color:#e2e8f0;"
                        "display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}"
                        "main{max-width:460px;background:#111827;border:1px solid #1f2937;"
                        "border-radius:12px;padding:24px}</style></head><body><main>"
                        "<h1>Temporary Preview Link Required</h1>"
                        "<p>This PROTrader Guest Usability Beta sandbox requires the full temporary "
                        "tester access link provided for this review.</p>"
                        "<p>No sign-up or personal account is needed. Contact Joel if your link expired.</p>"
                        "</main></body></html>"
                    ).encode("utf-8")
                    await _send_bytes(send, 401, body, "text/html; charset=utf-8")
                return

        # 7. Allowlisted read-only GET endpoints.
        if method in ("GET", "HEAD"):
            if path in ("/", "/mobile", "/app"):
                await _send_bytes(send, 200, self._get_sandbox_html(), "text/html; charset=utf-8", no_store=True)
                return
            if path == "/sw.js":
                await _send_bytes(send, 200, SANDBOX_SW_JS.encode("utf-8"), "application/javascript; charset=utf-8", no_store=True)
                return
            if path == "/api/status":
                await _send_json(send, 200, {
                    "ok": True,
                    "sandbox": True,
                    "marketFeed": "simulated",
                    "ai": "simulated-fixture",
                    "ctrader": False,
                    "mt5": False,
                    "storagePersistent": False,
                    "newsWeek": False,
                    "propMode": False,
                    "buildSha": self.build_sha,
                    "expiresAt": self._expires_iso(),
                    "time": now_f,
                })
                return
            if path == "/api/account/me":
                await _send_json(send, 200, {
                    "signedIn": False,
                    "guest": True,
                    "sandbox": True,
                    "user": None,
                    "others": [],
                    "telegram": None,
                    "telegramBot": False,
                })
                return
            if path == "/api/risk/news-week":
                await _send_json(send, 200, {"news_week": False, "newsWeek": False, "simulated": True})
                return
            if path == "/api/day/state":
                await _send_json(send, 200, {
                    "signedIn": False,
                    "guest": True,
                    "simulated": True,
                    "prefs": {},
                    "today": None,
                    "streak": 0,
                })
                return
            if path == "/api/events/status":
                await _send_json(send, 200, {"enabled": False, "simulated": True, "reason": "Disabled in Guest Usability Beta"})
                return
            if path == "/api/events/calendar":
                await _send_json(send, 200, {"events": [], "simulated": True})
                return
            if path == "/api/events/coverage":
                await _send_json(send, 200, {"coverage": {}, "simulated": True})
                return
            if path == "/api/events/pulse":
                await _send_json(send, 200, {"events": [], "simulated": True})
                return
            if path == "/api/sandbox/market/candles":
                sym = (query.get("symbol", ["frxEURUSD"])[0] or "").strip()
                if not _VALID_SYMBOL_RE.match(sym):
                    await _send_json(send, 400, {"detail": "Invalid symbol parameter."})
                    return
                try:
                    gran = int(query.get("granularity", ["900"])[0])
                except ValueError:
                    gran = 900
                try:
                    cnt = int(query.get("count", ["300"])[0])
                except ValueError:
                    cnt = 300
                candles = generate_candles(sym, granularity=gran, count=cnt, now=now_f)
                await _send_json(send, 200, {
                    "symbol": sym,
                    "granularity": gran if gran in ALLOWED_GRANULARITIES else 900,
                    "candles": candles,
                    "simulated": True,
                    "source": "Simulated (Guest Beta)",
                })
                return
            if path == "/api/sandbox/market/quotes":
                raw_syms = (query.get("symbols", ["frxEURUSD"])[0] or "").strip()
                syms = [s.strip() for s in raw_syms.split(",") if s.strip()][:40]
                if not syms or any(not _VALID_SYMBOL_RE.match(s) for s in syms):
                    await _send_json(send, 400, {"detail": "Invalid symbols parameter."})
                    return
                quotes = [generate_quote(s, now=now_f) for s in dict.fromkeys(syms)]
                await _send_json(send, 200, {"quotes": quotes, "simulated": True, "source": "Simulated (Guest Beta)"})
                return
            if path in ALLOWED_SENTINEL_GET:
                await _send_json(send, 200, ALLOWED_SENTINEL_GET[path]())
                return
            if path == "/api/oracle/conversation/status":
                await _send_json(send, 200, {
                    "provider": "Simulated Fixture",
                    "configured": True,
                    "api_key_configured": False,
                    "agent_configured": False,
                    "local_preview_only": False,
                    "access_mode": "sandbox-guest",
                    "transport": "http",
                    "image_upload_supported": True,
                    "provider_access_verified": False,
                    "agent_privacy_verified": False,
                    "simulated": True,
                    "model": "simulated-oracle-fixture",
                    "message": "Simulated Oracle fixture active (no live AI API key in Guest Usability Beta).",
                })
                return
            if path in ("/api/tickers", "/api/aria/ai/status", "/privacy"):
                await self._forward_with_headers(scope, receive, send, no_store=(path.startswith("/api/") or path == "/privacy"))
                return
            if path.startswith("/static/") or path.startswith("/vendor/"):
                folder = "static" if path.startswith("/static/") else "vendor"
                raw_name = path[len(folder) + 2:]
                base_dir = self._static_root if folder == "static" else self._vendor_root
                resolved, code = _safe_asset_path(base_dir, raw_name, self._assets[folder])
                if resolved is None:
                    await _send_json(send, code, {"detail": "Asset unavailable in Guest Usability Beta Sandbox."})
                    return
                ctype = _STATIC_TYPES.get(resolved.suffix.lower(), "application/octet-stream")
                data = resolved.read_bytes()
                await _send_bytes(
                    send,
                    200,
                    data,
                    ctype,
                    extra_headers=[(b"cache-control", b"private, max-age=300")],
                    no_store=False,
                )
                return

        # 8. Allowlisted POST endpoints (AI fixtures only — zero broker/DB mutations).
        if method == "POST":
            if path == "/api/oracle/conversation/session":
                conv_id = "conv_sbx_" + secrets.token_hex(8)
                with _ORACLE_LOCK:
                    _prune_oracle_sessions(now_f)
                    _ORACLE_SESSIONS[conv_id] = {"created": now_f, "turns": 0}
                await _send_json(send, 200, {
                    "provider": "Simulated Fixture",
                    "transport": "http",
                    "conversation_id": conv_id,
                    "expires_in_seconds": _ORACLE_TTL_S,
                    "single_use": False,
                    "simulated": True,
                })
                return

            m_msg = re.fullmatch(r"/api/oracle/conversation/([^/]+)/message", path)
            if m_msg:
                cid = m_msg.group(1)
                if not _ORACLE_CONV_RE.match(cid):
                    await _send_json(send, 400, {"detail": "Invalid sandbox Oracle conversation ID."})
                    return
                raw, too_big = await _read_body(receive, 512 * 1024)
                if too_big:
                    await _send_json(send, 413, {"detail": "Oracle request payload is too large."})
                    return
                try:
                    body = json.loads(raw.decode("utf-8", "replace") or "{}")
                except ValueError:
                    await _send_json(send, 400, {"detail": "Invalid JSON payload."})
                    return
                text = str(body.get("text") or "").strip() if isinstance(body, dict) else ""
                if not text or len(text) > 6000:
                    await _send_json(send, 400, {"detail": "Write a question between 1 and 6,000 characters."})
                    return
                purpose = str(body.get("purpose") or "discussion")
                with _ORACLE_LOCK:
                    _prune_oracle_sessions(now_f)
                    sess = _ORACLE_SESSIONS.get(cid)
                    if not sess:
                        await _send_json(send, 404, {"detail": "Oracle sandbox session expired. Start a new conversation."})
                        return
                    sess["turns"] += 1
                    _ORACLE_SESSIONS.move_to_end(cid)
                reply = _oracle_simulated_reply(text, body.get("evidence"), purpose)
                evt_id = "evt_sbx_" + secrets.token_hex(6)
                await _send_json(send, 200, {
                    "provider": "Simulated Fixture",
                    "role": "assistant",
                    "text": reply,
                    "interaction_id": evt_id,
                    "event_id": evt_id,
                    "response_id": evt_id,
                    "model": "simulated-oracle-fixture",
                    "simulated": True,
                })
                return

            m_img = re.fullmatch(r"/api/oracle/conversation/([^/]+)/image", path)
            if m_img:
                cid = m_img.group(1)
                if not _ORACLE_CONV_RE.match(cid):
                    await _send_json(send, 400, {"detail": "Invalid sandbox Oracle conversation ID."})
                    return
                hdrs = _header_map(scope)
                ctype = hdrs.get("content-type", "").split(";", 1)[0].strip().lower()
                if ctype not in _ORACLE_IMG_TYPES:
                    await _send_json(send, 415, {"detail": "Choose a PNG, JPEG or WebP chart image."})
                    return
                raw, too_big = await _read_body(receive, _ORACLE_IMG_MAX_BYTES)
                if too_big:
                    await _send_json(send, 413, {"detail": "Choose a chart image no larger than 5 MiB."})
                    return
                if not _valid_image_magic(raw, ctype):
                    await _send_json(send, 415, {"detail": "Image bytes do not match declared MIME type."})
                    return
                with _ORACLE_LOCK:
                    _prune_oracle_sessions(now_f)
                    if cid not in _ORACLE_SESSIONS:
                        await _send_json(send, 404, {"detail": "Oracle sandbox session expired. Start a new conversation."})
                        return
                fid = "img_sbx_" + secrets.token_hex(6)
                await _send_json(send, 200, {
                    "ok": True,
                    "file_id": fid,
                    "image_id": fid,
                    "simulated": True,
                    "note": "Simulated chart image acknowledged (not stored and not sent to external AI).",
                })
                return

            if path == "/api/aria/ai/chat":
                await self._forward_with_headers(scope, receive, send, no_store=True)
                return

        # 9. Default-deny everything else (any un-allowlisted route or method).
        await _send_json(send, 403, {
            "detail": "This endpoint is disabled in the Guest Usability Beta Sandbox.",
            "sandboxBlocked": True,
            "method": method,
            "path": path,
        })


def create_sandbox_app(
    *,
    state_dir: Path | None = None,
    expires_at: float | None = None,
    ttl_hours: float = 72.0,
    access_token: str | None = None,
) -> UsabilitySandboxASGI:
    """Configure clean isolated env, import dashboard, and wrap it."""
    token = (access_token if access_token is not None else os.getenv("SANDBOX_ACCESS_TOKEN", "")).strip()
    configure_sandbox_environment(state_dir)
    import dashboard  # noqa: E402 — must import AFTER env scrub

    exp = expires_at if expires_at is not None else parse_expires_at(default_ttl_hours=ttl_hours)
    return UsabilitySandboxASGI(dashboard.app, expires_at=exp, access_token=token or None)


def main() -> None:
    parser = argparse.ArgumentParser(description="PROTrader Guest Usability Beta Sandbox")
    parser.add_argument("--host", default=os.getenv("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8088")))
    parser.add_argument("--ttl-hours", type=float, default=float(os.getenv("SANDBOX_TTL_HOURS", "72")))
    parser.add_argument("--expires-at", default=os.getenv("SANDBOX_EXPIRES_AT", ""), help="Absolute ISO-8601 UTC or epoch expiry")
    parser.add_argument("--access-token", default="", help="Optional tester access token (prefer SANDBOX_ACCESS_TOKEN env var)")
    parser.add_argument("--state-dir", type=Path, default=None)
    args = parser.parse_args()

    token = (args.access_token or os.getenv("SANDBOX_ACCESS_TOKEN", "")).strip()
    state_dir = configure_sandbox_environment(args.state_dir)
    exp = parse_expires_at(args.expires_at or None, default_ttl_hours=args.ttl_hours)
    sandbox_app = create_sandbox_app(state_dir=state_dir, expires_at=exp, access_token=token or None)

    import uvicorn

    print(
        f"[PROTrader Usability Sandbox] build={sandbox_app.build_sha} "
        f"url=http://{args.host}:{args.port}/ "
        f"expires={sandbox_app._expires_iso()} "
        f"access_gate={'on' if token else 'off'} "
        f"state_dir={state_dir}",
        flush=True,
    )
    uvicorn.run(
        sandbox_app,
        host=args.host,
        port=args.port,
        workers=1,
        ws="none",
        access_log=False,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )


if __name__ == "__main__":
    main()
