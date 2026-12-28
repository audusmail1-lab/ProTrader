"""Each signed-in user trades their own cTrader account from the PROTrader workspace.

PROTrader holds no money and fills nothing. The user's broker keeps the money,
fills the orders and owns the positions; PROTrader is where the user builds a
trade, checks it, sends it with their own tap, and watches and manages it.

Rules this module keeps (see .claude/skills/live-orders/SKILL.md):
- Off unless CTRADER_TRADE=1 and every credential is present.
- Demo accounts for everyone. One exception, off unless configured: the owner
  (CTRADER_TRADE_LIVE_OWNER, an Academy instructor account) may also link and
  trade his own live account. Every live action re-checks the owner, cTrader's
  own live flag and the live host, and a live send needs an explicit
  real-money confirmation. Nobody else ever sees a live account.
- Every order needs a stop. The server sizes it so the loss at the stop is at
  most 1% of equity, keeps all open risk at or under 2%, and stops new orders
  after a 3% daily loss or three losing trades in the UTC day.
- A review is used once. A send is never repeated: a lost broker answer is
  reported as "checking", then looked up in the broker's own records.
- Each user sees and touches only their own linked account.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import re
import secrets
import sqlite3
import ssl
import struct
import time
import weakref
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_EVEN, InvalidOperation
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit

import requests
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse

import risk_policy

D = Decimal
API = "/api/brokers/ctrader/trade"
CALLBACK = API + "/oauth/callback"
PROD_HOST = "app.protraderacademy.company"
DEMO_HOST = "demo.ctraderapi.com"
LIVE_HOST = "live.ctraderapi.com"
ATTEMPT_COOKIE = "pt_ctrader_trade_attempt"
RETURN_PATHS = ("/mobile", "/", "/app", "/apex/", "/apex/follow")

MAX_RISK_PCT = D("1")        # per trade, % of equity
OPEN_RISK_PCT = D("2")       # every open position and working order together
DAILY_LOSS_PCT = D("3")      # from start-of-day equity (UTC)
MAX_LOSSES = 3               # losing trades closed in the UTC day
SIZE_RESERVE = D("0.95")     # size to 95% of the budget: fees and stop slippage
REVIEW_TTL = 60              # seconds a reviewed order may be sent
TICKS = D(100000)            # cTrader prices on the wire are 1/100000 of a unit
COMMENT = "PROTrader"         # shown in cTrader's Comment column
CID = re.compile(r"pt[0-9a-f]{24}\Z")   # our label and clientOrderId
ACTION_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{8,96}\Z")
ACTION_DEDUP_TTL = 600        # seconds a clientActionId is remembered
_VALID_TFS = {"1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"}


def _clean_tf(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    return s if s in _VALID_TFS else ""
_active_stores: "weakref.WeakSet[Store]" = weakref.WeakSet()
_prop_hooks: dict[str, Any] = {"gate": None, "on_execution": None, "on_state": None}


def register_prop_hooks(gate=None, on_execution=None, on_state=None, app=None) -> None:
    """Register optional Prop Mode pre-trade gate, execution, and state sync callbacks."""
    hooks = {"gate": gate, "on_execution": on_execution, "on_state": on_state}
    if app is not None:
        app.state.prop_hooks = hooks
    else:
        _prop_hooks.update(hooks)


def _get_prop_hooks(app=None) -> dict[str, Any]:
    if app is not None and hasattr(getattr(app, "state", None), "prop_hooks"):
        return app.state.prop_hooks
    return _prop_hooks

_day_hooks: dict[str, Any] = {"gate": None, "note": None}


def register_day_hooks(gate=None, note=None, app=None) -> None:
    """The trader's own limits (trading_day.py), asked before a ticket order. Never asked by /quick."""
    hooks = {"gate": gate, "note": note}
    if app is not None:
        app.state.day_hooks = hooks
    else:
        _day_hooks.update(hooks)


def _get_day_hooks(app=None) -> dict[str, Any]:
    if app is not None and hasattr(getattr(app, "state", None), "day_hooks"):
        return app.state.day_hooks
    return _day_hooks


