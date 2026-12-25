"""
Phone notifications for trade events — Web Push (installed PWA) and Telegram.

What it does
  • Registers a device (a browser profile of the PROTrader app) with its Web
    Push subscription and/or a paired Telegram chat.
  • Sends one notification per trade event: executed, pending order filled,
    stop loss hit, take profit hit, position closed.
  • Watches paper positions server-side: the app uploads its open paper
    positions, this module subscribes to Deriv ticks for those symbols and
    fires the notification the moment a stop or target is crossed — app open
    or not. The close is recorded here and the app reconciles it on its next
    sync, so the paper book never disagrees with what the phone was told.
  • Watches MT5 through the bridge: every EA snapshot is diffed for new
    positions (executed) and new closing deals (stop / target / manual, with
    the broker's own reason and realised P&L).

Configuration (environment)
  VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT   Web Push (generate once:
        python -c "from py_vapid import Vapid; v=Vapid(); v.generate_keys(); ..."
        or `vapid --gen`; the subject is a mailto: or https: URL)
  TELEGRAM_BOT_TOKEN                                    from @BotFather
  NOTIFY_STATE                                          state file path
        (default /var/data/notify.json when that disk is mounted, else ./notify_state.json)

Without the keys the endpoints still answer and the app shows what is missing.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import math
import os
import queue
import re
import secrets
import socket
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urlsplit

import requests
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

log = logging.getLogger("notify")
router = APIRouter(prefix="/api/notify")

def _key_env(name: str, default: str = "") -> str:
    """Keys and tokens contain no whitespace, so any that arrives (a line
    wrapped while copying from a phone, a trailing newline) is dropped."""
    return re.sub(r"\s+", "", os.environ.get(name, default))


VAPID_PUBLIC = _key_env("VAPID_PUBLIC_KEY")
VAPID_PRIVATE = _key_env("VAPID_PRIVATE_KEY")
VAPID_SUBJECT = os.environ.get("VAPID_SUBJECT", "mailto:support@protraderacademy.company").strip()
TG_TOKEN = _key_env("TELEGRAM_BOT_TOKEN")
DEFAULT_DERIV_WS = "wss://api.derivws.com/trading/v1/options/ws/public"
DERIV_WS = os.environ.get("DERIV_WS_URL", "").strip() or DEFAULT_DERIV_WS

_DEVICE_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9._-]{16,128}$")
MAX_DEVICES = 500
SEEN_KEEP = 400          # de-dupe memory per device (event keys)
CLOSED_KEEP = 50         # unacknowledged server-side closes kept per device
ALERT_KEEP = 40          # max active/triggered price alerts retained per device
_ALLOWED_TONES = ("chime", "bell", "pulse", "radar", "soft", "none")
_last_tick_px: dict[str, float] = {}

try:
    from pywebpush import webpush, WebPushException   # type: ignore
except Exception:                                      # dependency missing → push disabled
    webpush = None
    WebPushException = Exception


def _state_path() -> str:
    p = os.environ.get("NOTIFY_STATE", "").strip()
    if p:
        return p
    if os.path.ismount("/var/data") and os.access("/var/data", os.W_OK):
        return "/var/data/notify.json"
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "notify_state.json")


STATE_PATH = _state_path()
_lock = threading.RLock()
_state: dict = {"devices": {}, "tg_codes": {}}


def _load() -> None:
    global _state
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            d = json.load(f)
        if isinstance(d, dict) and isinstance(d.get("devices"), dict):
            _state = {"devices": d["devices"], "tg_codes": d.get("tg_codes") or {}, "acct_seen": d.get("acct_seen") or {}}
    except FileNotFoundError:
        pass
    except Exception as e:                              # a corrupt file must not stop the app
        log.warning("notify state unreadable (%s) — starting empty", e)


def _save() -> None:
    try:
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_state, f)
        os.replace(tmp, STATE_PATH)
    except Exception as e:
        log.warning("notify state not saved: %s", e)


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


def _request_user(request: Request) -> Optional[dict]:
    try:
        import accounts
        return accounts.user_from_request(request)
    except Exception:
        return None


def _assert_device_owner(d: dict, user: Optional[dict]) -> None:
    owner = d.get("user")
    if owner is not None and (not user or user.get("id") != owner):
        raise HTTPException(403, "This device belongs to a signed-in account.")


def _is_global_ip(addr: str) -> bool:
    ip = ipaddress.ip_address(addr)
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return bool(ip.is_global)


def _validate_push_endpoint(endpoint: Any, *, require_dns: bool = False) -> str:
    if not isinstance(endpoint, str) or not endpoint or len(endpoint) > 2048:
        raise HTTPException(400, "Invalid push endpoint")
    parsed = urlsplit(endpoint)
    host = (parsed.hostname or "").strip().lower()
    if (parsed.scheme != "https" or not host
            or parsed.username is not None or parsed.password is not None):
        raise HTTPException(400, "Push endpoint must be a valid https URL")
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        raise HTTPException(400, "Push endpoint host is not allowed")
    try:
        if not _is_global_ip(host):
            raise HTTPException(400, "Push endpoint host is not allowed")
        return endpoint
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        if require_dns:
            raise HTTPException(400, "Push endpoint host could not be resolved")
        return endpoint
    if not infos:
        if require_dns:
            raise HTTPException(400, "Push endpoint host could not be resolved")
        return endpoint
    for _, _, _, _, sockaddr in infos:
        addr = sockaddr[0]
        try:
            if not _is_global_ip(addr):
                raise HTTPException(400, "Push endpoint host is not allowed")
        except ValueError:
            raise HTTPException(400, "Push endpoint host is not allowed")
    return endpoint


def _validate_push_sub(sub: Any) -> Optional[dict]:
    if sub is None or sub == "" or sub == {}:
        return None
    if not isinstance(sub, dict) or not sub.get("endpoint"):
        raise HTTPException(400, "Invalid push subscription")
    endpoint = _validate_push_endpoint(sub.get("endpoint"), require_dns=False)
    clean: dict[str, Any] = {"endpoint": endpoint}
    if "expirationTime" in sub and (sub["expirationTime"] is None or isinstance(sub["expirationTime"], (int, float))):
        clean["expirationTime"] = sub["expirationTime"]
    keys = sub.get("keys")
    if isinstance(keys, dict):
        clean_keys = {k: str(v)[:512] for k, v in keys.items() if k in ("p256dh", "auth") and isinstance(v, str)}
        if clean_keys:
            clean["keys"] = clean_keys
    return clean


def _device(device_id: str, create: bool = True) -> dict:
    if not _DEVICE_RE.match(device_id or ""):
        raise HTTPException(400, "Malformed device id")
    d = _state["devices"].get(device_id)
    if d is None:
        if not create:
            raise HTTPException(404, "Unknown device")
        if len(_state["devices"]) >= MAX_DEVICES:
            # Prefer evicting unbound/empty guest entries before active or signed-in devices.
            oldest = min(
                _state["devices"],
                key=lambda k: (
                    1 if (_state["devices"][k].get("user") is not None
                          or _state["devices"][k].get("push")
                          or _state["devices"][k].get("tg")
                          or _state["devices"][k].get("paper")
                          or _state["devices"][k].get("price_alerts")
                          or (_state["devices"][k].get("news_alerts") or {}).get("event_ids")) else 0,
                    _state["devices"][k].get("touched", 0),
                ),
            )
            _state["devices"].pop(oldest, None)
        d = _state["devices"][device_id] = {
            "push": None, "tg": None, "bridge": None, "prefs": {},
            "alert_prefs": {}, "price_alerts": {}, "triggered_alerts": [],
            "news_alerts": {"event_ids": [], "high_impact": True, "pre_min": 5},
            "paper": {}, "closed": [], "seen": [], "touched": time.time(),
            "mt5_seen_positions": None, "mt5_last_deal": 0,
        }
    else:
        d.setdefault("alert_prefs", {})
        d.setdefault("price_alerts", {})
        d.setdefault("triggered_alerts", [])
        d.setdefault("news_alerts", {"event_ids": [], "high_impact": True, "pre_min": 5})
    d["touched"] = time.time()
    return d


async def _body(request: Request) -> dict:
    try:
        b = await request.json()
    except Exception:
        raise HTTPException(400, "Body must be JSON")
    if not isinstance(b, dict):
        raise HTTPException(400, "Expected a JSON object")
    return b


# ── message copy ─────────────────────────────────────────────────────────────
def _money(v: Any, ccy: str = "USD") -> str:
    try:
        v = float(v)
        if not math.isfinite(v):
            return "—"
    except (TypeError, ValueError):
        return "—"
    s = f"{abs(v):,.2f}"
    return ("+" if v >= 0 else "−") + s + " " + ccy


def _px(v: Any, dp: Any) -> str:
    try:
        f = float(v)
        if not math.isfinite(f):
            return "—"
        d = max(0, min(8, int(dp) if dp is not None else 2))
        return f"{f:,.{d}f}"
    except (TypeError, ValueError, OverflowError):
        return str(v)


def format_event(ev: dict) -> tuple[str, str]:
    """(title, body) in the TradeLocker / MT5 register: symbol and what happened
    in the title, side · size · price · money in the body."""
    sym = ev.get("label") or ev.get("symbol") or "Position"
    side = str(ev.get("side") or "").upper()
    vol = ev.get("volume")
    acct = ev.get("account") or "paper"
    acct_tag = "" if acct == "paper" else f" · {acct}"
    ccy = ev.get("ccy") or "USD"
    dp = ev.get("dp")
    t = ev.get("type")
    if t == "executed":
        title = f"{sym} · {side.title()} {vol} filled"
        parts = [f"at {_px(ev.get('price'), dp)}"]
        if ev.get("sl") is not None: parts.append(f"SL {_px(ev['sl'], dp)}")
        if ev.get("tp") is not None: parts.append(f"TP {_px(ev['tp'], dp)}")
        return title, " · ".join(parts) + acct_tag
    if t == "pending_filled":
        title = f"{sym} · {side.title()} {vol} order filled"
        parts = [f"at {_px(ev.get('price'), dp)}"]
        if ev.get("sl") is not None: parts.append(f"SL {_px(ev['sl'], dp)}")
        if ev.get("tp") is not None: parts.append(f"TP {_px(ev['tp'], dp)}")
        return title, " · ".join(parts) + acct_tag
    if t in ("sl", "tp", "closed", "stopout"):
        what = {"sl": "Stop loss hit", "tp": "Take profit hit", "closed": "Position closed", "stopout": "Stop out"}[t]
        title = f"{sym} · {what}"
        body = f"{side} {vol} closed at {_px(ev.get('price'), dp)} · {_money(ev.get('pnl'), ccy)}"
        return title, body + acct_tag
    if t == "price_alert":
        cond = ev.get("condition") or "cross"
        cond_txt = {"above": "Rose to", "below": "Fell to", "cross": "Crossed"}.get(cond, "Hit")
        lbl = str(ev.get("label") or "Price alert").strip() or "Price alert"
        title = f"{sym} · {lbl}"
        hit_px = ev.get("hit_price") if ev.get("hit_price") is not None else ev.get("price")
        body = f"{cond_txt} {_px(ev.get('price'), dp)} · Now {_px(hit_px, dp)}"
        note = str(ev.get("note") or "").strip()
        if note:
            body += f" · {note}"
        return title, body
    if t in ("news_pre", "news_release", "news_actual"):
        ccy_e = str(ev.get("currency") or "NEWS").upper()
        ev_title = str(ev.get("title") or "Economic event")
        unit = str(ev.get("unit") or "")
        def _fmt_ev_num(v: Any) -> Optional[str]:
            if v is None:
                return None
            try:
                f = float(v)
                if not math.isfinite(f):
                    return None
                return (f"{int(f)}" if f == int(f) else f"{f:g}") + unit
            except (TypeError, ValueError):
                return str(v)
        fc = _fmt_ev_num(ev.get("forecast"))
        pv = _fmt_ev_num(ev.get("prev"))
        if t == "news_pre":
            mins = int(ev.get("pre_min") or 5)
            imp_lbl = {"hi": "High", "md": "Medium", "lo": "Low"}.get(ev.get("imp"), "Scheduled")
            parts = [f"{imp_lbl} impact"]
            if fc is not None:
                parts.append(f"Forecast {fc}")
            return f"{ccy_e} Release in {mins}m · {ev_title}", " · ".join(parts)
        if t == "news_release":
            parts = ["Release time reached"]
            if fc is not None:
                parts.append(f"Forecast {fc}")
            if pv is not None:
                parts.append(f"Prev {pv}")
            return f"{ccy_e} News Released · {ev_title}", " · ".join(parts)
        act = _fmt_ev_num(ev.get("actual")) or "—"
        parts = [f"Actual {act}"]
        if fc is not None:
            parts.append(f"Forecast {fc}")
        if pv is not None:
            parts.append(f"Prev {pv}")
        return f"{ccy_e} Actual Out: {act} · {ev_title}", " · ".join(parts)
    if t == "test":
        return "PROTrader notifications are on", "You'll hear about fills, stops and targets here."
    return f"{sym} · {t}", ev.get("body") or ""


# ── delivery ─────────────────────────────────────────────────────────────────
def _send_push(sub: dict, title: str, body: str, data: dict) -> int:
    """1 delivered, 0 failed (try again later), -1 subscription gone for good."""
    if not (webpush and VAPID_PRIVATE and VAPID_PUBLIC):
        return 0
    try:
        _validate_push_endpoint((sub or {}).get("endpoint"), require_dns=True)
    except HTTPException:
        log.info("push skipped: disallowed endpoint")
        return 0
    payload = json.dumps({
        "title": title,
        "body": body,
        "data": data,
        "tag": data.get("tag"),
        "silent": bool(data.get("silent")),
        "renotify": bool(data.get("renotify")),
    })
    try:
        webpush(subscription_info=sub, data=payload, ttl=600,
                vapid_private_key=VAPID_PRIVATE,
                vapid_claims={"sub": VAPID_SUBJECT},
                headers={"Urgency": "high"})
        return 1
    except WebPushException as e:                       # 404/410 = unsubscribed or expired
        code = getattr(getattr(e, "response", None), "status_code", None)
        log.info("push failed (%s): %s", code, e)
        return -1 if code in (404, 410) else 0
    except Exception as e:
        log.info("push failed: %s", e)
        return 0


def _redact(e: BaseException) -> str:
    """An error's text with the bot token removed — requests quotes the URL."""
    s = f"{type(e).__name__}: {e}"
    return s.replace(TG_TOKEN, "<token>") if TG_TOKEN else s


