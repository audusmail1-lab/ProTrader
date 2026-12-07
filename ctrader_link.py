"""cTrader account linking and opt-in isolated demo pilot. No live endpoint."""
import asyncio
import hashlib
import html
import json
import re
import secrets
import sqlite3
import ssl
import struct
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import requests
from cryptography.fernet import Fernet
from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

PAGE = "/broker-connections/ctrader"
API = "/api/brokers/ctrader"
CALLBACK = API + "/oauth/callback"
ATTEMPT_COOKIE = "pt_ctrader_attempt"
LIVE_PAGE = PAGE + "/live"
LIVE_API = API + "/live"
LIVE_CALLBACK = LIVE_API + "/oauth/callback"
LIVE_HOST = "live.ctraderapi.com"
TRADE_PAGE = PAGE + "/live-trading"
TRADE_API = API + "/live-trading"
TRADE_CALLBACK = TRADE_API + "/oauth/callback"


def broker_routes(cfg):
    if cfg.multi_user_demo_link:
        api = API + "/demo-connect"
        return PAGE + "/demo-connect", api, api + "/oauth/callback", ATTEMPT_COOKIE + "_demo_connect"
    if cfg.live_execution:
        return TRADE_PAGE, TRADE_API, TRADE_CALLBACK, ATTEMPT_COOKIE+"_trade"
    if cfg.live_view:
        return LIVE_PAGE, LIVE_API, LIVE_CALLBACK, ATTEMPT_COOKIE+"_live"
    return PAGE, API, CALLBACK, ATTEMPT_COOKIE
DEMO_HOST = "demo.ctraderapi.com"
PROD_HOST = "app.protraderacademy.company"
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
           "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
           "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}

FORM_HEADERS = {**HEADERS, "Referrer-Policy": "same-origin"}

def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def redirect(url):
    return RedirectResponse(url, status_code=303, headers=HEADERS)


@dataclass(frozen=True)
class Config:
    origin: str
    path: str
    key: bytes = field(repr=False)
    mock: bool
    client_id: str = ""
    client_secret: str = field(default="", repr=False)
    pilot_account: int = 0
    pilot_user: str = ""
    pilot_symbol: str = ""
    risk_ceiling: Decimal = Decimal("1")
    fee_reserve: Decimal = Decimal("0")
    news_week: bool = True
    btc_demo_once_until: int = 0  # local operator only; never read from deployment env
    btc_fill_smoke: bool = False
    btc_once_authorization: str = ""  # isolated local launcher only

    multi_user_demo_link: bool = False
    production: bool = False
    live_view: bool = False
    live_execution: bool = False
    chart_limit: bool = False
    chart_review_only: bool = False
    production_demo_market: bool = False
    hosted_preview: bool = False
    hosted_smoke_until: int = 0
    hosted_smoke_approval: str = ""
    hosted_chart_until: int = 0
    hosted_chart_approval: str = ""
    hosted_chart_ticket: tuple = ()
    hosted_chart_market: bool = False
    hosted_chart_entry_cap: int = 0

    @classmethod
    def read(cls, env, *, allow_hosted_preview=False):
        mode = env.get("CTRADER_LINK_MODE", "off")
        if mode == "off":
            return None
        hosted = mode == "hosted-demo-preview"
        if hosted and not allow_hosted_preview:
            raise ValueError("Hosted demo is separate from the production app")
        if mode not in {"mock", "spotware-demo", "hosted-demo-preview"}:
            raise ValueError("Invalid cTrader link mode")
        uri = urlsplit(env["CTRADER_REDIRECT_URI"])
        if (uri.path != CALLBACK or uri.query or uri.fragment or uri.username or
                uri.password or not uri.hostname or uri.hostname == PROD_HOST):
            raise ValueError("Only the isolated cTrader callback is allowed")
        if mode == "mock":
            if uri.hostname not in {"localhost", "127.0.0.1", "::1"} or uri.scheme not in {"http", "https"}:
                raise ValueError("Mock linking is loopback-only")
        elif uri.scheme != "https" or env.get("CTRADER_CALLBACK_LOGS_REDACTED") != "1":
            raise ValueError("Real demo linking needs HTTPS and a reviewed no-query-log deployment")
        if hosted and (not re.fullmatch(r"protrader-ctrader-demo(?:-[a-z0-9]+)?\.onrender\.com", uri.netloc)
                       or env.get("CTRADER_DEMO_ORDERS") != "1"
                       or env.get("CTRADER_DEMO_SYMBOL") != "BTCUSD"):
            raise ValueError("Hosted preview needs its dedicated Render origin and restricted BTCUSD configuration")
        origin = f"{uri.scheme}://{uri.netloc}"
        pilot = {}
        if env.get("CTRADER_DEMO_ORDERS") == "1":
            from ctrader_demo_risk import ARIA_PROFILES, number
            if not hosted and (mode != "spotware-demo" or uri.hostname not in {"localhost","127.0.0.1","::1"}
                    or env.get("PROTRADER_LOCAL_PREVIEW") != "1"):
                raise ValueError("Order pilot is restricted to an isolated loopback preview")
            pilot = dict(pilot_account=int(env["CTRADER_DEMO_ACCOUNT_ID"]),
                         pilot_user=env["CTRADER_DEMO_USER_ID"].strip(),
                         pilot_symbol=env["CTRADER_DEMO_SYMBOL"],
                         risk_ceiling=number(env.get("CTRADER_DEMO_RISK_PCT","0.5")),
                         fee_reserve=number(env["CTRADER_DEMO_FEE_RESERVE_USD"]),
                         news_week=env.get("CTRADER_DEMO_NEWS_WEEK")!="clear")
            if (not 0<pilot["pilot_account"]<2**63 or not pilot["pilot_user"] or
                    pilot["pilot_symbol"] not in ARIA_PROFILES or pilot["risk_ceiling"]>(Decimal("0.5") if hosted else 1)):
                raise ValueError("Invalid demo pilot scope")
        return cls(origin, env["CTRADER_LINK_DB_PATH"], env["CTRADER_TOKEN_KEY"].encode(),
                   mode == "mock", env["CTRADER_CLIENT_ID"] if mode != "mock" else "",
                   env["CTRADER_CLIENT_SECRET"] if mode != "mock" else "", hosted_preview=hosted, **pilot)