NO_STORE = {"Cache-Control": "private, no-store", "Vary": "Cookie",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin"}


class Blocked(ValueError):
    """A refusal the user may read. Never carries a token, key or raw broker text."""


class Reconnect(Blocked):
    """The cTrader grant is gone or expired: the user must connect again."""


def digest(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def utc_day_start_ms(ms: int | None = None) -> int:
    t = datetime.fromtimestamp((ms or now_ms()) / 1000, timezone.utc)
    return int(datetime(t.year, t.month, t.day, tzinfo=timezone.utc).timestamp() * 1000)


def money(raw, digits) -> Decimal:
    if digits is None or not 0 <= int(digits) <= 10:
        raise Blocked("cTrader did not say how its money amounts are scaled.")
    return D(int(raw)).scaleb(-int(digits))


def price(raw) -> Decimal:
    value = D(str(raw))
    if not value.is_finite() or value <= 0:
        raise Blocked("cTrader sent a price that could not be read.")
    return value


def number(raw, what: str) -> Decimal:
    if isinstance(raw, bool) or raw is None or raw == "":
        raise Blocked(f"Enter the {what}.")
    try:
        value = D(str(raw).strip())
    except InvalidOperation:
        raise Blocked(f"The {what} is not a number.") from None
    if not value.is_finite() or value <= 0 or value > D("1e9"):
        raise Blocked(f"The {what} must be a positive number.")
    return value


# ── Configuration ──────────────────────────────────────────────────────────
@dataclass(frozen=True)
class Config:
    origin: str
    data: Path
    key: bytes = field(repr=False)
    client_id: str = field(repr=False)
    client_secret: str = field(repr=False)
    broker_host: str = DEMO_HOST
    broker_port: int = 5035
    tls: bool = True
    live_owner: str = ""             # owner's Academy email or account id; empty = no live accounts
    live_host: str = LIVE_HOST
    live_port: int = 5035
    live_tls: bool = True

    @classmethod
    def read(cls, env, data=Path("/var/data"), *, require_mount=True):
        if env.get("CTRADER_TRADE") != "1":
            return None
        missing = [k for k in ("CTRADER_TRADE_CLIENT_ID", "CTRADER_TRADE_CLIENT_SECRET", "CTRADER_TRADE_TOKEN_KEY")
                   if not env.get(k, "").strip()]
        if missing:
            raise ValueError("cTrader trading is on but these settings are missing: " + ", ".join(missing))
        if env.get("CTRADER_TRADE_ENV", "demo") != "demo":
            raise ValueError("There is no all-users live mode. The owner's own live account uses CTRADER_TRADE_LIVE_OWNER.")
        live_owner = env.get("CTRADER_TRADE_LIVE_OWNER", "").strip().lower()
        if live_owner and not re.fullmatch(r"[0-9]{1,12}|[^@\s]{1,64}@[^@\s]{1,190}\.[a-z]{2,24}", live_owner):
            raise ValueError("CTRADER_TRADE_LIVE_OWNER must be the owner's Academy email or account number.")
        try:
            Fernet(env["CTRADER_TRADE_TOKEN_KEY"].strip().encode())
        except Exception:
            raise ValueError("CTRADER_TRADE_TOKEN_KEY must be a Fernet key (32 url-safe base64 bytes).") from None
        origin, host, port, tls = "https://" + PROD_HOST, DEMO_HOST, 5035, True
        local = env.get("PROTRADER_LOCAL_PREVIEW") == "1"
        if env.get("CTRADER_TRADE_LOCAL_ORIGIN"):
            u = urlsplit(env["CTRADER_TRADE_LOCAL_ORIGIN"])
            if not local or u.hostname not in ("127.0.0.1", "localhost") or u.path not in ("", "/"):
                raise ValueError("A local cTrader origin is allowed only in a loopback preview.")
            origin = f"{u.scheme}://{u.netloc}"
        if env.get("CTRADER_TRADE_BROKER"):
            # Simulated broker for previews and tests: loopback, plain TCP, never cTrader.
            h, _, p = env["CTRADER_TRADE_BROKER"].partition(":")
            if not local or h not in ("127.0.0.1", "localhost") or not p.isdigit():
                raise ValueError("A simulated cTrader broker is allowed only in a loopback preview.")
            host, port, tls = h, int(p), False
        lhost, lport, ltls = LIVE_HOST, 5035, True
        if env.get("CTRADER_TRADE_LIVE_BROKER"):
            h, _, p = env["CTRADER_TRADE_LIVE_BROKER"].partition(":")
            if not local or h not in ("127.0.0.1", "localhost") or not p.isdigit():
                raise ValueError("A simulated cTrader broker is allowed only in a loopback preview.")
            lhost, lport, ltls = h, int(p), False
        if not env.get("CTRADER_TRADE_BROKER") and origin.startswith("https://") \
                and env.get("CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED") != "1":
            raise ValueError("Confirm the deployment does not log callback query strings "
                             "(CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED=1).")
        folder = Path(env["CTRADER_TRADE_DATA"]) if local and env.get("CTRADER_TRADE_DATA") else Path(data)
        req_mount = require_mount and env.get("CTRADER_TRADE_REQUIRE_MOUNT", "1") != "0"
        if req_mount and not local and not folder.is_mount():
            raise ValueError("cTrader trading needs the persistent disk.")
        folder = folder / "ctrader-trade"
        folder.mkdir(parents=True, exist_ok=True)
        return cls(origin, folder, env["CTRADER_TRADE_TOKEN_KEY"].strip().encode(),
                   env["CTRADER_TRADE_CLIENT_ID"].strip(), env["CTRADER_TRADE_CLIENT_SECRET"].strip(),
                   host, port, tls, live_owner, lhost, lport, ltls)

    def is_live_owner(self, user) -> bool:
        """The one account allowed a live link: configured owner AND an Academy instructor."""
        if not self.live_owner or not user or user.get("role") != "teacher":
            return False
        return self.live_owner in (str(user.get("id", "")), str(user.get("email", "")).strip().lower())


# ── Storage: grants (encrypted), connection attempts, reviews and an audit trail ──
class Store:
    def __init__(self, cfg: Config):
        self.path = cfg.data / "trade.sqlite"
        self.crypto = Fernet(cfg.key)
        with self.db() as db:
            db.executescript("""
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS attempts(
                id TEXT PRIMARY KEY, uid TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
                nonce TEXT NOT NULL, back TEXT NOT NULL, expires INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS grants(
                uid TEXT PRIMARY KEY, encrypted BLOB NOT NULL, accounts TEXT NOT NULL,
                selected TEXT, expires INTEGER NOT NULL, invalid INTEGER NOT NULL DEFAULT 0,
                updated INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS reviews(
                id TEXT PRIMARY KEY, uid TEXT NOT NULL, account TEXT NOT NULL,
                created REAL NOT NULL, fields TEXT NOT NULL, plan TEXT NOT NULL,
                state TEXT NOT NULL, broker_order INTEGER, position INTEGER,
                result TEXT, dispatched REAL, updated REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS reviews_user ON reviews(uid, account, state);
              CREATE TABLE IF NOT EXISTS audit(
                n INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, uid TEXT NOT NULL,
                account TEXT, kind TEXT NOT NULL, detail TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS deals(
                uid TEXT NOT NULL, account TEXT NOT NULL, deal TEXT NOT NULL, time INTEGER NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY(uid, account, deal));
              CREATE TABLE IF NOT EXISTS action_dedup(
                uid TEXT NOT NULL, action TEXT NOT NULL, client_action_id TEXT NOT NULL,
                status TEXT NOT NULL, response TEXT, created REAL NOT NULL, updated REAL NOT NULL,
                PRIMARY KEY(uid, action, client_action_id));
            """)
        _active_stores.add(self)

    @contextmanager
    def db(self):
        cn = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        cn.row_factory = sqlite3.Row
        try:
            cn.execute("PRAGMA journal_mode=WAL;")
            cn.execute("PRAGMA synchronous=NORMAL;")
            cn.execute("PRAGMA busy_timeout=5000;")
            yield cn
        finally:
            cn.close()

    # closed-trade journal: every deal seen in the history, kept past cTrader's 90-day window
    def save_deals(self, uid, account, rows):
        with self.db() as db:
            for r in rows:
                db.execute("INSERT OR REPLACE INTO deals(uid, account, deal, time, body) VALUES(?,?,?,?,?)",
                           (uid, account, str(r["deal"]), int(r.get("time") or 0), json.dumps(r, separators=(",", ":"))))

    def deals(self, uid, account):
        with self.db() as db:
            return [json.loads(x["body"]) for x in db.execute(
                "SELECT body FROM deals WHERE uid=? AND account=? ORDER BY time", (uid, account))]

    def sent_reviews(self, uid, account):
        """The order checks that reached cTrader and opened a position: what was planned and when it was sent."""
        with self.db() as db:
            return [dict(x) for x in db.execute(
                "SELECT fields, plan, created, dispatched, position FROM reviews WHERE uid=? AND account=? AND position IS NOT NULL",
                (uid, account))]

    def audit(self, uid, account, kind, detail=""):
        with self.db() as db:
            db.execute("INSERT INTO audit(ts,uid,account,kind,detail) VALUES(?,?,?,?,?)",
                       (time.time(), uid, account, kind, str(detail)[:300]))

    # connection attempts
    def start(self, uid, session, state, nonce, back):
        with self.db() as db:
            db.execute("DELETE FROM attempts WHERE uid=? OR expires<=?", (uid, time.time()))
            db.execute("INSERT INTO attempts VALUES(?,?,?,?,?,?)",
                       (digest(state), uid, digest(session), digest(nonce), back, int(time.time()) + 600))

    def claim(self, uid, session, state, nonce):
        """Single use: the attempt is deleted whether or not it matches this browser."""
        with self.db() as db:
            row = db.execute("SELECT * FROM attempts WHERE id=?", (digest(state),)).fetchone()
            db.execute("DELETE FROM attempts WHERE id=?", (digest(state),))
        if (not row or row["uid"] != uid or row["session"] != digest(session)
                or row["nonce"] != digest(nonce or "") or row["expires"] <= time.time()):
            return None
        return row["back"]

    # grants
    def save_grant(self, uid, tokens, accounts):
        blob = self.crypto.encrypt(json.dumps(tokens, separators=(",", ":")).encode())
        # A single demo account is chosen for the user; a live account never is.
        selected = accounts[0]["id"] if len(accounts) == 1 and not accounts[0].get("live") else None
        with self.db() as db:
            db.execute("""INSERT INTO grants VALUES(?,?,?,?,?,0,?) ON CONFLICT(uid) DO UPDATE SET
                encrypted=excluded.encrypted, accounts=excluded.accounts, selected=excluded.selected,
                expires=excluded.expires, invalid=0, updated=excluded.updated""",
                (uid, blob, json.dumps(accounts), selected, int(tokens["expires_at"]), int(time.time())))

    def grant(self, uid):
        with self.db() as db:
            return db.execute("SELECT * FROM grants WHERE uid=?", (uid,)).fetchone()

    def tokens(self, row):
        try:
            return json.loads(self.crypto.decrypt(row["encrypted"]))
        except InvalidToken:
            raise Reconnect("Connect your cTrader account again.") from None

    def replace_tokens(self, uid, old_blob, tokens):
        blob = self.crypto.encrypt(json.dumps(tokens, separators=(",", ":")).encode())
        with self.db() as db:
            db.execute("UPDATE grants SET encrypted=?, expires=?, updated=? WHERE uid=? AND encrypted=?",
                       (blob, int(tokens["expires_at"]), int(time.time()), uid, old_blob))

    def invalidate(self, uid):
        with self.db() as db:
            db.execute("UPDATE grants SET invalid=1, selected=NULL WHERE uid=?", (uid,))

    def select(self, uid, account):
        row = self.grant(uid)
        if not row or row["invalid"] or not any(a["id"] == account for a in json.loads(row["accounts"])):
            return False
        with self.db() as db:
            db.execute("UPDATE grants SET selected=? WHERE uid=?", (account, uid))
        return True

    def disconnect(self, uid):
        with self.db() as db:
            db.execute("DELETE FROM attempts WHERE uid=?", (uid,))
            db.execute("DELETE FROM grants WHERE uid=?", (uid,))

    # reviews (one row per order the user checked; sent at most once)
    def add_review(self, rid, uid, account, fields, plan):
        with self.db() as db:
            db.execute("DELETE FROM reviews WHERE state='reviewed' AND created<?", (time.time() - 3600,))
            db.execute("INSERT INTO reviews VALUES(?,?,?,?,?,?,'reviewed',NULL,NULL,NULL,NULL,?)",
                       (rid, uid, account, time.time(), json.dumps(fields), json.dumps(plan), time.time()))

    def take_review(self, rid, uid, account):
        """Mark the review as being sent, exactly once, before any byte goes to cTrader."""
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM reviews WHERE id=? AND uid=? AND account=?", (rid, uid, account)).fetchone()
            if not row:
                db.execute("ROLLBACK")
                raise Blocked("That order check was not found. Check the order again.")
            if row["state"] != "reviewed":
                db.execute("ROLLBACK")
                raise Blocked("This order was already sent once. It is never sent again.")
            if time.time() - row["created"] > REVIEW_TTL:
                db.execute("ROLLBACK")
                raise Blocked("The order check expired after a minute. Check the order again.")
            db.execute("UPDATE reviews SET state='sending', updated=? WHERE id=?", (time.time(), rid))
            db.execute("COMMIT")
        return json.loads(row["fields"]), json.loads(row["plan"])

    def mark(self, rid, state, *, result=None, broker_order=None, position=None, dispatched=None):
        with self.db() as db:
            db.execute("""UPDATE reviews SET state=?, result=COALESCE(?,result),
                broker_order=COALESCE(?,broker_order), position=COALESCE(?,position),
                dispatched=COALESCE(?,dispatched), updated=? WHERE id=?""",
                (state, json.dumps(result) if result is not None else None, broker_order, position,
                 dispatched, time.time(), rid))

    def unresolved(self, uid, account):
        with self.db() as db:
            return [dict(r) for r in db.execute(
                "SELECT * FROM reviews WHERE uid=? AND account=? AND state IN ('sending','checking') "
                "AND updated>? ORDER BY created", (uid, account, time.time() - 7 * 86400))]

    def review(self, rid, uid):
        with self.db() as db:
            row = db.execute("SELECT * FROM reviews WHERE id=? AND uid=?", (rid, uid)).fetchone()
        return dict(row) if row else None

    # action idempotency (/close, /amend, /cancel)
    def claim_action(self, uid: str, action: str, client_action_id: str) -> tuple[str, dict | None]:
        now = time.time()
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM action_dedup WHERE created<?", (now - ACTION_DEDUP_TTL,))
            row = db.execute(
                "SELECT status, response FROM action_dedup WHERE uid=? AND action=? AND client_action_id=?",
                (uid, action, client_action_id),
            ).fetchone()
            if row:
                db.execute("COMMIT")
                if row["status"] == "done" and row["response"]:
                    return "replay", json.loads(row["response"])
                return "inflight", None
            db.execute(
                "INSERT INTO action_dedup(uid, action, client_action_id, status, response, created, updated) "
                "VALUES(?,?,?,'inflight',NULL,?,?)",
                (uid, action, client_action_id, now, now),
            )
            db.execute("COMMIT")
        return "claimed", None

    def finish_action(self, uid: str, action: str, client_action_id: str, response: dict) -> None:
        with self.db() as db:
            db.execute(
                "UPDATE action_dedup SET status='done', response=?, updated=? "
                "WHERE uid=? AND action=? AND client_action_id=?",
                (json.dumps(response), time.time(), uid, action, client_action_id),
            )

    def drop_action(self, uid: str, action: str, client_action_id: str) -> None:
        with self.db() as db:
            db.execute(
                "DELETE FROM action_dedup WHERE uid=? AND action=? AND client_action_id=?",
                (uid, action, client_action_id),
            )

    def delete_user_data(self, uid) -> int:
        uid_s = str(uid)
        deleted = 0
        with self.db() as db:
            for tbl in ("attempts", "grants", "reviews", "audit", "action_dedup", "deals"):
                cur = db.execute(f"DELETE FROM {tbl} WHERE uid=?", (uid_s,))
                deleted += max(0, cur.rowcount or 0)
        return deleted


def delete_user_data(user_id) -> int:
    """Delete all cTrader broker grants, reviews, kept deals, dedup entries, and audit rows for `user_id`."""
    if user_id is None:
        return 0
    total = 0
    for st in list(_active_stores):
        try:
            total += st.delete_user_data(user_id)
        except Exception:
            pass
    return total


def _dna_event(uid, event_type: str, *, decision_id=None, symbol=None, side=None, payload=None, account_mode: str = "demo") -> None:
    try:
        import decision_dna
        if hasattr(decision_dna, "record_event_sync"):
            decision_dna.record_event_sync(
                uid,
                decision_id=decision_id,
                account_mode="live" if account_mode == "live" else "demo",
                event_type=event_type,
                payload=payload or {},
                symbol=symbol,
                side=side,
            )
    except Exception:
        pass


def _clean_decision_id(raw) -> str | None:
    if raw is None:
        return None
    s = str(raw).strip()
    return s[:64] if s else None


# ── Wire: one bounded TLS session to cTrader per operation ─────────────────
class Session:
    def __init__(self, reader, writer, account: int):
        self.reader, self.writer, self.account = reader, writer, account
        self.executions, self.spots, self.errors = [], {}, []
        self._last = 0.0

    async def _send(self, msg, ident=None):
        from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoMessage
        gap = 0.04 - (time.monotonic() - self._last)
        if gap > 0:
            await asyncio.sleep(gap)
        fields = {"payloadType": msg.payloadType, "payload": msg.SerializeToString()}
        if ident:
            fields["clientMsgId"] = ident
        wire = ProtoMessage(**fields).SerializeToString()
        self._last = time.monotonic()
        self.writer.write(struct.pack(">I", len(wire)) + wire)
        await self.writer.drain()

    async def _frame(self):
        from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoMessage
        n = struct.unpack(">I", await self.reader.readexactly(4))[0]
        if not 0 < n < 4_000_000:
            raise Blocked("cTrader sent a reply that could not be read.")
        return ProtoMessage.FromString(await self.reader.readexactly(n))

    def _keep(self, frame):
        """Hold events that arrive between replies: spots, executions, order errors."""
        from ctrader_proto import OpenApiMessages_pb2 as p
        t = frame.payloadType
        if t == p.ProtoOASpotEvent().payloadType:
            e = p.ProtoOASpotEvent.FromString(frame.payload)
            if e.ctidTraderAccountId == self.account:
                bid, ask = self.spots.get(e.symbolId, (None, None))
                if e.HasField("bid") and e.bid > 0:
                    bid = D(e.bid) / TICKS
                if e.HasField("ask") and e.ask > 0:
                    ask = D(e.ask) / TICKS
                self.spots[e.symbolId] = (bid, ask)
        elif t == p.ProtoOAExecutionEvent().payloadType:
            e = p.ProtoOAExecutionEvent.FromString(frame.payload)
            if e.ctidTraderAccountId == self.account:
                self.executions.append((frame.clientMsgId, e))
        elif t == p.ProtoOAOrderErrorEvent().payloadType:
            e = p.ProtoOAOrderErrorEvent.FromString(frame.payload)
            if e.ctidTraderAccountId == self.account:
                self.errors.append((frame.clientMsgId, e))
        elif hasattr(p, "ProtoOAClientDisconnectEvent") and t == p.ProtoOAClientDisconnectEvent().payloadType:
            raise Blocked("cTrader ended this connection. Try again shortly.")
        elif hasattr(p, "ProtoOAAccountDisconnectEvent") and t == p.ProtoOAAccountDisconnectEvent().payloadType:
            e = p.ProtoOAAccountDisconnectEvent.FromString(frame.payload)
            if e.ctidTraderAccountId == self.account:
                raise Blocked("cTrader disconnected this account session. Try again shortly.")
        elif t == p.ProtoOAAccountsTokenInvalidatedEvent().payloadType:
            raise Reconnect("cTrader ended this connection. Connect your cTrader account again.")

    async def request(self, msg, response, timeout=8):
        from ctrader_proto import OpenApiMessages_pb2 as p
        from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoHeartbeatEvent
        ident = secrets.token_hex(10)
        async with asyncio.timeout(timeout):
            await self._send(msg, ident)
            while True:
                frame = await self._frame()
                if frame.payloadType == ProtoHeartbeatEvent().payloadType:
                    continue
                if frame.clientMsgId == ident and frame.payloadType == p.ProtoOAErrorRes().payloadType:
                    err = p.ProtoOAErrorRes.FromString(frame.payload)
                    raise broker_error(err.errorCode)
                if frame.clientMsgId == ident and frame.payloadType == p.ProtoOAOrderErrorEvent().payloadType:
                    err = p.ProtoOAOrderErrorEvent.FromString(frame.payload)
                    raise broker_error(err.errorCode)
                if frame.clientMsgId != ident or frame.payloadType != response().payloadType:
                    self._keep(frame)
                    continue
                data = response.FromString(frame.payload)
                if not data.IsInitialized():
                    raise Blocked("cTrader sent an incomplete reply.")
                if hasattr(data, "ctidTraderAccountId") and self.account and data.ctidTraderAccountId != self.account:
                    raise Blocked("cTrader answered for a different account.")
                return data

    async def quotes(self, symbol_ids, timeout=6):
        """Fresh bid and ask for each symbol, from cTrader's own spot stream."""
        from ctrader_proto import OpenApiMessages_pb2 as p
        want = sorted(set(int(s) for s in symbol_ids))
        for sid in want:
            self.spots.pop(sid, None)
        await self.request(p.ProtoOASubscribeSpotsReq(ctidTraderAccountId=self.account, symbolId=want),
                           p.ProtoOASubscribeSpotsRes)
        def ready():
            return all(self.spots.get(s, (None, None))[0] and self.spots.get(s, (None, None))[1] for s in want)
        try:
            async with asyncio.timeout(timeout):
                while not ready():
                    self._keep(await self._frame())
        except TimeoutError:
            raise Blocked("cTrader did not send a live price for this market (it may be closed).") from None
        out = {}
        for s in want:
            bid, ask = self.spots[s]
            if not 0 < bid <= ask:
                raise Blocked("cTrader's price for this market could not be verified.")
            out[s] = (bid, ask)
        return out

    async def execute(self, req, matches, timeout=10):
        """Send one order request once and classify what cTrader says about it.

        Returns (state, event): state is filled | working | done | rejected | unknown.
        "unknown" means no conclusive answer: never resend, look it up instead."""
        from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
        ident = secrets.token_hex(10)
        accepted = None
        try:
            async with asyncio.timeout(timeout):
                await self._send(req, ident)
                while True:
                    while self.errors:
                        mid, err = self.errors.pop(0)
                        if mid == ident:
                            return ("unknown" if accepted else "rejected"), broker_error(err.errorCode)
                    while self.executions:
                        mid, e = self.executions.pop(0)
                        if mid != ident and not matches(e):
                            continue
                        x = e.executionType
                        if x in (m.ORDER_REJECTED,):
                            return "rejected", e
                        if x in (m.ORDER_FILLED,):
                            return "filled", e
                        if x == m.ORDER_PARTIAL_FILL:
                            return "unknown", e
                        if x in (m.ORDER_CANCELLED, m.ORDER_EXPIRED):
                            if e.HasField("deal") or (e.order.HasField("executedVolume") and e.order.executedVolume):
                                return "unknown", e
                            return "done", e
                        if x in (m.ORDER_REPLACED, m.SWAP, m.DEPOSIT_WITHDRAW, m.BONUS_DEPOSIT_WITHDRAW):
                            return "done", e
                        if x == m.ORDER_ACCEPTED:
                            accepted = e
                            if e.order.orderType in (m.LIMIT, m.STOP):
                                return "working", e
                    frame = await self._frame()
                    if frame.clientMsgId == ident and frame.payloadType == p.ProtoOAErrorRes().payloadType:
                        err = p.ProtoOAErrorRes.FromString(frame.payload)
                        return ("unknown" if accepted else "rejected"), broker_error(err.errorCode)
                    self._keep(frame)
        except (TimeoutError, OSError, asyncio.IncompleteReadError):
            # The request may have reached cTrader: never resend, look it up instead.
            return "unknown", accepted


BROKER_TEXT = {
    "CH_ACCESS_TOKEN_INVALID": "Connect your cTrader account again: the permission expired.",
    "OA_AUTH_TOKEN_EXPIRED": "Connect your cTrader account again: the permission expired.",
    "ACCESS_TOKEN_INVALID": "Connect your cTrader account again: the permission expired.",
    "CANT_ROUTE_REQUEST": "cTrader could not reach your account right now. Try again shortly.",
    "NOT_ENOUGH_MONEY": "cTrader says the account does not have enough free margin for this order.",
    "MARKET_CLOSED": "cTrader says this market is closed.",
    "SYMBOL_HAS_HOLIDAY": "cTrader says this market is on holiday.",
    "TRADING_DISABLED": "cTrader says trading is disabled for this market.",
    "TRADING_BAD_STOPS": "cTrader refused the stop or target (too close, or on the wrong side).",
    "TRADING_BAD_VOLUME": "cTrader refused the size for this market.",
    "TRADING_BAD_PRICES": "cTrader refused the price.",
    "POSITION_NOT_FOUND": "cTrader no longer has that position (it may already be closed).",
    "OA_ORDER_NOT_FOUND": "cTrader no longer has that order (it may have filled or been cancelled).",
    "ORDER_NOT_FOUND": "cTrader no longer has that order (it may have filled or been cancelled).",
    "TOO_MANY_REQUESTS": "cTrader asked us to slow down. Try again in a few seconds.",
    "REQUEST_FREQUENCY_EXCEEDED": "cTrader asked us to slow down. Try again in a few seconds.",
    "CH_CTID_TRADER_ACCOUNT_NOT_FOUND": "This cTrader account is not available on the selected host.",
    "STOP_LOSS_TOO_CLOSE": "cTrader refused the stop loss because it is too close to the current price.",
    "TAKE_PROFIT_TOO_CLOSE": "cTrader refused the take profit because it is too close to the current price.",
    "TRAILING_STOP_LOSS_NOT_ALLOWED": "cTrader does not allow trailing stops on this market or order.",
    "INVALID_REQUEST": "cTrader rejected the request parameters.",
}


def broker_error(code: str) -> Blocked:
    code = str(code or "")
    text = BROKER_TEXT.get(code, "cTrader refused the request.")
    if code in ("CH_ACCESS_TOKEN_INVALID", "OA_AUTH_TOKEN_EXPIRED", "ACCESS_TOKEN_INVALID", "ACCOUNT_NOT_AUTHORIZED"):
        return Reconnect(text)
    return Blocked(text)


async def _close_writer(writer) -> None:
    try:
        writer.close()
        await asyncio.wait_for(writer.wait_closed(), timeout=1.0)
    except Exception:
        pass


class Gateway:
    """Opens bounded cTrader sessions and talks to cTrader's token endpoint."""

    _POOL_IDLE_TTL = 25.0
    _POOL_MAX_AGE = 180.0
    _POOL_MAX = 16

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self._details, self._lists, self._assets = {}, {}, {}
        self._pool: dict[tuple[int, bool, int], dict] = {}

    @staticmethod
    def _access_tag(access: str) -> str:
        return hashlib.sha256(str(access).encode("utf-8")).hexdigest()[:16]

    def _prune_pool(self, now: float) -> list:
        stale = []
        for k, entry in list(self._pool.items()):
            lp = entry["loop_ref"]() if entry.get("loop_ref") else None
            if (
                lp is None
                or lp.is_closed()
                or entry["writer"].is_closing()
                or entry["session"].reader.at_eof()
                or (now - entry["used"]) >= self._POOL_IDLE_TTL
                or (now - entry["created"]) >= self._POOL_MAX_AGE
            ):
                stale.append(self._pool.pop(k))
        if len(self._pool) > self._POOL_MAX:
            for k in sorted(self._pool, key=lambda kk: self._pool[kk]["used"])[:len(self._pool) - self._POOL_MAX]:
                stale.append(self._pool.pop(k))
        return stale

    async def evict(self, account: str | int | None = None, live: bool | None = None) -> None:
        acct_int = int(account) if account is not None else None
        cur_loop = asyncio.get_running_loop()
        for k in list(self._pool.keys()):
            if acct_int is not None and k[0] != acct_int:
                continue
            if live is not None and k[1] != bool(live):
                continue
            entry = self._pool.pop(k, None)
            if not entry:
                continue
            lp = entry["loop_ref"]() if entry.get("loop_ref") else None
            if lp is cur_loop:
                await _close_writer(entry["writer"])
            else:
                try:
                    entry["writer"].close()
                except Exception:
                    pass

    async def _connect(self, live=False):
        c = self.cfg
        host, port, tls = (c.live_host, c.live_port, c.live_tls) if live else (c.broker_host, c.broker_port, c.tls)
        ctx = ssl.create_default_context(cafile=requests.certs.where()) if tls else None
        return await asyncio.open_connection(host, port, ssl=ctx)

    async def _app_auth(self, s):
        from ctrader_proto import OpenApiMessages_pb2 as p
        await s.request(p.ProtoOAApplicationAuthReq(clientId=self.cfg.client_id, clientSecret=self.cfg.client_secret),
                        p.ProtoOAApplicationAuthRes)

    async def demo_accounts(self, access):
        return await self.accounts(access, include_live=False)

    async def accounts(self, access, *, include_live=False):
        """The accounts this permission covers (live ones only for the owner). Requires trading permission."""
        from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
        async with asyncio.timeout(20):
            reader, writer = await self._connect()
            try:
                s = Session(reader, writer, 0)
                await self._app_auth(s)
                res = await s.request(p.ProtoOAGetAccountListByAccessTokenReq(accessToken=access),
                                      p.ProtoOAGetAccountListByAccessTokenRes)
                if not res.HasField("permissionScope") or res.permissionScope != m.SCOPE_TRADE:
                    raise Blocked("cTrader gave view-only permission. Connect again and allow trading.")
                return [{"id": str(a.ctidTraderAccountId), "login": str(a.traderLogin or ""),
                         "name": (a.brokerTitleShort or "cTrader")[:60], "live": bool(a.isLive)}
                        for a in res.ctidTraderAccount
                        if a.HasField("isLive") and (not a.isLive or include_live)][:50]
            finally:
                await _close_writer(writer)

    @asynccontextmanager
    async def open(self, access, account: str, *, live=False, check_scope=False, pooled=False):
        from ctrader_proto import OpenApiMessages_pb2 as p
        acct = int(account)
        is_live = bool(live)
        loop = asyncio.get_running_loop()
        use_pool = bool(pooled and not check_scope)
        key = (acct, is_live, id(loop))
        tag = self._access_tag(access)
        now = time.monotonic()

        entry = None
        reader = writer = s = None
        if use_pool:
            for stale in self._prune_pool(now):
                lp = stale["loop_ref"]() if stale.get("loop_ref") else None
                if lp is loop:
                    await _close_writer(stale["writer"])
                else:
                    try:
                        stale["writer"].close()
                    except Exception:
                        pass
            cand = self._pool.pop(key, None)
            if cand is not None:
                if (
                    cand["access_hash"] == tag
                    and not cand["writer"].is_closing()
                    and not cand["session"].reader.at_eof()
                    and (now - cand["used"]) < self._POOL_IDLE_TTL
                    and (now - cand["created"]) < self._POOL_MAX_AGE
                ):
                    entry = cand
                    s, writer = entry["session"], entry["writer"]
                else:
                    await _close_writer(cand["writer"])

        if entry is None:
            async with asyncio.timeout(45):
                reader, writer = await self._connect(is_live)
                s = Session(reader, writer, acct)
                try:
                    await self._app_auth(s)
                    if check_scope:
                        # Before anything that changes the account: trading permission, this account,
                        # and cTrader's own live flag matching what we think the account is.
                        from ctrader_proto import OpenApiModelMessages_pb2 as m
                        res = await s.request(p.ProtoOAGetAccountListByAccessTokenReq(accessToken=access),
                                              p.ProtoOAGetAccountListByAccessTokenRes)
                        if not res.HasField("permissionScope") or res.permissionScope != m.SCOPE_TRADE:
                            raise Reconnect("cTrader permission no longer allows trading. Connect again.")
                        mine = [a for a in res.ctidTraderAccount if a.ctidTraderAccountId == acct]
                        if not mine or not mine[0].HasField("isLive") or bool(mine[0].isLive) != is_live:
                            raise Blocked("cTrader reports this account differently than when it was linked. Connect again.")
                    await s.request(p.ProtoOAAccountAuthReq(ctidTraderAccountId=acct, accessToken=access),
                                    p.ProtoOAAccountAuthRes)
                except BaseException:
                    await _close_writer(writer)
                    raise
                entry = {
                    "session": s,
                    "writer": writer,
                    "access_hash": tag,
                    "loop_ref": weakref.ref(loop),
                    "created": time.monotonic(),
                    "used": time.monotonic(),
                }

        ok = False
        try:
            yield s
            ok = True
        finally:
            now_end = time.monotonic()
            keep = (
                use_pool
                and ok
                and not writer.is_closing()
                and not s.reader.at_eof()
                and (now_end - entry["created"]) < self._POOL_MAX_AGE
            )
            if keep:
                s.executions.clear()
                s.errors.clear()
                entry["used"] = now_end
                old = self._pool.pop(key, None)
                if old is not None and old["writer"] is not writer:
                    await _close_writer(old["writer"])
                self._pool[key] = entry
                for stale in self._prune_pool(now_end):
                    lp = stale["loop_ref"]() if stale.get("loop_ref") else None
                    if lp is loop:
                        await _close_writer(stale["writer"])
                    else:
                        try:
                            stale["writer"].close()
                        except Exception:
                            pass
            else:
                await _close_writer(writer)

    # cached broker reference data (per account; refreshed every 30 minutes, bounded for 512 MB hosts)
    _LIST_CACHE_MAX = 16
    _DETAILS_CACHE_MAX = 200

    def _prune_ref_cache(self, now: float) -> None:
        for store_d, cap in ((self._lists, self._LIST_CACHE_MAX),
                             (self._assets, self._LIST_CACHE_MAX),
                             (self._details, self._DETAILS_CACHE_MAX)):
            for k in [k for k, v in store_d.items() if now - v[0] >= 1800]:
                store_d.pop(k, None)
            if len(store_d) > cap:
                for k in sorted(store_d, key=lambda kk: store_d[kk][0])[:len(store_d) - cap]:
                    store_d.pop(k, None)

    async def symbols(self, s):
        from ctrader_proto import OpenApiMessages_pb2 as p
        now = time.time()
        hit = self._lists.get(s.account)
        if hit and now - hit[0] < 1800:
            return hit[1]
        res = await s.request(p.ProtoOASymbolsListReq(ctidTraderAccountId=s.account), p.ProtoOASymbolsListRes)
        table = {x.symbolId: {"id": x.symbolId, "name": x.symbolName, "enabled": bool(x.enabled),
                              "base": x.baseAssetId, "quote": x.quoteAssetId, "description": x.description}
                 for x in res.symbol}
        self._lists[s.account] = (now, table)
        self._prune_ref_cache(now)
        return table

    async def details(self, s, ids):
        from ctrader_proto import OpenApiMessages_pb2 as p
        now = time.time()
        need = [i for i in set(ids) if not (self._details.get((s.account, i)) and
                                            now - self._details[(s.account, i)][0] < 1800)]
        if need:
            res = await s.request(p.ProtoOASymbolByIdReq(ctidTraderAccountId=s.account, symbolId=sorted(need)),
                                  p.ProtoOASymbolByIdRes)
            for x in res.symbol:
                self._details[(s.account, x.symbolId)] = (now, x)
            self._prune_ref_cache(now)
        out = {}
        for i in ids:
            hit = self._details.get((s.account, i))
            if not hit:
                raise Blocked("cTrader did not return this market's trading details.")
            out[i] = hit[1]
        return out

    async def assets(self, s):
        from ctrader_proto import OpenApiMessages_pb2 as p
        now = time.time()
        hit = self._assets.get(s.account)
        if hit and now - hit[0] < 1800:
            return hit[1]
        res = await s.request(p.ProtoOAAssetListReq(ctidTraderAccountId=s.account), p.ProtoOAAssetListRes)
        table = {a.assetId: a.name for a in res.asset}
        self._assets[s.account] = (now, table)
        self._prune_ref_cache(now)
        return table

    def exchange(self, code):
        return self._token({"grant_type": "authorization_code", "code": code,
                            "redirect_uri": self.cfg.origin + CALLBACK})

    def refresh(self, refresh_token):
        return self._token({"grant_type": "refresh_token", "refresh_token": refresh_token})

    def _token(self, params):
        with requests.get("https://openapi.ctrader.com/apps/token",
                          params={**params, "client_id": self.cfg.client_id, "client_secret": self.cfg.client_secret},
                          timeout=(4, 8), allow_redirects=False) as r:
            if r.status_code != 200:
                raise Blocked("cTrader did not accept the connection. Try connecting again.")
            data = r.json()
        access, refresh = data.get("accessToken"), data.get("refreshToken")
        life = int(data.get("expiresIn") or 0)
        if not isinstance(access, str) or not access or not isinstance(refresh, str) or not refresh or life <= 0:
            raise Blocked("cTrader did not return a usable permission.")
        return {"access": access, "refresh": refresh, "expires_at": int(time.time()) + life}


# ── Matching the chart's market to the user's cTrader symbol ───────────────
INDEX_ALIASES = {
    "OTC_NDX": ["US Tech 100", "USTEC", "NAS100", "US100", "NDX100"],
    "OTC_SPC": ["US 500", "US500", "SPX500", "USA500"],
    "OTC_DJI": ["Wall Street 30", "US30", "DJ30", "WS30"],
    "OTC_GDAXI": ["Germany 40", "GER40", "DE40"],
    "OTC_FTSE": ["UK 100", "UK100"],
    "OTC_N225": ["Japan 225", "JP225", "JPN225"],
    "OTC_HSI": ["Hong Kong 50", "HK50"],
    "OTC_AS51": ["Australia 200", "AUS200"],
    "OTC_FCHI": ["France 40", "FRA40", "FR40"],
    "OTC_SX5E": ["Euro 50", "EU50", "EUSTX50"],
    "OTC_AEX": ["Netherlands 25", "NL25"],
    "OTC_SSMI": ["Swiss 20", "SWI20"],
    "OTC_IBEX35": ["Spain 35", "ESP35"],
}


def norm(s) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(s or "").upper())


def symbol_candidates(app_symbol: str, label: str) -> list[str]:
    names = []
    m = re.fullmatch(r"(frx|cry)([A-Z0-9]{5,10})", app_symbol or "")
    if m:
        names.append(m.group(2))
    names += INDEX_ALIASES.get(app_symbol, [])
    if label:
        names.append(label)
    return [n for n in dict.fromkeys(norm(x) for x in names) if len(n) >= 3]


def resolve_symbol(app_symbol, label, table):
    wanted = symbol_candidates(app_symbol, label)
    found = [x for x in table.values() if x["enabled"] and norm(x["name"]) in wanted]
    ids = {x["id"] for x in found}
    if len(ids) != 1:
        raise Blocked("This market is not available on your cTrader account."
                      if not ids else "More than one cTrader market matches this chart; it cannot be traded from here yet.")
    return found[0]


def app_symbol_for(name: str) -> str:
    n = norm(name)
    for app, aliases in INDEX_ALIASES.items():
        if n in {norm(a) for a in aliases}:
            return app
    if re.fullmatch(r"(BTC|ETH|LTC|XRP|BCH|EOS|BNB|ADA|SOL|DOGE|DOT)USD", n):
        return "cry" + n
    if re.fullmatch(r"[A-Z]{6}", n):
        return "frx" + n
    return ""


# ── Risk and sizing (pure: no network) ─────────────────────────────────────
@dataclass(frozen=True)
class Intent:
    app_symbol: str
    label: str
    side: str
    kind: str          # market | limit | stop
    entry: Decimal     # market: the price the user saw; limit/stop: the order price
    stop: Decimal
    target: Decimal | None
    risk_pct: Decimal
    lots: Decimal | None = None
    quick: bool = False

    @classmethod
    def parse(cls, body):
        if not isinstance(body, dict):
            raise Blocked("Send the order as a form of fields.")
        sym, label = str(body.get("symbol", "")), str(body.get("label", ""))[:40]
        if not re.fullmatch(r"[A-Za-z0-9_]{2,32}", sym):
            raise Blocked("Choose a market first.")
        side, kind = body.get("side"), body.get("type")
        if side not in ("buy", "sell"):
            raise Blocked("Choose Buy or Sell.")
        if kind not in ("market", "limit", "stop"):
            raise Blocked("Choose Market, Limit or Stop.")
        entry = number(body.get("price") if kind != "market" else body.get("entryRef"),
                       "entry price" if kind != "market" else "current price")
        stop = number(body.get("sl"), "stop loss (every cTrader order needs one)")
        target = number(body.get("tp"), "take profit") if body.get("tp") not in (None, "") else None
        risk = number(body.get("riskPct", "1"), "risk %")
        if risk > MAX_RISK_PCT:
            raise Blocked("Risk per trade is capped at 1% of equity.")
        lots = number(body.get("lots"), "lot size") if body.get("lots") not in (None, "") else None
        quick = bool(body.get("quick")) and kind == "market"
        if side == "buy" and not stop < entry:
            raise Blocked("For a Buy, the stop loss must be below the entry.")
        if side == "sell" and not stop > entry:
            raise Blocked("For a Sell, the stop loss must be above the entry.")
        if target is not None and ((side == "buy" and not target > entry) or (side == "sell" and not target < entry)):
            raise Blocked("The take profit must be on the profit side of the entry.")
        return cls(sym, label, side, kind, entry, stop, target, risk, lots, quick)

    def as_dict(self):
        return {k: (str(v) if isinstance(v, Decimal) else v) for k, v in self.__dict__.items()}


@dataclass(frozen=True)
class Account:
    equity: Decimal
    balance: Decimal
    start_equity: Decimal
    losses_today: int
    open_risk: Decimal
    unprotected: tuple          # names of positions or orders with no stop
    currency: str


def round_to(value: Decimal, tick: Decimal) -> Decimal:
    return (value / tick).to_integral_value(rounding=ROUND_HALF_EVEN) * tick


def plan_order(intent: Intent, acct: Account, sym, bid: Decimal, ask: Decimal, rate: Decimal) -> dict:
    """Size the order from the stop so every rule holds. Raises Blocked with the reason."""
    if acct.unprotected:
        raise Blocked(f"Set a stop loss on {acct.unprotected[0]} first: a trade with no stop has no risk limit.")
    if acct.losses_today >= MAX_LOSSES:
        raise Blocked("Three losing trades today: the daily stop is on until 00:00 UTC.")
    if acct.equity <= 0 or acct.start_equity <= 0:
        raise Blocked("cTrader did not report the account's equity.")
    floor = acct.start_equity * (1 - DAILY_LOSS_PCT / 100)
    if acct.equity <= floor:
        raise Blocked("The 3% daily loss limit is reached: no new trades until 00:00 UTC.")
    if not 0 <= sym.digits <= 5:
        raise Blocked("This market's price precision is not supported yet.")
    if not 0 < sym.minVolume <= sym.maxVolume or sym.stepVolume <= 0:
        raise Blocked("cTrader did not report valid sizes for this market.")
    if sym.tradingMode != 0:   # ENABLED
        raise Blocked("cTrader has not enabled new orders on this market.")
    if intent.side == "sell" and sym.HasField("enableShortSelling") and not sym.enableShortSelling:
        raise Blocked("cTrader does not allow selling short on this market.")
    tick = D(1).scaleb(-sym.digits)
    stop = round_to(intent.stop, tick)
    target = round_to(intent.target, tick) if intent.target is not None else None
    entry = round_to(intent.entry, tick)
    if intent.kind == "market":
        # The distances the user drew are applied from the broker's fill.
        live = ask if intent.side == "buy" else bid
        distance = abs(entry - stop)
        reward = abs(target - entry) if target is not None else None
        if intent.quick:
            # Quick market trades fill at cTrader's live quote; anchor entry to live
            # so chart-vs-broker quote gaps do not block fast 1-tap entries.
            entry = live
            stop = (entry - distance) if intent.side == "buy" else (entry + distance)
            if reward is not None:
                target = (entry + reward) if intent.side == "buy" else (entry - reward)
        else:
            if distance <= ask - bid:
                raise Blocked("The stop is inside the spread. Move it further from the price.")
            if abs(live - entry) > distance / 2:
                raise Blocked("cTrader's price is far from the chart's price for this market. Check the chart and try again.")
    else:
        distance = abs(entry - stop)
        reward = abs(target - entry) if target is not None else None
        rests = (entry < ask) if intent.side == "buy" else (entry > bid)
        if intent.kind == "limit" and not rests:
            raise Blocked("A Buy Limit sits below the price (a Sell Limit above). Use Stop or Market instead.")
        if intent.kind == "stop" and rests:
            raise Blocked("A Buy Stop sits above the price (a Sell Stop below). Use Limit or Market instead.")
    if distance < tick:
        raise Blocked("The stop is too close to the entry.")
    sl_min = D(0)
    if sym.HasField("slDistance") and sym.slDistance:
        if sym.distanceSetIn == 2:      # percentage, in 0.01% units
            sl_min = (ask * D(sym.slDistance) / 10000)
        else:
            sl_min = D(sym.slDistance) * tick
        if not intent.quick and distance < sl_min:
            raise Blocked(f"cTrader needs the stop at least {sl_min.normalize()} away on this market.")
    if rate <= 0:
        raise Blocked("The account currency conversion for this market could not be priced.")
    trade_cap = acct.equity * intent.risk_pct / 100
    open_left = acct.equity * OPEN_RISK_PCT / 100 - acct.open_risk
    day_left = acct.equity - floor
    budget = min(trade_cap, open_left, day_left)
    if open_left <= 0:
        raise Blocked("Open risk is already at 2% of equity. Close or tighten a trade first.")
    if intent.quick and intent.kind == "market":
        # Auto-fit Quick's emergency stop inside budget * SIZE_RESERVE for the chosen lot
        # so broker contract size, quote drift, or the 5% fee reserve never rejects a valid 0.01-lot tap.
        lot_q = D(sym.lotSize) if sym.HasField("lotSize") and sym.lotSize > 0 else None
        if intent.lots is not None and lot_q is not None:
            req_vol = int((intent.lots * lot_q).to_integral_value(rounding=ROUND_FLOOR))
            if req_vol < sym.minVolume:
                min_lots = (D(sym.minVolume) / lot_q).normalize()
                raise Blocked(f"Minimum lot on this market is {min_lots}.")
            target_vol = min(sym.maxVolume, sym.minVolume + (req_vol - sym.minVolume) // sym.stepVolume * sym.stepVolume)
        else:
            target_vol = sym.minVolume
        min_broker_dist = max(tick, (ask - bid) + tick, sl_min)
        unit_loss_per_price = D(target_vol) * rate / 100
        if unit_loss_per_price > 0 and budget > 0:
            raw_safe = (budget * SIZE_RESERVE) / unit_loss_per_price
            max_safe_dist = (raw_safe / tick).to_integral_value(rounding=ROUND_FLOOR) * tick
            if distance > max_safe_dist and max_safe_dist >= min_broker_dist:
                distance = max_safe_dist
                stop = round_to((entry - distance) if intent.side == "buy" else (entry + distance), tick)
        if distance <= ask - bid:
            raise Blocked("The stop is inside the spread. Move it further from the price.")
        if sl_min > 0 and distance < sl_min:
            raise Blocked(f"cTrader needs the stop at least {sl_min.normalize()} away on this market.")
    loss_per_volume = distance * rate / 100          # volume is in 0.01 of a unit
    max_volume = int((budget * SIZE_RESERVE / loss_per_volume).to_integral_value(rounding=ROUND_FLOOR))
    max_volume = min(max_volume, sym.maxVolume)
    if max_volume < sym.minVolume:
        smallest = (D(sym.minVolume) * loss_per_volume / acct.equity * 100).quantize(D("0.01"))
        eff_pct = (budget * SIZE_RESERVE / acct.equity * 100).quantize(D("0.01"))
        eff_usd = (budget * SIZE_RESERVE).quantize(D("0.01"))
        raise Blocked(
            f"The smallest size on this market would risk {smallest}% of equity; "
            f"after the 5% fee/slippage reserve, max stop risk is {eff_pct}% ({acct.currency} {eff_usd}). "
            f"Move the stop closer."
        )
    max_volume = sym.minVolume + (max_volume - sym.minVolume) // sym.stepVolume * sym.stepVolume
    lot = D(sym.lotSize) if sym.HasField("lotSize") and sym.lotSize > 0 else None
    volume = max_volume
    if intent.lots is not None and lot is not None:
        req_vol = int((intent.lots * lot).to_integral_value(rounding=ROUND_FLOOR))
        if req_vol < sym.minVolume:
            min_lots = (D(sym.minVolume) / lot).normalize()
            raise Blocked(f"Minimum lot on this market is {min_lots}.")
        req_vol = sym.minVolume + (req_vol - sym.minVolume) // sym.stepVolume * sym.stepVolume
        if req_vol > max_volume:
            max_lots = (D(max_volume) / lot).normalize()
            raise Blocked(f"Requested {intent.lots.normalize()} lots exceeds your risk cap (max safe size: {max_lots} lots). Reduce lots or tighten the stop.")
        volume = req_vol
    risk = D(volume) * loss_per_volume
    fx = lambda x: f"{x:.{sym.digits}f}"
    plan = {
        "symbol_id": sym.symbolId, "volume": volume,
        "lots": str((D(volume) / lot).normalize()) if lot else None,
        "units": str((D(volume) / 100).normalize()),
        "entry": fx(entry), "stop": fx(stop), "target": fx(target) if target is not None else None,
        "distance": fx(distance), "reward": fx(reward) if reward is not None else None,
        "risk": str(risk.quantize(D("0.01"))), "risk_pct": str((risk / acct.equity * 100).quantize(D("0.01"))),
        "open_risk_after_pct": str(((acct.open_risk + risk) / acct.equity * 100).quantize(D("0.01"))),
        "equity": str(acct.equity.quantize(D("0.01"))), "currency": acct.currency,
        "bid": fx(bid), "ask": fx(ask), "digits": sym.digits,
    }
    if intent.kind == "market":
        plan["relative_stop"] = int(distance * TICKS)
        plan["relative_target"] = int(reward * TICKS) if reward is not None else None
        plan["base_price"] = fx(ask if intent.side == "buy" else bid)
        # Fill no further than a tenth of the stop distance from the price checked.
        plan["slippage_points"] = max(1, int(distance / 10 / tick))
    return plan


# ── Account reads ───────────────────────────────────────────────────────────
async def conversion_rate(gw: Gateway, s: Session, quote_asset: int, deposit_asset: int, cache: dict) -> Decimal:
    """How many deposit-currency units one quote-currency unit is worth now."""
    from ctrader_proto import OpenApiMessages_pb2 as p
    if quote_asset == deposit_asset:
        return D(1)
    if quote_asset in cache:
        return cache[quote_asset]
    res = await s.request(p.ProtoOASymbolsForConversionReq(ctidTraderAccountId=s.account,
                          firstAssetId=quote_asset, lastAssetId=deposit_asset), p.ProtoOASymbolsForConversionRes)
    chain = list(res.symbol)
    if not chain or len(chain) > 3:
        raise Blocked("cTrader could not convert this market's currency to the account currency.")
    prices = await s.quotes([x.symbolId for x in chain])
    rate, asset = D(1), quote_asset
    for x in chain:
        bid, ask = prices[x.symbolId]
        mid = (bid + ask) / 2
        if x.baseAssetId == asset:
            rate, asset = rate * mid, x.quoteAssetId
        elif x.quoteAssetId == asset:
            rate, asset = rate / mid, x.baseAssetId
        else:
            raise Blocked("cTrader's currency conversion path could not be followed.")
    if asset != deposit_asset or rate <= 0:
        raise Blocked("cTrader's currency conversion path could not be followed.")
    cache[quote_asset] = rate
    return rate


async def read_account(gw: Gateway, s: Session, *, with_history=True, with_quotes=True):
    """Balance, equity, positions, orders and today's results, straight from cTrader."""
    from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
    tr = (await s.request(p.ProtoOATraderReq(ctidTraderAccountId=s.account), p.ProtoOATraderRes)).trader
    digits = tr.moneyDigits if tr.HasField("moneyDigits") else 2
    assets = await gw.assets(s)
    table = await gw.symbols(s)
    rec = await s.request(p.ProtoOAReconcileReq(ctidTraderAccountId=s.account), p.ProtoOAReconcileRes)
    pnl = {}
    if rec.position:
        u = await s.request(p.ProtoOAGetPositionUnrealizedPnLReq(ctidTraderAccountId=s.account),
                            p.ProtoOAGetPositionUnrealizedPnLRes)
        pnl = {
            x.positionId: (money(x.netUnrealizedPnL, u.moneyDigits), money(x.grossUnrealizedPnL, u.moneyDigits))
            for x in u.positionUnrealizedPnL
        }
    balance = money(tr.balance, digits)
    equity = balance + sum((v[0] for v in pnl.values()), D(0))
    name = lambda sid: (table.get(sid) or {}).get("name") or str(sid)
    used = sorted({x.tradeData.symbolId for x in rec.position} | {o.tradeData.symbolId for o in rec.order})
    dets = await gw.details(s, used) if used else {}

    quotes: dict[int, tuple[Decimal, Decimal]] = {}
    if with_quotes and used:
        try:
            quotes = await s.quotes(used, timeout=1.5)
        except (Blocked, TimeoutError):
            quotes = {}

    rate_cache: dict[int, Decimal] = {}
    if with_quotes and used:
        for sid in used:
            q_asset = (table.get(sid) or {}).get("quote")
            if q_asset is not None and q_asset not in rate_cache:
                try:
                    rate_cache[q_asset] = await conversion_rate(gw, s, q_asset, tr.depositAssetId, rate_cache)
                except (Blocked, TimeoutError):
                    pass

    def lots(sid, volume):
        lot = getattr(dets.get(sid), "lotSize", 0)
        return str((D(volume) / D(lot)).normalize()) if lot else None

    def sym_specs(sid):
        sym_det = dets.get(sid)
        s_digits = int(getattr(sym_det, "digits", 5) or 5)
        lot_sz = int(getattr(sym_det, "lotSize", 0) or 0)
        min_vol = int(getattr(sym_det, "minVolume", 0) or 0)
        step_vol = int(getattr(sym_det, "stepVolume", 0) or 0)
        max_vol = int(getattr(sym_det, "maxVolume", 0) or 0)
        min_lot = str((D(min_vol) / D(lot_sz)).normalize()) if (lot_sz and min_vol) else None
        lot_step = str((D(step_vol) / D(lot_sz)).normalize()) if (lot_sz and step_vol) else None
        tick = D(1).scaleb(-s_digits)
        min_dist = tick
        if sym_det is not None and sym_det.HasField("slDistance") and sym_det.slDistance:
            if getattr(sym_det, "distanceSetIn", 0) == 2:
                q_bid, q_ask = quotes.get(sid, (None, None))
                if q_ask:
                    min_dist = max(tick, q_ask * D(sym_det.slDistance) / 10000)
            else:
                min_dist = max(tick, D(sym_det.slDistance) * tick)
        return s_digits, lot_sz, min_vol, step_vol, max_vol, min_lot, lot_step, min_dist

    open_pos_msgs = [x for x in rec.position if x.positionStatus == m.POSITION_STATUS_OPEN]
    positions = []
    open_risk_total = D(0)
    unprotected_count = 0

    for x in open_pos_msgs:
        sid = x.tradeData.symbolId
        sym_name = name(sid)
        is_buy = x.tradeData.tradeSide == m.BUY
        vol = x.tradeData.volume
        md = x.moneyDigits if x.HasField("moneyDigits") else digits
        s_digits, lot_sz, min_vol, step_vol, max_vol, min_lot, lot_step, min_dist = sym_specs(sid)
        net_pnl, gross_pnl = pnl.get(x.positionId, (D(0), D(0)))
        swap_val = money(x.swap, md) if x.HasField("swap") else D(0)
        comm_val = money(x.commission, md) if x.HasField("commission") else D(0)
        mirror_comm = money(x.mirroringCommission, md) if x.HasField("mirroringCommission") else D(0)
        bid, ask = quotes.get(sid, (None, None))
        cur_px = (bid if is_buy else ask)
        entry_dec = D(str(x.price)) if x.HasField("price") and x.price > 0 else None
        sl_dec = D(str(x.stopLoss)) if x.HasField("stopLoss") and x.stopLoss else None
        tp_dec = D(str(x.takeProfit)) if x.HasField("takeProfit") and x.takeProfit else None
        q_asset = (table.get(sid) or {}).get("quote")
        rate = rate_cache.get(q_asset) if q_asset is not None else None
        sign = 1 if is_buy else -1
        at_stop = (
            float(((sl_dec - entry_dec) * sign * D(vol) / 100 * rate).quantize(D("0.01")))
            if (sl_dec is not None and entry_dec is not None and rate is not None) else None
        )
        at_target = (
            float(((tp_dec - entry_dec) * sign * D(vol) / 100 * rate).quantize(D("0.01")))
            if (tp_dec is not None and entry_dec is not None and rate is not None) else None
        )
        risk_usd = round(max(0.0, -at_stop), 2) if at_stop is not None else None
        if risk_usd is not None and risk_usd > 0:
            open_risk_total += D(str(risk_usd))
        if sl_dec is None:
            unprotected_count += 1
        risk_pct = round(risk_usd / float(equity) * 100, 2) if (risk_usd is not None and equity > 0) else None
        r_mult = round(float(net_pnl) / risk_usd, 2) if (risk_usd is not None and risk_usd > 0) else None
        at_be = bool(
            sl_dec is not None and entry_dec is not None
            and ((is_buy and sl_dec >= entry_dec) or (not is_buy and sl_dec <= entry_dec))
        )
        can_be = bool(
            not at_be and cur_px is not None and entry_dec is not None
            and ((is_buy and cur_px > entry_dec + min_dist) or (not is_buy and cur_px < entry_dec - min_dist))
        )
        positions.append({
            "id": str(x.positionId), "symbol": sym_name, "symbolId": sid,
            "app": app_symbol_for(sym_name),
            "side": "buy" if is_buy else "sell", "volume": vol,
            "lots": lots(sid, vol),
            "entry": float(entry_dec) if entry_dec is not None else None,
            "sl": float(sl_dec) if sl_dec is not None else None,
            "tp": float(tp_dec) if tp_dec is not None else None,
            "pnl": float(net_pnl), "netPnl": float(net_pnl), "grossPnl": float(gross_pnl),
            "swap": float(swap_val), "commission": float(comm_val), "mirroringCommission": float(mirror_comm),
            "trailingStop": bool(x.trailingStopLoss) if x.HasField("trailingStopLoss") else False,
            "guaranteedStopLoss": bool(x.guaranteedStopLoss) if x.HasField("guaranteedStopLoss") else False,
            "opened": x.tradeData.openTimestamp,
            "updated": x.utcLastUpdateTimestamp if x.HasField("utcLastUpdateTimestamp") else None,
            "usedMargin": float(money(x.usedMargin, md)) if x.HasField("usedMargin") else None,
            "marginRate": float(x.marginRate) if x.HasField("marginRate") else None,
            "label": x.tradeData.label or "",
            "comment": x.tradeData.comment or "",
            "fromApp": bool(CID.match(x.tradeData.label or "")),
            "digits": s_digits, "lotSize": lot_sz, "minVolume": min_vol, "stepVolume": step_vol, "maxVolume": max_vol,
            "minLot": min_lot, "lotStep": lot_step,
            "bid": float(bid) if bid is not None else None,
            "ask": float(ask) if ask is not None else None,
            "currentPrice": float(cur_px) if cur_px is not None else None,
            "atStop": at_stop, "atTarget": at_target,
            "riskUsd": risk_usd, "riskPct": risk_pct, "rMultiple": r_mult,
            "atBreakeven": at_be, "canBreakeven": can_be,
        })

    if not open_pos_msgs:
        used_margin_val: Decimal | None = D(0)
        free_margin_val: Decimal | None = equity
        margin_level_val: Decimal | None = None
    elif all(x.HasField("usedMargin") for x in open_pos_msgs):
        used_margin_val = sum(
            (money(x.usedMargin, x.moneyDigits if x.HasField("moneyDigits") else digits) for x in open_pos_msgs),
            D(0),
        )
        free_margin_val = equity - used_margin_val
        margin_level_val = (equity / used_margin_val * D(100)).quantize(D("0.01")) if used_margin_val > 0 else None
    else:
        used_margin_val = None
        free_margin_val = None
        margin_level_val = None

    kinds = {m.LIMIT: "limit", m.STOP: "stop", m.STOP_LIMIT: "stop limit", m.MARKET_RANGE: "market", m.MARKET: "market"}
    orders = []
    for o in rec.order:
        if o.closingOrder or o.orderType not in (m.LIMIT, m.STOP, m.STOP_LIMIT):
            continue
        sid = o.tradeData.symbolId
        sym_name = name(sid)
        is_buy = o.tradeData.tradeSide == m.BUY
        s_digits, lot_sz, min_vol, step_vol, max_vol, min_lot, lot_step, _min_dist = sym_specs(sid)
        bid, ask = quotes.get(sid, (None, None))
        cur_px = (ask if is_buy else bid)
        ord_px = D(str(o.limitPrice if o.HasField("limitPrice") else o.stopPrice)) if (o.HasField("limitPrice") or o.HasField("stopPrice")) else None
        ord_sl = D(str(o.stopLoss)) if o.HasField("stopLoss") and o.stopLoss else None
        ord_tp = D(str(o.takeProfit)) if o.HasField("takeProfit") and o.takeProfit else None
        if ord_sl is None:
            unprotected_count += 1
        elif ord_px is not None:
            q_asset = (table.get(sid) or {}).get("quote")
            rate = rate_cache.get(q_asset) if q_asset is not None else None
            if rate is not None:
                sign = 1 if is_buy else -1
                ord_loss = (ord_px - ord_sl) * sign * D(o.tradeData.volume) / 100 * rate
                if ord_loss > 0:
                    open_risk_total += ord_loss.quantize(D("0.01"))
        orders.append({
            "id": str(o.orderId), "symbol": sym_name, "symbolId": sid,
            "app": app_symbol_for(sym_name), "kind": kinds.get(o.orderType, "order"),
            "side": "buy" if is_buy else "sell", "volume": o.tradeData.volume,
            "lots": lots(sid, o.tradeData.volume),
            "price": float(ord_px) if ord_px is not None else None,
            "sl": float(ord_sl) if ord_sl is not None else None,
            "tp": float(ord_tp) if ord_tp is not None else None,
            "trailingStop": bool(o.trailingStopLoss) if o.HasField("trailingStopLoss") else False,
            "opened": o.tradeData.openTimestamp if o.tradeData.HasField("openTimestamp") else None,
            "updated": o.utcLastUpdateTimestamp if o.HasField("utcLastUpdateTimestamp") else None,
            "expiration": o.expirationTimestamp if o.HasField("expirationTimestamp") else None,
            "label": o.tradeData.label or "",
            "comment": o.tradeData.comment or "",
            "fromApp": bool(CID.match(o.tradeData.label or "")),
            "digits": s_digits, "lotSize": lot_sz, "minVolume": min_vol, "stepVolume": step_vol, "maxVolume": max_vol,
            "minLot": min_lot, "lotStep": lot_step,
            "bid": float(bid) if bid is not None else None,
            "ask": float(ask) if ask is not None else None,
            "currentPrice": float(cur_px) if cur_px is not None else None,
        })

    open_risk_pct = round(float(open_risk_total) / float(equity) * 100, 2) if equity > 0 else 0.0
    out = {"account": str(s.account), "currency": assets.get(tr.depositAssetId, ""), "balance": float(balance),
           "equity": float(equity),
           "usedMargin": float(used_margin_val) if used_margin_val is not None else None,
           "freeMargin": float(free_margin_val) if free_margin_val is not None else None,
           "marginLevel": float(margin_level_val) if margin_level_val is not None else None,
           "openRisk": float(open_risk_total.quantize(D("0.01"))),
           "openRiskPct": open_risk_pct,
           "unprotectedCount": unprotected_count,
           "positions": positions, "orders": orders, "login": str(tr.traderLogin or ""),
           "_raw": (tr, rec, table, digits)}
    if with_history:
        out.update(await today(s, balance, digits))
    return out


async def today(s: Session, balance: Decimal, digits: int):
    """Today's closed trades (UTC), losses and start-of-day balance."""
    from ctrader_proto import OpenApiMessages_pb2 as p
    start, end = utc_day_start_ms(), now_ms()
    # 24 hours of deals, so a trades-a-day limit counts the trader's own day; the money below is the UTC day's only
    deals = await s.request(p.ProtoOADealListReq(ctidTraderAccountId=s.account, fromTimestamp=min(start, end - 86400000),
                                                 toTimestamp=end, maxRows=1000), p.ProtoOADealListRes)
    if deals.hasMore:
        raise Blocked("Too much trading today to check the daily limits. Try again tomorrow.")
    by_position, closed, opened = {}, [], {}
    for d in deals.deal:
        if not d.HasField("closePositionDetail"):
            if d.dealStatus in (2, 3):          # filled or partly filled: this deal opened (or added to) a position
                opened[d.positionId] = min(opened.get(d.positionId, d.executionTimestamp), d.executionTimestamp)
            continue
        if d.executionTimestamp < start:
            continue
        c = d.closePositionDetail
        md = c.moneyDigits if c.HasField("moneyDigits") else (d.moneyDigits if d.HasField("moneyDigits") else digits)
        net = money(c.grossProfit + c.swap - abs(c.commission) - abs(c.pnlConversionFee), md)
        by_position[d.positionId] = by_position.get(d.positionId, D(0)) + net
        closed.append({"position": str(d.positionId), "symbolId": d.symbolId, "volume": d.filledVolume,
                       "price": float(d.executionPrice) if d.HasField("executionPrice") else None,
                       "entry": float(c.entryPrice), "pnl": float(net), "time": d.executionTimestamp,
                       "side": "sell" if d.tradeSide == 1 else "buy"})
    flows = await s.request(p.ProtoOACashFlowHistoryListReq(ctidTraderAccountId=s.account, fromTimestamp=start,
                                                            toTimestamp=end), p.ProtoOACashFlowHistoryListRes)
    cash = sum((money(f.delta, f.moneyDigits if f.HasField("moneyDigits") else digits) for f in flows.depositWithdraw), D(0))
    realized = sum(by_position.values(), D(0))
    return {"realizedToday": float(realized), "lossesToday": sum(1 for v in by_position.values() if v < 0),
            "startBalance": float(balance - realized - cash), "closedToday": closed,
            "openedToday": sorted(opened.values())}


async def open_risk(gw: Gateway, s: Session, acct: dict, deposit_asset: int, cache: dict):
    """Money lost if every open stop and every working order's stop were hit."""
    table = acct["_raw"][2]
    total, bare = D(0), []
    for kind, rows in (("position", acct["positions"]), ("order", acct["orders"])):
        for x in rows:
            ref = x["entry"] if kind == "position" else x["price"]
            if x["sl"] is None or ref is None:
                bare.append(f"your {x['symbol']} {kind}")
                continue
            sign = 1 if x["side"] == "buy" else -1
            loss = (D(str(ref)) - D(str(x["sl"]))) * sign
            if loss <= 0:
                continue        # the stop is at or beyond break-even
            quote = (table.get(x["symbolId"]) or {}).get("quote")
            if quote is None:
                raise Blocked("cTrader did not describe one of your open markets.")
            rate = await conversion_rate(gw, s, quote, deposit_asset, cache)
            total += loss * D(x["volume"]) / 100 * rate
    return total, tuple(bare)


BAR_PERIODS = {"60": 1, "300": 5, "900": 7, "3600": 9, "14400": 10, "86400": 12}      # seconds → ProtoOATrendbarPeriod


def read_bars(rows, digits: int, start: int, end: int) -> list[dict]:
    """cTrader's compact candles (a low plus three distances, in 1/100000) as plain prices."""
    out = []
    for b in rows:
        if not all(b.HasField(f) for f in ("utcTimestampInMinutes", "low", "deltaOpen", "deltaClose", "deltaHigh")):
            continue
        t = int(b.utcTimestampInMinutes) * 60
        if not (start <= t <= end and b.low > 0 and b.deltaHigh >= max(b.deltaOpen, b.deltaClose)):
            continue
        px = lambda v: round(v / 100000, digits)
        out.append({"t": t, "o": px(b.low + b.deltaOpen), "h": px(b.low + b.deltaHigh), "l": px(b.low), "c": px(b.low + b.deltaClose)})
    return out


def public(acct: dict) -> dict:
    return {k: v for k, v in acct.items() if not k.startswith("_")}


# ── The routes ──────────────────────────────────────────────────────────────
class ServerRequest:
    """A request the server makes for one user (apex_follow.py for members, apex_bridge.py for the owner), so that a
    trade placed goes through the same checks as one they place themselves. It is made here only: nothing a browser sends
    can become one. It is pinned to the chosen account, whatever account their app shows now. Live real-money accounts
    are refused unless allow_live=True AND cfg.is_live_owner(user) is True."""

    def __init__(self, app, host, origin, user, account, data=None, query=None, *, allow_live: bool = False):
        self.app, self.user, self.account = app, user, str(account)
        self.allow_live = bool(allow_live)
        self.headers, self.cookies, self.query_params = {"host": host, "origin": origin}, {}, dict(query or {})
        self.state, self._data = SimpleNamespace(), dict(data or {})

    async def json(self):
        return self._data


def install(app, session_user, env, *, data=Path("/var/data"), require_mount=True, gateway=None):
    cfg = Config.read(env, data, require_mount=require_mount)
    if cfg is None:
        return None
    store = Store(cfg)
    gw = gateway(cfg) if gateway else Gateway(cfg)
    locks: dict[str, asyncio.Lock] = {}
    hits: dict[tuple, list] = {}
    host = urlsplit(cfg.origin).netloc.lower()
    secure = cfg.origin.startswith("https://")

    def reply(data, status=200, **extra):
        return JSONResponse(data, status_code=status, headers={**NO_STORE, **extra})

    def who(req: Request, *, write=False):
        if req.headers.get("host", "").lower() != host:
            return None, reply({"error": "Wrong address for cTrader trading."}, 403)
        ours = isinstance(req, ServerRequest)
        user = req.user if ours else session_user(req)
        if not user or not user.get("id"):
            return None, reply({"error": "Sign in to PROTrader first."}, 401)
        if write and req.headers.get("origin") != cfg.origin:
            return None, reply({"error": "Request refused."}, 403)
        req.state.ctr_live_owner = ((not ours) or bool(getattr(req, "allow_live", False))) and cfg.is_live_owner(user)      # decided per request, never cached
        return str(user["id"]), None

    def limited(uid, kind, per_minute):
        now = time.monotonic()
        q = [t for t in hits.get((uid, kind), []) if now - t < 60]
        if len(q) >= per_minute:
            hits[(uid, kind)] = q
            return True
        q.append(now)
        hits[(uid, kind)] = q
        return False

    def rate(req, kind):
        """APEX's work for a member has its own allowance, so it never uses up theirs."""
        return "apex_" + kind if isinstance(req, ServerRequest) else kind

    async def body(req):
        try:
            data = await req.json()
        except Exception:
            raise Blocked("The request could not be read.") from None
        if not isinstance(data, dict) or len(json.dumps(data)) > 4000:
            raise Blocked("The request could not be read.")
        return data

    def account_entry(row, account):
        return next((a for a in json.loads(row["accounts"]) if a["id"] == account), None)

    _state_cache: dict[tuple[str, str, bool], tuple[float, dict]] = {}
    _STATE_COALESCE_SEC = 2.0
    _STATE_FALLBACK_SEC = 30.0
    _STATE_CACHE_MAX = 64

    def _clear_state_cache(uid_str: str) -> None:
        for k in [k for k in _state_cache if k[0] == uid_str]:
            _state_cache.pop(k, None)

    def _save_state_cache(key: tuple[str, str, bool], payload: dict) -> None:
        _state_cache[key] = (time.monotonic(), copy.deepcopy(payload))
        if len(_state_cache) > _STATE_CACHE_MAX:
            for k in sorted(_state_cache, key=lambda kk: _state_cache[kk][0])[:len(_state_cache) - _STATE_CACHE_MAX]:
                _state_cache.pop(k, None)

    def _is_dropped_socket(exc: BaseException) -> bool:
        if isinstance(exc, (OSError, asyncio.IncompleteReadError, TimeoutError)):
            return True
        if isinstance(exc, Blocked):
            msg = str(exc).lower()
            return ("ended this connection" in msg) or ("disconnected this account session" in msg)
        return False

    async def _ensure_fresh_access(uid_str: str, row) -> str:
        if row["expires"] - time.time() >= 3 * 86400:
            return store.tokens(row)["access"]
        async with locks.setdefault("refresh:" + uid_str, asyncio.Lock()):      # a refresh token is used once
            now_row = store.grant(uid_str)
            row = now_row if now_row and not now_row["invalid"] else row
            tokens = store.tokens(row)
            if row["expires"] - time.time() < 3 * 86400:
                try:
                    fresh = await asyncio.to_thread(gw.refresh, tokens["refresh"])
                except Blocked:
                    if row["expires"] <= time.time():
                        _clear_state_cache(uid_str)
                        store.invalidate(uid_str)
                        raise Reconnect("Your cTrader permission expired. Connect again.") from None
                else:
                    store.replace_tokens(uid_str, row["encrypted"], fresh)
                    _clear_state_cache(uid_str)
                    tokens = fresh
            return tokens["access"]

    async def access_for(uid, req):
        """Access token, selected account and whether it is live; refreshes the token when near expiry.
        A live account is usable only while this request's user is the configured owner."""
        row = store.grant(uid)
        if not row or row["invalid"]:
            raise Reconnect("Connect your cTrader account first.")
        account = req.account if isinstance(req, ServerRequest) else row["selected"]
        if not account:
            raise Blocked("Choose which cTrader account to trade.")
        entry = account_entry(row, account)
        if entry is None and isinstance(req, ServerRequest):
            raise Blocked("That demo account is no longer connected.")
        live = bool((entry or {}).get("live"))
        if live and not getattr(req.state, "ctr_live_owner", False):
            raise Blocked("Live cTrader accounts are not available on this PROTrader account.")
        access = await _ensure_fresh_access(uid, row)
        return access, account, live

    async def guarded(uid, fn, req=None, *, mutates=False):
        # APEX's work for a member has a line of its own, so the member's own order (Direct above all) never waits for it.
        lock = locks.setdefault("apex:" + uid if isinstance(req, ServerRequest) else uid, asyncio.Lock())
        async with lock:
            try:
                res = await fn()
                if mutates:
                    _clear_state_cache(uid)
                return res
            except Reconnect as e:
                _clear_state_cache(uid)
                if hasattr(gw, "evict"):
                    await gw.evict()
                store.invalidate(uid)
                return reply({"error": str(e), "reconnect": True}, 409)
            except Blocked as e:
                return reply({"error": str(e)}, 409)
            except (OSError, asyncio.IncompleteReadError, TimeoutError):
                return reply({"error": "cTrader could not be reached. Nothing was changed; try again."}, 502)

    # ── connection ──
    @app.get(API + "/status", include_in_schema=False)
    def status(req: Request):
        uid, bad = who(req)
        if bad:
            return bad
        row = store.grant(uid)
        if not row:
            return reply({"enabled": True, "env": "demo", "liveAllowed": req.state.ctr_live_owner,
                          "connected": False, "accounts": [], "selected": None})
        owner = req.state.ctr_live_owner
        accounts = [a for a in json.loads(row["accounts"]) if owner or not a.get("live")]
        selected = row["selected"] if any(a["id"] == row["selected"] for a in accounts) else None
        return reply({"enabled": True, "env": "demo", "liveAllowed": owner, "connected": not row["invalid"],
                      "reconnect": bool(row["invalid"]), "accounts": accounts if not row["invalid"] else [],
                      "selected": selected if not row["invalid"] else None})

    @app.post(API + "/connect", include_in_schema=False)
    async def connect(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, "connect", 6):
            return reply({"error": "Too many attempts. Wait a minute."}, 429)
        try:
            data = await body(req)
        except Blocked as e:
            return reply({"error": str(e)}, 400)
        back = data.get("back") if data.get("back") in RETURN_PATHS else "/mobile"
        state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        store.start(uid, req.cookies.get("pt_session", ""), state, nonce, back)
        url = "https://id.ctrader.com/my/settings/openapi/grantingaccess/?" + urlencode({
            "client_id": cfg.client_id, "redirect_uri": cfg.origin + CALLBACK,
            "scope": "trading", "state": state, "product": "web"})
        res = reply({"url": url})
        res.set_cookie(ATTEMPT_COOKIE, nonce, max_age=600, httponly=True, secure=secure,
                       samesite="lax", path=API)
        store.audit(uid, None, "connect_started")
        return res

    @app.get(CALLBACK, include_in_schema=False)
    async def callback(req: Request):
        def back_to(path, outcome):
            r = RedirectResponse(f"{path}?ctrader={outcome}", status_code=303,
                                 headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
            r.delete_cookie(ATTEMPT_COOKIE, path=API)
            return r
        uid, bad = who(req)
        if bad:
            return back_to("/mobile", "signin")
        q = req.query_params
        state, code = q.get("state", ""), q.get("code", "")
        path = store.claim(uid, req.cookies.get("pt_session", ""), state, req.cookies.get(ATTEMPT_COOKIE))
        if path is None:
            return back_to("/mobile", "retry")
        if q.get("error") or not code or len(code) > 2048:
            store.audit(uid, None, "connect_declined")
            return back_to(path, "declined")
        try:
            tokens = await asyncio.to_thread(gw.exchange, code)
            accounts = await gw.accounts(tokens["access"], include_live=req.state.ctr_live_owner)
        except Blocked as e:
            store.audit(uid, None, "connect_refused", e)
            return back_to(path, "viewonly" if "view-only" in str(e) else "failed")
        except Exception:
            store.audit(uid, None, "connect_failed")
            return back_to(path, "failed")
        if not accounts:
            store.audit(uid, None, "connect_no_demo")
            return back_to(path, "nodemo")
        store.save_grant(uid, tokens, accounts)
        store.audit(uid, None, "connected", f"{sum(not a['live'] for a in accounts)} demo, {sum(a['live'] for a in accounts)} live")
        return back_to(path, "connected")

    @app.post(API + "/select", include_in_schema=False)
    async def select(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        try:
            account = str((await body(req)).get("account", ""))
        except Blocked as e:
            return reply({"error": str(e)}, 400)
        row = store.grant(uid)
        entry = account_entry(row, account) if row else None
        if entry and entry.get("live") and not req.state.ctr_live_owner:
            return reply({"error": "That account is not one you connected."}, 403)
        if not store.select(uid, account):
            return reply({"error": "That account is not one you connected."}, 403)
        _clear_state_cache(uid)
        store.audit(uid, account, "selected_live" if entry and entry.get("live") else "selected")
        return reply({"selected": account, "live": bool(entry and entry.get("live"))})

    @app.post(API + "/disconnect", include_in_schema=False)
    async def disconnect(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        row = store.grant(uid)
        _clear_state_cache(uid)
        if row and hasattr(gw, "evict"):
            for acct_row in json.loads(row["accounts"] or "[]"):
                await gw.evict(acct_row.get("id"), acct_row.get("live"))
        store.disconnect(uid)
        store.audit(uid, None, "disconnected")
        return reply({"connected": False})

    # ── watching ──
    @app.get(API + "/state", include_in_schema=False)
    async def state(req: Request):
        uid, bad = who(req)
        if bad:
            return bad
        if limited(uid, rate(req, "state"), 40):
            return reply({"error": "Refreshing too often."}, 429)
        history = req.query_params.get("day") == "1"

        async def run():
            access, account, live = await access_for(uid, req)
            cache_key = (uid, str(account), bool(live))
            pending = store.unresolved(uid, account)

            async def _read_once(use_pool: bool):
                async with gw.open(access, account, live=live, pooled=use_pool) as s:
                    acct = await read_account(gw, s, with_history=history)
                    pend = store.unresolved(uid, account)
                    if pend:
                        await settle(uid, account, s, acct, pend)
                    out = public(acct)
                    out["live"] = bool(live)
                    meta_by_pos: dict[str, dict] = {}
                    for rv in store.sent_reviews(uid, str(account)):
                        try:
                            flds = json.loads(rv["fields"])
                            pln = json.loads(rv["plan"])
                        except (TypeError, ValueError):
                            continue
                        meta_by_pos[str(rv["position"])] = {
                            "tf": _clean_tf(flds.get("tf")) or None,
                            "sl0": float(pln["stop"]) if pln.get("stop") else None,
                            "tp0": float(pln["target"]) if pln.get("target") else None,
                            "risk0": float(pln["risk"]) if pln.get("risk") else None,
                            "decisionId": flds.get("decision_id"),
                        }
                    for pos in out.get("positions") or []:
                        meta = meta_by_pos.get(str(pos.get("id") or ""))
                        if meta:
                            if meta["tf"]:
                                pos["tf"] = meta["tf"]
                            pos["sl0"] = meta["sl0"]
                            pos["tp0"] = meta["tp0"]
                            pos["risk0"] = meta["risk0"]
                            if meta["decisionId"]:
                                pos["decisionId"] = meta["decisionId"]
                            if (pos.get("rMultiple") is None or pos.get("atBreakeven")) and meta["risk0"] and meta["risk0"] > 0:
                                pos["rMultiple"] = round(float(pos["pnl"]) / float(meta["risk0"]), 2)
                    out["checking"] = [{"review": r["id"], "since": r["dispatched"]} for r in store.unresolved(uid, account)]
                    out["limits"] = {"perTradePct": float(MAX_RISK_PCT), "openPct": float(OPEN_RISK_PCT),
                                     "dailyLossPct": float(DAILY_LOSS_PCT), "maxLosses": MAX_LOSSES}
                    hooks = _get_prop_hooks(getattr(req, "app", None))
                    on_state = hooks.get("on_state") if hooks else None
                    if callable(on_state):
                        try:
                            on_state(uid=uid, broker_account_id=str(account), live=bool(live), state=out)
                        except Exception:
                            pass
                    return out

            try:
                out = await _read_once(True)
            except Exception as first_exc:
                if not _is_dropped_socket(first_exc):
                    raise
                if hasattr(gw, "evict"):
                    await gw.evict(account, live)
                try:
                    out = await _read_once(False)
                except Exception as second_exc:
                    if _is_dropped_socket(second_exc):
                        hit_fb = _state_cache.get(cache_key)
                        if hit_fb and not pending and (time.monotonic() - hit_fb[0]) < _STATE_FALLBACK_SEC:
                            fb = copy.deepcopy(hit_fb[1])
                            fb["cached"] = True
                            return reply(fb)
                    raise
            _save_state_cache(cache_key, out)
            return reply(out)
        return await guarded(uid, run, req)

    async def settle(uid, account, s, acct, pending):
        """Look up orders whose send had no conclusive answer, in cTrader's records only."""
        from ctrader_proto import OpenApiMessages_pb2 as p
        tr, rec, table, digits = acct["_raw"]
        for r in pending:
            cid = "pt" + r["id"][:24]
            plan = json.loads(r["plan"])
            pos = [x for x in rec.position if x.tradeData.label == cid or x.positionId == (r["position"] or -1)]
            if pos:
                store.mark(r["id"], "filled", position=pos[0].positionId,
                           result={"state": "filled", "position": str(pos[0].positionId),
                                   "price": float(pos[0].price) if pos[0].HasField("price") else None})
                continue
            orders = [o for o in rec.order if cid in (o.clientOrderId, o.tradeData.label)]
            if orders:
                store.mark(r["id"], "working", broker_order=orders[0].orderId,
                           result={"state": "working", "order": str(orders[0].orderId)})
                continue
            since = int((r["dispatched"] or r["created"]) * 1000) - 5000
            hist = await s.request(p.ProtoOAOrderListReq(ctidTraderAccountId=s.account, fromTimestamp=since,
                                                         toTimestamp=now_ms()), p.ProtoOAOrderListRes)
            mine = [o for o in hist.order if cid in (o.clientOrderId, o.tradeData.label)]
            if mine:
                o = mine[-1]
                filled = o.HasField("executedVolume") and o.executedVolume > 0
                state = "filled_closed" if filled else "not_filled"
                store.mark(r["id"], state, broker_order=o.orderId, result={"state": state, "order": str(o.orderId)})
            elif time.time() - (r["dispatched"] or r["created"]) > 120:
                store.mark(r["id"], "not_found", result={"state": "not_found"})
            else:
                store.mark(r["id"], "checking")

    @app.get(API + "/history", include_in_schema=False)
    async def history(req: Request):
        uid, bad = who(req)
        if bad:
            return bad
        if limited(uid, rate(req, "history"), 10):
            return reply({"error": "Refreshing too often."}, 429)
        raw_days = req.query_params.get("days", "7")
        try:
            days = max(1, min(90, int(raw_days or 7)))
        except (TypeError, ValueError):
            return reply({"error": "days must be a whole number between 1 and 90."}, 400)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            access, account, live = await access_for(uid, req)
            async def _hist_once(use_pool: bool):
                async with gw.open(access, account, live=live, pooled=use_pool) as s:
                    table = await gw.symbols(s)
                    end = now_ms()
                    return await deal_rows(s, table, end - days * 86400000, end)
            try:
                rows, more = await _hist_once(True)
            except Exception as first_exc:
                if not _is_dropped_socket(first_exc):
                    raise
                if hasattr(gw, "evict"):
                    await gw.evict(account, live)
                rows, more = await _hist_once(False)
            store.save_deals(uid, str(account), rows)
            tf_by_pos: dict[str, str] = {}
            for rv in store.sent_reviews(uid, str(account)):
                try:
                    flds = json.loads(rv["fields"])
                except (TypeError, ValueError):
                    continue
                tf_v = _clean_tf(flds.get("tf"))
                if tf_v:
                    tf_by_pos[str(rv["position"])] = tf_v
            for row in rows:
                tf_v = tf_by_pos.get(row.get("position") or "")
                if tf_v:
                    row["tf"] = tf_v
            return reply({"deals": rows, "more": more})
        return await guarded(uid, run, req)

    async def deal_rows(s, table, start, end):
        from ctrader_proto import OpenApiMessages_pb2 as p
        deals = await s.request(p.ProtoOADealListReq(ctidTraderAccountId=s.account, fromTimestamp=start,
                                toTimestamp=end, maxRows=500), p.ProtoOADealListRes)
        rows = []
        for d in sorted(deals.deal, key=lambda x: -x.executionTimestamp):
            if d.dealStatus not in (2, 3):     # FILLED, PARTIALLY_FILLED
                continue
            name = (table.get(d.symbolId) or {}).get("name") or str(d.symbolId)
            row = {"deal": str(d.dealId), "position": str(d.positionId), "symbol": name,
                   "app": app_symbol_for(name), "side": "buy" if d.tradeSide == 1 else "sell",
                   "volume": d.filledVolume, "price": float(d.executionPrice) if d.HasField("executionPrice") else None,
                   "time": d.executionTimestamp, "kind": "fill", "fromApp": bool(CID.match(d.label or ""))}
            if d.HasField("closePositionDetail"):
                c = d.closePositionDetail
                md = c.moneyDigits if c.HasField("moneyDigits") else 2
                row.update(kind="close", entry=float(c.entryPrice), side="sell" if d.tradeSide == 1 else "buy",
                           pnl=float(money(c.grossProfit + c.swap - abs(c.commission) - abs(c.pnlConversionFee), md)),
                           gross=float(money(c.grossProfit, md)), swap=float(money(c.swap, md)),
                           commission=float(money(abs(c.commission), md)), fee=float(money(abs(c.pnlConversionFee), md)))
            rows.append(row)
        return rows, bool(deals.hasMore)

    @app.get(API + "/journal", include_in_schema=False)
    async def journal(req: Request):
        """Every closed cTrader trade this app has seen for the chosen account, with the plan behind
        each order sent from PROTrader (stop, target, risk, checked price, send time). Read-only."""
        uid, bad = who(req)
        if bad:
            return bad
        if limited(uid, "journal", 10):
            return reply({"error": "Refreshing too often."}, 429)

        req_acct = (req.query_params.get("account") or "").strip()
        cached_only = req.query_params.get("cached") == "1"

        async def run():
            if req_acct:
                row = store.grant(uid)
                if not row or row["invalid"]:
                    raise Reconnect("Connect your cTrader account first.")
                entry = account_entry(row, req_acct)
                if entry is None:
                    raise Blocked("Requested cTrader account is not linked.")
                live = bool(entry.get("live"))
                if live and not getattr(req.state, "ctr_live_owner", False):
                    raise Blocked("Live cTrader accounts are not available on this PROTrader account.")
                acct = str(req_acct)
                access = await _ensure_fresh_access(uid, row)
            else:
                access, account, live = await access_for(uid, req)
                acct = str(account)
            more = False
            days = 90 if cached_only else (7 if store.deals(uid, acct) else 90)
            if not cached_only:
                async with gw.open(access, acct, live=live) as s:
                    table = await gw.symbols(s)
                    end = now_ms()
                    rows, more = await deal_rows(s, table, end - days * 86400000, end)
                    store.save_deals(uid, acct, rows)
            plans = {}
            for rv in store.sent_reviews(uid, acct):
                try:
                    plan, fields = json.loads(rv["plan"]), json.loads(rv["fields"])
                except (TypeError, ValueError):
                    continue
                plans[str(rv["position"])] = {
                    "sl0": float(plan["stop"]) if plan.get("stop") else None,
                    "tp0": float(plan["target"]) if plan.get("target") else None,
                    "risk0": float(plan["risk"]) if plan.get("risk") else None,
                    "riskPct": float(plan["risk_pct"]) if plan.get("risk_pct") else None,
                    "lots": plan.get("lots"),
                    "check": {"price": float(plan["base_price"]) if plan.get("base_price") else None,
                              "checkedAt": int(rv["created"] * 1000),
                              "sentAt": int(rv["dispatched"] * 1000) if rv["dispatched"] else None},
                    "tf": _clean_tf(fields.get("tf")) or None,
                    "decisionId": fields.get("decision_id"),
                }
            return reply({"account_id": acct, "deals": store.deals(uid, acct), "positions": plans, "live": bool(live), "more": more, "days": days})
        return await guarded(uid, run, req)

    @app.get(API + "/bars", include_in_schema=False)
    async def bars(req: Request):
        """The broker's own candles around a closed trade, for the trade review's replay. Read-only:
        cTrader fills and cTrader candles share one price, which another feed's candles do not."""
        uid, bad = who(req)
        if bad:
            return bad
        if limited(uid, "bars", 20):
            return reply({"error": "Loading too often. Try again in a minute."}, 429)
        q = req.query_params
        name, gran, acct = str(q.get("symbol") or "")[:60], str(q.get("gran") or ""), str(q.get("account") or "")
        try:
            start, end = int(q.get("start") or 0), int(q.get("end") or 0)
        except ValueError:
            start = end = 0
        now = int(time.time())
        end = min(end, now)
        if gran not in BAR_PERIODS or not name or not 0 < start < end or (end - start) // int(gran) > 5000:
            return reply({"error": "That part of the chart cannot be loaded."}, 400)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            row = store.grant(uid)
            if not row or row["invalid"]:
                raise Reconnect("Connect your cTrader account first.")
            entry = account_entry(row, acct)
            if entry is None:
                raise Blocked("Requested cTrader account is not linked.")
            live = bool(entry.get("live"))
            if live and not getattr(req.state, "ctr_live_owner", False):
                raise Blocked("Live cTrader accounts are not available on this PROTrader account.")
            access = await _ensure_fresh_access(uid, row)
            async with gw.open(access, acct, live=live) as s:
                table = await gw.symbols(s)
                sid = next((k for k, v in table.items() if v["name"] == name), None)
                if sid is None:
                    raise Blocked("That market is not on this cTrader account.")
                digits = int((await gw.details(s, [sid]))[sid].digits)
                span = 300_000 if int(gran) <= 300 else 20_000_000       # the longest stretch cTrader answers at once
                got, upto = {}, end
                for _ in range(8):                       # newest first; a long range comes in parts
                    frm = max(start, upto - span)
                    res = await s.request(p.ProtoOAGetTrendbarsReq(
                        ctidTraderAccountId=s.account, symbolId=sid, period=BAR_PERIODS[gran],
                        fromTimestamp=frm * 1000, toTimestamp=upto * 1000), p.ProtoOAGetTrendbarsRes, timeout=15)
                    if res.HasField("symbolId") and res.symbolId != sid:
                        raise Blocked("cTrader answered for another market.")
                    fresh = [b for b in read_bars(res.trendbar, digits, start, end) if b["t"] not in got]
                    got.update({b["t"]: b for b in fresh})
                    upto = min(b["t"] for b in fresh) if res.hasMore and fresh else frm
                    if upto <= start:
                        break
                return reply({"bars": [got[t] for t in sorted(got)], "digits": digits, "gran": int(gran)})
        return await guarded(uid, run, req)

    # ── trading ──
    async def risk_view(s, intent=None):
        acct = await read_account(gw, s, with_history=True, with_quotes=False)
        tr = acct["_raw"][0]
        cache = {}
        risk, bare = await open_risk(gw, s, acct, tr.depositAssetId, cache)
        start = D(str(acct["startBalance"]))
        snap = Account(D(str(acct["equity"])), D(str(acct["balance"])), max(start, D("0.01")),
                       acct["lossesToday"], risk, bare, acct["currency"])
        return acct, snap, cache

    async def size_intent(s, intent, alone=False):
        acct, snap, cache = await risk_view(s)
        table = acct["_raw"][2]
        sym_row = resolve_symbol(intent.app_symbol, intent.label, table)
        if alone and any(x["symbolId"] == sym_row["id"] for x in acct["positions"] + acct["orders"]):
            # On a netting account a second trade would mix with the first, and closing one would close part of the other.
            raise Blocked(f"There is already a trade or order on {intent.label or sym_row['name']} in this account.")
        sym = (await gw.details(s, [sym_row["id"]]))[sym_row["id"]]
        prices = await s.quotes([sym_row["id"]])
        bid, ask = prices[sym_row["id"]]
        rate = await conversion_rate(gw, s, sym_row["quote"], acct["_raw"][0].depositAssetId, cache)
        plan = plan_order(intent, snap, sym, bid, ask, rate)
        plan["broker_symbol"] = sym_row["name"]
        plan["_snap"] = snap
        realized = float(acct.get("realizedToday") or 0)
        plan["_day"] = {"opened": acct.get("openedToday") or [], "start": acct.get("startBalance"),
                        "realized": realized, "net": realized + float(acct["equity"]) - float(acct["balance"])}
        return plan

    def _ask_day(req: Request, uid: str, account: str, facts: dict | None, reason: str) -> dict | None:
        """The trader's own limits for this ticket order. Raises Blocked when their lock holds."""
        gate = _get_day_hooks(getattr(req, "app", None)).get("gate")
        if gate is None or facts is None:
            return None
        hit = gate(uid, str(account), facts, reason)
        if hit and hit.get("block"):
            raise Blocked(hit["message"])
        return hit

    def _run_prop_gate(req: Request, uid: str, account: str, intent: Intent, plan: dict, snap) -> dict | None:
        gate = _get_prop_hooks(getattr(req, "app", None)).get("gate")
        if gate is None:
            return None
        lots_val = float(plan["lots"]) if plan.get("lots") else float(D(plan["volume"]) / 10_000_000)
        risk_val = float(plan.get("risk") or 0)
        prop_order = {
            "symbol": plan.get("broker_symbol") or intent.app_symbol,
            "side": intent.side,
            "order_type": intent.kind,
            "lots": lots_val,
            "entry_price": float(plan["entry"]),
            "stop_loss": float(plan["stop"]),
            "take_profit": float(plan["target"]) if plan.get("target") else None,
            "digits": int(plan.get("digits", 5)),
            "loss_per_lot": (risk_val / lots_val) if lots_val > 0 and risk_val > 0 else None,
            "min_lot_size": 0.01,
            "lot_step": 0.01,
        }
        return gate(uid, str(account), prop_order, snap=snap)

    @app.post(API + "/review", include_in_schema=False)
    async def review(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "review"), 20):
            return reply({"error": "Too many order checks. Wait a moment."}, 429)

        async def run():
            data = await body(req)
            intent = Intent.parse(data)
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            tf = _clean_tf(data.get("tf") or data.get("timeframe"))
            access, account, live = await access_for(uid, req)
            mode_str = "live" if live else "demo"
            nw_block = (
                risk_policy.check_news_week_block(intent.app_symbol, intent.side)
                or risk_policy.check_news_week_block(intent.label, intent.side)
            )
            if nw_block:
                _dna_event(uid, "order_blocked_news_week", decision_id=decision_id,
                           symbol=intent.app_symbol, side=intent.side, payload={"stage": "review"},
                           account_mode=mode_str)
                raise Blocked(nw_block)
            async with gw.open(access, account, live=live) as s:
                plan = await size_intent(s, intent, alone=isinstance(req, ServerRequest))
            snap = plan.pop("_snap", None)
            day_reason = str(data.get("dayReason") or "").strip()[:200]
            day_hit = _ask_day(req, uid, account, plan.pop("_day", None), day_reason)
            nw_broker_block = risk_policy.check_news_week_block(plan.get("broker_symbol", ""), intent.side)
            if nw_broker_block:
                _dna_event(uid, "order_blocked_news_week", decision_id=decision_id,
                           symbol=plan.get("broker_symbol"), side=intent.side, payload={"stage": "review"},
                           account_mode=mode_str)
                raise Blocked(nw_broker_block)
            prop_res = _run_prop_gate(req, uid, account, intent, plan, snap)
            if prop_res and prop_res.get("decision") == "BLOCK":
                raise Blocked(prop_res.get("message") or "Order blocked by Prop Mode rules.")
            plan["live"] = live
            rid = secrets.token_hex(16)
            fields_dict = intent.as_dict()
            if decision_id:
                fields_dict["decision_id"] = decision_id
            if tf:
                fields_dict["tf"] = tf
            if day_hit and day_reason:
                fields_dict["day_reason"] = day_reason
            store.add_review(rid, uid, account, fields_dict, plan)
            store.audit(uid, account, "live_reviewed" if live else "reviewed",
                        f"{intent.side} {plan['broker_symbol']} vol {plan['volume']}")
            out = {"review": rid, "expires": REVIEW_TTL, **{k: v for k, v in plan.items()
                   if k not in ("relative_stop", "relative_target", "slippage_points")}}
            if prop_res:
                out["prop"] = prop_res
            if day_hit:
                out["day"] = {"ids": day_hit.get("ids") or []}
            return reply(out)
        return await guarded(uid, run, req)

    @app.post(API + "/send", include_in_schema=False)
    async def send(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "send"), 12):
            return reply({"error": "Too many orders. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
            data = await body(req)
            rid = str(data.get("review", ""))
            if not re.fullmatch(r"[0-9a-f]{32}", rid):
                raise Blocked("That order check was not found. Check the order again.")
            access, account, live = await access_for(uid, req)
            if live and data.get("confirmReal") is not True:
                # Checked before the review is spent, so the owner can still tick the box and send.
                raise Blocked("This is your real-money account: tick the confirmation before sending.")
            fields, reviewed = store.take_review(rid, uid, account)
            decision_id = _clean_decision_id(
                data.get("decisionId") or data.get("decision_id") or fields.get("decision_id")
            )
            mode_str = "live" if live else "demo"
            if bool(reviewed.get("live")) != live:
                store.mark(rid, "refused", result={"state": "refused"})
                raise Blocked("The account changed since the check. Check the order again.")
            try:
                intent = Intent.parse({"symbol": fields["app_symbol"], "label": fields["label"],
                                       "side": fields["side"], "type": fields["kind"],
                                       "price": fields["entry"], "entryRef": fields["entry"], "sl": fields["stop"],
                                       "tp": fields["target"], "riskPct": fields["risk_pct"],
                                       "lots": fields.get("lots"),
                                       "quick": bool(fields.get("quick"))})
                nw_block = (
                    risk_policy.check_news_week_block(intent.app_symbol, intent.side)
                    or risk_policy.check_news_week_block(intent.label, intent.side)
                    or risk_policy.check_news_week_block(reviewed.get("broker_symbol", ""), intent.side)
                )
                if nw_block:
                    store.mark(rid, "refused", result={"state": "refused", "reason": nw_block})
                    _dna_event(uid, "order_blocked_news_week", decision_id=decision_id,
                               symbol=reviewed.get("broker_symbol") or intent.app_symbol, side=intent.side,
                               payload={"stage": "send", "review": rid}, account_mode=mode_str)
                    raise Blocked(nw_block)
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    # Re-check against the account as it is now; never send more than was reviewed.
                    plan = await size_intent(s, intent, alone=isinstance(req, ServerRequest))
                    snap = plan.pop("_snap", None)
                    try:
                        day_hit = _ask_day(req, uid, account, plan.pop("_day", None), str(fields.get("day_reason") or ""))
                    except Blocked as e:
                        store.mark(rid, "refused", result={"state": "refused", "reason": str(e)})
                        raise
                    if plan["symbol_id"] != reviewed["symbol_id"] or plan["volume"] < reviewed["volume"]:
                        store.mark(rid, "refused", result={"state": "refused"})
                        raise Blocked("The account or price changed since the check. Check the order again.")
                    plan["volume"] = reviewed["volume"]
                    prop_res = _run_prop_gate(req, uid, account, intent, plan, snap)
                    if prop_res and prop_res.get("decision") == "BLOCK":
                        store.mark(rid, "refused", result={"state": "refused", "reason": prop_res.get("message")})
                        raise Blocked(prop_res.get("message") or "Order blocked by Prop Mode rules.")
                    cid = "pt" + rid[:24]
                    side = m.BUY if intent.side == "buy" else m.SELL
                    common = dict(ctidTraderAccountId=s.account, symbolId=plan["symbol_id"], tradeSide=side,
                                  volume=plan["volume"], label=cid, clientOrderId=cid,
                                  comment=COMMENT + " APEX" if isinstance(req, ServerRequest) else COMMENT)
                    if intent.kind == "market":
                        extra = {"relativeTakeProfit": plan["relative_target"]} if plan["relative_target"] else {}
                        order = p.ProtoOANewOrderReq(**common, orderType=m.MARKET_RANGE,
                                                     timeInForce=m.IMMEDIATE_OR_CANCEL,
                                                     baseSlippagePrice=float(plan["base_price"]),
                                                     slippageInPoints=plan["slippage_points"],
                                                     relativeStopLoss=plan["relative_stop"], **extra)
                    else:
                        extra = {"takeProfit": float(plan["target"])} if plan["target"] else {}
                        kw = {"limitPrice": float(plan["entry"])} if intent.kind == "limit" else {"stopPrice": float(plan["entry"])}
                        order = p.ProtoOANewOrderReq(**common, orderType=m.LIMIT if intent.kind == "limit" else m.STOP,
                                                     timeInForce=m.GOOD_TILL_CANCEL, stopLoss=float(plan["stop"]),
                                                     **kw, **extra)
                    def ours(e):
                        return cid in (e.order.clientOrderId, e.order.tradeData.label) and not e.order.closingOrder
                    store.mark(rid, "sending", dispatched=time.time())
                    store.audit(uid, account, "live_sent" if live else "sent",
                                f"{intent.side} {plan['broker_symbol']} vol {plan['volume']}")
                    outcome, e = await s.execute(order, ours)
            except Blocked:
                if (store.review(rid, uid) or {}).get("state") == "sending" and not (store.review(rid, uid) or {}).get("dispatched"):
                    store.mark(rid, "refused", result={"state": "refused"})
                raise
            result = {"state": outcome, "symbol": plan["broker_symbol"], "volume": plan["volume"], "lots": plan["lots"],
                      "live": live}
            if outcome == "filled" and e is not None and e.HasField("position"):
                pos = e.position
                result.update(position=str(pos.positionId),
                              price=float(pos.price) if pos.HasField("price") else None,
                              sl=float(pos.stopLoss) if pos.HasField("stopLoss") else None,
                              tp=float(pos.takeProfit) if pos.HasField("takeProfit") and pos.takeProfit else None)
                if not pos.HasField("stopLoss") or not pos.stopLoss:
                    result["warning"] = "cTrader filled the order but reports no stop on it. Set one now."
                store.mark(rid, "filled", position=pos.positionId, broker_order=e.order.orderId, result=result)
            elif outcome == "working":
                result.update(order=str(e.order.orderId))
                store.mark(rid, "working", broker_order=e.order.orderId, result=result)
            elif outcome in ("rejected", "done"):
                reason = (str(e) if isinstance(e, Blocked) else
                          str(broker_error(e.errorCode)) if e is not None and e.HasField("errorCode") else
                          "cTrader did not fill the order.")
                result.update(state="rejected", reason=reason)
                store.mark(rid, "rejected", result=result)
            else:
                result.update(state="checking", review=rid,
                              reason="cTrader has not confirmed yet. It is being looked up; the order is not sent again.")
                store.mark(rid, "checking", result=result)
            store.audit(uid, account, "result", result["state"])
            if day_hit and result["state"] in ("filled", "working"):
                note = _get_day_hooks(getattr(req, "app", None)).get("note")
                if note is not None:
                    note(uid, str(account), day_hit)
            send_ev = (
                "order_filled" if result["state"] == "filled"
                else "order_rejected" if result["state"] == "rejected"
                else "order_send"
            )
            _dna_event(uid, send_ev, decision_id=decision_id, symbol=plan["broker_symbol"], side=intent.side,
                       payload={"state": result["state"], "review": rid, "volume": plan["volume"],
                                "lots": plan["lots"], "position": result.get("position"), "order": result.get("order"),
                                "price": result.get("price"), "sl": result.get("sl"), "tp": result.get("tp")},
                       account_mode=mode_str)
            if result["state"] in ("filled", "working"):
                on_exec = _get_prop_hooks(getattr(req, "app", None)).get("on_execution")
                if on_exec is not None:
                    try:
                        on_exec(uid, str(account), result)
                    except Exception:
                        pass
            return reply(result)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/quick", include_in_schema=False)
    async def quick(req: Request):
        """Fast single-round-trip MT5-style Quick market order for personal accounts.
        Still respects live confirmReal, fat-finger maxLots, broker min/max/step & stop rules,
        and strictly enforces any Prop Mode profile linked to this exact account."""
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "send"), 20):
            return reply({"error": "Too many orders. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
            data = await body(req)
            sym_app = str(data.get("symbol") or "")
            label = str(data.get("label") or "")[:40]
            if not re.fullmatch(r"[A-Za-z0-9_]{2,32}", sym_app):
                raise Blocked("Choose a market first.")
            side_str = str(data.get("side") or "")
            if side_str not in ("buy", "sell"):
                raise Blocked("Choose Buy or Sell.")
            lots_req = number(data.get("lots"), "lot size")
            if lots_req <= 0:
                raise Blocked("Enter a lot size above 0.")
            max_lots = number(data.get("maxLots"), "max lot cap") if data.get("maxLots") not in (None, "") else None
            if max_lots is not None and lots_req > max_lots:
                raise Blocked(f"Order size {lots_req.normalize()} lots exceeds your max-lot cap ({max_lots.normalize()} lots).")
            sl_in = number(data.get("sl"), "stop loss") if data.get("sl") not in (None, "") else None
            tp_in = number(data.get("tp"), "take profit") if data.get("tp") not in (None, "") else None
            tf = _clean_tf(data.get("tf") or data.get("timeframe"))
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            # A wide safety stop, added by the server after the fill. A bad value only means no safety stop.
            try:
                safety = D(str(data.get("safetyPct") or 0))
                safety = safety if safety.is_finite() and 0 < safety <= 50 else D(0)
            except (InvalidOperation, ValueError):
                safety = D(0)

            access, account, live = await access_for(uid, req)
            mode_str = "live" if live else "demo"
            if live and data.get("confirmReal") is not True:
                raise Blocked("This is your real-money account: approve Live Quick in Quick Settings first.")

            async with gw.open(access, account, live=live, check_scope=True) as s:
                table = await gw.symbols(s)
                sym_row = resolve_symbol(sym_app, label, table)
                sym = (await gw.details(s, [sym_row["id"]]))[sym_row["id"]]
                prices = await s.quotes([sym_row["id"]])
                bid, ask = prices[sym_row["id"]]
                if sym.tradingMode != 0:
                    raise Blocked("cTrader has not enabled new orders on this market.")
                if side_str == "sell" and sym.HasField("enableShortSelling") and not sym.enableShortSelling:
                    raise Blocked("cTrader does not allow selling short on this market.")
                if not 0 <= sym.digits <= 5:
                    raise Blocked("This market's price precision is not supported yet.")
                if not 0 < sym.minVolume <= sym.maxVolume or sym.stepVolume <= 0:
                    raise Blocked("cTrader did not report valid sizes for this market.")
                lot_q = D(sym.lotSize) if sym.HasField("lotSize") and sym.lotSize > 0 else None
                if lot_q is None:
                    raise Blocked("cTrader did not report the lot size for this market.")
                req_vol = int((lots_req * lot_q).to_integral_value(rounding=ROUND_FLOOR))
                if req_vol < sym.minVolume:
                    min_lots = (D(sym.minVolume) / lot_q).normalize()
                    raise Blocked(f"Minimum lot on this market is {min_lots}.")
                volume = min(sym.maxVolume, sym.minVolume + (req_vol - sym.minVolume) // sym.stepVolume * sym.stepVolume)
                lots_actual = (D(volume) / lot_q).normalize()
                if max_lots is not None and lots_actual > max_lots:
                    raise Blocked(f"Order size {lots_actual} lots exceeds your max-lot cap ({max_lots.normalize()} lots).")

                tick = D(1).scaleb(-sym.digits)
                live_entry = ask if side_str == "buy" else bid
                sl_min = D(0)
                if sym.HasField("slDistance") and sym.slDistance:
                    sl_min = (ask * D(sym.slDistance) / 10000) if sym.distanceSetIn == 2 else (D(sym.slDistance) * tick)

                rel_stop = None
                sl_price = None
                if sl_in is not None:
                    sl_price = round_to(sl_in, tick)
                    dist = (live_entry - sl_price) if side_str == "buy" else (sl_price - live_entry)
                    if dist <= ask - bid:
                        raise Blocked("The stop is inside the spread. Move it further from the price.")
                    if sl_min > 0 and dist < sl_min:
                        raise Blocked(f"cTrader needs the stop at least {sl_min.normalize()} away on this market.")
                    rel_stop = int((dist * 100_000).to_integral_value(rounding=ROUND_HALF_EVEN))

                rel_tp = None
                tp_price = None
                if tp_in is not None:
                    tp_price = round_to(tp_in, tick)
                    rew = (tp_price - live_entry) if side_str == "buy" else (live_entry - tp_price)
                    if rew <= 0:
                        raise Blocked("The take profit must be on the profit side of the entry.")
                    rel_tp = int((rew * 100_000).to_integral_value(rounding=ROUND_HALF_EVEN))

                # Bypass Prop Mode gate when operator explicitly fires unrestricted Quick Execution
                unrestricted = data.get("unrestricted") is True
                gate = None if unrestricted else _get_prop_hooks(getattr(req, "app", None)).get("gate")
                if gate is not None:
                    acct_view = await read_account(gw, s, with_history=False, with_quotes=False)
                    snap = Account(D(str(acct_view["equity"])), D(str(acct_view["balance"])),
                                   D(str(acct_view["balance"])), 0, D(str(acct_view.get("openRisk") or 0)), (), acct_view["currency"])
                    prop_res = gate(uid, str(account), {
                        "symbol": sym_row["name"],
                        "side": side_str,
                        "order_type": "market",
                        "lots": float(lots_actual),
                        "entry_price": float(live_entry),
                        "stop_loss": float(sl_price) if sl_price is not None else None,
                        "take_profit": float(tp_price) if tp_price is not None else None,
                        "digits": sym.digits,
                        "min_lot_size": float(D(sym.minVolume) / lot_q),
                        "lot_step": float(D(sym.stepVolume) / lot_q),
                    }, snap=snap)
                    if prop_res and prop_res.get("decision") == "BLOCK":
                        raise Blocked(prop_res.get("message") or "Order blocked by Prop Mode rules.")

                cid = "ptq" + secrets.token_hex(10)
                side_enum = m.BUY if side_str == "buy" else m.SELL
                slip_pts = max(50, int((((ask - bid) * 2 + 5 * tick) / tick).to_integral_value(rounding=ROUND_CEILING)))
                extra = {}
                if rel_stop:
                    extra["relativeStopLoss"] = rel_stop
                if rel_tp:
                    extra["relativeTakeProfit"] = rel_tp
                order = p.ProtoOANewOrderReq(
                    ctidTraderAccountId=s.account,
                    symbolId=sym_row["id"],
                    tradeSide=side_enum,
                    volume=volume,
                    label=cid,
                    clientOrderId=cid,
                    comment=COMMENT + " quick",
                    orderType=m.MARKET_RANGE,
                    timeInForce=m.IMMEDIATE_OR_CANCEL,
                    baseSlippagePrice=float(live_entry),
                    slippageInPoints=slip_pts,
                    **extra,
                )

                def ours(e):
                    return cid in (e.order.clientOrderId, e.order.tradeData.label) and not e.order.closingOrder

                store.audit(uid, account, "live_quick" if live else "quick",
                            f"{side_str} {sym_row['name']} vol {volume} lots {lots_actual} sl={sl_price}")
                outcome, e = await s.execute(order, ours)

            result = {"state": outcome, "symbol": sym_row["name"], "volume": volume, "lots": str(lots_actual),
                      "live": live, "quick": True}
            if outcome == "filled" and e is not None and e.HasField("position"):
                pos = e.position
                result.update(
                    position=str(pos.positionId),
                    price=float(pos.price) if pos.HasField("price") else None,
                    sl=float(pos.stopLoss) if pos.HasField("stopLoss") and pos.stopLoss else None,
                    tp=float(pos.takeProfit) if pos.HasField("takeProfit") and pos.takeProfit else None,
                )
            elif outcome in ("rejected", "done"):
                reason = (str(e) if isinstance(e, Blocked) else
                          str(broker_error(e.errorCode)) if e is not None and e.HasField("errorCode") else
                          "cTrader did not fill the order.")
                result.update(state="rejected", reason=reason)
            _dna_event(uid, "order_filled" if result["state"] == "filled" else "order_rejected",
                       decision_id=decision_id, symbol=sym_row["name"], side=side_str,
                       payload={"state": result["state"], "quick": True, "tf": tf, "volume": volume,
                                "lots": str(lots_actual), "position": result.get("position"),
                                "price": result.get("price"), "sl": result.get("sl"), "tp": result.get("tp")},
                       account_mode=mode_str)
            if result["state"] in ("filled", "working"):
                _fire_prop_exec(req, uid, account, result)
            if result["state"] == "filled" and safety > 0 and result.get("position") and not result.get("sl"):
                # Runs on its own after this answer: a safety stop never delays, blocks or repeats an order.
                result["safety"] = "placing"
                task = asyncio.create_task(place_safety_stop(uid, access, account, live, result["position"], safety))
                safety_tasks.add(task)
                task.add_done_callback(safety_tasks.discard)
            return reply(result)
        return await guarded(uid, run, req, mutates=True)

    safety_tasks: set = set()

    async def place_safety_stop(uid, access, account, live, pid, pct):
        """Put one wide stop on a Direct position that has none: where it would lose `pct`% of equity.

        One attempt, on a position that still has no stop. It never touches a stop the trader set,
        never closes anything, and a failure is only written down: the position stays as it is.
        """
        from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
        try:
            async with gw.open(access, account, live=live) as s:
                pos, _ = await find_position(s, pid)
                if pos.HasField("stopLoss") and pos.stopLoss:
                    return "kept"
                table = await gw.symbols(s)
                sid = pos.tradeData.symbolId
                sym = (await gw.details(s, [sid]))[sid]
                tick = D(1).scaleb(-sym.digits)
                acct = await read_account(gw, s, with_history=False, with_quotes=False)
                rate = await conversion_rate(gw, s, table[sid]["quote"], acct["_raw"][0].depositAssetId, {})
                bid, ask = (await s.quotes([sid]))[sid]
                entry, buy = D(str(pos.price)), pos.tradeData.tradeSide == m.BUY
                distance = D(str(acct["equity"])) * pct / 100 / (D(pos.tradeData.volume) / 100 * rate)
                stop = round_to(entry - distance if buy else entry + distance, tick)
                gap = max(_min_stop_distance(sym, ask, tick), (ask - bid) * 2, tick)
                near = round_to(bid - gap if buy else ask + gap, tick)       # never tighter than the broker allows
                stop = min(stop, near) if buy else max(stop, near)
                if stop <= 0:                                                # the loss could never reach pct%
                    store.audit(uid, account, "safety_stop", "not needed: price cannot fall that far")
                    return "not needed"
                pos, _ = await find_position(s, pid)                         # the trader may have set one meanwhile
                if pos.HasField("stopLoss") and pos.stopLoss:
                    return "kept"
                kw = {"takeProfit": pos.takeProfit} if pos.HasField("takeProfit") and pos.takeProfit else {}
                req_ = p.ProtoOAAmendPositionSLTPReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                     stopLoss=float(stop), **kw)
                store.audit(uid, account, "safety_stop_sent", f"{pid} sl={stop}")
                outcome, _e = await s.execute(
                    req_, lambda ev: ev.HasField("position") and ev.position.positionId == pos.positionId)
                store.audit(uid, account, "safety_stop", str(outcome))
                return outcome
        except Exception as e:                       # noqa: BLE001 - nothing here may reach the trader's order flow
            store.audit(uid, account, "safety_stop", "failed: " + type(e).__name__)
            return "failed"

    async def find_position(s, pid):
        from ctrader_proto import OpenApiMessages_pb2 as p
        rec = await s.request(p.ProtoOAReconcileReq(ctidTraderAccountId=s.account), p.ProtoOAReconcileRes)
        for x in rec.position:
            if str(x.positionId) == pid:
                return x, rec
        raise Blocked("cTrader no longer has that position (it may already be closed).")

    def _fire_prop_exec(req: Request, uid: str, account: str, payload: dict) -> None:
        on_exec = _get_prop_hooks(getattr(req, "app", None)).get("on_execution")
        if on_exec is not None:
            try:
                on_exec(uid, str(account), payload)
            except Exception:
                pass

    def _min_stop_distance(sym, ref_ask: Decimal, tick: Decimal) -> Decimal:
        if sym is not None and sym.HasField("slDistance") and sym.slDistance:
            if getattr(sym, "distanceSetIn", 0) == 2:
                return max(tick, ref_ask * D(sym.slDistance) / 10000)
            return max(tick, D(sym.slDistance) * tick)
        return tick

    def parse_action_id(data: dict) -> str | None:
        raw = data.get("clientActionId") or data.get("client_action_id")
        if raw is None or raw == "":
            return None
        caid = str(raw).strip()
        if not ACTION_ID_RE.fullmatch(caid):
            raise Blocked("Invalid clientActionId.")
        return caid

    @app.post(API + "/close", include_in_schema=False)
    async def close(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "close"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            data = await body(req)
            pid = str(data.get("position", ""))
            if not pid.isdigit():
                raise Blocked("Choose a position to close.")
            req_fraction = data.get("fraction")
            req_lots = data.get("lots")
            req_volume = data.get("volume")
            if req_fraction not in (None, ""):
                try:
                    frac_dec = D(str(req_fraction))
                except InvalidOperation:
                    raise Blocked("Invalid partial close fraction.") from None
                if not (D("0") < frac_dec <= D("1")):
                    raise Blocked("Partial close fraction must be between 0 and 1.")
            else:
                frac_dec = None
            lots_dec = number(req_lots, "lots") if req_lots not in (None, "") else None
            vol_dec = number(req_volume, "volume") if req_volume not in (None, "") else None
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "close", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "position": pid, "deduplicated": True,
                                  "reason": "This close is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            mode_str = "demo"
            close_vol = 0
            remaining_vol = 0
            closed_lots = None
            remaining_lots = None
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    pos, _ = await find_position(s, pid)
                    table = await gw.symbols(s)
                    sym_name = (table.get(pos.tradeData.symbolId) or {}).get("name") or str(pos.tradeData.symbolId)
                    side_str = "buy" if pos.tradeData.tradeSide == 1 else "sell"
                    sym = (await gw.details(s, [pos.tradeData.symbolId]))[pos.tradeData.symbolId]
                    total_vol = int(pos.tradeData.volume)
                    min_vol = max(1, int(getattr(sym, "minVolume", 1) or 1))
                    step_vol = max(1, int(getattr(sym, "stepVolume", 1) or 1))
                    lot_sz = int(getattr(sym, "lotSize", 0) or 0)
                    if frac_dec is not None and frac_dec < D("1"):
                        raw_vol = int((D(total_vol) * frac_dec).to_integral_value(rounding=ROUND_FLOOR))
                    elif lots_dec is not None:
                        if lot_sz <= 0:
                            raise Blocked("cTrader did not report lot size for this market.")
                        raw_vol = int((lots_dec * D(lot_sz)).to_integral_value(rounding=ROUND_FLOOR))
                    elif vol_dec is not None:
                        raw_vol = int(vol_dec.to_integral_value(rounding=ROUND_FLOOR))
                    else:
                        raw_vol = total_vol

                    if raw_vol >= total_vol:
                        close_vol = total_vol
                    else:
                        if raw_vol < min_vol:
                            raise Blocked("Partial close size is below this market's minimum size.")
                        close_vol = min_vol + ((raw_vol - min_vol) // step_vol) * step_vol
                        if close_vol < min_vol:
                            raise Blocked("Partial close size is below this market's minimum size.")
                        if close_vol >= total_vol:
                            close_vol = total_vol
                    remaining_vol = max(0, total_vol - close_vol)
                    if 0 < remaining_vol < min_vol:
                        raise Blocked("Remaining size would fall below this market's minimum size. Close the full position instead.")
                    if lot_sz > 0:
                        closed_lots = str((D(close_vol) / D(lot_sz)).normalize())
                        remaining_lots = str((D(remaining_vol) / D(lot_sz)).normalize())
                    req_ = p.ProtoOAClosePositionReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                     volume=close_vol)
                    store.audit(uid, account, "close_sent", f"{pid} vol {close_vol}/{total_vol}")
                    dispatched = True
                    outcome, e = await s.execute(req_, lambda ev: ev.HasField("position") and ev.position.positionId == pos.positionId)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "close", caid)
                raise
            is_partial = remaining_vol > 0
            if outcome == "filled":
                out = {"state": "closed", "position": pid, "symbol": sym_name,
                       "partial": is_partial, "closedVolume": close_vol, "remainingVolume": remaining_vol,
                       "closedLots": closed_lots, "remainingLots": remaining_lots,
                       "price": float(e.deal.executionPrice) if e.HasField("deal") and e.deal.HasField("executionPrice") else None}
                if e.HasField("deal") and e.deal.HasField("closePositionDetail"):
                    c = e.deal.closePositionDetail
                    md = c.moneyDigits if c.HasField("moneyDigits") else 2
                    out["pnl"] = float(money(c.grossProfit + c.swap - abs(c.commission) - abs(c.pnlConversionFee), md))
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not close it."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed the close yet. Refreshing positions will show it."}
            if caid:
                store.finish_action(uid, "close", caid, out)
            store.audit(uid, account, "close_result", out["state"])
            close_ev = ("partial_close" if is_partial else "position_closed") if out["state"] == "closed" else "position_close"
            _dna_event(uid, close_ev, decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"position": pid, "state": out["state"], "partial": is_partial,
                                "closedVolume": close_vol, "remainingVolume": remaining_vol,
                                "price": out.get("price"), "pnl": out.get("pnl")},
                       account_mode=mode_str)
            if out["state"] == "closed":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/close-all", include_in_schema=False)
    async def close_all(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "close"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
            data = await body(req)
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "close_all", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "deduplicated": True,
                                  "reason": "Close-all is already in progress; it is not sent again."})
            dispatched = False
            results = []
            try:
                access, account, live = await access_for(uid, req)
                if live and data.get("confirmReal") is not True:
                    raise Blocked("This is your real-money account: tick the confirmation before closing all positions.")
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    rec = await s.request(p.ProtoOAReconcileReq(ctidTraderAccountId=s.account), p.ProtoOAReconcileRes)
                    open_pos = [x for x in rec.position if x.positionStatus == m.POSITION_STATUS_OPEN]
                    if not open_pos:
                        out = {"state": "none", "closed": 0, "total": 0, "results": []}
                        if caid:
                            store.finish_action(uid, "close_all", caid, out)
                        return reply(out)
                    table = await gw.symbols(s)
                    store.audit(uid, account, "close_all_sent", str(len(open_pos)))
                    dispatched = True
                    for pos in open_pos:
                        pid = str(pos.positionId)
                        sym_name = (table.get(pos.tradeData.symbolId) or {}).get("name") or str(pos.tradeData.symbolId)
                        side_str = "buy" if pos.tradeData.tradeSide == 1 else "sell"
                        req_ = p.ProtoOAClosePositionReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                         volume=pos.tradeData.volume)
                        outcome, e = await s.execute(req_, lambda ev, target_pid=pos.positionId: ev.HasField("position") and ev.position.positionId == target_pid)
                        item = {"position": pid, "symbol": sym_name}
                        if outcome == "filled":
                            item["state"] = "closed"
                            item["price"] = float(e.deal.executionPrice) if e.HasField("deal") and e.deal.HasField("executionPrice") else None
                            if e.HasField("deal") and e.deal.HasField("closePositionDetail"):
                                c = e.deal.closePositionDetail
                                md = c.moneyDigits if c.HasField("moneyDigits") else 2
                                item["pnl"] = float(money(c.grossProfit + c.swap - abs(c.commission) - abs(c.pnlConversionFee), md))
                            _dna_event(uid, "position_closed", symbol=sym_name, side=side_str,
                                       payload={"position": pid, "state": "closed", "price": item.get("price"), "pnl": item.get("pnl")},
                                       account_mode=mode_str)
                            _fire_prop_exec(req, uid, account, item)
                        elif outcome == "rejected":
                            item["state"] = "rejected"
                            item["reason"] = str(e) if isinstance(e, Blocked) else "cTrader did not close it."
                        else:
                            item["state"] = "checking"
                        results.append(item)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "close_all", caid)
                raise
            n_closed = sum(1 for r_ in results if r_["state"] == "closed")
            overall = "closed" if n_closed == len(results) else ("partial" if n_closed > 0 else "rejected")
            out = {"state": overall, "closed": n_closed, "total": len(results), "results": results}
            if caid:
                store.finish_action(uid, "close_all", caid, out)
            store.audit(uid, account, "close_all_result", f"{n_closed}/{len(results)}")
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/breakeven", include_in_schema=False)
    async def breakeven(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "amend"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            data = await body(req)
            pid = str(data.get("position", ""))
            if not pid.isdigit():
                raise Blocked("Choose a position.")
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "breakeven", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "position": pid, "deduplicated": True,
                                  "reason": "Breakeven move is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            old_sl_val = None
            mode_str = "demo"
            be_sl = None
            existing_tp = None
            trailing = False
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    pos, _ = await find_position(s, pid)
                    table = await gw.symbols(s)
                    sym_name = (table.get(pos.tradeData.symbolId) or {}).get("name") or str(pos.tradeData.symbolId)
                    sym = (await gw.details(s, [pos.tradeData.symbolId]))[pos.tradeData.symbolId]
                    tick = D(1).scaleb(-sym.digits)
                    buy = pos.tradeData.tradeSide == 1
                    side_str = "buy" if buy else "sell"
                    be_sl = round_to(price(pos.price), tick)
                    old_sl_val = float(pos.stopLoss) if pos.HasField("stopLoss") and pos.stopLoss else None
                    existing_tp = float(pos.takeProfit) if pos.HasField("takeProfit") and pos.takeProfit else None
                    trailing = bool(pos.trailingStopLoss) if pos.HasField("trailingStopLoss") else False
                    if old_sl_val is not None and ((buy and D(str(old_sl_val)) >= be_sl) or (not buy and D(str(old_sl_val)) <= be_sl)):
                        raise Blocked("The stop is already at or beyond breakeven.")
                    prices = await s.quotes([pos.tradeData.symbolId])
                    bid, ask = prices[pos.tradeData.symbolId]
                    mark_ = bid if buy else ask
                    min_dist = _min_stop_distance(sym, ask, tick)
                    if (buy and be_sl > mark_ - min_dist) or (not buy and be_sl < mark_ + min_dist):
                        raise Blocked("Price has not moved far enough past entry to set a breakeven stop.")
                    kw = {}
                    if existing_tp is not None:
                        kw["takeProfit"] = existing_tp
                    if pos.HasField("trailingStopLoss"):
                        kw["trailingStopLoss"] = trailing
                    req_ = p.ProtoOAAmendPositionSLTPReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                         stopLoss=float(be_sl), **kw)
                    store.audit(uid, account, "breakeven_sent", pid)
                    dispatched = True
                    outcome, e = await s.execute(req_, lambda ev: ev.HasField("position") and ev.position.positionId == pos.positionId)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "breakeven", caid)
                raise
            if outcome in ("done", "filled", "working"):
                out = {"state": "amended", "position": pid, "symbol": sym_name, "sl": float(be_sl),
                       "tp": existing_tp, "breakeven": True, "trailingStop": trailing}
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not move the stop."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed breakeven yet. Refreshing will show it."}
            if caid:
                store.finish_action(uid, "breakeven", caid, out)
            store.audit(uid, account, "breakeven_result", out["state"])
            _dna_event(uid, "sl_breakeven", decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"position": pid, "oldSl": old_sl_val, "newSl": float(be_sl), "state": out["state"]},
                       account_mode=mode_str)
            if out["state"] == "amended":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/trail", include_in_schema=False)
    async def trail(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "amend"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            data = await body(req)
            pid = str(data.get("position", ""))
            if not pid.isdigit():
                raise Blocked("Choose a position.")
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "trail", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "position": pid, "deduplicated": True,
                                  "reason": "Trailing stop update is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            mode_str = "demo"
            sl_val = None
            tp_val = None
            target_enabled = False
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    pos, _ = await find_position(s, pid)
                    if not pos.HasField("stopLoss") or not pos.stopLoss:
                        raise Blocked("Set a stop loss before enabling trailing stop.")
                    table = await gw.symbols(s)
                    sym_name = (table.get(pos.tradeData.symbolId) or {}).get("name") or str(pos.tradeData.symbolId)
                    side_str = "buy" if pos.tradeData.tradeSide == 1 else "sell"
                    sl_val = float(pos.stopLoss)
                    tp_val = float(pos.takeProfit) if pos.HasField("takeProfit") and pos.takeProfit else None
                    cur_trail = bool(pos.trailingStopLoss) if pos.HasField("trailingStopLoss") else False
                    if "enabled" in data and isinstance(data.get("enabled"), bool):
                        target_enabled = bool(data["enabled"])
                    else:
                        target_enabled = not cur_trail
                    kw = {"takeProfit": tp_val} if tp_val is not None else {}
                    req_ = p.ProtoOAAmendPositionSLTPReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                         stopLoss=sl_val, trailingStopLoss=target_enabled, **kw)
                    store.audit(uid, account, "trail_sent", f"{pid}:{int(target_enabled)}")
                    dispatched = True
                    outcome, e = await s.execute(req_, lambda ev: ev.HasField("position") and ev.position.positionId == pos.positionId)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "trail", caid)
                raise
            if outcome in ("done", "filled", "working"):
                out = {"state": "amended", "position": pid, "symbol": sym_name, "sl": sl_val, "tp": tp_val,
                       "trailingStop": target_enabled}
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not update trailing stop."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed the trailing stop change yet. Refreshing will show it."}
            if caid:
                store.finish_action(uid, "trail", caid, out)
            store.audit(uid, account, "trail_result", out["state"])
            _dna_event(uid, "sl_trailing_toggle", decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"position": pid, "trailingStop": target_enabled, "state": out["state"]},
                       account_mode=mode_str)
            if out["state"] == "amended":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/amend", include_in_schema=False)
    async def amend(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "amend"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            data = await body(req)
            pid = str(data.get("position", ""))
            if not pid.isdigit():
                raise Blocked("Choose a position.")
            new_sl = number(data.get("sl"), "stop loss (a cTrader position keeps one)")
            new_tp = number(data.get("tp"), "take profit") if data.get("tp") not in (None, "") else None
            has_trail_arg = isinstance(data.get("trailingStop"), bool)
            req_trail = bool(data["trailingStop"]) if has_trail_arg else None
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "amend", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "position": pid, "deduplicated": True,
                                  "reason": "This amendment is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            old_sl_val = None
            mode_str = "demo"
            widen_info = {"widened": False, "blocked": False}
            final_trail = False
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    acct, snap, cache = await risk_view(s)
                    pos, _ = await find_position(s, pid)
                    table = acct["_raw"][2]
                    sym_name = (table.get(pos.tradeData.symbolId) or {}).get("name") or str(pos.tradeData.symbolId)
                    sym = (await gw.details(s, [pos.tradeData.symbolId]))[pos.tradeData.symbolId]
                    tick = D(1).scaleb(-sym.digits)
                    new_sl = round_to(new_sl, tick)
                    new_tp = round_to(new_tp, tick) if new_tp is not None else None
                    buy = pos.tradeData.tradeSide == 1
                    side_str = "buy" if buy else "sell"
                    entry = price(pos.price)
                    old_sl_val = float(pos.stopLoss) if pos.HasField("stopLoss") and pos.stopLoss else None
                    prices = await s.quotes([pos.tradeData.symbolId])
                    bid, ask = prices[pos.tradeData.symbolId]
                    mark_ = bid if buy else ask
                    min_dist = _min_stop_distance(sym, ask, tick)
                    if (buy and new_sl >= mark_) or (not buy and new_sl <= mark_):
                        raise Blocked("The stop must stay on the losing side of the current price.")
                    if abs(mark_ - new_sl) < min_dist:
                        raise Blocked(f"cTrader needs the stop at least {min_dist.normalize()} away on this market.")
                    if new_tp is not None and ((buy and new_tp <= mark_) or (not buy and new_tp >= mark_)):
                        raise Blocked("The take profit must stay on the winning side of the current price.")
                    widen_info = risk_policy.check_stop_widening(old_sl_val, float(new_sl), side_str)
                    if widen_info["blocked"]:
                        _dna_event(uid, "sl_widen_blocked", decision_id=decision_id, symbol=sym_name, side=side_str,
                                   payload={"position": pid, "oldSl": old_sl_val, "newSl": float(new_sl),
                                            "widened": True, "strict": True})
                        raise Blocked("Iron Stop Law: widening a stop loss is blocked.")
                    # Widening a stop adds risk: the trade and all open risk must stay inside the limits.
                    sign = 1 if buy else -1
                    old_loss = max(D(0), (entry - price(pos.stopLoss)) * sign) if pos.HasField("stopLoss") and pos.stopLoss else None
                    new_loss = max(D(0), (entry - new_sl) * sign)
                    if old_loss is not None and new_loss > old_loss:
                        # A position with no stop may always get one (any stop lowers its risk).
                        rate = await conversion_rate(gw, s, table[pos.tradeData.symbolId]["quote"], acct["_raw"][0].depositAssetId, cache)
                        added = (new_loss - old_loss) * D(pos.tradeData.volume) / 100 * rate
                        if new_loss * D(pos.tradeData.volume) / 100 * rate > snap.equity * MAX_RISK_PCT / 100:
                            _dna_event(uid, "sl_widen_blocked", decision_id=decision_id, symbol=sym_name, side=side_str,
                                       payload={"position": pid, "oldSl": old_sl_val, "newSl": float(new_sl),
                                                "widened": True, "reason": "per_trade_cap"})
                            raise Blocked("That stop would risk more than 1% of equity on this trade.")
                        if snap.open_risk + added > snap.equity * OPEN_RISK_PCT / 100:
                            _dna_event(uid, "sl_widen_blocked", decision_id=decision_id, symbol=sym_name, side=side_str,
                                       payload={"position": pid, "oldSl": old_sl_val, "newSl": float(new_sl),
                                                "widened": True, "reason": "open_risk_cap"})
                            raise Blocked("That stop would take open risk above 2% of equity.")
                        gate = _get_prop_hooks(getattr(req, "app", None)).get("gate")
                        if gate is not None:
                            lots_val = float(D(pos.tradeData.volume) / 10_000_000)
                            added_f = float(added)
                            prop_res = gate(
                                uid,
                                str(account),
                                {
                                    "symbol": sym_name,
                                    "side": side_str,
                                    "order_type": "amend",
                                    "lots": max(0.01, lots_val),
                                    "entry_price": float(entry),
                                    "stop_loss": float(new_sl),
                                    "digits": int(sym.digits),
                                    "loss_per_lot": (added_f / max(0.01, lots_val)) if added_f > 0 else 0.0,
                                },
                                snap=snap,
                            )
                            if prop_res and prop_res.get("decision") == "BLOCK":
                                raise Blocked(prop_res.get("message") or "Stop widening blocked by Prop Mode rules.")
                    kw = {"takeProfit": float(new_tp)} if new_tp is not None else {}
                    if has_trail_arg:
                        kw["trailingStopLoss"] = req_trail
                        final_trail = req_trail
                    elif pos.HasField("trailingStopLoss"):
                        kw["trailingStopLoss"] = bool(pos.trailingStopLoss)
                        final_trail = bool(pos.trailingStopLoss)
                    req_ = p.ProtoOAAmendPositionSLTPReq(ctidTraderAccountId=s.account, positionId=pos.positionId,
                                                         stopLoss=float(new_sl), **kw)
                    store.audit(uid, account, "amend_sent", pid)
                    dispatched = True
                    outcome, e = await s.execute(req_, lambda ev: ev.HasField("position") and ev.position.positionId == pos.positionId)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "amend", caid)
                raise
            if outcome in ("done", "filled", "working"):
                out = {"state": "amended", "position": pid, "symbol": sym_name, "sl": float(new_sl),
                       "tp": float(new_tp) if new_tp else None, "widened": bool(widen_info["widened"]),
                       "trailingStop": final_trail}
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not change it."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed the change yet. Refreshing will show it."}
            if caid:
                store.finish_action(uid, "amend", caid, out)
            store.audit(uid, account, "amend_result", out["state"])
            _dna_event(uid, "sl_modified", decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"position": pid, "oldSl": old_sl_val, "newSl": float(new_sl),
                                "newTp": float(new_tp) if new_tp else None,
                                "widened": bool(widen_info["widened"]), "trailingStop": final_trail,
                                "state": out["state"]},
                       account_mode=mode_str)
            if out["state"] == "amended":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/amend-order", include_in_schema=False)
    async def amend_order(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, rate(req, "amend"), 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p, OpenApiModelMessages_pb2 as m
            data = await body(req)
            oid = str(data.get("order", ""))
            if not oid.isdigit():
                raise Blocked("Choose an order.")
            req_price = number(data.get("price"), "order price") if data.get("price") not in (None, "") else None
            new_sl = number(data.get("sl"), "stop loss (every cTrader order keeps one)")
            new_tp = number(data.get("tp"), "take profit") if data.get("tp") not in (None, "") else None
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "amend_order", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "order": oid, "deduplicated": True,
                                  "reason": "Order amendment is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            mode_str = "demo"
            new_price = None
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    acct, snap, cache = await risk_view(s)
                    _, rec, table, _ = acct["_raw"]
                    match_order = next((o for o in rec.order if str(o.orderId) == oid), None)
                    if match_order is None:
                        raise Blocked("cTrader no longer has that order (it may have filled or been cancelled).")
                    if match_order.orderType not in (m.LIMIT, m.STOP):
                        raise Blocked("Only Limit and Stop orders can be amended here.")
                    sid = match_order.tradeData.symbolId
                    sym_name = (table.get(sid) or {}).get("name") or str(sid)
                    sym = (await gw.details(s, [sid]))[sid]
                    tick = D(1).scaleb(-sym.digits)
                    buy = match_order.tradeData.tradeSide == m.BUY
                    side_str = "buy" if buy else "sell"
                    cur_ord_px = price(match_order.limitPrice if match_order.HasField("limitPrice") else match_order.stopPrice)
                    new_price = round_to(req_price if req_price is not None else cur_ord_px, tick)
                    new_sl = round_to(new_sl, tick)
                    new_tp = round_to(new_tp, tick) if new_tp is not None else None
                    if (buy and not new_sl < new_price) or (not buy and not new_sl > new_price):
                        raise Blocked("For a Buy, stop loss must be below order price (above for Sell).")
                    if new_tp is not None and ((buy and not new_tp > new_price) or (not buy and not new_tp < new_price)):
                        raise Blocked("The take profit must be on the profit side of the order price.")
                    prices = await s.quotes([sid])
                    bid, ask = prices[sid]
                    rests = (new_price < ask) if buy else (new_price > bid)
                    if match_order.orderType == m.LIMIT and not rests:
                        raise Blocked("A Buy Limit sits below the price (a Sell Limit above).")
                    if match_order.orderType == m.STOP and rests:
                        raise Blocked("A Buy Stop sits above the price (a Sell Stop below).")
                    min_dist = _min_stop_distance(sym, ask, tick)
                    if abs(new_price - new_sl) < min_dist:
                        raise Blocked(f"cTrader needs the stop at least {min_dist.normalize()} away on this market.")
                    sign = 1 if buy else -1
                    old_sl_dec = price(match_order.stopLoss) if match_order.HasField("stopLoss") and match_order.stopLoss else None
                    old_loss = max(D(0), (cur_ord_px - old_sl_dec) * sign) if old_sl_dec is not None else None
                    new_loss = max(D(0), (new_price - new_sl) * sign)
                    if old_loss is None or new_loss > old_loss:
                        rate = await conversion_rate(gw, s, table[sid]["quote"], acct["_raw"][0].depositAssetId, cache)
                        added = (new_loss - (old_loss or D(0))) * D(match_order.tradeData.volume) / 100 * rate
                        if new_loss * D(match_order.tradeData.volume) / 100 * rate > snap.equity * MAX_RISK_PCT / 100:
                            raise Blocked("That stop would risk more than 1% of equity on this order.")
                        if snap.open_risk + added > snap.equity * OPEN_RISK_PCT / 100:
                            raise Blocked("That stop would take open risk above 2% of equity.")
                    kw = {"takeProfit": float(new_tp)} if new_tp is not None else {}
                    if match_order.orderType == m.LIMIT:
                        kw["limitPrice"] = float(new_price)
                    else:
                        kw["stopPrice"] = float(new_price)
                    req_ = p.ProtoOAAmendOrderReq(ctidTraderAccountId=s.account, orderId=match_order.orderId,
                                                  volume=match_order.tradeData.volume, stopLoss=float(new_sl), **kw)
                    store.audit(uid, account, "amend_order_sent", oid)
                    dispatched = True
                    outcome, e = await s.execute(req_, lambda ev: str(ev.order.orderId) == oid)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "amend_order", caid)
                raise
            if outcome in ("done", "filled", "working"):
                out = {"state": "amended", "order": oid, "symbol": sym_name, "price": float(new_price),
                       "sl": float(new_sl), "tp": float(new_tp) if new_tp else None}
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not amend the order."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed the order change yet. Refreshing will show it."}
            if caid:
                store.finish_action(uid, "amend_order", caid, out)
            store.audit(uid, account, "amend_order_result", out["state"])
            _dna_event(uid, "order_amended", decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"order": oid, "price": float(new_price), "sl": float(new_sl),
                                "tp": float(new_tp) if new_tp else None, "state": out["state"]},
                       account_mode=mode_str)
            if out["state"] == "amended":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    @app.post(API + "/cancel", include_in_schema=False)
    async def cancel(req: Request):
        uid, bad = who(req, write=True)
        if bad:
            return bad
        if limited(uid, "cancel", 30):
            return reply({"error": "Too many requests. Wait a moment."}, 429)

        async def run():
            from ctrader_proto import OpenApiMessages_pb2 as p
            data = await body(req)
            oid = str(data.get("order", ""))
            if not oid.isdigit():
                raise Blocked("Choose an order to cancel.")
            decision_id = _clean_decision_id(data.get("decisionId") or data.get("decision_id"))
            caid = parse_action_id(data)
            if caid:
                st, cached = store.claim_action(uid, "cancel", caid)
                if st == "replay" and cached is not None:
                    return reply({**cached, "deduplicated": True})
                if st == "inflight":
                    return reply({"state": "checking", "order": oid, "deduplicated": True,
                                  "reason": "This cancellation is already in progress; it is not sent again."})
            dispatched = False
            sym_name = None
            side_str = None
            mode_str = "demo"
            try:
                access, account, live = await access_for(uid, req)
                mode_str = "live" if live else "demo"
                async with gw.open(access, account, live=live, check_scope=True) as s:
                    rec = await s.request(p.ProtoOAReconcileReq(ctidTraderAccountId=s.account), p.ProtoOAReconcileRes)
                    match_order = next((o for o in rec.order if str(o.orderId) == oid), None)
                    if match_order is None:
                        raise Blocked("cTrader no longer has that order (it may have filled or been cancelled).")
                    table = await gw.symbols(s)
                    sym_name = (table.get(match_order.tradeData.symbolId) or {}).get("name") or str(match_order.tradeData.symbolId)
                    side_str = "buy" if match_order.tradeData.tradeSide == 1 else "sell"
                    store.audit(uid, account, "cancel_sent", oid)
                    dispatched = True
                    outcome, e = await s.execute(p.ProtoOACancelOrderReq(ctidTraderAccountId=s.account, orderId=int(oid)),
                                                 lambda ev: str(ev.order.orderId) == oid)
            except Exception:
                if caid and not dispatched:
                    store.drop_action(uid, "cancel", caid)
                raise
            if outcome == "done":
                out = {"state": "cancelled", "order": oid}
            elif outcome == "filled":
                out = {"state": "filled", "order": oid, "reason": "It filled before the cancel reached cTrader."}
            elif outcome == "rejected":
                out = {"state": "rejected", "reason": str(e) if isinstance(e, Blocked) else "cTrader did not cancel it."}
            else:
                out = {"state": "checking", "reason": "cTrader has not confirmed the cancel yet. Refreshing will show it."}
            if caid:
                store.finish_action(uid, "cancel", caid, out)
            store.audit(uid, account, "cancel_result", out["state"])
            _dna_event(uid, "order_cancel", decision_id=decision_id, symbol=sym_name, side=side_str,
                       payload={"order": oid, "state": out["state"]}, account_mode=mode_str)
            if out["state"] == "cancelled":
                _fire_prop_exec(req, uid, account, out)
            return reply(out)
        return await guarded(uid, run, req, mutates=True)

    async def _fetch_live_state(uid: Any, broker_account_id: Optional[str] = None, user: Optional[dict] = None) -> dict:
        """Fetch live balance, equity, and open positions for one linked cTrader account."""
        uid_str = str(uid)
        row = store.grant(uid_str)
        if not row or row["invalid"]:
            raise Reconnect("Connect your cTrader account first.")
        target = str(broker_account_id or row["selected"] or "").strip()
        if not target:
            raise Blocked("Choose which cTrader account to sync.")
        entry = account_entry(row, target)
        if entry is None:
            raise Blocked("Selected cTrader account is not linked.")
        live = bool(entry.get("live"))
        if live:
            u = user
            if u is None:
                try:
                    import accounts as _acc
                    if hasattr(_acc, "get_user_by_id"):
                        u = _acc.get_user_by_id(int(uid_str))
                    elif hasattr(_acc, "get_user"):
                        u = _acc.get_user(int(uid_str))
                except Exception:
                    u = None
            if not cfg.is_live_owner(u):
                raise Blocked("Live cTrader accounts require CTRADER_TRADE_LIVE_OWNER authorization.")
        cache_key = (uid_str, target, live)
        hit = _state_cache.get(cache_key)
        if hit and (time.monotonic() - hit[0]) < _STATE_COALESCE_SEC:
            return {"broker_account_id": target, "live": live, "state": copy.deepcopy(hit[1])}
        lock = locks.setdefault(uid_str, asyncio.Lock())
        async with lock:
            row = store.grant(uid_str)
            if not row or row["invalid"]:
                raise Reconnect("Connect your cTrader account first.")
            access = await _ensure_fresh_access(uid_str, row)
            async def _fetch_once(use_pool: bool):
                async with gw.open(access, target, live=live, pooled=use_pool) as s:
                    acct = await read_account(gw, s, with_history=False)
                    return public(acct)
            try:
                pub = await _fetch_once(True)
            except Exception as first_exc:
                if not _is_dropped_socket(first_exc):
                    raise
                if hasattr(gw, "evict"):
                    await gw.evict(target, live)
                pub = await _fetch_once(False)
            pub["live"] = live
            _save_state_cache(cache_key, pub)
            return {"broker_account_id": target, "live": live, "state": pub}

    routes = {"state": state, "history": history, "review": review, "send": send, "quick": quick, "amend": amend, "close": close, "close_all": close_all}

    async def server_call(route: str, user: dict, account: str, data=None, query=None) -> tuple[int, dict]:
        """One step for one member, through the route they would use themselves. Demo-only; never raises for a refusal."""
        res = await routes[route](ServerRequest(app, host, cfg.origin, {"id": user["id"]}, account, data, query, allow_live=False))
        return res.status_code, json.loads(res.body)

    async def owner_server_call(route: str, user: dict, account: str, data=None, query=None, *, allow_live: bool = False) -> tuple[int, dict]:
        """One step for the owner's pinned APEX account without a browser cookie. Live still requires allow_live=True and cfg.is_live_owner(user)."""
        res = await routes[route](ServerRequest(app, host, cfg.origin, user, account, data, query, allow_live=allow_live))
        return res.status_code, json.loads(res.body)

    def demo_accounts(uid) -> dict:
        """What this person has connected, for the APEX page: demo accounts only."""
        row = store.grant(str(uid))
        if not row:
            return {"connected": False, "reconnect": False, "accounts": []}
        rows = [] if row["invalid"] else [a for a in json.loads(row["accounts"]) if not a.get("live")]
        return {"connected": not row["invalid"], "reconnect": bool(row["invalid"]), "accounts": rows}

    def all_accounts(uid) -> dict:
        """All connected cTrader accounts (demo & live) for the owner's server-side bridge."""
        row = store.grant(str(uid))
        if not row:
            return {"connected": False, "reconnect": False, "accounts": [], "selected": None}
        rows = [] if row["invalid"] else list(json.loads(row["accounts"]))
        return {"connected": not row["invalid"], "reconnect": bool(row["invalid"]), "accounts": rows, "selected": row["selected"]}

    store.fetch_live_state = _fetch_live_state
    store.server_call = server_call
    store.owner_server_call = owner_server_call
    store.demo_accounts = demo_accounts
    store.all_accounts = all_accounts
    store.ctrader_config = cfg
    return store

