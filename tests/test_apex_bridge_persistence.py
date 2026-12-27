"""Persistent cTrader grant, server-side owner broker calls, report API & HTML injection tests."""
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import FastAPI
from fastapi.testclient import TestClient

import apex_bridge as A

HOST = "http://testserver"


class FakeEngine(BaseHTTPRequestHandler):
    html_mode = False
    snapshot = {}

    def _answer(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        if self.path == "/" and self.html_mode:
            body = b"<!doctype html><html><body><div id='root'></div></body></html>"
            ctype = "text/html; charset=utf-8"
        else:
            body = json.dumps(self.snapshot).encode("utf-8")
            ctype = "application/json"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_DELETE = _answer

    def log_message(self, *a):
        pass


class FakePeople:
    who = {
        "owner": {"id": 1, "email": "owner@protrader.test", "role": "teacher"},
        "student": {"id": 7, "email": "student@protrader.test", "role": "student"},
    }

    @classmethod
    def user_from_request(cls, conn):
        return cls.who.get(conn.cookies.get("pt_session", ""))

    @classmethod
    def get_user_by_id(cls, uid):
        return next((u for u in cls.who.values() if u["id"] == uid), None)


class FakeCtraderStore:
    def __init__(self, accounts, deal_rows):
        self._accounts = accounts
        self._deals = deal_rows
        self.calls = []

    def all_accounts(self, uid):
        return {"connected": True, "reconnect": False, "accounts": self._accounts, "selected": "other-acct"}

    def deals(self, uid, account):
        return [d for d in self._deals if str(d.get("_account")) == str(account)]

    async def owner_server_call(self, route, user, account, data=None, query=None, *, allow_live=False):
        self.calls.append((route, user.get("id"), str(account), data, query, allow_live))
        if route == "state":
            return 200, {"balance": 10250.0, "equity": 10275.5, "currency": "USD", "live": allow_live, "positions": []}
        if route == "history":
            return 200, {"deals": self.deals(user.get("id"), account), "more": False}
        if route == "quick":
            return 200, {"state": "filled", "position": "555", "price": 4000.0, "lots": 0.05, "live": allow_live}
        if route == "close_all":
            if allow_live and not (data or {}).get("confirmReal"):
                return 400, {"error": "confirmReal required"}
            return 200, {"state": "closed", "closed": 0}
        return 200, {"ok": True}


@pytest.fixture()
def env(monkeypatch, tmp_path):
    grant_path = tmp_path / "apex_grant.json"
    meta_path = tmp_path / "apex_report_meta.json"
    monkeypatch.setenv("APEX_GRANT_PATH", str(grant_path))
    monkeypatch.setenv("APEX_REPORT_META_PATH", str(meta_path))
    monkeypatch.setattr(A, "APEX_INTERNAL_TOKEN", "test-secret-token")
    monkeypatch.setattr(A, "_CTRADER_GRANT", None)
    FakeEngine.html_mode = False
    now_sec = int(time.time())
    FakeEngine.snapshot = {
        "portfolio": {
            "activeAccountId": "ctrader-demo",
            "activeAccountLabel": "Demo #12345",
            "activeAccountKind": "ctrader_demo",
            "balance": 10250.0,
            "equity": 10275.5,
            "floatingPnl": 25.5,
            "todayPnl": 150.0,
            "todayTrades": 1,
            "maxDailyTrades": 5,
            "dailyLossLimit": 250.0,
            "dailyLossRemaining": 250.0,
            "managementAuthorized": True,
            "brokerAuthorized": True,
            "executionMode": "AUTOPILOT",
        },
        "accounts": [
            {
                "id": "ctrader-demo",
                "label": "Demo #12345",
                "kind": "ctrader_demo",
                "ctraderAccountId": "acct-demo-1",
                "ctraderAccountNumber": "12345",
                "brokerAuthorized": True,
                "balance": 10250.0,
                "equity": 10275.5,
                "todayPnl": 150.0,
                "todayTrades": 1,
                "rights": {"managementAuthorized": True, "executionMode": "AUTOPILOT", "maxDailyLossDollars": 250.0, "maxDailyTrades": 5},
            }
        ],
        "positions": [],
        "journal": [
            {
                "id": "jrn-1",
                "accountId": "ctrader-demo",
                "action": "EXECUTED",
                "symbol": "XAU/USD",
                "direction": "BUY",
                "entryPrice": 4000.0,
                "exitPrice": 4015.0,
                "pnlDollars": 150.0,
                "rMultiple": 1.5,
                "outcome": "WIN",
                "source": "CTRADER",
                "brokerPositionId": "900",
                "dealId": "D-900",
                "closedAt": now_sec - 120,
                "timestamp": now_sec - 300,
                "setupName": "BOS Pullback",
            }
        ],
        "progressReport": {"startingBalance": 10000.0, "locked": True},
    }
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeEngine)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    monkeypatch.setattr(A, "APEX_ENGINE_URL", base)
    monkeypatch.setattr(A, "APEX_WS_URL", base.replace("http", "ws") + "/ws")

    deal_rows = [
        {"_account": "acct-demo-1", "deal": "D-900", "position": "900", "symbol": "XAUUSD", "app": "XAUUSD", "side": "buy", "kind": "close", "entry": 4000.0, "price": 4015.0, "pnl": 150.0, "time": (now_sec - 120) * 1000, "fromApp": True},
        {"_account": "acct-demo-1", "deal": "D-800", "position": "800", "symbol": "EURUSD", "app": "EURUSD", "side": "sell", "kind": "close", "entry": 1.09, "price": 1.092, "pnl": -40.0, "time": (now_sec - 3600) * 1000, "fromApp": False},
    ]
    accounts = [
        {"id": "acct-demo-1", "number": "12345", "broker": "Spotware", "currency": "USD", "live": False},
        {"id": "acct-live-1", "number": "99999", "broker": "Spotware Live", "currency": "USD", "live": True},
    ]
    store = FakeCtraderStore(accounts, deal_rows)
    app = FastAPI()
    monkeypatch.setattr(A, "_attach_follow", lambda a: None)
    A.mount(app, accounts_mod=FakePeople, ctrader_store=store)

    def client(who=None):
        c = TestClient(app, base_url=HOST, follow_redirects=False)
        if who:
            c.cookies.set("pt_session", who)
        return c

    yield client, store, grant_path, meta_path, app
    srv.shutdown()


