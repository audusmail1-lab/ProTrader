"""Native Academy-session integration; production live grants are view-only."""
from dataclasses import replace
from decimal import Decimal
from pathlib import Path
import re
import stat
import time

from cryptography.fernet import Fernet
from fastapi import Request
from fastapi.responses import JSONResponse

from ctrader_demo_risk import number
from ctrader_link import Config, PROD_HOST, install

ORIGIN = "https://" + PROD_HOST


def production_configs(env, *, data=Path("/var/data"), require_mount=True):
    demo = env.get("CTRADER_PRODUCTION_DEMO") == "1"
    live = env.get("CTRADER_PRODUCTION_LIVE_VIEW") == "1"
    if not (demo or live):
        return None, None
    if env.get("CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED") != "1":
        raise ValueError("Production callback logging must be independently verified")
    if not data.is_dir() or data.is_symlink() or (require_mount and not data.is_mount()):
        raise ValueError("Production cTrader requires persistent disk")
    owner = env.get("CTRADER_PRODUCTION_OWNER_ID","")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}",owner):
        raise ValueError("Production cTrader requires a single Academy owner ID")
    directory=data/"ctrader"
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or stat.S_IMODE(directory.stat().st_mode)&0o077:
        raise ValueError("Production cTrader state directory must be private")
    def cfg(kind):
        prefix = "CTRADER_PRODUCTION_"+kind+"_"
        db=directory / (kind.lower()+".sqlite")
        if db.is_symlink():
            raise ValueError("Production cTrader database may not be a symlink")
        key = env.get(prefix+"TOKEN_KEY","").encode("ascii")
        Fernet(key)
        client = env.get(prefix+"CLIENT_ID","")
        secret = env.get(prefix+"CLIENT_SECRET","")
        if not client or not secret:
            raise ValueError("Production cTrader needs its own application credentials")
        return Config(ORIGIN,str(db),key,False,client,secret,
                      pilot_user=owner,production=True,live_view=kind=="LIVE")
    cd,cl=cfg("DEMO") if demo else None,cfg("LIVE") if live else None
    if cd and cl and (cd.client_id==cl.client_id or cd.key==cl.key):
        raise ValueError("Use separate demo and read-only live applications and encryption keys")
    if cd:
        account=int(env["CTRADER_PRODUCTION_DEMO_ACCOUNT_ID"])
        if not 0<account<2**63:
            raise ValueError("Use the broker-verified demo account ID")
        risk=number(env.get("CTRADER_PRODUCTION_DEMO_RISK_PCT","0.5"))
        if risk>Decimal("0.5"):
            raise ValueError("Initial production demo risk ceiling is 0.5%")
        cd=replace(cd,pilot_account=account,pilot_symbol="BTCUSD",risk_ceiling=risk,
                   chart_limit=env.get("CTRADER_PRODUCTION_DEMO_CHART_LIMIT")=="1",
                   production_demo_market=env.get("CTRADER_PRODUCTION_DEMO_CHART_MARKET")=="1",
                   fee_reserve=number(env["CTRADER_PRODUCTION_DEMO_FEE_USD"]),
                   news_week=env.get("CTRADER_PRODUCTION_NEWS_WEEK")!="clear")
    return cd,cl


