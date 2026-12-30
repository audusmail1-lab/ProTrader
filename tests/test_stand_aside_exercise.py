"""The ten-minute exercise on the server: steps in order, real completions, and totals that name nobody."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pytest

import accounts
import decision_dna
import stand_aside
import stand_aside_exercise as X
from test_decision_dna import _h, dna_env  # noqa: F401

URL = "/api/decisions/exercise"
KEY = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "stand_aside_exercise_key.json"), encoding="utf-8"))
ALL = X.DATA["forms"]["A"] + X.DATA["forms"]["B"]


def answers(order, part, pick=None):
    return {c["id"]: pick or (KEY[c["id"]] or ["none"])[0] for c in X.form(order, part)}


def post(env, step, tok="tok_alice", **kw):
    return env.client.post(URL, json={"step": step, **kw}, headers=_h(tok))


def finish(env, tok="tok_alice", before=None, after=None, new_to=True):
    order = post(env, "start", tok, new_to=new_to).json()["run"]["order"]
    for step, body in (("before", {"answers": answers(order, "before", before)}), ("tried", {}), ("after", {"answers": answers(order, "after", after)})):
        r = post(env, step, tok, **body)
        assert r.status_code == 200, r.text
    return r.json()["run"]


def people(env, n, owner=True):
    """n members and the instructor, with a member list like the real accounts module gives."""
    env.accts.users = {f"tok_{i}": {"id": i, "name": f"Person {i}", "email": f"p{i}@example.com", "role": "student"} for i in range(1, n + 1)}
    env.accts.users["tok_owner"] = {"id": 999, "name": "Owner", "email": "o@example.com", "role": "teacher"}
    env.accts.member_ids = lambda: {i: i % 10 != 0 for i in range(1, n + 1)}


def report(env):
    r = env.client.get(URL + "/report", headers=_h("tok_owner"))
    assert r.status_code == 200, r.text
    return r.json()


def test_same_marks_as_the_browser():
    assert {c["id"]: X.valid_reasons(c) for c in ALL} == KEY
    r = X.DATA["rules"]
    assert (r["aria_min"], r["risk_pct"]) == (stand_aside.PLAN_FROM, stand_aside.RISK_CAP)
    for order in X.ORDERS:
        for part in ("before", "after"):
            assert X.score(order, part, answers(order, part)) == {"right": 5, "found": 3, "clear": 2}
            assert X.score(order, part, answers(order, part, "none")) == {"right": 2, "found": 0, "clear": 2}
            assert X.score(order, part, answers(order, part, "setup"))["right"] == 1


def test_the_edges_of_each_rule():
    c = next(x for x in ALL if x["id"] == "a-news")
    calm = {"title": "", "impact": "none", "minutes": None}
    news = lambda m, impact="high": "news" in X.valid_reasons({**c, "news": {"title": "x", "impact": impact, "minutes": m}})
    assert [news(30), news(31), news(0), news(-15), news(-16), news(5, "medium")] == [True, False, True, True, False, False]
    assert [X.valid_reasons({**c, "news": calm, "loss": x}) for x in (100, 101)] == [[], ["risk"]]
    met = lambda n: X.valid_reasons({**c, "news": calm, "failed": X.DATA["gates"][n:]})
    assert [met(6), met(7), met(8)] == [["setup", "confirm"], ["confirm"], []]


def test_steps_in_order_and_nothing_counts_early(dna_env):
    e = dna_env
    assert e.client.get(URL, headers=_h()).json() == {"run": None}
    for step in ("before", "tried", "after"):
        assert post(e, step, answers={}).status_code == 409
    order = post(e, "start", new_to=True).json()["run"]["order"]
    assert post(e, "tried").status_code == 409
    assert post(e, "after", answers=answers(order, "after")).status_code == 409
    assert post(e, "before", answers=answers(order, "before")).status_code == 200
    assert post(e, "after", answers=answers(order, "after")).status_code == 409      # the workspace was never used
    run = post(e, "tried").json()["run"]
    assert run["tried_at"] and run["completed_at"] is None
    done = post(e, "after", answers=answers(order, "after")).json()["run"]
    assert done["completed_at"] >= done["tried_at"] >= done["started_at"]


def test_first_answers_stand(dna_env):
    first = finish(dna_env, before="none")
    order = first["order"]
    for step, body in (("start", {"new_to": False}), ("before", {"answers": answers(order, "before")}), ("tried", {}), ("after", {"answers": answers(order, "after", "risk")})):
        assert post(dna_env, step, **body).json()["run"] == first
    with sqlite3.connect(dna_env.db) as con:
        assert con.execute("SELECT COUNT(*) FROM exercise_runs").fetchone()[0] == 1


@pytest.mark.parametrize("bad", [None, {}, [], "none", {"a-low": "none"}, "wrong form", "extra", "unknown answer", "number"])
def test_incomplete_or_odd_answers_are_refused(dna_env, bad):
    order = post(dna_env, "start", new_to=True).json()["run"]["order"]
    good = answers(order, "before")
    first = next(iter(good))
    sent = {"wrong form": answers(order, "after"), "extra": {**good, "x": "none"}, "unknown answer": {**good, first: "state"}, "number": {**good, first: 1}}.get(bad, bad) if isinstance(bad, str) else bad
    r = post(dna_env, "before", answers=sent)
    assert r.status_code == 400 and "all five" in r.json()["detail"]
    assert dna_env.client.get(URL, headers=_h()).json()["run"]["before"] is None


def test_client_cannot_set_times_marks_or_order(dna_env):
    run = dna_env.client.post(URL, json={"step": "start", "new_to": True, "started_at": 1, "completed_at": 2, "order": "ZZ", "user_id": 202}, headers=_h()).json()["run"]
    assert run["started_at"] > 1e9 and run["completed_at"] is None and run["order"] in X.ORDERS
    assert dna_env.client.get(URL, headers=_h("tok_bob")).json() == {"run": None}
    assert post(dna_env, "start", "tok_bob").status_code == 400                       # new_to must be said, not guessed
    assert post(dna_env, "finish").status_code == 400
    assert dna_env.client.post(URL, json=["start"], headers=_h()).status_code == 400
    assert dna_env.client.post(URL, json={"step": "start", "new_to": True}).status_code == 401
    assert dna_env.client.post(URL, json={"step": "start", "new_to": True}, headers={**_h(), "origin": "https://evil.example"}).status_code == 403


def test_it_is_not_a_decision_and_never_reaches_the_score(dna_env):
    was = dna_env.client.get("/api/decisions/dna", headers=_h()).json()
    finish(dna_env)
    now = dna_env.client.get("/api/decisions/dna", headers=_h()).json()
    assert now["sample_size"] == was["sample_size"] == 0
    assert dna_env.client.get("/api/decisions/stand-aside", headers=_h()).json()["count"] == 0


def test_export_and_deletion_include_it(dna_env):
    finish(dna_env)
    finish(dna_env, "tok_bob")
    assert decision_dna.export_user_data(101)["stand_aside_exercise"]["completed_at"]
    decision_dna.delete_user_data(101)
    assert decision_dna.export_user_data(101)["stand_aside_exercise"] is None
    assert decision_dna.export_user_data(202)["stand_aside_exercise"]


def test_the_report_is_for_the_instructor_only(dna_env):
    people(dna_env, 2)
    assert dna_env.client.get(URL + "/report").status_code == 401
    assert dna_env.client.get(URL + "/report", headers=_h("tok_1")).status_code == 403


def test_signing_up_is_not_completing(dna_env):
    e = dna_env
    people(e, 20)
    for i in range(1, 9):                                         # eight start
        order = post(e, "start", f"tok_{i}", new_to=True).json()["run"]["order"]
        if i <= 6:
            post(e, "before", f"tok_{i}", answers=answers(order, "before"))
        if i <= 4:
            post(e, "tried", f"tok_{i}")
        if i <= 3:
            post(e, "after", f"tok_{i}", answers=answers(order, "after"))
    finish(e, "tok_owner")                                        # the owner trying it out is not a completion
    d = report(e)
    assert [d[k] for k in ("signed_up", "can_sign_in", "started", "before_done", "tried", "completed")] == [20, 18, 8, 6, 4, 3]
    assert d["results"] is None and d["median_minutes"] is None   # three people are too few for an average
    assert not re.search(r"Person|example\.com|a-low|b-low", json.dumps(d))


def test_unknown_sign_ups_are_not_zero(dna_env):
    dna_env.accts.users["tok_owner"] = {"id": 999, "name": "Owner", "email": "", "role": "teacher"}
    d = report(dna_env)
    assert d["signed_up"] is None and d["can_sign_in"] is None and d["started"] == 0


def test_averages_pair_the_same_people_and_only_those_new_to_it(dna_env):
    e = dna_env
    people(e, 12)
    for i in range(1, 5):
        finish(e, f"tok_{i}", before="none")                      # 2 right, then 5
    finish(e, "tok_5", after="risk")                              # 5 right, then 1
    for i in (6, 7):
        finish(e, f"tok_{i}", new_to=False)                       # had used the checks: no real "before"
    order = post(e, "start", "tok_8", new_to=True).json()["run"]["order"]
    post(e, "before", "tok_8", answers=answers(order, "before", "risk"))   # left half way: must not pull the "before" down
    d = report(e)
    assert (d["completed"], d["completed_new"]) == (7, 5)
    assert d["results"]["right"] == [2.6, 4.2] and d["results"]["clear"] == [2.0, 1.6]
    assert (d["results"]["higher"], d["results"]["same"], d["results"]["lower"]) == (4, 0, 1)
    assert d["rushed"] == 7                                       # and finishing in seconds is shown for what it is


def test_both_orders_are_used_equally(dna_env):
    people(dna_env, 10)
    orders = [post(dna_env, "start", f"tok_{i}", new_to=True).json()["run"]["order"] for i in range(1, 11)]
    assert orders.count("AB") == orders.count("BA") == 5


def test_real_accounts_count_members_not_the_instructor(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts, "DB_PATH", str(tmp_path / "accounts.db"))   # read once at import, so the environment is too late
    accounts.init()
    who = [(1, "student", "accepted", True), (2, "student", "pending", True), (3, "student", "accepted", False), (4, "teacher", "accepted", True)]
    ids = [accounts.upsert_academy_user({"id": i, "name": "n", "email": f"{i}@example.com", "role": r, "status": s, "verified": v})["id"] for i, r, s, v in who]
    assert accounts.member_ids() == {ids[0]: True, ids[1]: False, ids[2]: False}
