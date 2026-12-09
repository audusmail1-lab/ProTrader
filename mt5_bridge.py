"""
MT5 bridge relay.

PROTrader (the web app) cannot talk to MetaTrader 5 directly, and Deriv has no
API for placing MT5 orders. So an Expert Advisor running inside the user's own
MT5 terminal calls this relay about once a second: it uploads the account
snapshot and collects any commands the app queued for it.

    app  --POST /api/bridge/cmd-->  relay  <--POST /api/bridge/ea--  EA (in MT5)
    app  <--GET /api/bridge/state-- relay

Design rules
  * The relay holds no credentials and never sees the MT5 password. A channel
    is identified only by the SHA-256 of a random key that the user generates
    on their device and pastes into the EA. The raw key is never stored.
  * Everything is in memory. A restart forgets queues, which is the safe
    direction: an order is never executed late.
  * Commands are short-lived. One that is not collected within CMD_TTL_S is
    dropped, and nothing is queued at all unless the EA has checked in within
    EA_ONLINE_S — so an order cannot sit waiting and fire minutes later.
  * A command is handed to the EA exactly once. If that response is lost the
    order is NOT retried; the app reports it as unconfirmed.
  * The EA is the authority on risk limits (max risk, daily loss, max
    positions, real-account switch). The relay only moves messages.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from collections import OrderedDict, deque
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse

import risk_policy

router = APIRouter(prefix="/api/bridge", tags=["mt5-bridge"])

CMD_TTL_S = 15.0          # uncollected commands die after this
EA_ONLINE_S = 8.0         # EA counts as online if seen within this window
MAX_QUEUE = 10            # queued commands per channel
MAX_RESULTS = 60          # remembered results per channel
MAX_CHANNELS = 300
CHANNEL_IDLE_S = 6 * 3600
MAX_BODY = 96 * 1024
MIN_KEY_LEN = 24
NEW_CHANNEL_PER_IP_PER_MIN = 20
BAD_AUTH_PER_IP_PER_MIN = 30

CMD_TYPES = {"market", "limit", "stop", "close", "modify", "cancel", "closeall", "spec", "trail"}
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,40}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{%d,128}$" % MIN_KEY_LEN)

_lock = threading.Lock()
_channels: "OrderedDict[str, dict]" = OrderedDict()
_ip_allocs: dict[str, deque] = {}
_ip_auth_fails: dict[str, deque] = {}

# Callbacks run on every EA snapshot: fn(channel_id, snapshot, deals_or_None).
# Sentinel uses this to track the owner's trade management server-side, so
# stop moves are recorded even when no browser has PROTrader open. A hook
# must be quick and must never raise into the EA's request.
SNAPSHOT_HOOKS: list = []


def channel_id(key: str) -> str | None:
    """The relay's id for a bridge key (sha256), or None if malformed."""
    return hashlib.sha256(key.encode()).hexdigest() if _KEY_RE.match(key or "") else None


def _now() -> float:
    return time.time()


def _client_ip(request: Request) -> str:
    if os.getenv("TRUST_CF_HEADERS", "0").strip() == "1":
        cf = (request.headers.get("cf-connecting-ip") or "").strip()
        if cf:
            return cf
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            return xff.split(",", 1)[0].strip()
    return request.client.host if request.client and request.client.host else "unknown"


def _same_origin(request: Request) -> None:
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site and fetch_site not in ("same-origin", "none"):
        raise HTTPException(403, "This request must come from the PROTrader app.")
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        host = (request.headers.get("host") or "").strip()
        parsed = urlsplit(origin)
        if (parsed.scheme not in ("http", "https")
                or not parsed.netloc
                or not host
                or parsed.netloc.lower() != host.lower()
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path or parsed.query or parsed.fragment):
            raise HTTPException(403, "This request must come from the PROTrader app.")


def _require_session(request: Request) -> dict:
    try:
        import accounts as _accounts
        u = _accounts.user_from_request(request)
    except Exception:
        u = None
    if not u:
        raise HTTPException(401, "Sign in with your Academy account to use the MT5 bridge.")
    return u


def _user_bound_channel(user: dict) -> str | None:
    try:
        import accounts as _accounts
        if hasattr(_accounts, "get_user_mt5_channel"):
            return _accounts.get_user_mt5_channel(user["id"])
    except Exception:
        return None
    return None