def _send_tg(chat_id: str, title: str, body: str, button: Optional[tuple] = None, silent: bool = False) -> bool:
    if not TG_TOKEN or not chat_id:
        return False
    text = f"<b>{_esc(title)}</b>\n{_esc(body)}"
    msg = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
    if silent:
        msg["disable_notification"] = True
    if button:
        msg["reply_markup"] = {"inline_keyboard": [[{"text": button[0], "url": button[1]}]]}
    try:
        r = requests.post(f"https://api.telegram.org/bot{TG_TOKEN}/sendMessage", json=msg, timeout=8)
        return r.ok
    except Exception as e:
        log.info("telegram failed: %s", _redact(e))
        return False


def _esc(s: str) -> str:
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _account(d: dict) -> Optional[dict]:
    """Settings of the account this device is signed in to: notification
    choices and the linked Telegram chat live on the account, so every device
    of that person shares them. None for a guest device."""
    uid = d.get("user")
    if not uid:
        return None
    try:
        import accounts
        return {"id": uid, "prefs": (accounts.get_setting(uid, "notify").get("prefs") or {}),
                "tg": accounts.telegram_chat(uid), "tgInfo": accounts.telegram_of(uid)}
    except Exception as e:
        log.info("account settings unavailable: %s", e)
        return None


