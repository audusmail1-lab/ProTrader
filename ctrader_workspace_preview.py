"""Serve the actual workspace UI in the isolated cTrader demo preview.

This module installs no production routes and its two controls only navigate.
The broker's authenticated server flow remains the sole source of orders.
"""
from pathlib import Path
import re
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse

from ctrader_demo_orders import ORDERS
from ctrader_link import PAGE

WORKSPACE = "/workspace-preview"
ROOT = Path(__file__).resolve().parent
ACCOUNT_MARK = "<!-- CTRADER_DEMO_WORKSPACE_ACCOUNT -->"
TICKET_MARK = "<!-- CTRADER_DEMO_WORKSPACE_TICKET -->"
SHELL_MARK = re.compile(r"<html(?=[\s>])", re.IGNORECASE)
ASSET_MARK = re.compile(r'(?:src|href)="(/(?:static|vendor)/[A-Za-z0-9._-]+)(?:\?[^"]*)?"')
TYPES = {".js":"application/javascript", ".css":"text/css", ".png":"image/png"}
CSP = ("default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
       "connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; "
       "form-action 'self'; frame-ancestors 'none'; worker-src 'none'; object-src 'none'")
HEADERS = {"Cache-Control":"no-store", "Content-Security-Policy":CSP,
           "Referrer-Policy":"same-origin","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY"}


def render_workspace(source, *, linked, chart_review=False, chart_test=False, chart_market=False):
    if source.count(ACCOUNT_MARK)!=1 or source.count(TICKET_MARK)!=1 or len(SHELL_MARK.findall(source))!=1:
        raise ValueError("Missing unique workspace preview controls")
    destination = ORDERS if linked else PAGE
    action = "Review in cTrader Demo" if linked else "Connect cTrader Demo"
    account = (f'<a class="acct-opt" id="acctOptCTraderDemo" href="{destination}" '
               'style="text-decoration:none;display:block">'
               '<span class="acct-opt-h"><span>cTrader Demo</span><span class="acct-opt-tag">Demo only</span></span>'
               '<span class="acct-opt-b">Send a confirmed test order to Deriv virtual funds. Paper trading stays separate.</span></a>')
    ticket = ('<aside aria-label="cTrader demo execution" style="padding:12px;margin:8px 0;border:1px solid '
              'var(--bd-2);border-radius:8px;font-size:13px">'
              '<strong>cTrader Demo · private preview</strong>'
              '<p>BTCUSD only. cTrader supplies the quote and the server sizes the order. '
              'The workspace chart is not a broker quote in this preview.</p>'
              f'<a href="{destination}" id="ctWorkspaceTicket" style="color:var(--accent)">{action} →</a></aside>')
    if chart_review or chart_test:
        chart_ct='<button id="acctOptCTraderChart" type="button" class="acct-opt" onclick="closeDeposit();CT_CHART.route(&quot;demo&quot;)">' \
                 '<span class="acct-opt-h"><span>Use cTrader Demo on chart</span><span class="acct-opt-tag">Review only</span></span>' \
                 '<span class="acct-opt-b">Keep your preset entry, stop and target. This preview cannot send orders.</span></button>'
        if chart_test:
            chart_ct=chart_ct.replace("Review only","One demo test").replace(
                "This preview cannot send orders.","One protected demo market order can be confirmed."
                if chart_market else "One protected demo limit can be confirmed.")
        account = chart_ct + account if linked else account
    return SHELL_MARK.sub('<html data-broker-demo-preview="1"'+(' data-ct-market-test="1"' if chart_market else ''),source,count=1).replace(
        ACCOUNT_MARK,account).replace(TICKET_MARK,ticket)


def install_workspace_preview(app, user, cfg, store, root=ROOT, *, hosted=False):
    if (not cfg.pilot_account or not cfg.pilot_user
            or (hosted and not cfg.hosted_preview)
            or (not hosted and urlsplit(cfg.origin).hostname not in {"localhost","127.0.0.1","::1"})):
        return
    source = (root/"protrader_mobile.html").read_text("utf-8")
    assets = {path for path in ASSET_MARK.findall(source) if Path(path).suffix in TYPES}

    def check(req):
        identity = user(req)
        if not identity or str(identity.get("id","")) != cfg.pilot_user:
            raise HTTPException(404,headers=HEADERS)
        if (req.headers.get("host","").lower()!=urlsplit(cfg.origin).netloc.lower()
                or (not hosted and (not req.client or req.client.host not in {"127.0.0.1","::1"}))):
            raise HTTPException(404,headers=HEADERS)

    @app.get(WORKSPACE,include_in_schema=False)
    def workspace(req: Request):
        check(req)
        link_state=store.view(cfg.pilot_user)
        linked=link_state["connected"] and link_state["selected"]==str(cfg.pilot_account)
        return HTMLResponse(render_workspace(source,linked=linked,chart_review=cfg.chart_review_only,chart_test=bool(cfg.hosted_chart_approval),chart_market=cfg.hosted_chart_market),headers=HEADERS)

    @app.get("/static/{asset}",include_in_schema=False)
    @app.get("/vendor/{asset}",include_in_schema=False)
    def asset_file(req: Request,asset: str):
        check(req)
        path=req.url.path
        if path not in assets:
            raise HTTPException(404,headers=HEADERS)
        file=root/path.lstrip("/")
        if file.is_symlink() or not file.is_file():
            raise HTTPException(404,headers=HEADERS)
        return FileResponse(file,media_type=TYPES[file.suffix],headers=HEADERS)
