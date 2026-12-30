"""
PROTrader accounts: one person, one account, on every device and browser.

Accounts live in the Academy (protraderacademy.company). The app never
stores a password and never creates an account because it was opened in a
new browser (Telegram's in-app browser, Safari, the installed app...). A
browser without a session is a guest: it works as before, on that device
only, and is labelled "not saved".

Sign-in ("Sign in with Pro Trader Academy"), OAuth-style code flow + PKCE:
  GET  /auth/academy/start      -> Academy /app-login?state=..&challenge=..
  GET  /auth/academy/callback   <- code + state; the server exchanges the code
                                   (with its verifier) at the Academy, then
                                   opens a session for the canonical user.
Who gets a saved workspace: the instructor, and students whose application
is accepted and whose email is verified. Anyone else stays a guest.

The workspace (paper account, trade-management journal, auto-protect,
favourites, drawings) is stored here per user, so it is the same wherever
the person signs in. Other endpoints:
  GET  /api/account/me              who is signed in (or null)
  POST /api/account/logout
  GET  /api/account/workspace       every stored document with its version
  PUT  /api/account/workspace/{key} {data, version}: optimistic concurrency,
                                    409 + the current copy on a stale version
  POST /api/account/handoff         single-use 60 s link that signs another
  GET  /auth/handoff?code=..        browser on this device into the same
                                    account ("Open in Safari" from Telegram)

The instructor's account is also the Sentinel owner (see user_from_request),
so the owner key no longer has to be typed on each device.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Optional
from urllib.parse import urlencode, urlsplit

import requests
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse

log = logging.getLogger("accounts")
router = APIRouter()

HERE = os.path.dirname(os.path.abspath(__file__))
ACADEMY_URL = os.getenv("ACADEMY_URL", "https://protraderacademy.company").rstrip("/")
# Server-to-server exchange. The branded Academy address sits behind
# Cloudflare; if that ever refuses a server request, the Render address is
# tried (the code only counts once it reaches the Academy).
ACADEMY_API_URLS = [u.rstrip("/") for u in os.getenv("ACADEMY_API_URLS", f"{ACADEMY_URL},https://protrader-academy.onrender.com").split(",") if u.strip()]
# The Academy sends people back to this one address, so sign-in starts there
# (the state cookie must be on the same host as the callback).
APP_URL = os.getenv("APP_URL", "https://app.protraderacademy.company").rstrip("/")
SESSION_COOKIE, STATE_COOKIE = "pt_session", "pt_signin"
MORE_COOKIE = "pt_more"          # other accounts signed in on this browser (switcher)
MAX_ACCOUNTS = 5                 # per browser, including the active one
SESSION_DAYS = 30
SESSION_IDLE_S = int(os.getenv("SESSION_IDLE_S", str(7 * 86400)))
IDLE_IGNORE_PATHS = frozenset({"/api/account/workspace", "/api/notify/paper/sync", "/api/apex/status", "/apex/ws", "/api/apex/follow/me", "/api/apex/follow/members"})     # polled by an open page: not a sign of life
WORKSPACE_KEYS = {"trade", "mgmt", "autoprotect", "favorites", "drawings", "learning", "oracleAnalyst", "oracleReviews", "lessonPractice"}
HISTORY_KEEP = 20                    # replaced copies kept per document
DOC_MAX = 1_500_000
TOKEN = re.compile(r"^[A-Za-z0-9_-]{16,128}$")
MT5_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{24,128}$")
_TG_REPLAY_MAX = 4096
_tg_replay_lock = threading.Lock()
_tg_replay_seen: dict[str, float] = {}
_mt5_fallback_key: Optional[bytes] = None


def _db_path() -> str:
    want = os.getenv("ACCOUNTS_DB", "").strip()
    if not want and os.path.ismount("/var/data"):
        want = "/var/data/accounts.db"
    return want or os.path.join(HERE, "accounts.db")


DB_PATH = _db_path()
_lock = threading.Lock()
if not DB_PATH.startswith("/var/data") and not os.getenv("ACCOUNTS_DB", "").strip() and os.getenv("RENDER"):
    # Render sets RENDER=true. Without a persistent disk at /var/data every deploy
    # starts with an empty accounts database: sessions, Telegram links and saved
    # workspaces are lost. See DEPLOY.md → "Persistent disk".
    logging.getLogger("accounts").warning("accounts.db is on the container's ephemeral disk (%s) — mount a disk at /var/data", DB_PATH)


@contextmanager
def _db():
    con = sqlite3.connect(DB_PATH, timeout=20)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=WAL;")
        con.execute("PRAGMA synchronous=NORMAL;")
        con.execute("PRAGMA busy_timeout=5000;")
        with con:
            yield con
    finally:
        con.close()


def _mt5_fernet() -> Fernet:
    global _mt5_fallback_key
    raw = os.getenv("MT5_BINDING_KEY", "").strip() or os.getenv("ACCOUNTS_SECRET", "").strip()
    if raw:
        try:
            return Fernet(raw.encode("utf-8"))
        except Exception:
            derived = base64.urlsafe_b64encode(hashlib.sha256(raw.encode("utf-8")).digest())
            return Fernet(derived)
    db_abs = os.path.abspath(DB_PATH)
    db_dir = os.path.dirname(db_abs)
    if db_dir == os.path.abspath(HERE):
        # Never drop a secret key file into the git checkout directory.
        import tempfile as _tempfile
        tag = hashlib.sha256(db_abs.encode("utf-8")).hexdigest()[:12]
        key_file = os.path.join(_tempfile.gettempdir(), f".pt_mt5_binding_{tag}.key")
    else:
        key_file = os.path.join(db_dir, ".mt5_binding.key")
    with _lock:
        try:
            if os.path.exists(key_file):
                with open(key_file, "rb") as f:
                    data = f.read().strip()
                if data:
                    return Fernet(data)
            fresh = Fernet.generate_key()
            os.makedirs(os.path.dirname(os.path.abspath(key_file)), exist_ok=True)
            fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(fresh)
            return Fernet(fresh)
        except OSError:
            if _mt5_fallback_key is None:
                _mt5_fallback_key = Fernet.generate_key()
            return Fernet(_mt5_fallback_key)


def _ip_hint(request: Optional[Request]) -> str:
    if request is None:
        return ""
    raw = ""
    if os.getenv("TRUST_CF_HEADERS", "0").strip() == "1":
        raw = (request.headers.get("cf-connecting-ip") or "").strip()
    if not raw and request.client and request.client.host:
        raw = str(request.client.host).strip()
    if not raw:
        return ""
    parts = raw.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        return f"{parts[0]}.{parts[1]}.{parts[2]}.*"
    if ":" in raw:
        segs = raw.split(":")
        return ":".join(segs[:3]) + ":*"
    return raw[:45]


def init() -> None:
    os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
    with _db() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'student', status TEXT NOT NULL DEFAULT 'pending',
            verified INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL, last_seen REAL);
        -- one row per verified identity; (provider, subject) belongs to exactly one user
        CREATE TABLE IF NOT EXISTS identities(
            provider TEXT NOT NULL, subject TEXT NOT NULL, user_id INTEGER NOT NULL,
            created REAL NOT NULL, PRIMARY KEY(provider, subject));
        CREATE TABLE IF NOT EXISTS sessions(
            token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created REAL NOT NULL,
            expires REAL NOT NULL, agent TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS session_meta(
            token TEXT PRIMARY KEY, session_id TEXT UNIQUE NOT NULL,
            last_seen INTEGER NOT NULL, ip_hint TEXT NOT NULL DEFAULT '',
            auth_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS mt5_bindings(
            user_id INTEGER PRIMARY KEY, channel_hash TEXT NOT NULL,
            key_enc TEXT NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS user_privacy(
            user_id INTEGER PRIMARY KEY, emotional_consent INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS pending(
            state TEXT PRIMARY KEY, verifier TEXT NOT NULL, created REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS handoffs(
            code TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires REAL NOT NULL);
        -- a Telegram account linked to a PROTrader account: one each way
        CREATE TABLE IF NOT EXISTS telegram(
            tg_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE, username TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL DEFAULT '', chat_id TEXT NOT NULL, linked REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS tg_links(
            code TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS settings(
            user_id INTEGER NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(user_id, key));
        CREATE TABLE IF NOT EXISTS workspace(
            user_id INTEGER NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
            version INTEGER NOT NULL, updated REAL NOT NULL, PRIMARY KEY(user_id, key));
        -- every copy a save replaced, newest HISTORY_KEEP per document: nothing one
        -- device writes can erase what another device had saved
        CREATE TABLE IF NOT EXISTS workspace_history(
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, key TEXT NOT NULL,
            data TEXT NOT NULL, version INTEGER NOT NULL, saved REAL NOT NULL, replaced REAL NOT NULL);
        CREATE INDEX IF NOT EXISTS workspace_history_doc ON workspace_history(user_id, key, id);
        """)
        if "mode" not in {r[1] for r in db.execute("PRAGMA table_info(pending)")}:
            db.execute("ALTER TABLE pending ADD COLUMN mode TEXT NOT NULL DEFAULT ''")
        # Backfill session_meta for any pre-existing sessions
        missing_meta = db.execute(
            "SELECT s.token, s.created FROM sessions s LEFT JOIN session_meta m ON m.token=s.token WHERE m.token IS NULL"
        ).fetchall()
        for row in missing_meta:
            ts = int(row["created"] or time.time())
            db.execute(
                "INSERT OR IGNORE INTO session_meta(token, session_id, last_seen, ip_hint, auth_at) VALUES(?,?,?,?,?)",
                (row["token"], secrets.token_urlsafe(16), ts, "", ts),
            )
        # Task 2.3 migration: move any legacy plaintext mt5bridge key into encrypted mt5_bindings and purge workspace rows
        legacy_mt5 = db.execute("SELECT user_id, data, updated FROM workspace WHERE key='mt5bridge'").fetchall()
        hist_deleted = 0
        if legacy_mt5:
            fernet = _mt5_fernet()
            for row in legacy_mt5:
                try:
                    doc = json.loads(row["data"])
                except ValueError:
                    doc = None
                raw_key = str(doc.get("key") or "").strip() if isinstance(doc, dict) else ""
                if MT5_KEY_RE.fullmatch(raw_key):
                    exists = db.execute("SELECT 1 FROM mt5_bindings WHERE user_id=?", (row["user_id"],)).fetchone()
                    if not exists:
                        ch_hash = _digest(raw_key)
                        enc = fernet.encrypt(raw_key.encode("utf-8")).decode("ascii")
                        db.execute(
                            "INSERT OR IGNORE INTO mt5_bindings(user_id, channel_hash, key_enc, updated_at) VALUES(?,?,?,?)",
                            (row["user_id"], ch_hash, enc, int(row["updated"] or time.time())),
                        )
            db.execute("DELETE FROM workspace WHERE key='mt5bridge'")
        cur_hist = db.execute("DELETE FROM workspace_history WHERE key='mt5bridge'")
        hist_deleted = max(0, cur_hist.rowcount or 0)
    if legacy_mt5 or hist_deleted:
        # Physically scrub deleted plaintext mt5bridge bytes from SQLite pages & WAL
        con = sqlite3.connect(DB_PATH, timeout=20, isolation_level=None)
        try:
            con.execute("VACUUM;")
            con.execute("PRAGMA wal_checkpoint(TRUNCATE);")
        finally:
            con.close()


