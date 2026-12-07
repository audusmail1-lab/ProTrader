from html import unescape
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import time
from unittest import TestCase
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from ctrader_production import ORIGIN, install_demo_release


API = "/api/brokers/ctrader/demo-connect"
CALLBACK = API + "/oauth/callback"
OPTIONS = "/api/brokers/ctrader/workspace-options"
ORIGIN_HEADER = {"Origin": ORIGIN}


class MultiUserDemoConnectTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.data = Path(folder.name)
        self.env = {
            "CTRADER_MULTI_USER_DEMO_CONNECT_PREVIEW": "1",
            "CTRADER_MULTI_USER_DEMO_CLIENT_ID": "multi-app-fixture",
            "CTRADER_MULTI_USER_DEMO_CLIENT_SECRET": "multi-secret-fixture",
            "CTRADER_MULTI_USER_DEMO_TOKEN_KEY": Fernet.generate_key().decode(),
            "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED": "1",
        }

    def app(self, env):
        def session(req: Request):
            uid = {"signed-a": "student-a", "signed-b": "student-b"}.get(req.cookies.get("pt_session"))
            return {"id": uid, "role": "student"} if uid else None

        app = FastAPI()
        install_demo_release(app, session, env, data=self.data, require_mount=False)
        return app

    def client(self, app, cookie=None):
        client = TestClient(app, base_url=ORIGIN, follow_redirects=False)
        if cookie:
            client.cookies.set("pt_session", cookie)
        self.addCleanup(client.close)
        return client

    def begin(self, client):
        resp = client.post(API + "/connect", headers=ORIGIN_HEADER)
        self.assertEqual(resp.status_code, 200)
        dest = unescape(re.search(r'rel="noreferrer" href="([^"]+)"', resp.text).group(1))
        query = parse_qs(urlsplit(dest).query)
        self.assertEqual(query["scope"], ["accounts"])
        self.assertEqual(query["redirect_uri"], [ORIGIN + CALLBACK])
        self.assertNotIn("multi-secret-fixture", resp.text)
        return query["state"][0]

    def test_two_users_link_independently_and_never_send_orders(self):
        app = self.app(self.env)
        a, b = self.client(app, "signed-a"), self.client(app, "signed-b")
        self.assertTrue(a.get(OPTIONS).json()["demoConnectPreview"])
        self.assertFalse(a.get(OPTIONS).json()["livePilot"])
        a_state, b_state = self.begin(a), self.begin(b)
        fixture = lambda code: {"access": "access-"+code, "refresh": "ref-"+code,
                                "expires_at": int(time.time())+600}
        async def discover(token):
            account = {"access-fixture-a": "101", "access-fixture-b": "202"}[token]
            return [{"id": account, "name": "Fixture demo", "display": account}]
        auth = AsyncMock()
        with patch("ctrader_link.Spotware.exchange", side_effect=fixture) as exchange, \
             patch("ctrader_link.Spotware.discover", side_effect=discover), \
             patch("ctrader_link.Spotware.authenticate_demo", new=auth):
            cross = b.get(CALLBACK, params={"state": a_state, "code": "fixture-a"})
            self.assertTrue(cross.headers["location"].endswith("status=retry"))
            exchange.assert_not_called()
            for client, state, code, owner, other in (
                    (a, a_state, "fixture-a", "101", "202"),
                    (b, b_state, "fixture-b", "202", "101")):
                connected = client.get(CALLBACK, params={"state": state, "code": code})
                self.assertTrue(connected.headers["location"].endswith("status=connected"))
                status = client.get(API + "/status")
                self.assertEqual([item["id"] for item in status.json()["accounts"]], [owner])
                self.assertIn("no-store", status.headers["cache-control"])
                self.assertNotIn("access-"+code, status.text)
                self.assertEqual(client.post(API + "/select", data={"account": other},
                                             headers=ORIGIN_HEADER).status_code, 403)
                self.assertEqual(client.post(API + "/select", data={"account": owner},
                                             headers=ORIGIN_HEADER).status_code, 303)
                self.assertEqual(client.get(API + "/status").json()["selected"], owner)
                self.assertEqual(client.post(API + "/orders/send", headers=ORIGIN_HEADER).status_code, 404)
            self.assertEqual(auth.await_count, 2)
            a.post(API + "/disconnect", headers=ORIGIN_HEADER)
            self.assertFalse(a.get(API + "/status").json()["connected"])
            self.assertEqual(b.get(API + "/status").json()["selected"], "202")
        storage = self.data / "ctrader-multi-demo" / "connections.sqlite"
        self.assertNotIn(b"access-fixture-b", storage.read_bytes())
        self.assertNotIn(b"ref-fixture-b", storage.read_bytes())

    def test_default_off_and_signed_session_origin_required(self):
        hidden = self.client(self.app({}), "signed-a")
        self.assertEqual(hidden.get(OPTIONS).status_code, 404)
        self.assertEqual(hidden.get(API + "/status").status_code, 404)
        app = self.app(self.env)
        anon = self.client(app)
        self.assertEqual(anon.get(OPTIONS).status_code, 404)
        self.assertEqual(anon.get(API + "/status").status_code, 401)
        a = self.client(app, "signed-a")
        self.assertEqual(a.post(API + "/connect", headers={"Origin": "https://wrong.invalid"}).status_code, 403)
        self.assertEqual(a.get(API + "/status", headers={"Host": "wrong.invalid"}).status_code, 403)
        with self.assertRaises(ValueError):
            self.app({**self.env, "CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED": "0"})