class Store:
    def __init__(self, cfg):
        self.path, self.crypto = Path(cfg.path), Fernet(cfg.key)
        with self.db() as db:
            db.executescript("""
              CREATE TABLE IF NOT EXISTS attempts (
                id TEXT PRIMARY KEY, uid TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
                nonce TEXT NOT NULL, expires INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0
              );
              CREATE TABLE IF NOT EXISTS grants (
                uid TEXT PRIMARY KEY, encrypted BLOB NOT NULL, accounts TEXT NOT NULL,
                selected TEXT, expires INTEGER NOT NULL
              );
            """)

    @contextmanager
    def db(self):
        cn = sqlite3.connect(self.path, timeout=5)
        cn.row_factory = sqlite3.Row
        try:
            with cn:
                yield cn
        finally:
            cn.close()

    def start(self, uid, session, state, nonce):
        with self.db() as db:
            db.execute("DELETE FROM attempts WHERE uid=? OR expires<=?", (uid, time.time()))
            db.execute("INSERT INTO attempts(id,uid,session,nonce,expires) VALUES(?,?,?,?,?)",
                       (digest(state), uid, session, digest(nonce), int(time.time()) + 300))

    def claim(self, uid, session, state, nonce):
        with self.db() as db:
            return db.execute("""UPDATE attempts SET claimed=1 WHERE id=? AND uid=?
                AND session=? AND nonce=? AND claimed=0 AND expires>?""",
                (digest(state), uid, session, digest(nonce), time.time())).rowcount == 1

    def finish(self, uid, state, tokens, accounts):
        encrypted = self.crypto.encrypt(json.dumps(tokens, separators=(",", ":")).encode())
        with self.db() as db:
            # A disconnect or a newer attempt invalidates an in-flight exchange.
            if db.execute("DELETE FROM attempts WHERE id=? AND uid=? AND claimed=1 AND expires>?",
                          (digest(state), uid, time.time())).rowcount != 1:
                return False
            db.execute("""INSERT INTO grants VALUES(?,?,?,NULL,?) ON CONFLICT(uid)
                DO UPDATE SET encrypted=excluded.encrypted, accounts=excluded.accounts,
                selected=NULL, expires=excluded.expires""",
                (uid, encrypted, json.dumps(accounts), tokens["expires_at"]))
        return True

    def clear_attempt(self, uid, state):
        with self.db() as db:
            db.execute("DELETE FROM attempts WHERE id=? AND uid=?", (digest(state), uid))

    def view(self, uid):
        with self.db() as db:
            row = db.execute("SELECT accounts,selected,expires FROM grants WHERE uid=?", (uid,)).fetchone()
        if not row:
            return {"connected": False, "expired": False, "accounts": [], "selected": None}
        expired = row["expires"] <= time.time()
        return {"connected": not expired, "expired": expired,
                "accounts": [] if expired else json.loads(row["accounts"]),
                "selected": None if expired else row["selected"]}

    def selection_grant(self, uid, account):
        with self.db() as db:
            row = db.execute("SELECT accounts,encrypted FROM grants WHERE uid=? AND expires>?",
                             (uid, time.time())).fetchone()
        if not row or not any(a["id"] == account for a in json.loads(row["accounts"])):
            return None
        encrypted = row["encrypted"]
        return encrypted, json.loads(self.crypto.decrypt(encrypted))["access"]

    def select(self, uid, account, encrypted):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT accounts FROM grants WHERE uid=? AND expires>?", (uid, time.time())).fetchone()
            if not row or not any(a["id"] == account for a in json.loads(row["accounts"])):
                return False
            return db.execute("UPDATE grants SET selected=? WHERE uid=? AND encrypted=?", (account, uid, encrypted)).rowcount == 1

    def disconnect(self, uid):
        with self.db() as db:
            db.execute("DELETE FROM attempts WHERE uid=?", (uid,))
            db.execute("DELETE FROM grants WHERE uid=?", (uid,))


