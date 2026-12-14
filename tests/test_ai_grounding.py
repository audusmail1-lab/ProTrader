"""AI Grounding, Stale-Data Guard, WAL Mode, CSRF, Prompt Drift, and Audit Log Tests (Task 4.5 Phase 1)."""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import aria_ai
import oracle_api


FAKE_KEY = "AIzaSyFAKE-grounding-tests-00000000000"


@pytest.fixture()
def ai_client(monkeypatch, tmp_path):
    db_file = str(tmp_path / "aria_grounding.db")
    monkeypatch.setenv("ARIA_AI_DB", db_file)
    monkeypatch.setenv("ACCOUNTS_DB", str(tmp_path / "accounts.db"))
    monkeypatch.setenv("ARIA_AI_PROVIDER", "mock")
    monkeypatch.setenv("ARIA_AI_ALLOW_MOCK", "1")
    monkeypatch.setenv("GEMINI_API_KEY", FAKE_KEY)
    monkeypatch.setenv("GEMINI_FREE_TIER_CONFIRMED", "1")
    aria_ai._minute.clear()
    aria_ai._leases.clear()
    aria_ai.clear_overload_state()
    oracle_api._GEMINI_ORACLE_SESSIONS.clear()
    app = FastAPI()
    app.include_router(aria_ai.router)
    app.include_router(oracle_api.router)
    return TestClient(app), db_file


def test_aria_db_uses_wal_mode(ai_client):
    client, db_file = ai_client
    r = client.get("/api/aria/ai/status")
    assert r.status_code == 200
    with sqlite3.connect(db_file) as con:
        mode = con.execute("PRAGMA journal_mode").fetchone()[0].lower()
    assert mode == "wal"


def test_prompt_drift_exec_ready_aligned_to_matched():
    assert "MATCHED" in aria_ai.SYSTEM_PROMPT
    assert "EXEC_READY" not in aria_ai.SYSTEM_PROMPT


def test_same_origin_hardening_rejects_cross_site_and_forged_origins(ai_client):
    client, _ = ai_client
    payload = {"contents": [{"role": "user", "parts": [{"text": "Hello"}]}]}
    # Cross-site Sec-Fetch-Site blocked
    r1 = client.post("/api/aria/ai/chat", json=payload, headers={"sec-fetch-site": "cross-site"})
    assert r1.status_code == 403
    # Origin with extra path or userinfo blocked
    r2 = client.post("/api/aria/ai/chat", json=payload, headers={"host": "testserver", "origin": "https://testserver/evil"})
    assert r2.status_code == 403
    r3 = client.post("/api/aria/ai/chat", json=payload, headers={"host": "testserver", "origin": "https://user@testserver"})
    assert r3.status_code == 403
    # Matching origin + same-origin allowed
    r4 = client.post("/api/aria/ai/chat", json=payload, headers={"host": "testserver", "origin": "http://testserver", "sec-fetch-site": "same-origin"})
    assert r4.status_code == 200


def test_stale_data_hard_guard_blocks_llm_and_allows_weekend_study(ai_client):
    client, db_file = ai_client
    called = []
    orig_provider = aria_ai.provider

    def spy_provider(name=None):
        called.append(name)
        return orig_provider(name)

    with patch.object(aria_ai, "provider", side_effect=spy_provider):
        # 1. chart.stale === True (live market) -> hard-refused BEFORE LLM call
        r_stale = client.post(
            "/api/aria/ai/chat",
            json={
                "contents": [{"role": "user", "parts": [{"text": "Analyze EURUSD now"}]}],
                "context": {"chart": {"symbol": "frxEURUSD", "stale": True, "marketClosed": False}},
            },
        )
        assert r_stale.status_code == 422
        body = r_stale.json()
        assert body["error"] == "stale_data"
        assert body["stale_blocked"] is True
        assert "stale" in body["message"].lower()
        assert called == []

        # 2. chart.unavailableReason -> hard-refused BEFORE LLM call
        r_unavail = client.post(
            "/api/aria/ai/chat",
            json={
                "contents": [{"role": "user", "parts": [{"text": "What is price doing?"}]}],
                "context": {"chart": {"symbol": "frxEURUSD", "unavailableReason": "Deriv WebSocket disconnected"}},
            },
        )
        assert r_unavail.status_code == 422
        assert r_unavail.json()["stale_blocked"] is True
        assert called == []

        # 3. Weekend Study Mode (marketClosed === True) -> ALLOWED to proceed!
        r_weekend = client.post(
            "/api/aria/ai/chat",
            json={
                "contents": [{"role": "user", "parts": [{"text": "Review Friday close structure"}]}],
                "context": {"chart": {"symbol": "frxEURUSD", "stale": True, "marketClosed": True}},
            },
        )
        assert r_weekend.status_code == 200
        assert len(called) == 1

    # Verify ai_audit_log captured both blocks and the allowed call with ZERO PII/prompts
    with sqlite3.connect(db_file) as con:
        cols = [r[1] for r in con.execute("PRAGMA table_info(ai_audit_log)").fetchall()]
        assert cols == ["id", "ts", "endpoint", "provider", "model", "failover_used", "stale_blocked", "status_code", "latency_ms"]
        rows = con.execute("SELECT endpoint, provider, model, failover_used, stale_blocked, status_code, latency_ms FROM ai_audit_log ORDER BY id ASC").fetchall()
    assert len(rows) == 3
    assert rows[0][4] == 1 and rows[0][5] == 422  # stale_blocked=1
    assert rows[1][4] == 1 and rows[1][5] == 422  # unavailableReason blocked
    assert rows[2][4] == 0 and rows[2][5] == 200  # weekend study allowed


def test_oracle_gemini_writes_pii_free_audit_log(ai_client, monkeypatch):
    client, db_file = ai_client
    monkeypatch.setenv("ORACLE_PROVIDER", "gemini")

    hdrs = {"host": "testserver", "origin": "http://testserver", "sec-fetch-site": "same-origin"}
    sess = client.post("/api/oracle/conversation/session", headers=hdrs)
    assert sess.status_code == 200
    cid = sess.json()["conversation_id"]

    class FakeResp:
        status_code = 200

        def json(self):
            return {
                "id": "int_oracle_1",
                "steps": [{"type": "model_output", "content": [{"type": "text", "text": "Observed closed structure only."}]}],
            }

        def close(self):
            pass

    with patch.object(aria_ai.GeminiProvider, "post_interaction", return_value=FakeResp()):
        msg = client.post(
            f"/api/oracle/conversation/{cid}/message",
            headers=hdrs,
            json={"text": "My email is secret@user.com and balance is $50000. Analyze 4H."},
        )
    assert msg.status_code == 200

    with sqlite3.connect(db_file) as con:
        rows = con.execute("SELECT endpoint, provider, model, failover_used, stale_blocked, status_code FROM ai_audit_log").fetchall()
        raw_dump = json.dumps(con.execute("SELECT * FROM ai_audit_log").fetchall())
    assert any(r[0] == "/api/oracle/conversation/message" and r[1] == "gemini" and r[5] == 200 for r in rows)
    assert "secret@user.com" not in raw_dump
    assert "50000" not in raw_dump


def test_system_prompt_answers_trading_questions_before_stop_rule():
    prompt = aria_ai.SYSTEM_PROMPT
    assert "Answer the trader's ACTUAL question first" in prompt
    assert "catching a falling knife" in prompt
    assert "Stop-loss rule placement" in prompt
    assert "recentLocalReply" in prompt
