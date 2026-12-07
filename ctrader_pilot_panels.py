"""Read-only pilot catalog and owner-only, non-operational release preview."""
import asyncio
from html import escape
from time import monotonic

from fastapi import Request
from fastapi.responses import HTMLResponse

from ctrader_demo_risk import ARIA_PROFILES
from ctrader_demo_wire import DemoBroker
from ctrader_link import FORM_HEADERS, HEADERS, PAGE, view_html
from ctrader_proto import OpenApiMessages_pb2 as p

CATALOG = PAGE + "/instruments"
LIVE_PREVIEW = PAGE + "/live-controls-preview"


async def fetch_catalog(cfg, grant):
    # The existing isolated demo session verifies one approved demo account.
    # The only post-authentication request made here is a symbol list.
    async with DemoBroker(cfg, None).session(grant) as wire:
        response = await wire.request(p.ProtoOASymbolsListReq(ctidTraderAccountId=wire.account,
                                      includeArchivedSymbols=False), p.ProtoOASymbolsListRes)
    return tuple(sorted(((s.symbolName, s.description, bool(s.enabled))
                         for s in response.symbol if s.symbolName),
                        key=lambda row: row[0].casefold()))


def instrument_status(name, enabled, pilot_symbol):
    if not enabled:
        return "Unavailable from broker"
    if name == pilot_symbol:
        return "Demo pilot · order checks still required"
    if name not in ARIA_PROFILES:
        return "Discovery only · risk and ARIA checks not verified"
    return "Discovery only · outside this demo pilot"


def install_pilot_panels(app, user, cfg, store):
    if not cfg.pilot_account or cfg.mock:
        return
    cached = None
    lock = asyncio.Lock()

    def owner(req):
        identity = user(req)
        return (req.client and req.client.host == "127.0.0.1" and
                req.headers.get("host") == "localhost:8443" and
                identity and identity.get("id") == cfg.pilot_user)

    def page(body, code=200):
        return HTMLResponse(view_html(body), status_code=code, headers=FORM_HEADERS)

    @app.get(CATALOG, include_in_schema=False)
    async def catalog(req: Request):
        if not owner(req):
            return HTMLResponse("Not found", status_code=404, headers=HEADERS)
        account = str(cfg.pilot_account)
        query = req.query_params.get("q", "").strip()[:80]
        lead = '<span class="pill">DEMO ONLY · READ-ONLY</span><h1>Deriv instruments</h1>'
        back = f'<p><a href="{PAGE}">Broker connection</a></p>'
        if store.view(cfg.pilot_user)["selected"] != account:
            return page(lead + "<p>Link the approved demo account first.</p>" + back, 409)
        nonlocal cached
        async with lock:
            grant = store.selection_grant(cfg.pilot_user, account)
            if not grant:
                return page(lead + "<p>Demo authorization is unavailable.</p>" + back, 409)
            binding, token = grant
            try:
                if cached is None or cached[0] != binding or monotonic() >= cached[1]:
                    entries = await fetch_catalog(cfg, token)
                    cached = (binding, monotonic() + 20, entries)
                else:
                    entries = cached[2]
                current = store.selection_grant(cfg.pilot_user, account)
                if not current or current[0] != binding:
                    cached = None
                    return page(lead + "<p>Demo authorization changed. Reload after reconnecting.</p>" + back, 409)
            except Exception:
                return page(lead + "<p>The broker catalog could not be verified.</p>" + back, 503)
        matches = [row for row in entries if query.casefold() in " ".join(row[:2]).casefold()]
        cards = "".join(
            f"<li><strong>{escape(name)}</strong> · {escape(description)}<br>"
            f"{instrument_status(name, enabled, cfg.pilot_symbol)}</li>"
            for name, description, enabled in matches)
        return page(lead + '<p>Loaded from this account. This page cannot send orders.</p>'
                    f'<form method="get" action="{CATALOG}"><label>Search instruments '
                    f'<input name="q" value="{escape(query, quote=True)}"></label>'
                    '<button>Search</button></form>'
                    f'<p>{len(matches)} of {len(entries)} instruments</p>'
                    + (f"<ul>{cards}</ul>" if matches else "<p>No instruments match.</p>") + back)

    @app.get(LIVE_PREVIEW, include_in_schema=False)
    async def live_preview(req: Request):
        if not owner(req):
            return HTMLResponse("Not found", status_code=404, headers=HEADERS)
        return page('<span class="pill">OWNER REVIEW · LIVE DISABLED</span>'
                    '<h1>Live controls preview</h1>'
                    '<p>This is a mockup. It cannot connect to a real account or change settings.</p>'
                    '<section><h2>Trading mode</h2><p><strong>Demo</strong> is the default. '
                    'Live stays hidden until the owner explicitly chooses it.</p></section>'
                    '<section><h2>First-use risk acknowledgement</h2>'
                    '<label><input type="checkbox" disabled> I understand live orders use real funds '
                    'and a standard stop loss is not a guarantee of the exit price.</label></section>'
                    '<section><h2>Order controls</h2><p>Global kill switch · Blocks all new live orders</p>'
                    '<p>My live trading · Paused independently of other accounts</p>'
                    '<p>Existing positions are not closed automatically by either control.</p>'
                    '<button disabled>Pause my live trading</button> '
                    '<button disabled>Block all new live orders</button></section>'
                    '<section><h2>Release gates</h2><ol><li>Verify a protected demo fill with Deriv.</li>'
                    '<li>Verify the server-side risk limits, pause and kill switch, then get merge approval.</li>'
                    '<li>Owner reviews and personally submits the first minimum-size live test.</li></ol></section>'
                    f'<a href="{PAGE}">Broker connection</a>')