class Spotware:
    def __init__(self, cfg):
        self.cfg = cfg

    def start_url(self, state):
        c = self.cfg
        return "https://id.ctrader.com/my/settings/openapi/grantingaccess/?" + urlencode({
            "client_id": c.client_id, "redirect_uri": c.origin + broker_routes(c)[2],
            "scope": "trading" if c.pilot_account else "accounts", "state": state, "product": "web"})

    def exchange(self, code):
        c = self.cfg
        with requests.get("https://openapi.ctrader.com/apps/token", params={
            "grant_type": "authorization_code", "code": code, "client_id": c.client_id,
            "client_secret": c.client_secret, "redirect_uri": c.origin + broker_routes(c)[2],
        }, timeout=(4, 6), allow_redirects=False) as result:
            if result.status_code != 200:
                raise ValueError("Token exchange failed")
            data = result.json()
        access, refresh = data.get("accessToken"), data.get("refreshToken")
        duration = int(data.get("expiresIn", 0))
        if not isinstance(access, str) or not access or not isinstance(refresh, str) or not refresh or duration <= 0:
            raise ValueError("Invalid token response")
        return {"access": access, "refresh": refresh, "expires_at": int(time.time()) + duration}

    async def _session(self, access, account=None):
        from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoHeartbeatEvent, ProtoMessage
        from ctrader_proto.OpenApiMessages_pb2 import (
            ProtoOAAccountAuthReq, ProtoOAAccountAuthRes, ProtoOAApplicationAuthReq,
            ProtoOAApplicationAuthRes, ProtoOAGetAccountListByAccessTokenReq,
            ProtoOAGetAccountListByAccessTokenRes,
        )
        ctx = ssl.create_default_context(cafile=requests.certs.where())
        c = self.cfg
        async with asyncio.timeout(9):  # Short, bounded Phase 2 discovery, not an execution connection.
            reader, writer = await asyncio.open_connection(LIVE_HOST if c.live_view or c.live_execution else DEMO_HOST, 5035, ssl=ctx)
            async def request(msg, response):
                ident = secrets.token_hex(10)
                wire = ProtoMessage(payloadType=msg.payloadType, payload=msg.SerializeToString(),
                                    clientMsgId=ident).SerializeToString()
                writer.write(struct.pack(">I", len(wire)) + wire)
                await writer.drain()
                for _ in range(10):
                    size = struct.unpack(">I", await reader.readexactly(4))[0]
                    if not 0 < size <= 2_000_000:
                        raise ValueError("Invalid broker frame")
                    frame = ProtoMessage.FromString(await reader.readexactly(size))
                    if frame.payloadType == ProtoHeartbeatEvent().payloadType:
                        continue
                    if frame.clientMsgId != ident or frame.payloadType != response().payloadType:
                        raise ValueError("Unmatched broker reply")
                    data = response.FromString(frame.payload)
                    if not data.IsInitialized():
                        raise ValueError("Incomplete broker reply")
                    return data
                raise ValueError("Broker response not received")
            try:
                await request(ProtoOAApplicationAuthReq(clientId=c.client_id, clientSecret=c.client_secret),
                              ProtoOAApplicationAuthRes)
                result = await request(ProtoOAGetAccountListByAccessTokenReq(accessToken=access),
                                       ProtoOAGetAccountListByAccessTokenRes)
                from ctrader_proto.OpenApiModelMessages_pb2 import SCOPE_VIEW, SCOPE_TRADE
                expected = SCOPE_TRADE if c.pilot_account else SCOPE_VIEW
                if not result.HasField("permissionScope") or result.permissionScope != expected:
                    raise ValueError("Unexpected broker permission")
                if c.pilot_account:
                    candidates=list(result.ctidTraderAccount)
                    if (len(candidates)!=1 or not candidates[0].HasField("isLive")
                            or bool(candidates[0].isLive)!=c.live_execution
                            or candidates[0].ctidTraderAccountId!=c.pilot_account):
                        raise ValueError("Only the approved account and environment can be authorized")
                candidates = [a for a in result.ctidTraderAccount if a.HasField("isLive") and
                              bool(a.isLive) == (c.live_view or c.live_execution)]
                if c.live_view and len(candidates)!=len(result.ctidTraderAccount):
                    raise ValueError("Select only live accounts for the live read-only connection")
                if account is not None:
                    if not any(str(a.ctidTraderAccountId) == account for a in candidates):
                        raise ValueError("Requested account is not authorized")
                    reply = await request(ProtoOAAccountAuthReq(
                        ctidTraderAccountId=int(account), accessToken=access), ProtoOAAccountAuthRes)
                    if str(reply.ctidTraderAccountId) != account:
                        raise ValueError("Broker account mismatch")
                    return
                # Account authentication occurs only after selection.
                return [{"id": str(a.ctidTraderAccountId),
                         "name": a.brokerTitleShort[:80] or ("cTrader live" if c.live_view or c.live_execution else "cTrader demo"),
                         "display": str(a.traderLogin or a.ctidTraderAccountId)[-4:]}
                        for a in candidates][:100]
            finally:
                writer.close()

    async def discover(self, access):
        return await self._session(access)

    async def authenticate_demo(self, access, account):
        await self._session(access, account)


