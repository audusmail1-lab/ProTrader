"""APEX is one engine on one account: only its owner gets past the door.   python3 -m pytest tests/test_apex_lock.py"""
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

os.environ.setdefault("ACCOUNTS_DB", os.path.join(tempfile.mkdtemp(), "accounts.db"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import apex_bridge as A

HOST = "http://testserver"
SEEN = []          # everything that reached the stand-in engine


class Engine(BaseHTTPRequestHandler):
    def _answer(self):
        n = int(self.headers.get("Content-Length") or 0)
        SEEN.append((self.command, self.path, self.rfile.read(n).decode()))
        body = json.dumps({"portfolio": {"executionMode": "AUTOPILOT", "equity": 12345.6}, "positions": [1, 2], "brain": {}}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    do_GET = do_POST = do_PUT = do_DELETE = _answer

    def log_message(self, *a):
        pass


class People:
    """Stands in for accounts.py: the cookie names the person."""
    who = {"owner": {"id": 1, "role": "teacher"}, "student": {"id": 7, "role": "student", "status": "accepted", "verified": 1}}

    @classmethod
    def user_from_request(cls, conn):
        return cls.who.get(conn.cookies.get("pt_session", ""))


@pytest.fixture()
def web(monkeypatch):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Engine); threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    monkeypatch.setattr(A, "APEX_ENGINE_URL", base); monkeypatch.setattr(A, "APEX_WS_URL", base.replace("http", "ws") + "/ws")
    monkeypatch.setattr(A, "_ACCOUNTS_MOD", None); monkeypatch.setattr(A, "_CTRADER_GRANT", None); SEEN.clear()
    app = FastAPI(); A.mount(app, accounts_mod=People)

    def person(name=None):
        c = TestClient(app, base_url=HOST, follow_redirects=False)
        if name:
            c.cookies.set("pt_session", name)
        return c
    yield person
    srv.shutdown()


CONTROLS = [("POST", "/apex/api/mode"), ("POST", "/apex/api/risk"), ("POST", "/apex/api/killswitch"), ("POST", "/apex/api/positions/1/close"), ("POST", "/apex/api/autopilot/config"),
            ("POST", "/apex/api/accounts/link-ctrader"), ("DELETE", "/apex/api/brain/rules/1"), ("PUT", "/apex/api/anything"), ("POST", "/apex-api/mode"), ("GET", "/apex/api/snapshot"),
            ("GET", "/apex-api/snapshot"), ("GET", "/apex/assets/index.js"), ("GET", "/apex/api/ctrader/bridge"), ("GET", "/api/apex/ctrader/status"),
            ("POST", "/apex/api/ctrader/authorize"), ("POST", "/api/apex/ctrader/authorize"), ("POST", "/apex/api/ctrader/revoke"), ("POST", "/api/apex/ctrader/revoke")]


@pytest.mark.parametrize("who,code", [(None, 401), ("student", 403), ("made-up", 401)])
def test_nobody_but_the_owner_reaches_the_engine(web, who, code):
    c = web(who)
    for method, path in CONTROLS:
        r = c.request(method, path, json={} if method != "GET" else None, headers={"Origin": HOST})
        assert r.status_code == code and r.json()["locked"] is True, (who, method, path, r.status_code, r.text[:80])
    page = c.get("/apex/")
    assert page.status_code == code and "APEX is locked" in page.text and "no-store" in page.headers["cache-control"]
    assert ("Sign in" in page.text) == (who != "student")
    assert c.get("/api/apex/status").json() == {"online": False, "locked": True}          # no money, mode or positions
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect("/apex/ws"):
            pass
    assert SEEN == []


def test_the_owner_still_has_all_of_it(web):
    c = web("owner")
    assert c.post("/apex/api/mode", json={"mode": "SHADOW"}, headers={"Origin": HOST}).status_code == 200
    assert SEEN[-1] == ("POST", "/api/mode", '{"mode":"SHADOW"}') or json.loads(SEEN[-1][2]) == {"mode": "SHADOW"}
    assert c.get("/apex/").status_code == 200 and c.get("/apex/assets/index.js").status_code == 200
    s = c.get("/api/apex/status").json(); assert s["mode"] == "AUTOPILOT" and s["openPositions"] == 2


def test_another_site_cannot_use_the_owners_sign_in(web):
    c = web("owner")
    for h in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}, {"Origin": HOST, "Sec-Fetch-Site": "same-site"}):
        assert c.post("/apex/api/mode", json={"mode": "AUTOPILOT"}, headers=h).status_code == 403, h
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect("/apex/ws", headers={"Origin": "https://evil.example"}):
            pass
    assert SEEN == []


def test_the_words_in_the_repository_are_not_a_key(web, monkeypatch):
    c = web()
    for tok in ("", "apex-local-loopback-bridge", "apex-loopback-secret", "undefined"):
        for m, p in (("GET", "state"), ("POST", "order"), ("POST", "amend"), ("POST", "close"), ("POST", "close-all")):
            assert c.request(m, f"/api/apex/ctrader/internal/{p}", json={} if m == "POST" else None, headers={"X-Apex-Internal-Token": tok}).status_code == 403, (tok, p)
    import subprocess
    for v in ("apex-local-loopback-bridge", "apex-loopback-secret", ""):
        out = subprocess.run([sys.executable, "-c", "import apex_bridge as A; print(repr(A.APEX_INTERNAL_TOKEN))"], cwd=os.path.join(os.path.dirname(__file__), ".."), env=dict(os.environ, APEX_INTERNAL_TOKEN=v), capture_output=True, text=True)
        assert out.stdout.strip() == "''", v


def test_a_polling_page_does_not_keep_a_sign_in_alive():
    import accounts
    assert {"/api/apex/status", "/apex/ws"} <= accounts.IDLE_IGNORE_PATHS
