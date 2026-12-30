"""Stand Aside: the verdict on a decision not to trade, and the locked record behind it."""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pytest

import decision_dna
import stand_aside
from test_decision_dna import _h, dna_env  # noqa: F401  (the same two test users)

FIX = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "stand_aside_cases.json"), encoding="utf-8"))
URL = "/api/decisions/stand-aside"


def aria(side, passes):
    return {"known": True, "state": "scored", "dir": side,
            "gates": [{"name": n, "pass": {"1": True, "0": False, "?": None}[p]} for n, p in zip(FIX["gates"], passes)]}


def body_of(case):
    ev = dict(case.get("evidence") or {})
    if "aria" in case:
        ev["aria"] = aria(*case["aria"])
    return {**case["body"], "evidence": ev}


def ask(key="key-00000001", passes="1100110000", **kw):
    return {"account_mode": "paper", "symbol": "frxEURUSD", "timeframe": "1h", "client_key": key,
            "reason": "setup", "side": "buy", "evidence": {"aria": aria("buy", passes)}, **kw}


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["name"])
def test_verdicts(case):
    if "error" in case:
        with pytest.raises(ValueError, match=case["error"]):
            stand_aside.prepare(body_of(case), bool(case.get("consent")))
        return
    rec = stand_aside.prepare(body_of(case), bool(case.get("consent")))
    assert rec["verdict"]["code"] == case["code"]
    assert rec["verdict"]["label"] == stand_aside.LABELS[case["code"]]
    for k in ("because", "also"):
        if k in case:
            assert rec["verdict"][k] == case[k]
    for k in ("reason", "note", "emotion", "reconsider"):
        if k in case:
            assert rec[k] == case[k]


def test_outcome_blind_what_price_did_next_changes_nothing():
    """Every way of sneaking a result in is dropped, so the verdict cannot move with it."""
    plain = stand_aside.prepare(ask(), False)
    for won in (250.0, -250.0):
        b = ask(pnl=won, r_multiple=won / 100, outcome="win", exit=1.2, later_price=1.5)
        b["evidence"] = {**b["evidence"], "pnl": won, "later": {"price": 1.5}, "after": won}
        b["evidence"]["aria"] = {**b["evidence"]["aria"], "result": won, "score": 10}
        assert stand_aside.prepare(b, False) == plain
    assert "250" not in json.dumps(plain)


def test_saved_once_locked_and_never_scored(dna_env):  # noqa: F811
    c = dna_env.client
    before = time.time()
    r = c.post(URL, json=ask(created_at=before - 3 * 86400, note="Below the zone", reconsider="A close above 1.10"), headers=_h())
    assert r.status_code == 200
    sa = r.json()["stand_aside"]
    assert not r.json()["duplicate"]
    assert before - 1 <= sa["created_at"] <= time.time() + 1          # the server's clock: no backdating
    assert (sa["verdict"]["code"], sa["note"], sa["reconsider"]) == ("supported", "Below the zone", "A close above 1.10")
    assert sa["account_mode"] == "paper" and sa["side"] == "buy"

    url = f"/api/decisions/{sa['id']}"
    assert c.post(url + "/review", json={"pnl": 250, "r_multiple": 2.5, "status": "closed", "reflection": "It ran"}, headers=_h()).status_code == 409
    assert c.post(url + "/events", json={"event_type": "position_closed", "payload": {"pnl": 250}}, headers=_h()).status_code == 409
    decision_dna.record_event_sync(101, sa["id"], "paper", "position_closed", {"pnl": 250})
    decision_dna.record_event_sync(101, sa["id"], "paper", "order_filled", {})
    got = c.get(url, headers=_h()).json()
    assert got["decision"]["status"] == "wait" and got["decision"]["closed_at"] is None and got["review"] is None
    assert got["decision"]["trade_snapshot"] == {}
    assert c.get(URL, headers=_h()).json()["stand_asides"] == [sa]