def _account_seen(uid: Any, key: str) -> bool:
    """Telegram goes to the account's chat once per event, however many of
    that person's devices report it."""
    seen = _state.setdefault("acct_seen", {}).setdefault(str(uid), [])
    if key in seen:
        return True
    seen.append(key); del seen[:-SEEN_KEEP]
    return False


_outbox: "queue.Queue[dict]" = queue.Queue()


def _category_for(ev_type: Optional[str]) -> str:
    t = str(ev_type or "")
    if t == "price_alert":
        return "price"
    if t in ("news_pre", "news_release", "news_actual"):
        return "news"
    return "trade"


def _parse_hhmm(raw: Any) -> Optional[int]:
    m = re.match(r"^(\d{2}):(\d{2})$", str(raw or "").strip())
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    if hh > 23 or mm > 59:
        return None
    return hh * 60 + mm


def _clean_alert_prefs(raw: Any) -> dict:
    r = raw if isinstance(raw, dict) else {}
    rn = r.get("news") if isinstance(r.get("news"), dict) else {}
    rp = r.get("price") if isinstance(r.get("price"), dict) else {}
    rd = r.get("dnd") if isinstance(r.get("dnd"), dict) else {}
    def _vol(v: Any, default: float) -> float:
        try:
            f = float(v)
            return max(0.0, min(1.0, round(f, 2))) if math.isfinite(f) else default
        except (TypeError, ValueError):
            return default
    def _tone(v: Any, default: str) -> str:
        s = str(v or "").lower().strip()
        return s if s in _ALLOWED_TONES else default
    try:
        tz_off = max(-840, min(840, int(rd.get("tzOffsetMin") or 0)))
    except (TypeError, ValueError):
        tz_off = 0
    try:
        pre = int(rn.get("preReleaseMin", 5))
    except (TypeError, ValueError):
        pre = 5
    return {
        "news": {
            "enabled": rn.get("enabled", True) is not False,
            "tone": _tone(rn.get("tone"), "chime"),
            "volume": _vol(rn.get("volume"), 0.8),
            "highImpactAuto": rn.get("highImpactAuto", True) is not False,
            "preReleaseMin": pre if pre in (0, 5, 15) else 5,
        },
        "price": {
            "enabled": rp.get("enabled", True) is not False,
            "tone": _tone(rp.get("tone"), "bell"),
            "volume": _vol(rp.get("volume"), 0.85),
        },
        "dnd": {
            "enabled": bool(rd.get("enabled", False)),
            "quietHours": bool(rd.get("quietHours", False)),
            "quietStart": str(rd.get("quietStart") or "22:00")[:5] if _parse_hhmm(rd.get("quietStart")) is not None else "22:00",
            "quietEnd": str(rd.get("quietEnd") or "07:00")[:5] if _parse_hhmm(rd.get("quietEnd")) is not None else "07:00",
            "tzOffsetMin": tz_off,
        },
    }


def _is_silent_for(d: dict, cat: str, now_ts: Optional[float] = None) -> bool:
    ap = d.get("alert_prefs") or {}
    dnd = ap.get("dnd") or {}
    if dnd.get("enabled"):
        return True
    if dnd.get("quietHours"):
        start = _parse_hhmm(dnd.get("quietStart"))
        end = _parse_hhmm(dnd.get("quietEnd"))
        if start is not None and end is not None and start != end:
            off = int(dnd.get("tzOffsetMin") or 0) * 60
            dt = datetime.fromtimestamp((now_ts if now_ts is not None else time.time()) + off, tz=timezone.utc)
            mins = dt.hour * 60 + dt.minute
            if (start < end and start <= mins < end) or (start > end and (mins >= start or mins < end)):
                return True
    if cat in ("news", "price"):
        cc = ap.get(cat) or {}
        if cc.get("tone") == "none":
            return True
        try:
            if float(cc.get("volume", 1.0)) <= 0.0:
                return True
        except (TypeError, ValueError):
            pass
    return False


def _deliver(device_id: str, d: dict, ev: dict, key: Optional[str] = None, sync: bool = False) -> dict:
    """Decide one event for every channel the device has. `key` de-duplicates:
    the same (device, key) is delivered once, whoever reports it first.

    The caller holds _lock. Nothing here touches the network: the resolved
    message is handed to the sender thread, so a slow push gateway or Telegram
    (up to ~16 s) never stalls the bridge's lock, the tick feed or a request.
    With `sync` the job is returned instead, for a caller that will send it
    itself once the lock is released (the "Send a test" button)."""
    if key:
        if key in d["seen"]:
            return {"sent": False, "dup": True}
        d["seen"].append(key)
        del d["seen"][:-SEEN_KEEP]
    acct = _account(d)
    prefs = (acct["prefs"] if acct else d.get("prefs")) or {}
    ev_type = str(ev.get("type") or "")
    cat = _category_for(ev_type)
    ap = d.get("alert_prefs") or {}
    if ev_type != "test":
        if cat == "price" and ((ap.get("price") or {}).get("enabled", True) is False or prefs.get("price_alert", True) is False):
            return {"sent": False, "muted": True}
        if cat == "news" and ((ap.get("news") or {}).get("enabled", True) is False or prefs.get("news_alert", True) is False):
            return {"sent": False, "muted": True}
        if cat == "trade" and prefs.get(ev_type, True) is False:
            return {"sent": False, "muted": True}
    title, body = format_event(ev)
    silent = _is_silent_for(d, cat) if ev_type != "test" else False
    renotify = bool(ev.get("renotify") or ev_type == "news_actual")
    default_url = (
        f"/app?open=events&ev={ev['event_id']}" if ev.get("event_id")
        else (f"/app?sym={ev['symbol']}" if ev.get("symbol") else "/app")
    )
    data = {
        "tag": key or f"{ev_type}-{int(time.time())}",
        "sym": ev.get("symbol"),
        "type": ev_type,
        "category": cat,
        "silent": silent,
        "renotify": renotify,
        "eventId": ev.get("event_id"),
        "url": ev.get("url") or default_url,
    }
    tg = None
    if acct:
        if acct["tg"] and (not key or ev_type == "test" or not _account_seen(acct["id"], key)):
            tg = acct["tg"]
    elif d.get("tg"):
        tg = d["tg"]
    job = {"device": device_id, "sub": d.get("push"), "tg": tg, "title": title, "body": body, "data": data}
    if not job["sub"] and not tg:
        return {"sent": False, "push": False, "tg": False}
    if sync:
        return {"sent": True, "job": job}
    _outbox.put(job)
    return {"sent": True, "queued": True, "push": bool(job["sub"]), "tg": bool(tg), "silent": silent}