class Mock(Spotware):
    def start_url(self, state):
        return API + "/mock/consent?" + urlencode({"state": state})

    def exchange(self, code):
        if code != "mock-demo-only":
            raise ValueError("Invalid mock code")
        return {"access": "mock-access", "refresh": "mock-refresh", "expires_at": int(time.time()) + 600}

    async def discover(self, access):
        return [{"id": "101", "name": "Demo account A", "display": "0101"},
                {"id": "202", "name": "Demo account B", "display": "0202"}]

    async def authenticate_demo(self, access, account):
        if access != "mock-access" or account not in {"101", "202"}:
            raise ValueError("Invalid mock account")


def install(app, user_from_request, cfg, *, allow_send=None, hosted_once_until=0, automatic_confirmation=False, verify_predecessor_close=False):
    if cfg is None:
        return
    if cfg.multi_user_demo_link and (
            not cfg.production or cfg.origin != "https://" + PROD_HOST or
            cfg.mock or cfg.live_execution or cfg.live_view or cfg.pilot_account or cfg.pilot_user or
            cfg.chart_limit or cfg.hosted_preview or cfg.production_demo_market or
            allow_send is not None or automatic_confirmation or hosted_once_until):
        raise ValueError("Multi-user demo connection is view-only")
    if cfg.production_demo_market and (not cfg.production or cfg.live_execution or cfg.live_view
            or cfg.hosted_preview or cfg.mock or cfg.chart_limit or cfg.pilot_symbol!="BTCUSD"
            or allow_send is None or cfg.btc_fill_smoke or cfg.hosted_chart_approval):
        raise ValueError("Chart market is an isolated production demo mode")
    if cfg.hosted_chart_approval and (not cfg.hosted_preview or cfg.production or cfg.live_execution
            or cfg.chart_review_only or not cfg.chart_limit or cfg.pilot_symbol!="BTCUSD"
            or cfg.hosted_chart_until!=hosted_once_until or not cfg.news_week or not cfg.hosted_chart_ticket
            or cfg.hosted_smoke_until or cfg.btc_demo_once_until or cfg.btc_fill_smoke
            or not re.fullmatch(r"Sentinel_[0-9a-f]{32}", cfg.hosted_chart_approval)):
        raise ValueError("Chart test requires its separate protected demo approval")
    if cfg.chart_review_only and (not cfg.hosted_preview or cfg.production or cfg.live_execution
            or not cfg.chart_limit or hosted_once_until or cfg.hosted_smoke_until or cfg.btc_demo_once_until
            or cfg.btc_fill_smoke):
        raise ValueError("Read-only chart rehearsal is hosted demo only")
    if cfg.live_execution and (not cfg.production or cfg.origin != "https://"+PROD_HOST or not cfg.pilot_account
            or not cfg.pilot_user or cfg.pilot_symbol!="BTCUSD" or cfg.risk_ceiling>Decimal("0.5")
            or cfg.live_view or cfg.mock or cfg.hosted_preview or allow_send is None
            or cfg.btc_fill_smoke or cfg.btc_demo_once_until or cfg.btc_once_authorization
            or cfg.hosted_smoke_until or cfg.hosted_smoke_approval):
        raise ValueError("Live execution requires an isolated production owner configuration")
    if cfg.live_view and (not cfg.production or cfg.pilot_account or cfg.mock or
                          allow_send is not None or cfg.btc_fill_smoke or cfg.hosted_smoke_until):
        raise ValueError("Live accounts can only be linked in the read-only production scope")
    if hosted_once_until and (not cfg.hosted_preview or not 0 < hosted_once_until <= time.time()+7200):
        raise ValueError("Hosted send deadline is only for the temporary independent preview")
    if cfg.hosted_preview and (allow_send is None or cfg.btc_demo_once_until or cfg.btc_fill_smoke
                               or cfg.btc_once_authorization):
        raise ValueError("Hosted pilot requires an independent send gate and no local overrides")
    if cfg.hosted_smoke_until or cfg.hosted_smoke_approval:
        if (not cfg.hosted_preview or cfg.hosted_smoke_until != hosted_once_until
                or not 0 < hosted_once_until or not re.fullmatch(r"Sentinel_[0-9a-f]{32}", cfg.hosted_smoke_approval)):
            raise ValueError("Hosted strategy exception requires a matching bounded demo approval")
    store = Store(cfg)
    provider = Mock(cfg) if cfg.mock else Spotware(cfg)
    page_path, api, callback_path, attempt_cookie = broker_routes(cfg)
    mode_label = ("LIVE TRADING · REAL MONEY" if cfg.live_execution else
                  "LIVE ACCOUNT · VIEW ONLY" if cfg.live_view else "DEMO ONLY")
    account_label = "live" if cfg.live_execution or cfg.live_view else "demo"

    def identity(req):
        u = user_from_request(req)
        session = req.cookies.get("pt_session", "")
        if not u or not session:
            raise HTTPException(401, "Sign in to PROTrader first", headers=HEADERS)
        if req.headers.get("host", "").lower() != urlsplit(cfg.origin).netloc.lower():
            raise HTTPException(403, "Unexpected host", headers=HEADERS)
        uid = str(u["id"])
        if cfg.production and not cfg.multi_user_demo_link and (uid != cfg.pilot_user or u.get("role") != "teacher"):
            raise HTTPException(404, headers=HEADERS)
        if cfg.pilot_account and (uid!=cfg.pilot_user or (not (cfg.hosted_preview or cfg.production) and (
                not req.client or req.client.host not in {"127.0.0.1","::1"}))):
            raise HTTPException(404, headers=HEADERS)
        return uid, digest(session)

    def mutate(req):
        uid, session = identity(req)
        if req.headers.get("origin") != cfg.origin:
            raise HTTPException(403, "Unexpected origin", headers=HEADERS)
        return uid, session

    @app.get(page_path, include_in_schema=False)
    def page(req: Request):
        uid, _ = identity(req)
        data = store.view(uid)
        status = req.query_params.get("status")
        notice = {"connected": f"{account_label.title()} account list received.", "retry": "Connection could not be verified. Start again.",
                  "disconnected": "Local access removed. You can also revoke consent in cTrader ID."}.get(status, "")
        if data["expired"]:
            notice = "Authorization expired. Reconnect to continue."
        options = "".join('<button name="account" value="' + html.escape(a["id"], quote=True) + '">' +
                          html.escape(a["name"]) + " · •" + html.escape(a["display"]) +
                          (" · Linked" if data["selected"] == a["id"] else "") + "</button>"
                          for a in data["accounts"])
        form = (f'<form method="post" action="{api}/select">{options}</form>' if options else
                (f'<p>No eligible {account_label} accounts were returned.</p>' if data["connected"] else ''))
        return HTMLResponse(view_html(
            f'<span class="pill">{"MOCK PREVIEW" if cfg.mock else mode_label}</span>' +
            ('<h1>Connect live cTrader</h1>' if account_label=='live' else '<h1>Connect cTrader</h1>') +
            ('<p>Only your approved live account can trade. You confirm every real-money order.</p>'
             if cfg.live_execution else '<p>Only the approved demo account can trade. Do not grant access to any live account.</p>'
             if cfg.pilot_account else
             '<p>Link your live account with view-only permission. No real orders can be sent.</p>'
             if cfg.live_view else '<p>Link your own cTrader demo account. Order sending is not available in this preview.</p>'
             if cfg.multi_user_demo_link else '<p>Link a demo account in your own name. This preview cannot send orders.</p>') +
            f'<p role="status">{html.escape(notice)}</p><form method="post" action="{api}/connect">'
            f'<button>{("Reconnect" if data["connected"] else f"Connect {account_label} account")}</button></form>'
            f'{form}<form method="post" action="{api}/disconnect"><button class="quiet">Disconnect</button></form>' +
            (f'<a href="{TRADE_PAGE}/orders">Review a live order</a><p></p>' if cfg.live_execution else
             '<a href="/broker-connections/ctrader/demo-orders">Review a demo order</a><p></p>'
             if cfg.pilot_account else '') + '<a href="/">Back to PROTrader</a>'), headers=FORM_HEADERS)

    @app.post(api + "/connect", include_in_schema=False)
    def connect(req: Request):
        uid, session = mutate(req)
        state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        store.start(uid, session, state, nonce)
        dest = provider.start_url(state)
        if cfg.mock:
            res = redirect(dest)
        else:
            u=urlsplit(dest)
            q=parse_qs(u.query)
            if (u.scheme!="https" or u.netloc!="id.ctrader.com" or u.fragment
                    or u.path!="/my/settings/openapi/grantingaccess/"
                    or q.get("redirect_uri")!=[cfg.origin+callback_path]
                    or q.get("scope")!=["trading" if cfg.pilot_account else "accounts"]):
                raise HTTPException(502, "Unexpected authorization destination", headers=HEADERS)
            label=(mode_label+" · TRADING REQUEST" if cfg.pilot_account else mode_label+" · VIEW ACCESS")
            res=HTMLResponse(view_html(f'<span class="pill">{label}</span><h1>Continue to cTrader</h1>' +
                   ('<p>Select only your approved live account. Trading access is requested.</p>' if cfg.live_execution else
                    '<p>Select only the live account you want to link. This is a view-only request.</p>' if cfg.live_view else
                    '<p>Select only your authorized demo account in cTrader. Do not choose any live account.</p>') +
                   f'<a class="action" rel="noreferrer" href="{html.escape(dest,quote=True)}">Open cTrader consent</a>'),
                    headers=HEADERS)
        res.set_cookie(attempt_cookie, nonce, max_age=300, path=callback_path, httponly=True,
                       secure=cfg.origin.startswith("https://"), samesite="lax")
        return res

    @app.get(callback_path, include_in_schema=False)
    async def callback(req: Request):
        uid, session = identity(req)
        state, code = req.query_params.getlist("state"), req.query_params.getlist("code")
        nonce = req.cookies.get(attempt_cookie, "")
        if (len(state) != 1 or len(code) != 1 or not 1 <= len(code[0]) <= 1024 or
                not 40 <= len(state[0]) <= 64 or not 40 <= len(nonce) <= 64):
            return redirect(page_path + "?status=retry")
        if not store.claim(uid, session, state[0], nonce):
            return redirect(page_path + "?status=retry")
        ok = False
        try:
            tokens = await asyncio.to_thread(provider.exchange, code[0])
            accounts = await provider.discover(tokens["access"])
            ok = store.finish(uid, state[0], tokens, accounts)
        except Exception:
            # Never log request query strings, provider responses, codes, or credentials.
            store.clear_attempt(uid, state[0])
        res = redirect(page_path + ("?status=connected" if ok else "?status=retry"))
        res.delete_cookie(attempt_cookie, path=callback_path)
        return res

    @app.get(api + "/status", include_in_schema=False)
    def status(req: Request):
        uid, _ = identity(req)
        return JSONResponse(store.view(uid), headers=HEADERS)

    @app.post(api + "/select", include_in_schema=False)
    async def select(req: Request):
        uid, _ = mutate(req)
        if req.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded":
            raise HTTPException(415, "Expected a form", headers=HEADERS)
        from urllib.parse import parse_qs
        body = bytearray()
        async for part in req.stream():
            if len(body) + len(part) > 512:
                raise HTTPException(413, "Form too large", headers=HEADERS)
            body.extend(part)
        try:
            value = parse_qs(body.decode(), max_num_fields=4).get("account", [])
        except ValueError:
            value = []
        grant = store.selection_grant(uid, value[0]) if len(value) == 1 else None
        if not grant:
            raise HTTPException(403, "Account is not available to this user", headers=HEADERS)
        encrypted, access = grant
        try:
            await provider.authenticate_demo(access, value[0])
        except Exception:
            return redirect(page_path + "?status=retry")
        return (redirect(page_path) if store.select(uid, value[0], encrypted)
                else redirect(page_path + "?status=retry"))

    @app.post(api + "/disconnect", include_in_schema=False)
    def disconnect(req: Request):
        uid, _ = mutate(req)
        store.disconnect(uid)
        res = redirect(page_path + "?status=disconnected")
        res.delete_cookie(attempt_cookie, path=callback_path)
        return res

    if cfg.pilot_account:
        from ctrader_demo_orders import install_orders
        install_orders(app,cfg,store,identity,mutate,view_html,HEADERS,allow_send=allow_send,
                       hosted_once_until=hosted_once_until,automatic_confirmation=automatic_confirmation,
                       verify_predecessor_close=verify_predecessor_close)

    if cfg.mock:
        @app.get(api + "/mock/consent", include_in_schema=False)
        def mock_page(req: Request):
            identity(req)
            state = req.query_params.get("state", "")
            url = callback_path + "?" + urlencode({"state": state, "code": "mock-demo-only"})
            return HTMLResponse(view_html('<span class="pill">SIMULATED CONSENT</span>'
                '<h1>Authorize demo account access</h1><p>No cTrader account or credentials are used.</p>'
                '<a class="action" href="' + html.escape(url, quote=True) + '">Allow demo access</a>'),
                headers=HEADERS)


def view_html(content):
    return """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>cTrader · PROTrader Nexus</title>
<style>:root{color-scheme:dark}body{margin:0;background:#0d1714;color:#f1f7f3;font:16px system-ui,sans-serif}
main{max-width:540px;margin:8vh auto;padding:32px;border:1px solid #234238;border-radius:20px;background:#12211c}
h1{font-size:clamp(32px,6vw,48px);letter-spacing:-.04em;margin:16px 0}p{color:#b6cdc2;line-height:1.55}
.pill{font-size:11px;letter-spacing:.12em;color:#a7f3cd;font-weight:700}
button,.action{font:inherit;font-weight:650;background:#8ff0be;color:#0d2116;padding:12px 16px;border:0;border-radius:10px;cursor:pointer;display:inline-block;margin:5px 8px 10px 0}
.quiet{background:#253a32;color:#f1f7f3}a{color:#9ceac3}a:focus-visible,button:focus-visible{outline:3px solid #fff;outline-offset:3px}
@media(max-width:620px){main{margin:16px;padding:24px}}</style><main><small>PROTRADER NEXUS</small><hr>""" + content + "</main></html>"