def test_a_later_note_stays_apart_from_the_record(dna_env):  # noqa: F811
    c = dna_env.client
    sa = c.post(URL, json=ask(), headers=_h()).json()["stand_aside"]
    url = f"/api/decisions/{sa['id']}/events"
    assert c.post(url, json={"event_type": "later_note", "payload": {"text": "  "}}, headers=_h()).status_code == 409
    r = c.post(url, json={"event_type": "later_note", "ts": 1000, "payload": {"text": "It broke  higher", "pnl": 9}}, headers=_h())
    assert r.status_code == 200 and r.json()["event"]["payload"] == {"text": "It broke higher"}
    now = c.get(URL, headers=_h()).json()["stand_asides"][0]
    assert [x["text"] for x in now["later"]] == ["It broke higher"] and now["later"][0]["ts"] > time.time() - 60
    assert {**now, "later": []} == sa                                  # the record itself has not moved


def test_double_click_and_retry_give_one_record(dna_env):  # noqa: F811
    c = dna_env.client
    a = c.post(URL, json=ask(), headers=_h()).json()
    b = c.post(URL, json=ask(reason="risk", note="changed my mind"), headers=_h()).json()
    assert b["duplicate"] and b["stand_aside"] == a["stand_aside"]
    assert not c.post(URL, json=ask("key-00000002"), headers=_h()).json()["duplicate"]
    assert not c.post(URL, json=ask(), headers=_h("tok_bob")).json()["duplicate"]   # another person's key is their own
    assert c.get(URL, headers=_h()).json()["count"] == 2


def test_paper_only_signed_in_only_same_origin_and_a_real_request(dna_env):  # noqa: F811
    c = dna_env.client
    for mode in ("live", "demo", "replay", "sandbox"):
        assert c.post(URL, json=ask(account_mode=mode), headers=_h()).status_code == 400
    assert c.post(URL, json=ask()).status_code == 401 and c.get(URL).status_code == 401
    assert c.post(URL, json=ask(), headers={**_h(), "origin": "https://evil.example", "host": "testserver"}).status_code == 403
    for bad in ({"symbol": ""}, {"client_key": ""}, {"client_key": "short"}, {"client_key": "a b c d e f g"}, {"reason": None}, {"reason": "other"}):
        assert c.post(URL, json=ask(**bad), headers=_h()).status_code == 400, bad
    assert c.post(URL, json=[1], headers=_h()).status_code == 400
    assert c.get(URL, headers=_h()).json()["count"] == 0


def test_feelings_are_kept_only_with_consent(dna_env):  # noqa: F811
    c = dna_env.client
    said = {"reason": "state", "emotion": "Frustrated", "note": "angry after a loss", "emotional_consent": True}
    c.post(URL, json=ask(**said), headers=_h("tok_alice"))             # Alice has not agreed, whatever the browser says
    c.post(URL, json=ask(**said), headers=_h("tok_bob"))
    a = c.get(URL, headers=_h("tok_alice")).json()["stand_asides"][0]
    b = c.get(URL, headers=_h("tok_bob")).json()["stand_asides"][0]
    assert (a["reason"], a["note"], a["emotion"]) == ("personal", "", "")
    assert (b["reason"], b["note"], b["emotion"]) == ("state", "angry after a loss", "Frustrated")
    with sqlite3.connect(dna_env.db) as con:
        assert "angry" not in str(con.execute("SELECT * FROM decision_records WHERE user_id=101").fetchall())
    r = c.post(f"/api/decisions/{a['id']}/events", json={"event_type": "later_note", "payload": {"text": "still angry"}}, headers=_h("tok_alice"))
    assert r.status_code == 409


