"""PROTrader APEX Autonomous Integration & Real cTrader Execution Bridge.

Provides:
  1. Same-origin HTTPS routing for PROTrader APEX (/apex/, /apex/assets/*, /apex/api/*, WS /apex/ws)
  2. Live status badge for ProTrader's left dock (GET /api/apex/status)
  3. Authenticated Real cTrader Broker Bridge (reusing ProTrader's battle-tested ctrader_trade.py):
     - GET  /apex/api/ctrader/bridge         — Lists real connected cTrader Demo/Live accounts for signed-in user
     - POST /apex/api/ctrader/authorize      — Verifies pt_session + grants APEX live broker execution on chosen account
     - POST /apex/api/ctrader/revoke         — Immediately revokes APEX live broker execution
     - GET  /api/apex/ctrader/internal/state — Loopback-only (X-Apex-Internal-Token) live balance/equity/positions sync
     - POST /api/apex/ctrader/internal/order — Loopback-only real cTrader market order via /api/brokers/ctrader/trade/quick
     - POST /api/apex/ctrader/internal/amend — Loopback-only real cTrader SL/TP amend (BE & ATR Trailing)
     - POST /api/apex/ctrader/internal/close — Loopback-only real cTrader 50% partial or 100% full close
     - POST /api/apex/ctrader/internal/close-all — Loopback-only emergency Kill Switch flatten
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import secrets
import time
import urllib.error
import urllib.request
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

import apex_follow
import apex_slow
import sentinel_core

router = APIRouter(tags=["apex"])

APEX_ENGINE_URL = os.getenv("APEX_ENGINE_URL", "http://127.0.0.1:4177").rstrip("/")
APEX_WS_URL = (
    APEX_ENGINE_URL.replace("https://", "wss://").replace("http://", "ws://") + "/ws"
)
PROTRADER_PORT = os.getenv("PORT", "8000")
PROTRADER_LOCAL_URL = os.getenv(
    "PROTRADER_INTERNAL_URL", f"http://127.0.0.1:{PROTRADER_PORT}"
).rstrip("/")
# The engine and this bridge share a per-boot secret from docker-entrypoint.sh. The old built-in values are in the
# repository, so they are not secrets: without a real one the internal order routes stay shut.
_KNOWN_TOKENS = {"apex-local-loopback-bridge", "apex-loopback-secret"}
APEX_INTERNAL_TOKEN = os.getenv("APEX_INTERNAL_TOKEN", "")
if APEX_INTERNAL_TOKEN in _KNOWN_TOKENS:
    APEX_INTERNAL_TOKEN = ""

_ACCOUNTS_MOD: Any = None
_CTRADER_STORE: Any = None
_CTRADER_GRANT: dict[str, Any] | None = None
_PAPER_SYNC_FINGERPRINTS: dict[str, str] = {}
REPORT_V = "v159-apex-report"


def _fmt_js_num(v: float) -> str:
    """Formats a float identically to JS String(Number(v)) (e.g. 3500.0 -> '3500')."""
    if not math.isfinite(v):
        return str(v)
    if v == 0.0:
        return "0"
    if v.is_integer():
        return str(int(v))
    return f"{v:g}" if (abs(v) >= 1e15 or abs(v) < 1e-6) else format(v, ".12f").rstrip("0").rstrip(".")

_PERSIST_GRANT_KEYS = (
    "uid",
    "email",
    "role",
    "ctraderAccountId",
    "number",
    "broker",
    "currency",
    "live",
    "confirmReal",
    "maxLots",
    "executionMode",
    "authorizedAt",
    "startingBalance",
)


def _data_dir() -> Path:
    custom = (os.getenv("APEX_DATA_DIR") or "").strip()
    if custom:
        p = Path(custom)
        if p.exists() and os.access(p, os.W_OK):
            return p
    vd = Path("/var/data")
    if vd.exists() and os.access(vd, os.W_OK):
        return vd
    return Path(__file__).resolve().parent


def _grant_file_path() -> Path:
    env_p = (os.getenv("APEX_GRANT_PATH") or "").strip()
    if env_p:
        return Path(env_p)
    return _data_dir() / "apex_grant.json"


def _report_meta_path() -> Path:
    env_p = (os.getenv("APEX_REPORT_META_PATH") or "").strip()
    if env_p:
        return Path(env_p)
    return _data_dir() / "apex_report_meta.json"


def _atomic_write_json(target: Path, data: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, sort_keys=True)
        os.replace(str(tmp), str(target))
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        raise


def _save_grant_to_disk(grant: dict[str, Any] | None) -> None:
    """Persists non-secret grant metadata (never cookies or OAuth tokens) atomically."""
    p = _grant_file_path()
    if not grant:
        try:
            p.unlink(missing_ok=True)
        except Exception:
            pass
        return
    clean = {k: grant[k] for k in _PERSIST_GRANT_KEYS if k in grant}
    clean["lockedByUser"] = True
    try:
        _atomic_write_json(p, clean)
    except Exception as exc:
        print(f"[APEX] Failed to persist grant metadata: {type(exc).__name__}: {exc}")


def _load_grant_from_disk() -> dict[str, Any] | None:
    p = _grant_file_path()
    if not p.exists():
        return None
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or not raw.get("uid") or not raw.get("ctraderAccountId"):
            return None
        clean = {k: raw[k] for k in _PERSIST_GRANT_KEYS if k in raw}
        # Never trust any cookie that might have been written manually
        clean.pop("cookie", None)
        return clean
    except Exception:
        return None


def _load_report_meta() -> dict[str, Any]:
    p = _report_meta_path()
    if not p.exists():
        return {}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _save_report_meta(meta: dict[str, Any]) -> None:
    try:
        _atomic_write_json(_report_meta_path(), meta)
    except Exception as exc:
        print(f"[APEX] Failed to persist report metadata: {type(exc).__name__}: {exc}")


def _owner_user_dict(grant: dict[str, Any]) -> dict[str, Any]:
    uid_raw = grant.get("uid")
    if _ACCOUNTS_MOD is not None and hasattr(_ACCOUNTS_MOD, "get_user_by_id"):
        try:
            found = _ACCOUNTS_MOD.get_user_by_id(int(uid_raw))
            if isinstance(found, dict) and found.get("id"):
                return found
        except Exception:
            pass
    return {
        "id": uid_raw,
        "email": str(grant.get("email") or ""),
        "role": str(grant.get("role") or "teacher"),
    }


def _normalize_app_symbol(raw_sym: str, app_sym: str = "") -> str:
    clean = (app_sym or raw_sym or "").upper().replace("/", "").replace("_", "").replace("-", "")
    mapping = {
        "XAUUSD": "XAU/USD",
        "GOLD": "XAU/USD",
        "XAGUSD": "XAG/USD",
        "SILVER": "XAG/USD",
        "EURUSD": "EUR/USD",
        "GBPUSD": "GBP/USD",
        "USDJPY": "USD/JPY",
        "BTCUSD": "BTC/USD",
        "ETHUSD": "ETH/USD",
        "USTEC": "US100",
        "NAS100": "US100",
        "US100": "US100",
        "US500": "US500",
        "SPX500": "US500",
        "USA500": "US500",
    }
    for k, v in mapping.items():
        if k in clean:
            return v
    return str(raw_sym or app_sym or "")


def _normalize_closed_deals(raw_deals: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for d in raw_deals:
        if not isinstance(d, dict) or d.get("kind") != "close":
            continue
        t_raw = d.get("time") or 0
        try:
            t_num = int(t_raw)
        except (TypeError, ValueError):
            t_num = 0
        closed_sec = t_num // 1000 if t_num > 1_000_000_000_000 else t_num
        pnl = d.get("pnl")
        try:
            pnl_val = round(float(pnl), 2) if pnl is not None else 0.0
        except (TypeError, ValueError):
            pnl_val = 0.0
        entry_px = d.get("entry")
        exit_px = d.get("price")
        raw_sym = str(d.get("symbol") or "")
        app_sym = _normalize_app_symbol(raw_sym, str(d.get("app") or ""))
        out.append(
            {
                "dealId": str(d.get("deal") or ""),
                "positionId": str(d.get("position") or ""),
                "symbol": raw_sym,
                "appSymbol": app_sym,
                "side": str(d.get("side") or "buy").upper(),
                "volume": d.get("volume"),
                "lots": d.get("lots"),
                "entryPrice": float(entry_px) if entry_px is not None else None,
                "exitPrice": float(exit_px) if exit_px is not None else None,
                "pnl": pnl_val,
                "gross": float(d["gross"]) if d.get("gross") is not None else None,
                "swap": float(d["swap"]) if d.get("swap") is not None else None,
                "commission": float(d["commission"]) if d.get("commission") is not None else None,
                "fee": float(d["fee"]) if d.get("fee") is not None else None,
                "closedAt": closed_sec,
                "closedAtMs": t_num if t_num > 1_000_000_000_000 else t_num * 1000,
                "fromApp": bool(d.get("fromApp")),
                "tf": d.get("tf"),
            }
        )
    out.sort(key=lambda r: int(r.get("closedAtMs") or 0), reverse=True)
    return out


async def _call_owner_ctrader(
    route: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    query: dict[str, Any] | None = None,
    grant: dict[str, Any] | None = None,
    timeout: float = 22.0,
) -> tuple[int, dict[str, Any]]:
    """Dispatches an owner broker request pinned to the grant's ctraderAccountId without requiring browser cookies."""
    g = grant or _CTRADER_GRANT
    if not g:
        return 409, {"error": "No active cTrader execution grant."}
    if _CTRADER_STORE is not None and hasattr(_CTRADER_STORE, "owner_server_call"):
        allow_live = bool(g.get("live")) and bool(g.get("confirmReal"))
        user = await asyncio.to_thread(_owner_user_dict, g)
        return await _CTRADER_STORE.owner_server_call(
            route,
            user,
            str(g["ctraderAccountId"]),
            data=payload,
            query=query,
            allow_live=allow_live,
        )
    if g.get("cookie"):
        sub = "close-all" if route == "close_all" else route
        if query:
            qs = "&".join(f"{k}={v}" for k, v in query.items())
            sub = f"{sub}?{qs}"
        return await asyncio.to_thread(
            _call_ctrader_local_sync,
            method,
            sub,
            cookie=g["cookie"],
            host=g.get("host", f"127.0.0.1:{PROTRADER_PORT}"),
            origin=g.get("origin", PROTRADER_LOCAL_URL),
            payload=payload,
            timeout=timeout,
        )
    return 409, {"error": "cTrader server-side store is unavailable; reconnect in ProTrader."}


