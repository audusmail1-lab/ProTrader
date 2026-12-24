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
import json
import os
import secrets
import time
import urllib.error
import urllib.request
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlsplit
from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

import apex_follow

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
_CTRADER_GRANT: dict[str, Any] | None = None


def mount(app, *, accounts_mod=None, ctrader_store=None) -> None:
    """Mounts APEX bridge routes onto ProTrader FastAPI with authenticated user lookup."""
    global _ACCOUNTS_MOD
    _ACCOUNTS_MOD = accounts_mod
    app.include_router(router)
    if ctrader_store is not None:              # APEX for members needs cTrader trading to be on
        apex_follow.SELF = apex_follow.Follow(ctrader_store)
        _attach_follow(app)


def _attach_follow(app) -> None:
    """Runs the members' work while the app runs, without disturbing what already starts with it."""
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(a):
        task = asyncio.create_task(apex_follow.SELF.run())
        try:
            async with inner(a) as state:
                yield state
        finally:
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
        "authorizedAt": _CTRADER_GRANT.get("authorizedAt"),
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

    # 2. Select this account in ProTrader's ctrader_trade module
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

    # 3. Read real live broker balance, equity & open positions from cTrader
    state_code, state_data = await asyncio.to_thread(
        _call_ctrader_local_sync, "GET", "state", cookie=cookie, host=host, origin=origin, timeout=18.0
    )
    if state_code != 200:
        return JSONResponse(
            status_code=state_code,
            content={"error": state_data.get("error") or "Could not read live cTrader account state."},
        )

    broker_name = str(acct_entry.get("broker") or acct_entry.get("brokerName") or "cTrader")
    acct_num = str(acct_entry.get("number") or acct_entry.get("login") or ctrader_account_id)
    currency = str(state_data.get("currency") or acct_entry.get("currency") or "USD")
    execution_mode = str(payload.get("executionMode") or ("COPILOT" if is_live else "AUTOPILOT"))
    if execution_mode not in ("AUTOPILOT", "COPILOT", "SHADOW"):
        execution_mode = "COPILOT"

    _CTRADER_GRANT = {
        "uid": str(user["id"]),
        "ctraderAccountId": ctrader_account_id,
        "number": acct_num,
        "broker": broker_name,
        "currency": currency,
        "live": is_live,
        "confirmReal": confirm_real if is_live else False,
        "maxLots": max_lots,
        "cookie": cookie,
        "host": host,
        "origin": origin,
        "authorizedAt": int(time.time() * 1000),
    }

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
    code, data = await asyncio.to_thread(
        _call_ctrader_local_sync,
        "GET",
        "state",
        cookie=_CTRADER_GRANT["cookie"],
        host=_CTRADER_GRANT["host"],
        origin=_CTRADER_GRANT["origin"],
        timeout=18.0,
    )
    if code == 401:
        return JSONResponse(status_code=401, content={"error": "ProTrader session expired; re-authorize in Accts."})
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
    }
    if body.get("sl") is not None:
        quick_payload["sl"] = body["sl"]
    if body.get("tp") is not None:
        quick_payload["tp"] = body["tp"]
    if _CTRADER_GRANT.get("live"):
        if not _CTRADER_GRANT.get("confirmReal"):
            return JSONResponse(status_code=403, content={"error": "Real-money confirmation missing."})
        quick_payload["confirmReal"] = True

    code, data = await asyncio.to_thread(
        _call_ctrader_local_sync,
        "POST",
        "quick",
        cookie=_CTRADER_GRANT["cookie"],
        host=_CTRADER_GRANT["host"],
        origin=_CTRADER_GRANT["origin"],
        payload=quick_payload,
        timeout=22.0,
    )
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

    code, data = await asyncio.to_thread(
        _call_ctrader_local_sync,
        "POST",
        "amend",
        cookie=_CTRADER_GRANT["cookie"],
        host=_CTRADER_GRANT["host"],
        origin=_CTRADER_GRANT["origin"],
        payload=amend_payload,
        timeout=18.0,
    )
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

    code, data = await asyncio.to_thread(
        _call_ctrader_local_sync,
        "POST",
        "close",
        cookie=_CTRADER_GRANT["cookie"],
        host=_CTRADER_GRANT["host"],
        origin=_CTRADER_GRANT["origin"],
        payload=close_payload,
        timeout=18.0,
    )
    return JSONResponse(status_code=code, content=data)


@router.post("/api/apex/ctrader/internal/close-all")
async def apex_ctrader_internal_close_all(request: Request):
    """Emergency Kill Switch flatten on cTrader."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if not _CTRADER_GRANT:
        return JSONResponse(status_code=409, content={"error": "cTrader execution is not authorized."})

    code, data = await asyncio.to_thread(
        _call_ctrader_local_sync,
        "POST",
        "close-all",
        cookie=_CTRADER_GRANT["cookie"],
        host=_CTRADER_GRANT["host"],
        origin=_CTRADER_GRANT["origin"],
        payload={},
        timeout=25.0,
    )
    return JSONResponse(status_code=code, content=data)


# ── APEX on a member's own cTrader demo account (apex_follow.py) ──
# These routes reach the member's own settings and nothing of the owner's APEX.
NO_STORE = {"Cache-Control": "no-store"}
FOLLOW_V = "v148-20261224"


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


@router.post("/api/apex/follow/internal/book")
async def apex_follow_book(request: Request):
    """From the APEX that members follow, over the loopback with this boot's secret."""
    if not _verify_internal_token(request):
        return JSONResponse(status_code=403, content={"error": "Unauthorized internal bridge token."})
    if apex_follow.SELF is None:
        return _no_follow()
    try:
        await asyncio.to_thread(apex_follow.SELF.ingest, apex_follow.book_from(await request.body()))
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    return JSONResponse({"ok": True})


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
        return Response(content=raw, status_code=status, media_type=ctype.split(";")[0], headers={"Cache-Control": "no-store"})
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
            if t3 in done:
                await websocket.close(code=1008)
    except Exception:
        try:
            await websocket.close()
        except Exception:
            pass
