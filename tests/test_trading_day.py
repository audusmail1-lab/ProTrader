"""The trading day on the server (trading_day.py): limits, day records and who may see them."""
import json
import sqlite3
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

import journal_store
import trading_day as td

CASES = json.loads((Path(__file__).parent / "fixtures/day_limits.json").read_text())
NOW, TZ = CASES["now"], CASES["tz"]


class RuleTests(TestCase):
    """The same cases run against static/day-core.js in tests/day-core.test.cjs."""

    def test_changing_limits(self):
        for c in CASES["change"]:
            p = {"limits": td.clean_limits(c["old"])}
            if c.get("prev"):
                p["prev"] = {"limits": td.clean_limits(c["prev"]["limits"]), "at": NOW - c["prev"]["ago"]}
            o = td.change_limits(p, c["new"], NOW, TZ, c.get("reached", False))
            self.assertEqual((o["limits"], o["held"]), (td.clean_limits(c["eff"]), c["held"]), c["name"])
            self.assertEqual(bool(o["pending"]), bool(c["held"]), c["name"])

    def test_reaching_limits(self):
        for c in CASES["reached"]:
            hits = td.reached_limits(td.clean_limits(c["lim"]), c["facts"], NOW, TZ)
            self.assertEqual([h["id"] for h in hits], c["ids"], c["name"])

    def test_a_held_change_arrives_the_next_day_and_not_before(self):
        p = td.change_limits({"limits": td.clean_limits({"maxTrades": 3})}, {"maxTrades": 5}, NOW, TZ, False)
        self.assertEqual(td.settle(p, NOW + 36000, TZ)["limits"]["maxTrades"], 3)         # 23:00 the same day in Lagos
        done = td.settle(p, NOW + 40000, TZ)                                              # 00:06 the next day
        self.assertEqual((done["limits"]["maxTrades"], done["pending"]), (5, None))


class Accounts:
    @staticmethod
    def user_from_request(request):
        c = request.cookies.get("who")
        return {"id": c} if c else None