async def _rearm_persisted_grant_loop() -> None:
    """After a server restart, waits for the APEX Node engine to come online and re-arms the persisted grant."""
    g = _CTRADER_GRANT
    if not g or _CTRADER_STORE is None:
        return
    for _ in range(30):
        health = await asyncio.to_thread(_fetch_apex_json, "/api/health", 1.5)
        if health and health.get("ok"):
            break
        await asyncio.sleep(1.0)
    else:
        print("[APEX] Engine did not become healthy in time to auto-rearm persisted cTrader grant.")
        return
    try:
        st_code, st_data = await _call_owner_ctrader("state", grant=g, timeout=18.0)
        if st_code != 200:
            print(f"[APEX] Auto-rearm cTrader state read returned HTTP {st_code}: {st_data.get('error')}")
            return
        sync_payload = {
            "ctraderAccountId": str(g["ctraderAccountId"]),
            "accountNumber": str(g.get("number") or g["ctraderAccountId"]),
            "brokerName": str(g.get("broker") or "cTrader"),
            "currency": str(st_data.get("currency") or g.get("currency") or "USD"),
            "live": bool(g.get("live")),
            "maxLots": float(g.get("maxLots") or 0.5),
            "executionMode": str(g.get("executionMode") or ("COPILOT" if g.get("live") else "AUTOPILOT")),
            "balance": float(st_data.get("balance") or 0),
            "equity": float(st_data.get("equity") or st_data.get("balance") or 0),
            "positions": st_data.get("positions") or [],
        }
        code, _, _ = await asyncio.to_thread(
            _proxy_http_sync,
            f"{APEX_ENGINE_URL}/api/accounts/link-ctrader",
            "POST",
            json.dumps(sync_payload).encode("utf-8"),
            "application/json",
            None,
            10.0,
        )
        if code == 200:
            print(f"[APEX] Auto-rearmed persisted cTrader {'LIVE' if g.get('live') else 'DEMO'} account #{g.get('number')}")
    except Exception as exc:
        print(f"[APEX] Auto-rearm error: {type(exc).__name__}: {exc}")


def mount(app, *, accounts_mod=None, ctrader_store=None) -> None:
    """Mounts APEX bridge routes onto ProTrader FastAPI with authenticated user lookup."""
    global _ACCOUNTS_MOD, _CTRADER_STORE, _CTRADER_GRANT
    _ACCOUNTS_MOD = accounts_mod
    _CTRADER_STORE = ctrader_store
    app.include_router(router)
    if ctrader_store is not None:              # APEX for members needs cTrader trading to be on
        loaded = _load_grant_from_disk()
        if loaded:
            _CTRADER_GRANT = loaded
        apex_follow.SELF = apex_follow.Follow(ctrader_store)
        _attach_follow(app)


def _attach_follow(app) -> None:
    """Runs the members' work while the app runs, without disturbing what already starts with it."""
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(a):
        work = [asyncio.create_task(apex_follow.SELF.run())]
        if _CTRADER_GRANT is not None:
            work.append(asyncio.create_task(_rearm_persisted_grant_loop()))
        if os.getenv("APEX_MEMBERS", "1") != "0":
            try:                                              # its book cannot be read: members see that APEX is not running, the app starts
                work.append(asyncio.create_task(apex_slow.Slow(apex_follow.SELF.path).run(apex_follow.SELF.ingest, sentinel_core.DERIV_WS_URL)))
            except Exception as exc:
                print(f"[ProTrader] APEX for members did not start: {type(exc).__name__}: {exc}")
        try:
            async with inner(a) as state:
                yield state
        finally:
            for task in work:
                task.cancel()

    app.router.lifespan_context = lifespan


def _current_user(request: Request) -> dict[str, Any] | None:
    if _ACCOUNTS_MOD is not None and hasattr(_ACCOUNTS_MOD, "user_from_request"):
        try:
            u = _ACCOUNTS_MOD.user_from_request(request)
            if isinstance(u, dict) and u.get("id"):
                return u
        except Exception:
            return None
    return None


# ── Who may use APEX ──
# There is one engine, one set of positions and one broker grant behind these routes: whoever gets in controls all of it.
# So only the owner's signed-in account is let through. Everyone else gets the locked page or a refusal, and nothing is
# passed on to the engine for them.
LOCK_RECHECK_S = 30.0          # an open live connection is asked again this often, so signing out closes it


def _is_owner(conn: Any) -> bool:
    user = _current_user(conn)
    return bool(user) and user.get("role") == "teacher"


def _refusal(conn: Any) -> tuple[int, str]:
    if _current_user(conn):
        return 403, "APEX is locked. Only its owner can use it."
    return 401, "Sign in with the owner's account to use APEX."


def _same_site(conn: Any) -> bool:
    """A change must come from this site's own pages, not from another site using the owner's sign-in."""
    site = (conn.headers.get("sec-fetch-site") or "").strip().lower()
    if site and site not in ("same-origin", "none"):
        return False
    origin = (conn.headers.get("origin") or "").strip()
    if not origin:
        return True
    host = (conn.headers.get("host") or "").strip().lower()
    parsed = urlsplit(origin)
    return parsed.scheme in ("http", "https") and bool(host) and parsed.netloc.lower() == host


async def _guard(request: Request) -> JSONResponse | None:
    """None when the owner is asking; otherwise the answer to give instead."""
    if not await asyncio.to_thread(_is_owner, request):
        code, text = await asyncio.to_thread(_refusal, request)
        return JSONResponse(status_code=code, content={"error": text, "locked": True}, headers={"Cache-Control": "no-store"})
    if request.method not in ("GET", "HEAD", "OPTIONS") and not _same_site(request):
        return JSONResponse(status_code=403, content={"error": "This request must come from the PROTrader app."})
    return None