def _check_auth_fail_rate(request: Request, now: float) -> None:
    ip = _client_ip(request)
    q = _ip_auth_fails.get(ip)
    if not q:
        return
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= BAD_AUTH_PER_IP_PER_MIN:
        raise HTTPException(429, "Too many failed bridge authentication attempts from this address")


def _record_auth_fail(request: Request, now: float) -> None:
    ip = _client_ip(request)
    if len(_ip_auth_fails) > 2000:
        for k in [k for k, q in _ip_auth_fails.items() if not q or now - q[-1] > 60]:
            _ip_auth_fails.pop(k, None)
    q = _ip_auth_fails.setdefault(ip, deque())
    while q and now - q[0] > 60:
        q.popleft()
    q.append(now)


def _dna_event(user_id, event_type: str, *, decision_id=None, account_mode: str = "demo",
               symbol: str | None = None, side: str | None = None, payload: dict | None = None) -> None:
    if user_id is None:
        return
    try:
        import decision_dna
        if hasattr(decision_dna, "record_event_sync"):
            decision_dna.record_event_sync(
                user_id,
                decision_id=decision_id,
                account_mode=account_mode,
                event_type=event_type,
                payload=payload or {},
                symbol=symbol,
                side=side,
            )
    except Exception:
        pass


def _has_real_snapshot(ch: dict) -> bool:
    snap = ch.get("snapshot")
    if not isinstance(snap, dict):
        return False
    return bool(
        (isinstance(snap.get("account"), dict) and snap["account"])
        or (isinstance(snap.get("ea"), dict) and snap["ea"])
        or (isinstance(snap.get("positions"), list) and snap["positions"])
        or (isinstance(snap.get("orders"), list) and snap["orders"])
    )


def _check_alloc_rate(request: Request, now: float) -> None:
    ip = _client_ip(request)
    if len(_ip_allocs) > 2000:
        for k in [k for k, q in _ip_allocs.items() if not q or now - q[-1] > 60]:
            _ip_allocs.pop(k, None)
    q = _ip_allocs.setdefault(ip, deque())
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= NEW_CHANNEL_PER_IP_PER_MIN:
        raise HTTPException(429, "Too many bridge channels created from this address")
    q.append(now)


def _get_or_alloc_channel(cid: str, request: Request, now: float) -> dict:
    ch = _channels.get(cid)
    if ch is None:
        _check_alloc_rate(request, now)
        # evict idle channels before adding a new one
        for k in [k for k, v in _channels.items() if now - v["touched"] > CHANNEL_IDLE_S]:
            _channels.pop(k, None)
        if len(_channels) >= MAX_CHANNELS:
            # Prefer evicting channels that have never seen an EA, then empty/dummy
            # channels without a real snapshot, then offline real channels. Never let
            # an unestablished channel evict an active online terminal with real state.
            victim = (
                next((k for k, v in _channels.items() if not v["ea_seen"]), None)
                or next((k for k, v in _channels.items() if not _has_real_snapshot(v)), None)
                or next((k for k, v in _channels.items() if now - v["ea_seen"] > EA_ONLINE_S), None)
            )
            if victim is None:
                raise HTTPException(503, "Bridge channel table is full")
            _channels.pop(victim, None)
        ch = {
            "queue": deque(), "results": deque(maxlen=MAX_RESULTS), "seen_ids": deque(maxlen=200),
            "ea_seen": 0.0, "snapshot": None, "history": None, "touched": now,
        }
        _channels[cid] = ch
    ch["touched"] = now
    _channels.move_to_end(cid)
    return ch


def _channel(request: Request) -> dict:
    now = _now()
    _check_auth_fail_rate(request, now)
    key = request.headers.get("x-bridge-key", "")
    if not _KEY_RE.match(key):
        _record_auth_fail(request, now)
        raise HTTPException(401, "Missing or malformed bridge key")
    cid = hashlib.sha256(key.encode()).hexdigest()
    return _get_or_alloc_channel(cid, request, now)


def _user_channel(request: Request, user: dict) -> dict:
    now = _now()
    _check_auth_fail_rate(request, now)
    bound_cid = _user_bound_channel(user)
    key = request.headers.get("x-bridge-key", "")
    if key:
        if not _KEY_RE.match(key):
            _record_auth_fail(request, now)
            raise HTTPException(401, "Missing or malformed bridge key")
        cid = hashlib.sha256(key.encode()).hexdigest()
        if bound_cid and cid != bound_cid:
            raise HTTPException(403, "Bridge key does not match your bound MT5 channel.")
        return _get_or_alloc_channel(cid, request, now)
    if bound_cid:
        return _get_or_alloc_channel(bound_cid, request, now)
    _record_auth_fail(request, now)
    raise HTTPException(401, "Connect your MT5 bridge key first.")


