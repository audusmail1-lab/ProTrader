"""Unit and API tests for decision_dna.py (Tasks 3.2-3.9 & 1.3 backend)."""
from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import decision_dna


class MockAccounts:
    """Minimal accounts_mod stub supporting multi-user sessions and emotional consent."""

    def __init__(self):
        self.users = {
            "tok_alice": {"id": 101, "name": "Alice", "email": "alice@example.com", "role": "student"},
            "tok_bob": {"id": 202, "name": "Bob", "email": "bob@example.com", "role": "student"},
        }
        self.consent: dict[int, bool] = {101: False, 202: True}

    def user_from_request(self, request):
        tok = request.cookies.get("pt_session") or request.headers.get("x-test-token", "")
        return self.users.get(tok)

    def has_emotional_consent(self, user_id: int) -> bool:
        return bool(self.consent.get(user_id, False))


@pytest.fixture()
def dna_env(monkeypatch, tmp_path):
    db_file = str(tmp_path / "decision_dna_test.db")
    monkeypatch.setenv("DECISION_DNA_DB", db_file)
    accts = MockAccounts()
    app = FastAPI()
    decision_dna.mount(app, accounts_mod=accts)
    client = TestClient(app)
    return SimpleNamespace(db=db_file, accts=accts, app=app, client=client)


def _h(tok="tok_alice"):
    return {"x-test-token": tok}


def test_sqlite_wal_mode_and_schema_version(dna_env):
    with sqlite3.connect(dna_env.db) as con:
        mode = con.execute("PRAGMA journal_mode").fetchone()[0].lower()
        ver = con.execute("SELECT value FROM schema_meta WHERE key='schema_version'").fetchone()[0]
    assert mode == "wal"
    assert ver == "1"


def test_auth_csrf_user_isolation_and_mode_validation(dna_env):
    c = dna_env.client
    # Unauthenticated rejected
    assert c.get("/api/decisions").status_code == 401
    assert c.post("/api/decisions", json={"account_mode": "paper", "symbol": "frxEURUSD"}).status_code == 401

    # Cross-origin rejected
    r_csrf = c.post(
        "/api/decisions",
        json={"account_mode": "paper", "symbol": "frxEURUSD"},
        headers={**_h("tok_alice"), "origin": "https://evil.example", "host": "testserver"},
    )
    assert r_csrf.status_code == 403
    r_sfs = c.post(
        "/api/decisions",
        json={"account_mode": "paper", "symbol": "frxEURUSD"},
        headers={**_h("tok_alice"), "sec-fetch-site": "cross-site"},
    )
    assert r_sfs.status_code == 403

    # Invalid account_mode rejected
    assert c.post("/api/decisions", json={"account_mode": "sandbox", "symbol": "frxEURUSD"}, headers=_h()).status_code == 400

    # Alice creates a paper decision; Bob cannot see, append events to, or review it
    created = c.post(
        "/api/decisions",
        json={
            "account_mode": "paper",
            "symbol": "frxEURUSD",
            "timeframe": "15m",
            "side": "buy",
            "pre_trade": {"reason": "BOS pullback", "sl": 1.0800, "risk_pct": 1.0},
            "trade_snapshot": {
                "entry": 1.0850,
                "sl0": 1.0800,
                "tp0": 1.0950,
                "tf": "15m",
                "bars": [[1700000000 + i * 900, 1.08, 1.09, 1.07, 1.085] for i in range(300)],
            },
        },
        headers=_h("tok_alice"),
    )
    assert created.status_code == 200
    dec_id = created.json()["id"]
    # Compact bars capped strictly at 250
    assert len(created.json()["decision"]["trade_snapshot"]["bars"]) == 250

    assert c.get(f"/api/decisions/{dec_id}", headers=_h("tok_bob")).status_code == 404
    assert c.post(f"/api/decisions/{dec_id}/events", json={"event_type": "fill"}, headers=_h("tok_bob")).status_code == 404
    assert c.post(f"/api/decisions/{dec_id}/review", json={"reflection": "hi"}, headers=_h("tok_bob")).status_code == 404
    assert c.get("/api/decisions", headers=_h("tok_bob")).json()["count"] == 0


