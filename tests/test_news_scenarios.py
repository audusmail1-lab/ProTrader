"""Tests for News auto-refresh (/api/events/pulse) and two-sided scenario trade projections
under "What it means for XAU/USD" (and other pairs) in static/events-v1.js & econ_events.py.
"""
from __future__ import annotations

import os
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import econ_events


def test_econ_pulse_detects_new_news_item_automatically(tmp_path, monkeypatch):
    db_file = str(tmp_path / "econ_pulse.db")
    monkeypatch.setenv("ECON_EVENTS", "1")
    monkeypatch.setenv("ECON_DB", db_file)
    econ_events.seed()

    app = FastAPI()
    dummy_acc = type("Acc", (), {"user_from_request": staticmethod(lambda req: None)})
    econ_events.mount(app, accounts_mod=dummy_acc)
    client = TestClient(app)

    p1 = client.get("/api/events/pulse")
    assert p1.status_code == 200
    rev1 = p1.json()["rev"]

    # Insert a newly released official news item directly into DB (simulating background fetch_feeds)
    now = int(time.time())
    with econ_events._db() as db:
        db.execute(
            "INSERT INTO articles(id, src, kind, t, title, descr, link, cur, topics, imp, event_id, fetched) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            ("cpi_live_test_1", "bls", "data", now - 5, "US CPI YoY released hotter than expected", "Consumer Price Index rose 0.4%.", "https://www.bls.gov/cpi/", "USD", '["infl"]', "hi", None, float(now)),
        )

    p2 = client.get("/api/events/pulse")
    assert p2.status_code == 200
    assert p2.json()["rev"] != rev1, "Pulse revision must change immediately when a new news item arrives"

    feed = client.get(f"/api/news/feed?since={now - 3600}")
    assert feed.status_code == 200
    assert feed.json()["rev"] == p2.json()["rev"]
    assert any(it["id"] == "cpi_live_test_1" for it in feed.json()["items"])


