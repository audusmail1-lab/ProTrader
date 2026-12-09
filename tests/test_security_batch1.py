"""Regression tests for Batch 1 backend security & reliability fixes (H1, M1, M2, M3, M4)."""
import asyncio
import json
import os
import tempfile
import time
import unittest
from collections import OrderedDict
from unittest.mock import patch

os.environ.setdefault("ACCOUNTS_DB", os.path.join(tempfile.mkdtemp(), "accounts.db"))
os.environ.setdefault("SENTINEL_ENABLED", "0")
os.environ.setdefault("SENTINEL_DB", os.path.join(tempfile.mkdtemp(), "sentinel.db"))
os.environ.setdefault("NOTIFY_STATE", os.path.join(tempfile.mkdtemp(), "notify.json"))

from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import accounts
import aria_ai
import aria_voice
import ctrader_trade
import dashboard
import mt5_bridge
import notify
import oracle_api

ORIGIN = "http://testserver"


class Batch1BackendTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.orig_notify_state = notify._state
        self.orig_notify_save = notify._save
        notify._state = {"devices": {}, "tg_codes": {}}
        notify._save = lambda: None
        self.addCleanup(self._restore_notify)
        mt5_bridge._channels.clear()
        mt5_bridge._ip_allocs.clear()
        aria_ai._leases.clear()
        aria_ai._minute.clear()
        oracle_api._GEMINI_ORACLE_SESSIONS.clear()
        with dashboard._alerts_lock:
            dashboard.alerts.clear()
            dashboard.fired_alerts.clear()

    def _restore_notify(self):
        notify._state = self.orig_notify_state
        notify._save = self.orig_notify_save

    # ── H1: notify.py ────────────────────────────────────────────────────────
    def test_h1_notify_same_origin_tg_ssrf_ownership_create_and_dp(self):
        with patch.object(accounts, "DB_PATH", os.path.join(self.tmp.name, "acct.db")):
            accounts.init()
            app = FastAPI()
            app.include_router(notify.router)
            app.include_router(accounts.router)
            client = TestClient(app, base_url=ORIGIN)

            # 1. Cross-origin POSTs rejected on all /api/notify/* routes
            for path, payload in (
                ("/api/notify/register", {"device": "dev000001"}),
                ("/api/notify/test", {"device": "dev000001"}),
                ("/api/notify/event", {"device": "dev000001", "event": {"type": "sl"}}),
                ("/api/notify/paper/sync", {"device": "dev000001", "positions": []}),
                ("/api/notify/paper/ack", {"device": "dev000001", "ids": []}),
            ):
                r = client.post(path, json=payload, headers={"Origin": "https://evil.example"})
                self.assertEqual(r.status_code, 403, (path, r.text))

            # 2. Arbitrary non-null tg rejected on /register; clearing with None allowed
            r = client.post("/api/notify/register", json={"device": "dev000001", "tg": "999999999"},
                            headers={"Origin": ORIGIN})
            self.assertEqual(r.status_code, 400)
            self.assertIsNone(notify._state["devices"]["dev000001"]["tg"])
            r_clear = client.post("/api/notify/register", json={"device": "dev000001", "tg": None},
                                  headers={"Origin": ORIGIN})
            self.assertEqual(r_clear.status_code, 200)

            # 3. SSRF push endpoints blocked; valid https push accepted
            for bad_url in (
                "http://127.0.0.1:8045/internal",
                "https://127.0.0.1/push",
                "https://169.254.169.254/latest/meta-data/",
                "https://10.0.0.5/hook",
                "https://[::1]/push",
                "https://localhost/push",
            ):
                rb = client.post("/api/notify/register",
                                 json={"device": "dev000001", "push": {"endpoint": bad_url}},
                                 headers={"Origin": ORIGIN})
                self.assertEqual(rb.status_code, 400, (bad_url, rb.text))

            # 4. Signed-in user's device cannot be mutated or unbound by unauthenticated caller
            user = accounts.upsert_academy_user({"id": 77, "name": "Owner", "email": "o@example.com", "role": "student"})
            uid = user["id"]
            authed = TestClient(app, base_url=ORIGIN)
            authed.cookies.set("pt_session", "owner-cookie")
            with patch.object(accounts, "user_from_request",
                              side_effect=lambda req: user if req.cookies.get("pt_session") == "owner-cookie" else None):
                ra = authed.post("/api/notify/register",
                                 json={"device": "bounddev1", "prefs": {"tp": False}},
                                 headers={"Origin": ORIGIN})
                self.assertEqual(ra.status_code, 200)
                self.assertEqual(notify._state["devices"]["bounddev1"]["user"], uid)

                ru = client.post("/api/notify/register",
                                 json={"device": "bounddev1", "prefs": {"tp": True}},
                                 headers={"Origin": ORIGIN})
                self.assertEqual(ru.status_code, 403)
                self.assertEqual(notify._state["devices"]["bounddev1"]["user"], uid)

            # 5. /test, /event, /paper/ack do not create unknown devices
            for path, payload in (
                ("/api/notify/test", {"device": "ghostdev1"}),
                ("/api/notify/event", {"device": "ghostdev2", "event": {"type": "sl", "id": "1"}}),
                ("/api/notify/paper/ack", {"device": "ghostdev3", "ids": ["1"]}),
            ):
                rg = client.post(path, json=payload, headers={"Origin": ORIGIN})
                self.assertEqual(rg.status_code, 404, (path, rg.text))
            self.assertNotIn("ghostdev1", notify._state["devices"])
            self.assertNotIn("ghostdev2", notify._state["devices"])
            self.assertNotIn("ghostdev3", notify._state["devices"])

            # 6. _px clamps dp and _paper_sync rejects non-finite floats & clamps dp
            self.assertEqual(notify._px(1.23, 1000), "1.23000000")
            self.assertEqual(notify._px(float("nan"), 2), "—")
            notify._feed.want = lambda _syms: None
            rs = client.post("/api/notify/paper/sync", json={
                "device": "dev000001",
                "positions": [
                    {"id": "ok1", "symbol": "R_75", "side": "buy", "volume": 0.1, "entry": 100.0, "sl": 90.0, "dp": 999},
                    {"id": "bad1", "symbol": "R_75", "side": "buy", "volume": 0.1, "entry": "NaN", "sl": 90.0},
                    {"id": "bad2", "symbol": "R_75", "side": "buy", "volume": 0.1, "entry": 100.0, "sl": "inf"},
                ],
            }, headers={"Origin": ORIGIN})
            self.assertEqual(rs.status_code, 200)
            watched = notify._state["devices"]["dev000001"]["paper"]
            self.assertEqual(list(watched.keys()), ["ok1"])
            self.assertEqual(watched["ok1"]["dp"], 8)

    # ── M1: aria_ai.py expired lease pruning ─────────────────────────────────
    def test_m1_expired_leases_pruned_before_concurrency_check(self):
        env = {
            "ARIA_AI_DB": os.path.join(self.tmp.name, "aria.db"),
            "ACCOUNTS_DB": os.path.join(self.tmp.name, "acct.db"),
            "ARIA_AI_PROVIDER": "mock",
            "ARIA_AI_ALLOW_MOCK": "1",
        }
        with patch.dict(os.environ, env, clear=False):
            old = time.time() - (aria_ai.CFG.timeout_s + 120)
            for i in range(aria_ai.CFG.concurrency):
                aria_ai._leases[f"stale-{i}"] = old
            app = FastAPI()
            app.include_router(aria_ai.router)
            client = TestClient(app, base_url=ORIGIN)
            r = client.post(
                "/api/aria/ai/chat",
                json={"contents": [{"role": "user", "parts": [{"text": "Hello"}]}]},
                headers={"Origin": ORIGIN, "x-aria-device": "dev-lease-test-0001"},
            )
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(len(aria_ai._leases), 0)

    # ── M2: oracle_api.py & aria_voice.py ────────────────────────────────────
    def test_m2_oracle_origin_required_and_image_cap_and_voice_ip_caps(self):
        env = {
            "ARIA_AI_DB": os.path.join(self.tmp.name, "aria2.db"),
            "ACCOUNTS_DB": os.path.join(self.tmp.name, "acct2.db"),
            "GEMINI_API_KEY": "AIzaSyFAKE-batch1-test-key-00000000",
            "GEMINI_FREE_TIER_CONFIRMED": "1",
            "ARIA_AI_PROVIDER": "gemini",
            "ARIA_GEMINI_STT_ALL_DAY": "1",
            "ARIA_GEMINI_TTS_IP_DAY": "1",
        }
        with patch.dict(os.environ, env, clear=False):
            app = FastAPI()
            app.include_router(oracle_api.router)
            app.include_router(aria_voice.router)
            client = TestClient(app, base_url=ORIGIN)

            # Missing Origin rejected for Gemini Oracle session
            r_no_origin = client.post("/api/oracle/conversation/session", json={},
                                      headers={"x-aria-device": "dev-oracle-0000001"})
            self.assertEqual(r_no_origin.status_code, 403)

            # Valid same-origin session succeeds
            r_sess = client.post("/api/oracle/conversation/session", json={},
                                 headers={"Origin": ORIGIN, "x-aria-device": "dev-oracle-0000001"})
            self.assertEqual(r_sess.status_code, 200, r_sess.text)
            cid = r_sess.json()["conversation_id"]

            # Image global byte cap evicts old images without evicting sessions
            png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
            with patch.object(oracle_api, "_GEMINI_ORACLE_MAX_IMAGE_BYTES", 200):
                r1 = client.post(f"/api/oracle/conversation/{cid}/image", content=png,
                                 headers={"Origin": ORIGIN, "Content-Type": "image/png", "x-aria-device": "dev-oracle-0000001"})
                r2 = client.post(f"/api/oracle/conversation/{cid}/image", content=png,
                                 headers={"Origin": ORIGIN, "Content-Type": "image/png", "x-aria-device": "dev-oracle-0000001"})
                self.assertEqual(r1.status_code, 200)
                self.assertEqual(r2.status_code, 200)
                self.assertLessEqual(oracle_api._gemini_total_image_bytes(), 200)
                self.assertIn(cid, oracle_api._GEMINI_ORACLE_SESSIONS)

            # Rotating X-Aria-Device cannot bypass per-IP TTS daily cap
            fake_wav = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
            import base64
            tts_resp = unittest.mock.Mock(status_code=200, json=lambda: {
                "steps": [{"type": "model_output", "content": [{"type": "audio", "data": base64.b64encode(fake_wav).decode("ascii")}]}]
            })
            with patch("aria_voice.requests.post", return_value=tts_resp):
                t1 = client.post("/api/aria/voice/speak", json={"text": "Hello world"},
                                 headers={"Origin": ORIGIN, "x-aria-device": "dev-rotate-0000001"})
                t2 = client.post("/api/aria/voice/speak", json={"text": "Hello again"},
                                 headers={"Origin": ORIGIN, "x-aria-device": "dev-rotate-0000002"})
                self.assertEqual(t1.status_code, 200)
                self.assertEqual(t2.status_code, 429)

            # Global gstt:all daily cap stops transcription even across devices/IPs
            pcm = b"\x01\x00" * 16000
            stt_resp = unittest.mock.Mock(status_code=200, json=lambda: {
                "steps": [{"type": "model_output", "content": [{"type": "text", "text": "hello"}]}]
            })
            with patch("aria_voice.requests.post", return_value=stt_resp):
                s1 = client.post("/api/aria/voice/transcribe", content=pcm,
                                 headers={"Origin": ORIGIN, "x-audio-format": "pcm_s16le_16",
                                          "x-aria-device": "dev-stt-0000000001", "cf-connecting-ip": "198.51.100.1"})
                s2 = client.post("/api/aria/voice/transcribe", content=pcm,
                                 headers={"Origin": ORIGIN, "x-audio-format": "pcm_s16le_16",
                                          "x-aria-device": "dev-stt-0000000002", "cf-connecting-ip": "198.51.100.2"})
                self.assertEqual(s1.status_code, 200)
                self.assertEqual(s2.status_code, 429)

    # ── M3: mt5_bridge.py channel protection & IP rate limit ─────────────────
    def test_m3_mt5_bridge_rate_limit_and_active_channel_protection(self):
        app = FastAPI()
        app.include_router(mt5_bridge.router)
        client = TestClient(app, base_url=ORIGIN)

        victim_key = "v" * 32
        victim_cid = mt5_bridge.channel_id(victim_key)
        r = client.post("/api/bridge/ea",
                        json={"account": {"balance": 10000}, "positions": []},
                        headers={"x-bridge-key": victim_key, "cf-connecting-ip": "198.51.100.9"})
        self.assertEqual(r.status_code, 200)

        # Flood from a single IP hits per-IP allocation limit
        hit_429 = False
        for i in range(mt5_bridge.NEW_CHANNEL_PER_IP_PER_MIN + 2):
            rf = client.post("/api/bridge/ea", json={},
                             headers={"x-bridge-key": f"floodkey_{i:024d}", "cf-connecting-ip": "203.0.113.5"})
            if rf.status_code == 429:
                hit_429 = True
                break
        self.assertTrue(hit_429)

        # Even across distinct IPs, empty {} channels cannot evict an active real-snapshot channel
        with patch.object(mt5_bridge, "MAX_CHANNELS", 3):
            mt5_bridge._channels.clear()
            mt5_bridge._ip_allocs.clear()
            client.post("/api/bridge/ea",
                        json={"account": {"balance": 10000}, "positions": []},
                        headers={"x-bridge-key": victim_key, "cf-connecting-ip": "198.51.100.9"})
            for i in range(6):
                client.post("/api/bridge/ea", json={},
                            headers={"x-bridge-key": f"emptykey_{i:024d}", "cf-connecting-ip": f"203.0.113.{10 + i}"})
            self.assertIn(victim_cid, mt5_bridge._channels)

    # ── M4: dashboard.py & ctrader_trade.py ──────────────────────────────────
    def test_m4_dashboard_alerts_sr_and_ctrader_days_validation(self):
        client = TestClient(dashboard.app, base_url=ORIGIN)
        # /api/sr invalid interval rejected with 422
        r_sr = client.get("/api/sr/EURUSD", params={"interval": "not-an-interval"})
        self.assertEqual(r_sr.status_code, 422)

        # /api/alerts rejects cross-origin POST and overly long notes
        r_csrf = client.post("/api/alerts",
                             json={"ticker": "EURUSD", "condition": "price_above", "value": 1.1},
                             headers={"Origin": "https://evil.example"})
        self.assertEqual(r_csrf.status_code, 403)
        r_long = client.post("/api/alerts",
                             json={"ticker": "EURUSD", "condition": "price_above", "value": 1.1, "note": "x" * 300},
                             headers={"Origin": ORIGIN})
        self.assertEqual(r_long.status_code, 422)

        r_ok = client.post("/api/alerts",
                           json={"ticker": "EURUSD", "condition": "price_above", "value": 1.1, "note": "watch"},
                           headers={"Origin": ORIGIN})
        self.assertEqual(r_ok.status_code, 200)
        aid = r_ok.json()["id"]
        r_del_csrf = client.delete(f"/api/alerts/{aid}", headers={"Origin": "https://evil.example"})
        self.assertEqual(r_del_csrf.status_code, 403)
        r_del_ok = client.delete(f"/api/alerts/{aid}", headers={"Origin": ORIGIN})
        self.assertEqual(r_del_ok.status_code, 200)

        # ctrader_trade /history?days=abc returns 400 (not 500)
        ct_origin = "http://127.0.0.1:8899"
        capp = FastAPI()
        env = {
            "CTRADER_TRADE": "1",
            "CTRADER_TRADE_CLIENT_ID": "cid",
            "CTRADER_TRADE_CLIENT_SECRET": "csec",
            "CTRADER_TRADE_TOKEN_KEY": Fernet.generate_key().decode(),
            "PROTRADER_LOCAL_PREVIEW": "1",
            "CTRADER_TRADE_LOCAL_ORIGIN": ct_origin,
        }
        ctrader_trade.install(capp, lambda _req: {"id": "u1"}, env, data=self.tmp.name, require_mount=False)
        cclient = TestClient(capp, base_url=ct_origin)
        r_days = cclient.get("/api/brokers/ctrader/trade/history", params={"days": "abc"})
        self.assertEqual(r_days.status_code, 400)


if __name__ == "__main__":
    unittest.main()