def _send(job: dict) -> dict:
    """Deliver one resolved message. Runs with no lock held."""
    out = {"push": False, "tg": False}
    if job.get("sub"):
        r = _send_push(job["sub"], job["title"], job["body"], job["data"])
        out["push"] = r == 1
        if r == -1:                                     # gone for good: forget the subscription
            with _lock:
                d = _state["devices"].get(job["device"])
                if d and d.get("push") == job["sub"]:
                    d["push"] = None
                    _save()
    if job.get("tg"):
        if (job.get("data") or {}).get("silent"):
            out["tg"] = _send_tg(job["tg"], job["title"], job["body"], silent=True)
        else:
            out["tg"] = _send_tg(job["tg"], job["title"], job["body"])
    if job.get("email"):
        out["email"] = _send_email_resend(job["email"], job["title"], job["body"])
    out["sent"] = out["push"] or out["tg"] or out.get("email", False)
    return out


def _send_email_resend(to_email: str, title: str, body: str) -> bool:
    """Optional transactional email dispatch via Resend when RESEND_API_KEY & NOTIFY_EMAIL_FROM are configured."""
    api_key = os.environ.get("RESEND_API_KEY", "").strip()
    sender = os.environ.get("NOTIFY_EMAIL_FROM", "").strip()
    if not api_key or not sender or not to_email or os.environ.get("PROTRADER_LOCAL_PREVIEW") == "1":
        return False
    try:
        r = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"from": sender, "to": [to_email], "subject": title[:140], "text": body},
            timeout=10,
        )
        return 200 <= r.status_code < 300
    except Exception:
        return False


def flush_outbox() -> int:
    """Send everything queued, on the calling thread. For tests and for a
    shutdown hook; in service the sender thread does this continuously."""
    n = 0
    while True:
        try:
            job = _outbox.get_nowait()
        except queue.Empty:
            return n
        _send(job); n += 1


class _Sender(threading.Thread):
    """Drains the outbox: one message at a time, in order, off every lock."""
    def __init__(self):
        super().__init__(daemon=True, name="notify-sender")

    def run(self) -> None:
        while True:
            job = _outbox.get()
            try:
                _send(job)
            except Exception as e:
                log.warning("notification not sent: %s", _redact(e))


# ── endpoints ────────────────────────────────────────────────────────────────
_tg_username: Optional[str] = None


def _bot_username() -> Optional[str]:
    global _tg_username
    if not TG_TOKEN:
        return None
    if _tg_username is None:
        try:
            r = requests.get(f"https://api.telegram.org/bot{TG_TOKEN}/getMe", timeout=6).json()
            _tg_username = (r.get("result") or {}).get("username") or ""
        except Exception:
            _tg_username = ""
    return _tg_username or None


@router.get("/config")
def config() -> dict:
    return {
        "push": bool(webpush and VAPID_PUBLIC and VAPID_PRIVATE),
        "vapidPublicKey": VAPID_PUBLIC or None,
        "telegram": bool(TG_TOKEN),
        "botUsername": _bot_username(),
        "paperWatch": True,
    }


@router.post("/register")
async def register(request: Request) -> dict:
    """The app calls this on every load and whenever a channel changes. It is
    idempotent, so a redeploy that lost the state file heals itself."""
    _same_origin(request)
    b = await _body(request)
    return await run_in_threadpool(_register, request, b)        # SQLite and the lock: off the event loop


def _register(request: Request, b: dict) -> dict:
    user = _request_user(request)
    with _lock:
        d = _device(str(b.get("device", "")))
        _assert_device_owner(d, user)
        if user:
            d["user"] = user["id"]                        # bind this browser's device to the signed-in account
        if user and isinstance(b.get("prefs"), dict):
            import accounts
            accounts.put_setting(user["id"], "notify", {"prefs": {k: bool(v) for k, v in b["prefs"].items()}})
            b.pop("prefs")
        if "push" in b:
            d["push"] = _validate_push_sub(b["push"])
        if "tg" in b:
            if b["tg"] is None or b["tg"] == "":
                d["tg"] = None
            else:
                raise HTTPException(400, "Telegram must be paired with /start code.")
        if "prefs" in b and isinstance(b["prefs"], dict):
            d["prefs"] = {k: bool(v) for k, v in b["prefs"].items()}
        if "bridgeKey" in b:
            k = str(b["bridgeKey"] or "")
            d["bridge"] = hashlib.sha256(k.encode()).hexdigest() if _KEY_RE.match(k) else None
        _save()
        return _status(d)


def _status(d: dict) -> dict:
    acct = _account(d)
    if acct:
        info = acct["tgInfo"] or {}
        return {"push": bool(d.get("push")), "tg": bool(acct["tg"]), "tgChat": None, "account": True,
                "tgUser": info.get("username") or info.get("name") or None,
                "prefs": acct["prefs"], "bridge": bool(d.get("bridge")),
                "watching": len(d.get("paper") or {}), "pendingCloses": len(d.get("closed") or [])}
    return {"push": bool(d.get("push")), "tg": bool(d.get("tg")), "tgChat": d.get("tg"), "account": False,
            "prefs": d.get("prefs") or {}, "bridge": bool(d.get("bridge")),
            "watching": len(d.get("paper") or {}), "pendingCloses": len(d.get("closed") or [])}


@router.get("/status")
def status(request: Request, device: str) -> dict:
    # Read-only: must not create state, or an unauthenticated GET with a made-up
    # device id becomes a way to fill the table and evict real devices (see
    # the eviction in _device()).
    user = _request_user(request)
    with _lock:
        d = _device(device, create=False)
        _assert_device_owner(d, user)
        return _status(d)


@router.post("/telegram/code")
async def telegram_code(request: Request) -> dict:
    _same_origin(request)
    b = await _body(request)
    if not TG_TOKEN:
        raise HTTPException(503, "Telegram is not configured on the server")
    return await run_in_threadpool(_telegram_code, request, b)     # getMe is a network call


def _telegram_code(request: Request, b: dict) -> dict:
    user = _request_user(request)
    with _lock:
        d = _device(str(b.get("device", "")))
        _assert_device_owner(d, user)
        code = secrets.token_urlsafe(9).replace("-", "x").replace("_", "y")
        # one live code per device
        for c in [c for c, dev in _state["tg_codes"].items() if dev == b.get("device")]:
            _state["tg_codes"].pop(c, None)
        _state["tg_codes"][code] = str(b.get("device"))
        _save()
    bot_user = _bot_username()
    return {"code": code, "url": f"https://t.me/{bot_user}?start={code}" if bot_user else None}


@router.post("/test")
async def test(request: Request) -> dict:
    _same_origin(request)
    b = await _body(request)

    def work() -> dict:
        user = _request_user(request)
        with _lock:
            d = _device(str(b.get("device", "")), create=False)
            _assert_device_owner(d, user)
            r = _deliver(str(b.get("device")), d, {"type": "test"}, sync=True)
        return _send(r["job"]) if r.get("job") else r          # sent here: lock released, off the event loop
    return await run_in_threadpool(work)


@router.post("/event")
async def event(request: Request) -> dict:
    """An event the app itself observed (a fill, a close it made). Keyed so
    the server-side watcher and the app never double-report one close."""
    _same_origin(request)
    b = await _body(request)
    ev = b.get("event")
    if not isinstance(ev, dict) or ev.get("type") not in ("executed", "pending_filled", "sl", "tp", "closed", "stopout"):
        raise HTTPException(400, "Unknown event")
    return await run_in_threadpool(_event, request, b, ev)


