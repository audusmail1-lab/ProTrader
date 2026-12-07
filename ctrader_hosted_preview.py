"""Separate hosted owner preview. Never imported by the production dashboard."""
from dataclasses import replace
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import time
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from ctrader_demo_orders import OrderStore
from ctrader_demo_risk import ChartIntent, MarketChartIntent
from ctrader_link import CALLBACK, Config, FORM_HEADERS, HEADERS, Store, install, view_html
from ctrader_workspace_preview import WORKSPACE, install_workspace_preview

KEY = re.compile(r"[A-Za-z0-9_-]{43,128}")
SESSION = re.compile(r"[0-9]{1,12}\.[A-Za-z0-9_-]{24}\.[0-9a-f]{64}")
TTL = 3600


def restore_verified_baseline(env, cfg, store, utc_day):
    """One-time transfer of a previously verified flat demo baseline, not a reset."""
    record = env.get("CTRADER_PREVIEW_VERIFIED_BASELINE", "")
    if not record:
        return
    if not cfg.hosted_preview:
        raise ValueError("Baseline import is for the hosted demo pilot only")
    m = re.fullmatch(r"(\d{4}-\d{2}-\d{2}):(\d{1,19}):(\d{1,10}\.\d{2})", record)
    if not m:
        raise ValueError("Malformed verified demo baseline")
    day, account, amount = m.groups()
    if day != utc_day:
        return
    equity = Decimal(amount)
    if (account != str(cfg.pilot_account) or equity <= 0
            or store.view(cfg.pilot_user)["selected"] != account):
        raise ValueError("Verified demo baseline does not match the linked account")
    orders = OrderStore(store)
    with store.db() as db:
        db.execute("BEGIN IMMEDIATE")
        present = db.execute("SELECT equity FROM demo_baselines WHERE account=? AND day=?",
                             (account, day)).fetchone()
        if present:
            if Decimal(present["equity"]) != equity:
                raise ValueError("Refusing to replace existing verified daily equity")
            return
        db.execute("INSERT INTO demo_baselines VALUES (?,?,?)", (account, day, str(equity)))
        orders._audit(db, "baseline:"+day, "verified_baseline_import",
                      "Previously verified flat local demo baseline; account and UTC date matched")


def hosted_send_deadline(env, now):
    raw = env.get("CTRADER_HOSTED_ONE_SEND_UNTIL", "")
    if not raw:
        return 0
    if not re.fullmatch(r"[0-9]{1,12}", raw) or int(raw) > now+7200:
        raise ValueError("Hosted demo send authorization must expire within two hours")
    return int(raw) if int(raw) > now else 0


