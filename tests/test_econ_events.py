"""Economic events and official news (econ_events.py): calendar, feeds, rights, coverage, results,
reactions, the per-user news-pause rule and its kept/broken record."""
import datetime as dt
import json
import os
import sys
import types

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
FIX = os.path.join(HERE, "fixtures", "econ")


@pytest.fixture()
def E(tmp_path, monkeypatch):
    monkeypatch.setenv("ECON_DB", str(tmp_path / "econ.db"))
    monkeypatch.setenv("PROTRADER_LOCAL_PREVIEW", "1")   # no background thread in tests
    import econ_events
    econ_events._writes.clear()
    return econ_events


def utc(t):
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%d %H:%M")


def read(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as f:
        return f.read()


# ── calendar ──
def test_calendar_matches_the_official_schedules(E):
    doc = E.calendar_doc()
    ev = {e["id"]: e for e in doc["events"]}
    assert len(ev) == len(doc["events"]) == 117
    # New York 8:30 before and after the US clock change (14 Mar 2027)
    assert utc(ev["us-cpi-20270310"]["t"]) == "2027-03-10 13:30"
    assert utc(ev["us-cpi-20270413"]["t"]) == "2027-04-13 12:30"
    assert utc(ev["us-ppi-20261215"]["t"]) == "2026-12-15 13:30"
    assert utc(ev["us-jobs-20270108"]["t"]) == "2027-01-08 13:30"
    # Frankfurt 14:15 before and after the European clock change (28 Mar 2027)
    assert utc(ev["ecb-20270318"]["t"]) == "2027-03-18 13:15"
    assert utc(ev["ecb-20270429"]["t"]) == "2027-04-29 12:15"
    assert utc(ev["fomc-20261209"]["t"]) == "2026-12-09 19:00"
    # the 26-27 Oct 2027 strategy meeting announces no decision
    assert "fomc-20271027" not in ev
    assert ev["fomc-min-20261230"]["period"] == "December 2026 meeting"
    assert ev["us-gdp-20270225"]["imp"] == "md" and "imp" not in ev["us-gdp-20270128"]
    assert all(e["series"] in doc["series"] for e in doc["events"])
    assert all(doc["series"][e["series"]]["src"] in E.SOURCES for e in doc["events"])


def test_seed_keeps_entered_values_and_refreshes_the_schedule(E):
    assert E.seed() == 117
    assert E.set_value("us-cpi-20270113", "forecast", 0.3, "Joel (instructor)", "bank previews")
    E._calendar_cache["events"] = [dict(r) for r in E._calendar_cache["events"]]
    for r in E._calendar_cache["events"]:
        if r["id"] == "us-cpi-20270113":
            r["t"] += 3600
    assert E.seed() == 0
    e = [x for x in E.events_between(0, 2 ** 31) if x["id"] == "us-cpi-20270113"][0]
    assert e["forecast"] == 0.3 and e["forecast_by"] == "Joel (instructor)" and e["forecast_note"] == "bank previews"
    assert utc(e["t"]) == "2027-01-13 14:30" and e["short"] == "US CPI" and e["cur"] == "USD"
    E._calendar_cache.clear()


# ── feeds and rights ──
def test_fed_and_ecb_feeds_parse_with_impact(E):
    fed = E.parse_rss(read("fed_monetary.xml"), "fed", "monetary")
    assert len(fed) == 15
    stmt = [x for x in fed if x["title"] == "Federal Reserve issues FOMC statement"][0]
    assert stmt["imp"] == "hi" and stmt["cur"] == "USD" and utc(stmt["t"]) == "2026-12-09 19:00"
    assert [x for x in fed if x["title"].startswith("Minutes of the Federal Open Market Committee")][0]["imp"] == "md"
    assert [x for x in fed if x["title"].startswith("Minutes of the Board's discount rate")][0]["imp"] == "lo"
    ecb = E.parse_rss(read("ecb_press.xml"), "ecb", "press")
    assert len(ecb) == 15 and all(x["link"].startswith("https://www.ecb.europa.eu/press/") for x in ecb)
    assert all("//press" not in x["link"] for x in ecb)
    sp = E.parse_rss(read("fed_speeches.xml"), "fed", "speech")
    assert sp[0]["descr"].startswith("Speech At") and sp[0]["imp"] == "lo"


def test_items_without_a_rights_record_are_dropped(E):
    assert E.parse_rss(read("fed_monetary.xml"), "somepublisher", "x") == []
    items = E.parse_rss(read("fed_monetary.xml"), "fed", "monetary")
    bad = dict(items[0], id="x:1", src="somepublisher")
    E.seed()
    assert E.store_articles(items + [bad]) == 15
    got = E.news_items(0, 2 ** 31)
    assert len(got) == 15 and {g["src"] for g in got} == {"fed"} and all(g["rights"] == "full" for g in got)
    stmt = [g for g in got if g["title"] == "Federal Reserve issues FOMC statement"][0]
    assert stmt["event_id"] == "fomc-20261209"
    assert E.store_articles(items) == 0   # no duplicates


# ── coverage ──
def test_coverage_never_claims_more_than_it_has(E):
    cat = E._catalogue()
    st = {}
    for m in cat:
        st.setdefault(E.coverage(m, cat)["status"], []).append(m)
    assert len(st["na"]) == 41 and len(cat) == 89
    assert len(st["main"]) == 27 and "frxXAUUSD" in st["main"] and "frxGBPJPY" in st["main"] and "frxUSDJPY" in st["main"]
    assert len(st.get("partial", [])) + len(st.get("none", [])) + len(st["main"]) == 48
    assert E.coverage("frxGBPJPY", cat)["status"] == "main"
    assert E.coverage("frxUSDMXN", cat)["status"] == "partial" and E.coverage("frxUSDMXN", cat)["missing"] == ["MXN"]
    assert E.coverage("frxNAS100", cat)["missing"] == ["EARN"]
    assert E.coverage("WLDEUR", cat)["status"] == "partial"          # baskets are real-price derived
    assert E.coverage("R_75", cat)["status"] == "na" and E.coverage("BOOM1000", cat)["status"] == "na"
    assert E.affects("USD", "frxXAUUSD") and not E.affects("USD", "frxEURGBP") and E.affects("EUR", "frxEURGBP")


# ── results from the BLS data API ──
def test_bls_changes_and_matching_month(E):
    rows = [{"year": "2026", "period": "M10", "value": "300.000"}, {"year": "2026", "period": "M11", "value": "300.900"},
            {"year": "2026", "period": "M12", "value": "301.200"}, {"year": "2026", "period": "M13", "value": "1"}]
    ch = E.bls_values("pct", rows)
    assert ch == {(2026, 11): 0.3, (2026, 12): 0.1}
    assert E.apply_bls({"period": "December 2026"}, ch) == (0.1, 0.3)
    assert E.apply_bls({"period": "January 2027"}, ch) == (None, 0.1)    # not out yet: no result, previous known
    jobs = E.bls_values("diff", [{"year": "2026", "period": "M11", "value": "159000"}, {"year": "2026", "period": "M12", "value": "159150"}])
    assert jobs == {(2026, 12): 150}


def test_values_are_audited_and_cleared(E):
    E.seed()
    assert not E.set_value("nope", "forecast", 1, "x")
    assert not E.set_value("us-cpi-20270113", "speech", 1, "x")
    assert E.set_value("us-cpi-20270113", "actual", 0.4, "Joel (instructor)", uid="1")
    assert E.set_value("us-cpi-20270113", "actual", None, "Joel (instructor)", uid="1")
    e = [x for x in E.events_between(0, 2 ** 31) if x["id"] == "us-cpi-20270113"][0]
    assert e["actual"] is None and e["actual_by"] is None
    with E._db() as db:
        assert db.execute("SELECT COUNT(*) FROM audit").fetchone()[0] == 2


# ── reactions ──
def test_reaction_moves_from_minute_candles(E):
    t = 1_797_000_000 - 1_797_000_000 % 60
    c = [{"time": t - 60, "open": 99, "close": 100}] + [{"time": t + i * 60, "open": 100 - i * 0.1, "close": 100 - (i + 1) * 0.1} for i in range(70)]
    m = E.reaction_moves(t, c)
    assert m == {1: -0.1, 5: -0.5, 15: -1.5, 60: -6.0}
    assert E.reaction_moves(t, c[2:]) == {}          # no candle at the release minute: nothing invented
    assert E.reaction_moves(t, c[:10]) == {1: -0.1, 5: -0.5}


def test_normal_move_and_usual_move_need_enough_history(E):
    base = 1_797_206_400   # Mon 14 Dec 2026 00:00 UTC
    c = [{"time": base + d * 86400 + 13 * 3600 + q * 900, "open": 100.0, "close": 100.0 + 0.1 * (q + 1)} for d in range(5) for q in range(4)]
    assert E.normal_from(c, 13) == (0.25, 20)
    assert E.normal_from(c[:6], 13) is None
    E.seed()
    with E._db() as db:
        for i, eid in enumerate(["us-cpi-20261210", "us-cpi-20270113"]):
            db.execute("INSERT INTO reactions(event_id, market, k, move) VALUES(?,?,?,?)", (eid, "frxXAUUSD", 15, -0.4 - i * 0.2))
    assert E.usual_moves("us-cpi", 2 ** 31)["frxXAUUSD"] == {"median": None, "n": 2}
    with E._db() as db:
        db.execute("INSERT INTO reactions(event_id, market, k, move) VALUES(?,?,?,?)", ("us-cpi-20270211", "frxXAUUSD", 15, 0.5))
    assert E.usual_moves("us-cpi", 2 ** 31)["frxXAUUSD"] == {"median": 0.5, "n": 3}


# ── the trader's rule ──
def test_policy_plans_and_log_are_cleaned(E):
    assert E.clean_policy(None) == {"before": 30, "after": 15, "thr": "hi", "action": "warn", "evMax": 1.0}
    assert E.clean_policy({"before": 60, "after": 99, "action": "block", "evMax": 0.5, "thr": "md"}) == \
        {"before": 60, "after": 15, "thr": "md", "action": "block", "evMax": 0.5}
    assert E.clean_plan({"act": "after", "hot": "  no buys  ", "x": 1})["hot"] == "no buys"
    assert E.clean_plan({"act": "yolo"}) is None
    row = E.clean_log({"market": "frxXAUUSD", "inWindow": True, "kept": False, "event": "us-cpi-20270113", "minutes": -12.4,
                       "side": "buy", "riskPct": 1, "evil": "<script>"})
    assert row == {"market": "frxXAUUSD", "inWindow": True, "kept": False, "event": "us-cpi-20270113", "side": "buy", "minutes": -12, "riskPct": 1.0}
    assert E.clean_log({"market": "<x>"}) is None


# ── HTTP ──
def _client(E, monkeypatch, on=True):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    if on:
        monkeypatch.setenv("ECON_EVENTS", "1")
    else:
        monkeypatch.delenv("ECON_EVENTS", raising=False)
    users = {"t": {"id": 1, "name": "Joel Audu", "role": "teacher"}, "s": {"id": 2, "name": "Ada", "role": "student"}}
    acc = types.SimpleNamespace(user_from_request=lambda req: users.get(req.headers.get("x-test-user", "")))
    app = FastAPI()
    E.mount(app, acc)
    return TestClient(app)


def test_api_is_off_unless_switched_on(E, monkeypatch):
    c = _client(E, monkeypatch, on=False)
    for path in ("/api/events/status", "/api/events/coverage", "/api/events/calendar", "/api/news/feed", "/api/events/prefs"):
        assert c.get(path).json() == {"enabled": False}
    assert c.post("/api/events/value", json={}).json() == {"enabled": False}


def test_api_calendar_values_prefs_and_log(E, monkeypatch):
    c = _client(E, monkeypatch)
    s = c.get("/api/events/status", headers={"x-test-user": "t"}).json()
    assert s["enabled"] and s["instructor"] and s["signedIn"] and {"USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "CNY"}.issubset(set(s["covered"]))
    assert c.get("/api/events/status").json()["instructor"] is False
    cov = c.get("/api/events/coverage").json()["markets"]
    assert cov["frxGBPJPY"]["status"] == "main" and cov["frxUSDMXN"]["status"] == "partial" and len(cov) == 89
    cal = c.get("/api/events/calendar", params={"start": 1797000000, "end": 1799000000}).json()
    assert [e["id"] for e in cal["events"]][:2] == ["us-ppi-20261215", "us-ecec-20261216"]
    # only an instructor enters forecasts and results
    body = {"id": "us-ppi-20261215", "field": "forecast", "value": "0.2", "note": "bank previews"}
    assert c.post("/api/events/value", json=body).status_code == 403
    assert c.post("/api/events/value", json=body, headers={"x-test-user": "s"}).status_code == 403
    assert c.post("/api/events/value", json=body, headers={"x-test-user": "t", "sec-fetch-site": "cross-site"}).status_code == 403
    assert c.post("/api/events/value", json=dict(body, value="abc"), headers={"x-test-user": "t"}).status_code == 400
    assert c.post("/api/events/value", json=body, headers={"x-test-user": "t"}).json() == {"ok": True}
    e = c.get("/api/events/calendar", params={"start": 1797000000, "end": 1799000000}).json()["events"][0]
    assert e["forecast"] == 0.2 and e["forecast_by"] == "Joel (instructor)"
    # each trader's own rule, plans and record
    assert c.get("/api/events/prefs").status_code == 401
    r = c.post("/api/events/prefs", headers={"x-test-user": "s"},
               json={"policy": {"action": "tick", "before": 15}, "plan": {"event": "us-ppi-20261215", "act": "out", "hot": "no buys"}}).json()
    assert r["policy"]["action"] == "tick" and r["policy"]["before"] == 15 and r["plans"]["us-ppi-20261215"]["hot"] == "no buys"
    assert c.post("/api/events/log", headers={"x-test-user": "s"}, json={"market": "frxXAUUSD", "inWindow": True, "kept": False,
                                                                          "event": "us-ppi-20261215", "minutes": -5}).json() == {"ok": True}
    p = c.get("/api/events/prefs", headers={"x-test-user": "s"}).json()
    assert p["policy"]["action"] == "tick" and p["log"][0]["kept"] is False and p["log"][0]["minutes"] == -5
    assert c.get("/api/events/prefs", headers={"x-test-user": "t"}).json()["log"] == []   # others never see it
    ex = E.export_user_data(2)
    assert ex["newsPolicy"]["action"] == "tick" and len(ex["newsPolicyLog"]) == 1
    assert E.delete_user_data(2) == 2
    assert c.get("/api/events/prefs", headers={"x-test-user": "s"}).json()["log"] == []


def test_reactions_are_measured_once_each_mark_has_passed(E, monkeypatch):
    E.seed()
    t = [e for e in E.calendar_doc()["events"] if e["id"] == "us-ppi-20261215"][0]["t"]
    asked = []

    async def fake(reqs):
        asked.extend(k for k, _ in reqs)
        out = {}
        for k, q in reqs:
            if k.startswith("n15:"):
                base = t - 10 * 86400 - t % 86400
                out[k] = [{"time": base + d * 86400 + 13 * 3600 + i * 900, "open": 100.0, "high": 0, "low": 0, "close": 100.1} for d in range(10) for i in range(4)]
            else:
                out[k] = [{"time": t + i * 60, "open": 2000.0, "high": 0, "low": 0, "close": 2000.0 - i - 1} for i in range(-10, 70)]
        return out
    monkeypatch.setattr(E, "_deriv_many", fake)
    E._react_tried.clear()
    assert E.measure_reactions(t + 3 * 60) == 12          # +1 only, 12 dollar markets
    assert E.measure_reactions(t + 4 * 60) == 0            # tried a moment ago: no hammering
    E._react_tried.clear()
    assert E.measure_reactions(t + 62 * 60) == 36          # +5, +15 and +60 for the same 12
    e = [x for x in E.events_between(t, t) if x["id"] == "us-ppi-20261215"][0]
    assert e["reactions"]["frxXAUUSD"] == {"1": -0.05, "5": -0.25, "15": -0.75, "60": -3.0}
    assert "frxEURGBP" not in e["reactions"]
    assert E.normal_moves()["frxXAUUSD|13"]["value"] == 0.1
    assert sum(1 for k in asked if k.startswith("n15:")) == 12   # the normal move is fetched once a day


def test_feed_failures_show_in_health(E, monkeypatch):
    E.seed()

    def boom(url, **kw):
        raise TimeoutError("timed out")
    monkeypatch.setattr(E, "_get", boom)
    assert E.fetch_feeds() == 0
    h = E.health()
    assert h["fed:monetary"]["misses"] == 1 and "timed out" in h["fed:monetary"]["err"]
    monkeypatch.setattr(E, "_get", lambda url, **kw: read("fed_monetary.xml") if "monetary" in url else read("ecb_press.xml") if "ecb" in url else read("fed_speeches.xml"))
    assert E.fetch_feeds() == 45
    assert E.health()["fed:monetary"]["misses"] == 0


def test_bls_results_need_a_key_and_the_right_month(E, monkeypatch):
    E.seed()
    t = [e for e in E.calendar_doc()["events"] if e["id"] == "us-cpi-20270113"][0]["t"]
    monkeypatch.delenv("BLS_API_KEY", raising=False)
    assert E.fetch_bls(t + 120) == 0
    monkeypatch.setenv("BLS_API_KEY", "k")
    doc = {"status": "REQUEST_SUCCEEDED", "Results": {"series": [
        {"seriesID": "CUSR0000SA0", "data": [{"year": "2026", "period": "M12", "value": "331.330"}, {"year": "2026", "period": "M11", "value": "330.000"},
                                             {"year": "2026", "period": "M10", "value": "329.340"}]}]}}
    sent = []
    monkeypatch.setattr(E, "_get", lambda url, data=None, headers=None, **kw: sent.append(json.loads(data)) or json.dumps(doc))
    assert E.fetch_bls(t - 3600) == 0                      # before the release: previous only
    e = [x for x in E.events_between(t, t) if x["id"] == "us-cpi-20270113"][0]
    assert e["prev"] == 0.2 and e["actual"] is None and e["prev_by"] == "BLS data API"
    assert E.fetch_bls(t + 120) == 1
    e = [x for x in E.events_between(t, t) if x["id"] == "us-cpi-20270113"][0]
    assert e["actual"] == 0.4 and e["actual_by"] == "BLS data API"
    assert sent[0]["registrationkey"] == "k" and "CUSR0000SA0" in sent[0]["seriesid"]