def _event(request: Request, b: dict, ev: dict) -> dict:
    user = _request_user(request)
    with _lock:
        d = _device(str(b.get("device", "")), create=False)
        _assert_device_owner(d, user)
        key = f"{ev.get('account', 'paper')}:{ev.get('id')}:{'open' if ev['type'] in ('executed', 'pending_filled') else 'close'}"
        res = _deliver(str(b.get("device")), d, ev, key)
        # a close the app made itself stops the watcher for that position
        if ev["type"] in ("sl", "tp", "closed", "stopout") and ev.get("account", "paper") == "paper":
            d["paper"].pop(str(ev.get("id")), None)
        _save()
        return res


# ── paper watcher ────────────────────────────────────────────────────────────
@router.post("/paper/sync")
async def paper_sync(request: Request) -> dict:
    """Replace the device's watched paper positions with the app's open book
    and hand back any closes the watcher made that the app has not seen."""
    _same_origin(request)
    b = await _body(request)
    positions = b.get("positions")
    if not isinstance(positions, list):
        raise HTTPException(400, "positions must be a list")
    return await run_in_threadpool(_paper_sync, request, b, positions)


def _paper_sync(request: Request, b: dict, positions: list) -> dict:
    user = _request_user(request)
    with _lock:
        d = _device(str(b.get("device", "")))
        _assert_device_owner(d, user)
        watched = {}
        for p in positions[:100]:
            if not isinstance(p, dict):
                continue
            try:
                volume = float(p.get("volume") or 0)
                entry = float(p["entry"])
                sl = float(p["sl"]) if p.get("sl") is not None else None
                tp = float(p["tp"]) if p.get("tp") is not None else None
                unit = float(p["unit"]) if p.get("unit") is not None else None
                spread = float(p.get("spread") or 0)
                dp = max(0, min(8, int(p.get("dp") if p.get("dp") is not None else 2)))
                if (not math.isfinite(volume) or volume < 0
                        or not math.isfinite(entry) or entry <= 0
                        or not math.isfinite(spread) or spread < 0
                        or (sl is not None and not math.isfinite(sl))
                        or (tp is not None and not math.isfinite(tp))
                        or (unit is not None and not math.isfinite(unit))):
                    continue
                pos = {
                    "id": str(p["id"]), "symbol": str(p["symbol"]), "label": str(p.get("label") or p["symbol"]),
                    "side": "buy" if p.get("side") == "buy" else "sell", "volume": volume,
                    "entry": entry, "sl": sl, "tp": tp, "unit": unit,  # money per 1.0 price move
                    "dp": dp, "spread": spread,
                }
            except (KeyError, TypeError, ValueError):
                continue
            watched[pos["id"]] = pos
        d["paper"] = watched
        # A close judged on levels the app has since changed is not a fill: the
        # app still lists the position, with a different stop or target than the
        # one that "fired". Drop it here so the app never sees it, and keep
        # watching the position on its current levels. A close on the levels the
        # app still has stands: the app was away and adopts it.
        def _superseded(c: dict) -> bool:
            p = watched.get(str(c.get("id")))
            if p is None or "sl" not in c or "tp" not in c:
                return False
            lvl = c.get(c.get("reason"))
            cur = p.get(c.get("reason"))
            return lvl is None or cur is None or abs(float(lvl) - float(cur)) > 1e-9
        d["closed"] = [c for c in (d.get("closed") or []) if not _superseded(c)]
        closed = list(d["closed"])
        _save()
    _feed.want(_all_symbols())
    return {"watching": len(watched), "closed": closed}


@router.post("/paper/ack")
async def paper_ack(request: Request) -> dict:
    _same_origin(request)
    b = await _body(request)
    return await run_in_threadpool(_paper_ack, request, b)


def _paper_ack(request: Request, b: dict) -> dict:
    user = _request_user(request)
    ids = {str(i) for i in (b.get("ids") or [])}
    with _lock:
        d = _device(str(b.get("device", "")), create=False)
        _assert_device_owner(d, user)
        d["closed"] = [c for c in d.get("closed") or [] if c["id"] not in ids]
        _save()
        return {"pendingCloses": len(d["closed"])}


@router.post("/alerts/sync")
async def alerts_sync(request: Request) -> dict:
    """Sync active price alerts, armed news releases, and per-type sound/DND
    preferences from the app so the server can deliver background & lock-screen
    alerts even when no tab is open."""
    _same_origin(request)
    b = await _body(request)
    return await run_in_threadpool(_alerts_sync, request, b)


def _alerts_sync(request: Request, b: dict) -> dict:
    user = _request_user(request)
    with _lock:
        d = _device(str(b.get("device", "")))
        _assert_device_owner(d, user)
        if user:
            d["user"] = user["id"]
        ack_ids = {str(i) for i in (b.get("ackAlertIds") or [])}
        if ack_ids:
            d["triggered_alerts"] = [c for c in (d.get("triggered_alerts") or []) if str(c.get("id")) not in ack_ids]

        if "alertPrefs" in b and isinstance(b.get("alertPrefs"), dict):
            d["alert_prefs"] = _clean_alert_prefs(b["alertPrefs"])

        if "priceAlerts" in b:
            raw_pa = b.get("priceAlerts")
            if not isinstance(raw_pa, list):
                raise HTTPException(400, "priceAlerts must be a list")
            already_triggered = {str(c.get("id")) for c in (d.get("triggered_alerts") or [])}
            watched_alerts: dict[str, dict] = {}
            for a in raw_pa[:ALERT_KEEP]:
                if not isinstance(a, dict):
                    continue
                try:
                    aid = str(a["id"])[:64]
                    sym = str(a["sym"])[:40]
                    dsym = str(a.get("derivSym") or sym)[:40]
                    price = float(a["price"])
                    cond = str(a.get("condition") or "cross")
                    if cond not in ("above", "below", "cross"):
                        cond = "cross"
                    if not aid or not sym or not math.isfinite(price):
                        continue
                    if aid in ack_ids or aid in already_triggered:
                        continue
                    sp_raw = a.get("startPrice")
                    start_px = float(sp_raw) if sp_raw is not None and math.isfinite(float(sp_raw)) else None
                    dp = max(0, min(8, int(a.get("dp") if a.get("dp") is not None else 2)))
                    watched_alerts[aid] = {
                        "id": aid,
                        "sym": sym,
                        "deriv_sym": dsym,
                        "label": str(a.get("label") or "Price alert")[:40],
                        "note": str(a.get("note") or "")[:180],
                        "condition": cond,
                        "price": price,
                        "start_price": start_px,
                        "dp": dp,
                    }
                except (KeyError, TypeError, ValueError):
                    continue
            d["price_alerts"] = watched_alerts

        if "newsAlerts" in b and isinstance(b.get("newsAlerts"), dict):
            na = b["newsAlerts"]
            ev_ids = [str(x)[:80] for x in (na.get("eventIds") or []) if x][:100]
            try:
                pre_min = int(na.get("preMin", 5))
            except (TypeError, ValueError):
                pre_min = 5
            d["news_alerts"] = {
                "event_ids": ev_ids,
                "high_impact": bool(na.get("highImpact", True)),
                "pre_min": pre_min if pre_min in (0, 5, 15) else 5,
            }

        triggered = list(d.get("triggered_alerts") or [])
        na_cur = d.get("news_alerts") or {}
        pa_count = len(d.get("price_alerts") or {})
        _save()
    _feed.want(_all_symbols())
    return {
        "watchingPriceAlerts": pa_count,
        "watchingNews": len(na_cur.get("event_ids") or []),
        "highImpact": bool(na_cur.get("high_impact", True)),
        "triggeredAlerts": triggered,
    }


def _all_symbols() -> set:
    with _lock:
        out = set()
        for d in _state["devices"].values():
            for p in (d.get("paper") or {}).values():
                out.add(p["symbol"])
            for a in (d.get("price_alerts") or {}).values():
                out.add(a.get("deriv_sym") or a["sym"])
        return out


