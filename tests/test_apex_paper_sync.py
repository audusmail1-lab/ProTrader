"""Tests for APEX -> ProTrader Paper Account & Trade Journal two-way sync (/api/apex/paper-sync)."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import apex_bridge  # noqa: E402
import journal_store  # noqa: E402


def _make_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, is_teacher: bool = True) -> TestClient:
    db_file = tmp_path / "journal_test.db"
    monkeypatch.setenv("JOURNAL_DB", str(db_file))
    user = {"id": "owner-1", "email": "owner@protrader.test", "role": "teacher"} if is_teacher else None
    monkeypatch.setattr(apex_bridge, "_current_user", lambda _conn: user)
    monkeypatch.setattr(apex_bridge, "_is_owner", lambda _conn: is_teacher)
    app = FastAPI()
    app.include_router(apex_bridge.router)
    return TestClient(app)


def test_apex_paper_sync_maps_fills_notes_open_positions_and_persists_idempotently(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    sample_payload = {
        "timestamp": 1798350000000,
        "activeAccountId": "paper-primary",
        "activeAccountKind": "paper",
        "executionMode": "AUTOPILOT",
        "startingEquity": 9602.62,
        "balance": 9734.58,
        "equity": 9760.12,
        "floatingPnl": 25.54,
        "todayPnl": 131.96,
        "todayTrades": 2,
        "openPositions": [
            {
                "id": "pos-open-1",
                "symbol": "1HZ100V",
                "direction": "BUY",
                "entryPrice": 2500.5,
                "currentPrice": 2512.8,
                "stopLoss": 2500.5,
                "originalStopLoss": 2475.0,
                "takeProfit1": 2535.0,
                "takeProfit2": 2570.0,
                "lotSize": 0.25,
                "remainingSize": 0.25,
                "riskDollars": 63.75,
                "unrealizedPnl": 25.54,
                "rMultiple": 0.4,
                "trailingActive": True,
                "tp1Hit": False,
                "openedAt": 1798349100,
                "setupName": "BOS + Order Block Continuation (5m Look-Ahead)",
                "ariaScoreAtEntry": 80,
            }
        ],
        "closedTrades": [
            {
                "id": "jrn-1798348000-abc1",
                "timestamp": 1798340000,
                "closedAt": 1798347500,
                "symbol": "1HZ100V",
                "action": "EXECUTED",
                "direction": "SELL",
                "setupName": "BOS + Order Block Continuation",
                "session": "LDN",
                "ariaScore": 80,
                "oracleAgreed": True,
                "entryPrice": 2520.0,
                "exitPrice": 2483.6,
                "stopLoss": 2547.0,
                "takeProfit": 2445.0,
                "lotSize": 0.25,
                "riskDollars": 67.5,
                "pnlDollars": 90.96,
                "rMultiple": 1.35,
                "mae": -0.18,
                "mfe": 1.62,
                "outcome": "WIN",
                "notes": "Dynamic ATR Trailing Stop banked +1.35R ($90.96) at 2483.6.",
                "lessons": ["Post-BE ATR trailing stop captured extended trend profit."],
            },
            {
                "id": "jrn-1798345000-def2",
                "timestamp": 1798335000,
                "closedAt": 1798339000,
                "symbol": "XAU/USD",
                "action": "EXECUTED",
                "direction": "BUY",
                "setupName": "Displacement FVG 50% Retest",
                "session": "NY",
                "ariaScore": 90,
                "oracleAgreed": True,
                "entryPrice": 3600.0,
                "exitPrice": 3604.1,
                "stopLoss": 3592.0,
                "takeProfit": 3622.0,
                "lotSize": 0.1,
                "riskDollars": 80.0,
                "pnlDollars": 41.0,
                "rMultiple": 0.51,
                "mae": -0.12,
                "mfe": 1.05,
                "outcome": "WIN",
                "notes": "TP1 partial banked + runner closed at breakeven stop.",
                "lessons": ["Auto-BE after TP1 protected realized gains."],
            },
        ],
    }

    monkeypatch.setattr(apex_bridge, "_fetch_apex_json", lambda path, timeout=2.5: sample_payload if path == "/api/sync/paper" else None)
    client = _make_client(tmp_path, monkeypatch, is_teacher=True)

    r1 = client.get("/api/apex/paper-sync")
    assert r1.status_code == 200
    body = r1.json()
    assert body["online"] is True
    assert body["balance"] == 9734.58
    assert len(body["openPositions"]) == 1
    assert body["openPositions"][0]["symbol"] == "1HZ100V"
    assert body["openPositions"][0]["trailingActive"] is True

    fills = body["closedFills"]
    assert len(fills) == 2
    assert fills[0]["sym"] == "1HZ100V"
    assert fills[0]["pair"] == "Vol 100 (1s)"
    assert fills[0]["mode"] == "apex"
    assert fills[0]["reason"] == "APEX · Trail SL"
    assert fills[0]["aria0"] == 8
    assert fills[1]["sym"] == "frxXAUUSD"
    assert fills[1]["mode"] == "apex"
    assert fills[1]["reason"] == "APEX · BE"

    # Verify clean_fill and clean_note accept every generated record
    for f in fills:
        cleaned = journal_store.clean_fill(f)
        assert cleaned is not None
        assert cleaned["mode"] == "apex"
    for nk, nb in body["notes"].items():
        assert journal_store.NOTE_KEY.match(nk)
        cleaned_n = journal_store.clean_note(nk, nb)
        assert cleaned_n is not None
        assert "APEX Autonomous" in cleaned_n["tags"]
        assert "PROTrader APEX" in cleaned_n["note"]

    # Call a second time -> SQLite fills & notes remain strictly deduplicated (2 fills, 2 notes)
    r2 = client.get("/api/apex/paper-sync")
    assert r2.status_code == 200
    with journal_store._db() as con:
        fill_cnt = con.execute("SELECT COUNT(*) FROM fills WHERE uid='owner-1'").fetchone()[0]
        note_cnt = con.execute("SELECT COUNT(*) FROM notes WHERE uid='owner-1'").fetchone()[0]
    assert fill_cnt == 2
    assert note_cnt == 2


def test_apex_paper_sync_blocks_non_owner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    client = _make_client(tmp_path, monkeypatch, is_teacher=False)
    res = client.get("/api/apex/paper-sync")
    assert res.status_code == 200
    assert res.json() == {"online": False, "locked": True}


def test_apex_paper_sync_integer_entry_note_key_parity_and_fingerprint_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Integer entry prices (e.g. 3500.0) must match JS String(Number(en)) ('@3500', not '@3500.0'),
    and unchanged 12s polls must hit the in-memory fingerprint cache without re-opening SQLite."""
    apex_bridge._PAPER_SYNC_FINGERPRINTS.clear()
    payload = {
        "activeAccountKind": "paper",
        "executionMode": "AUTOPILOT",
        "balance": 10050.0,
        "equity": 10050.0,
        "openPositions": [],
        "closedTrades": [
            {
                "id": "jrn-int-entry-1",
                "timestamp": 1798340000,
                "closedAt": 1798341000,
                "symbol": "XAU/USD",
                "direction": "BUY",
                "entryPrice": 3500.0,
                "exitPrice": 3510.5,
                "stopLoss": 3490.0,
                "takeProfit": 3530.0,
                "lotSize": 0.1,
                "pnlDollars": 50.0,
                "rMultiple": 0.5,
                "outcome": "WIN",
            }
        ],
    }
    monkeypatch.setattr(
        apex_bridge,
        "_fetch_apex_json",
        lambda path, timeout=2.5: payload if path == "/api/sync/paper" else None,
    )
    client = _make_client(tmp_path, monkeypatch, is_teacher=True)

    r1 = client.get("/api/apex/paper-sync")
    assert r1.status_code == 200
    notes = r1.json()["notes"]
    assert "trade:paper|idapex-jrn-int-entry-1@3500" in notes
    assert "trade:paper|idapex-jrn-int-entry-1@3500.0" not in notes

    # Second identical poll should skip _jstore._db() via in-memory fingerprint cache
    db_calls = 0
    orig_db = journal_store._db

    def _counting_db():
        nonlocal db_calls
        db_calls += 1
        return orig_db()

    monkeypatch.setattr(journal_store, "_db", _counting_db)
    r2 = client.get("/api/apex/paper-sync")
    assert r2.status_code == 200
    assert db_calls == 0