async def _json_body(request: Request) -> Any:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(413, "Body too large")
    try:
        return json.loads(raw.decode("utf-8", "replace") or "{}")
    except ValueError:
        raise HTTPException(400, "Body is not valid JSON")


def _num(v: Any, name: str, *, required: bool = False, positive: bool = False) -> float | None:
    if v is None or v == "":
        if required:
            raise HTTPException(422, f"{name} is required")
        return None
    if isinstance(v, bool):                       # float(True) is 1.0 — never a lot size
        raise HTTPException(422, f"{name} must be a number")
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise HTTPException(422, f"{name} must be a number")
    if f != f or f in (float("inf"), float("-inf")):
        raise HTTPException(422, f"{name} must be finite")
    if positive and f <= 0:
        raise HTTPException(422, f"{name} must be greater than zero")
    return f


def _clean_text(v: Any, limit: int = 64) -> str:
    # '|' and newlines are the EA wire-format separators; never let them through.
    return re.sub(r"[|\r\n\t]", " ", str(v or ""))[:limit].strip()


def _fmt(v: float | None) -> str:
    # "-" marks an empty field: MQL5's StringSplit is not trusted to keep
    # empty substrings between consecutive separators.
    return "-" if v is None else repr(float(v))


# ── app → relay ───────────────────────────────────────────────────────────────
@router.post("/cmd")
async def queue_command(request: Request):
    _same_origin(request)
    user = _require_session(request)
    body = await _json_body(request)
    decision_id = None
    if isinstance(body, dict):
        raw_did = body.get("decisionId") or body.get("decision_id")
        if raw_did:
            decision_id = str(raw_did).strip()[:64] or None
    event_to_log: dict[str, Any] | None = None
    exc_to_raise: HTTPException | None = None
    res: dict[str, Any] | None = None
    with _lock:
        ch = _user_channel(request, user)
        snap = ch.get("snapshot") if isinstance(ch.get("snapshot"), dict) else {}
        acct_mode = "live" if isinstance(snap.get("account"), dict) and snap["account"].get("mode") == "real" else "demo"
        try:
            res = _enqueue(ch, body)
        except HTTPException as exc:
            exc_to_raise = exc
            if exc.status_code == 409 and isinstance(body, dict) and body.get("type") in ("market", "limit", "stop"):
                if "News Week" in str(exc.detail):
                    event_to_log = {
                        "event_type": "order_blocked_news_week",
                        "account_mode": acct_mode,
                        "symbol": _clean_text(body.get("symbol")),
                        "side": str(body.get("side", "")),
                        "payload": {"id": str(body.get("id", "")), "type": str(body.get("type", ""))},
                    }
            elif exc.status_code == 409 and isinstance(body, dict) and body.get("type") == "modify":
                if "Iron Stop" in str(exc.detail):
                    event_to_log = {
                        "event_type": "sl_widen_blocked",
                        "account_mode": acct_mode,
                        "symbol": None,
                        "side": None,
                        "payload": {"ticket": str(body.get("ticket", "")), "sl": body.get("sl"), "widened": True},
                    }
        else:
            ctype = str(body.get("type", "")) if isinstance(body, dict) else ""
            if ctype in ("market", "limit", "stop"):
                event_to_log = {
                    "event_type": "order_send",
                    "account_mode": acct_mode,
                    "symbol": _clean_text(body.get("symbol")),
                    "side": str(body.get("side", "")),
                    "payload": {"id": res["id"], "type": ctype, "volume": body.get("volume"),
                                "price": body.get("price"), "sl": body.get("sl"), "tp": body.get("tp")},
                }
            elif ctype == "modify":
                event_to_log = {
                    "event_type": "sl_modified",
                    "account_mode": acct_mode,
                    "symbol": res.get("_symbol"),
                    "side": res.get("_side"),
                    "payload": {"id": res["id"], "ticket": str(body.get("ticket", "")),
                                "sl": body.get("sl"), "tp": body.get("tp"),
                                "widened": bool(res.get("widened", False))},
                }
            elif ctype in ("close", "closeall"):
                event_to_log = {
                    "event_type": "position_close",
                    "account_mode": acct_mode,
                    "symbol": None,
                    "side": None,
                    "payload": {"id": res["id"], "type": ctype, "ticket": str(body.get("ticket", "")),
                                "volume": body.get("volume")},
                }
            elif ctype == "cancel":
                event_to_log = {
                    "event_type": "order_cancel",
                    "account_mode": acct_mode,
                    "symbol": None,
                    "side": None,
                    "payload": {"id": res["id"], "ticket": str(body.get("ticket", ""))},
                }
            res = {k: v for k, v in res.items() if not k.startswith("_")}
    if event_to_log:
        _dna_event(
            user["id"],
            event_to_log["event_type"],
            decision_id=decision_id,
            account_mode=event_to_log["account_mode"],
            symbol=event_to_log["symbol"],
            side=event_to_log["side"],
            payload=event_to_log["payload"],
        )
    if exc_to_raise is not None:
        raise exc_to_raise
    return res