def test_emotion_field_stripped_without_consent_and_stored_with_consent(dna_env):
    c = dna_env.client
    # Alice has consent=False -> server strips emotion even if client sends consentGranted=True
    r_alice = c.post(
        "/api/decisions",
        json={
            "account_mode": "paper",
            "symbol": "frxEURUSD",
            "side": "buy",
            "consentGranted": True,
            "pre_trade": {"reason": "Trend", "emotion": "Anxious", "emotional_state": "FOMO", "sl": 1.08},
        },
        headers=_h("tok_alice"),
    )
    assert r_alice.status_code == 200
    assert r_alice.json()["emotion_stored"] is False
    assert "emotion" not in r_alice.json()["decision"]["pre_trade"]
    assert "emotional_state" not in r_alice.json()["decision"]["pre_trade"]

    # Bob has consent=True -> emotion is retained
    r_bob = c.post(
        "/api/decisions",
        json={
            "account_mode": "paper",
            "symbol": "frxEURUSD",
            "side": "buy",
            "pre_trade": {"reason": "Trend", "emotion": "Calm", "sl": 1.08},
        },
        headers=_h("tok_bob"),
    )
    assert r_bob.status_code == 200
    assert r_bob.json()["emotion_stored"] is True
    assert r_bob.json()["decision"]["pre_trade"]["emotion"] == "Calm"


def test_all_nine_deterministic_detectors():
    now = 1_750_000_000.0
    base_rec = {
        "id": "dec_1",
        "account_mode": "paper",
        "symbol": "frxEURUSD",
        "side": "buy",
        "status": "closed",
        "created_at": now,
        "pre_trade": {"reason": "Break of structure", "sl": 1.0800, "risk_pct": 1.0, "bias": "bullish"},
        "trade_snapshot": {"entry": 1.0850, "sl0": 1.0800, "tp0": 1.0950, "fromApp": True},
        "oracle_snapshot": {"bias": "bullish", "alignment": "aligned"},
    }

    # 1. stop_widened
    d_sw = decision_dna.detect_stop_widened(base_rec, [{"event_type": "sl_modified", "payload": {"old_sl": 1.0800, "new_sl": 1.0750}}])
    assert d_sw["triggered"] is True and d_sw["serious"] is True
    d_sw_tight = decision_dna.detect_stop_widened(base_rec, [{"event_type": "sl_modified", "payload": {"old_sl": 1.0800, "new_sl": 1.0840}}])
    assert d_sw_tight["triggered"] is False

    # 2. early_exit
    d_ee = decision_dna.detect_early_exit(
        {**base_rec, "trade_snapshot": {**base_rec["trade_snapshot"], "exit": 1.0865, "close_reason": "manual"}},
        [],
    )
    assert d_ee["triggered"] is True
    d_tp = decision_dna.detect_early_exit(
        {**base_rec, "trade_snapshot": {**base_rec["trade_snapshot"], "exit": 1.0950, "close_reason": "tp"}},
        [],
    )
    assert d_tp["triggered"] is False

    # 3. unplanned_add
    assert decision_dna.detect_unplanned_add(base_rec, [{"event_type": "scale_in", "payload": {}}])["triggered"] is True
    assert decision_dna.detect_unplanned_add(
        {**base_rec, "pre_trade": {**base_rec["pre_trade"], "scale_in_planned": True}},
        [{"event_type": "scale_in", "payload": {"planned": True}}],
    )["triggered"] is False

    # 4. exposure_over_cap
    assert decision_dna.detect_exposure_over_cap(
        {**base_rec, "pre_trade": {**base_rec["pre_trade"], "risk_pct": 1.75}}, []
    )["triggered"] is True
    assert decision_dna.detect_exposure_over_cap(base_rec, [])["triggered"] is False

    # 5. repeated_entries
    priors_rep = [
        {"id": "p1", "account_mode": "paper", "symbol": "frxEURUSD", "status": "closed", "created_at": now - 600},
        {"id": "p2", "account_mode": "paper", "symbol": "frxEURUSD", "status": "closed", "created_at": now - 1200},
    ]
    assert decision_dna.detect_repeated_entries(base_rec, [], priors_rep)["triggered"] is True
    assert decision_dna.detect_repeated_entries(base_rec, [], priors_rep[:1])["triggered"] is False

    # 6. revenge_pattern (within 15m of loss at >= size)
    prior_loss = [{
        "id": "loss1", "account_mode": "paper", "symbol": "frxXAUUSD", "status": "closed",
        "created_at": now - 1000, "closed_at": now - 300, "pnl": -100.0, "r_multiple": -1.0,
        "pre_trade": {"risk_pct": 1.0}, "trade_snapshot": {"risk_pct": 1.0},
    }]
    assert decision_dna.detect_revenge_pattern(base_rec, [], prior_loss)["triggered"] is True
    # Smaller size is NOT revenge
    smaller_rec = {**base_rec, "pre_trade": {**base_rec["pre_trade"], "risk_pct": 0.5}}
    assert decision_dna.detect_revenge_pattern(smaller_rec, [], prior_loss)["triggered"] is False
    # After > 15m (e.g. 20m) is NOT revenge
    old_loss = [{**prior_loss[0], "closed_at": now - 1200}]
    assert decision_dna.detect_revenge_pattern(base_rec, [], old_loss)["triggered"] is False

    # 7. bias_abandonment
    ba_rec = {**base_rec, "side": "sell"}
    assert decision_dna.detect_bias_abandonment(ba_rec, [])["triggered"] is True
    assert decision_dna.detect_bias_abandonment(base_rec, [])["triggered"] is False

    # 8. plan_deviation
    pd_rec = {**base_rec, "pre_trade": {"sl": 1.0800}}  # missing reason/thesis
    assert decision_dna.detect_plan_deviation(pd_rec, [])["triggered"] is True
    assert decision_dna.detect_plan_deviation(base_rec, [])["triggered"] is False

    # 9. unplanned_external_entry
    ext_rec = {**base_rec, "trade_snapshot": {**base_rec["trade_snapshot"], "fromApp": False}}
    assert decision_dna.detect_unplanned_external_entry(ext_rec, [])["triggered"] is True
    assert decision_dna.detect_unplanned_external_entry(base_rec, [])["triggered"] is False