def _on_tick(symbol: str, quote: float, tbid: Optional[float] = None, task: Optional[float] = None) -> None:
    """Runs on every Deriv tick for a watched symbol. Checks paper SL/TP
    positions and synced price alerts cleanly under lock."""
    fired = []
    price_hit = False
    with _lock:
        prev_px = _last_tick_px.get(symbol)
        _last_tick_px[symbol] = quote
        for dev_id, d in _state["devices"].items():
            for pid, p in list((d.get("paper") or {}).items()):
                if p["symbol"] != symbol:
                    continue
                if tbid is not None and task is not None and task >= tbid:
                    bid, ask = tbid, task
                else:
                    half = (p.get("spread") or 0) / 2
                    bid, ask = quote - half, quote + half
                reason = None; price = None
                if p["side"] == "buy":
                    if p["sl"] is not None and bid <= p["sl"]: reason, price = "sl", bid
                    elif p["tp"] is not None and bid >= p["tp"]: reason, price = "tp", bid
                else:
                    if p["sl"] is not None and ask >= p["sl"]: reason, price = "sl", ask
                    elif p["tp"] is not None and ask <= p["tp"]: reason, price = "tp", ask
                if not reason:
                    continue
                dirn = 1 if p["side"] == "buy" else -1
                pnl = (price - p["entry"]) * dirn * abs(p["unit"]) if p.get("unit") is not None else None   # apps opened before v156 send a sell's unit with a minus: counted twice, a winning sell read as a loss
                d["paper"].pop(pid, None)
                rec = {"id": pid, "reason": reason, "price": round(price, p["dp"]), "pnl": pnl, "at": time.time(),
                       "sl": p["sl"], "tp": p["tp"]}      # the levels this close was judged on
                d["closed"].append(rec); del d["closed"][:-CLOSED_KEEP]
                ev = {"type": reason, "account": "paper", "id": pid, "symbol": symbol, "label": p["label"],
                      "side": p["side"], "volume": p["volume"], "price": price, "pnl": pnl, "dp": p["dp"]}
                fired.append((dev_id, d, ev, f"paper:{pid}:close"))

            for aid, a in list((d.get("price_alerts") or {}).items()):
                match_sym = a.get("deriv_sym") or a.get("sym")
                if match_sym != symbol:
                    continue
                target = float(a["price"])
                cond = a.get("condition") or "cross"
                start_px = a.get("start_price")
                hit = False
                if cond == "above":
                    hit = quote >= target
                elif cond == "below":
                    hit = quote <= target
                else:
                    if prev_px is not None and ((prev_px < target and quote >= target) or (prev_px > target and quote <= target)):
                        hit = True
                    elif start_px is not None and ((start_px < target and quote >= target) or (start_px > target and quote <= target)):
                        hit = True
                if not hit:
                    continue
                price_hit = True
                d["price_alerts"].pop(aid, None)
                trig = d.setdefault("triggered_alerts", [])
                trig.append({
                    "id": aid,
                    "sym": a["sym"],
                    "price": target,
                    "hit_price": round(quote, a.get("dp", 2)),
                    "condition": cond,
                    "at": time.time(),
                })
                del trig[:-ALERT_KEEP]
                ev = {
                    "type": "price_alert",
                    "id": aid,
                    "symbol": a["sym"],
                    "label": a.get("label") or "Price alert",
                    "price": target,
                    "hit_price": quote,
                    "condition": cond,
                    "note": a.get("note") or "",
                    "dp": a.get("dp", 2),
                }
                fired.append((dev_id, d, ev, f"price:{aid}"))
        if fired:
            _save()
    for dev_id, d, ev, key in fired:
        with _lock:
            _deliver(dev_id, d, ev, key)
    if price_hit:
        _feed.want(_all_symbols())


class _DerivFeed(threading.Thread):
    """One websocket to Deriv, subscribed to whatever the watched positions
    need. Reconnects on its own; sleeps when nothing is watched."""
    def __init__(self):
        super().__init__(daemon=True, name="notify-deriv-feed")
        self._want: set = set(); self._have: set = set(); self._ws = None; self._wake = threading.Event()

    def want(self, symbols: set) -> None:
        self._want = set(symbols); self._wake.set()

    def run(self) -> None:
        try:
            from websockets.sync.client import connect   # websockets ≥ 12
        except Exception as e:
            log.warning("paper watcher off — websockets client unavailable: %s", e); return
        backoff = 2
        while True:
            if not self._want:
                self._wake.wait(30); self._wake.clear(); continue
            try:
                with connect(DERIV_WS or DEFAULT_DERIV_WS, open_timeout=15, close_timeout=5) as ws:
                    self._ws = ws; self._have = set(); backoff = 2
                    ws.send(json.dumps({"ping": 1}))
                    last_ping = time.time()
                    while True:
                        missing = self._want - self._have
                        for n, s in enumerate(missing):
                            if n and n % 10 == 0:
                                ws.send(json.dumps({"ping": 1}))       # Deriv also hangs up after 15 refused requests in a row; a shut market is one
                            ws.send(json.dumps({"ticks": s, "subscribe": 1})); self._have.add(s)
                        if not self._want:
                            break
                        # By the clock, not only when prices pause: Deriv hangs up on a client it has not heard from for two
                        # minutes, and a market that ticks every second never pauses (measured 25 Dec 2026).
                        if time.time() - last_ping > 25:
                            ws.send(json.dumps({"ping": 1})); last_ping = time.time()
                        try:
                            raw = ws.recv(timeout=20)
                        except TimeoutError:
                            continue
                        m = json.loads(raw)
                        t = m.get("tick")
                        if t and t.get("symbol") in self._want:
                            try:
                                _bid = float(t["bid"]) if t.get("bid") is not None else None
                                _ask = float(t["ask"]) if t.get("ask") is not None else None
                                _on_tick(t["symbol"], float(t["quote"]), _bid, _ask)
                            except Exception as e:
                                log.warning("tick handler error: %s", e)
                        elif m.get("error"):
                            log.info("deriv: %s", m["error"].get("message"))
            except Exception as e:
                log.info("deriv feed reconnecting (%s)", e)
                time.sleep(backoff); backoff = min(backoff * 2, 60)


_feed = _DerivFeed()