def create_app(env, state_dir, *, require_mount=True):
    cfg = Config.read(env, allow_hosted_preview=True)
    if cfg is None or not cfg.hosted_preview:
        raise ValueError("Dedicated hosted preview configuration required")
    state_dir = Path(state_dir).absolute()
    if (state_dir.is_symlink() or not state_dir.is_dir()
            or (require_mount and not state_dir.is_mount())
            or Path(cfg.path) != state_dir / "ctrader-preview.sqlite"
            or Path(cfg.path).is_symlink()):
        raise ValueError("Hosted preview requires its own mounted persistent disk")
    key = env.get("CTRADER_PREVIEW_OWNER_KEY", "")
    if not KEY.fullmatch(key) or not cfg.client_id or not cfg.client_secret:
        raise ValueError("Hosted preview owner and broker credentials are required")
    # A separate signing key invalidates all sessions on process restart.
    session_key = secrets.token_bytes(32)
    owner_key = hashlib.sha256(key.encode("ascii")).digest()
    host = urlsplit(cfg.origin).netloc
    app = FastAPI(openapi_url=None, redoc_url=None, docs_url=None)
    since = 0.0

    def mac(value):
        return hmac.digest(session_key, value.encode("ascii"), "sha256").hex()

    def user(req):
        raw = req.cookies.get("pt_session", "")
        if SESSION.fullmatch(raw):
            stamp, nonce, proof = raw.split(".")
            if 0 <= time.time()-int(stamp) <= TTL and hmac.compare_digest(proof, mac(stamp+"."+nonce)):
                return {"id": cfg.pilot_user}

    @app.middleware("http")
    async def boundary(req, call_next):
        if req.url.path == "/api/health" and req.method == "GET":
            return HTMLResponse("OK", headers=HEADERS)
        if req.headers.get("host", "").lower() != host:
            return HTMLResponse("Not found.", 404, headers=HEADERS)
        return await call_next(req)

    @app.get("/")
    def home(req: Request):
        if user(req):
            return RedirectResponse(WORKSPACE, 303, headers=HEADERS)
        return HTMLResponse(view_html('<span class="pill">PRIVATE HOSTED PREVIEW · DEMO ONLY</span>'
            '<h1>Open PROTrader preview</h1><form method="post" action="/unlock">'
            '<label>Preview access key <input name="key" type="password" required autocomplete="off"></label>'
            '<button>Open preview</button></form>'), headers=FORM_HEADERS)

    @app.post("/unlock")
    async def unlock(req: Request):
        nonlocal since
        if (req.headers.get("origin") != cfg.origin or
                req.headers.get("content-type", "").split(";")[0] != "application/x-www-form-urlencoded"):
            raise HTTPException(403, headers=HEADERS)
        raw = bytearray()
        async for part in req.stream():
            if len(raw)+len(part)>256:
                raise HTTPException(413, headers=HEADERS)
            raw.extend(part)
        now = time.monotonic()
        if now-since < 1:
            raise HTTPException(429, headers=HEADERS)
        since = now
        try:
            fields = parse_qs(raw.decode("ascii"), strict_parsing=True, max_num_fields=1)
        except (ValueError, UnicodeError):
            fields = {}
        values = fields.get("key", [])
        if (len(values)!=1 or not KEY.fullmatch(values[0])
                or not hmac.compare_digest(hashlib.sha256(values[0].encode("ascii")).digest(), owner_key)):
            raise HTTPException(403, headers=HEADERS)
        value = str(int(time.time())) + "." + secrets.token_urlsafe(18)
        response = RedirectResponse(WORKSPACE, 303, headers=HEADERS)
        response.set_cookie("pt_session", value+"."+mac(value), secure=True, httponly=True,
                            samesite="lax", max_age=TTL)
        return response

    # The fixed deadline only enables one attempt, not a strategy or risk exception.
    chart_review = env.get("CTRADER_HOSTED_CHART_REVIEW") == "1"
    until = 0 if chart_review else hosted_send_deadline(env,time.time())
    capp = "" if chart_review else env.get("CTRADER_HOSTED_CHART_TEST_APPROVAL","")
    if chart_review:
        cfg=replace(cfg,chart_limit=True,chart_review_only=True)
    verify_predecessor_close = False
    preview_store = Store(cfg)
    if capp and until:
        parts=env["CTRADER_HOSTED_CHART_TICKET"].split(":")
        if len(parts)!=4 or not cfg.news_week:
            raise ValueError("Use a single fixed protected limit ticket for the approved demo")
        direction,entry,stop,target=parts
        market=entry=="market"
        view=preview_store.view(cfg.pilot_user)
        if (view["selected"]!=str(cfg.pilot_account) or len(view["accounts"])!=1
                or (view["accounts"][0]["id"],view["accounts"][0]["name"],view["accounts"][0]["display"])
                   !=(str(cfg.pilot_account),"Deriv","7609")):
            raise ValueError("Chart test requires the linked, exact Deriv demo")
        if market:
            intent=MarketChartIntent.parse(dict(direction=direction,stop=stop,target=target,
                                                kind="market",risk="0.5"),cfg.risk_ceiling)
            ticket=(intent.direction,intent.risk,intent.stop,intent.target)
        else:
            intent=ChartIntent.parse(dict(direction=direction,chart_entry=entry,chart_stop=stop,
                                          chart_target=target,kind="limit",risk="0.5"),cfg.risk_ceiling)
            ticket=(intent.direction,intent.risk,intent.chart_entry,intent.chart_stop,intent.chart_target)
        cfg=replace(cfg,chart_limit=True,hosted_chart_until=until,hosted_chart_approval=capp,
                    hosted_chart_ticket=ticket,hosted_chart_market=market)
        cancelled=env.get("CTRADER_HOSTED_CHART_CANCELLED_BROKER_ORDER","")
        filled=env.get("CTRADER_HOSTED_CHART_FILLED_BROKER_ORDER","")
        if cancelled and filled:
            raise ValueError("Choose one predecessor for the demo")
        previous=cancelled or filled
        if previous and (not re.fullmatch(r"[1-9][0-9]{0,17}",previous) or not market
                          or ticket!=("buy",Decimal("0.5"),Decimal(100),Decimal(150))):
            raise ValueError("A successor requires a verified prior order and the fixed protected market Buy")
        cap=env.get("CTRADER_HOSTED_CHART_ENTRY_CAP","")
        if cap:
            if cap!="10" or not cancelled or not market or direction!="buy":
                raise ValueError("Entry cap is only available for a new fixed demo Buy after verified cancellation")
            cfg=replace(cfg,hosted_chart_entry_cap=10)
        verify_predecessor_close=bool(filled)
        OrderStore(preview_store).arm_chart_test(str(cfg.pilot_account),capp,until,ticket,
            int(previous) if previous else 50987633,after_cancel=bool(cancelled),after_fill=bool(filled),entry_cap=int(cap) if cap else 0)
    approval = env.get("CTRADER_HOSTED_SMOKE_APPROVAL","")
    if approval and until:
        if capp:
            raise ValueError("Do not combine chart and market smoke approvals")
        view = preview_store.view(cfg.pilot_user)
        accounts = view["accounts"]
        if (not cfg.news_week or not re.fullmatch(r"Sentinel_[0-9a-f]{32}",approval)
                or view["selected"] != str(cfg.pilot_account) or len(accounts)!=1
                or (accounts[0]["id"],accounts[0]["name"],accounts[0]["display"]) !=
                   (str(cfg.pilot_account),"Deriv","7609")):
            raise ValueError("Hosted strategy exception is only for the approved linked Deriv demo")
        cfg=replace(cfg,hosted_smoke_until=until,hosted_smoke_approval=approval)
    install(app, user, cfg, allow_send=lambda: time.time()<until, hosted_once_until=until,
            automatic_confirmation=env.get("CTRADER_HOSTED_AUTO_CONFIRM")=="1",
            verify_predecessor_close=verify_predecessor_close)
    restore_verified_baseline(env, cfg, preview_store, datetime.now(timezone.utc).date().isoformat())
    install_workspace_preview(app, user, cfg, preview_store, hosted=True)
    return app


def preflight_app():
    """Check platform logging with a synthetic query before installing OAuth."""
    app = FastAPI(openapi_url=None, redoc_url=None, docs_url=None)

    @app.get("/api/health")
    def health():
        return HTMLResponse("OK", headers=HEADERS)

    @app.get(CALLBACK)
    def canary():
        return HTMLResponse("Preflight only. No authorization processed.", headers=HEADERS)

    return app


def main():
    import fcntl
    import logging
    import uvicorn
    os.umask(0o077)
    # Neither rendered query strings nor exception payloads may be logged here.
    logging.disable(logging.CRITICAL)
    def serve(app):
        uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")),
                    workers=1, proxy_headers=False, access_log=False, log_level="critical")

    if os.environ.get("CTRADER_LINK_MODE") == "hosted-preflight":
        serve(preflight_app())
        return
    state = Path("/var/data")
    if not state.is_mount():
        raise ValueError("A dedicated Render persistent disk must be mounted at /var/data")
    fd = os.open(state / "preview.lock", os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        app = create_app(os.environ, state)
        serve(app)
    finally:
        os.close(fd)


if __name__ == "__main__":
    main()