def test_live_calendar_auto_sync_forecasts_actuals_and_protections(tmp_path, monkeypatch):
    db_file = str(tmp_path / "econ_live_sync.db")
    monkeypatch.setenv("ECON_EVENTS", "1")
    monkeypatch.setenv("ECON_DB", db_file)
    monkeypatch.setenv("PROTRADER_LOCAL_PREVIEW", "1")
    econ_events.seed()

    # Anchor clock right after Tue Dec 15 13:30 UTC (US PPI released), before Wed Dec 16 Retail Sales
    now_t = 1797350000  # 2026-12-15 15:53 UTC
    rev_before = econ_events.pulse_state(now_t)["rev"]

    # Instructor sets a manual forecast override on us-impx-20261217 — must NEVER be overwritten
    assert econ_events.set_value("us-impx-20261217", "forecast", 0.2, "Joel (instructor)", "desk desk")

    ff_items = [
        {"title": "PPI m/m", "country": "USD", "date": "2026-12-15T08:30:00-05:00", "impact": "High", "forecast": "-0.1%", "previous": "0.3%"},
        {"title": "Core PPI m/m", "country": "USD", "date": "2026-12-15T08:30:00-05:00", "impact": "High", "forecast": "0.2%", "previous": "0.3%"},
        {"title": "Retail Sales m/m", "country": "USD", "date": "2026-12-16T08:30:00-05:00", "impact": "High", "forecast": "0.0%", "previous": "0.2%"},
        {"title": "Import Prices m/m", "country": "USD", "date": "2026-12-17T08:30:00-05:00", "impact": "Low", "forecast": "-0.4%", "previous": "1.1%"},
        {"title": "Philly Fed Manufacturing Index", "country": "USD", "date": "2026-12-17T08:30:00-05:00", "impact": "Medium", "forecast": "12.3", "previous": "6.3"},
        {"title": "Unemployment Claims", "country": "USD", "date": "2026-12-17T08:30:00-05:00", "impact": "Low", "forecast": "195K", "previous": "193K"},
        {"title": "French Flash Manufacturing PMI", "country": "EUR", "date": "2026-12-16T03:15:00-05:00", "impact": "Medium", "forecast": "47.9", "previous": "47.9"},
        {"title": "German Flash Manufacturing PMI", "country": "EUR", "date": "2026-12-16T03:30:00-05:00", "impact": "Medium", "forecast": "54.8", "previous": "55.0"},
    ]
    changed_ff = econ_events.apply_faireconomy(ff_items, now_t)
    assert changed_ff >= 6

    evs = {e["id"]: e for e in econ_events.events_between(now_t - 3 * 86400, now_t + 7 * 86400)}
    # Official PPI got FairEconomy consensus forecast & prev
    assert evs["us-ppi-20261215"]["forecast"] == -0.1
    assert evs["us-ppi-20261215"]["prev"] == 0.3
    # Instructor forecast on us-impx preserved, while missing prev filled in automatically
    assert evs["us-impx-20261217"]["forecast"] == 0.2
    assert evs["us-impx-20261217"]["forecast_by"] == "Joel (instructor)"
    assert evs["us-impx-20261217"]["prev"] == 1.1

    # Missing high/med USD & EUR events added cleanly with right kinds and zero PMI cross-contamination
    by_title = {e["title"]: e for e in evs.values()}
    assert by_title["US Retail Sales m/m"]["forecast"] == 0.0 and by_title["US Retail Sales m/m"]["imp"] == "hi"
    assert by_title["US Core PPI m/m"]["forecast"] == 0.2 and by_title["US Core PPI m/m"]["kind"] == "infl"
    assert by_title["US Philly Fed Manufacturing Index"]["kind"] == "growth"
    assert by_title["US Unemployment Claims"]["kind"] == "jobs" and by_title["US Unemployment Claims"]["unit"] == "k"
    assert by_title["French Flash Manufacturing PMI"]["forecast"] == 47.9
    assert by_title["German Flash Manufacturing PMI"]["forecast"] == 54.8

    # Official BLS actual on PPI must NEVER be overwritten by Biquote, while Core PPI actual fills in!
    assert econ_events.set_value("us-ppi-20261215", "actual", -0.1, "BLS data API")
    bq_items = [
        {"currency": "USD", "time": "2026-12-15T13:30:00Z", "name": "PPI m/m", "actual": -0.9, "forecast": 0.4, "previous": 0.3, "multiplier": "none"},
        {"currency": "USD", "time": "2026-12-15T13:30:00Z", "name": "Core PPI m/m", "actual": 0.4, "forecast": 0.9, "previous": 0.3, "multiplier": "none"},
        # Future release actual must be ignored before release time!
        {"currency": "USD", "time": "2026-12-16T13:30:00Z", "name": "Retail Sales m/m", "actual": 0.8, "forecast": 0.3, "previous": 0.2, "multiplier": "none"},
    ]
    changed_bq = econ_events.apply_biquote_actuals(bq_items, now_t)
    assert changed_bq == 1

    evs2 = {e["id"]: e for e in econ_events.events_between(now_t - 3 * 86400, now_t + 7 * 86400)}
    by_title2 = {e["title"]: e for e in evs2.values()}
    assert evs2["us-ppi-20261215"]["actual"] == -0.1  # BLS preserved
    assert evs2["us-ppi-20261215"]["forecast"] == -0.1  # FairEconomy preserved (Biquote forecast ignored)
    assert by_title2["US Core PPI m/m"]["actual"] == 0.4  # Biquote filled actual for released event
    assert by_title2["US Core PPI m/m"]["forecast"] == 0.2  # FairEconomy forecast preserved
    assert by_title2["US Retail Sales m/m"]["actual"] is None  # Future actual ignored

    # Pulse revision changed
    assert econ_events.pulse_state(now_t)["rev"] != rev_before


def test_bls_millions_series_for_jolts():
    rows = [{"year": "2026", "period": "M10", "value": "7744"}, {"year": "2026", "period": "M11", "value": "7580"}]
    ch = econ_events.bls_values("millions", rows)
    assert ch == {(2026, 10): 7.74, (2026, 11): 7.58}
    assert econ_events.apply_bls({"period": "November 2026"}, ch) == (7.58, 7.74)
