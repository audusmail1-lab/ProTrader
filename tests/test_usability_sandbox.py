"""Server-enforced security and functional tests for usability_sandbox.py."""
from __future__ import annotations

import os
from pathlib import Path
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import usability_sandbox as sbx


class UsabilitySandboxTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.state_dir = sbx.configure_sandbox_environment()
        cls.app = sbx.create_sandbox_app(
            state_dir=cls.state_dir,
            expires_at=time.time() + 3600,
        )
        cls.client = TestClient(cls.app)

    def test_sensitive_env_vars_scrubbed(self) -> None:
        # Inject fake secrets then confirm configure_sandbox_environment removes them
        fake = {
            "GEMINI_API_KEY": "fake-gemini",
            "ANTHROPIC_API_KEY": "fake-anthropic",
            "CTRADER_TRADE": "1",
            "CTRADER_TRADE_CLIENT_SECRET": "fake-ct",
            "MT5_BRIDGE_KEY": "fake-mt5",
            "SENTINEL_ADMIN_KEY": "fake-sentinel",
            "TELEGRAM_BOT_TOKEN": "fake-tg",
            "ELEVENLABS_API_KEY": "fake-el",
        }
        with patch.dict(os.environ, fake, clear=False):
            d = sbx.configure_sandbox_environment()
            for k in fake:
                if k == "CTRADER_TRADE":
                    self.assertEqual(os.environ.get(k), "0", f"{k} was not forced off")
                else:
                    self.assertNotIn(k, os.environ, f"{k} was not scrubbed")
            self.assertEqual(os.environ["PROTRADER_USABILITY_SANDBOX"], "1")
            self.assertEqual(os.environ["ARIA_AI_PROVIDER"], "mock")
            self.assertTrue(os.environ["ACCOUNTS_DB"].startswith(str(d)))
            self.assertTrue(os.environ["SENTINEL_DB"].startswith(str(d)))

    def test_health_and_status_have_no_secrets_and_security_headers(self) -> None:
        h = self.client.get("/api/health")
        self.assertEqual(h.status_code, 200)
        body = h.json()
        self.assertTrue(body["sandbox"])
        self.assertTrue(body["brokersDisabled"])
        self.assertTrue(body["websocketsDisabled"])
        self.assertFalse(body["persistent"])
        self.assertEqual(body["aiMode"], "simulated-fixture")
        self.assertEqual(body["marketDataMode"], "simulated")
        self.assertIn("connect-src 'self'", h.headers["content-security-policy"])
        self.assertEqual(h.headers["x-frame-options"], "DENY")
        self.assertEqual(h.headers["x-content-type-options"], "nosniff")
        self.assertEqual(h.headers["referrer-policy"], "no-referrer")
        self.assertIn("noindex", h.headers["x-robots-tag"])
        self.assertIn("no-store", h.headers["cache-control"])

        st = self.client.get("/api/status").json()
        self.assertEqual(st["marketFeed"], "simulated")
        self.assertFalse(st["ctrader"])
        self.assertFalse(st["mt5"])
        self.assertFalse(st["propMode"])

    def test_broker_execution_auth_admin_and_legacy_routes_blocked_403(self) -> None:
        blocked = [
            ("POST", "/api/bridge/cmd"),
            ("GET", "/api/bridge/state"),
            ("POST", "/api/bridge/ea"),
            ("GET", "/api/brokers/ctrader/workspace-options"),
            ("GET", "/api/brokers/ctrader/trade/status"),
            ("POST", "/api/brokers/ctrader/trade/connect"),
            ("POST", "/api/brokers/ctrader/trade/review"),
            ("POST", "/api/brokers/ctrader/trade/send"),
            ("POST", "/api/brokers/ctrader/trade/quick"),
            ("POST", "/api/brokers/ctrader/trade/close"),
            ("POST", "/api/brokers/ctrader/trade/close-all"),
            ("GET", "/broker-connections/ctrader"),
            ("GET", "/workspace-preview"),
            ("GET", "/apex"),
            ("GET", "/apex/"),
            ("GET", "/api/apex/status"),
            ("POST", "/api/apex/ctrader/internal/order"),
            ("POST", "/api/apex/ctrader/authorize"),
            ("POST", "/api/sentinel/live"),
            ("GET", "/api/sentinel/live"),
            ("POST", "/api/sentinel/drift"),
            ("POST", "/api/sentinel/focus"),
            ("GET", "/api/sentinel/costs"),
            ("POST", "/api/sentinel/managed/setup"),
            ("GET", "/api/sentinel/research/status"),
            ("GET", "/api/sentinel/paper"),
            ("GET", "/api/sentinel/twin"),
            ("GET", "/auth/academy/start"),
            ("GET", "/auth/academy/callback"),
            ("POST", "/api/account/switch"),
            ("POST", "/api/account/logout"),
            ("GET", "/api/account/workspace"),
            ("GET", "/api/account/sessions"),
            ("GET", "/api/account/export"),
            ("DELETE", "/api/account/data"),
            ("GET", "/api/account/mt5-binding"),
            ("POST", "/api/account/mt5-binding"),
            ("POST", "/api/notify/test"),
            ("POST", "/api/notify/register"),
            ("POST", "/api/aria/voice/speak"),
            ("POST", "/api/aria/voice/transcribe"),
            ("POST", "/api/aria/ai/voice/session"),
            ("POST", "/api/support/report"),
            ("GET", "/api/community/feed"),
            ("POST", "/api/community/posts"),
            ("GET", "/api/prop/accounts"),
            ("POST", "/api/prop/accounts"),
            ("GET", "/api/journal/data"),
            ("POST", "/api/journal/paper"),
            ("POST", "/api/risk/news-week"),
            ("POST", "/api/alerts"),
            ("GET", "/api/quotes"),
            ("GET", "/api/chart/EURUSD"),
            ("GET", "/api/analyze/EURUSD"),
            ("GET", "/dashboard"),
            ("GET", "/lab"),
            ("GET", "/welcome"),
            ("POST", "/unlock"),
        ]
        for method, path in blocked:
            res = self.client.request(method, path)
            self.assertEqual(res.status_code, 403, f"Expected 403 for {method} {path}, got {res.status_code}")
            self.assertTrue(res.json().get("sandboxBlocked"), f"Missing sandboxBlocked on {method} {path}")

    def test_all_websocket_paths_rejected(self) -> None:
        ws_paths = ["/apex/ws", "/ws", "/api/bridge/ws", "/api/brokers/ctrader/ws"]
        for path in ws_paths:
            with self.assertRaises(Exception, msg=f"WebSocket unexpectedly accepted on {path}"):
                with self.client.websocket_connect(path):
                    pass

    def test_sandbox_html_transformation_and_sw_unregister(self) -> None:
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        html = res.text
        self.assertIn('data-usability-sandbox="1"', html)
        self.assertNotIn('href="https://api.derivws.com"', html)
        self.assertIn('/static/usability-sandbox.css', html)
        self.assertIn('/static/usability-sandbox.js', html)

        sw = self.client.get("/sw.js")
        self.assertEqual(sw.status_code, 200)
        self.assertIn("unregister", sw.text)

    def test_synthetic_candles_and_quotes_are_valid(self) -> None:
        for sym in ("frxEURUSD", "frxXAUUSD", "cryBTCUSD", "OTC_NDX", "R_75"):
            res = self.client.get(f"/api/sandbox/market/candles?symbol={sym}&granularity=900&count=120")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertTrue(data["simulated"])
            bars = data["candles"]
            self.assertEqual(len(bars), 120)
            prev_ep = 0
            for b in bars:
                self.assertEqual(b["epoch"] % 900, 0)
                self.assertGreater(b["epoch"], prev_ep)
                self.assertGreater(b["low"], 0)
                self.assertLessEqual(b["low"], min(b["open"], b["close"]))
                self.assertGreaterEqual(b["high"], max(b["open"], b["close"]))
                prev_ep = b["epoch"]

        qres = self.client.get("/api/sandbox/market/quotes?symbols=frxEURUSD,frxGBPUSD,R_75")
        self.assertEqual(qres.status_code, 200)
        qdata = qres.json()
        self.assertTrue(qdata["simulated"])
        self.assertEqual(len(qdata["quotes"]), 3)
        for q in qdata["quotes"]:
            self.assertTrue(q["simulated"])
            self.assertGreater(q["ask"], q["bid"])

    def test_oracle_fixture_lifecycle_and_validation(self) -> None:
        st = self.client.get("/api/oracle/conversation/status")
        self.assertEqual(st.status_code, 200)
        self.assertTrue(st.json()["simulated"])
        self.assertEqual(st.json()["provider"], "Simulated Fixture")

        sess = self.client.post("/api/oracle/conversation/session", json={})
        self.assertEqual(sess.status_code, 200)
        cid = sess.json()["conversation_id"]
        self.assertTrue(cid.startswith("conv_sbx_"))

        msg = self.client.post(
            f"/api/oracle/conversation/{cid}/message",
            json={"text": "Review EUR/USD structure", "purpose": "discussion", "evidence": {"symbol": "frxEURUSD", "timeframe": "15m"}},
        )
        self.assertEqual(msg.status_code, 200)
        self.assertTrue(msg.json()["simulated"])
        self.assertIn("Simulated Oracle AI Fixture", msg.json()["text"])

        # Tiny valid PNG header bytes rejected if truncated? No, magic check expects PNG signature.
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        img = self.client.post(
            f"/api/oracle/conversation/{cid}/image",
            content=png_bytes,
            headers={"Content-Type": "image/png"},
        )
        self.assertEqual(img.status_code, 200)
        self.assertTrue(img.json()["file_id"].startswith("img_sbx_"))

        bad_img = self.client.post(
            f"/api/oracle/conversation/{cid}/image",
            content=b"not a png",
            headers={"Content-Type": "image/png"},
        )
        self.assertEqual(bad_img.status_code, 415)

    def test_sentinel_fixtures_are_simulated_and_non_executable(self) -> None:
        st = self.client.get("/api/sentinel/status").json()
        self.assertTrue(st["simulated"])
        self.assertFalse(st["enabled"])
        self.assertFalse(st["running"])
        self.assertFalse(st["owner_key_set"])

        board = self.client.get("/api/sentinel/board").json()
        self.assertTrue(board["simulated"])
        self.assertGreaterEqual(len(board["rows"]), 4)
        for row in board["rows"]:
            self.assertTrue(row["simulated"])
            self.assertFalse(row["entry_eligible"])

        feed = self.client.get("/api/sentinel/feed").json()
        self.assertTrue(feed["simulated"])
        self.assertEqual(feed["open"], [])

        stats = self.client.get("/api/sentinel/stats").json()
        self.assertTrue(stats["simulated"])

    def test_aria_ai_mock_chat_is_labeled_simulated(self) -> None:
        st = self.client.get("/api/aria/ai/status")
        self.assertEqual(st.status_code, 200)
        self.assertTrue(st.json()["enabled"])
        self.assertEqual(st.json()["provider"], "mock")
        self.assertFalse(st.json().get("live_voice", False))

        res = self.client.post(
            "/api/aria/ai/chat",
            headers={"X-ARIA-Device": "sbx-unit-test-device-1"},
            json={
                "contents": [{"role": "user", "parts": [{"text": "Hello ARIA"}]}],
                "context": {"chart": {"available": True, "symbol": "frxEURUSD", "instrumentName": "EUR/USD", "timeframe": "15m", "lastPrice": 1.0842}},
            },
        )
        self.assertEqual(res.status_code, 200)
        import json as _json
        chunks = []
        for line in res.text.splitlines():
            if line.startswith("data: "):
                try:
                    ev = _json.loads(line[6:])
                    if "t" in ev:
                        chunks.append(ev["t"])
                except ValueError:
                    pass
        full_reply = "".join(chunks)
        self.assertIn("Simulated ARIA AI Fixture", full_reply)

    def test_rate_limit_and_expiry_enforced(self) -> None:
        limited_app = sbx.UsabilitySandboxASGI(
            self.app.inner,
            expires_at=time.time() + 3600,
            general_rpm=5,
            ai_rpm=2,
        )
        c = TestClient(limited_app)
        statuses = [c.get("/api/status").status_code for _ in range(7)]
        self.assertIn(429, statuses)

        expired_app = sbx.UsabilitySandboxASGI(
            self.app.inner,
            expires_at=time.time() - 60,
        )
        ec = TestClient(expired_app)
        h = ec.get("/api/health")
        self.assertEqual(h.status_code, 200)
        self.assertTrue(h.json()["expired"])
        self.assertEqual(ec.get("/").status_code, 410)
        self.assertEqual(ec.get("/api/status").status_code, 410)

    def test_account_me_returns_guest_only(self) -> None:
        res = self.client.get("/api/account/me")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertFalse(data["signedIn"])
        self.assertTrue(data["guest"])
        self.assertEqual(data["user"], None)

    def test_public_asset_allowlist_blocks_private_files_and_symlinks(self) -> None:
        # Allowlisted assets load cleanly
        self.assertEqual(self.client.get("/static/usability-sandbox.js").status_code, 200)
        self.assertEqual(self.client.get("/vendor/lightweight-charts.standalone.production.js").status_code, 200)
        # Non-allowlisted / excluded / sensitive assets fail closed
        for bad in (
            "/static/apex-follow.js",
            "/static/elevenlabs-client-1.28.0.js",
            "/static/landing-terminal.jpg",
            "/static/.env",
            "/vendor/lightweight-charts-drawing.LICENSE",
            "/static/../usability_sandbox.py",
            "/static/%2e%2e/dashboard.py",
        ):
            r = self.client.get(bad)
            self.assertIn(r.status_code, (403, 404), f"Expected 403/404 for {bad}, got {r.status_code}")

        # Symlink placed inside a temp static root must be rejected (404)
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            secret = td_path / "secret.txt"
            secret.write_text("TOP_SECRET", "utf-8")
            sroot = td_path / "static"
            sroot.mkdir()
            link = sroot / "usability-sandbox.js"
            link.symlink_to(secret)
            sym_app = sbx.UsabilitySandboxASGI(
                self.app.inner,
                expires_at=time.time() + 3600,
                static_root=sroot,
            )
            sc = TestClient(sym_app)
            res = sc.get("/static/usability-sandbox.js")
            self.assertEqual(res.status_code, 404)
            self.assertNotIn("TOP_SECRET", res.text)

    def test_tester_access_link_gate_and_absolute_expiry(self) -> None:
        exp = sbx.parse_expires_at("2027-01-03T04:22:19Z")
        gated = sbx.UsabilitySandboxASGI(
            self.app.inner,
            expires_at=exp,
            access_token="tok-review-999",
        )
        gc = TestClient(gated, follow_redirects=False)

        # /api/health works and never leaks token
        h = gc.get("/api/health")
        self.assertEqual(h.status_code, 200)
        self.assertEqual(h.json()["expiresAt"], "2027-01-03T04:22:19Z")
        self.assertTrue(h.json()["accessGateEnabled"])
        self.assertNotIn("tok-review-999", h.text)

        # Unauthenticated requests fail closed (401)
        self.assertEqual(gc.get("/").status_code, 401)
        self.assertEqual(gc.get("/static/usability-sandbox.js").status_code, 401)
        self.assertEqual(gc.get("/api/status").status_code, 401)

        # Hard-blocked broker routes remain 403 even without auth
        self.assertEqual(gc.post("/api/bridge/cmd").status_code, 403)
        self.assertEqual(gc.post("/api/brokers/ctrader/trade/send").status_code, 403)

        # Valid access link redirects to / stripping ?access= and sets HttpOnly cookie
        ok = gc.get("/?access=tok-review-999")
        self.assertEqual(ok.status_code, 302)
        self.assertEqual(ok.headers["location"], "/")
        sc_hdr = ok.headers.get("set-cookie", "")
        self.assertIn("pt_sbx_access=", sc_hdr)
        self.assertIn("HttpOnly", sc_hdr)
        self.assertIn("SameSite=Lax", sc_hdr)

        # Authenticated session can load shell & assets, still 403 on brokers
        self.assertEqual(gc.get("/").status_code, 200)
        self.assertEqual(gc.get("/static/usability-sandbox.js").status_code, 200)
        self.assertEqual(gc.post("/api/bridge/cmd").status_code, 403)

        # Invalid access tokens return 401 and rate-limit to 429 after 10 failures
        bad_c = TestClient(gated, follow_redirects=False)
        statuses = [bad_c.get("/?access=wrong").status_code for _ in range(12)]
        self.assertEqual(statuses[0], 401)
        self.assertIn(429, statuses)


if __name__ == "__main__":
    unittest.main()