def test_scoring_separates_process_from_pnl_and_caps_serious_violations():
    now = 1_750_000_000.0
    # Disciplined loss: clean rules, solid reflection, negative P/L -> HIGH process score
    clean_loss = {
        "id": "dec_clean_loss", "account_mode": "paper", "symbol": "frxEURUSD",
        "side": "buy", "status": "closed", "created_at": now,
        "pre_trade": {"reason": "HTF pullback", "invalidation": "Close below 1.0800", "sl": 1.0800, "risk_pct": 1.0, "bias": "bullish"},
        "trade_snapshot": {"entry": 1.0850, "sl0": 1.0800, "tp0": 1.0950, "exit": 1.0800, "close_reason": "sl", "pnl": -100.0, "r_multiple": -1.0, "fromApp": True},
        "oracle_snapshot": {"bias": "bullish", "alignment": "aligned"},
    }
    s_loss = decision_dna.score_decision(
        clean_loss, [],
        review_input={"pnl": -100.0, "r_multiple": -1.0, "reflection": "Followed my plan cleanly; stopped out at structural invalidation without moving my stop."},
    )
    assert s_loss["rubric_version"] == "v0.1"
    assert s_loss["serious_violations"] == []
    assert s_loss["process_score"] >= 95.0
    assert s_loss["pnl"] == -100.0

    # Profitable rule-breaker: huge win (+$500), widened stop + over-risked, glowing reflection -> LOW capped score
    lucky_win = {
        **clean_loss,
        "id": "dec_lucky_win",
        "pre_trade": {**clean_loss["pre_trade"], "risk_pct": 2.5},
        "trade_snapshot": {**clean_loss["trade_snapshot"], "exit": 1.1050, "pnl": 500.0, "r_multiple": 4.0},
    }
    s_win = decision_dna.score_decision(
        lucky_win,
        [{"event_type": "sl_modified", "payload": {"widened": True}}],
        review_input={"pnl": 500.0, "r_multiple": 4.0, "reflection": "A very thorough and detailed reflection on why widening my stop happened to make money this time around."},
    )
    assert "stop_widened" in s_win["serious_violations"]
    assert "exposure_over_cap" in s_win["serious_violations"]
    assert s_win["process_score"] <= 30.0
    assert s_win["process_score"] < s_loss["process_score"]


