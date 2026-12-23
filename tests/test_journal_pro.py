"""Comprehensive tests for Journal Pro backend: Playbooks, Missed Trades,
Universal MT4/MT5/cTrader/CSV Statement Importer, and Academy Mentor Mode."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import journal_store


class FakeAccounts:
    users = {
        "teacher": {"id": 1, "name": "Coach Joel", "email": "joel@example.com", "role": "teacher"},
        "stu1": {"id": 2, "name": "Ada Trader", "email": "ada@example.com", "role": "student"},
        "stu2": {"id": 3, "name": "Tobi FX", "email": "tobi@example.com", "role": "student"},
    }

    def user_from_request(self, request):
        return self.users.get(request.headers.get("x-test-token", ""))

    def list_academy_students(self):
        return [
            {"id": "2", "name": "Ada Trader", "email": "ada@example.com", "role": "student", "status": "accepted", "verified": True, "last_seen": 100.0},
            {"id": "3", "name": "Tobi FX", "email": "tobi@example.com", "role": "student", "status": "accepted", "verified": True, "last_seen": 90.0},
        ]

    def get_user_by_id(self, uid):
        for u in self.users.values():
            if u["id"] == uid:
                return u
        return None


@pytest.fixture()
def env(monkeypatch, tmp_path):
    db = str(tmp_path / "journal_pro.db")
    monkeypatch.setenv("JOURNAL_DB", db)
    journal_store._writes.clear()
    app = FastAPI()
    journal_store.mount(app, FakeAccounts())
    return SimpleNamespace(db=db, c=TestClient(app))


def H(tok="stu1"):
    return {"x-test-token": tok}


def test_playbooks_crud_and_note_compliance(env):
    r = env.c.post("/api/journal/playbooks", json={
        "id": "pb_fvg1",
        "name": "London FVG",
        "timeframe": "15M",
        "minRR": 2.5,
        "color": "emerald",
        "rules": [{"id": "r1", "text": "HTF bias aligned"}, {"id": "r2", "text": "FVG displacement"}],
    }, headers=H("stu1"))
    assert r.status_code == 200
    assert r.json()["playbook"]["name"] == "London FVG"

    listed = env.c.get("/api/journal/playbooks", headers=H("stu1")).json()["playbooks"]
    assert len(listed) == 1 and len(listed[0]["rules"]) == 2
    assert env.c.get("/api/journal/playbooks", headers=H("stu2")).json()["playbooks"] == []

    # Save trade note referencing playbook, checked rules, and grade
    rn = env.c.post("/api/journal/note", json={
        "k": "trade:paper|id1@1.085",
        "body": {"playbookId": "pb_fvg1", "checkedRules": ["r1", "r2"], "grade": "A+", "note": "Textbook"},
    }, headers=H("stu1"))
    assert rn.status_code == 200
    saved = rn.json()["saved"]
    assert saved["playbookId"] == "pb_fvg1"
    assert saved["checkedRules"] == ["r1", "r2"]
    assert saved["grade"] == "A+"

    # Scoped day note key works
    rd = env.c.post("/api/journal/note", json={
        "k": "day:ctrader:5551001:2026-12-22",
        "body": {"text": "Clean session."},
    }, headers=H("stu1"))
    assert rd.status_code == 200

    assert env.c.delete("/api/journal/playbooks/pb_fvg1", headers=H("stu1")).status_code == 200
    assert env.c.get("/api/journal/playbooks", headers=H("stu1")).json()["playbooks"] == []


def test_missed_trades_crud(env):
    r = env.c.post("/api/journal/missed", json={
        "id": "ms_1", "pair": "XAU/USD", "side": "buy", "tf": "15M",
        "reason": "Hesitated", "estimatedR": 3.0, "note": "Waited too long",
    }, headers=H("stu1"))
    assert r.status_code == 200
    assert r.json()["missed"]["estimatedR"] == 3.0
    assert len(env.c.get("/api/journal/missed", headers=H("stu1")).json()["missed"]) == 1
    assert env.c.delete("/api/journal/missed/ms_1", headers=H("stu1")).status_code == 200
    assert env.c.get("/api/journal/missed", headers=H("stu1")).json()["missed"] == []


def test_parse_mt4_mt5_ctrader_and_generic_csv():
    mt4_html = """
    <table>
      <tr><td colspan="14">Closed Transactions:</td></tr>
      <tr><td>Ticket</td><td>Open Time</td><td>Type</td><td>Size</td><td>Item</td><td>Price</td><td>S/L</td><td>T/P</td><td>Close Time</td><td>Price</td><td>Commission</td><td>Taxes</td><td>Swap</td><td>Profit</td></tr>
      <tr><td>1001</td><td>2026.12.10 08:00:00</td><td>buy</td><td>0.50</td><td>EURUSD</td><td>1.08000</td><td>1.07800</td><td>1.08500</td><td>2026.12.10 10:00:00</td><td>1.08400</td><td>-3.50</td><td>0.00</td><td>-0.50</td><td>200.00</td></tr>
      <tr><td colspan="14">Open Trades:</td></tr>
    </table>
    """
    p4 = journal_store.parse_statement_import("mt4.htm", mt4_html)
    assert p4["format"] == "mt4_html" and len(p4["trades"]) == 1
    assert p4["trades"][0]["sym"] == "frxEURUSD" and p4["trades"][0]["pnl"] == 196.0

    mt5_html = """
    <table>
      <tr><th colspan="13">Positions</th></tr>
      <tr><th>Time</th><th>Position</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Price</th><th>S / L</th><th>T / P</th><th>Time</th><th>Price</th><th>Commission</th><th>Swap</th><th>Profit</th></tr>
      <tr><td>2026.12.11 09:00:00</td><td>5001</td><td>XAUUSD.pro</td><td>sell</td><td>0.20</td><td>2650.00</td><td>2660.00</td><td>2630.00</td><td>2026.12.11 11:30:00</td><td>2635.00</td><td>-1.40</td><td>0.00</td><td>300.00</td></tr>
      <tr><th colspan="13">Orders</th></tr>
    </table>
    """
    p5 = journal_store.parse_statement_import("ReportHistory.html", mt5_html)
    assert p5["format"] == "mt5_html" and len(p5["trades"]) == 1
    assert p5["trades"][0]["sym"] == "frxXAUUSD" and p5["trades"][0]["pnl"] == 298.6

    ctr_csv = (
        "Closing Deal ID,Symbol,Opening Direction,Closing Quantity,Entry Price,Closing Price,Opening Time,Closing Time,Commission,Swap,Net USD\n"
        "9001,GBPUSD,Buy,0.10,1.26000,1.26500,2026-12-12 08:00:00,2026-12-12 09:30:00,-0.70,0.00,49.30\n"
    )
    pc = journal_store.parse_statement_import("ctrader.csv", ctr_csv)
    assert pc["format"] == "ctrader_csv" and len(pc["trades"]) == 1
    assert pc["trades"][0]["sym"] == "frxGBPUSD" and pc["trades"][0]["pnl"] == 49.3

    gen_csv = "pair,side,lots,entry,exit,pnl,close_time\nBTCUSD,buy,0.01,90000,91000,10.0,2026-12-15T12:00:00Z\n"
    pg = journal_store.parse_statement_import("trades.csv", gen_csv)
    assert pg["format"] == "csv" and pg["trades"][0]["sym"] == "cryBTCUSD"


def test_import_preview_commit_dedup_and_delete(env):
    csv_body = (
        "Symbol,Side,Lots,Entry,Exit,Net USD,Open Time,Close Time\n"
        "EURUSD,buy,0.2,1.0800,1.0820,40.0,2026-12-10 08:00:00,2026-12-10 09:00:00\n"
        "XAUUSD,sell,0.1,2650.0,2640.0,100.0,2026-12-11 08:00:00,2026-12-11 10:00:00\n"
    )
    pv = env.c.post("/api/journal/import/preview", json={"filename": "ftmo.csv", "accountLabel": "FTMO MT5", "content": csv_body}, headers=H("stu1"))
    assert pv.status_code == 200 and pv.json()["newCount"] == 2 and pv.json()["duplicates"] == 0

    c1 = env.c.post("/api/journal/import/commit", json={"filename": "ftmo.csv", "accountLabel": "FTMO MT5", "content": csv_body}, headers=H("stu1"))
    assert c1.status_code == 200 and c1.json()["stored"] == 2

    # Re-committing skips duplicates cleanly
    c2 = env.c.post("/api/journal/import/commit", json={"filename": "ftmo.csv", "accountLabel": "FTMO MT5", "content": csv_body}, headers=H("stu1"))
    assert c2.status_code == 200 and c2.json()["stored"] == 0 and c2.json()["duplicates"] == 2

    got = env.c.get("/api/journal/imports", headers=H("stu1")).json()
    assert len(got["accounts"]) == 1 and got["accounts"][0]["count"] == 2
    slug = got["accounts"][0]["slug"]
    assert env.c.delete(f"/api/journal/imports/{slug}", headers=H("stu1")).status_code == 200
    assert env.c.get("/api/journal/imports", headers=H("stu1")).json()["accounts"] == []


def test_mentor_mode_rbac_sharing_and_feedback(env):
    # Seed student 1 with 3 consecutive losses to trigger alert
    fills = [
        {"id": i, "sym": "frxEURUSD", "pair": "EUR/USD", "type": "buy", "volume": 0.1,
         "entry": 1.08, "exit": 1.079, "pnl": -100.0, "openTime": 1796600000000 + i * 1000,
         "closeTime": 1796600500000 + i * 1000, "reason": "Stop loss", "final": True}
        for i in range(1, 4)
    ]
    assert env.c.post("/api/journal/paper", json={"fills": fills}, headers=H("stu1")).status_code == 200

    # Anon 401, student 403 on teacher cohort endpoints
    assert env.c.get("/api/journal/mentor/students").status_code == 401
    assert env.c.get("/api/journal/mentor/students", headers=H("stu1")).status_code == 403
    assert env.c.get("/api/journal/mentor/student/2", headers=H("stu2")).status_code == 403

    # Teacher sees cohort + 3-loss alert
    cohort = env.c.get("/api/journal/mentor/students", headers=H("teacher")).json()["students"]
    stu1_row = next(s for s in cohort if s["id"] == "2")
    assert stu1_row["trades"] == 3 and stu1_row["netPnl"] == -300.0
    assert "3 losses in a row" in stu1_row["alerts"]

    # Teacher posts inline feedback on student's trade
    fb = env.c.post("/api/journal/mentor/feedback", json={
        "studentUid": "2", "tradeKey": "paper|id1@1.08",
        "rating": "Needs work", "comment": "Wait for 15M confirmation before entering.",
    }, headers=H("teacher"))
    assert fb.status_code == 200 and fb.json()["item"]["author_role"] == "teacher"

    # Student reads and replies on their own trade
    sfb = env.c.get("/api/journal/mentor/feedback", headers=H("stu1")).json()["feedback"]
    assert len(sfb) == 1
    rep = env.c.post("/api/journal/mentor/feedback", json={
        "tradeKey": "paper|id1@1.08", "comment": "Understood coach, tightening entry rules.",
    }, headers=H("stu1"))
    assert rep.status_code == 200 and rep.json()["item"]["author_role"] == "student"

    # Student cannot post on another student's journal
    bad = env.c.post("/api/journal/mentor/feedback", json={
        "studentUid": "3", "tradeKey": "paper|id1@1.08", "comment": "Snooping",
    }, headers=H("stu1"))
    assert bad.status_code == 403

    # Student pauses sharing -> hidden from cohort & 403 on inspect
    assert env.c.post("/api/journal/mentor/sharing", json={"shareEnabled": False}, headers=H("stu1")).status_code == 200
    cohort2 = env.c.get("/api/journal/mentor/students", headers=H("teacher")).json()["students"]
    assert not any(s["id"] == "2" for s in cohort2)
    assert env.c.get("/api/journal/mentor/student/2", headers=H("teacher")).status_code == 403

    # GDPR export/delete cleans everything
    exp = journal_store.export_user_data(2)
    assert len(exp["paper"]) == 3 and len(exp["feedback"]) == 2
    assert journal_store.delete_user_data(2) >= 5


def test_a_full_review_is_kept_clean_and_feelings_stay_with_the_trader(env):
    k = "trade:paper|id9@1.07"
    body = {"follow": "Yes", "grade": "A", "exec": "Good", "feelIn": "Calm", "feelOut": "FOMO", "done": True, "noBook": True,
            "tags": ["Closed too soon"], "junk": "x"}
    assert env.c.post("/api/journal/note", json={"k": k, "body": body}, headers=H("stu1")).status_code == 200
    mine = env.c.get("/api/journal/data", headers=H("stu1")).json()["notes"][k]
    assert mine == {f: v for f, v in body.items() if f != "junk"}
    env.c.post("/api/journal/note", json={"k": k, "body": {**body, "exec": "Superb", "feelIn": "Sleepy", "done": "yes"}}, headers=H("stu1"))
    again = env.c.get("/api/journal/data", headers=H("stu1")).json()["notes"][k]
    assert not {"exec", "feelIn", "done"} & set(again) and again["feelOut"] == "FOMO"
    seen = env.c.get("/api/journal/mentor/student/2", headers=H("teacher")).json()["notes"][k]       # an instructor
    assert seen["grade"] == "A" and "feelIn" not in seen and "feelOut" not in seen