def _locked_page(signed_in: bool) -> str:
    text = ("This account cannot open it. APEX trades on one account, so only its owner has the key."
            if signed_in else "Only its owner can open it. If that is you, sign in first.")
    button = "" if signed_in else '<a class="pri" href="/auth/academy/start">Sign in</a>'
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>APEX is locked</title>
<style>
:root{{color-scheme:light dark;--bg:#eef2f8;--card:#fff;--tx:#0f172a;--mut:#56627a;--bd:#d9e0ec;--pri:#1e3a8a;--on:#fff}}
@media (prefers-color-scheme:dark){{:root{{--bg:#070b14;--card:#0d1320;--tx:#eef2f7;--mut:#a9b6c8;--bd:#1b2536;--pri:#2f6bdc}}}}
*{{box-sizing:border-box}}body{{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--tx);font:16px/1.5 Geist,system-ui,-apple-system,sans-serif}}
main{{width:min(420px,100%);padding:28px 24px;border:1px solid var(--bd);border-radius:18px;background:var(--card)}}
svg{{width:34px;height:34px;color:var(--mut)}}h1{{margin:14px 0 6px;font-size:22px;line-height:1.25}}p{{margin:0 0 20px;color:var(--mut)}}
.b{{display:flex;flex-wrap:wrap;gap:10px}}a{{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border:1px solid var(--bd);border-radius:12px;color:var(--tx);font-weight:600;text-decoration:none}}a.pri{{background:var(--pri);border-color:var(--pri);color:var(--on)}}a:focus-visible{{outline:3px solid var(--pri);outline-offset:2px}}
</style></head><body><main>
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>
<h1>APEX is locked</h1><p>{text}</p><div class="b">{button}<a href="/mobile">Back to PROTrader</a></div>
</main></body></html>"""


def _verify_internal_token(request: Request) -> bool:
    token = request.headers.get("x-apex-internal-token", "")
    if not token or not APEX_INTERNAL_TOKEN:
        return False
    return secrets.compare_digest(token, APEX_INTERNAL_TOKEN)


def _fetch_apex_json(path: str, timeout: float = 2.0) -> dict | None:
    try:
        req = urllib.request.Request(f"{APEX_ENGINE_URL}{path}", method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _proxy_http_sync(
    target_url: str,
    method: str = "GET",
    body: bytes | None = None,
    content_type: str | None = None,
    extra_headers: dict[str, str] | None = None,
    timeout: float = 20.0,
) -> tuple[int, bytes, str]:
    headers: dict[str, str] = {}
    if content_type:
        headers["Content-Type"] = content_type
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(
        target_url,
        data=body if body else None,
        headers=headers,
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            ctype = resp.headers.get("Content-Type", "application/octet-stream")
            return resp.status, raw, ctype
    except urllib.error.HTTPError as err:
        return err.code, err.read(), err.headers.get("Content-Type", "application/json")


def _call_ctrader_local_sync(
    method: str,
    subpath: str,
    *,
    cookie: str,
    host: str,
    origin: str,
    payload: dict[str, Any] | None = None,
    timeout: float = 22.0,
) -> tuple[int, dict[str, Any]]:
    url = f"{PROTRADER_LOCAL_URL}/api/brokers/ctrader/trade/{subpath.lstrip('/')}"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Host": host,
        "Origin": origin,
        "Cookie": cookie,
    }
    if body is not None:
        headers["Content-Type"] = "application/json"
    status, raw, _ = _proxy_http_sync(
        url, method=method, body=body, extra_headers=headers, timeout=timeout
    )
    try:
        parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except Exception:
        parsed = {"error": raw.decode("utf-8", errors="ignore")[:300]}
    return status, parsed


def _derive_host_origin(request: Request) -> tuple[str, str]:
    host = request.headers.get("host", f"127.0.0.1:{PROTRADER_PORT}")
    origin = request.headers.get("origin")
    if not origin:
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
        origin = f"{proto}://{host}"
    return host, origin


def _grant_summary() -> dict[str, Any]:
    if not _CTRADER_GRANT:
        return {"active": False}
    return {
        "active": True,
        "ctraderAccountId": _CTRADER_GRANT["ctraderAccountId"],
        "number": _CTRADER_GRANT.get("number"),
        "broker": _CTRADER_GRANT.get("broker"),
        "currency": _CTRADER_GRANT.get("currency", "USD"),
        "live": bool(_CTRADER_GRANT.get("live")),
        "confirmReal": bool(_CTRADER_GRANT.get("confirmReal")),
        "maxLots": float(_CTRADER_GRANT.get("maxLots", 0.5)),
        "executionMode": _CTRADER_GRANT.get("executionMode"),
        "authorizedAt": _CTRADER_GRANT.get("authorizedAt"),
        "startingBalance": _CTRADER_GRANT.get("startingBalance"),
        "persistent": _grant_file_path().exists(),
    }


@router.get("/api/apex/status")
def apex_status(request: Request):
    """Lightweight live status for the APEX icon in ProTrader's left dock. Money, mode and positions are the owner's."""
    if not _is_owner(request):
        here = _follow_for(request)
        user = _current_user(request) if here else None
        mine = apex_follow.SELF.badge(str(user["id"])) if user else None
        if mine:                        # their own: APEX on their demo account
            return JSONResponse({"online": True, "locked": False, "members": True, **mine}, headers={"Cache-Control": "no-store"})
        return JSONResponse({"online": False, "locked": True, **({"members": True} if here else {})}, headers={"Cache-Control": "no-store"})
    snap = _fetch_apex_json("/api/snapshot", timeout=1.5)
    if not snap:
        return JSONResponse(
            {
                "online": False,
                "url": APEX_ENGINE_URL,
                "openPositions": 0,
                "equity": None,
                "mode": None,
            }
        )
    portfolio = snap.get("portfolio", {})
    positions = snap.get("positions", [])
    brain = snap.get("brain", {})
    return JSONResponse(
        {
            "online": True,
            "url": APEX_ENGINE_URL,
            "mode": portfolio.get("executionMode"),
            "feedSource": portfolio.get("feedSource"),
            "derivConnected": portfolio.get("derivConnected"),
            "equity": portfolio.get("equity"),
            "floatingPnl": portfolio.get("floatingPnl"),
            "openPositions": len(positions),
            "brainScore": brain.get("brainScore"),
            "brainGen": brain.get("generation"),
            "ctraderArmed": bool(_CTRADER_GRANT),
        }
    )


_APEX_TO_PT_SYM: dict[str, tuple[str, str, float]] = {
    "XAU/USD": ("frxXAUUSD", "XAU/USD", 100.0),
    "XAG/USD": ("frxXAGUSD", "XAG/USD", 100.0),
    "EUR/USD": ("frxEURUSD", "EUR/USD", 100000.0),
    "GBP/USD": ("frxGBPUSD", "GBP/USD", 100000.0),
    "USD/JPY": ("frxUSDJPY", "USD/JPY", 650.0),
    "BTC/USD": ("cryBTCUSD", "BTC/USD", 1.0),
    "ETH/USD": ("cryETHUSD", "ETH/USD", 1.0),
    "US100": ("OTC_NDX", "US Tech 100", 1.0),
    "US500": ("OTC_SPC", "US 500", 1.0),
    "1HZ50V": ("1HZ50V", "Vol 50 (1s)", 1.0),
    "R_100": ("R_100", "Vol 100", 1.0),
    "R_75": ("R_75", "Vol 75", 1.0),
    "R_50": ("R_50", "Vol 50", 100.0),
    "1HZ100V": ("1HZ100V", "Vol 100 (1s)", 10.0),
    "1HZ75V": ("1HZ75V", "Vol 75 (1s)", 10.0),
    "BOOM1000": ("BOOM1000", "Boom 1000", 1.0),
    "JD25": ("JD25", "Jump 25", 1.0),
}


def _apex_exit_reason(notes: str, outcome: str) -> str:
    low = (notes or "").lower()
    if "trailing stop" in low:
        return "APEX · Trail SL"
    if "tp2" in low or "target cascade" in low:
        return "APEX · TP2"
    if "breakeven" in low or outcome == "BREAKEVEN":
        return "APEX · BE"
    if "manually closed" in low:
        return "APEX · Manual"
    if "stop-loss" in low or "stop loss" in low or outcome == "LOSS":
        return "APEX · SL"
    if "time stop" in low:
        return "APEX · Time Stop"
    if "structure" in low:
        return "APEX · Struct Exit"
    return "APEX · Auto"


def _to_ms(ts: Any) -> int:
    try:
        v = float(ts)
    except (TypeError, ValueError):
        return int(time.time() * 1000)
    if v <= 0:
        return int(time.time() * 1000)
    return int(v if v > 1e12 else v * 1000)


@router.get("/api/apex/paper-sync")
def apex_paper_sync(request: Request):
    """Synchronizes APEX's live Paper Primary balance, open positions, and closed trades
    into normal ProTrader's Paper account & Trade Journal (including server-side journal.db)."""
    if not _is_owner(request):
        return JSONResponse({"online": False, "locked": True}, headers={"Cache-Control": "no-store"})

    raw = _fetch_apex_json("/api/sync/paper", timeout=2.5)
    if not raw:
        return JSONResponse({"online": False}, headers={"Cache-Control": "no-store"})

    fills: list[dict[str, Any]] = []
    notes_map: dict[str, dict[str, Any]] = {}
    for entry in raw.get("closedTrades") or []:
        sym_code = str(entry.get("symbol") or "")
        pt_sym, pt_label, mult = _APEX_TO_PT_SYM.get(sym_code, (sym_code, sym_code, 10.0))
        side = "sell" if str(entry.get("direction") or "").upper() == "SELL" else "buy"
        try:
            en = float(entry.get("entryPrice"))
            ex = float(entry.get("exitPrice"))
            pnl = float(entry.get("pnlDollars") or 0.0)
        except (TypeError, ValueError):
            continue
        sl0 = entry.get("stopLoss")
        tp0 = entry.get("takeProfit")
        r_mult = entry.get("rMultiple")
        aria_pct = float(entry.get("ariaScore") or 80.0)
        aria10 = max(0, min(10, int(round(aria_pct / 10.0))))
        vol = entry.get("lotSize")
        if not isinstance(vol, (int, float)) or vol <= 0:
            dist = abs(ex - en)
            est = (abs(pnl) / max(dist * mult, 1e-6)) if dist > 1e-6 else 0.1
            vol = round(max(0.01, min(5.0, est)), 2)
        else:
            vol = round(float(vol), 2)
        risk0 = entry.get("riskDollars")
        if not isinstance(risk0, (int, float)) or risk0 <= 0:
            if isinstance(sl0, (int, float)) and abs(en - float(sl0)) > 1e-6:
                risk0 = round(abs(en - float(sl0)) * vol * mult, 2)
            elif isinstance(r_mult, (int, float)) and abs(float(r_mult)) > 0.05:
                risk0 = round(abs(pnl / float(r_mult)), 2)
            else:
                risk0 = None

        raw_id = str(entry.get("id") or "")
        safe_suffix = "".join(ch for ch in raw_id if ch.isalnum() or ch in ("-", "_"))[-26:]
        fid = f"apex-{safe_suffix}" if safe_suffix else f"apex-{int(time.time())}"
        open_ms = _to_ms(entry.get("timestamp"))
        close_ms = _to_ms(entry.get("closedAt") or entry.get("timestamp"))
        notes_txt = str(entry.get("notes") or "").strip()
        setup_name = str(entry.get("setupName") or "BOS + OB Continuation").strip()
        lessons = [str(x).strip() for x in (entry.get("lessons") or []) if str(x).strip()]
        outcome = str(entry.get("outcome") or ("WIN" if pnl >= 0 else "LOSS"))
        reason = _apex_exit_reason(notes_txt, outcome)

        fill_obj: dict[str, Any] = {
            "id": fid,
            "sym": pt_sym,
            "pair": pt_label,
            "type": side,
            "volume": vol,
            "entry": en,
            "exit": ex,
            "pnl": round(pnl, 2),
            "openTime": open_ms,
            "closeTime": close_ms,
            "won": pnl >= 0,
            "reason": reason,
            "sl0": float(sl0) if isinstance(sl0, (int, float)) else None,
            "tp0": float(tp0) if isinstance(tp0, (int, float)) else None,
            "risk0": float(risk0) if isinstance(risk0, (int, float)) else None,
            "r": round(float(r_mult), 4) if isinstance(r_mult, (int, float)) else None,
            "aria0": aria10,
            "tf": "1D" if ("quant core" in setup_name.lower() or "daily" in setup_name.lower()) else "15m",
            "final": True,
            "mode": "apex",
            "source": "apex",
            "setupName": setup_name,
            "apexNotes": notes_txt[:400],
            "apexLessons": lessons[:2],
            "mae": entry.get("mae"),
            "mfe": entry.get("mfe"),
        }
        fills.append(fill_obj)

        # Auto-journal note keyed identically to journal-v3.js (`trade:paper|id<id>@<entry>`)
        note_key = f"trade:paper|id{fid}@{_fmt_js_num(en)}"
        parts = [f"Taken autonomously by PROTrader APEX ({setup_name} · ARIA {int(round(aria_pct))}%)."]
        if notes_txt:
            parts.append(notes_txt)
        if isinstance(entry.get("mae"), (int, float)) or isinstance(entry.get("mfe"), (int, float)):
            parts.append(f"Excursion: MAE {entry.get('mae', 0)}R / MFE +{entry.get('mfe', 0)}R.")
        if lessons:
            parts.append(f"APEX Lesson: {lessons[0]}")
        tags = ["APEX Autonomous"]
        if "5m" in setup_name.lower():
            tags.append("5m Look-Ahead")
        elif "fvg" in setup_name.lower():
            tags.append("FVG Retest")
        else:
            tags.append("BOS + OB")
        notes_map[note_key] = {
            "tags": tags,
            "aria": aria10,
            "follow": "Yes",
            "note": " ".join(parts)[:1800],
        }

    # Mirror live open Paper positions cleanly for normal ProTrader's Positions dock & chart
    open_positions: list[dict[str, Any]] = []
    for idx, pos in enumerate(raw.get("openPositions") or []):
        sym_code = str(pos.get("symbol") or "")
        pt_sym, pt_label, _ = _APEX_TO_PT_SYM.get(sym_code, (sym_code, sym_code, 10.0))
        side = "sell" if str(pos.get("direction") or "").upper() == "SELL" else "buy"
        open_positions.append(
            {
                "apexId": str(pos.get("id") or f"apex-pos-{idx}"),
                "symbol": pt_sym,
                "label": pt_label,
                "side": side,
                "volume": round(float(pos.get("remainingSize") or pos.get("lotSize") or 0.01), 2),
                "entry": float(pos.get("entryPrice") or 0.0),
                "currentPrice": float(pos.get("currentPrice") or pos.get("entryPrice") or 0.0),
                "sl": float(pos.get("stopLoss")) if pos.get("stopLoss") is not None else None,
                "tp": float(pos.get("takeProfit2")) if pos.get("takeProfit2") is not None else None,
                "tp1": float(pos.get("takeProfit1")) if pos.get("takeProfit1") is not None else None,
                "sl0": float(pos.get("originalStopLoss")) if pos.get("originalStopLoss") is not None else None,
                "risk0": float(pos.get("riskDollars")) if pos.get("riskDollars") is not None else None,
                "unrealizedPnl": round(float(pos.get("unrealizedPnl") or 0.0), 2),
                "rMultiple": float(pos.get("rMultiple") or 0.0),
                "trailingActive": bool(pos.get("trailingActive")),
                "tp1Hit": bool(pos.get("tp1Hit")),
                "openTime": _to_ms(pos.get("openedAt")),
                "setupName": str(pos.get("setupName") or "APEX Autonomous"),
                "tf": "1D" if ("quant core" in str(pos.get("setupName") or "").lower() or "daily" in str(pos.get("setupName") or "").lower()) else "15m",
                "ariaScore": int(round(float(pos.get("ariaScoreAtEntry") or 80))),
            }
        )

    # Also persist closed APEX fills & auto-notes directly into server-side journal_store.py when signed in!
    user = _current_user(request)
    if user and fills:
        try:
            import journal_store as _jstore
            uid = str(user["id"])
            db_scope = os.environ.get("JOURNAL_DB", "")
            cache_key = f"{uid}|{db_scope}"
            fp = hashlib.sha256(
                json.dumps(
                    {"fills": fills, "notes": notes_map},
                    sort_keys=True,
                    separators=(",", ":"),
                ).encode("utf-8")
            ).hexdigest()
            if _PAPER_SYNC_FINGERPRINTS.get(cache_key) != fp:
                with _jstore._db() as con:
                    for f in fills:
                        cf = _jstore.clean_fill(f)
                        if not cf:
                            continue
                        fk = _jstore.fill_key(cf)
                        con.execute(
                            "INSERT OR IGNORE INTO fills(uid, k, close_time, body) VALUES(?, ?, ?, ?)",
                            (uid, fk, cf["closeTime"], json.dumps(cf, separators=(",", ":"))),
                        )
                    now_ts = time.time()
                    for nk, nb in notes_map.items():
                        if not _jstore.NOTE_KEY.match(nk):
                            continue
                        cn = _jstore.clean_note(nk, nb)
                        if not cn:
                            continue
                        con.execute(
                            "INSERT OR IGNORE INTO notes(uid, k, body, updated) VALUES(?, ?, ?, ?)",
                            (uid, nk, json.dumps(cn, separators=(",", ":")), now_ts),
                        )
                _PAPER_SYNC_FINGERPRINTS[cache_key] = fp
                if len(_PAPER_SYNC_FINGERPRINTS) > 128:
                    _PAPER_SYNC_FINGERPRINTS.pop(next(iter(_PAPER_SYNC_FINGERPRINTS)))
        except Exception:
            pass

    return JSONResponse(
        {
            "online": True,
            "activeAccountKind": raw.get("activeAccountKind"),
            "executionMode": raw.get("executionMode"),
            "startingEquity": raw.get("startingEquity"),
            "balance": raw.get("balance"),
            "equity": raw.get("equity"),
            "floatingPnl": raw.get("floatingPnl"),
            "todayPnl": raw.get("todayPnl"),
            "todayTrades": raw.get("todayTrades"),
            "openPositions": open_positions,
            "closedFills": fills,
            "notes": notes_map,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/apex/paper-sync/balance")
async def apex_paper_sync_balance(request: Request):
    """Pushes normal ProTrader's unified Paper balance back to APEX paper-primary (passiveOnly)."""
    if (no := await _guard(request)) is not None:
        return no
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={"error": "Invalid JSON body."})

    raw_bal = body.get("balance") if isinstance(body, dict) else None
    try:
        bal = float(raw_bal) if raw_bal is not None and not isinstance(raw_bal, bool) else float("nan")
    except (TypeError, ValueError):
        bal = float("nan")
    if not math.isfinite(bal) or bal <= 0:
        return JSONResponse(status_code=400, content={"error": "Valid positive finite balance is required."})

    payload: dict[str, Any] = {
        "kind": "paper",
        "label": "Paper Primary",
        "balance": round(bal, 2),
        "passiveOnly": True,
    }
    raw_ids = body.get("syncedApexIds") if isinstance(body, dict) else None
    if isinstance(raw_ids, list):
        payload["syncedApexIds"] = [str(x)[:64] for x in raw_ids[:500] if x is not None]
    raw_last = body.get("lastApexClosedMs") if isinstance(body, dict) else None
    if isinstance(raw_last, (int, float)) and not isinstance(raw_last, bool) and math.isfinite(float(raw_last)) and float(raw_last) > 0:
        payload["lastApexClosedMs"] = float(raw_last)

    try:
        code, raw, _ = await asyncio.to_thread(
            _proxy_http_sync,
            f"{APEX_ENGINE_URL}/api/accounts/sync-from-protrader",
            "POST",
            json.dumps(payload).encode("utf-8"),
            "application/json",
            None,
            6.0,
        )
    except Exception as exc:
        return JSONResponse(status_code=503, content={"error": f"APEX engine unreachable: {exc}"})

    if code != 200:
        return JSONResponse(status_code=code, content={"error": "Failed to sync Paper balance to APEX."})

    synced_bal = round(bal, 2)
    try:
        snap = json.loads(raw.decode("utf-8"))
        paper_acc = next(
            (a for a in (snap.get("accounts") or []) if str(a.get("id")) == "paper-primary"),
            None,
        )
        if paper_acc and isinstance(paper_acc.get("balance"), (int, float)):
            synced_bal = round(float(paper_acc["balance"]), 2)
    except Exception:
        pass

    return JSONResponse({"ok": True, "balance": synced_bal}, headers={"Cache-Control": "no-store"})


# ── Browser-Authenticated cTrader Broker Bridge (Same-Origin with pt_session Cookie) ──

@router.get("/apex/api/ctrader/bridge")
@router.get("/api/apex/ctrader/status")
async def apex_ctrader_bridge_status(request: Request):
    """Returns real connected cTrader accounts for the signed-in ProTrader user + APEX grant state."""
    if (no := await _guard(request)) is not None:
        return no
    user = _current_user(request)
    cookie = request.headers.get("cookie", "")
    host, origin = _derive_host_origin(request)
    if not user:
        return JSONResponse(
            {
                "signedIn": False,
                "enabled": False,
                "connected": False,
                "liveAllowed": False,
                "accounts": [],
                "selected": None,
                "apexGrant": _grant_summary(),
                "message": "Sign in to ProTrader to link your cTrader Demo or Live broker account.",
            }
        )
    try:
        status_code, data = await asyncio.to_thread(
            _call_ctrader_local_sync,
            "GET",
            "status",
            cookie=cookie,
            host=host,
            origin=origin,
            timeout=6.0,
        )
    except Exception as exc:
        return JSONResponse(
            {
                "signedIn": True,
                "enabled": False,
                "connected": False,
                "liveAllowed": False,
                "accounts": [],
                "selected": None,
                "apexGrant": _grant_summary(),
                "message": f"cTrader service unavailable: {exc}",
            }
        )

    if status_code == 404:
        return JSONResponse(
            {
                "signedIn": True,
                "enabled": False,
                "connected": False,
                "liveAllowed": False,
                "accounts": [],
                "selected": None,
                "apexGrant": _grant_summary(),
                "message": "cTrader trading is disabled on this server (CTRADER_TRADE=0).",
            }
        )

    return JSONResponse(
        {
            "signedIn": True,
            "enabled": bool(data.get("enabled", status_code == 200)),
            "connected": bool(data.get("connected")),
            "reconnect": bool(data.get("reconnect")),
            "liveAllowed": bool(data.get("liveAllowed")),
            "accounts": data.get("accounts") or [],
            "selected": data.get("selected"),
            "apexGrant": _grant_summary(),
            "message": data.get("error"),
        }
    )


@router.post("/apex/api/ctrader/authorize")
@router.post("/api/apex/ctrader/authorize")
async def apex_ctrader_authorize(request: Request):
    """Explicitly authorizes APEX to execute & manage real orders on a connected cTrader account."""
    global _CTRADER_GRANT
    if (no := await _guard(request)) is not None:
        return no
    user = _current_user(request)
    if not user:
        return JSONResponse(status_code=401, content={"error": "Sign in to ProTrader first."})

    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={"error": "Invalid JSON body."})

    ctrader_account_id = str(payload.get("ctraderAccountId") or "").strip()
    if not ctrader_account_id:
        return JSONResponse(status_code=400, content={"error": "Choose a cTrader account first."})

    confirm_real = bool(payload.get("confirmReal", False))
    try:
        max_lots = float(payload.get("maxLots", 0.5))
        if not (0.01 <= max_lots <= 25.0):
            max_lots = 0.5
    except (TypeError, ValueError):
        max_lots = 0.5

    cookie = request.headers.get("cookie", "")
    host, origin = _derive_host_origin(request)

    # 1. Verify account exists in user's connected cTrader grant
    if _CTRADER_STORE is not None and hasattr(_CTRADER_STORE, "all_accounts"):
        acct_info = await asyncio.to_thread(_CTRADER_STORE.all_accounts, str(user["id"]))
        if not acct_info.get("connected"):
            return JSONResponse(
                status_code=409,
                content={"error": "Connect your cTrader account in ProTrader first."},
            )
        st_data = {
            "connected": True,
            "accounts": acct_info.get("accounts") or [],
            "selected": acct_info.get("selected"),
        }
    else:
        st_code, st_data = await asyncio.to_thread(
            _call_ctrader_local_sync, "GET", "status", cookie=cookie, host=host, origin=origin, timeout=8.0
        )
        if st_code != 200 or not st_data.get("connected"):
            return JSONResponse(
                status_code=409,
                content={"error": st_data.get("error") or "Connect your cTrader account in ProTrader first."},
            )

    acct_entry = next(
        (a for a in (st_data.get("accounts") or []) if str(a.get("id")) == ctrader_account_id),
        None,
    )
    if not acct_entry:
        return JSONResponse(
            status_code=403,
            content={"error": "Selected cTrader account was not found in your connected accounts."},
        )

    is_live = bool(acct_entry.get("live"))
    if is_live and not confirm_real:
        return JSONResponse(
            status_code=400,
            content={"error": "Live real-money cTrader accounts require explicit Real-Money confirmation."},
        )

    broker_name = str(acct_entry.get("broker") or acct_entry.get("brokerName") or "cTrader")
    acct_num = str(acct_entry.get("number") or acct_entry.get("login") or ctrader_account_id)
    execution_mode = str(payload.get("executionMode") or ("COPILOT" if is_live else "AUTOPILOT"))
    if execution_mode not in ("AUTOPILOT", "COPILOT", "SHADOW"):
        execution_mode = "COPILOT"

    # 2. Read real live broker balance, equity & open positions pinned to this exact cTrader account
    # (When _CTRADER_STORE is available, we pin ctraderAccountId directly in ServerRequest without disturbing the main ProTrader chart!)
    candidate_grant = {
        "uid": str(user["id"]),
        "email": str(user.get("email") or ""),
        "role": str(user.get("role") or "teacher"),
        "ctraderAccountId": ctrader_account_id,
        "number": acct_num,
        "broker": broker_name,
        "currency": str(acct_entry.get("currency") or "USD"),
        "live": is_live,
        "confirmReal": confirm_real if is_live else False,
        "maxLots": max_lots,
        "executionMode": execution_mode,
        "cookie": cookie,
        "host": host,
        "origin": origin,
        "authorizedAt": int(time.time() * 1000),
    }

    if _CTRADER_STORE is not None and hasattr(_CTRADER_STORE, "owner_server_call"):
        state_code, state_data = await _call_owner_ctrader("state", grant=candidate_grant, timeout=18.0)
    else:
        sel_code, sel_data = await asyncio.to_thread(
            _call_ctrader_local_sync,
            "POST",
            "select",
            cookie=cookie,
            host=host,
            origin=origin,
            payload={"account": ctrader_account_id},
            timeout=10.0,
        )
        if sel_code != 200:
            return JSONResponse(
                status_code=sel_code,
                content={"error": sel_data.get("error") or "Failed to select cTrader account."},
            )
        state_code, state_data = await asyncio.to_thread(
            _call_ctrader_local_sync, "GET", "state", cookie=cookie, host=host, origin=origin, timeout=18.0
        )

    if state_code != 200:
        return JSONResponse(
            status_code=state_code,
            content={"error": state_data.get("error") or "Could not read live cTrader account state."},
        )

    currency = str(state_data.get("currency") or acct_entry.get("currency") or "USD")
    prev_baseline = None
    if _CTRADER_GRANT and str(_CTRADER_GRANT.get("ctraderAccountId")) == ctrader_account_id:
        prev_baseline = _CTRADER_GRANT.get("startingBalance")
    candidate_grant["currency"] = currency
    candidate_grant["startingBalance"] = float(
        prev_baseline if prev_baseline not in (None, 0) else (state_data.get("balance") or 0)
    )
    _CTRADER_GRANT = candidate_grant
    _save_grant_to_disk(_CTRADER_GRANT)

    # 4. Sync real broker account + live balance/positions directly into APEX engine
    sync_payload = {
        "ctraderAccountId": ctrader_account_id,
        "accountNumber": acct_num,
        "brokerName": broker_name,
        "currency": currency,
        "live": is_live,
        "maxLots": max_lots,
        "executionMode": execution_mode,
        "balance": float(state_data.get("balance") or 0),
        "equity": float(state_data.get("equity") or state_data.get("balance") or 0),
        "positions": state_data.get("positions") or [],
    }
    apex_code, apex_raw, _ = await asyncio.to_thread(
        _proxy_http_sync,
        f"{APEX_ENGINE_URL}/api/accounts/link-ctrader",
        "POST",
        json.dumps(sync_payload).encode("utf-8"),
        "application/json",
        None,
        10.0,
    )
    apex_snap = None
    try:
        if apex_code == 200:
            apex_snap = json.loads(apex_raw.decode("utf-8"))
    except Exception:
        apex_snap = None

    return JSONResponse(
        {
            "authorized": True,
            "grant": _grant_summary(),
            "brokerState": {
                "balance": state_data.get("balance"),
                "equity": state_data.get("equity"),
                "currency": currency,
                "live": is_live,
                "openPositions": len(state_data.get("positions") or []),
            },
            "snapshot": apex_snap,
        }
    )


@router.post("/apex/api/ctrader/revoke")
@router.post("/api/apex/ctrader/revoke")
async def apex_ctrader_revoke(request: Request):
    """Immediately revokes APEX live broker execution and returns cTrader accounts to Read-Only."""
    global _CTRADER_GRANT
    if (no := await _guard(request)) is not None:
        return no

    prev_live = bool(_CTRADER_GRANT.get("live")) if _CTRADER_GRANT else False
    _CTRADER_GRANT = None
    _save_grant_to_disk(None)

    apex_snap = None
    try:
        code, raw, _ = await asyncio.to_thread(
            _proxy_http_sync,
            f"{APEX_ENGINE_URL}/api/accounts/revoke-ctrader",
            "POST",
            json.dumps({"live": prev_live}).encode("utf-8"),
            "application/json",
            None,
            6.0,
        )
        if code == 200:
            apex_snap = json.loads(raw.decode("utf-8"))
    except Exception:
        pass

    return JSONResponse({"revoked": True, "grant": _grant_summary(), "snapshot": apex_snap})


# ── Loopback-Only Internal Dispatch Endpoints (Called Exclusively by APEX Node Engine) ──

@router.get("/api/apex/ctrader/internal/state")
async def apex_ctrader_internal_state(request: Request):
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "No active cTrader execution grant."})
    code, data = await _call_owner_ctrader("state", method="GET", timeout=18.0)
    if code == 401:
        return JSONResponse(status_code=401, content={"error": "cTrader authorization expired; reconnect in ProTrader."})
    return JSONResponse(
        status_code=code,
        content={
            **data,
            "ctraderAccountId": _CTRADER_GRANT["ctraderAccountId"],
            "accountNumber": _CTRADER_GRANT.get("number"),
            "brokerName": _CTRADER_GRANT.get("broker"),
            "maxLots": _CTRADER_GRANT.get("maxLots"),
        },
    )


@router.get("/api/apex/ctrader/internal/deals")
async def apex_ctrader_internal_deals(request: Request):
    """Returns normalized closed cTrader deals for the pinned APEX account."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "No active cTrader execution grant."})
    try:
        days = max(1, min(90, int(request.query_params.get("days", "30") or 30)))
    except (TypeError, ValueError):
        days = 30
    cached_only = request.query_params.get("cached") == "1"
    uid = str(_CTRADER_GRANT["uid"])
    acct = str(_CTRADER_GRANT["ctraderAccountId"])

    merged: dict[str, dict[str, Any]] = {}
    if _CTRADER_STORE is not None and hasattr(_CTRADER_STORE, "deals"):
        try:
            for r in _CTRADER_STORE.deals(uid, acct):
                if isinstance(r, dict) and r.get("deal"):
                    merged[str(r["deal"])] = r
        except Exception:
            pass
    if not cached_only:
        code, data = await _call_owner_ctrader("history", method="GET", query={"days": str(days)}, timeout=20.0)
        if code == 200 and isinstance(data.get("deals"), list):
            for r in data["deals"]:
                if isinstance(r, dict) and r.get("deal"):
                    merged[str(r["deal"])] = r
        elif not merged:
            return JSONResponse(status_code=code, content=data)

    closed = _normalize_closed_deals(list(merged.values()))
    return JSONResponse(
        content={
            "ctraderAccountId": acct,
            "count": len(closed),
            "deals": closed,
        }
    )


@router.post("/api/apex/ctrader/internal/order")
async def apex_ctrader_internal_order(request: Request):
    """Dispatches a REAL cTrader market order through ProTrader's ctrader_trade.py /quick endpoint."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "cTrader execution is not authorized."})

    body = await request.json()
    req_live = bool(body.get("live", False))
    if req_live != bool(_CTRADER_GRANT.get("live")):
        return JSONResponse(
            status_code=409,
            content={"error": "Account mismatch between APEX selection and authorized cTrader grant."},
        )

    # Iron Stop Law: every real broker order MUST carry a valid positive finite Stop-Loss!
    raw_sl = body.get("sl")
    try:
        sl_val = (
            float(raw_sl)
            if raw_sl is not None and not isinstance(raw_sl, bool)
            else float("nan")
        )
    except (TypeError, ValueError):
        sl_val = float("nan")
    if not math.isfinite(sl_val) or sl_val <= 0:
        return JSONResponse(
            status_code=400,
            content={"error": "Iron Stop Law: valid positive finite stop-loss (sl > 0) is required."},
        )

    max_lots = float(_CTRADER_GRANT.get("maxLots", 0.5))
    lots = min(max_lots, max(0.01, float(body.get("lots") or 0.01)))
    quick_payload: dict[str, Any] = {
        "symbol": str(body.get("symbol") or ""),
        "label": str(body.get("label") or body.get("symbol") or "")[:40],
        "side": str(body.get("side") or "").lower(),
        "lots": round(lots, 2),
        "maxLots": max_lots,
        "tf": str(body.get("tf") or "15m"),
        "decisionId": str(body.get("decisionId") or "")[:64],
        "sl": sl_val,
    }
    if body.get("tp") is not None:
        quick_payload["tp"] = body["tp"]
    if _CTRADER_GRANT.get("live"):
        if not _CTRADER_GRANT.get("confirmReal"):
            return JSONResponse(status_code=403, content={"error": "Real-money confirmation missing."})
        quick_payload["confirmReal"] = True

    code, data = await _call_owner_ctrader("quick", method="POST", payload=quick_payload, timeout=22.0)
    return JSONResponse(status_code=code, content=data)


@router.post("/api/apex/ctrader/internal/amend")
async def apex_ctrader_internal_amend(request: Request):
    """Amends real cTrader Stop Loss / Take Profit (Early 1R Breakeven & Monotonic ATR Trailing)."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "cTrader execution is not authorized."})

    body = await request.json()
    amend_payload: dict[str, Any] = {
        "position": str(body.get("position") or ""),
        "sl": body.get("sl"),
    }
    if body.get("tp") is not None:
        amend_payload["tp"] = body["tp"]
    if isinstance(body.get("trailingStop"), bool):
        amend_payload["trailingStop"] = body["trailingStop"]
    if body.get("clientActionId"):
        amend_payload["clientActionId"] = str(body["clientActionId"])[:64]

    code, data = await _call_owner_ctrader("amend", method="POST", payload=amend_payload, timeout=18.0)
    return JSONResponse(status_code=code, content=data)


@router.post("/api/apex/ctrader/internal/close")
async def apex_ctrader_internal_close(request: Request):
    """Closes a real cTrader position (50% partial at TP1 or 100% full close)."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "cTrader execution is not authorized."})

    body = await request.json()
    close_payload: dict[str, Any] = {"position": str(body.get("position") or "")}
    if body.get("fraction") is not None:
        close_payload["fraction"] = body["fraction"]
    if body.get("clientActionId"):
        close_payload["clientActionId"] = str(body["clientActionId"])[:64]

    code, data = await _call_owner_ctrader("close", method="POST", payload=close_payload, timeout=18.0)
    return JSONResponse(status_code=code, content=data)


@router.post("/api/apex/ctrader/internal/close-all")
async def apex_ctrader_internal_close_all(request: Request):
    """Emergency Kill Switch flatten on cTrader."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "cTrader execution is not authorized."})

    close_all_payload: dict[str, Any] = {}
    if _CTRADER_GRANT.get("live") and _CTRADER_GRANT.get("confirmReal"):
        close_all_payload["confirmReal"] = True
    code, data = await _call_owner_ctrader("close_all", method="POST", payload=close_all_payload, timeout=25.0)
    return JSONResponse(status_code=code, content=data)


# ── Owner-Authenticated Per-Account Progress Report & Complete Trade History ──

def _build_account_report_payload(
    snap: dict[str, Any],
    *,
    broker_deals: list[dict[str, Any]] | None = None,
    meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    portfolio = snap.get("portfolio") or {}
    accounts = snap.get("accounts") or []
    active_id = str(portfolio.get("activeAccountId") or "paper-primary")
    active_acct = next((a for a in accounts if str(a.get("id")) == active_id), None) or {
        "id": active_id,
        "label": portfolio.get("activeAccountLabel") or active_id,
        "kind": portfolio.get("activeAccountKind") or "paper",
        "balance": float(portfolio.get("balance") or 0),
        "equity": float(portfolio.get("equity") or 0),
        "floatingPnl": float(portfolio.get("floatingPnl") or 0),
        "todayPnl": float(portfolio.get("todayPnl") or 0),
        "todayTrades": int(portfolio.get("todayTrades") or 0),
        "rights": {
            "managementAuthorized": bool(portfolio.get("managementAuthorized")),
            "executionMode": portfolio.get("executionMode") or "SHADOW",
            "maxDailyLossDollars": float(portfolio.get("dailyLossLimit") or 0),
            "maxDailyTrades": int(portfolio.get("maxDailyTrades") or 0),
        },
        "brokerAuthorized": bool(portfolio.get("brokerAuthorized")),
    }
    report_meta = meta if meta is not None else _load_report_meta()
    acct_meta = report_meta.get(active_id) if isinstance(report_meta.get(active_id), dict) else {}

    # Engine-provided progressReport (already account-scoped when apex/fixes v159+ is active)
    eng_report = snap.get("progressReport") if isinstance(snap.get("progressReport"), dict) else {}
    raw_journal = snap.get("journal") if isinstance(snap.get("journal"), list) else []

    # Collect executed trades strictly matching active account
    trades: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_pos_ids: set[str] = set()
    seen_deal_ids: set[str] = set()
    for e in raw_journal:
        if not isinstance(e, dict):
            continue
        eid = str(e.get("id") or "")
        if eid.startswith("jrn-seed-"):
            continue
        if e.get("action") != "EXECUTED":
            continue
        e_acct = e.get("accountId")
        if e_acct and str(e_acct) != active_id:
            continue
        if eid in seen_ids:
            continue
        seen_ids.add(eid)
        pos_id = str(e.get("brokerPositionId") or "").strip()
        deal_id = str(e.get("dealId") or "").strip()
        if pos_id:
            seen_pos_ids.add(pos_id)
        if deal_id:
            seen_deal_ids.add(deal_id)
        closed_raw = e.get("closedAt") or e.get("timestamp") or 0
        try:
            closed_num = int(closed_raw)
        except (TypeError, ValueError):
            closed_num = 0
        closed_sec = closed_num // 1000 if closed_num > 1_000_000_000_000 else closed_num
        trades.append(
            {
                "id": eid,
                "symbol": str(e.get("symbol") or ""),
                "side": str(e.get("direction") or "").upper(),
                "entryPrice": e.get("entryPrice"),
                "exitPrice": e.get("exitPrice"),
                "stopLoss": e.get("stopLoss"),
                "takeProfit": e.get("takeProfit"),
                "lots": e.get("lots") or e.get("lotSize"),
                "pnlDollars": round(float(e.get("pnlDollars") or 0), 2),
                "rMultiple": round(float(e.get("rMultiple") or 0), 2),
                "outcome": str(e.get("outcome") or "CLOSED").upper(),
                "setupName": str(e.get("setupName") or "APEX Trade"),
                "session": e.get("session"),
                "ariaScore": e.get("ariaScore"),
                "source": str(e.get("source") or ("CTRADER" if pos_id else "APEX_PAPER")),
                "brokerPositionId": pos_id or None,
                "dealId": deal_id or None,
                "closedAt": closed_sec,
                "openedAt": int(e.get("timestamp") or 0),
                "notes": str(e.get("notes") or ""),
            }
        )

    # Merge any cTrader closed deals not already in APEX journal
    if broker_deals:
        for d in broker_deals:
            did = str(d.get("dealId") or "").strip()
            pid = str(d.get("positionId") or "").strip()
            if (did and did in seen_deal_ids) or (pid and pid in seen_pos_ids):
                continue
            if did:
                seen_deal_ids.add(did)
            if pid:
                seen_pos_ids.add(pid)
            pnl_v = round(float(d.get("pnl") or 0), 2)
            outcome = "BREAKEVEN" if abs(pnl_v) < 0.05 else ("WIN" if pnl_v > 0 else "LOSS")
            trades.append(
                {
                    "id": f"ct-deal-{did or pid}",
                    "symbol": str(d.get("appSymbol") or d.get("symbol") or ""),
                    "side": str(d.get("side") or "").upper(),
                    "entryPrice": d.get("entryPrice"),
                    "exitPrice": d.get("exitPrice"),
                    "stopLoss": None,
                    "takeProfit": None,
                    "lots": d.get("lots"),
                    "pnlDollars": pnl_v,
                    "rMultiple": 0.0,
                    "outcome": outcome,
                    "setupName": "cTrader Broker Deal" if not d.get("fromApp") else "PROTrader / APEX",
                    "session": None,
                    "ariaScore": None,
                    "source": "CTRADER",
                    "brokerPositionId": pid or None,
                    "dealId": did or None,
                    "closedAt": int(d.get("closedAt") or 0),
                    "openedAt": int(d.get("closedAt") or 0),
                    "notes": f"Synced from cTrader closed deal #{did}" + (f" (position #{pid})" if pid else ""),
                }
            )

    trades.sort(key=lambda t: int(t.get("closedAt") or 0), reverse=True)

    # Compute exact summary from merged per-account trade list
    total = len(trades)
    wins = sum(1 for t in trades if t["outcome"] == "WIN")
    losses = sum(1 for t in trades if t["outcome"] == "LOSS")
    breakevens = total - wins - losses
    win_rate = round((wins / total) * 100.0, 1) if total > 0 else 0.0
    gross_profit = round(sum(t["pnlDollars"] for t in trades if t["pnlDollars"] > 0), 2)
    gross_loss = round(abs(sum(t["pnlDollars"] for t in trades if t["pnlDollars"] < 0)), 2)
    profit_factor = round(gross_profit / gross_loss, 2) if gross_loss > 0 else (4.0 if gross_profit > 0 else 0.0)
    r_vals = [float(t.get("rMultiple") or 0) for t in trades if t.get("rMultiple") not in (None, 0) or t["source"] != "CTRADER"]
    avg_r = round(sum(r_vals) / len(r_vals), 2) if r_vals else 0.0
    pnl_list = [t["pnlDollars"] for t in trades]
    best_trade = round(max(pnl_list), 2) if pnl_list else 0.0
    worst_trade = round(min(pnl_list), 2) if pnl_list else 0.0
    total_closed_pnl = round(sum(pnl_list), 2)
    expectancy_dollars = round(total_closed_pnl / total, 2) if total > 0 else 0.0

    current_balance = float(active_acct.get("balance") or portfolio.get("balance") or 0)
    current_equity = float(active_acct.get("equity") or portfolio.get("equity") or current_balance)
    floating_pnl = round(current_equity - current_balance, 2)
    starting_balance = acct_meta.get("baselineBalance")
    if starting_balance is None:
        starting_balance = eng_report.get("startingBalance")
    if starting_balance is None:
        starting_balance = active_acct.get("startingBalance")
    if starting_balance is None and _CTRADER_GRANT and str(_CTRADER_GRANT.get("ctraderAccountId")) == str(active_acct.get("ctraderAccountId") or ""):
        starting_balance = _CTRADER_GRANT.get("startingBalance")
    if not starting_balance or float(starting_balance) <= 0:
        starting_balance = max(0.01, current_balance - total_closed_pnl) if current_balance > 0 else 10000.0
    starting_balance = round(float(starting_balance), 2)
    net_pnl = round(current_equity - starting_balance, 2)
    net_pnl_pct = round((net_pnl / starting_balance) * 100.0, 2) if starting_balance > 0 else 0.0

    # Derive lock & execution status
    rights = active_acct.get("rights") or {}
    exec_mode = str(rights.get("executionMode") or portfolio.get("executionMode") or "SHADOW")
    is_broker = active_acct.get("kind") != "paper"
    authorized = bool(active_acct.get("brokerAuthorized")) if is_broker else bool(rights.get("managementAuthorized", True))
    kill_on = bool(portfolio.get("killSwitchEngaged"))
    daily_loss_rem = float(portfolio.get("dailyLossRemaining") if portfolio.get("dailyLossRemaining") is not None else rights.get("maxDailyLossDollars", 0))
    today_trades = int(active_acct.get("todayTrades") if active_acct.get("todayTrades") is not None else (portfolio.get("todayTrades") or 0))
    max_daily_trades = int(rights.get("maxDailyTrades") or portfolio.get("maxDailyTrades") or 0)

    if kill_on:
        status = "PAUSED"
        status_reason = str(portfolio.get("killSwitchReason") or "Kill switch engaged — new entries paused.")
    elif not authorized:
        status = "NOT_AUTHORIZED"
        status_reason = "This broker account is not armed yet. Open Accts → authorize APEX to execute & sync on this account."
    elif is_broker and not _CTRADER_GRANT:
        status = "NOT_AUTHORIZED"
        status_reason = "cTrader execution grant is inactive. Authorize this account inside Accts to resume live trading."
    elif max_daily_trades > 0 and today_trades >= max_daily_trades:
        status = "PAUSED"
        status_reason = f"Daily trade limit reached ({today_trades}/{max_daily_trades}). Resumes automatically at 00:00 UTC."
    elif exec_mode == "SHADOW":
        status = "SHADOW_ONLY"
        status_reason = "Running in SHADOW mode — APEX logs signals without opening real trades. Switch to AUTOPILOT or COPILOT to execute."
    elif exec_mode == "COPILOT":
        status = "COPILOT_READY"
        status_reason = "Co-Pilot active — APEX prepares approved setups for your 1-click confirmation."
    else:
        status = "ARMED_RUNNING"
        status_reason = f"Autopilot armed and locked on {active_acct.get('label') or active_id}."

    last_visited_at = int(acct_meta.get("lastVisitedAt") or eng_report.get("lastVisitedAt") or 0)
    new_since = [t for t in trades if last_visited_at > 0 and int(t.get("closedAt") or 0) > last_visited_at]
    since_last_visit = {
        "lastVisitedAt": last_visited_at,
        "tradesCount": len(new_since),
        "wins": sum(1 for t in new_since if t["outcome"] == "WIN"),
        "losses": sum(1 for t in new_since if t["outcome"] == "LOSS"),
        "netPnlDollars": round(sum(t["pnlDollars"] for t in new_since), 2),
    }

    open_positions = snap.get("positions") if isinstance(snap.get("positions"), list) else []
    locked = bool(eng_report.get("locked", active_acct.get("locked", True)))

    return {
        "generatedAt": int(time.time()),
        "account": active_acct,
        "locked": locked,
        "lockStatus": status,
        "statusReason": status_reason,
        "grant": _grant_summary(),
        "summary": {
            "startingBalance": starting_balance,
            "currentBalance": round(current_balance, 2),
            "currentEquity": round(current_equity, 2),
            "floatingPnl": floating_pnl,
            "netPnlDollars": net_pnl,
            "netPnlPct": net_pnl_pct,
            "todayPnl": round(float(active_acct.get("todayPnl") if active_acct.get("todayPnl") is not None else (portfolio.get("todayPnl") or 0)), 2),
            "todayTrades": today_trades,
            "maxDailyTrades": max_daily_trades,
            "dailyLossLimit": round(float(rights.get("maxDailyLossDollars") or portfolio.get("dailyLossLimit") or 0), 2),
            "dailyLossRemaining": round(daily_loss_rem, 2),
            "totalTrades": total,
            "wins": wins,
            "losses": losses,
            "breakevens": breakevens,
            "winRate": win_rate,
            "profitFactor": profit_factor,
            "avgR": avg_r,
            "expectancyDollars": expectancy_dollars,
            "grossProfit": gross_profit,
            "grossLoss": gross_loss,
            "totalClosedPnl": total_closed_pnl,
            "bestTradeDollars": best_trade,
            "worstTradeDollars": worst_trade,
            "openPositionsCount": len(open_positions),
            "lastTradeAt": int(trades[0]["closedAt"]) if trades else 0,
            "lastBrokerSyncAt": active_acct.get("lastBrokerSyncAt"),
            "lastBrokerError": active_acct.get("lastBrokerError"),
            "baselineSetAt": acct_meta.get("baselineSetAt") or eng_report.get("baselineSetAt"),
        },
        "sinceLastVisit": since_last_visit,
        "openPositions": open_positions,
        "trades": trades,
        "accounts": accounts,
    }


async def _fetch_broker_deals_for_account(active_acct: dict[str, Any], *, refresh: bool = False, days: int = 30) -> list[dict[str, Any]]:
    ct_id = str(active_acct.get("ctraderAccountId") or "").strip()
    if not ct_id and _CTRADER_GRANT and active_acct.get("kind") != "paper":
        ct_id = str(_CTRADER_GRANT.get("ctraderAccountId") or "").strip()
    if not ct_id:
        return []
    uid = str(_CTRADER_GRANT.get("uid") or "") if _CTRADER_GRANT else ""
    merged: dict[str, dict[str, Any]] = {}
    if _CTRADER_STORE is not None and uid and hasattr(_CTRADER_STORE, "deals"):
        try:
            for r in _CTRADER_STORE.deals(uid, ct_id):
                if isinstance(r, dict) and r.get("deal"):
                    merged[str(r["deal"])] = r
        except Exception:
            pass
    if refresh and _CTRADER_GRANT and str(_CTRADER_GRANT.get("ctraderAccountId")) == ct_id:
        code, data = await _call_owner_ctrader("history", method="GET", query={"days": str(days)}, timeout=20.0)
        if code == 200 and isinstance(data.get("deals"), list):
            for r in data["deals"]:
                if isinstance(r, dict) and r.get("deal"):
                    merged[str(r["deal"])] = r
    return _normalize_closed_deals(list(merged.values()))


@router.get("/apex/api/account-report")
async def apex_account_report(request: Request):
    """Owner-only per-account Progress Report & complete closed trade history."""
    if (no := await _guard(request)) is not None:
        return no
    sync_now = request.query_params.get("sync") == "1"
    if sync_now:
        try:
            await asyncio.to_thread(
                _proxy_http_sync,
                f"{APEX_ENGINE_URL}/api/accounts/reconcile-ctrader",
                "POST",
                b"{}",
                "application/json",
                None,
                15.0,
            )
        except Exception:
            pass
    snap = await asyncio.to_thread(_fetch_apex_json, "/api/snapshot", 4.0)
    if not snap:
        return JSONResponse(status_code=503, content={"error": "APEX engine is not reachable yet."})
    portfolio = snap.get("portfolio") or {}
    accounts = snap.get("accounts") or []
    active_id = str(portfolio.get("activeAccountId") or "paper-primary")
    active_acct = next((a for a in accounts if str(a.get("id")) == active_id), {})
    deals = await _fetch_broker_deals_for_account(active_acct, refresh=sync_now, days=30)
    payload = _build_account_report_payload(snap, broker_deals=deals)
    return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})


@router.post("/apex/api/account-report/sync")
async def apex_account_report_sync(request: Request):
    """Refreshes cTrader deal history & reconciles the active APEX account."""
    if (no := await _guard(request)) is not None:
        return no
    snap_before = await asyncio.to_thread(_fetch_apex_json, "/api/snapshot", 4.0)
    if not snap_before:
        return JSONResponse(status_code=503, content={"error": "APEX engine is not reachable yet."})
    portfolio = snap_before.get("portfolio") or {}
    accounts = snap_before.get("accounts") or []
    active_id = str(portfolio.get("activeAccountId") or "paper-primary")
    active_acct = next((a for a in accounts if str(a.get("id")) == active_id), {})
    deals = await _fetch_broker_deals_for_account(active_acct, refresh=True, days=90)
    try:
        await asyncio.to_thread(
            _proxy_http_sync,
            f"{APEX_ENGINE_URL}/api/accounts/reconcile-ctrader",
            "POST",
            b"{}",
            "application/json",
            None,
            18.0,
        )
    except Exception:
        pass
    snap_after = await asyncio.to_thread(_fetch_apex_json, "/api/snapshot", 4.0) or snap_before
    payload = _build_account_report_payload(snap_after, broker_deals=deals)
    return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})


@router.post("/apex/api/account-report/mark-visited")
async def apex_account_report_mark_visited(request: Request):
    """Marks the active account's Progress Report as reviewed right now."""
    if (no := await _guard(request)) is not None:
        return no
    try:
        body = await _small_json(request)
    except ValueError:
        body = {}
    acct_id = str(body.get("accountId") or "").strip()
    if not acct_id:
        snap = await asyncio.to_thread(_fetch_apex_json, "/api/snapshot", 3.0)
        acct_id = str(((snap or {}).get("portfolio") or {}).get("activeAccountId") or "paper-primary")
    meta = _load_report_meta()
    cur = meta.get(acct_id) if isinstance(meta.get(acct_id), dict) else {}
    cur["lastVisitedAt"] = int(time.time())
    meta[acct_id] = cur
    _save_report_meta(meta)
    return JSONResponse(content={"ok": True, "accountId": acct_id, "lastVisitedAt": cur["lastVisitedAt"]}, headers={"Cache-Control": "no-store"})


@router.post("/apex/api/account-report/reset-baseline")
async def apex_account_report_reset_baseline(request: Request):
    """Sets the active account's starting balance baseline to its current balance."""
    if (no := await _guard(request)) is not None:
        return no
    global _CTRADER_GRANT
    try:
        body = await _small_json(request)
    except ValueError:
        body = {}
    snap = await asyncio.to_thread(_fetch_apex_json, "/api/snapshot", 3.0)
    if not snap:
        return JSONResponse(status_code=503, content={"error": "APEX engine is not reachable yet."})
    portfolio = snap.get("portfolio") or {}
    accounts = snap.get("accounts") or []
    acct_id = str(body.get("accountId") or portfolio.get("activeAccountId") or "paper-primary")
    acct = next((a for a in accounts if str(a.get("id")) == acct_id), None)
    bal = float((acct or portfolio).get("balance") or 0)
    if bal <= 0:
        return JSONResponse(status_code=400, content={"error": "Account balance must be positive to reset baseline."})
    meta = _load_report_meta()
    cur = meta.get(acct_id) if isinstance(meta.get(acct_id), dict) else {}
    cur["baselineBalance"] = round(bal, 2)
    cur["baselineSetAt"] = int(time.time())
    meta[acct_id] = cur
    _save_report_meta(meta)
    if _CTRADER_GRANT and acct and str(_CTRADER_GRANT.get("ctraderAccountId")) == str(acct.get("ctraderAccountId") or ""):
        _CTRADER_GRANT["startingBalance"] = round(bal, 2)
        _save_grant_to_disk(_CTRADER_GRANT)
    return JSONResponse(content={"ok": True, "accountId": acct_id, "baselineBalance": round(bal, 2), "baselineSetAt": cur["baselineSetAt"]}, headers={"Cache-Control": "no-store"})


# ── APEX on a member's own cTrader demo account (apex_follow.py) ──
# These routes reach the member's own settings and nothing of the owner's APEX.
NO_STORE = {"Cache-Control": "no-store"}
FOLLOW_V = "v149-20261224"


def _follow_for(request: Request) -> bool:
    """Whether this person gets the members' page: it is open, or they still have APEX on or a trade of its to look after."""
    f = apex_follow.SELF
    if f is None:
        return False
    if f.flag("open"):
        return True
    user = _current_user(request)
    return bool(user) and f.row("SELECT 1 FROM members WHERE uid=?", str(user["id"])) is not None


def _follow_page(name: str) -> HTMLResponse:
    title = {"follow": "APEX trades for you", "members": "APEX members"}[name]
    return HTMLResponse(f"""<!doctype html>
<html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><meta name="referrer" content="same-origin"><title>{title}</title>
<script>try{{document.documentElement.dataset.theme=({{light:'light'}})[localStorage.getItem('protrader.theme.v1')]||'dark'}}catch(e){{document.documentElement.dataset.theme='dark'}}</script>
<link rel="icon" href="/static/icon-192.png"><link rel="stylesheet" href="/static/apex-follow.css?v={FOLLOW_V}"></head>
<body data-page="{name}"><main id="ax"><p class="ax-load">Loading</p></main><script defer src="/static/apex-follow.js?v={FOLLOW_V}"></script></body></html>""",
                        headers=NO_STORE)


def _no_follow() -> JSONResponse:
    return JSONResponse(status_code=404, content={"error": "APEX for members is not available on this server."}, headers=NO_STORE)


async def _small_json(request: Request) -> dict:
    raw = await request.body()
    if len(raw) > 4000:
        raise ValueError("That is too long.")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise ValueError("Send JSON.") from None
    return body if isinstance(body, dict) else {}


@router.get("/apex/follow", response_class=HTMLResponse)
async def apex_follow_page(request: Request):
    """The members' page. The owner's own way in, too: he can run it on a demo account of his."""
    if await asyncio.to_thread(_is_owner, request) and apex_follow.SELF is not None:
        return _follow_page("follow")
    return RedirectResponse(url="/apex/", status_code=307)


@router.get("/apex/members", response_class=HTMLResponse)
async def apex_members_page(request: Request):
    if await asyncio.to_thread(_is_owner, request) and apex_follow.SELF is not None:
        return _follow_page("members")
    return RedirectResponse(url="/apex/", status_code=307)


@router.get("/api/apex/follow/me")
def apex_follow_me(request: Request):
    if apex_follow.SELF is None:
        return _no_follow()
    return JSONResponse(apex_follow.SELF.me(_current_user(request)), headers=NO_STORE)


@router.post("/api/apex/follow/me/{action}")
async def apex_follow_change(action: str, request: Request):
    if apex_follow.SELF is None:
        return _no_follow()
    user = await asyncio.to_thread(_current_user, request)
    if not user:
        return JSONResponse(status_code=401, content={"error": "Sign in first."}, headers=NO_STORE)
    if not _same_site(request):
        return JSONResponse(status_code=403, content={"error": "This request must come from the PROTrader app."}, headers=NO_STORE)
    f = apex_follow.SELF
    try:
        body = await _small_json(request)
        if action == "start":
            await asyncio.to_thread(f.start, user, body.get("account"), body.get("risk"), body.get("terms"))
        else:
            await asyncio.to_thread(f.change, user, action, body)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)}, headers=NO_STORE)
    return JSONResponse(await asyncio.to_thread(f.me, user), headers=NO_STORE)