def test_dna_insufficient_data_mode_isolation_trends_and_interventions(dna_env):
    c = dna_env.client
    base_ts = time.time() - 86400 * 5

    # Create 22 closed reviewed REPLAY trades — must NOT pollute PAPER mode!
    for i in range(22):
        r = c.post(
            "/api/decisions",
            json={
                "account_mode": "replay", "symbol": "R_50", "side": "buy", "status": "closed",
                "created_at": base_ts + i * 1800,
                "pre_trade": {"reason": "Replay drill", "sl": 100.0, "risk_pct": 1.0},
                "trade_snapshot": {"entry": 102.0, "sl0": 100.0, "tp0": 106.0, "exit": 106.0, "pnl": 40.0, "fromApp": True},
            },
            headers=_h(),
        )
        dec_id = r.json()["id"]
        c.post(f"/api/decisions/{dec_id}/review", json={"pnl": 40.0, "reflection": "Clean replay drill execution."}, headers=_h())

    dna_replay = c.get("/api/decisions/dna?mode=replay", headers=_h()).json()
    dna_paper = c.get("/api/decisions/dna?mode=paper", headers=_h()).json()
    assert dna_replay["sample_size"] == 22
    assert dna_replay["insufficient_data"] is False
    assert dna_replay["trends"]["20"]["available"] is True
    assert dna_replay["trends"]["50"]["available"] is False
    # Paper mode is strictly isolated!
    assert dna_paper["sample_size"] == 0
    assert dna_paper["insufficient_data"] is True
    assert dna_paper["remaining_for_profile"] == 20

    # Add 19 paper trades (still < 20 -> insufficient_data=True), including a stop widening -> triggers excessive_risk intervention
    for i in range(19):
        r = c.post(
            "/api/decisions",
            json={
                "account_mode": "paper", "symbol": "frxEURUSD", "side": "buy", "status": "closed",
                "created_at": base_ts + i * 3600,
                "pre_trade": {"reason": "Structure", "sl": 1.08, "risk_pct": 1.0},
                "trade_snapshot": {"entry": 1.085, "sl0": 1.08, "tp0": 1.095, "exit": 1.095, "fromApp": True},
            },
            headers=_h(),
        )
        did = r.json()["id"]
        if i == 18:
            c.post(f"/api/decisions/{did}/events", json={"event_type": "sl_modified", "payload": {"widened": True}}, headers=_h())
        c.post(f"/api/decisions/{did}/review", json={"pnl": 10.0, "reflection": "Reviewed trade"}, headers=_h())

    dna_19 = c.get("/api/decisions/dna?mode=paper", headers=_h()).json()
    assert dna_19["sample_size"] == 19
    assert dna_19["insufficient_data"] is True
    assert dna_19["remaining_for_profile"] == 1
    risk_iv = next(iv for iv in dna_19["interventions"] if iv["key"] == "excessive_risk")
    assert risk_iv["active"] is True
    assert risk_iv["blocks_orders"] is False
    assert risk_iv["advisory_only"] is True

    # Toggle excessive_risk off per-user
    tog = c.post("/api/decisions/interventions", json={"flag_key": "excessive_risk", "enabled": False}, headers=_h())
    assert tog.status_code == 200
    assert tog.json()["flags"]["excessive_risk"] is False
    dna_after = c.get("/api/decisions/dna?mode=paper", headers=_h()).json()
    risk_iv_off = next(iv for iv in dna_after["interventions"] if iv["key"] == "excessive_risk")
    assert risk_iv_off["enabled"] is False
    assert risk_iv_off["active"] is False

    # 20th paper trade unlocks DNA profile
    r20 = c.post(
        "/api/decisions",
        json={
            "account_mode": "paper", "symbol": "frxEURUSD", "side": "buy", "status": "closed",
            "created_at": base_ts + 25 * 3600,
            "pre_trade": {"reason": "Structure", "sl": 1.08, "risk_pct": 1.0},
            "trade_snapshot": {"entry": 1.085, "sl0": 1.08, "tp0": 1.095, "exit": 1.095, "fromApp": True},
        },
        headers=_h(),
    )
    c.post(f"/api/decisions/{r20.json()['id']}/review", json={"pnl": 20.0, "reflection": "Disciplined trade 20"}, headers=_h())
    dna_20 = c.get("/api/decisions/dna?mode=paper", headers=_h()).json()
    assert dna_20["sample_size"] == 20
    assert dna_20["insufficient_data"] is False