# ── MT5 through the bridge ───────────────────────────────────────────────────
def mt5_snapshot_hook(cid: str, snap: dict, deals: Optional[list]) -> None:
    """Registered with mt5_bridge.SNAPSHOT_HOOKS. Diffs each EA snapshot for
    the devices that share this bridge: new tickets → executed; new closing
    deals → stop / target / manual with the broker's reason and P&L."""
    fired = []
    changed = False
    with _lock:
        devices = [(k, d) for k, d in _state["devices"].items() if d.get("bridge") == cid]
        if not devices:
            return
        positions = {str(p.get("ticket")): p for p in (snap.get("positions") or []) if isinstance(p, dict)}
        acct = (snap.get("account") or {})
        acct_name = "MT5 real" if acct.get("mode") == "real" else "MT5 demo"
        ccy = acct.get("currency") or "USD"
        for dev_id, d in devices:
            seen = d.get("mt5_seen_positions")
            if seen is None:
                d["mt5_seen_positions"] = list(positions)      # first sight: baseline, no backfill
                changed = True
            else:
                for tk, p in positions.items():
                    if tk not in seen:
                        ev = {"type": "executed", "account": acct_name, "id": tk, "symbol": p.get("symbol"),
                              "label": p.get("symbol"), "side": p.get("side"), "volume": p.get("volume"),
                              "price": p.get("entry"), "sl": p.get("sl") or None, "tp": p.get("tp") or None,
                              "dp": p.get("digits"), "ccy": ccy}
                        fired.append((dev_id, d, ev, f"mt5:{tk}:open"))
                if set(seen) != set(positions):
                    d["mt5_seen_positions"] = list(positions)
                    changed = True
            if deals is not None:
                last = d.get("mt5_last_deal") or 0
                newest = last
                first = not d.get("mt5_hist_init")
                if first:
                    d["mt5_hist_init"] = True
                    changed = True
                for deal in deals:
                    if not isinstance(deal, dict) or deal.get("kind") != "trade":
                        continue
                    when = float(deal.get("time") or 0)
                    if when <= last:
                        continue
                    newest = max(newest, when)
                    if first:
                        continue                                # first sight: baseline, don't replay history
                    why = str(deal.get("reason") or "")
                    t = "sl" if why == "Stop loss" else "tp" if why == "Take profit" else "stopout" if why == "Stop out" else "closed"
                    ev = {"type": t, "account": acct_name, "id": str(deal.get("ticket")), "symbol": deal.get("symbol"),
                          "label": deal.get("symbol"), "side": deal.get("side"), "volume": deal.get("volume"),
                          "price": deal.get("exit"), "pnl": deal.get("profit"), "dp": deal.get("digits"), "ccy": ccy}
                    fired.append((dev_id, d, ev, f"mt5:{deal.get('ticket')}:close"))
                if newest != last:
                    d["mt5_last_deal"] = newest
                    changed = True
        if fired or changed:
            _save()
    for dev_id, d, ev, key in fired:
        with _lock:
            _deliver(dev_id, d, ev, key)


# ── Telegram pairing ─────────────────────────────────────────────────────────
class _TelegramPoller(threading.Thread):
    """Long-polls getUpdates to pair `/start <code>` with the device that
    asked for the code. Nothing else is read from the chat."""
    def __init__(self):
        super().__init__(daemon=True, name="notify-telegram")

    def run(self) -> None:
        if not TG_TOKEN:
            return
        offset = 0
        while True:
            try:
                r = requests.get(f"https://api.telegram.org/bot{TG_TOKEN}/getUpdates",
                                 params={"timeout": 50, "offset": offset, "allowed_updates": json.dumps(["message"])},
                                 timeout=60).json()
                if not r.get("ok"):
                    log.info("telegram getUpdates not ok (%s) — pausing", r.get("description") or r.get("error_code"))
                    time.sleep(5)
                    continue
                for u in r.get("result") or []:
                    offset = max(offset, int(u["update_id"]) + 1)
                    msg = u.get("message") or {}
                    text = str(msg.get("text") or "").strip()
                    chat = msg.get("chat") or {}
                    sender = msg.get("from") or {}
                    if not chat.get("id") or chat.get("type", "private") != "private":
                        continue
                    if text.split("@")[0] in ("/app", "/login") or text == "/start":
                        self._login(sender, chat)
                        continue
                    if not text.startswith("/start"):
                        continue
                    code = text[6:].strip()
                    if code.startswith("L"):                   # link this Telegram to a PROTrader account
                        try:
                            import accounts
                            name = " ".join(x for x in (sender.get("first_name"), sender.get("last_name")) if x)
                            title, body = accounts.telegram_start(code, sender.get("id"), chat["id"], sender.get("username") or "", name)
                        except Exception as e:
                            log.warning("telegram link failed: %s", e)
                            title, body = "PROTrader", "Linking failed. Please try again in a minute."
                        _send_tg(str(chat["id"]), title, body)
                        continue
                    with _lock:
                        dev = _state["tg_codes"].pop(code, None)
                        if dev and dev in _state["devices"]:
                            _state["devices"][dev]["tg"] = str(chat["id"])
                            _save()
                    if dev:
                        _send_tg(str(chat["id"]), "PROTrader connected",
                                 "This chat will receive your fills, stops and targets.")
                    else:
                        _send_tg(str(chat["id"]), "PROTrader",
                                 "Open PROTrader → Notifications → Connect Telegram, and use the link it gives you.")
            except Exception as e:
                log.info("telegram poller: %s", _redact(e))
                time.sleep(5)

    @staticmethod
    def _login(sender: dict, chat: dict) -> None:
        """/app: a one-time link that opens PROTrader signed in as the account
        this Telegram is linked to."""
        try:
            import accounts
            path = accounts.telegram_login_path(sender.get("id"))
        except Exception as e:
            log.warning("telegram login link failed: %s", e); path = None
        if path:
            _send_tg(str(chat["id"]), "Open PROTrader", "This button signs you in. It works once, for 5 minutes.",
                     ("Open PROTrader", accounts.APP_URL + path))
        else:
            _send_tg(str(chat["id"]), "PROTrader",
                     "This Telegram is not linked to a PROTrader account yet. In PROTrader open Account → "
                     "Link Telegram (you need to be signed in with your Academy account).")


CRITICAL_PROP_ALERTS = (
    "prop_breach_warn",
    "prop_kill_switch",
    "prop_external_trade",
    "prop_disconnect",
)


def send_user_alert(
    user_id: Any,
    title: str,
    body: str,
    *,
    key: Optional[str] = None,
    tag: Optional[str] = None,
    sym: Optional[str] = None,
    alert_type: str = "prop_alert",
) -> dict:
    """Queue a direct user alert across Web Push (all user devices) and Telegram.

    Critical Prop Mode alerts bypass user mute preferences.
    """
    if user_id is None:
        return {"sent": False, "queued": 0, "push": 0, "tg": False}
    uid_str = str(user_id)
    bypass_mute = alert_type in CRITICAL_PROP_ALERTS

    acct_prefs: dict = {}
    tg_chat: Optional[str] = None
    user_email: Optional[str] = None
    try:
        import accounts
        try:
            uid_int = int(user_id)
        except (TypeError, ValueError):
            uid_int = None
        if uid_int is not None:
            acct_prefs = (accounts.get_setting(uid_int, "notify").get("prefs") or {})
            tg_chat = accounts.telegram_chat(uid_int)
            if bypass_mute and hasattr(accounts, "get_user"):
                u = accounts.get_user(uid_int)
                if isinstance(u, dict) and u.get("email"):
                    user_email = str(u["email"]).strip()
    except Exception as e:
        log.info("send_user_alert account lookup skipped: %s", e)

    if not bypass_mute and acct_prefs.get(alert_type, True) is False:
        return {"sent": False, "muted": True, "queued": 0, "push": 0, "tg": False}

    data = {"tag": tag or key or f"{alert_type}-{int(time.time())}", "sym": sym, "type": alert_type}
    queued = 0
    push_count = 0
    tg_queued = False
    muted_count = 0
    dirty = False

    with _lock:
        if key and not bypass_mute and _account_seen(uid_str, key):
            return {"sent": False, "dup": True, "queued": 0, "push": 0, "tg": False}
        if key and bypass_mute:
            # Deduplicate critical alerts per key so repeated ticks don't spam
            if _account_seen(uid_str, key):
                return {"sent": False, "dup": True, "queued": 0, "push": 0, "tg": False}
            dirty = True
        elif key:
            dirty = True

        devs = [
            (dev_id, d)
            for dev_id, d in (_state.get("devices") or {}).items()
            if isinstance(d, dict) and d.get("user") is not None and str(d.get("user")) == uid_str
        ]
        for dev_id, d in devs:
            sub = d.get("push")
            if not sub:
                continue
            dev_prefs = d.get("prefs") or {}
            if not bypass_mute and dev_prefs.get(alert_type, True) is False:
                muted_count += 1
                continue
            if key:
                seen = d.setdefault("seen", [])
                if key in seen:
                    continue
                seen.append(key)
                del seen[:-SEEN_KEEP]
                dirty = True
            _outbox.put({"device": dev_id, "sub": sub, "tg": None, "title": title, "body": body, "data": data})
            queued += 1
            push_count += 1

        if tg_chat:
            _outbox.put({"device": None, "sub": None, "tg": tg_chat, "title": title, "body": body, "data": data})
            queued += 1
            tg_queued = True

        email_queued = False
        if user_email and os.environ.get("RESEND_API_KEY", "").strip() and os.environ.get("NOTIFY_EMAIL_FROM", "").strip():
            _outbox.put({"device": None, "sub": None, "tg": None, "email": user_email, "title": title, "body": body, "data": data})
            queued += 1
            email_queued = True

        if dirty:
            _save()

    out = {"sent": queued > 0, "queued": queued, "push": push_count, "tg": tg_queued, "email": email_queued}
    if queued == 0 and muted_count > 0:
        out["muted"] = True
    return out