@router.get("/api/apex/follow/members")
async def apex_follow_members(request: Request):
    if (no := await _guard(request)) is not None:
        return no
    if apex_follow.SELF is None:
        return _no_follow()
    return JSONResponse(await asyncio.to_thread(apex_follow.SELF.owner_view), headers=NO_STORE)


@router.post("/api/apex/follow/members/{action}")
async def apex_follow_admin(action: str, request: Request):
    if (no := await _guard(request)) is not None:
        return no
    if apex_follow.SELF is None:
        return _no_follow()
    try:
        await asyncio.to_thread(apex_follow.SELF.admin, action, await _small_json(request))
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)}, headers=NO_STORE)
    return JSONResponse(await asyncio.to_thread(apex_follow.SELF.owner_view), headers=NO_STORE)


# ── Same-Origin Reverse Proxy for PROTrader APEX SPA, REST & WebSocket ──

@router.get("/apex")
def apex_redirect(request: Request):
    qs = f"?{request.url.query}" if request.url.query else ""
    return RedirectResponse(url=f"/apex/{qs}", status_code=307)


@router.get("/apex/", response_class=HTMLResponse)
async def apex_index(request: Request):
    """Serves PROTrader APEX SPA natively on the same origin as ProTrader."""
    if not await asyncio.to_thread(_is_owner, request):
        if await asyncio.to_thread(_follow_for, request):
            return _follow_page("follow")
        code, _ = await asyncio.to_thread(_refusal, request)
        return HTMLResponse(_locked_page(code == 403), status_code=code, headers={"Cache-Control": "no-store"})
    try:
        status, raw, ctype = await asyncio.to_thread(
            _proxy_http_sync, f"{APEX_ENGINE_URL}/", "GET", None, None, None, 4.0
        )
        media = ctype.split(";")[0].strip().lower()
        if status == 200 and media == "text/html" and b"</body>" in raw:
            inject = (
                f'<link rel="stylesheet" href="/static/apex-report-v1.css?v={REPORT_V}">'
                f'<script defer src="/static/apex-report-v1.js?v={REPORT_V}"></script>'
                f'</body>'
            ).encode("utf-8")
            raw = raw.replace(b"</body>", inject, 1)
        return Response(content=raw, status_code=status, media_type=media, headers={"Cache-Control": "no-store"})
    except Exception:
        return HTMLResponse(
            f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>PROTrader APEX — Starting</title>
  <style>
    body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
      background:#070b14; color:#eef2f7; font-family:system-ui,-apple-system,sans-serif; }}
    .box {{ max-width:440px; padding:28px; border-radius:14px; background:#0d1320;
      border:1px solid #1b2536; text-align:center; }}
    a {{ display:inline-block; margin-top:12px; padding:8px 16px; border-radius:8px;
      background:#4f8cff; color:#fff; font-weight:600; text-decoration:none; }}
  </style>
</head>
<body>
  <div class="box">
    <h2>PROTrader APEX Engine Starting…</h2>
    <p style="color:#a9b6c8;font-size:13px;">Waiting for autonomous engine on <b>{APEX_ENGINE_URL}</b>.</p>
    <a href="/apex/">Retry Connection</a>
    <a href="/" style="background:#1a2436;margin-left:8px;">← Classic ProTrader</a>
  </div>
</body>
</html>""",
            status_code=503,
        )


@router.get("/apex/assets/{subpath:path}")
async def apex_assets_proxy(subpath: str, request: Request):
    """Proxies compiled JS/CSS assets from PROTrader APEX."""
    if (no := await _guard(request)) is not None:
        return no
    try:
        status, raw, ctype = await asyncio.to_thread(
            _proxy_http_sync, f"{APEX_ENGINE_URL}/assets/{subpath}", "GET", None, None, None, 10.0
        )
        return Response(content=raw, status_code=status, media_type=ctype.split(";")[0])
    except Exception as exc:
        return JSONResponse(status_code=502, content={"error": str(exc)})


@router.api_route("/apex/api/{subpath:path}", methods=["GET", "POST", "PUT", "DELETE"])
@router.api_route("/apex-api/{subpath:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def apex_api_proxy(subpath: str, request: Request):
    """Same-origin REST proxy from ProTrader to PROTrader APEX. The owner only: these routes set the mode, the risk and the trades."""
    if (no := await _guard(request)) is not None:
        return no
    target = f"{APEX_ENGINE_URL}/api/{subpath}"
    if request.url.query:
        target = f"{target}?{request.url.query}"
    body = await request.body()
    ctype = request.headers.get("content-type", "application/json")
    try:
        status, raw, resp_ctype = await asyncio.to_thread(
            _proxy_http_sync, target, request.method, body, ctype, None, 25.0
        )
        return Response(content=raw, status_code=status, media_type=resp_ctype.split(";")[0])
    except Exception as exc:
        return JSONResponse(
            status_code=503,
            content={"error": f"PROTrader APEX engine unreachable at {APEX_ENGINE_URL}: {exc}"},
        )


@router.websocket("/apex/ws")
async def apex_ws_proxy(websocket: WebSocket):
    """Bidirectional WebSocket proxy so live Deriv ticks & 4-Agent updates stream over HTTPS."""
    if not _same_site(websocket) or not await asyncio.to_thread(_is_owner, websocket):
        await websocket.close(code=1008)          # refused before anything is sent
        return
    await websocket.accept()
    try:
        import websockets  # type: ignore

        async with websockets.connect(APEX_WS_URL, max_size=8 * 1024 * 1024) as upstream:

            async def client_to_upstream():
                try:
                    while True:
                        msg = await websocket.receive_text()
                        await upstream.send(msg)
                except (WebSocketDisconnect, Exception):
                    pass

            async def upstream_to_client():
                try:
                    async for msg in upstream:
                        if isinstance(msg, bytes):
                            await websocket.send_bytes(msg)
                        else:
                            await websocket.send_text(msg)
                except Exception:
                    pass

            async def still_the_owner():
                while await asyncio.to_thread(_is_owner, websocket):
                    await asyncio.sleep(LOCK_RECHECK_S)

            t1 = asyncio.create_task(client_to_upstream())
            t2 = asyncio.create_task(upstream_to_client())
            t3 = asyncio.create_task(still_the_owner())
            done, pending = await asyncio.wait({t1, t2, t3}, return_when=asyncio.FIRST_COMPLETED)
            for p in pending:
                p.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            if t3 in done:
                await websocket.close(code=1008)
    except Exception:
        try:
            await websocket.close()
        except Exception:
            pass