def enqueue(cid: str, body: dict) -> dict:
    """Queue a command for the EA on channel `cid` from inside the server
    (Sentinel's live test). Same checks and expiry as the app's commands;
    raises HTTPException when the EA is offline or the command is invalid.
    Never call from a SNAPSHOT_HOOK: those run with the relay lock held."""
    with _lock:
        ch = _channels.get(cid)
        if ch is None:
            raise HTTPException(503, "MT5 bridge is offline — open MT5 and check the EA is running")
        return _enqueue(ch, body)


def view(cid: str) -> dict | None:
    """Read-only copy of a channel's latest snapshot, deal history and results."""
    with _lock:
        ch = _channels.get(cid)
        if ch is None:
            return None
        now = _now()
        return {"online": bool(ch["ea_seen"]) and now - ch["ea_seen"] <= EA_ONLINE_S,
                "snapshot": ch["snapshot"], "history": ch["history"], "results": list(ch["results"])}


def _enqueue(ch: dict, body: Any) -> dict:
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    now = _now()
    if now - ch["ea_seen"] > EA_ONLINE_S:
        raise HTTPException(503, "MT5 bridge is offline — open MT5 and check the EA is running")

    cid = str(body.get("id", ""))
    ctype = str(body.get("type", ""))
    if not _ID_RE.match(cid):
        raise HTTPException(422, "Bad command id")
    if ctype not in CMD_TYPES:
        raise HTTPException(422, "Unknown command type")
    if cid in ch["seen_ids"]:
        raise HTTPException(409, "Duplicate command id")

    cmd = {"id": cid, "type": ctype, "ts": now,
           "symbol": "", "side": "", "volume": None, "price": None,
           "sl": None, "tp": None, "ticket": ""}

    if ctype in ("market", "limit", "stop"):
        cmd["symbol"] = _clean_text(body.get("symbol"))
        cmd["side"] = str(body.get("side", ""))
        if not cmd["symbol"]:
            raise HTTPException(422, "symbol is required")
        if cmd["side"] not in ("buy", "sell"):
            raise HTTPException(422, "side must be buy or sell")
        nw_block = risk_policy.check_news_week_block(cmd["symbol"], cmd["side"])
        if nw_block:
            raise HTTPException(409, nw_block)
        cmd["volume"] = _num(body.get("volume"), "volume", required=True, positive=True)
        cmd["price"] = _num(body.get("price"), "price", required=ctype != "market", positive=True)
        cmd["sl"] = _num(body.get("sl"), "sl", positive=True)
        cmd["tp"] = _num(body.get("tp"), "tp", positive=True)
    elif ctype in ("close", "modify", "cancel"):
        ticket = str(body.get("ticket", ""))
        if not ticket.isdigit():
            raise HTTPException(422, "ticket must be the MT5 ticket number")
        cmd["ticket"] = ticket
        if ctype == "close":
            cmd["volume"] = _num(body.get("volume"), "volume", positive=True)  # None = full
        if ctype == "modify":
            cmd["sl"] = _num(body.get("sl"), "sl")
            cmd["tp"] = _num(body.get("tp"), "tp")
            snap = ch.get("snapshot") if isinstance(ch.get("snapshot"), dict) else {}
            pos = next(
                (p for p in (snap.get("positions") or [])
                 if isinstance(p, dict) and str(p.get("ticket", "")) == ticket),
                None,
            )
            if pos is not None and cmd["sl"] is not None:
                w = risk_policy.check_stop_widening(pos.get("sl"), cmd["sl"], str(pos.get("side", "")))
                if w["blocked"]:
                    raise HTTPException(409, "Iron Stop Law: widening a stop loss is blocked.")
                cmd["_widened"] = w["widened"]
                cmd["_symbol"] = pos.get("symbol")
                cmd["_side"] = pos.get("side")
    elif ctype == "trail":
        ticket = str(body.get("ticket", ""))
        if not ticket.isdigit():
            raise HTTPException(422, "ticket must be the MT5 ticket number")
        cmd["ticket"] = ticket
        # distance travels in the price field; 0 switches trailing off
        dist = _num(body.get("distance"), "distance", required=True)
        if dist < 0:
            raise HTTPException(422, "distance cannot be negative")
        cmd["price"] = dist
        cmd["side"] = "be" if body.get("mode") == "be" else "now"
    elif ctype == "spec":
        cmd["symbol"] = _clean_text(body.get("symbol"))
        if not cmd["symbol"]:
            raise HTTPException(422, "symbol is required")

    # drop expired, then enforce the cap
    while ch["queue"] and now - ch["queue"][0]["ts"] > CMD_TTL_S:
        ch["queue"].popleft()
    if len(ch["queue"]) >= MAX_QUEUE:
        raise HTTPException(429, "Too many commands waiting")
    ch["queue"].append(cmd)
    ch["seen_ids"].append(cid)
    out = {"ok": True, "id": cid, "ttl": CMD_TTL_S}
    if "_widened" in cmd:
        out["widened"] = bool(cmd["_widened"])
        out["_symbol"] = cmd.get("_symbol")
        out["_side"] = cmd.get("_side")
    return out


