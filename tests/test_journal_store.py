"""Journal store: closed paper trades and notes are kept per user, validated and deduplicated."""
import json
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import journal_store


class Accounts:
    users = {"a": {"id": 1}, "b": {"id": 2}}

    def user_from_request(self, request):
        return self.users.get(request.headers.get("x-test-token", ""))


@pytest.fixture()
def env(monkeypatch, tmp_path):
    db = str(tmp_path / "journal.db")
    monkeypatch.setenv("JOURNAL_DB", db)
    journal_store._writes.clear()
    app = FastAPI()
    journal_store.mount(app, Accounts())
    return SimpleNamespace(db=db, c=TestClient(app))


def fill(i, **kw):
    f = {"id": i, "sym": "frxXAUUSD", "pair": "XAU/USD", "type": "buy", "volume": 0.1, "entry": 3780.5, "exit": 3790.5,
         "pnl": 100.0, "openTime": 1796600000000 + i, "closeTime": 1796603600000 + i, "reason": "Manual", "sl0": 3770.5,
         "tp0": 3805.5, "risk0": 100.0, "decisionId": "dec_1", "final": True, "mx": 3795.0, "mn": 3778.0, "bal0": 10000, "spread0": 0.3, "aria0": 7}
    f.update(kw)
    return f


def H(t="a"):
    return {"x-test-token": t}


def test_signed_out_is_refused(env):
    assert env.c.get("/api/journal/data").status_code == 401
    assert env.c.post("/api/journal/paper", json={"fills": [fill(1)]}).status_code == 401


def test_fills_are_kept_and_deduplicated_per_user(env):
    r = env.c.post("/api/journal/paper", json={"fills": [fill(1), fill(2), fill(1)]}, headers=H())
    assert r.json() == {"stored": 2, "total": 2, "rejected": 0}
    r = env.c.post("/api/journal/paper", json={"fills": [fill(2), fill(3)]}, headers=H())
    assert r.json()["stored"] == 1 and r.json()["total"] == 3
    got = env.c.get("/api/journal/data", headers=H()).json()
    assert [f["id"] for f in got["paper"]] == [1, 2, 3]
    assert got["paper"][0]["mx"] == 3795.0 and got["paper"][0]["aria0"] == 7
    assert env.c.get("/api/journal/data", headers=H("b")).json()["paper"] == []


def test_partial_closes_of_one_position_are_separate_fills(env):
    a, b = fill(5, volume=0.05, pnl=50.0, final=False), fill(5, volume=0.05, pnl=20.0, closeTime=1796609999999)
    assert env.c.post("/api/journal/paper", json={"fills": [a, b]}, headers=H()).json()["stored"] == 2


def test_bad_fills_are_rejected_and_fields_cleaned(env):
    bad = [fill(1, type="hold"), {"id": 2}, fill(3, pnl="NaN"), "x", fill(4, sym="X" * 100, evil="<script>")]
    r = env.c.post("/api/journal/paper", json={"fills": bad}, headers=H()).json()
    assert r["stored"] == 1 and r["rejected"] == 4
    f = env.c.get("/api/journal/data", headers=H()).json()["paper"][0]
    assert "evil" not in f and len(f["sym"]) == 32


def test_quick_execution_tag_is_kept_and_checked(env):
    """Quick Execution trades are tagged so the journal can compare them with guided ones."""
    fills = [fill(1, mode="quick"), fill(2, mode="guided"), fill(3), fill(4, mode="<b>yolo</b>")]
    assert env.c.post("/api/journal/paper", json={"fills": fills}, headers=H()).json()["stored"] == 4
    got = {f["id"]: f.get("mode") for f in env.c.get("/api/journal/data", headers=H()).json()["paper"]}
    assert got == {1: "quick", 2: "guided", 3: None, 4: None}


def test_too_many_fills_in_one_post(env):
    assert env.c.post("/api/journal/paper", json={"fills": [fill(i) for i in range(501)]}, headers=H()).status_code == 400


