"""Comprehensive pytest suite for v2.1 Wave 1 Security, Storage, Sessions,
Privacy, Support, Risk Policy, Sentinel Auth, and Broker Execution updates.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import sys
import tempfile
import time
from decimal import Decimal as D
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest

# Isolate all persistent state in temp files BEFORE importing app modules
_BOOT_TMP = tempfile.mkdtemp(prefix="pt_v21_sec_")
os.environ["ACCOUNTS_DB"] = os.path.join(_BOOT_TMP, "accounts.db")
os.environ["RISK_POLICY_DB"] = os.path.join(_BOOT_TMP, "risk_policy.db")
os.environ["SUPPORT_REPORTS_DB"] = os.path.join(_BOOT_TMP, "support_reports.db")
os.environ["DECISION_DNA_DB"] = os.path.join(_BOOT_TMP, "decision_dna.db")
os.environ["SENTINEL_ENABLED"] = "0"
os.environ["SENTINEL_DB"] = os.path.join(_BOOT_TMP, "sentinel.db")
os.environ["SENTINEL_RESEARCH_DB"] = os.path.join(_BOOT_TMP, "sentinel_research.db")
os.environ["NOTIFY_STATE"] = os.path.join(_BOOT_TMP, "notify.json")
os.environ["ARIA_AI_DB"] = os.path.join(_BOOT_TMP, "aria_ai.db")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import accounts
import ctrader_trade
import dashboard
import mt5_bridge
import notify
import risk_policy
import sentinel
import sentinel_research
from ctrader_proto import OpenApiModelMessages_pb2 as m
from tests.ctrader_fake_broker import CLIENT_ID, CLIENT_SECRET, FakeBroker

ORIGIN = "http://testserver"
TEACHER = {"id": 1001, "name": "Joel", "email": "joel@example.com", "role": "teacher", "status": "accepted", "verified": True}
STUDENT_A = {"id": 2001, "name": "Ada", "email": "ada@example.com", "role": "student", "status": "accepted", "verified": True}
STUDENT_B = {"id": 2002, "name": "Ben", "email": "ben@example.com", "role": "student", "status": "accepted", "verified": True}


def _sign_in(client: TestClient, academy_user: dict) -> None:
    codes = {}
    orig_exchange = accounts._exchange
    accounts._exchange = lambda code, verifier: codes.pop(code)
    try:
        r = client.get("/auth/academy/start")
        assert r.status_code == 302
        state = parse_qs(urlsplit(r.headers["location"]).query)["state"][0]
        code = "c" + os.urandom(12).hex()
        codes[code] = academy_user
        cb = client.get(f"/auth/academy/callback?code={code}&state={state}")
        assert cb.status_code == 302 and cb.headers["location"] == "/?signin=ok"
    finally:
        accounts._exchange = orig_exchange


def _fresh_accounts_app(tmp_path: Path, monkeypatch) -> tuple[FastAPI, str]:
    db_path = str(tmp_path / "accounts.db")
    monkeypatch.setattr(accounts, "DB_PATH", db_path)
    monkeypatch.setenv("RISK_POLICY_DB", str(tmp_path / "risk_policy.db"))
    monkeypatch.setenv("DECISION_DNA_DB", str(tmp_path / "decision_dna.db"))
    accounts.init()
    app = FastAPI()
    app.include_router(accounts.router)
    app.include_router(mt5_bridge.router)
    risk_policy.mount(app, accounts_mod=accounts)
    return app, db_path


# ── 1. WAL Mode Across SQLite Stores ─────────────────────────────────────────

def test_sqlite_wal_mode_enabled_across_stores(tmp_path, monkeypatch):
    # accounts.db
    acc_db = str(tmp_path / "wal_accounts.db")
    monkeypatch.setattr(accounts, "DB_PATH", acc_db)
    accounts.init()
    with accounts._db() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"

    # risk_policy.db
    rp_db = str(tmp_path / "wal_risk.db")
    monkeypatch.setenv("RISK_POLICY_DB", rp_db)
    risk_policy.set_news_week(False)
    with risk_policy._db() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"

    # sentinel.db
    sent_db = str(tmp_path / "wal_sentinel.db")
    monkeypatch.setattr(sentinel, "DB_PATH", sent_db)
    with sentinel._db() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"

    # sentinel_research.db
    sr_db = str(tmp_path / "wal_sr.db")
    monkeypatch.setenv("SENTINEL_RESEARCH_DB", sr_db)
    with sentinel_research._db() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"

    # ctrader trade.sqlite
    cfg = ctrader_trade.Config.read({
        "CTRADER_TRADE": "1",
        "CTRADER_TRADE_CLIENT_ID": "cid",
        "CTRADER_TRADE_CLIENT_SECRET": "csec",
        "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
        "PROTRADER_LOCAL_PREVIEW": "1",
        "CTRADER_TRADE_LOCAL_ORIGIN": "http://127.0.0.1:8899",
    }, data=tmp_path, require_mount=False)
    st = ctrader_trade.Store(cfg)
    with st.db() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"


# ── 2. Risk Policy & News Week API ───────────────────────────────────────────

def test_risk_policy_news_week_endpoint_and_helpers(tmp_path, monkeypatch):
    app, _ = _fresh_accounts_app(tmp_path, monkeypatch)
    anon = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    teacher = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    student = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(teacher, TEACHER)
    _sign_in(student, STUDENT_A)

    # Public read defaults False
    r0 = anon.get("/api/risk/news-week")
    assert r0.status_code == 200 and r0.json()["newsWeek"] is False
    assert risk_policy.is_news_week() is False

    # Write guards: anon -> 401, student -> 403, cross-origin -> 403, non-bool -> 400
    assert anon.post("/api/risk/news-week", json={"newsWeek": True}, headers={"Origin": ORIGIN}).status_code == 401
    assert student.post("/api/risk/news-week", json={"newsWeek": True}, headers={"Origin": ORIGIN}).status_code == 403
    assert teacher.post("/api/risk/news-week", json={"newsWeek": True}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert teacher.post("/api/risk/news-week", json={"newsWeek": "yes"}, headers={"Origin": ORIGIN}).status_code == 400

    # Teacher enables News Week
    r_on = teacher.post("/api/risk/news-week", json={"newsWeek": True}, headers={"Origin": ORIGIN})
    assert r_on.status_code == 200 and r_on.json()["newsWeek"] is True
    assert anon.get("/api/risk/news-week").json()["newsWeek"] is True
    assert risk_policy.is_news_week() is True

    # NAS100 shorts blocked across all symbol aliases; buys and other symbols allowed
    for sym in ("frxNAS100", "NAS100", "USTEC", "US Tech 100", "OTC_NDX"):
        assert risk_policy.check_news_week_block(sym, "sell") is not None
        assert risk_policy.check_news_week_block(sym, "short") is not None
        assert risk_policy.check_news_week_block(sym, "buy") is None
    assert risk_policy.check_news_week_block("frxEURUSD", "sell") is None
    assert risk_policy.check_news_week_block("frxXAUUSD", "sell") is None

    # Turn off -> shorts allowed again
    r_off = teacher.post("/api/risk/news-week", json={"newsWeek": False}, headers={"Origin": ORIGIN})
    assert r_off.status_code == 200 and r_off.json()["newsWeek"] is False
    assert risk_policy.check_news_week_block("frxNAS100", "sell") is None


def test_stop_widening_helper_strict_and_non_strict(monkeypatch):
    monkeypatch.setenv("IRON_STOP_STRICT", "0")
    assert risk_policy.check_stop_widening(1.0830, 1.0820, "buy") == {"widened": True, "blocked": False}
    assert risk_policy.check_stop_widening(1.0830, 1.0840, "buy") == {"widened": False, "blocked": False}
    assert risk_policy.check_stop_widening(1.0870, 1.0880, "sell") == {"widened": True, "blocked": False}
    assert risk_policy.check_stop_widening(1.0870, 1.0860, "sell") == {"widened": False, "blocked": False}
    assert risk_policy.check_stop_widening(None, 1.0800, "buy") == {"widened": False, "blocked": False}
    assert risk_policy.check_stop_widening(1.0830, 1.0820, "buy", strict=True) == {"widened": True, "blocked": True}

    monkeypatch.setenv("IRON_STOP_STRICT", "1")
    assert risk_policy.check_stop_widening(1.0830, 1.0820, "buy") == {"widened": True, "blocked": True}
    assert risk_policy.check_stop_widening(1.0830, 1.0820, "buy", strict=False) == {"widened": True, "blocked": False}


# ── 3. Accounts: _same_origin, Telegram initData, Sessions & Idle Timeout ────

def test_accounts_same_origin_and_telegram_initdata_tightening(tmp_path, monkeypatch):
    app, _ = _fresh_accounts_app(tmp_path, monkeypatch)
    c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(c, STUDENT_A)

    # Sec-Fetch-Site cross-site rejected even with matching Origin
    r_cs = c.post("/api/account/handoff", headers={"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"})
    assert r_cs.status_code == 403
    # Malformed origin with path/userinfo rejected
    r_bad_o = c.post("/api/account/handoff", headers={"Origin": f"{ORIGIN}/evil"})
    assert r_bad_o.status_code == 403

    # Telegram initData: 5-min TTL + replay protection
    token = "999:SECRET_TEST_BOT"
    accounts._tg_replay_seen.clear()

    def make_init(uid: int, auth_ts: int, qid: str = "q1") -> str:
        fields = {"auth_date": str(auth_ts), "query_id": qid, "user": json.dumps({"id": uid, "first_name": "Ada"})}
        check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
        secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
        return urlencode(fields)

    # 400s old rejected under new max_age=300
    stale = make_init(4242, int(time.time()) - 400)
    assert accounts.verify_webapp(stale, token) is None

    # Fresh accepted once, immediate replay rejected
    fresh = make_init(4242, int(time.time()), qid="replay-test")
    assert accounts.verify_webapp(fresh, token)["id"] == 4242
    assert accounts.verify_webapp(fresh, token) is None


def test_sessions_list_revoke_idle_and_recent_auth(tmp_path, monkeypatch):
    app, _ = _fresh_accounts_app(tmp_path, monkeypatch)
    b1 = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    b2 = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    other = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(b1, STUDENT_A)
    _sign_in(b2, STUDENT_A)
    _sign_in(other, STUDENT_B)

    # List sessions exposes opaque session_id (never token hash)
    r_list = b1.get("/api/account/sessions")
    assert r_list.status_code == 200
    sessions = r_list.json()["sessions"]
    assert len(sessions) == 2
    cur = next(s for s in sessions if s["current"])
    non_cur = next(s for s in sessions if not s["current"])
    assert "token" not in cur and cur["session_id"] != non_cur["session_id"]

    # Another user cannot revoke Student A's session
    assert other.delete(f"/api/account/sessions/{non_cur['session_id']}", headers={"Origin": ORIGIN}).status_code == 404

    # Revoke single session immediately signs out b2 while keeping b1 active
    r_del = b1.delete(f"/api/account/sessions/{non_cur['session_id']}", headers={"Origin": ORIGIN})
    assert r_del.status_code == 200 and r_del.json()["ok"] is True
    assert b2.get("/api/account/me").json()["user"] is None
    assert b1.get("/api/account/me").json()["user"]["email"] == "ada@example.com"

    # Background sync (/api/account/workspace) must NOT refresh last_seen; /api/account/me DOES
    backdated = int(time.time()) - 500
    with accounts._db() as db:
        db.execute("UPDATE session_meta SET last_seen=? WHERE session_id=?", (backdated, cur["session_id"]))
    assert b1.get("/api/account/workspace").status_code == 200
    with accounts._db() as db:
        ls_after_ws = db.execute("SELECT last_seen FROM session_meta WHERE session_id=?", (cur["session_id"],)).fetchone()[0]
    assert ls_after_ws == backdated

    assert b1.get("/api/account/me").status_code == 200
    with accounts._db() as db:
        ls_after_me = db.execute("SELECT last_seen FROM session_meta WHERE session_id=?", (cur["session_id"],)).fetchone()[0]
    assert ls_after_me > backdated

    # Idle timeout invalidates stale session
    monkeypatch.setattr(accounts, "SESSION_IDLE_S", 60)
    b3 = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(b3, STUDENT_A)
    s3 = next(s for s in b3.get("/api/account/sessions").json()["sessions"] if s["current"])
    with accounts._db() as db:
        db.execute("UPDATE session_meta SET last_seen=? WHERE session_id=?", (int(time.time()) - 120, s3["session_id"]))
    assert b3.get("/api/account/me").json()["user"] is None

    # require_recent_auth helper
    monkeypatch.setattr(accounts, "SESSION_IDLE_S", 7 * 86400)
    @app.get("/_test_recent")
    def _recent(request: Request):
        return {"recent": accounts.require_recent_auth(request, max_age_s=900)}

    assert b1.get("/_test_recent").json()["recent"] is True
    with accounts._db() as db:
        db.execute("UPDATE session_meta SET auth_at=? WHERE session_id=?", (int(time.time()) - 1200, cur["session_id"]))
    assert b1.get("/_test_recent").json()["recent"] is False

    # Revoke-all other sessions vs includeCurrent=True
    b4 = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(b4, STUDENT_A)
    b1.cookies.set(accounts.MORE_COOKIE, "dummy-more-cookie")
    r_all_other = b1.post("/api/account/sessions/revoke-all", json={"includeCurrent": False}, headers={"Origin": ORIGIN})
    assert r_all_other.status_code == 200 and r_all_other.json()["revokedCount"] >= 1
    assert b4.get("/api/account/me").json()["user"] is None
    assert b1.get("/api/account/me").json()["user"] is not None

    r_all_incl = b1.post("/api/account/sessions/revoke-all", json={"includeCurrent": True}, headers={"Origin": ORIGIN})
    assert r_all_incl.status_code == 200
    assert b1.get("/api/account/me").json()["user"] is None


# ── 4. Encrypted MT5 Binding & Plaintext Workspace Migration (Task 2.3) ──────

def test_mt5_binding_encryption_and_migration(tmp_path, monkeypatch):
    app, db_path = _fresh_accounts_app(tmp_path, monkeypatch)
    c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(c, STUDENT_A)
    uid = c.get("/api/account/me").json()["user"]["id"]

    # Plaintext workspace key rejected
    assert "mt5bridge" not in accounts.WORKSPACE_KEYS
    assert c.put("/api/account/workspace/mt5bridge", json={"data": {"key": "z" * 32}, "version": 0},
                 headers={"Origin": ORIGIN}).status_code == 404

    # Simulate legacy plaintext row in DB -> init() migrates encrypted and purges plaintext
    legacy_key = "LegacyPlainBridgeKey1234567890"
    with accounts._db() as db:
        db.execute("INSERT INTO workspace VALUES(?,?,?,?,?)",
                   (uid, "mt5bridge", json.dumps({"key": legacy_key, "shown": True}), 1, time.time()))
        db.execute("INSERT INTO workspace_history(user_id,key,data,version,saved,replaced) VALUES(?,?,?,?,?,?)",
                   (uid, "mt5bridge", json.dumps({"key": legacy_key}), 0, time.time(), time.time()))
    accounts.init()
    raw_bytes = Path(db_path).read_bytes()
    assert legacy_key.encode() not in raw_bytes
    assert accounts.get_user_mt5_channel(uid) == hashlib.sha256(legacy_key.encode()).hexdigest()

    # GET never returns plaintext key
    rg = c.get("/api/account/mt5-binding")
    assert rg.status_code == 200
    assert rg.json()["connected"] is True and "key" not in rg.json()

    # POST generate returns one-time key; subsequent GET does not
    rgen = c.post("/api/account/mt5-binding", json={"generate": True}, headers={"Origin": ORIGIN})
    assert rgen.status_code == 200 and rgen.json()["connected"] is True
    gen_key = rgen.json()["key"]
    assert len(gen_key) >= 24
    assert rgen.json()["channelHash"] == hashlib.sha256(gen_key.encode()).hexdigest()
    assert "key" not in c.get("/api/account/mt5-binding").json()
    assert gen_key.encode() not in Path(db_path).read_bytes()

    # DELETE unbinds
    rd = c.delete("/api/account/mt5-binding", headers={"Origin": ORIGIN})
    assert rd.status_code == 200 and rd.json()["connected"] is False
    assert accounts.get_user_mt5_channel(uid) is None


# ── 5. Privacy Consent, Export & Cascading Delete (Task 2.4) ─────────────────

def test_privacy_consent_export_and_cascading_delete(tmp_path, monkeypatch):
    app, _ = _fresh_accounts_app(tmp_path, monkeypatch)
    c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(c, STUDENT_A)
    uid = c.get("/api/account/me").json()["user"]["id"]

    # Consent defaults False, toggles True
    assert c.get("/api/account/privacy-consent").json()["emotionalConsent"] is False
    assert accounts.has_emotional_consent(uid) is False
    rc = c.post("/api/account/privacy-consent", json={"emotionalConsent": True}, headers={"Origin": ORIGIN})
    assert rc.status_code == 200 and rc.json()["emotionalConsent"] is True
    assert accounts.has_emotional_consent(uid) is True

    # Save workspace doc + MT5 binding + notify device + Decision DNA record
    assert c.put("/api/account/workspace/favorites", json={"data": ["frxEURUSD"], "version": 0},
                 headers={"Origin": ORIGIN}).status_code == 200
    assert c.post("/api/account/mt5-binding", json={"key": "m" * 32}, headers={"Origin": ORIGIN}).status_code == 200

    orig_state = notify._state
    orig_save = notify._save
    notify._state = {
        "devices": {
            "dev_user_a": {"user": uid, "paper": {}, "closed": [], "seen": [], "touched": time.time()},
            "dev_other": {"user": 99999, "paper": {}, "closed": [], "seen": [], "touched": time.time()},
        },
        "tg_codes": {"c1": "dev_user_a", "c2": "dev_other"},
    }
    notify._save = lambda: None

    try:
        # Export merges profile, workspaces, consent, mt5Binding (without plaintext key), and decisionDna
        rexp = c.get("/api/account/export")
        assert rexp.status_code == 200
        exp = rexp.json()
        assert exp["profile"]["email"] == "ada@example.com"
        assert exp["privacy"]["emotionalConsent"] is True
        assert exp["workspaces"]["favorites"]["data"] == ["frxEURUSD"]
        assert exp["mt5Binding"]["connected"] is True and "key" not in exp["mt5Binding"]
        assert "m" * 32 not in rexp.text
        assert "decisionDna" in exp

        # Delete requires confirmation + same-origin
        assert c.request("DELETE", "/api/account/data", json={"confirm": "NO"}, headers={"Origin": ORIGIN}).status_code == 400
        assert c.request("DELETE", "/api/account/data", json={"confirm": "DELETE"},
                         headers={"Origin": "https://evil.example"}).status_code == 403

        # Confirmed delete cascades across accounts + notify + ctrader_trade + decision_dna
        rdel = c.request("DELETE", "/api/account/data", json={"confirm": "DELETE"}, headers={"Origin": ORIGIN})
        assert rdel.status_code == 200
        assert rdel.json()["deleted"] is True
        assert rdel.json()["idpDeleteUrl"].endswith("/#privacy")

        # Session revoked, notify device for uid gone, other user's notify device intact
        assert c.get("/api/account/me").json()["user"] is None
        assert "dev_user_a" not in notify._state["devices"]
        assert "dev_other" in notify._state["devices"]
        assert "c1" not in notify._state["tg_codes"] and "c2" in notify._state["tg_codes"]
    finally:
        notify._state = orig_state
        notify._save = orig_save


# ── 6. Notify WS URL & Mount Check ───────────────────────────────────────────

def test_notify_deriv_ws_url_and_ismount_check(monkeypatch):
    assert notify.DEFAULT_DERIV_WS == "wss://api.derivws.com/trading/v1/options/ws/public"
    if not os.environ.get("DERIV_WS_URL"):
        assert notify.DERIV_WS == "wss://api.derivws.com/trading/v1/options/ws/public"
    monkeypatch.delenv("NOTIFY_STATE", raising=False)
    monkeypatch.setattr(os.path, "ismount", lambda p: False)
    assert notify._state_path().endswith("notify_state.json")


# ── 7. MT5 Bridge Hardening, News Week, IP Trust, 401 Rate Limit & MQ5 v1.40 ─

def test_mt5_bridge_auth_ip_trust_401_limit_and_news_week(tmp_path, monkeypatch):
    app, _ = _fresh_accounts_app(tmp_path, monkeypatch)
    mt5_bridge._channels.clear()
    mt5_bridge._ip_allocs.clear()
    mt5_bridge._ip_auth_fails.clear()

    anon = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    user_c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    other_c = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(user_c, STUDENT_A)
    _sign_in(other_c, STUDENT_B)

    key_a = "A" * 32
    key_b = "B" * 32
    assert user_c.post("/api/account/mt5-binding", json={"key": key_a}, headers={"Origin": ORIGIN}).status_code == 200

    # /api/bridge/ea works for EA with X-Bridge-Key (no session cookie)
    rea = anon.post("/api/bridge/ea", json={"account": {"balance": 10000, "mode": "demo"}, "positions": []},
                    headers={"x-bridge-key": key_a})
    assert rea.status_code == 200 and rea.text.startswith("OK|")

    # /api/bridge/state & /api/bridge/cmd require Academy session + same-origin
    assert anon.get("/api/bridge/state", headers={"x-bridge-key": key_a}).status_code == 401
    assert anon.post("/api/bridge/cmd", json={"id": "cmd0001", "type": "spec", "symbol": "EURUSD"},
                     headers={"Origin": ORIGIN, "x-bridge-key": key_a}).status_code == 401
    assert user_c.post("/api/bridge/cmd", json={"id": "cmd0001", "type": "spec", "symbol": "EURUSD"},
                       headers={"Origin": "https://evil.example"}).status_code == 403

    # Signed-in user can read /state via encrypted binding WITHOUT sending X-Bridge-Key!
    rs = user_c.get("/api/bridge/state", headers={"Origin": ORIGIN})
    assert rs.status_code == 200 and rs.json()["online"] is True

    # Mismatched X-Bridge-Key rejected with 403
    assert user_c.get("/api/bridge/state", headers={"Origin": ORIGIN, "x-bridge-key": key_b}).status_code == 403

    # News Week blocks NAS100 sell on /api/bridge/cmd, allows NAS100 buy & EURUSD sell
    risk_policy.set_news_week(True)
    r_blk = user_c.post("/api/bridge/cmd", json={
        "id": "cmd_nw_sell_1", "type": "market", "symbol": "USTEC", "side": "sell", "volume": 0.1, "sl": 21100
    }, headers={"Origin": ORIGIN})
    assert r_blk.status_code == 409 and "News Week" in r_blk.json()["detail"]

    r_ok_buy = user_c.post("/api/bridge/cmd", json={
        "id": "cmd_nw_buy_1", "type": "market", "symbol": "USTEC", "side": "buy", "volume": 0.1, "sl": 20900
    }, headers={"Origin": ORIGIN})
    assert r_ok_buy.status_code == 200 and r_ok_buy.json()["ok"] is True

    r_ok_fx = user_c.post("/api/bridge/cmd", json={
        "id": "cmd_nw_fx_1", "type": "market", "symbol": "EURUSD", "side": "sell", "volume": 0.1, "sl": 1.09
    }, headers={"Origin": ORIGIN})
    assert r_ok_fx.status_code == 200
    risk_policy.set_news_week(False)

    # CF-Connecting-IP ignored unless TRUST_CF_HEADERS=1
    class _FakeReq:
        def __init__(self, headers, host="10.1.2.3"):
            self.headers = headers
            self.client = type("C", (), {"host": host})()

    monkeypatch.setenv("TRUST_CF_HEADERS", "0")
    assert mt5_bridge._client_ip(_FakeReq({"cf-connecting-ip": "1.2.3.4"}, "10.1.2.3")) == "10.1.2.3"
    monkeypatch.setenv("TRUST_CF_HEADERS", "1")
    assert mt5_bridge._client_ip(_FakeReq({"cf-connecting-ip": "1.2.3.4"}, "10.1.2.3")) == "1.2.3.4"
    monkeypatch.setenv("TRUST_CF_HEADERS", "0")

    # Per-IP 401 rate limit on /api/bridge/ea
    mt5_bridge._ip_auth_fails.clear()
    monkeypatch.setattr(mt5_bridge, "BAD_AUTH_PER_IP_PER_MIN", 3)
    for _ in range(3):
        assert anon.post("/api/bridge/ea", json={}, headers={"x-bridge-key": "short"}).status_code == 401
    assert anon.post("/api/bridge/ea", json={}, headers={"x-bridge-key": "short"}).status_code == 429


def test_mq5_bridge_v140_idempotency_features():
    mq5 = Path(ROOT, "mt5", "PROTraderBridge.mq5").read_text(encoding="utf-8")
    assert '#property version   "1.40"' in mq5
    assert '#define EA_VERSION     "1.40"' in mq5
    assert "PT:%06x%06x" in mq5
    assert "g_seenIds" in mq5 and "SeenIdContains" in mq5 and "SeenIdAdd" in mq5
    assert "OrderTagExistsInTerminal" in mq5
    assert "POSITION_COMMENT" in mq5 and "ORDER_COMMENT" in mq5 and "DEAL_COMMENT" in mq5


# ── 8. cTrader Trade: Mount Check, Margin, Idempotency, 90d, News Week, DNA ──

def test_ctrader_require_mount_checks_is_mount(tmp_path):
    env = {
        "CTRADER_TRADE": "1",
        "CTRADER_TRADE_CLIENT_ID": "cid",
        "CTRADER_TRADE_CLIENT_SECRET": "csec",
        "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
        "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED": "1",
    }
    # A plain temp dir is not a mountpoint -> refused when require_mount=True
    with pytest.raises(ValueError, match="persistent disk"):
        ctrader_trade.Config.read(env, data=tmp_path, require_mount=True)
    # Explicitly allowing non-mount via env works
    cfg = ctrader_trade.Config.read({**env, "CTRADER_TRADE_REQUIRE_MOUNT": "0"}, data=tmp_path, require_mount=True)
    assert cfg is not None


class _TestCTraderGateway(ctrader_trade.Gateway):
    def exchange(self, code):
        return {"access": "tok-a", "refresh": "ref-a", "expires_at": int(time.time()) + 30 * 86400}

    def refresh(self, token):
        raise ctrader_trade.Blocked("no refresh in tests")


def test_ctrader_idempotency_margin_90d_news_week_and_dna_events(tmp_path, monkeypatch):
    monkeypatch.setenv("RISK_POLICY_DB", str(tmp_path / "risk_policy.db"))
    risk_policy.set_news_week(False)

    broker = FakeBroker().start()
    broker.add_user("tok-a", [(1001, False, 5551001)])

    ct_origin = "http://127.0.0.1:8899"
    env = {
        "CTRADER_TRADE": "1",
        "CTRADER_TRADE_CLIENT_ID": CLIENT_ID,
        "CTRADER_TRADE_CLIENT_SECRET": CLIENT_SECRET,
        "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
        "PROTRADER_LOCAL_PREVIEW": "1",
        "CTRADER_TRADE_LOCAL_ORIGIN": ct_origin,
        "CTRADER_TRADE_BROKER": f"127.0.0.1:{broker.port}",
    }
    app = FastAPI()
    ctrader_trade.install(app, lambda req: {"id": "777"} if req.cookies.get("pt_session") == "s" else None,
                          env, data=tmp_path, require_mount=False, gateway=_TestCTraderGateway)
    client = TestClient(app, base_url=ct_origin, follow_redirects=False)
    client.cookies.set("pt_session", "s")
    hdr = {"Origin": ct_origin}

    # Connect demo account
    r_conn = client.post(ctrader_trade.API + "/connect", json={"back": "/mobile"}, headers=hdr)
    state = r_conn.json()["url"].split("state=")[1].split("&")[0]
    cb = client.get(ctrader_trade.API + "/oauth/callback", params={"state": state, "code": "code-a"})
    assert cb.headers["location"].endswith("ctrader=connected")

    # Margin reconciliation with 0 open positions
    st0 = client.get(ctrader_trade.API + "/state").json()
    assert st0["usedMargin"] == 0.0 and st0["freeMargin"] == st0["equity"] and st0["marginLevel"] is None

    # News Week blocks US Tech 100 / OTC_NDX sell on /review
    risk_policy.set_news_week(True)
    nas_sell = {"symbol": "OTC_NDX", "label": "US Tech 100", "side": "sell", "type": "market",
                "entryRef": "21000.00", "sl": "21050.00", "tp": "20900.00", "riskPct": "1"}
    r_nw = client.post(ctrader_trade.API + "/review", json=nas_sell, headers=hdr)
    assert r_nw.status_code == 409 and "News Week" in r_nw.json()["error"]

    # News Week toggled ON between /review and /send still blocks /send!
    risk_policy.set_news_week(False)
    r_ok = client.post(ctrader_trade.API + "/review", json=nas_sell, headers=hdr)
    assert r_ok.status_code == 200
    risk_policy.set_news_week(True)
    r_send_blk = client.post(ctrader_trade.API + "/send", json={"review": r_ok.json()["review"]}, headers=hdr)
    assert r_send_blk.status_code == 409 and "News Week" in r_send_blk.json()["error"]
    risk_policy.set_news_week(False)

    # Capture Decision DNA events emitted during /send, /amend, /close, /cancel
    captured = []
    fake_dna = type("FakeDNA", (), {
        "record_event_sync": staticmethod(lambda uid, **kw: captured.append((uid, kw)))
    })()

    with patch.dict(sys.modules, {"decision_dna": fake_dna}):
        # Place EURUSD market order with decisionId
        eur_buy = {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
                   "entryRef": "1.08510", "sl": "1.08310", "tp": "1.08910", "riskPct": "0.5",
                   "decisionId": "dec-ct-001"}
        rev = client.post(ctrader_trade.API + "/review", json=eur_buy, headers=hdr).json()
        sent = client.post(ctrader_trade.API + "/send", json={"review": rev["review"]}, headers=hdr).json()
        assert sent["state"] == "filled"
        pid = sent["position"]

        # Graceful None fallback when FakeBroker doesn't populate ProtoOAPosition.usedMargin
        st_open = client.get(ctrader_trade.API + "/state").json()
        assert st_open["usedMargin"] is None and st_open["freeMargin"] is None and st_open["marginLevel"] is None

        # When broker populates usedMargin, margin reconciliation computes exact usedMargin/freeMargin/marginLevel
        orig_pos_msg = broker.position_msg
        def pos_msg_with_margin(pos, status=m.POSITION_STATUS_OPEN):
            msg = orig_pos_msg(pos, status)
            msg.usedMargin = 50000  # $500.00 (moneyDigits=2)
            return msg
        monkeypatch.setattr(broker, "position_msg", pos_msg_with_margin)
        st_m = client.get(ctrader_trade.API + "/state").json()
        assert st_m["usedMargin"] == 500.0
        assert st_m["freeMargin"] == pytest.approx(st_m["equity"] - 500.0, abs=0.05)
        assert st_m["marginLevel"] == pytest.approx(st_m["equity"] / 500.0 * 100.0, abs=0.2)

        # /amend with idempotency clientActionId + widening detection
        a1 = client.post(ctrader_trade.API + "/amend", json={
            "position": pid, "sl": "1.08250", "clientActionId": "act-amend-0001", "decisionId": "dec-ct-001"
        }, headers=hdr).json()
        assert a1["state"] == "amended" and a1["widened"] is True
        a1_dup = client.post(ctrader_trade.API + "/amend", json={
            "position": pid, "sl": "1.08250", "clientActionId": "act-amend-0001", "decisionId": "dec-ct-001"
        }, headers=hdr).json()
        assert a1_dup["state"] == "amended" and a1_dup["deduplicated"] is True

        # Strict Iron Stop blocks widening and emits sl_widen_blocked
        monkeypatch.setenv("IRON_STOP_STRICT", "1")
        a_blk = client.post(ctrader_trade.API + "/amend", json={
            "position": pid, "sl": "1.08200", "decisionId": "dec-ct-001"
        }, headers=hdr)
        assert a_blk.status_code == 409 and "Iron Stop" in a_blk.json()["error"]
        monkeypatch.setenv("IRON_STOP_STRICT", "0")

        # /close with idempotency clientActionId (repeat returns deduplicated cached response instead of 409!)
        c1 = client.post(ctrader_trade.API + "/close", json={
            "position": pid, "clientActionId": "act-close-0001", "decisionId": "dec-ct-001"
        }, headers=hdr).json()
        assert c1["state"] == "closed"
        c1_dup = client.post(ctrader_trade.API + "/close", json={
            "position": pid, "clientActionId": "act-close-0001", "decisionId": "dec-ct-001"
        }, headers=hdr).json()
        assert c1_dup["state"] == "closed" and c1_dup["deduplicated"] is True

        # /cancel with idempotency clientActionId
        lim = {"symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "limit",
               "price": "1.08000", "sl": "1.07800", "tp": "1.08400", "riskPct": "0.5"}
        r_lim = client.post(ctrader_trade.API + "/review", json=lim, headers=hdr).json()
        w_lim = client.post(ctrader_trade.API + "/send", json={"review": r_lim["review"]}, headers=hdr).json()
        assert w_lim["state"] == "working"
        x1 = client.post(ctrader_trade.API + "/cancel", json={
            "order": w_lim["order"], "clientActionId": "act-cancel-0001"
        }, headers=hdr).json()
        assert x1["state"] == "cancelled"
        x1_dup = client.post(ctrader_trade.API + "/cancel", json={
            "order": w_lim["order"], "clientActionId": "act-cancel-0001"
        }, headers=hdr).json()
        assert x1_dup["state"] == "cancelled" and x1_dup["deduplicated"] is True

    event_types = [ev["event_type"] for _, ev in captured]
    assert "order_filled" in event_types
    assert "sl_modified" in event_types
    assert "sl_widen_blocked" in event_types
    assert "position_closed" in event_types
    assert "order_cancel" in event_types

    # /history accepts days=90 (previously clamped at 30) and rejects days=abc
    assert client.get(ctrader_trade.API + "/history", params={"days": "90"}).status_code == 200
    assert client.get(ctrader_trade.API + "/history", params={"days": "abc"}).status_code == 400

    # delete_user_data cleans grants/reviews/audit/action_dedup
    assert ctrader_trade.delete_user_data("777") > 0
    assert client.get(ctrader_trade.API + "/status").json()["connected"] is False


# ── 9. Sentinel Auth Gates & Status Redaction ────────────────────────────────

def test_sentinel_auth_gates_and_status_strips_db_path(tmp_path, monkeypatch):
    monkeypatch.setenv("SENTINEL_ADMIN_KEY", "s" * 32)
    monkeypatch.setattr(accounts, "DB_PATH", str(tmp_path / "acct_sent.db"))
    monkeypatch.setattr(sentinel, "DB_PATH", str(tmp_path / "sent.db"))
    monkeypatch.setenv("SENTINEL_RESEARCH_DB", str(tmp_path / "sr.db"))
    monkeypatch.setattr(sentinel_research, "_S", sentinel)
    accounts.init()

    app = FastAPI()
    app.include_router(accounts.router)
    app.include_router(sentinel.router)

    anon = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    student = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    teacher = TestClient(app, base_url=ORIGIN, follow_redirects=False)
    _sign_in(student, STUDENT_A)
    _sign_in(teacher, TEACHER)

    # /api/sentinel/status strips internal DB_PATH
    st = anon.get("/api/sentinel/status").json()
    assert "path" not in st["journal"]
    assert sentinel.DB_PATH not in json.dumps(st)

    # Protected GET endpoints reject anon & student (403), allow teacher cookie & admin key
    gated_paths = [
        "/api/sentinel/costs",
        "/api/sentinel/research/status",
        "/api/sentinel/research/versions",
        "/api/sentinel/research/reviews",
        "/api/sentinel/research/experiments",
    ]
    for path in gated_paths:
        assert anon.get(path).status_code == 403, path
        assert student.get(path).status_code == 403, path
        assert teacher.get(path).status_code == 200, path
        assert anon.get(path, headers={"x-sentinel-key": "s" * 32}).status_code == 200, path


# ── 10. Dashboard: /privacy, /api/status, /api/support/report, /api/health, Headers, .dockerignore ──

def test_dashboard_privacy_status_health_headers_support_and_dockerignore(tmp_path, monkeypatch):
    monkeypatch.setenv("SUPPORT_REPORTS_DB", str(tmp_path / "support.db"))
    monkeypatch.setenv("RISK_POLICY_DB", str(tmp_path / "risk.db"))
    dashboard._support_ip_hits.clear()

    client = TestClient(dashboard.app, base_url=ORIGIN)

    # /privacy discloses Claude, Gemini, ElevenLabs, retention, export, deletion, emotional consent
    rp = client.get("/privacy")
    assert rp.status_code == 200 and "text/html" in rp.headers["content-type"]
    body_low = rp.text.lower()
    for term in ("claude", "gemini", "elevenlabs", "emotional", "/api/account/export", "/api/account/data"):
        assert term in body_low, f"Missing disclosure term: {term}"

    # CSP non-breaking directives & HSTS conditional on HTTPS / x-forwarded-proto
    csp = rp.headers.get("content-security-policy", "")
    assert "frame-ancestors 'none'" in csp and "base-uri 'self'" in csp and "object-src 'none'" in csp
    assert "strict-transport-security" not in rp.headers
    r_https = client.get("/api/status", headers={"x-forwarded-proto": "https"})
    assert "max-age=" in r_https.headers.get("strict-transport-security", "")

    # /api/status returns only booleans + time, ZERO paths/secrets/PII
    st = r_https.json()
    for key in ("marketFeed", "ai", "ctrader", "mt5", "storagePersistent"):
        assert isinstance(st[key], bool), key
    assert isinstance(st["time"], float)
    assert accounts.DB_PATH not in r_https.text and sentinel.DB_PATH not in r_https.text

    # /api/health accurately uses ismount("/var/data")
    monkeypatch.setattr(os.path, "ismount", lambda p: False)
    rh = client.get("/api/health").json()
    assert rh["ok"] is True and rh["varDataMounted"] is False and rh["persistent"] is False

    # /api/support/report: CSRF check, validation, diagnostic allowlisting, secret redaction, rate limit & 500 cap
    assert client.post("/api/support/report", json={"category": "bug", "message": "x"},
                       headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.post("/api/support/report", json={"category": "invalid", "message": "x"},
                       headers={"Origin": ORIGIN}).status_code == 400
    assert client.post("/api/support/report", json={"category": "bug", "message": "   "},
                       headers={"Origin": ORIGIN}).status_code == 400

    monkeypatch.setattr(dashboard, "_SUPPORT_RATE_MAX", 3)
    r_rep = client.post("/api/support/report", json={
        "category": "bug",
        "message": "Chart froze with key AIzaSyFAKEKEY123456789012345678 and Bearer secret_tok_12345678",
        "diagnostics": {
            "appVersion": "2.1",
            "symbol": "frxEURUSD",
            "bridgeKey": "MUST_BE_DROPPED_SECRET",
            "balance": 999999,
            "cookie": "pt_session=leaked",
        },
    }, headers={"Origin": ORIGIN})
    assert r_rep.status_code == 200 and r_rep.json()["ok"] is True

    con = sqlite3.connect(str(tmp_path / "support.db"))
    row = con.execute("SELECT category, message, diagnostics_json FROM support_reports").fetchone()
    con.close()
    assert row[0] == "bug"
    assert "AIzaSyFAKEKEY" not in row[1] and "secret_tok_12345678" not in row[1] and "[REDACTED]" in row[1]
    diag = json.loads(row[2])
    assert diag == {"appVersion": "2.1", "symbol": "frxEURUSD"}
    assert "bridgeKey" not in diag and "balance" not in diag and "cookie" not in diag

    # Hit rate limit after 3 requests
    assert client.post("/api/support/report", json={"category": "feature", "message": "2"}, headers={"Origin": ORIGIN}).status_code == 200
    assert client.post("/api/support/report", json={"category": "incident", "message": "3"}, headers={"Origin": ORIGIN}).status_code == 200
    assert client.post("/api/support/report", json={"category": "bug", "message": "4"}, headers={"Origin": ORIGIN}).status_code == 429

    # .dockerignore excludes runtime DBs & WAL/SHM files
    dignore = Path(ROOT, ".dockerignore").read_text(encoding="utf-8")
    for entry in ("accounts.db", "notify_state.json", "decision_dna.db", "*.db-wal", "*.db-shm"):
        assert entry in dignore, f"Missing from .dockerignore: {entry}"