@router.get("/state")
async def bridge_state(request: Request, since: float = 0.0):
    _same_origin(request)
    user = _require_session(request)
    with _lock:
        ch = _user_channel(request, user)
        now = _now()
        ago = now - ch["ea_seen"] if ch["ea_seen"] else None
        return {
            "online": ago is not None and ago <= EA_ONLINE_S,
            "lastSeenAgo": None if ago is None else round(ago, 1),
            "serverTime": now,
            "snapshot": ch["snapshot"],
            "history": ch["history"],
            "results": [r for r in ch["results"] if r.get("_at", 0) > since],
        }


# ── EA → relay ────────────────────────────────────────────────────────────────
@router.post("/ea", response_class=PlainTextResponse)
async def ea_sync(request: Request):
    """The EA posts its snapshot as JSON and receives pending commands as
    plain text, one per line, because MQL5 has no JSON parser:

        CMD|id|type|symbol|side|volume|price|sl|tp|ticket      ("-" = empty)
    """
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    with _lock:
        ch = _channel(request)
        now = _now()
        ch["ea_seen"] = now

        snap = {k: body.get(k) for k in ("account", "positions", "orders", "limits", "ea")}
        snap["at"] = now
        ch["snapshot"] = snap
        if isinstance(body.get("history"), list):
            ch["history"] = {"at": now, "deals": body["history"][:200]}

        cid = hashlib.sha256(request.headers.get("x-bridge-key", "").encode()).hexdigest()
        deals = body["history"][:200] if isinstance(body.get("history"), list) else None
        for hook in SNAPSHOT_HOOKS:
            try:
                hook(cid, snap, deals)
            except Exception:       # tracking must never break order flow
                pass

        results = body.get("results")
        for r in (results if isinstance(results, list) else [])[:20]:
            if isinstance(r, dict) and _ID_RE.match(str(r.get("id", ""))):
                r = dict(r)
                r["_at"] = now
                ch["results"].append(r)

        lines = ["OK|%d" % int(now)]
        while ch["queue"]:
            cmd = ch["queue"].popleft()
            if now - cmd["ts"] > CMD_TTL_S:
                ch["results"].append({"id": cmd["id"], "ok": False, "_at": now,
                                      "msg": "Expired before MT5 collected it — not executed"})
                continue
            lines.append("|".join([
                "CMD", cmd["id"], cmd["type"], cmd["symbol"] or "-", cmd["side"] or "-",
                _fmt(cmd["volume"]), _fmt(cmd["price"]), _fmt(cmd["sl"]), _fmt(cmd["tp"]),
                cmd["ticket"] or "-",
            ]))
        return "\n".join(lines) + "\n"