def test_shared_contract_record_event_sync_export_and_delete(dna_env, monkeypatch):
    c = dna_env.client
    r = c.post(
        "/api/decisions",
        json={"account_mode": "demo", "symbol": "frxXAUUSD", "side": "buy", "pre_trade": {"reason": "Zone", "sl": 2500}},
        headers=_h("tok_alice"),
    )
    dec_id = r.json()["id"]

    # Sync event from broker updates record cleanly
    ev_id = decision_dna.record_event_sync(101, decision_id=dec_id, account_mode="demo", event_type="order_filled", payload={"price": 2510}, symbol="frxXAUUSD", side="buy")
    assert isinstance(ev_id, int)
    detail = c.get(f"/api/decisions/{dec_id}", headers=_h("tok_alice")).json()
    assert detail["decision"]["status"] == "open"
    assert len(detail["events"]) == 1

    # Export returns Alice's records & events
    exp = decision_dna.export_user_data(101)
    assert exp["schema_version"] == 1
    assert len(exp["decisions"]) == 1
    assert len(exp["events"]) == 1

    # Delete removes Alice's data without touching Bob
    c.post(
        "/api/decisions",
        json={"account_mode": "demo", "symbol": "frxEURUSD", "side": "sell", "pre_trade": {"reason": "Bob", "sl": 1.1}},
        headers=_h("tok_bob"),
    )
    deleted = decision_dna.delete_user_data(101)
    assert deleted >= 2
    assert decision_dna.export_user_data(101)["decisions"] == []
    assert len(decision_dna.export_user_data(202)["decisions"]) == 1

    # record_event_sync NEVER throws even when DB path is broken. The folder sits
    # under an ordinary file, so it cannot be created even when tests run as root
    # (a cloud container is root and would create "/nonexistent_..." happily).
    blocker = os.path.join(os.path.dirname(dna_env.db), "not_a_folder")
    open(blocker, "w").close()
    monkeypatch.setenv("DECISION_DNA_DB", os.path.join(blocker, "nope", "db.sqlite"))
    assert decision_dna.record_event_sync(101, event_type="order_attempt") is None


def test_per_account_broker_id_and_all_mode_filter(dna_env):
    c = dna_env.client
    d_paper = c.post(
        "/api/decisions",
        json={"account_mode": "paper", "symbol": "frxEURUSD", "side": "buy", "pre_trade": {"reason": "Trend", "sl": 1.09}},
        headers=_h("tok_alice"),
    ).json()["id"]
    d_10k = c.post(
        "/api/decisions",
        json={"account_mode": "demo", "broker_account_id": "ctr-10k", "symbol": "frxXAUUSD", "side": "buy", "pre_trade": {"reason": "Zone", "sl": 2600}},
        headers=_h("tok_alice"),
    ).json()["id"]
    d_50k = c.post(
        "/api/decisions",
        json={"account_mode": "demo", "broker_account_id": "ctr-50k", "symbol": "frxGBPUSD", "side": "sell", "pre_trade": {"reason": "Sweep", "sl": 1.28}},
        headers=_h("tok_alice"),
    ).json()["id"]

    for did, pnl in ((d_paper, 10.0), (d_10k, 100.0), (d_50k, -50.0)):
        r_rev = c.post(f"/api/decisions/{did}/review", json={"pnl": pnl, "reflection": "Followed setup rules"}, headers=_h("tok_alice"))
        assert r_rev.status_code == 200

    res_10k = c.get("/api/decisions?mode=demo&broker_account_id=ctr-10k", headers=_h("tok_alice")).json()
    assert [x["id"] for x in res_10k["decisions"]] == [d_10k]
    assert res_10k["decisions"][0]["broker_account_id"] == "ctr-10k"

    res_all = c.get("/api/decisions?mode=all", headers=_h("tok_alice")).json()
    assert {x["id"] for x in res_all["decisions"]} == {d_paper, d_10k, d_50k}

    dna_10k = c.get("/api/decisions/dna?mode=demo&broker_account_id=ctr-10k", headers=_h("tok_alice")).json()
    assert dna_10k["sample_size"] == 1
    assert dna_10k["broker_account_id"] == "ctr-10k"

    dna_all = c.get("/api/decisions/dna?mode=all", headers=_h("tok_alice")).json()
    assert dna_all["account_mode"] == "all"
    assert dna_all["sample_size"] == 3