def test_private_to_its_owner_and_covered_by_export_and_delete(dna_env):  # noqa: F811
    c = dna_env.client
    sa = c.post(URL, json=ask(), headers=_h("tok_alice")).json()["stand_aside"]
    assert c.get(URL, headers=_h("tok_bob")).json()["count"] == 0
    assert c.get(f"/api/decisions/{sa['id']}", headers=_h("tok_bob")).status_code == 404
    assert c.post(f"/api/decisions/{sa['id']}/events", json={"event_type": "later_note", "payload": {"text": "x"}}, headers=_h("tok_bob")).status_code == 404
    out = decision_dna.export_user_data(101)["decisions"]
    assert out[0]["stand_aside"]["verdict"]["code"] == "supported"
    decision_dna.delete_user_data(101)
    assert c.get(URL, headers=_h("tok_alice")).json()["count"] == 0


def test_standing_aside_changes_no_trade_score_and_hides_no_trade(dna_env):  # noqa: F811
    """Two people make the same two trades; one of them also stands aside sixty times in between."""
    c = dna_env.client

    def trade(tok, pnl, risk):
        d = c.post("/api/decisions", json={"account_mode": "paper", "symbol": "frxEURUSD", "side": "buy",
                                           "pre_trade": {"reason": "BOS", "sl": 1.08, "risk_pct": risk}}, headers=_h(tok)).json()["id"]
        s = c.post(f"/api/decisions/{d}/review", json={"pnl": pnl, "r_multiple": pnl / 20, "reflection": "Followed the plan"}, headers=_h(tok)).json()["score"]
        return s["process_score"], s["dimension_scores"], s["detector_flags"]

    first = [trade(t, -20, 0.5) for t in ("tok_alice", "tok_bob")]
    for i in range(60):
        assert c.post(URL, json=ask(f"key-many-{i:04d}", passes="1111111111"), headers=_h("tok_alice")).status_code == 200
    listed = c.get("/api/decisions?mode=all&limit=5", headers=_h("tok_alice")).json()["decisions"]
    assert len(listed) == 1 and listed[0]["status"] == "closed"        # sixty skips did not push the trade out of the list
    second = [trade(t, 20, 1.0) for t in ("tok_alice", "tok_bob")]     # twice the risk, right after a loss
    assert "revenge_pattern" in second[1][2]                           # Bob is caught, and Alice's skips do not hide hers
    assert first[0] == first[1] and second[0] == second[1]
    a, b = (c.get("/api/decisions/dna?mode=paper", headers=_h(t)).json() for t in ("tok_alice", "tok_bob"))
    assert a == b and a["sample_size"] == 2                            # no points for inactivity, none lost either


def test_the_old_way_to_store_a_wait_is_closed(dna_env):  # noqa: F811
    """It took no reason, any date and any result, and scored an empty one 96 out of 100."""
    c = dna_env.client
    for b in ({"status": "wait"}, {"side": "wait"}):
        assert c.post("/api/decisions", json={"account_mode": "paper", "symbol": "frxEURUSD", **b}, headers=_h()).status_code == 400


def test_an_existing_database_gains_the_new_columns(monkeypatch, tmp_path):
    db = str(tmp_path / "old.db")
    monkeypatch.setenv("DECISION_DNA_DB", db)
    decision_dna.init()
    with sqlite3.connect(db) as con:
        con.execute("DROP INDEX idx_decisions_user_client_key")
        con.execute("ALTER TABLE decision_records DROP COLUMN stand_aside_json")
        con.execute("ALTER TABLE decision_records DROP COLUMN client_key")
        con.execute("INSERT INTO decision_records(id,user_id,account_mode,symbol,created_at) VALUES('dec_old',1,'paper','frxEURUSD',1)")
        con.execute("INSERT INTO decision_records(id,user_id,account_mode,symbol,created_at) VALUES('dec_old2',1,'paper','frxEURUSD',2)")
    decision_dna.init()
    decision_dna.init()
    got = decision_dna.export_user_data(1)["decisions"]
    assert [d["id"] for d in got] == ["dec_old2", "dec_old"] and "stand_aside" not in got[0]
