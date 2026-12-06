"""Operator launcher for a dedicated local cTrader demo account only.

First run 'link'; select the independently known demo account with view scope.
Stop that process and run 'pilot' using the same private state directory.
"""
import argparse
import getpass
import hmac
import os
from pathlib import Path
import secrets
import stat
import sys

from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from ctrader_link import CALLBACK, HEADERS, FORM_HEADERS, PAGE, Config, Store, install, view_html

HOST="localhost:8443"
ORIGIN="https://"+HOST
USER="local-demo-operator"


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=("link","pilot"))
    parser.add_argument("--state",type=Path,required=True,help="Private persistent directory for this pilot only")
    parser.add_argument("--cert",type=Path,required=True)
    parser.add_argument("--key",type=Path,required=True)
    parser.add_argument("--symbol",choices=("EURUSD","XAUUSD"))
    parser.add_argument("--fee-reserve-usd")
    parser.add_argument("--risk-pct",default="0.5")
    parser.add_argument("--news-week-clear",action="store_true")
    args=parser.parse_args()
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
        selected=link.view(USER)["selected"]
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
    import uvicorn
    print(f"Open {ORIGIN}/ in your browser. One-time preview code: {unlock}",flush=True)
    uvicorn.run(app,host="127.0.0.1",port=8443,proxy_headers=False,access_log=False,
                log_level="critical",ssl_certfile=str(args.cert),ssl_keyfile=str(args.key))


if __name__=="__main__":
    main()
