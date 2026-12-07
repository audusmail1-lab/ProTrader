import asyncio
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient

import ctrader_link as c

ORIGIN = "http://localhost:8000"


class LinkTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / "links.sqlite"
        self.key = Fernet.generate_key()
        self.cfg = c.Config(ORIGIN, str(self.db), self.key, True)
        self.app = FastAPI()
        c.install(self.app, lambda r: {"id": r.cookies["pt_session"].split("-")[0]}
                  if r.cookies.get("pt_session") else None, self.cfg)
        self.web = self.client("joel-1")

    def client(self, token):
        return TestClient(self.app, base_url=ORIGIN, cookies={"pt_session": token},
                          follow_redirects=False)

    def start(self, web=None):
        web = web or self.web
        res = web.post(c.API + "/connect", headers={"Origin": ORIGIN})
        self.assertEqual(303, res.status_code)
        self.assertIn("httponly", res.headers["set-cookie"].lower())
        return parse_qs(urlsplit(res.headers["location"]).query)["state"][0]

    def callback(self, state, web=None, code="mock-demo-only"):
        return (web or self.web).get(c.CALLBACK, params={"state": state, "code": code})

    def view(self, web=None):
        return (web or self.web).get(c.API + "/status").json()

    def test_complete_demo_journey_and_no_token_leak(self):
        self.assertIn("Connect demo account", self.web.get(c.PAGE).text)
        self.assertIn("connected", self.callback(self.start()).headers["location"])
        self.assertEqual(["101", "202"], [a["id"] for a in self.view()["accounts"]])
        selected = self.web.post(c.API + "/select", data={"account": "202"}, headers={"Origin": ORIGIN})
        self.assertEqual(303, selected.status_code)
        self.assertEqual("202", self.view()["selected"])
        html = self.web.get(c.PAGE)
        self.assertIn("Demo account B · •0202 · Linked", html.text)
        self.assertEqual("no-store", html.headers["cache-control"])
        for secret in ("mock-access", "mock-refresh"):
            self.assertNotIn(secret, html.text)
            self.assertNotIn(secret, json.dumps(self.view()))
            self.assertNotIn(secret.encode(), self.db.read_bytes())
        with sqlite3.connect(self.db) as db:
            blob = db.execute("SELECT encrypted FROM grants").fetchone()[0]
        self.assertEqual("mock-access", json.loads(Fernet(self.key).decrypt(blob))["access"])
        self.web.post(c.API + "/disconnect", headers={"Origin": ORIGIN})
        self.assertFalse(self.view()["connected"])
        with sqlite3.connect(self.db) as db:
            self.assertEqual(0, db.execute("SELECT count(*) FROM grants").fetchone()[0])

    def test_replay_missing_state_and_wrong_code_fail_closed(self):
        state = self.start()
        self.assertIn("retry", self.web.get(c.CALLBACK, params={"code": "mock-demo-only"}).headers["location"])
        self.assertIn("retry", self.callback(state, code="bad").headers["location"])
        self.assertIn("retry", self.callback(state).headers["location"])
        self.assertFalse(self.view()["connected"])
        state = self.start()
        self.assertIn("connected", self.callback(state).headers["location"])
        self.assertIn("retry", self.callback(state).headers["location"])

    def test_callback_requires_original_user_and_session(self):
        state = self.start()
        nonce = self.web.cookies.get(c.ATTEMPT_COOKIE)
        for other in [self.client("different-1"), self.client("joel-2")]:
            other.cookies.set(c.ATTEMPT_COOKIE, nonce)
            self.assertIn("retry", self.callback(state, other).headers["location"])
        self.assertIn("connected", self.callback(state).headers["location"])

    def test_unlisted_or_other_user_account_not_selectable(self):
        self.callback(self.start())
        for web, account in [(self.web, "999"), (self.client("different-1"), "101")]:
            r = web.post(c.API + "/select", data={"account": account}, headers={"Origin": ORIGIN})
            self.assertEqual(403, r.status_code)

    def test_origin_unauthenticated_no_trade_and_no_live(self):
        self.assertEqual(401, self.client("").get(c.PAGE).status_code)
        self.assertEqual(403, self.web.post(c.API + "/connect").status_code)
        self.assertEqual(403, self.web.post(c.API + "/disconnect", headers={"Origin": "https://other.invalid"}).status_code)
        self.assertEqual(404, self.web.post(c.API + "/orders").status_code)
        with self.assertRaises(ValueError):
            c.Config.read({"CTRADER_LINK_MODE":"spotware-demo", "CTRADER_REDIRECT_URI":
                           "https://app.protraderacademy.company" + c.CALLBACK})

    def test_disconnect_during_exchange_cannot_resurrect_grant(self):
        # Simulate the critical transaction interleaving without external traffic.
        st = c.Store(self.cfg)
        st.start("joel", "sessionhash", "demo-state", "demo-nonce")
        self.assertTrue(st.claim("joel", "sessionhash", "demo-state", "demo-nonce"))
        self.assertFalse(st.claim("joel", "sessionhash", "demo-state", "demo-nonce"))
        st.disconnect("joel")
        self.assertFalse(st.finish("joel", "demo-state", {"expires_at": 4102444800}, []))

    def test_real_protocol_discovers_only_demo_and_auths_selection(self):
        from ctrader_proto.OpenApiCommonMessages_pb2 import ProtoMessage
        from ctrader_proto.OpenApiMessages_pb2 import (
            ProtoOAApplicationAuthRes, ProtoOAGetAccountListByAccessTokenRes, ProtoOAAccountAuthRes)
        import struct
        connected = []
        async def open_connection(host, port, **kwargs):
            self.assertEqual(("demo.ctraderapi.com", 5035), (host, port))
            self.assertTrue(kwargs["ssl"].check_hostname)
            connected.append(host)
            reader = asyncio.StreamReader()
            class Writer:
                def write(_, data):
                    raw = ProtoMessage.FromString(data[4:])
                    if raw.payloadType == 2100:
                        ans = ProtoOAApplicationAuthRes()
                    elif raw.payloadType == 2149:
                        ans = ProtoOAGetAccountListByAccessTokenRes(accessToken="fake", permissionScope=0)
                        ans.ctidTraderAccount.add(ctidTraderAccountId=101, isLive=False)
                        ans.ctidTraderAccount.add(ctidTraderAccountId=202, isLive=True)
                        ans.ctidTraderAccount.add(ctidTraderAccountId=303)
                    elif raw.payloadType == 2102:
                        ans = ProtoOAAccountAuthRes(ctidTraderAccountId=101)
                    else:
                        self.fail("Unexpected broker operation")
                    frame = ProtoMessage(payloadType=ans.payloadType, payload=ans.SerializeToString(),
                                         clientMsgId=raw.clientMsgId).SerializeToString()
                    reader.feed_data(struct.pack(">I", len(frame)) + frame)
                async def drain(_):
                    pass
                def close(_):
                    reader.feed_eof()
            return reader, Writer()
        with patch("ctrader_link.asyncio.open_connection", open_connection):
            p = c.Spotware(self.cfg)
            self.assertEqual(["101"], [a["id"] for a in asyncio.run(p.discover("fake"))])
            asyncio.run(p.authenticate_demo("fake", "101"))
            with self.assertRaises(ValueError):
                asyncio.run(p.authenticate_demo("fake", "202"))
        self.assertEqual(3, len(connected))


if __name__ == "__main__":
    unittest.main()