def test_ctrader_internal_order_rejects_missing_or_non_positive_sl(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Iron Stop Law: POST /api/apex/ctrader/internal/order must reject HTTP 400 unless sl > 0 is finite."""
    client = _make_client(tmp_path, monkeypatch, is_teacher=True)
    monkeypatch.setattr(apex_bridge, "APEX_INTERNAL_TOKEN", "test-internal-token-123")
    monkeypatch.setattr(
        apex_bridge,
        "_CTRADER_GRANT",
        {
            "uid": "owner-1",
            "ctraderAccountId": "ct-1",
            "live": False,
            "maxLots": 1.0,
        },
    )

    forwarded: list[dict] = []

    async def _fake_call(endpoint, method="POST", payload=None, query=None, timeout=20.0):
        forwarded.append(payload or {})
        return 200, {"ok": True, "filled": True}

    monkeypatch.setattr(apex_bridge, "_call_owner_ctrader", _fake_call)
    headers = {"X-Apex-Internal-Token": "test-internal-token-123"}

    # Missing, null, zero, negative, non-numeric, boolean, NaN/Inf SL must all be rejected with 400
    for bad_body in [
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False},
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": None},
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": 0},
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": -10},
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": "abc"},
        {"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": True},
    ]:
        resp = client.post("/api/apex/ctrader/internal/order", json=bad_body, headers=headers)
        assert resp.status_code == 400, f"Expected 400 for {bad_body}, got {resp.status_code}"
        assert "Iron Stop Law" in resp.json().get("error", "")

    assert forwarded == []

    # Valid positive finite SL succeeds and forwards cleanly
    ok_resp = client.post(
        "/api/apex/ctrader/internal/order",
        json={"symbol": "XAU/USD", "side": "buy", "lots": 0.1, "live": False, "sl": 3490.5, "tp": 3530.0},
        headers=headers,
    )
    assert ok_resp.status_code == 200
    assert len(forwarded) == 1
    assert forwarded[0]["sl"] == 3490.5


def test_apex_paper_sync_balance_push_and_v200_symbols(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """POST /api/apex/paper-sync/balance enforces owner auth, validates balance, forwards passiveOnly,
    and /api/apex/paper-sync maps XAG/USD, ETH/USD, US500 with 1D tf for Quant Core trades."""
    # Non-owner blocked with 401
    non_owner = _make_client(tmp_path, monkeypatch, is_teacher=False)
    res_unauth = non_owner.post("/api/apex/paper-sync/balance", json={"balance": 9500.0})
    assert res_unauth.status_code == 401

    # Owner validation & forwarding
    owner = _make_client(tmp_path, monkeypatch, is_teacher=True)
    for bad in [{}, {"balance": 0}, {"balance": -100}, {"balance": "abc"}, {"balance": True}]:
        bad_res = owner.post("/api/apex/paper-sync/balance", json=bad)
        assert bad_res.status_code == 400, f"Expected 400 for {bad}, got {bad_res.status_code}"

    captured: list[tuple[str, str, dict]] = []

    def _fake_proxy(url, method="GET", body=None, content_type=None, cookie=None, timeout=10.0):
        parsed = json.loads(body.decode("utf-8")) if body else {}
        captured.append((url, method, parsed))
        return 200, json.dumps({"accounts": [{"id": "paper-primary", "balance": 9500.0}]}).encode("utf-8"), "application/json"

    monkeypatch.setattr(apex_bridge, "_proxy_http_sync", _fake_proxy)
    ok_res = owner.post(
        "/api/apex/paper-sync/balance",
        json={"balance": 9500.0, "syncedApexIds": ["apex-abc1", "apex-def2"]},
    )
    assert ok_res.status_code == 200
    assert ok_res.json() == {"ok": True, "balance": 9500.0}
    assert len(captured) == 1
    assert captured[0][0].endswith("/api/accounts/sync-from-protrader")
    assert captured[0][1] == "POST"
    assert captured[0][2]["kind"] == "paper"
    assert captured[0][2]["balance"] == 9500.0
    assert captured[0][2]["passiveOnly"] is True
    assert captured[0][2]["syncedApexIds"] == ["apex-abc1", "apex-def2"]

    # Verify v200 symbols map cleanly in /api/apex/paper-sync with tf=1D for Quant Core setups
    v200_payload = {
        "activeAccountKind": "paper",
        "executionMode": "AUTOPILOT",
        "balance": 9500.0,
        "equity": 9500.0,
        "openPositions": [
            {
                "id": "pos-us500-1",
                "symbol": "US500",
                "direction": "BUY",
                "entryPrice": 6000.0,
                "stopLoss": 5900.0,
                "takeProfit2": 6300.0,
                "lotSize": 0.5,
                "setupName": "APEX Quant Core · Daily IBS<0.25 Pullback",
            }
        ],
        "closedTrades": [
            {
                "id": "jrn-xag-1",
                "timestamp": 1798400000,
                "closedAt": 1798486400,
                "symbol": "XAG/USD",
                "direction": "BUY",
                "setupName": "APEX Quant Core · Daily IBS<0.25 Pullback",
                "entryPrice": 30.0,
                "exitPrice": 31.0,
                "pnlDollars": 100.0,
                "rMultiple": 1.0,
                "outcome": "WIN",
            },
            {
                "id": "jrn-eth-1",
                "timestamp": 1798400000,
                "closedAt": 1798486400,
                "symbol": "ETH/USD",
                "direction": "BUY",
                "setupName": "APEX Quant Core · Daily CTA 20/10 Trend",
                "entryPrice": 3500.0,
                "exitPrice": 3650.0,
                "pnlDollars": 150.0,
                "rMultiple": 1.5,
                "outcome": "WIN",
            },
        ],
    }
    monkeypatch.setattr(
        apex_bridge,
        "_fetch_apex_json",
        lambda path, timeout=2.5: v200_payload if path == "/api/sync/paper" else None,
    )
    v_res = owner.get("/api/apex/paper-sync")
    assert v_res.status_code == 200
    v_body = v_res.json()
    assert v_body["openPositions"][0]["symbol"] == "OTC_SPC"
    assert v_body["openPositions"][0]["tf"] == "1D"
    by_sym = {f["sym"]: f for f in v_body["closedFills"]}
    assert "frxXAGUSD" in by_sym and by_sym["frxXAGUSD"]["tf"] == "1D"
    assert "cryETHUSD" in by_sym and by_sym["cryETHUSD"]["tf"] == "1D"