def install_production(app, session_user, env, *, data=Path("/var/data"), require_mount=True, automatic_demo=False):
    demo, live = production_configs(env,data=data,require_mount=require_mount)
    launch_live = env.get("CTRADER_PRODUCTION_LIVE_PILOT") == "1"
    execution = None
    if launch_live:
        if demo is None:
            raise ValueError("Keep the separately configured demo path available for rehearsal")
        directory=data/"ctrader"
        db=directory/"real-execution.sqlite"
        key=env["CTRADER_PRODUCTION_TRADE_TOKEN_KEY"].encode("ascii")
        Fernet(key)
        c=env["CTRADER_PRODUCTION_TRADE_CLIENT_ID"]
        secret=env["CTRADER_PRODUCTION_TRADE_CLIENT_SECRET"]
        account=int(env["CTRADER_PRODUCTION_TRADE_ACCOUNT_ID"])
        risk=number(env.get("CTRADER_PRODUCTION_TRADE_RISK_PCT","0.5"))
        if (db.is_symlink() or not c or not secret or not 0<account<2**63 or account==demo.pilot_account
                or risk>Decimal("0.5") or any(c==x.client_id or key==x.key for x in (demo,live) if x)):
            raise ValueError("Live pilot requires its own account, application, storage, and conservative risk")
        execution=replace(demo,path=str(db),key=key,client_id=c,client_secret=secret,pilot_account=account,
                          live_execution=True,risk_ceiling=risk,
                          chart_limit=env.get("CTRADER_PRODUCTION_LIVE_CHART_LIMIT")=="1",
                          fee_reserve=number(env["CTRADER_PRODUCTION_TRADE_FEE_USD"]))
    multi = _multi_user_demo_config(env, data, require_mount)
    if not (demo or live or multi):
        return
    owner=(demo or live).pilot_user if demo or live else None
    def permitted(req):
        if (req.headers.get("host", "").lower()!=PROD_HOST or
                not req.cookies.get("pt_session")):
            return False
        user=session_user(req)
        return bool(user and user.get("role")=="teacher" and str(user.get("id"))==owner)
    def permit_file(name, window):
        # Read at review and again immediately before the broker socket write.
        flag=data/"ctrader"/name
        try:
            if flag.is_symlink() or not flag.is_file() or flag.stat().st_size>20:
                return False
            deadline=int(flag.read_text("ascii").strip())
            now=time.time()
            return now<deadline<=now+window
        except (OSError,ValueError):
            return False
    if multi:
        install(app, session_user, multi)
    if demo:
        install(app,session_user,demo,allow_send=lambda:permit_file("demo-send-until",86400),
                automatic_confirmation=automatic_demo)
    if live:
        install(app,session_user,live)
    if execution:
        # Absent, expired, or removed flag blocks every real send, even after review.
        install(app,session_user,execution,
                allow_send=lambda:not execution.news_week and permit_file("live-send-until",7200))
    @app.get("/api/brokers/ctrader/workspace-options",include_in_schema=False)
    def workspace_options(req: Request):
        headers={"Cache-Control":"private, no-store","Vary":"Cookie"}
        if not permitted(req):
            if (multi and req.headers.get("host", "").lower() == PROD_HOST and
                    req.cookies.get("pt_session") and session_user(req)):
                return JSONResponse({"demoConnectPreview":True,"demo":False,
                                     "liveView":False,"livePilot":False},headers=headers)
            return JSONResponse({"demo":False,"liveView":False,"livePilot":False},status_code=404,headers=headers)
        opts={"demo":demo is not None,"liveView":live is not None,"livePilot":execution is not None}
        if multi:
            opts["demoConnectPreview"]=True
        if demo and (demo.chart_limit or demo.production_demo_market):
            opts["chartDemo"]=True
        if demo and demo.production_demo_market:
            opts["chartDemoMarket"]=True
        if execution and execution.chart_limit:
            opts["chartLive"]=True
        return JSONResponse(opts,headers=headers)

def _multi_user_demo_config(env, data, require_mount):
    prefix = "CTRADER_MULTI_USER_DEMO_"
    if env.get(prefix+"CONNECT_PREVIEW") != "1":
        return None
    if env.get("CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED") != "1":
        raise ValueError("Production callback logging must be independently verified")
    if not data.is_dir() or data.is_symlink() or (require_mount and not data.is_mount()):
        raise ValueError("Multi-user cTrader needs persistent disk")
    directory = data / "ctrader-multi-demo"
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or stat.S_IMODE(directory.stat().st_mode) & 0o077:
        raise ValueError("Multi-user cTrader state directory must be private")
    db = directory / "connections.sqlite"
    if db.is_symlink():
        raise ValueError("Multi-user cTrader database may not be a symlink")
    client = env.get(prefix+"CLIENT_ID", "")
    secret = env.get(prefix+"CLIENT_SECRET", "")
    key = env.get(prefix+"TOKEN_KEY", "").encode("ascii")
    Fernet(key)
    if not client or not secret:
        raise ValueError("Multi-user cTrader needs dedicated authorized credentials")
    if any(client == env.get("CTRADER_PRODUCTION_"+kind+"_CLIENT_ID") or
           key.decode() == env.get("CTRADER_PRODUCTION_"+kind+"_TOKEN_KEY")
           for kind in ("DEMO", "LIVE", "TRADE")):
        raise ValueError("Keep multi-user OAuth credentials separate from owner pilots")
    return Config(ORIGIN, str(db), key, False, client, secret,
                  production=True, multi_user_demo_link=True)


def install_demo_release(app, session_user, env, *, data=Path("/var/data"), require_mount=True):
    """Install only the everyday demo integration in the standard app.

    The release must not mount account-view or real-trading routes even if
    those draft settings exist in the deployment environment.
    """
    allowed = {"CTRADER_PRODUCTION_DEMO", "CTRADER_PRODUCTION_OWNER_ID",
               "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED", "CTRADER_PRODUCTION_NEWS_WEEK"}
    allowed.update("CTRADER_PRODUCTION_DEMO_"+key for key in (
        "CLIENT_ID", "CLIENT_SECRET", "TOKEN_KEY", "ACCOUNT_ID", "FEE_USD", "RISK_PCT", "CHART_MARKET"))
    allowed.update("CTRADER_MULTI_USER_DEMO_"+key for key in (
        "CONNECT_PREVIEW", "CLIENT_ID", "CLIENT_SECRET", "TOKEN_KEY"))
    if env.get("CTRADER_MULTI_USER_DEMO_CONNECT_PREVIEW") == "1":
        for kind in ("LIVE", "TRADE"):
            if any(env.get("CTRADER_MULTI_USER_DEMO_"+field) and
                   env.get("CTRADER_MULTI_USER_DEMO_"+field) == env.get("CTRADER_PRODUCTION_"+kind+"_"+field)
                   for field in ("CLIENT_ID", "TOKEN_KEY")):
                raise ValueError("Keep multi-user OAuth credentials separate from live credentials")
    install_production(app, session_user, {k:env[k] for k in allowed if k in env},
                       data=data, require_mount=require_mount, automatic_demo=True)