def delete_user_data(user_id: Any) -> int:
    """Remove all notification devices, pairing codes, and seen keys bound to `user_id`."""
    if user_id is None:
        return 0
    uid_str = str(user_id)
    removed = 0
    with _lock:
        devs = _state.get("devices") or {}
        to_drop = [
            dev_id for dev_id, d in list(devs.items())
            if isinstance(d, dict) and d.get("user") is not None and str(d.get("user")) == uid_str
        ]
        for dev_id in to_drop:
            devs.pop(dev_id, None)
            removed += 1
        if to_drop:
            drop_set = set(to_drop)
            tg_codes = _state.get("tg_codes") or {}
            for code in [c for c, dv in list(tg_codes.items()) if dv in drop_set]:
                tg_codes.pop(code, None)
        acct_seen = _state.get("acct_seen")
        if isinstance(acct_seen, dict):
            acct_seen.pop(uid_str, None)
            try:
                acct_seen.pop(int(user_id), None)
            except (TypeError, ValueError):
                pass
        if removed:
            _save()
            try:
                _feed.want(_all_symbols())
            except Exception:
                pass
    return removed


def _news_event_armed(d: dict, ev: dict) -> bool:
    na = d.get("news_alerts") or {}
    ap = (d.get("alert_prefs") or {}).get("news") or {}
    ev_id = str(ev.get("id") or "")
    if ev_id and ev_id in (na.get("event_ids") or []):
        return True
    hi_auto = ap.get("highImpactAuto", na.get("high_impact", True))
    return bool(hi_auto and ev.get("imp") == "hi")


def _check_news_alerts(events_list: list[dict], now: Optional[float] = None) -> int:
    """Check armed / high-impact news events against `now` with 1-second accuracy.
    Returns count of delivered (queued) alert messages."""
    t_now = float(now if now is not None else time.time())
    sent_count = 0
    dirty = False
    with _lock:
        for e in events_list or []:
            if not isinstance(e, dict) or not e.get("id"):
                continue
            try:
                ev_t = float(e["t"])
            except (KeyError, TypeError, ValueError):
                continue
            ev_id = str(e["id"])
            for dev_id, d in _state["devices"].items():
                if not d.get("push") and not d.get("tg") and not d.get("user"):
                    continue
                if not _news_event_armed(d, e):
                    continue
                na = d.get("news_alerts") or {}
                ap = (d.get("alert_prefs") or {}).get("news") or {}
                try:
                    pre_min = int(ap.get("preReleaseMin", na.get("pre_min", 5)) or 0)
                except (TypeError, ValueError):
                    pre_min = 5
                if ev_t <= t_now <= ev_t + 120:
                    ev = {
                        "type": "news_release",
                        "event_id": ev_id,
                        "currency": e.get("currency") or e.get("cur"),
                        "title": e.get("title"),
                        "imp": e.get("imp"),
                        "forecast": e.get("forecast"),
                        "prev": e.get("prev"),
                        "unit": e.get("unit"),
                    }
                    r = _deliver(dev_id, d, ev, key=f"news:{ev_id}:release")
                    if r.get("sent"):
                        sent_count += 1
                        dirty = True
                elif pre_min > 0 and (ev_t - pre_min * 60) <= t_now < (ev_t - 15):
                    ev = {
                        "type": "news_pre",
                        "event_id": ev_id,
                        "pre_min": pre_min,
                        "currency": e.get("currency") or e.get("cur"),
                        "title": e.get("title"),
                        "imp": e.get("imp"),
                        "forecast": e.get("forecast"),
                        "unit": e.get("unit"),
                    }
                    r = _deliver(dev_id, d, ev, key=f"news:{ev_id}:pre")
                    if r.get("sent"):
                        sent_count += 1
                        dirty = True
        if dirty:
            _save()
    return sent_count


def econ_events_actual_hook(ev_row: dict) -> int:
    """Invoked by econ_events.set_value() immediately when a release actual lands."""
    if not isinstance(ev_row, dict) or not ev_row.get("id") or ev_row.get("actual") is None:
        return 0
    ev_id = str(ev_row["id"])
    sent_count = 0
    dirty = False
    with _lock:
        for dev_id, d in _state["devices"].items():
            if not d.get("push") and not d.get("tg") and not d.get("user"):
                continue
            if not _news_event_armed(d, ev_row):
                continue
            ev = {
                "type": "news_actual",
                "event_id": ev_id,
                "currency": ev_row.get("currency") or ev_row.get("cur"),
                "title": ev_row.get("title"),
                "imp": ev_row.get("imp"),
                "actual": ev_row.get("actual"),
                "forecast": ev_row.get("forecast"),
                "prev": ev_row.get("prev"),
                "unit": ev_row.get("unit"),
                "renotify": True,
            }
            r = _deliver(dev_id, d, ev, key=f"news:{ev_id}:actual")
            if r.get("sent"):
                sent_count += 1
                dirty = True
        if dirty:
            _save()
    return sent_count


class _NewsAlertScheduler(threading.Thread):
    """Checks upcoming economic releases every second so alerts fire at exact release time."""
    def __init__(self):
        super().__init__(daemon=True, name="notify-news-alerts")

    def run(self) -> None:
        cached: list[dict] = []
        last_refresh = 0.0
        while True:
            try:
                now = time.time()
                if now - last_refresh >= 20.0:
                    last_refresh = now
                    import econ_events
                    if econ_events.enabled():
                        cached = econ_events.events_between(int(now - 120), int(now + 1200))
                    else:
                        cached = []
                if cached:
                    _check_news_alerts(cached, now)
            except Exception as e:
                log.debug("news alert scheduler pass skipped: %s", e)
            time.sleep(1.0)


def start() -> None:
    """Call once at import time from dashboard.py."""
    _load()
    try:
        import mt5_bridge
        mt5_bridge.SNAPSHOT_HOOKS.append(mt5_snapshot_hook)
    except Exception as e:
        log.warning("MT5 notifications off: %s", e)
    try:
        import econ_events
        if econ_events_actual_hook not in econ_events.ACTUAL_HOOKS:
            econ_events.ACTUAL_HOOKS.append(econ_events_actual_hook)
    except Exception as e:
        log.warning("Economic release hooks off: %s", e)
    _feed.want(_all_symbols())
    _feed.start()
    _Sender().start()
    _TelegramPoller().start()
    _NewsAlertScheduler().start()
    log.info("notify ready — push:%s telegram:%s state:%s", bool(webpush and VAPID_PUBLIC), bool(TG_TOKEN), STATE_PATH)
