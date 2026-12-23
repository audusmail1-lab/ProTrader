"""PROTrader APEX Autonomous Integration Bridge for ProTrader FastAPI.

Provides TRUE same-origin HTTPS routing so PROTrader APEX works natively on
both localhost and production (https://app.protraderacademy.company/apex/):
  - GET  /apex                     — Redirects cleanly to /apex/ (preserving query string)
  - GET  /apex/                    — Same-origin proxy for APEX React SPA index.html
  - GET  /apex/assets/{path:path}  — Same-origin proxy for APEX JS/CSS bundles
  - ANY  /apex/api/{path:path}     — Same-origin proxy for all APEX REST endpoints
  - WS   /apex/ws                  — Bidirectional WebSocket telemetry proxy
  - GET  /api/apex/status          — Live telemetry summary for ProTrader's left dock badge
"""

from __future__ import annotations

import asyncio
import json
import os
import urllib.error
import urllib.request
from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

router = APIRouter(tags=["apex"])

APEX_ENGINE_URL = os.getenv("APEX_ENGINE_URL", "http://127.0.0.1:4177").rstrip("/")
APEX_WS_URL = (
    APEX_ENGINE_URL.replace("https://", "wss://").replace("http://", "ws://") + "/ws"
)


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
    timeout: float = 20.0,
) -> tuple[int, bytes, str]:
    headers: dict[str, str] = {}
    if content_type:
        headers["Content-Type"] = content_type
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


@router.get("/api/apex/status")
def apex_status():
    """Lightweight live status for the APEX icon in ProTrader's left dock."""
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
        }
    )


@router.post("/api/apex/route-order")
async def apex_route_order(request: Request):
    """Receives audited cTrader order routing requests from PROTrader APEX."""
    payload = await request.json()
    return JSONResponse(
        {
            "accepted": True,
            "bridge": "protrader-ctrader-gateway",
            "accountId": payload.get("accountId"),
            "symbol": payload.get("symbol"),
            "direction": payload.get("direction"),
            "status": "QUEUED_FOR_CTRADER_REVIEW",
        }
    )


@router.get("/apex")
def apex_redirect(request: Request):
    qs = f"?{request.url.query}" if request.url.query else ""
    return RedirectResponse(url=f"/apex/{qs}", status_code=307)


@router.get("/apex/", response_class=HTMLResponse)
async def apex_index():
    """Serves PROTrader APEX SPA natively on the same origin as ProTrader."""
    try:
        status, raw, ctype = await asyncio.to_thread(
            _proxy_http_sync, f"{APEX_ENGINE_URL}/", "GET", None, None, 4.0
        )
        return Response(content=raw, status_code=status, media_type=ctype.split(";")[0])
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
async def apex_assets_proxy(subpath: str):
    """Proxies compiled JS/CSS assets from PROTrader APEX."""
    try:
        status, raw, ctype = await asyncio.to_thread(
            _proxy_http_sync, f"{APEX_ENGINE_URL}/assets/{subpath}", "GET", None, None, 10.0
        )
        return Response(content=raw, status_code=status, media_type=ctype.split(";")[0])
    except Exception as exc:
        return JSONResponse(status_code=502, content={"error": str(exc)})


@router.api_route("/apex/api/{subpath:path}", methods=["GET", "POST", "PUT", "DELETE"])
@router.api_route("/apex-api/{subpath:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def apex_api_proxy(subpath: str, request: Request):
    """Same-origin REST proxy from ProTrader to PROTrader APEX."""
    target = f"{APEX_ENGINE_URL}/api/{subpath}"
    if request.url.query:
        target = f"{target}?{request.url.query}"
    body = await request.body()
    ctype = request.headers.get("content-type", "application/json")
    try:
        status, raw, resp_ctype = await asyncio.to_thread(
            _proxy_http_sync, target, request.method, body, ctype, 25.0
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

            t1 = asyncio.create_task(client_to_upstream())
            t2 = asyncio.create_task(upstream_to_client())
            done, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
            for p in pending:
                p.cancel()
    except Exception:
        try:
            await websocket.close()
        except Exception:
            pass