def test_grant_persists_without_cookie_and_survives_restart(env, monkeypatch):
    client, store, grant_path, _, app = env
    c = client("owner")

    # Authorize demo account
    r = c.post(
        "/apex/api/ctrader/authorize",
        json={"ctraderAccountId": "acct-demo-1", "maxLots": 0.5, "executionMode": "AUTOPILOT"},
        headers={"Origin": HOST},
    )
    assert r.status_code == 200 and r.json()["authorized"] is True
    assert grant_path.exists()
    raw = json.loads(grant_path.read_text())
    assert "cookie" not in raw, "raw browser cookies must NEVER be persisted to disk"
    assert raw["ctraderAccountId"] == "acct-demo-1"
    assert raw["lockedByUser"] is True

    # Simulate restart: wipe in-memory grant and re-mount
    monkeypatch.setattr(A, "_CTRADER_GRANT", None)
    assert A._CTRADER_GRANT is None
    A.mount(app, accounts_mod=FakePeople, ctrader_store=store)
    assert A._CTRADER_GRANT is not None
    assert A._CTRADER_GRANT["ctraderAccountId"] == "acct-demo-1"

    # Internal broker calls work WITHOUT any browser cookie and stay pinned to acct-demo-1!
    rs = c.get("/api/apex/ctrader/internal/state", headers={"X-Apex-Internal-Token": "test-secret-token"})
    assert rs.status_code == 200 and rs.json()["ctraderAccountId"] == "acct-demo-1"
    assert store.calls[-1][2] == "acct-demo-1"

    rd = c.get("/api/apex/ctrader/internal/deals?days=30", headers={"X-Apex-Internal-Token": "test-secret-token"})
    assert rd.status_code == 200 and rd.json()["count"] == 2
    assert rd.json()["deals"][0]["dealId"] == "D-900"

    # Revoke removes disk grant
    rr = c.post("/apex/api/ctrader/revoke", headers={"Origin": HOST})
    assert rr.status_code == 200 and not grant_path.exists()


