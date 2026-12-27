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
