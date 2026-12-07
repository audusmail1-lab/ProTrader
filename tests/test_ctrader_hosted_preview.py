from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from ctrader_hosted_preview import create_app, preflight_app, restore_verified_baseline
from ctrader_link import CALLBACK, Config, Store

ORIGIN = "https://protrader-ctrader-demo.onrender.com"
ORDERS = "/broker-connections/ctrader/demo-orders"


class HostedPreviewTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.config = {
            "CTRADER_LINK_MODE": "hosted-demo-preview",
            "CTRADER_REDIRECT_URI": ORIGIN+CALLBACK,
            "CTRADER_CALLBACK_LOGS_REDACTED": "1",
            "CTRADER_TOKEN_KEY": Fernet.generate_key().decode(),
            "CTRADER_LINK_DB_PATH": str(self.root/"ctrader-preview.sqlite"),
            "CTRADER_CLIENT_ID": "fake-app",
            "CTRADER_CLIENT_SECRET": "fake-secret",
            "CTRADER_PREVIEW_OWNER_KEY": "F"*43,
            "CTRADER_DEMO_ORDERS": "1",
            "CTRADER_DEMO_ACCOUNT_ID": "147",
            "CTRADER_DEMO_USER_ID": "hosted-owner",
            "CTRADER_DEMO_SYMBOL": "BTCUSD",
            "CTRADER_DEMO_FEE_RESERVE_USD": "1",
        }

    def client(self):
        c = TestClient(create_app(self.config, self.root, require_mount=False),
                       base_url=ORIGIN, client=("192.0.2.20", 4200))
        self.addCleanup(c.close)
        return c

    def login(self,c):
        r=c.post("/unlock", data={"key":"F"*43}, headers={"origin":ORIGIN},
                 follow_redirects=False)
        self.assertEqual(r.status_code,303)
        self.assertEqual(r.headers["location"],"/workspace-preview")
        for flag in ("httponly","secure","samesite=lax"):
            self.assertIn(flag,r.headers["set-cookie"].lower())

    def test_preflight_needs_no_secrets_and_cannot_dispatch(self):
        with TestClient(preflight_app()) as c:
            r=c.get(CALLBACK+"?code=synthetic-canary")
            self.assertEqual(r.status_code,200)
            self.assertNotIn("synthetic-canary",r.text)
            self.assertEqual(c.get("/api/health").status_code,200)
            self.assertEqual(c.get("/workspace-preview").status_code,404)
            self.assertEqual(c.post(ORDERS+"/send").status_code,404)

    def test_restore_only_matching_day_and_linked_demo_baseline(self):
        cfg = Config.read(self.config, allow_hosted_preview=True)
        store = Store(cfg)
        day = "2026-12-07"
        env = {"CTRADER_PREVIEW_VERIFIED_BASELINE": day+":147:10000.00"}
        with self.assertRaises(ValueError):
            restore_verified_baseline(env, cfg, store, day)
        with store.db() as db:
            db.execute("INSERT INTO grants VALUES (?,?,?,?,?)",("hosted-owner",b"opaque","[]","147",9999999999))
        restore_verified_baseline(env, cfg, store, "2026-12-08")
        for _ in range(2):
            restore_verified_baseline(env, cfg, store, day)
        with self.assertRaises(ValueError):
            restore_verified_baseline({"CTRADER_PREVIEW_VERIFIED_BASELINE":day+":147:9999.00"},cfg,store,day)
        with self.assertRaises(ValueError):
            restore_verified_baseline({"CTRADER_PREVIEW_VERIFIED_BASELINE":day+":148:10000.00"},cfg,store,day)
        with store.db() as db:
            self.assertEqual([tuple(x) for x in db.execute("SELECT account,day,equity FROM demo_baselines")],
                             [("147",day,"10000.00")])
            self.assertEqual(db.execute("SELECT count(*) FROM demo_order_audit WHERE action=?",
                                        ("verified_baseline_import",)).fetchone()[0],1)

    def test_production_and_unsafe_config_fail_closed(self):
        with self.assertRaises(ValueError):
            Config.read(self.config)
        with self.assertRaises(ValueError):
            create_app(self.config, self.root)
        for changes in ({"CTRADER_REDIRECT_URI":"https://app.protraderacademy.company"+CALLBACK},
                        {"CTRADER_REDIRECT_URI":"https://other.onrender.com"+CALLBACK},
                        {"CTRADER_CALLBACK_LOGS_REDACTED":"0"},
                        {"CTRADER_DEMO_ORDERS":"0"},
                        {"CTRADER_DEMO_NEWS_WEEK":"clear"},
                        {"CTRADER_DEMO_SYMBOL":"EURUSD"},
                        {"CTRADER_DEMO_RISK_PCT":"0.51"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                create_app({**self.config,**changes}, self.root, require_mount=False)

    def test_explicit_owner_login_and_origin_boundary(self):
        c=self.client()
        self.assertEqual(c.get("/api/health").text,"OK")
        self.assertEqual(c.get("/workspace-preview").status_code,404)
        self.assertEqual(c.get(ORDERS).status_code,401)
        self.assertEqual(c.post("/unlock",data={"key":"F"*43}).status_code,403)
        self.login(c)
        self.assertEqual(c.get("/workspace-preview",headers={"host":"wrong.test"}).status_code,404)
        self.assertIn("cTrader Demo", c.get("/workspace-preview").text)
        self.assertEqual(c.get("/api/bridge/status").status_code,404)
        self.assertEqual(c.get("/workspace-preview",headers={"cookie":"pt_session=forged"}).status_code,404)
        self.assertEqual(c.get(ORDERS).status_code,200)
        r=c.post("/api/brokers/ctrader/connect",headers={"origin": "https://other.test"})
        self.assertEqual(r.status_code,403)

    @patch("ctrader_demo_orders.DemoBroker.dispatch", new_callable=AsyncMock)
    def test_send_gate_is_closed_even_with_a_valid_owner(self, dispatch):
        c=self.client()
        self.login(c)
        r=c.post(ORDERS+"/send", data={"intent":"a"*32}, headers={"origin":ORIGIN})
        self.assertEqual(r.status_code,409)
        self.assertIn("Hosted demo dispatch is paused",r.text)
        dispatch.assert_not_awaited()