def test_live_grant_sends_confirm_real_on_close_all(env):
    client, store, _, _, _ = env
    c = client("owner")
    r = c.post(
        "/apex/api/ctrader/authorize",
        json={"ctraderAccountId": "acct-live-1", "confirmReal": False},
        headers={"Origin": HOST},
    )
    assert r.status_code == 400, "live account must refuse without confirmReal"

    r2 = c.post(
        "/apex/api/ctrader/authorize",
        json={"ctraderAccountId": "acct-live-1", "confirmReal": True, "maxLots": 0.1},
        headers={"Origin": HOST},
    )
    assert r2.status_code == 200 and r2.json()["grant"]["live"] is True
    rc = c.post("/api/apex/ctrader/internal/close-all", headers={"X-Apex-Internal-Token": "test-secret-token"})
    assert rc.status_code == 200
    assert store.calls[-1][0] == "close_all" and store.calls[-1][3].get("confirmReal") is True and store.calls[-1][5] is True


def test_account_report_owner_guard_merge_and_meta(env):
    client, _, _, _, _ = env
    # Non-owners blocked
    for who, code in [(None, 401), ("student", 403)]:
        nc = client(who)
        assert nc.get("/apex/api/account-report").status_code == code
        assert nc.post("/apex/api/account-report/sync", headers={"Origin": HOST}).status_code == code
        assert nc.post("/apex/api/account-report/mark-visited", headers={"Origin": HOST}).status_code == code
        assert nc.post("/apex/api/account-report/reset-baseline", headers={"Origin": HOST}).status_code == code

    c = client("owner")
    c.post("/apex/api/ctrader/authorize", json={"ctraderAccountId": "acct-demo-1"}, headers={"Origin": HOST})
    rep = c.get("/apex/api/account-report").json()
    assert rep["summary"]["totalTrades"] == 2, "must merge journal trade D-900 + historical broker deal D-800 without duplicate"
    assert rep["summary"]["wins"] == 1 and rep["summary"]["losses"] == 1
    assert rep["summary"]["startingBalance"] == 10000.0
    assert rep["summary"]["netPnlDollars"] == 275.5

    # Reset baseline sets startingBalance to current balance (10250)
    rb = c.post("/apex/api/account-report/reset-baseline", json={"accountId": "ctrader-demo"}, headers={"Origin": HOST})
    assert rb.status_code == 200 and rb.json()["baselineBalance"] == 10250.0
    rep2 = c.get("/apex/api/account-report").json()
    assert rep2["summary"]["startingBalance"] == 10250.0

    # Mark visited resets sinceLastVisit
    mv = c.post("/apex/api/account-report/mark-visited", json={"accountId": "ctrader-demo"}, headers={"Origin": HOST})
    assert mv.status_code == 200
    rep3 = c.get("/apex/api/account-report").json()
    assert rep3["sinceLastVisit"]["tradesCount"] == 0


def test_apex_index_injects_report_assets_only_on_html(env):
    client, _, _, _, _ = env
    c = client("owner")

    FakeEngine.html_mode = False
    r_json = c.get("/apex/")
    assert r_json.status_code == 200 and b"apex-report-v1.js" not in r_json.content

    FakeEngine.html_mode = True
    r_html = c.get("/apex/")
    assert r_html.status_code == 200
    assert b"/static/apex-report-v1.css?v=" in r_html.content
    assert b"/static/apex-report-v1.js?v=" in r_html.content