def _digest(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def _secure(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"


def allowed(user: dict) -> bool:
    """Saved workspace: the instructor, or an accepted student with a verified email."""
    return user.get("role") == "teacher" or (user.get("status") == "accepted" and bool(user.get("verified")))


def _public(u: sqlite3.Row | dict) -> dict:
    return {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"],
            "owner": u["role"] == "teacher"}


def get_user_by_id(user_id: int) -> Optional[dict]:
    """Return user dict by numeric ID if permitted, or None."""
    with _db() as db:
        row = db.execute("SELECT * FROM users WHERE id=?", (int(user_id),)).fetchone()
    if not row:
        return None
    u = {k: row[k] for k in row.keys()}
    return u if allowed(u) else None


def list_academy_students() -> list[dict]:
    """Return accepted students (no tokens/secrets) ordered by recent activity."""
    with _db() as db:
        rows = db.execute(
            "SELECT id, name, email, role, status, verified, last_seen FROM users "
            "WHERE role != 'teacher' AND status = 'accepted' "
            "ORDER BY COALESCE(last_seen, 0) DESC, LOWER(name) ASC"
        ).fetchall()
    return [{
        "id": str(r["id"]),
        "name": r["name"] or r["email"] or f"Student {r['id']}",
        "email": r["email"] or "",
        "role": r["role"] or "student",
        "status": r["status"] or "accepted",
        "verified": bool(r["verified"]),
        "last_seen": float(r["last_seen"] or 0),
    } for r in rows]


def member_ids() -> dict[int, bool]:
    """Everyone who has come here from the Academy at least once, without the instructor: {user id: may sign in}."""
    with _db() as db:
        rows = db.execute("SELECT id, role, status, verified FROM users WHERE role != 'teacher'").fetchall()
    return {int(r["id"]): allowed(dict(r)) for r in rows}


# ── sessions ────────────────────────────────────────────────────────────────

def _ensure_session_meta(db, tok_hash: str, created: float, ip_hint: str = "") -> sqlite3.Row:
    meta = db.execute("SELECT token, session_id, last_seen, ip_hint, auth_at FROM session_meta WHERE token=?",
                      (tok_hash,)).fetchone()
    if meta is not None:
        return meta
    ts = int(created or time.time())
    sid = secrets.token_urlsafe(16)
    db.execute("INSERT OR IGNORE INTO session_meta(token, session_id, last_seen, ip_hint, auth_at) VALUES(?,?,?,?,?)",
               (tok_hash, sid, ts, ip_hint, ts))
    return db.execute("SELECT token, session_id, last_seen, ip_hint, auth_at FROM session_meta WHERE token=?",
                      (tok_hash,)).fetchone()


def _user_for_token(raw: str) -> Optional[dict]:
    if not raw or not TOKEN.fullmatch(raw):
        return None
    tok = _digest(raw)
    now = time.time()
    with _db() as db:
        row = db.execute("SELECT u.*, s.created AS _s_created FROM users u JOIN sessions s ON s.user_id=u.id "
                         "WHERE s.token=? AND s.expires>?", (tok, now)).fetchone()
        if not row:
            return None
        meta = _ensure_session_meta(db, tok, row["_s_created"])
        if SESSION_IDLE_S > 0 and (now - meta["last_seen"]) > SESSION_IDLE_S:
            db.execute("DELETE FROM sessions WHERE token=?", (tok,))
            db.execute("DELETE FROM session_meta WHERE token=?", (tok,))
            return None
    u = {k: row[k] for k in row.keys() if not k.startswith("_s_")}
    return u if allowed(u) else None


def _more_tokens(request: Request) -> list:
    return [t for t in request.cookies.get(MORE_COOKIE, "").split(".") if TOKEN.fullmatch(t)][:MAX_ACCOUNTS]


def other_accounts(request: Request, active: Optional[dict]) -> list:
    """The other accounts signed in on this browser, as (raw token, user)."""
    out, seen = [], {active["id"]} if active else set()
    for t in _more_tokens(request):
        u = _user_for_token(t)
        if u and u["id"] not in seen:
            seen.add(u["id"]); out.append((t, u))
    return out


def _set_more(response, request: Request, tokens: list) -> None:
    if tokens:
        response.set_cookie(MORE_COOKIE, ".".join(tokens[:MAX_ACCOUNTS - 1]), max_age=SESSION_DAYS * 86400,
                            httponly=True, secure=_secure(request), samesite="lax", path="/")
    else:
        response.delete_cookie(MORE_COOKIE, path="/")


def user_from_request(request: Request) -> Optional[dict]:
    raw = request.cookies.get(SESSION_COOKIE, "")
    if not raw or not TOKEN.fullmatch(raw):
        return None
    tok = _digest(raw)
    now = time.time()
    path = request.url.path if hasattr(request, "url") else ""
    ignore_idle = path in IDLE_IGNORE_PATHS
    with _db() as db:
        row = db.execute("SELECT u.*, s.created AS _s_created FROM users u JOIN sessions s ON s.user_id=u.id "
                         "WHERE s.token=? AND s.expires>?", (tok, now)).fetchone()
        if not row:
            return None
        meta = _ensure_session_meta(db, tok, row["_s_created"], _ip_hint(request))
        if SESSION_IDLE_S > 0 and (now - meta["last_seen"]) > SESSION_IDLE_S:
            db.execute("DELETE FROM sessions WHERE token=?", (tok,))
            db.execute("DELETE FROM session_meta WHERE token=?", (tok,))
            return None
        if not ignore_idle:
            now_i = int(now)
            if now_i != meta["last_seen"]:
                db.execute("UPDATE session_meta SET last_seen=? WHERE token=?", (now_i, tok))
            if not row["last_seen"] or now - row["last_seen"] > 300:
                db.execute("UPDATE users SET last_seen=? WHERE id=?", (now, row["id"]))
    u = {k: row[k] for k in row.keys() if not k.startswith("_s_")}
    return u if allowed(u) else None


get_user_from_request = user_from_request


def require_recent_auth(request: Request, max_age_s: int = 900) -> bool:
    """Return True if the active session authenticated within `max_age_s` seconds."""
    if not user_from_request(request):
        return False
    raw = request.cookies.get(SESSION_COOKIE, "")
    if not raw or not TOKEN.fullmatch(raw):
        return False
    tok = _digest(raw)
    now = time.time()
    with _db() as db:
        srow = db.execute("SELECT created FROM sessions WHERE token=? AND expires>?", (tok, now)).fetchone()
        if not srow:
            return False
        meta = _ensure_session_meta(db, tok, srow["created"])
    return (now - float(meta["auth_at"])) <= max_age_s


def _need_user(request: Request) -> dict:
    u = user_from_request(request)
    if not u:
        raise HTTPException(401, "Sign in with your Academy account to use your saved workspace.")
    return u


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


def _open_session(response, request: Request, user_id: int) -> None:
    """Sign this browser in as user_id. An account that was already active
    here stays signed in behind it, for the account switcher."""
    active = user_from_request(request)
    keep = [t for t, u in other_accounts(request, active) if u["id"] != user_id]
    if active and active["id"] != user_id:
        keep.insert(0, request.cookies.get(SESSION_COOKIE, ""))
    _set_more(response, request, keep)
    raw = secrets.token_urlsafe(32)
    tok = _digest(raw)
    now = time.time()
    now_i = int(now)
    with _db() as db:
        db.execute("DELETE FROM sessions WHERE expires<?", (now,))
        db.execute("DELETE FROM session_meta WHERE token NOT IN (SELECT token FROM sessions)")
        db.execute("INSERT INTO sessions(token, user_id, created, expires, agent) VALUES(?,?,?,?,?)",
                   (tok, user_id, now, now + SESSION_DAYS * 86400,
                    (request.headers.get("user-agent") or "")[:200]))
        db.execute("INSERT INTO session_meta(token, session_id, last_seen, ip_hint, auth_at) VALUES(?,?,?,?,?)",
                   (tok, secrets.token_urlsafe(16), now_i, _ip_hint(request), now_i))
    response.set_cookie(SESSION_COOKIE, raw, max_age=SESSION_DAYS * 86400, httponly=True,
                        secure=_secure(request), samesite="lax", path="/")


# ── Academy sign-in ─────────────────────────────────────────────────────────

@router.get("/auth/academy/start")
def academy_start(request: Request, add: int = 0):
    """add=1: "Add another account" — the Academy asks for a sign-in even when
    someone is already signed in there, and this browser keeps both."""
    host = request.headers.get("host", "")
    if host.endswith(".onrender.com") and APP_URL:
        return RedirectResponse(f"{APP_URL}/auth/academy/start" + ("?add=1" if add else ""), 302)
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    with _db() as db:
        db.execute("DELETE FROM pending WHERE created<?", (time.time() - 900,))
        db.execute("INSERT INTO pending(state, verifier, created, mode) VALUES(?,?,?,?)",
                   (state, verifier, time.time(), "add" if add else ""))
    q = {"state": state, "challenge": _challenge(verifier)}
    if add:
        q["prompt"] = "login"
    resp = RedirectResponse(f"{ACADEMY_URL}/app-login?" + urlencode(q), 302)
    resp.set_cookie(STATE_COOKIE, state, max_age=900, httponly=True, secure=_secure(request), samesite="lax", path="/auth")
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _exchange(code: str, verifier: str) -> dict:
    last = "no Academy address configured"
    for base in ACADEMY_API_URLS:
        try:
            r = requests.post(f"{base}/api/app-exchange", json={"code": code, "verifier": verifier}, timeout=15,
                              headers={"User-Agent": "PROTrader-App/1.0 (+https://app.protraderacademy.company)"})
        except requests.RequestException as e:
            last = f"{base}: {e}"; continue
        is_json = r.headers.get("content-type", "").startswith("application/json")
        if r.status_code == 200 and is_json:
            return r.json()["user"]
        if is_json:                              # the Academy answered: the code is spent either way
            raise ValueError(r.json().get("error") or f"status {r.status_code}")
        last = f"{base}: status {r.status_code}"  # blocked before reaching the Academy: try the next address
    raise ValueError(last)


def upsert_academy_user(acad: dict) -> dict:
    """The Academy account is the identity; map it to the one canonical user."""
    subject = str(int(acad["id"]))
    now = time.time()
    with _lock, _db() as db:
        row = db.execute("SELECT user_id FROM identities WHERE provider='academy' AND subject=?", (subject,)).fetchone()
        if row:
            uid = row["user_id"]
            db.execute("UPDATE users SET name=?, email=?, role=?, status=?, verified=? WHERE id=?",
                       (acad.get("name", ""), acad.get("email", ""), acad.get("role", "student"),
                        acad.get("status", "pending"), int(bool(acad.get("verified"))), uid))
        else:
            uid = db.execute("INSERT INTO users(name,email,role,status,verified,created) VALUES(?,?,?,?,?,?)",
                             (acad.get("name", ""), acad.get("email", ""), acad.get("role", "student"),
                              acad.get("status", "pending"), int(bool(acad.get("verified"))), now)).lastrowid
            db.execute("INSERT INTO identities VALUES('academy',?,?,?)", (subject, uid, now))
        return dict(db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())


@router.get("/auth/academy/callback")
def academy_callback(request: Request, code: str = "", state: str = ""):
    back = lambda reason: RedirectResponse(f"/?signin={reason}", 302)
    cookie_state = request.cookies.get(STATE_COOKIE, "")
    if not (TOKEN.fullmatch(code) and TOKEN.fullmatch(state)) or state != cookie_state:
        return back("expired")
    with _db() as db:
        row = db.execute("SELECT verifier, created FROM pending WHERE state=?", (state,)).fetchone()
        db.execute("DELETE FROM pending WHERE state=?", (state,))
    if not row or time.time() - row["created"] > 900:
        return back("expired")
    try:
        user = upsert_academy_user(_exchange(code, row["verifier"]))
    except Exception as e:                      # Academy down, bad code...: stay a guest, say why
        log.warning("academy exchange failed: %s", e)
        return back("failed")
    if not allowed(user):
        resp = back("pending" if user.get("status") != "accepted" else "unverified")
    else:
        resp = RedirectResponse("/?signin=ok", 302)
        _open_session(resp, request, user["id"])
    resp.delete_cookie(STATE_COOKIE, path="/auth")
    return resp


# ── account API ─────────────────────────────────────────────────────────────

@router.get("/api/account/me")
def me(request: Request) -> dict:
    u = user_from_request(request)
    return {"user": _public(u) if u else None, "academy": ACADEMY_URL,
            "others": [_public(o) for _, o in other_accounts(request, u)],
            "telegram": telegram_of(u["id"]) if u else None,
            "telegramBot": _bot_username() is not None}


@router.post("/api/account/switch")
async def switch(request: Request):
    """Make another account that is signed in on this browser the active one."""
    _same_origin(request)
    try:
        want = int((await request.json()).get("id"))
    except Exception:
        raise HTTPException(400, "Send {id}")
    return await run_in_threadpool(_switch, request, want)       # SQLite: off the event loop


def _switch(request: Request, want: int):
    active = user_from_request(request)
    others = other_accounts(request, active)
    hit = next((t for t, u in others if u["id"] == want), None)
    if not hit:
        raise HTTPException(404, "That account is not signed in on this browser. Add it first.")
    rest = [t for t, u in others if u["id"] != want]
    if active:
        rest.insert(0, request.cookies.get(SESSION_COOKIE, ""))
    resp = JSONResponse({"ok": True, "user": _public(_user_for_token(hit))})
    resp.set_cookie(SESSION_COOKIE, hit, max_age=SESSION_DAYS * 86400, httponly=True,
                    secure=_secure(request), samesite="lax", path="/")
    _set_more(resp, request, rest)
    return resp


@router.post("/api/account/logout")
def logout(request: Request):
    """Sign the active account out of this browser. If another account is
    signed in here too, it becomes the active one."""
    _same_origin(request)
    raw = request.cookies.get(SESSION_COOKIE, "")
    active = user_from_request(request)
    others = other_accounts(request, active)
    if raw:
        tok = _digest(raw)
        with _db() as db:
            db.execute("DELETE FROM sessions WHERE token=?", (tok,))
            db.execute("DELETE FROM session_meta WHERE token=?", (tok,))
    nxt = others[0] if others else None
    resp = JSONResponse({"ok": True, "next": _public(nxt[1]) if nxt else None})
    if nxt:
        resp.set_cookie(SESSION_COOKIE, nxt[0], max_age=SESSION_DAYS * 86400, httponly=True,
                        secure=_secure(request), samesite="lax", path="/")
        _set_more(resp, request, [t for t, _ in others[1:]])
    else:
        resp.delete_cookie(SESSION_COOKIE, path="/")
        resp.delete_cookie(MORE_COOKIE, path="/")
    return resp


@router.get("/api/account/workspace")
def workspace_get(request: Request, versions: int = 0) -> dict:
    """Every saved document, or with ?versions=1 only their numbers: what an open page asks every few
    seconds to learn whether another of the trader's devices has saved something."""
    u = _need_user(request)
    with _db() as db:
        if versions:
            rows = db.execute("SELECT key, version FROM workspace WHERE user_id=?", (u["id"],)).fetchall()
            return {"versions": {r["key"]: r["version"] for r in rows}}
        rows = db.execute("SELECT key, data, version, updated FROM workspace WHERE user_id=?", (u["id"],)).fetchall()
    return {"docs": {r["key"]: {"data": json.loads(r["data"]), "version": r["version"], "updated": r["updated"]} for r in rows}}


@router.put("/api/account/workspace/{key}")
async def workspace_put(key: str, request: Request):
    _same_origin(request)
    if key not in WORKSPACE_KEYS:
        raise HTTPException(404, "Unknown workspace document")
    raw = await request.body()
    if len(raw) > DOC_MAX:
        raise HTTPException(413, "This document is too large to save")
    try:
        body = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "Send JSON")
    if not isinstance(body, dict) or "data" not in body or not isinstance(body.get("version"), int):
        raise HTTPException(400, "Send {data, version}")
    return await run_in_threadpool(_workspace_put, request, key, body)   # SQLite: off the event loop


def _workspace_put(request: Request, key: str, body: dict):
    u = _need_user(request)
    blob = json.dumps(body["data"], separators=(",", ":"))
    now = time.time()
    with _lock, _db() as db:
        cur = db.execute("SELECT data, version, updated FROM workspace WHERE user_id=? AND key=?", (u["id"], key)).fetchone()
        have = cur["version"] if cur else 0
        if body["version"] != have:              # someone saved in between (another device)
            return JSONResponse({"error": "stale", "current": {"data": json.loads(cur["data"]) if cur else None,
                                 "version": have, "updated": cur["updated"] if cur else None}}, 409)
        if cur and cur["data"] != blob:
            _keep_replaced(db, u["id"], key, cur, now)
        db.execute("INSERT INTO workspace VALUES(?,?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET "
                   "data=excluded.data, version=excluded.version, updated=excluded.updated",
                   (u["id"], key, blob, have + 1, now))
    return {"ok": True, "version": have + 1, "updated": now}


def _keep_replaced(db, user_id: int, key: str, cur, now: float) -> None:
    """Keep the copy a save is about to replace. A different paper account is
    kept at once; edits to the same one at most every 10 minutes, so an active
    session does not push the earlier accounts out of the HISTORY_KEEP window."""
    last = db.execute("SELECT data, replaced FROM workspace_history WHERE user_id=? AND key=? ORDER BY id DESC LIMIT 1",
                      (user_id, key)).fetchone()
    if last and now - last["replaced"] < 600 and _same_lineage(key, last["data"], cur["data"]):
        db.execute("UPDATE workspace_history SET data=?, version=?, saved=?, replaced=? WHERE id=(SELECT MAX(id) FROM "
                   "workspace_history WHERE user_id=? AND key=?)", (cur["data"], cur["version"], cur["updated"], now, user_id, key))
    else:
        db.execute("INSERT INTO workspace_history(user_id, key, data, version, saved, replaced) VALUES(?,?,?,?,?,?)",
                   (user_id, key, cur["data"], cur["version"], cur["updated"], now))
    db.execute("DELETE FROM workspace_history WHERE user_id=? AND key=? AND id NOT IN (SELECT id FROM workspace_history "
               "WHERE user_id=? AND key=? ORDER BY id DESC LIMIT ?)", (user_id, key, user_id, key, HISTORY_KEEP))


def _fills(raw: str) -> set:
    try:
        d = json.loads(raw)
    except ValueError:
        return set()
    return {f"{t.get('id')}@{t.get('openTime')}" for t in (d.get("trades") or []) if isinstance(t, dict)} if isinstance(d, dict) else set()


def _same_lineage(key: str, a: str, b: str) -> bool:
    """Two copies of the paper account are the same account when they share a fill
    (or neither has any yet). Other documents: always treated as the same lineage."""
    if key != "trade":
        return True
    fa, fb = _fills(a), _fills(b)
    return (not fa and not fb) or bool(fa & fb)


def _summary(key: str, raw: str) -> dict:
    try:
        d = json.loads(raw)
    except ValueError:
        return {}
    if key == "trade" and isinstance(d, dict):
        trades = d.get("trades") or []
        return {"balance": d.get("balance"), "fills": len(trades), "open": len(d.get("positions") or []),
                "pending": len(d.get("orders") or []), "last_fill": max((t.get("closeTime") or 0 for t in trades if isinstance(t, dict)), default=None)}
    return {"size": len(raw)}


@router.get("/api/account/workspace/{key}/history")
def workspace_history(key: str, request: Request) -> dict:
    """Earlier copies of one document, newest first (the paper account with its balance)."""
    u = _need_user(request)
    if key not in WORKSPACE_KEYS:
        raise HTTPException(404, "Unknown workspace document")
    with _db() as db:
        rows = db.execute("SELECT id, data, version, saved, replaced FROM workspace_history WHERE user_id=? AND key=? ORDER BY id DESC",
                          (u["id"], key)).fetchall()
    return {"copies": [{"id": r["id"], "version": r["version"], "saved": r["saved"], "replaced": r["replaced"],
                        "summary": _summary(key, r["data"])} for r in rows]}


@router.post("/api/account/workspace/{key}/restore/{copy_id}")
def workspace_restore(key: str, copy_id: int, request: Request) -> dict:
    """Make an earlier copy the current one; the current one is kept in the history first."""
    _same_origin(request)
    u = _need_user(request)
    if key not in WORKSPACE_KEYS:
        raise HTTPException(404, "Unknown workspace document")
    now = time.time()
    with _lock, _db() as db:
        old = db.execute("SELECT data FROM workspace_history WHERE id=? AND user_id=? AND key=?", (copy_id, u["id"], key)).fetchone()
        if not old:
            raise HTTPException(404, "That copy is not kept any more")
        cur = db.execute("SELECT data, version, updated FROM workspace WHERE user_id=? AND key=?", (u["id"], key)).fetchone()
        have = cur["version"] if cur else 0
        if cur and cur["data"] != old["data"]:
            db.execute("INSERT INTO workspace_history(user_id, key, data, version, saved, replaced) VALUES(?,?,?,?,?,?)",
                       (u["id"], key, cur["data"], cur["version"], cur["updated"], now))
        db.execute("INSERT INTO workspace VALUES(?,?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET "
                   "data=excluded.data, version=excluded.version, updated=excluded.updated",
                   (u["id"], key, old["data"], have + 1, now))
    return {"ok": True, "version": have + 1, "updated": now}


def _handoff(user_id: int, ttl: int) -> str:
    raw = secrets.token_urlsafe(32)
    with _db() as db:
        db.execute("DELETE FROM handoffs WHERE expires<?", (time.time(),))
        db.execute("INSERT INTO handoffs VALUES(?,?,?)", (_digest(raw), user_id, time.time() + ttl))
    return "/auth/handoff?" + urlencode({"code": raw})


@router.post("/api/account/handoff")
def handoff_create(request: Request) -> dict:
    _same_origin(request)
    u = _need_user(request)
    return {"path": _handoff(u["id"], 60), "expires_in": 60}


@router.get("/auth/handoff")
def handoff_use(request: Request, code: str = ""):
    if not TOKEN.fullmatch(code):
        return RedirectResponse("/?signin=expired", 302)
    with _lock, _db() as db:
        row = db.execute("SELECT user_id, expires FROM handoffs WHERE code=?", (_digest(code),)).fetchone()
        db.execute("DELETE FROM handoffs WHERE code=?", (_digest(code),))
    if not row or row["expires"] < time.time():
        return RedirectResponse("/?signin=expired", 302)
    resp = RedirectResponse("/?signin=ok", 302)
    _open_session(resp, request, row["user_id"])
    return resp


# ── account settings (notifications) ────────────────────────────────────────

def get_setting(user_id: int, key: str) -> dict:
    with _db() as db:
        row = db.execute("SELECT data FROM settings WHERE user_id=? AND key=?", (user_id, key)).fetchone()
    try:
        return json.loads(row["data"]) if row else {}
    except ValueError:
        return {}


def put_setting(user_id: int, key: str, data: dict) -> None:
    with _db() as db:
        db.execute("INSERT INTO settings VALUES(?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET data=excluded.data",
                   (user_id, key, json.dumps(data, separators=(",", ":"))))


# ── Telegram linked to the account ──────────────────────────────────────────
# Linking: the signed-in account asks for a one-time code, opens the bot with
# it (t.me/<bot>?start=<code>), and the bot's /start proves which Telegram
# account pressed it. After that, the bot can hand that Telegram account a
# signed-in link to the app, the Mini App signs in by itself, and trade
# notifications go to that chat for every device of the account.

LINK_TTL = 600
LOGIN_TTL = 300
TG_CODE = re.compile(r"^L[A-Za-z0-9_-]{16,40}$")


def _tg_token() -> str:
    try:
        import notify
        return notify.TG_TOKEN
    except Exception:
        return re.sub(r"\s+", "", os.environ.get("TELEGRAM_BOT_TOKEN", ""))


def _bot_username() -> Optional[str]:
    try:
        import notify
        return notify._bot_username()
    except Exception:
        return None


def telegram_of(user_id: int) -> Optional[dict]:
    with _db() as db:
        row = db.execute("SELECT username, name, chat_id, linked FROM telegram WHERE user_id=?", (user_id,)).fetchone()
    return {"username": row["username"], "name": row["name"], "linked": row["linked"]} if row else None


def telegram_chat(user_id: int) -> Optional[str]:
    with _db() as db:
        row = db.execute("SELECT chat_id FROM telegram WHERE user_id=?", (user_id,)).fetchone()
    return row["chat_id"] if row else None


def telegram_user(tg_id: Any) -> Optional[dict]:
    with _db() as db:
        row = db.execute("SELECT u.* FROM users u JOIN telegram t ON t.user_id=u.id WHERE t.tg_id=?", (str(tg_id),)).fetchone()
    return dict(row) if row and allowed(dict(row)) else None


@router.post("/api/account/telegram/link")
def telegram_link(request: Request) -> dict:
    _same_origin(request)
    u = _need_user(request)
    bot = _bot_username()
    if not bot:
        raise HTTPException(503, "Telegram is not configured on the server yet.")
    raw = "L" + secrets.token_urlsafe(18)
    with _db() as db:
        db.execute("DELETE FROM tg_links WHERE expires<? OR user_id=?", (time.time(), u["id"]))
        db.execute("INSERT INTO tg_links VALUES(?,?,?)", (_digest(raw), u["id"], time.time() + LINK_TTL))
    return {"url": f"https://t.me/{bot}?start={raw}", "expires_in": LINK_TTL}


@router.post("/api/account/telegram/unlink")
def telegram_unlink(request: Request) -> dict:
    _same_origin(request)
    u = _need_user(request)
    with _db() as db:
        db.execute("DELETE FROM telegram WHERE user_id=?", (u["id"],))
        db.execute("DELETE FROM identities WHERE provider='telegram' AND user_id=?", (u["id"],))
    return {"ok": True}


def telegram_start(code: str, tg_id: Any, chat_id: Any, username: str = "", name: str = "") -> tuple:
    """The bot received /start <code>. Returns (title, body) to reply with."""
    if not TG_CODE.fullmatch(code or ""):
        return ("PROTrader", "That link is not valid. In PROTrader open Account → Link Telegram and try again.")
    with _lock, _db() as db:
        row = db.execute("SELECT user_id, expires FROM tg_links WHERE code=?", (_digest(code),)).fetchone()
        db.execute("DELETE FROM tg_links WHERE code=?", (_digest(code),))
        if not row or row["expires"] < time.time():
            return ("PROTrader", "That link has expired. In PROTrader open Account → Link Telegram for a new one.")
        uid = row["user_id"]
        other = db.execute("SELECT user_id FROM telegram WHERE tg_id=?", (str(tg_id),)).fetchone()
        if other and other["user_id"] != uid:
            return ("Already linked", "This Telegram account is linked to a different PROTrader account. "
                    "Unlink it there first (Account → Unlink Telegram), then try again.")
        db.execute("DELETE FROM telegram WHERE user_id=? OR tg_id=?", (uid, str(tg_id)))
        db.execute("INSERT INTO telegram VALUES(?,?,?,?,?,?)",
                   (str(tg_id), uid, (username or "")[:64], (name or "")[:80], str(chat_id), time.time()))
        db.execute("DELETE FROM identities WHERE provider='telegram' AND (user_id=? OR subject=?)", (uid, str(tg_id)))
        db.execute("INSERT INTO identities VALUES('telegram',?,?,?)", (str(tg_id), uid, time.time()))
        who = db.execute("SELECT name, email FROM users WHERE id=?", (uid,)).fetchone()
    return ("Telegram linked to PROTrader",
            f"This Telegram is now linked to {who['name'] or who['email']}. Your fills, stops and targets "
            "come here, and /app opens PROTrader already signed in.")


def telegram_login_path(tg_id: Any) -> Optional[str]:
    """A signed-in link for the app, for the Telegram account the bot is talking to."""
    u = telegram_user(tg_id)
    return _handoff(u["id"], LOGIN_TTL) if u else None


def verify_webapp(init_data: str, token: str, max_age: int = 300, *, check_replay: bool = True) -> Optional[dict]:
    """Telegram Mini App initData, checked as Telegram documents it (5-minute TTL + replay protection)."""
    import hmac as _hmac
    from urllib.parse import parse_qsl
    if not init_data or not token or len(init_data) > 4096:
        return None
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    given = pairs.pop("hash", "")
    check = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret = _hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    want = _hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    if not given or not _hmac.compare_digest(want, given):
        return None
    now = time.time()
    try:
        auth_date = int(pairs.get("auth_date", "0"))
        if auth_date <= 0 or (now - auth_date) > max_age or (auth_date - now) > 60:
            return None
        user_obj = json.loads(pairs.get("user") or "null")
    except ValueError:
        return None
    if not user_obj:
        return None
    if check_replay:
        with _tg_replay_lock:
            expired = [k for k, exp in _tg_replay_seen.items() if exp <= now]
            for k in expired:
                _tg_replay_seen.pop(k, None)
            if given in _tg_replay_seen:
                return None
            if len(_tg_replay_seen) >= _TG_REPLAY_MAX:
                oldest = min(_tg_replay_seen, key=_tg_replay_seen.get)
                _tg_replay_seen.pop(oldest, None)
            _tg_replay_seen[given] = now + max_age
    return user_obj


# ── sessions & devices management (Task 2.2) ────────────────────────────────

@router.get("/api/account/sessions")
def list_sessions(request: Request) -> dict:
    u = _need_user(request)
    cur_tok = _digest(request.cookies.get(SESSION_COOKIE, "")) if request.cookies.get(SESSION_COOKIE) else ""
    now = time.time()
    out = []
    with _db() as db:
        rows = db.execute(
            "SELECT token, created, expires, agent FROM sessions WHERE user_id=? AND expires>? ORDER BY created DESC",
            (u["id"], now),
        ).fetchall()
        for r in rows:
            meta = _ensure_session_meta(db, r["token"], r["created"])
            if SESSION_IDLE_S > 0 and (now - meta["last_seen"]) > SESSION_IDLE_S:
                db.execute("DELETE FROM sessions WHERE token=?", (r["token"],))
                db.execute("DELETE FROM session_meta WHERE token=?", (r["token"],))
                continue
            out.append({
                "session_id": meta["session_id"],
                "agent": r["agent"],
                "ip_hint": meta["ip_hint"],
                "created": r["created"],
                "last_seen": meta["last_seen"],
                "auth_at": meta["auth_at"],
                "current": r["token"] == cur_tok,
            })
    out.sort(key=lambda s: (-int(s["current"]), -(s["last_seen"] or 0)))
    return {"sessions": out}


@router.delete("/api/account/sessions/{session_id}")
def revoke_session(session_id: str, request: Request):
    _same_origin(request)
    u = _need_user(request)
    cur_tok = _digest(request.cookies.get(SESSION_COOKIE, "")) if request.cookies.get(SESSION_COOKIE) else ""
    with _db() as db:
        row = db.execute(
            "SELECT s.token FROM sessions s JOIN session_meta m ON m.token=s.token "
            "WHERE m.session_id=? AND s.user_id=?",
            (session_id, u["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Session not found")
        tok = row["token"]
        db.execute("DELETE FROM sessions WHERE token=?", (tok,))
        db.execute("DELETE FROM session_meta WHERE token=?", (tok,))
    is_current = tok == cur_tok
    resp = JSONResponse({"ok": True, "revoked": session_id, "current": is_current})
    if is_current:
        resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@router.post("/api/account/sessions/revoke-all")
async def revoke_all_sessions(request: Request):
    _same_origin(request)
    u = _need_user(request)
    include_current = False
    raw_body = await request.body()
    if raw_body:
        try:
            body = json.loads(raw_body)
            if isinstance(body, dict):
                include_current = bool(body.get("includeCurrent", False))
        except ValueError:
            raise HTTPException(400, "Send JSON")
    cur_tok = _digest(request.cookies.get(SESSION_COOKIE, "")) if request.cookies.get(SESSION_COOKIE) else ""
    with _db() as db:
        if include_current or not cur_tok:
            rows = db.execute("SELECT token FROM sessions WHERE user_id=?", (u["id"],)).fetchall()
        else:
            rows = db.execute("SELECT token FROM sessions WHERE user_id=? AND token!=?", (u["id"], cur_tok)).fetchall()
        toks = [r["token"] for r in rows]
        for t in toks:
            db.execute("DELETE FROM sessions WHERE token=?", (t,))
            db.execute("DELETE FROM session_meta WHERE token=?", (t,))
    resp = JSONResponse({"ok": True, "revokedCount": len(toks), "includeCurrent": include_current})
    resp.delete_cookie(MORE_COOKIE, path="/")
    if include_current:
        resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


# ── encrypted MT5 bridge binding (Task 2.3) ─────────────────────────────────

def get_user_mt5_channel(user_id: int) -> Optional[str]:
    """Return the SHA-256 MT5 bridge channel hash bound to `user_id`, or None."""
    with _db() as db:
        row = db.execute("SELECT channel_hash FROM mt5_bindings WHERE user_id=?", (int(user_id),)).fetchone()
    return str(row["channel_hash"]) if row else None


@router.get("/api/account/mt5-binding")
def mt5_binding_get(request: Request) -> dict:
    u = _need_user(request)
    with _db() as db:
        row = db.execute("SELECT channel_hash, updated_at FROM mt5_bindings WHERE user_id=?", (u["id"],)).fetchone()
    if not row:
        return {"connected": False, "channelHash": None, "updatedAt": None}
    return {"connected": True, "channelHash": row["channel_hash"], "updatedAt": row["updated_at"]}


@router.post("/api/account/mt5-binding")
async def mt5_binding_set(request: Request):
    _same_origin(request)
    u = _need_user(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(400, "Send JSON")
    if not isinstance(body, dict):
        raise HTTPException(400, "Send a JSON object")
    generate = bool(body.get("generate"))
    if generate:
        raw_key = secrets.token_urlsafe(24)
    else:
        raw_key = str(body.get("key") or "").strip()
        if not MT5_KEY_RE.fullmatch(raw_key):
            raise HTTPException(400, "Bridge key must be 24–128 URL-safe characters.")
    ch_hash = _digest(raw_key)
    enc = _mt5_fernet().encrypt(raw_key.encode("utf-8")).decode("ascii")
    now_i = int(time.time())
    with _lock, _db() as db:
        db.execute(
            """INSERT INTO mt5_bindings(user_id, channel_hash, key_enc, updated_at)
               VALUES(?,?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET
                 channel_hash=excluded.channel_hash,
                 key_enc=excluded.key_enc,
                 updated_at=excluded.updated_at""",
            (u["id"], ch_hash, enc, now_i),
        )
    out: dict[str, Any] = {"connected": True, "channelHash": ch_hash, "updatedAt": now_i}
    if generate:
        out["key"] = raw_key
    return JSONResponse(out, headers={"Cache-Control": "private, no-store"})


@router.delete("/api/account/mt5-binding")
def mt5_binding_delete(request: Request) -> dict:
    _same_origin(request)
    u = _need_user(request)
    with _lock, _db() as db:
        db.execute("DELETE FROM mt5_bindings WHERE user_id=?", (u["id"],))
    return {"connected": False, "channelHash": None}


# ── privacy & data controls (Task 2.4) ──────────────────────────────────────

def get_emotional_consent(user_id: int) -> bool:
    """Return True if the user has explicitly opted into emotional-state journaling."""
    with _db() as db:
        row = db.execute("SELECT emotional_consent FROM user_privacy WHERE user_id=?", (int(user_id),)).fetchone()
    return bool(row and row["emotional_consent"])


has_emotional_consent = get_emotional_consent


@router.get("/api/account/privacy-consent")
def privacy_consent_get(request: Request) -> dict:
    u = _need_user(request)
    with _db() as db:
        row = db.execute("SELECT emotional_consent, updated_at FROM user_privacy WHERE user_id=?", (u["id"],)).fetchone()
    return {
        "emotionalConsent": bool(row and row["emotional_consent"]),
        "updatedAt": int(row["updated_at"]) if row else None,
    }


@router.post("/api/account/privacy-consent")
async def privacy_consent_set(request: Request) -> dict:
    _same_origin(request)
    u = _need_user(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(400, "Send JSON with {emotionalConsent: true|false}")
    if not isinstance(body, dict) or ("emotionalConsent" not in body and "emotional_consent" not in body):
        raise HTTPException(400, "Send {emotionalConsent: true|false}")
    val = body["emotionalConsent"] if "emotionalConsent" in body else body["emotional_consent"]
    if not isinstance(val, bool):
        raise HTTPException(400, "emotionalConsent must be a boolean")
    now_i = int(time.time())
    with _lock, _db() as db:
        db.execute(
            """INSERT INTO user_privacy(user_id, emotional_consent, updated_at)
               VALUES(?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET
                 emotional_consent=excluded.emotional_consent,
                 updated_at=excluded.updated_at""",
            (u["id"], 1 if val else 0, now_i),
        )
    return {"emotionalConsent": val, "updatedAt": now_i}


@router.get("/api/account/export")
def account_export(request: Request):
    u = _need_user(request)
    uid = u["id"]
    with _db() as db:
        profile = dict(db.execute(
            "SELECT id, name, email, role, status, verified, created, last_seen FROM users WHERE id=?", (uid,)
        ).fetchone() or u)
        identities = [dict(r) for r in db.execute(
            "SELECT provider, subject, created FROM identities WHERE user_id=?", (uid,)
        ).fetchall()]
        ws_rows = db.execute(
            "SELECT key, data, version, updated FROM workspace WHERE user_id=?", (uid,)
        ).fetchall()
        hist_count = db.execute(
            "SELECT COUNT(*) FROM workspace_history WHERE user_id=?", (uid,)
        ).fetchone()[0]
        setting_rows = db.execute("SELECT key, data FROM settings WHERE user_id=?", (uid,)).fetchall()
        priv = db.execute("SELECT emotional_consent, updated_at FROM user_privacy WHERE user_id=?", (uid,)).fetchone()
        mt5 = db.execute("SELECT channel_hash, updated_at FROM mt5_bindings WHERE user_id=?", (uid,)).fetchone()
        sess_rows = db.execute(
            "SELECT m.session_id, s.agent, m.ip_hint, s.created, m.last_seen "
            "FROM sessions s LEFT JOIN session_meta m ON m.token=s.token WHERE s.user_id=?",
            (uid,),
        ).fetchall()

    workspaces = {}
    for r in ws_rows:
        try:
            doc_data = json.loads(r["data"])
        except ValueError:
            doc_data = None
        workspaces[r["key"]] = {"data": doc_data, "version": r["version"], "updated": r["updated"]}

    settings_map = {}
    for r in setting_rows:
        try:
            settings_map[r["key"]] = json.loads(r["data"])
        except ValueError:
            settings_map[r["key"]] = {}

    dna_export: Any = None
    try:
        import decision_dna
        if hasattr(decision_dna, "export_user_data"):
            dna_export = decision_dna.export_user_data(uid)
    except Exception:
        dna_export = None
    journal_export: Any = None
    try:
        import journal_store
        journal_export = journal_store.export_user_data(uid)
    except Exception:
        journal_export = None
    news_export: Any = None
    try:
        import econ_events
        news_export = econ_events.export_user_data(uid)
    except Exception:
        news_export = None
    day_export: Any = None
    try:
        import trading_day
        day_export = trading_day.export_user_data(uid)
    except Exception:
        day_export = None

    payload = {
        "exportedAt": time.time(),
        "profile": profile,
        "identities": identities,
        "telegram": telegram_of(uid),
        "privacy": {
            "emotionalConsent": bool(priv and priv["emotional_consent"]),
            "updatedAt": int(priv["updated_at"]) if priv else None,
        },
        "mt5Binding": {
            "connected": bool(mt5),
            "channelHash": mt5["channel_hash"] if mt5 else None,
            "updatedAt": int(mt5["updated_at"]) if mt5 else None,
        },
        "sessions": [dict(r) for r in sess_rows],
        "settings": settings_map,
        "workspaces": workspaces,
        "workspaceHistoryCount": hist_count,
        "decisionDna": dna_export,
        "journal": journal_export,
        "news": news_export,
        "tradingDay": day_export,
    }
    return JSONResponse(payload, headers={"Cache-Control": "private, no-store"})


@router.delete("/api/account/data")
async def account_delete_data(request: Request):
    _same_origin(request)
    u = _need_user(request)
    uid = u["id"]
    confirm = (request.headers.get("x-confirm-delete") or "").strip()
    raw_body = await request.body()
    if raw_body:
        try:
            body = json.loads(raw_body)
            if isinstance(body, dict) and body.get("confirm"):
                confirm = str(body.get("confirm")).strip()
        except ValueError:
            raise HTTPException(400, "Send JSON with {confirm: 'DELETE'}")
    if confirm != "DELETE":
        raise HTTPException(400, "Confirmation required: send {confirm: 'DELETE'} or X-Confirm-Delete: DELETE.")

    with _lock, _db() as db:
        toks = [r["token"] for r in db.execute("SELECT token FROM sessions WHERE user_id=?", (uid,)).fetchall()]
        for t in toks:
            db.execute("DELETE FROM session_meta WHERE token=?", (t,))
        for tbl in ("sessions", "workspace", "workspace_history", "settings",
                    "telegram", "tg_links", "handoffs", "mt5_bindings", "user_privacy", "identities"):
            db.execute(f"DELETE FROM {tbl} WHERE user_id=?", (uid,))
        for opt_tbl in ("oracle_ownership", "oracle_attempts"):
            exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (opt_tbl,)).fetchone()
            if exists:
                db.execute(f"DELETE FROM {opt_tbl} WHERE user_id=?", (uid,))
        db.execute("DELETE FROM users WHERE id=?", (uid,))

    # Cascade across peer subsystems safely
    try:
        import apex_follow as _apex_follow
        _apex_follow.delete_user_data(uid)
    except Exception as e:
        log.warning("apex_follow.delete_user_data failed for %s: %s", uid, e)
    try:
        import notify as _notify
        if hasattr(_notify, "delete_user_data"):
            _notify.delete_user_data(uid)
    except Exception as e:
        log.warning("notify.delete_user_data failed for %s: %s", uid, e)
    try:
        import ctrader_trade as _ct
        if hasattr(_ct, "delete_user_data"):
            _ct.delete_user_data(uid)
    except Exception as e:
        log.warning("ctrader_trade.delete_user_data failed for %s: %s", uid, e)
    try:
        import decision_dna as _dna
        if hasattr(_dna, "delete_user_data"):
            _dna.delete_user_data(uid)
    except Exception as e:
        log.warning("decision_dna.delete_user_data failed for %s: %s", uid, e)
    try:
        import journal_store as _journal
        _journal.delete_user_data(uid)
    except Exception as e:
        log.warning("journal_store.delete_user_data failed for %s: %s", uid, e)
    try:
        import econ_events as _econ
        _econ.delete_user_data(uid)
    except Exception as e:
        log.warning("econ_events.delete_user_data failed for %s: %s", uid, e)
    try:
        import trading_day as _day
        _day.delete_user_data(uid)
    except Exception as e:
        log.warning("trading_day.delete_user_data failed for %s: %s", uid, e)
    try:
        import prop_store as _prop_store
        _prop_store.delete_user_data(uid)
    except Exception as e:
        log.warning("prop_store.delete_user_data failed for %s: %s", uid, e)

    resp = JSONResponse(
        {"deleted": True, "idpDeleteUrl": f"{ACADEMY_URL}/#privacy"},
        headers={"Cache-Control": "private, no-store"},
    )
    resp.delete_cookie(SESSION_COOKIE, path="/")
    resp.delete_cookie(MORE_COOKIE, path="/")
    return resp


@router.post("/auth/telegram/webapp")
async def telegram_webapp(request: Request):
    """Opened as a Telegram Mini App: sign in as the account this Telegram is
    linked to. An unlinked Telegram never creates an account."""
    _same_origin(request)
    try:
        init_data = str((await request.json()).get("initData") or "")
    except Exception:
        raise HTTPException(400, "Send {initData}")
    return await run_in_threadpool(_telegram_webapp, request, init_data)   # SQLite: off the event loop


def _telegram_webapp(request: Request, init_data: str):
    tg = verify_webapp(init_data, _tg_token())
    if not tg or not tg.get("id"):
        raise HTTPException(401, "Telegram sign-in could not be verified.")
    u = telegram_user(tg["id"])
    if not u:
        return JSONResponse({"linked": False}, 404)
    resp = JSONResponse({"ok": True, "user": _public(u)})
    active = user_from_request(request)
    if not active or active["id"] != u["id"]:
        _open_session(resp, request, u["id"])
    return resp


init()