class ApiTests(TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = patch.dict("os.environ", {"DAY_DB": d.name + "/day.db"})
        p.start()
        self.addCleanup(p.stop)
        td._writes.clear()
        app = FastAPI()
        td.mount(app, Accounts)
        self.a, self.b, self.guest = (TestClient(app, cookies={"who": w} if w else {}) for w in ("a", "b", ""))

    def prefs(self, c, **body):
        r = c.post("/api/day/prefs", json={"tz": "Africa/Lagos", **body})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["prefs"]

    def test_each_person_sees_only_their_own_and_guests_nothing(self):
        self.assertEqual(self.guest.get("/api/day/state").status_code, 401)
        self.assertEqual(self.guest.post("/api/day/prefs", json={"limits": {}}).status_code, 401)
        self.prefs(self.a, limits={"maxTrades": 3})
        self.assertEqual(self.a.get("/api/day/state").json()["prefs"]["limits"]["maxTrades"], 3)
        self.assertIsNone(self.b.get("/api/day/state").json()["prefs"]["limits"]["maxTrades"])
        self.assertIn("no-store", self.a.get("/api/day/state").headers["cache-control"])

    def test_tighter_now_looser_tomorrow_and_a_short_undo(self):
        p = self.prefs(self.a, limits={"maxTrades": 3})
        p = self.prefs(self.a, limits={"maxTrades": 1})
        self.assertEqual((p["limits"]["maxTrades"], p["prev"]["limits"]["maxTrades"]), (1, None))
        with sqlite3.connect(td._db_path()) as db:                       # an hour later
            body = json.loads(db.execute("SELECT body FROM day_prefs WHERE uid='a'").fetchone()[0])
            body["prev"]["at"] -= 3600
            db.execute("UPDATE day_prefs SET body=? WHERE uid='a'", (json.dumps(body),))
        p = self.prefs(self.a, limits={"maxTrades": 5})
        self.assertEqual((p["limits"]["maxTrades"], p["pending"]["limits"]["maxTrades"], p["held"]), (1, 5, ["maxTrades"]))
        self.assertIsNone(p["prev"])

    def test_day_records_merge_and_drop_what_they_do_not_know(self):
        now = int(time.time() * 1000)
        post = lambda patch_, acct="me", date="2026-12-22": self.a.post("/api/day/record", json={"acct": acct, "date": date, "patch": patch_})
        post({"done": {"news": now}, "focus": "  Gold only  ", "evil": "<script>"})
        d = post({"done": {"news": now + 99, "htf": now}, "start": now}).json()["day"]
        self.assertEqual((d["done"], d["focus"], d["start"]), ({"news": now, "htf": now}, "Gold only", now))      # the first time counts
        self.assertNotIn("evil", d)
        d = post({"done": {"htf": None}, "noTrade": "No setup came", "sum": {"trades": 2, "netC": -500, "x": 1}}).json()["day"]
        self.assertEqual((list(d["done"]), d["noTrade"], d["sum"]), (["news"], "No setup came", {"trades": 2, "netC": -500}))
        d = post({"hit": "loss"}, "paper").json()["day"]
        self.assertEqual(list(d["hits"]), ["loss"])
        self.assertEqual(post({}, "someone-else").status_code, 400)
        self.assertEqual(post({}, date="2026-13-40").status_code, 400)

    def test_messages_are_on_and_feelings_off_until_the_trader_says_so(self):
        get = lambda: self.a.get("/api/day/state").json()["prefs"]
        self.assertEqual((get()["talk"], get()["feel"]), (True, False))
        self.prefs(self.a, talk=False, feel=True)
        self.assertEqual((get()["talk"], get()["feel"]), (False, True))
        self.prefs(self.a, feel="yes")                                      # anything but a plain yes is a no
        self.assertFalse(get()["feel"])

    def test_export_and_delete_cover_everything(self):
        self.prefs(self.a, limits={"maxTrades": 3})
        self.a.post("/api/day/record", json={"acct": "me", "date": "2026-12-22", "patch": {"focus": "x"}})
        out = td.export_user_data("a")
        self.assertEqual((out["prefs"]["limits"]["maxTrades"], out["days"][0]["focus"]), (3, "x"))
        self.assertEqual(td.delete_user_data("a"), 2)
        self.assertEqual(td.export_user_data("a"), {"prefs": {}, "days": []})

    def test_a_touched_loss_limit_holds_for_the_rest_of_the_day(self):
        self.prefs(self.a, limits={"lossPct": 2})
        down, back = ({"opened": [], "start": 1000, "net": n, "realized": 0} for n in (-25, 10))
        self.assertTrue(td.gate("a", "1001", down)["block"])
        self.assertTrue(td.gate("a", "1001", back)["block"])
        self.assertIsNone(td.gate("a", "2002", back))                      # another account is its own day
        self.assertIsNone(td.gate("b", "1001", down))                      # someone with no limits


class JournalShapeTests(TestCase):
    def test_reviews_and_playbook_lines_are_kept_clean(self):
        k = "review:ctrader:1001:w:2026-12-21"
        self.assertTrue(journal_store.NOTE_KEY.match(k))
        self.assertEqual(journal_store.clean_note(k, {"well": " Waited ", "fix": "", "net": 99}), {"well": "Waited"})
        pb = journal_store.clean_playbook({"name": "FVG", "rules": [{"id": "r1", "text": "Bias", "auto": False}, {"id": "r2", "text": "At least 2R"}],
                                           "process": "Mark bias\nWait for the sweep", "manage": ["Leave the stop"] * 20, "exit": None})
        self.assertEqual((pb["process"], len(pb["manage"]), pb["exit"]), (["Mark bias", "Wait for the sweep"], 8, []))
        self.assertEqual((pb["rules"][0].get("auto"), "auto" in pb["rules"][1]), (False, False))