def test_notes_save_replace_and_delete(env):
    k = "trade:paper|id5@3780.5"
    r = env.c.post("/api/journal/note", json={"k": k, "body": {"tags": ["Asia session", "<bad>"], "note": " ok ", "follow": "Partly", "why": "Fear", "aria": 7}}, headers=H())
    assert r.json()["saved"] == {"tags": ["Asia session"], "note": "ok", "follow": "Partly", "why": "Fear", "aria": 7}
    env.c.post("/api/journal/note", json={"k": "day:2026-12-02", "body": {"text": "Stopped after three losses."}}, headers=H())
    env.c.post("/api/journal/note", json={"k": "rule:2026-12-07", "body": {"rule": "revenge"}}, headers=H())
    notes = env.c.get("/api/journal/data", headers=H()).json()["notes"]
    assert notes["day:2026-12-02"]["text"].startswith("Stopped") and notes["rule:2026-12-07"] == {"rule": "revenge"}
    env.c.post("/api/journal/note", json={"k": k, "body": None}, headers=H())
    assert k not in env.c.get("/api/journal/data", headers=H()).json()["notes"]
    assert env.c.post("/api/journal/note", json={"k": "../etc", "body": {}}, headers=H()).status_code == 400


def test_an_applied_setup_is_kept_with_the_trade(env):
    k = "trade:paper|id6@3780.5"
    save = lambda plan: env.c.post("/api/journal/note", json={"k": k, "body": {"playbookId": "pb1", "plan": plan}}, headers=H()).json()["saved"]
    assert save({"tf": "1m", "cost": 0.04219, "lag": 12.7, "x": "y"}) == {"playbookId": "pb1", "plan": {"tf": "1m", "cost": 0.042, "lag": 12}}
    assert save({"tf": "1m", "cost": -1, "lag": "soon"}) == {"playbookId": "pb1", "plan": {"tf": "1m"}}
    assert save({"tf": "1m", "grade": "strong"}) == {"playbookId": "pb1", "plan": {"tf": "1m", "grade": "strong"}}
    assert save({"tf": "1m", "grade": "A+"}) == {"playbookId": "pb1", "plan": {"tf": "1m"}}
    for bad in ({"tf": "7m"}, {"cost": 0.1}, "1m", ["1m"], {"tf": ["1m"]}, None):
        assert save(bad) == {"playbookId": "pb1"}, bad


def test_writes_are_rate_limited(env):
    codes = [env.c.post("/api/journal/note", json={"k": "day:2026-12-01", "body": {"text": str(i)}}, headers=H()).status_code for i in range(45)]
    assert codes.count(429) == 5


def test_database_uses_wal(env):
    env.c.get("/api/journal/data", headers=H())
    with sqlite3.connect(env.db) as con:
        assert con.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"


def test_export_and_delete_for_account_deletion(env):
    env.c.post("/api/journal/paper", json={"fills": [fill(1)]}, headers=H())
    env.c.post("/api/journal/note", json={"k": "day:2026-12-01", "body": {"text": "x"}}, headers=H())
    out = journal_store.export_user_data(1)
    assert len(out["paper"]) == 1 and out["notes"]["day:2026-12-01"] == {"text": "x"}
    assert journal_store.delete_user_data(1) == 2
    assert env.c.get("/api/journal/data", headers=H()).json() == {"paper": [], "notes": {}, "count": 0}


def test_mentor_cohort_no_stop_alert_looks_at_the_10_most_recent_trades_by_time(env):
    # `fills` (paper) and `imported_fills` (a broker-statement import) are each
    # sorted by close_time within their own query, then concatenated. A student
    # with both has all 10 of *today's* stopped paper trades, plus an older
    # imported statement with no stops at all on any fill.
    with journal_store._db() as db:
        for i in range(10):
            body = fill(i, sl0=3770.5, closeTime=2_000_000_000_000 + i)
            db.execute("INSERT INTO fills(uid, k, close_time, body) VALUES (?,?,?,?)",
                       ("s1", f"k{i}", body["closeTime"], json.dumps(body)))
        for i in range(10):
            body = fill(100 + i, sl0=None, closeTime=1_000_000_000_000 + i)
            db.execute(
                "INSERT INTO imported_fills(uid, acct_slug, acct_label, k, close_time, body) VALUES (?,?,?,?,?,?)",
                ("s1", "mt4", "MT4", f"ik{i}", body["closeTime"], json.dumps(body)))
    with journal_store._db() as db:
        summary = journal_store._compute_cohort_summary(db, "s1")
    # The student's real last 10 closed trades (the paper fills) all carried a
    # stop — concatenating the lists without a time merge let the older,
    # stop-less import dominate the `[-10:]` slice and wrongly fire the alert.
    assert "No-stop trade" not in summary["alerts"]
    assert summary["trades"] == 20
    assert summary["lastTradeAt"] == 2_000_000_000_009
