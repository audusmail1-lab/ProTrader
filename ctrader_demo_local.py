"""Operator launcher for a dedicated local cTrader demo account only.

First run 'link'; select the independently known demo account with view scope.
Stop that process and run 'pilot' using the same private state directory.
"""
import argparse
from dataclasses import replace
import getpass
import hmac
import os
from pathlib import Path
import secrets
import stat
import sys
import time

from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from ctrader_link import CALLBACK, HEADERS, FORM_HEADERS, PAGE, Config, Store, install, view_html

from ctrader_demo_risk import ARIA_PROFILES, ID

HOST="localhost:8443"
ORIGIN="https://"+HOST
USER="local-demo-operator"


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=("link","pilot"))
    parser.add_argument("--state",type=Path,required=True,help="Private persistent directory for this pilot only")
    parser.add_argument("--cert",type=Path,required=True)
    parser.add_argument("--key",type=Path,required=True)
    parser.add_argument("--symbol",choices=tuple(ARIA_PROFILES))
    parser.add_argument("--fee-reserve-usd")
    parser.add_argument("--risk-pct",default="0.5")
    parser.add_argument("--news-week-clear",action="store_true")
    parser.add_argument("--btc-demo-once-until", type=int, default=0, help="Local BTC demo authorization expiry (UTC epoch seconds)")
    parser.add_argument("--btc-fill-smoke", action="store_true", help="One protected, local BTC demo fill without strategy gating")
    parser.add_argument("--btc-once-authorization",default="",help="Previously recorded local test approval")
    args=parser.parse_args()
    if args.btc_once_authorization and (not args.btc_fill_smoke or not ID.fullmatch(args.btc_once_authorization)):
        parser.error("An isolated BTC fill-test authorization is required.")
    if args.btc_fill_smoke and not args.btc_demo_once_until:
        parser.error("The smoke test requires an expiring one-time demo authorization.")
    if args.btc_demo_once_until and (args.mode != "pilot" or args.symbol != "BTCUSD"
            or args.news_week_clear or not time.time() < args.btc_demo_once_until <= time.time()+7200):
        parser.error("One-time clearance requires the isolated BTCUSD demo pilot and expires within two hours.")
    if not sys.stdin.isatty():
        parser.error("Start this command in your own interactive Terminal.")
    os.umask(0o077)
    args.state.mkdir(mode=0o700,parents=False,exist_ok=True)
    st=args.state.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode&0o077:
        parser.error("State directory must belong to you and be private (0700).")
    files=("fernet.key","view.sqlite","pilot.sqlite")
    for f in files:
        path=args.state/f
        if path.is_symlink():
            parser.error("State directory cannot contain symlinks for preview data.")
        if path.exists():
            s=path.stat()
            if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077:
                parser.error("Existing preview state must belong to you and be private.")
    keyfile=args.state/"fernet.key"
    if not keyfile.exists():
        with keyfile.open("xb") as fp:
            fp.write(Fernet.generate_key())
    key=keyfile.read_text()
    base={"CTRADER_LINK_MODE":"spotware-demo","CTRADER_REDIRECT_URI":ORIGIN+CALLBACK,
          "CTRADER_CALLBACK_LOGS_REDACTED":"1","CTRADER_TOKEN_KEY":key,
          "CTRADER_LINK_DB_PATH":str(args.state/"view.sqlite"),"CTRADER_CLIENT_ID":"",
          "CTRADER_CLIENT_SECRET":"","PROTRADER_LOCAL_PREVIEW":"1"}
    if args.mode=="pilot":
        if not args.symbol or not args.fee_reserve_usd:
            parser.error("Specify the approved symbol and verified round-trip fee reserve.")
        if not (args.state/"view.sqlite").exists():
            parser.error("Link and select the demo account with view-only scope first.")
        link=Store(Config.read(base))
        view=link.view(USER)
        selected=view["selected"]
        if args.btc_demo_once_until and not any(a["id"]==selected and
                a["display"]=="7609" and a["name"]=="Deriv" for a in view["accounts"]):
            parser.error("One-time clearance is only for the verified Deriv demo account ending 7609.")
        if not selected:
            parser.error("A currently verified view-only demo selection is required first.")
        base.update(CTRADER_DEMO_ORDERS="1",CTRADER_DEMO_USER_ID=USER,
                    CTRADER_DEMO_ACCOUNT_ID=selected,CTRADER_DEMO_SYMBOL=args.symbol,
                    CTRADER_DEMO_FEE_RESERVE_USD=args.fee_reserve_usd,
                    CTRADER_DEMO_RISK_PCT=args.risk_pct,
                    CTRADER_DEMO_NEWS_WEEK="clear" if args.news_week_clear else "blocked",
                    CTRADER_LINK_DB_PATH=str(args.state/"pilot.sqlite"))
        Config.read(base)
    for env,label in (("CTRADER_CLIENT_ID","Client ID"),("CTRADER_CLIENT_SECRET","Client secret")):
        val=getpass.getpass("cTrader "+label+" (hidden): ").strip()
        if not val or len(val)>256 or not val.isascii() or not all(x.isalnum() or x in "-_" for x in val):
            parser.error("Invalid credential format.")
        base[env]=val
    cfg=Config.read(base)
    if args.btc_demo_once_until:
        cfg=replace(cfg,btc_demo_once_until=args.btc_demo_once_until,btc_fill_smoke=args.btc_fill_smoke,
                    btc_once_authorization=args.btc_once_authorization)
    del base,key
    app=FastAPI(openapi_url=None,docs_url=None,redoc_url=None)
    cookie=secrets.token_urlsafe(42)
    # Require an interactive proof to open the first local session.
    unlock=secrets.token_urlsafe(15)
    opened=False

    def user(req):
        return {"id":USER} if hmac.compare_digest(req.cookies.get("pt_session",""),cookie) else None

    @app.middleware("http")
    async def local(req, call_next):
        if not req.client or req.client.host!="127.0.0.1" or req.headers.get("host","")!=HOST:
            return HTMLResponse("Local preview only.",403,headers=HEADERS)
        return await call_next(req)

    @app.get("/")
    def home(req:Request):
        if user(req):
            return RedirectResponse(PAGE,303,headers=HEADERS)
        return HTMLResponse(view_html('<span class="pill">PRIVATE LOCAL PREVIEW</span><h1>Open demo preview</h1>'
               '<form method="post" action="/unlock"><label>Preview code from Terminal '
               '<input name="code" required autocomplete="off"></label> <button>Open preview</button></form>'),
               headers=FORM_HEADERS)

    @app.post("/unlock")
    async def enter(req:Request):
        from urllib.parse import parse_qs
        nonlocal opened
        if req.headers.get("origin")!=ORIGIN or opened:
            raise HTTPException(403,headers=HEADERS)
        raw=bytearray()
        async for part in req.stream():
            if len(raw)+len(part)>256:
                raise HTTPException(413,headers=HEADERS)
            raw.extend(part)
        try:
            values = parse_qs(raw.decode("ascii"), max_num_fields=8, errors="strict").get("code", [])
        except (UnicodeError, ValueError):
            values = []
        value = values[0].strip() if len(values) == 1 else ""
        if not value or not value.isascii() or not hmac.compare_digest(value,unlock):
            return HTMLResponse(view_html('<h1>Preview code not accepted</h1>'
                '<p>Copy only the letters and numbers after the colon in Terminal. '
                'Keep any hyphens or underscores, and omit the label and URL.</p>'
                '<a class="action" href="/">Try again</a>'),403,headers=HEADERS)
        opened=True
        result=RedirectResponse(PAGE,303,headers=HEADERS)
        result.set_cookie("pt_session",cookie,httponly=True,secure=True,samesite="lax",max_age=7200)
        return result

    install(app,user,cfg)
    if cfg.pilot_account:
        from ctrader_pilot_panels import CATALOG, LIVE_PREVIEW, install_pilot_panels
        from ctrader_workspace_preview import WORKSPACE, install_workspace_preview
        preview_store=Store(cfg)
        install_pilot_panels(app,user,cfg,preview_store)
        install_workspace_preview(app,user,cfg,preview_store)
        # These local-only links are not installed in the deployed app.
        @app.get("/pilot-preview")
        def pilot_preview(req: Request):
            if not user(req):
                return RedirectResponse("/",303,headers=HEADERS)
            return HTMLResponse(view_html('<span class="pill">PRIVATE LOCAL PREVIEW</span>'
                   '<h1>cTrader pilot previews</h1>'
                   f'<p><a href="{WORKSPACE}">Open PROTrader workspace preview</a></p>'
                   f'<p><a href="{CATALOG}">Search Deriv demo instruments</a></p>'
                   f'<p><a href="{LIVE_PREVIEW}">Owner live controls mockup</a></p>'
                   f'<p><a href="{PAGE}">Broker connection</a></p>'),headers=HEADERS)
    import uvicorn
    print(f"Open {ORIGIN}/ in your browser. One-time preview code: {unlock}",flush=True)
    uvicorn.run(app,host="127.0.0.1",port=8443,proxy_headers=False,access_log=False,
                log_level="critical",ssl_certfile=str(args.cert),ssl_keyfile=str(args.key))


if __name__=="__main__":
    main()
