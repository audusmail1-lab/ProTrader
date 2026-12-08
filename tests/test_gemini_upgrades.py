"""Offline ASGI unit tests for Gemini Interactions API, Gemini Voice TTS/STT, and Oracle multimodal Gemini."""
import asyncio
import base64
import json
import os
import tempfile
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI

import aria_ai
import aria_voice
import oracle_api


FAKE_KEY = "AIzaSyFAKE-gemini-upgrade-tests-00000000"


def _asgi(app, method, path, body=b"", headers=None, client="198.51.100.10"):
    async def run():
        hdrs = [(b"host", b"app.test"), (b"origin", b"https://app.test"), (b"sec-fetch-site", b"same-origin")]
        if headers:
            for k, v in headers.items():
                hdrs.append((k.lower().encode(), str(v).encode()))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": method, "scheme": "https", "path": path, "raw_path": path.encode(),
            "query_string": b"", "root_path": "", "headers": hdrs,
            "client": (client, 12345), "server": ("app.test", 443),
        }
        messages, delivered = [], False

        async def receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": body, "more_body": False}
            await asyncio.Event().wait()

        async def send(msg):
            messages.append(msg)

        await asyncio.wait_for(app(scope, receive, send), timeout=5)
        start = next(m for m in messages if m["type"] == "http.response.start")
        raw = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
        return start["status"], dict((k.decode().lower(), v.decode()) for k, v in start["headers"]), raw

    return asyncio.run(run())


def _sse_events(raw_bytes):
    out = []
    for block in raw_bytes.decode("utf-8").strip().split("\n\n"):
        if not block.strip() or block.lstrip().startswith(":"):
            continue
        ev, data = None, None
        for line in block.split("\n"):
            if line.startswith("event: "):
                ev = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        if ev:
            out.append((ev, data))
    return out


class FakeResp:
    def __init__(self, status=200, lines=None, json_body=None, text=""):
        self.status_code = status
        self._lines = lines or []
        self._json = json_body
        self.text = text or (json.dumps(json_body) if json_body is not None else "")

    def iter_lines(self, decode_unicode=False):
        for line in self._lines:
            yield line.encode("utf-8") if not decode_unicode and isinstance(line, str) else line

    def json(self):
        return self._json if self._json is not None else json.loads(self.text)

    def close(self):
        pass


class GeminiUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = patch.dict(os.environ, {
            "ARIA_AI_DB": os.path.join(self.tmp.name, "aria.db"),
            "ACCOUNTS_DB": os.path.join(self.tmp.name, "accounts.db"),
            "GEMINI_API_KEY": FAKE_KEY,
            "GEMINI_FREE_TIER_CONFIRMED": "1",
            "ARIA_AI_PROVIDER": "gemini",
        }, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
        aria_ai._minute.clear()
        aria_ai._leases.clear()
        aria_ai.clear_overload_state()
        oracle_api._GEMINI_ORACLE_SESSIONS.clear()

    def test_aria_interactions_api_streaming_and_previous_id_fallback(self):
        app = FastAPI()
        app.include_router(aria_ai.router)

        sse_lines = [
            "event: interaction.created",
            "data: " + json.dumps({"event_type": "interaction.created", "interaction": {"id": "int_new_1"}}),
            "",
            "event: step.start",
            "data: " + json.dumps({"event_type": "step.start", "index": 0, "step": {"type": "model_output"}}),
            "",
            "event: step.delta",
            "data: " + json.dumps({"event_type": "step.delta", "index": 0, "delta": {"type": "text", "text": "Observed trend."}}),
            "",
            "event: interaction.completed",
            "data: " + json.dumps({"event_type": "interaction.completed", "interaction": {"id": "int_new_1", "status": "completed", "usage": {"total_tokens": 42}}}),
            "",
        ]
        calls = []

        def fake_post(url, json=None, stream=False, timeout=None, headers=None):
            calls.append({"url": url, "json": json, "headers": headers})
            if len(calls) == 1:
                return FakeResp(404, text='{"error":{"code":404,"message":"Interaction expired"}}')
            return FakeResp(200, lines=sse_lines)

        with patch.object(aria_ai.requests.Session, "post", side_effect=fake_post):
            payload = json.dumps({
                "contents": [{"role": "user", "parts": [{"text": "Analyze the chart"}]}],
                "previous_interaction_id": "int_expired_0",
                "context": {"chart": {"available": True, "symbol": "EURUSD", "timeframe": "15m"}},
            }).encode()
            status, _, raw = _asgi(app, "POST", "/api/aria/ai/chat", payload, headers={"content-type": "application/json", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})

        self.assertEqual(status, 200)
        evs = _sse_events(raw)
        self.assertEqual([e for e, _ in evs], ["meta", "text", "done"])
        self.assertEqual(evs[0][1]["model"], "gemini-4-hydrogen")
        self.assertEqual(evs[1][1]["t"], "Observed trend.")
        self.assertEqual(evs[2][1]["interaction_id"], "int_new_1")
        # First call used previous_interaction_id; 404 triggered stateless retry without previous_interaction_id.
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["json"].get("previous_interaction_id"), "int_expired_0")
        self.assertNotIn("previous_interaction_id", calls[1]["json"])
        self.assertTrue(calls[1]["url"].endswith("/v1/interactions?alt=sse"))
        self.assertEqual(calls[1]["headers"]["Api-Revision"], aria_ai.API_REVISION)

    def test_aria_voice_gemini_tts_and_stt(self):
        app = FastAPI()
        app.include_router(aria_voice.router)

        st_code, _, st_raw = _asgi(app, "GET", "/api/aria/voice/status")
        self.assertEqual(st_code, 200)
        st = json.loads(st_raw)
        self.assertEqual(st["provider"], "gemini")
        self.assertTrue(st["tts"])
        self.assertTrue(st["stt"])
        self.assertEqual(st["models"]["tts"], "gemini-3.8-flash-lite-tts")
        self.assertEqual(st["models"]["stt"], "gemini-3.5-transcribe")

        fake_wav = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
        tts_json = {"steps": [{"type": "model_output", "content": [{"type": "audio", "data": base64.b64encode(fake_wav).decode("ascii"), "mime_type": "audio/wav"}]}]}
        with patch("aria_voice.requests.post", return_value=FakeResp(200, json_body=tts_json)) as post:
            code, hdrs, body = _asgi(app, "POST", "/api/aria/voice/speak", json.dumps({"text": "Observed price is 1.0850."}).encode(),
                                     headers={"content-type": "application/json", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})
        self.assertEqual(code, 200)
        self.assertEqual(hdrs["content-type"], "audio/wav")
        self.assertEqual(hdrs["x-aria-voice"], "gemini")
        self.assertEqual(body, fake_wav)
        self.assertEqual(post.call_args.kwargs["json"]["model"], "gemini-3.8-flash-lite-tts")

        pcm = b"\x01\x00" * 16000  # 1 second of 16 kHz mono PCM
        stt_json = {"steps": [{"type": "model_output", "content": [{"type": "text", "text": "Analyze EUR USD on fifteen minutes"}]}]}
        with patch("aria_voice.requests.post", return_value=FakeResp(200, json_body=stt_json)) as post_stt:
            code, _, body = _asgi(app, "POST", "/api/aria/voice/transcribe", pcm,
                                  headers={"content-type": "application/octet-stream", "x-audio-format": "pcm_s16le_16", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})
        self.assertEqual(code, 200)
        res = json.loads(body)
        self.assertEqual(res["text"], "Analyze EUR USD on fifteen minutes")
        self.assertEqual(res["provider"], "gemini")
        sent_input = post_stt.call_args.kwargs["json"]["input"][0]
        self.assertEqual(sent_input["type"], "audio")
        self.assertEqual(sent_input["mime_type"], "audio/wav")
        self.assertTrue(base64.b64decode(sent_input["data"]).startswith(b"RIFF"))

    def test_oracle_gemini_multimodal_session_image_and_message(self):
        app = FastAPI()
        app.include_router(oracle_api.router)

        st_code, _, st_raw = _asgi(app, "GET", "/api/oracle/conversation/status")
        self.assertEqual(st_code, 200)
        st = json.loads(st_raw)
        self.assertEqual(st["provider"], "Gemini")
        self.assertEqual(st["transport"], "http")
        self.assertTrue(st["configured"])

        sess_code, _, sess_raw = _asgi(app, "POST", "/api/oracle/conversation/session", b"{}",
                                       headers={"content-type": "application/json", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})
        self.assertEqual(sess_code, 200)
        conv_id = json.loads(sess_raw)["conversation_id"]
        self.assertRegex(conv_id, r"^conv_[A-Za-z0-9]{1,128}$")

        png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        img_code, _, img_raw = _asgi(app, "POST", f"/api/oracle/conversation/{conv_id}/image", png,
                                     headers={"content-type": "image/png", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})
        self.assertEqual(img_code, 200)
        file_id = json.loads(img_raw)["file_id"]

        # Another device cannot access this session
        other_code, _, _ = _asgi(app, "POST", f"/api/oracle/conversation/{conv_id}/message",
                                 json.dumps({"text": "hi"}).encode(),
                                 headers={"content-type": "application/json", "x-aria-device": "device-bbbbbbbbbbbbbbbb"})
        self.assertEqual(other_code, 403)

        oracle_reply = {"id": "int_oracle_1", "steps": [{"type": "model_output", "content": [{"type": "text", "text": "Observed resistance near 1.0900."}]}]}
        with patch.object(aria_ai.requests.Session, "post", return_value=FakeResp(200, json_body=oracle_reply)) as post_mock:
            msg_code, _, msg_raw = _asgi(app, "POST", f"/api/oracle/conversation/{conv_id}/message",
                                       json.dumps({
                                           "text": "Explain this uploaded chart.",
                                           "purpose": "discussion",
                                           "file_id": file_id,
                                           "evidence": {"snapshotId": "snap1", "symbol": "EURUSD"},
                                       }).encode(),
                                       headers={"content-type": "application/json", "x-aria-device": "device-aaaaaaaaaaaaaaaa"})
        self.assertEqual(msg_code, 200)
        msg = json.loads(msg_raw)
        self.assertEqual(msg["text"], "Observed resistance near 1.0900.")
        self.assertEqual(msg["interaction_id"], "int_oracle_1")
        sent_payload = post_mock.call_args.kwargs["json"]
        self.assertEqual(sent_payload["model"], "gemini-4-hydrogen")
        self.assertEqual(sent_payload["input"][0]["type"], "user_input")
        self.assertTrue(any(item.get("type") == "image" and item.get("mime_type") == "image/png" for item in sent_payload["input"][0]["content"]))

    def test_aria_effort_routing_overrides(self):
        fast = aria_ai.route("Analyze the chart", effort="fast")
        self.assertEqual(fast["tier"], "lite")
        self.assertEqual(fast["model"], "gemini-3.5-flash-lite")
        self.assertIsNone(fast["thinking"])

        bal = aria_ai.route("Hello", effort="balanced")
        self.assertEqual(bal["tier"], "main")
        self.assertEqual(bal["model"], "gemini-4-hydrogen")
        self.assertEqual(bal["thinking"], "low")

        deep = aria_ai.route("Hello", effort="deep")
        self.assertEqual(deep["tier"], "main")
        self.assertEqual(deep["model"], "gemini-4-hydrogen")
        self.assertEqual(deep["thinking"], "high")

    def test_tradingview_blueprint_tools_and_prompt(self):
        self.assertEqual(aria_ai.MAX_ROUNDS, 5)
        for name in ("set_price_alert", "list_price_alerts", "remove_price_alert"):
            self.assertIn(name, aria_ai.TOOL_NAMES)
        self.assertIn("Oracle is a separate independent conversational market-review agent", aria_ai.SYSTEM_PROMPT)
        self.assertIn("chart.lastOracleCheck is the legacy field", aria_ai.SYSTEM_PROMPT)
        self.assertNotIn("ORACLE's verdict comes only from", aria_ai.SYSTEM_PROMPT)
        self.assertIn("Confluence table", aria_ai.SYSTEM_PROMPT)
        self.assertIn("set_price_alert", aria_ai.SYSTEM_PROMPT)

    def test_frontend_copilot_tv_blueprint_wiring(self):
        html_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "protrader_mobile.html")
        with open(html_path, "r", encoding="utf-8") as fh:
            html = fh.read()
        for marker in (
            'id="vxWelcome"',
            'id="vxStarters"',
            "ai-tbl-wrap",
            "_tableHtml(lines)",
            "copyMsg(idx, btn)",
            "const PALERT = {",
            "set_price_alert(",
            "list_price_alerts()",
            "remove_price_alert(",
            "PALERT.check(id, price)",
            "chart.priceAlerts =",
            "oracleLiveSpot(",
            "cache:true",
        ):
            self.assertIn(marker, html)

    def test_oracle_gemini_live_spot_and_mid_conversation_candle_sync(self):
        app = FastAPI()
        app.include_router(oracle_api.router)
        headers = {"content-type": "application/json", "x-aria-device": "device-cccccccccccccccc"}

        sess_code, _, sess_raw = _asgi(app, "POST", "/api/oracle/conversation/session", b"{}", headers=headers)
        self.assertEqual(sess_code, 200)
        cid = json.loads(sess_raw)["conversation_id"]

        turn_calls = []
        def fake_post(self_sess, url, headers=None, json=None, timeout=None, stream=False):
            turn_calls.append(json)
            idx = len(turn_calls)
            return FakeResp(200, json_body={
                "id": f"int_oracle_sync_{idx}",
                "steps": [{"type": "model_output", "content": [{"type": "text", "text": f"Turn {idx} read."}]}],
            })

        with patch.object(aria_ai.requests.Session, "post", autospec=True, side_effect=fake_post):
            c1_code, _, _ = _asgi(
                app, "POST", f"/api/oracle/conversation/{cid}/message",
                json.dumps({
                    "text": "Initial read?",
                    "purpose": "discussion",
                    "evidence": {"snapshotId": "snap_1", "symbol": "XAUUSD", "profile": "swing-v1"},
                    "live_spot": {"symbol": "XAUUSD", "price": 2655.4, "note": "forming"},
                }).encode(),
                headers=headers,
            )
            self.assertEqual(c1_code, 200)
            c2_code, _, _ = _asgi(
                app, "POST", f"/api/oracle/conversation/{cid}/message",
                json.dumps({
                    "text": "What changed after the candle close?",
                    "purpose": "discussion",
                    "evidence": {"snapshotId": "snap_2", "symbol": "XAUUSD", "profile": "swing-v1"},
                    "live_spot": {"symbol": "XAUUSD", "price": 2659.1, "note": "forming"},
                }).encode(),
                headers=headers,
            )
            self.assertEqual(c2_code, 200)

        self.assertEqual(len(turn_calls), 2)
        c1 = turn_calls[0]["input"][0]["content"]
        self.assertTrue(any("[FROZEN MARKET EVIDENCE" in item.get("text", "") for item in c1))
        self.assertTrue(any("[LIVE FORMING-CANDLE SPOT" in item.get("text", "") for item in c1))
        self.assertNotIn("previous_interaction_id", turn_calls[0])

        c2 = turn_calls[1]["input"][0]["content"]
        self.assertEqual(turn_calls[1]["previous_interaction_id"], "int_oracle_sync_1")
        self.assertTrue(any("[UPDATED CANDLE-CLOSE EVIDENCE" in item.get("text", "") for item in c2))
        self.assertTrue(any("[LIVE FORMING-CANDLE SPOT" in item.get("text", "") for item in c2))

    def test_aria_and_oracle_503_high_demand_auto_failover(self):
        aria_ai.clear_overload_state()
        app = FastAPI()
        app.include_router(aria_ai.router)
        app.include_router(oracle_api.router)
        headers = {"content-type": "application/json", "x-aria-device": "device-dddddddddddddddd"}
        overload_body = json.dumps({"error": {"code": 503, "status": "UNAVAILABLE",
            "message": "gemini-4-hydrogen is currently experiencing high demand, spikes in demand are usually temporary."}})

        # 1. ARIA Copilot: gemini-4-hydrogen 503 (x2 with retry) -> falls over directly to gemini-3.5-flash-lite -> succeeds!
        seen_models = []
        def fake_aria_post(self_sess, url, headers=None, json=None, timeout=None, stream=False):
            m = json["model"]
            seen_models.append(m)
            if m == "gemini-4-hydrogen":
                return FakeResp(503, text=overload_body)
            return FakeResp(200, lines=[
                "event: interaction.created",
                'data: {"event_type":"interaction.created","interaction":{"id":"int_fb_lite"}}',
                "",
                "event: step.delta",
                'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"All 4 timeframes align when 4H breaks down."}}',
                "",
                "event: interaction.completed",
                'data: {"event_type":"interaction.completed","interaction":{"id":"int_fb_lite","status":"completed"}}',
                "",
            ])

        with patch.object(aria_ai.time, "sleep", lambda _s: None), \
             patch.object(aria_ai.requests.Session, "post", autospec=True, side_effect=fake_aria_post):
            code, _, raw = _asgi(app, "POST", "/api/aria/ai/chat",
                json.dumps({"contents": [{"role": "user", "parts": [{"text": "Analyze what would align the timeframes?"}]}]}).encode(),
                headers=headers)
        self.assertEqual(code, 200)
        evs = _sse_events(raw)
        self.assertFalse(any(e == "error" for e, _ in evs), f"unexpected error event: {evs}")
        metas = [d for e, d in evs if e == "meta"]
        self.assertEqual(metas[-1]["model"], "gemini-3.5-flash-lite")
        self.assertTrue(metas[-1]["failover"])
        self.assertIn("All 4 timeframes align", "".join(d["t"] for e, d in evs if e == "text"))
        self.assertEqual(seen_models, ["gemini-4-hydrogen", "gemini-4-hydrogen", "gemini-3.5-flash-lite"])

        # Subsequent turn skips overloaded models immediately and uses gemini-3.5-flash-lite first!
        self.assertTrue(aria_ai.is_model_overloaded("gemini-4-hydrogen"))
        self.assertEqual(aria_ai.gemini_candidate_models("gemini-4-hydrogen")[0], "gemini-3.5-flash-lite")

        # 2. Oracle: gemini-4-hydrogen 503 -> fails over seamlessly to gemini-3.5-flash-lite
        aria_ai.clear_overload_state()
        sess_code, _, sess_raw = _asgi(app, "POST", "/api/oracle/conversation/session", b"{}", headers=headers)
        self.assertEqual(sess_code, 200)
        cid = json.loads(sess_raw)["conversation_id"]
        oracle_models = []
        def fake_oracle_post(self_sess, url, headers=None, json=None, timeout=None, stream=False):
            m = json["model"]
            oracle_models.append(m)
            if m == "gemini-4-hydrogen":
                return FakeResp(503, text=overload_body)
            return FakeResp(200, json_body={
                "id": "int_oracle_fb_1",
                "steps": [{"type": "model_output", "content": [{"type": "text", "text": "Fallback Oracle read succeeded."}]}],
            })

        with patch.object(aria_ai.time, "sleep", lambda _s: None), \
             patch.object(aria_ai.requests.Session, "post", autospec=True, side_effect=fake_oracle_post):
            ocode, _, oraw = _asgi(app, "POST", f"/api/oracle/conversation/{cid}/message",
                json.dumps({"text": "Top down bias?", "evidence": {"snapshotId": "s1", "symbol": "V50"}}).encode(),
                headers=headers)
        self.assertEqual(ocode, 200)
        ores = json.loads(oraw)
        self.assertEqual(ores["model"], "gemini-3.5-flash-lite")
        self.assertEqual(ores["text"], "Fallback Oracle read succeeded.")
        self.assertEqual(oracle_models, ["gemini-4-hydrogen", "gemini-4-hydrogen", "gemini-3.5-flash-lite"])
        aria_ai.clear_overload_state()

    def test_v1_string_sse_error_code_and_429_main_failover_and_price_alert_tool(self):
        aria_ai.clear_overload_state()
        aria_ai.set_cooldown("main", 0)
        aria_ai.set_cooldown("lite", 0)
        app = FastAPI()
        app.include_router(aria_ai.router)
        headers = {"content-type": "application/json", "x-aria-device": "device-eeeeeeeeeeeeeeee"}

        # 1. SSE ErrorEvent with string code ("unavailable") must NOT raise ValueError; fails over cleanly and streams set_price_alert tool call!
        def fake_sse_error_then_alert(self_sess, url, headers=None, json=None, timeout=None, stream=False):
            if json["model"] == "gemini-4-hydrogen":
                return FakeResp(200, lines=[
                    "event: error",
                    'data: {"event_type":"error","error":{"code":"unavailable","message":"gemini-4-hydrogen is currently experiencing high demand"}}',
                    "",
                ])
            return FakeResp(200, lines=[
                "event: interaction.created",
                'data: {"event_type":"interaction.created","interaction":{"id":"int_alert_1"}}',
                "",
                "event: step.start",
                'data: {"event_type":"step.start","index":0,"step":{"type":"function_call","id":"call_al_1","name":"set_price_alert","arguments":{}}}',
                "",
                "event: step.delta",
                'data: {"event_type":"step.delta","index":0,"delta":{"type":"arguments_delta","arguments":"{\\"price\\":82.49,\\"label\\":\\"Support 82.49\\"}"}}',
                "",
                "event: step.stop",
                'data: {"event_type":"step.stop","index":0}',
                "",
                "event: interaction.completed",
                'data: {"event_type":"interaction.completed","interaction":{"id":"int_alert_1","status":"requires_action"}}',
                "",
            ])

        with patch.object(aria_ai.requests.Session, "post", autospec=True, side_effect=fake_sse_error_then_alert):
            code, _, raw = _asgi(app, "POST", "/api/aria/ai/chat",
                json.dumps({"contents": [{"role": "user", "parts": [{"text": "Set alert at support 82.49"}]}]}).encode(),
                headers=headers)
        self.assertEqual(code, 200)
        evs = _sse_events(raw)
        self.assertFalse(any(e == "error" for e, _ in evs), f"unexpected error: {evs}")
        calls = [d for e, d in evs if e == "call"]
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["name"], "set_price_alert")
        self.assertEqual(calls[0]["args"]["price"], 82.49)

        # 2. HTTP 429 on gemini-4-hydrogen (main) pauses main AND fails over to free-tier gemini-3.5-flash-lite on the same turn!
        aria_ai.clear_overload_state()
        aria_ai.set_cooldown("main", 0)
        aria_ai.set_cooldown("lite", 0)
        quota_429 = json.dumps({"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "Quota exceeded"}})
        def fake_429_main_then_lite(self_sess, url, headers=None, json=None, timeout=None, stream=False):
            if json["model"] == "gemini-4-hydrogen":
                return FakeResp(429, text=quota_429)
            return FakeResp(200, lines=[
                "event: step.delta",
                'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"Answered via free-tier lite."}}',
                "",
                "event: interaction.completed",
                'data: {"event_type":"interaction.completed","interaction":{"id":"int_q_lite","status":"completed"}}',
                "",
            ])

        with patch.object(aria_ai.requests.Session, "post", autospec=True, side_effect=fake_429_main_then_lite):
            qcode, _, qraw = _asgi(app, "POST", "/api/aria/ai/chat",
                json.dumps({"contents": [{"role": "user", "parts": [{"text": "Analyze the trend on Vol 50"}]}]}).encode(),
                headers=headers)
        self.assertEqual(qcode, 200)
        qevs = _sse_events(qraw)
        self.assertFalse(any(e == "error" for e, _ in qevs), f"unexpected error: {qevs}")
        self.assertIn("Answered via free-tier lite.", "".join(d["t"] for e, d in qevs if e == "text"))
        self.assertGreater(aria_ai.cooldown("main"), 0)

        # 3. Non-daily 429 across ALL Gemini models emits short-wait "busy" instead of permanent QUOTA_MESSAGE!
        aria_ai.clear_overload_state()
        aria_ai.set_cooldown("main", 0)
        aria_ai.set_cooldown("lite", 0)
        with patch.object(aria_ai.requests.Session, "post", autospec=True, return_value=FakeResp(429, text=quota_429)):
            bcode, _, braw = _asgi(app, "POST", "/api/aria/ai/chat",
                json.dumps({"contents": [{"role": "user", "parts": [{"text": "Hello"}]}]}).encode(),
                headers=headers)
        self.assertEqual(bcode, 200)
        bevs = _sse_events(braw)
        errs = [d for e, d in bevs if e == "error"]
        self.assertEqual(errs[0]["error"], "busy")
        self.assertNotEqual(errs[0]["message"], aria_ai.QUOTA_MESSAGE)
        aria_ai.clear_overload_state()
        aria_ai.set_cooldown("main", 0)
        aria_ai.set_cooldown("lite", 0)


if __name__ == "__main__":
    unittest.main()
