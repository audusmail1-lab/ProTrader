"""Backend unit and integration tests for unified background/lock-screen alerts."""
import json
import os
import sys
import tempfile
import time

os.environ["ACCOUNTS_DB"] = os.path.join(tempfile.mkdtemp(), "accounts.db")
os.environ["SENTINEL_ENABLED"] = "0"
os.environ["SENTINEL_DB"] = os.path.join(tempfile.mkdtemp(), "s.db")
os.environ["SENTINEL_ADMIN_KEY"] = "k" * 32
os.environ["ECON_EVENTS"] = "1"
os.environ["ECON_DB"] = os.path.join(tempfile.mkdtemp(), "econ.db")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import FastAPI
from fastapi.testclient import TestClient

import econ_events
import notify

HOST = "http://testserver"


def make_client():
    notify._save = lambda: None
    notify._state["devices"].clear()
    notify._state.setdefault("acct_seen", {}).clear()
    notify._last_tick_px.clear()
    while not notify._outbox.empty():
        notify._outbox.get_nowait()
    app = FastAPI()
    app.include_router(notify.router)
    return TestClient(app, base_url=HOST)


def drain_outbox():
    jobs = []
    while not notify._outbox.empty():
        jobs.append(notify._outbox.get_nowait())
    return jobs


def test_alerts_sync_watches_symbols_and_reconciles_price_ticks():
    c = make_client()
    r = c.post("/api/notify/register", json={
        "device": "iphone_dev_01",
        "push": {"endpoint": "https://updates.push.services.mozilla.com/wpush/v2/abc"},
    })
    assert r.status_code == 200

    # Sync two price alerts: Vol 50 above 105, and Gold (OTC_NDX -> frxNAS100) cross 20000
    rs = c.post("/api/notify/alerts/sync", json={
        "device": "iphone_dev_01",
        "priceAlerts": [
            {"id": "al_up", "sym": "R_50", "derivSym": "R_50", "label": "Breakout", "condition": "above", "price": 105.0, "startPrice": 100.0, "dp": 2},
            {"id": "al_cx", "sym": "OTC_NDX", "derivSym": "frxNAS100", "label": "Pivot", "condition": "cross", "price": 20000.0, "startPrice": 19950.0, "dp": 2},
        ],
        "newsAlerts": {"eventIds": ["ev_cpi_1"], "highImpact": True, "preMin": 5},
        "alertPrefs": {
            "news": {"enabled": True, "tone": "radar", "volume": 0.9, "highImpactAuto": True, "preReleaseMin": 5},
            "price": {"enabled": True, "tone": "bell", "volume": 0.75},
            "dnd": {"enabled": False, "quietHours": False, "quietStart": "22:00", "quietEnd": "07:00", "tzOffsetMin": 0},
        },
    })
    assert rs.status_code == 200
    body = rs.json()
    assert body["watchingPriceAlerts"] == 2
    assert body["watchingNews"] == 1
    assert {"R_50", "frxNAS100"}.issubset(notify._all_symbols())

    # Below target -> nothing queued
    notify._on_tick("R_50", 104.5)
    assert drain_outbox() == []

    # Hits target on Deriv tick -> Web Push queued immediately with category=price
    notify._on_tick("R_50", 105.2)
    jobs = drain_outbox()
    assert len(jobs) == 1
    assert jobs[0]["data"]["category"] == "price"
    assert jobs[0]["data"]["type"] == "price_alert"
    assert jobs[0]["data"]["tag"] == "price:al_up"
    assert jobs[0]["data"]["silent"] is False
    assert "Breakout" in jobs[0]["title"]

    # Cross alert on frxNAS100 -> fires once, never twice
    notify._on_tick("frxNAS100", 20010.0)
    notify._on_tick("frxNAS100", 20020.0)
    jobs2 = drain_outbox()
    assert len(jobs2) == 1
    assert jobs2[0]["data"]["sym"] == "OTC_NDX"

    # Next sync returns triggeredAlerts and does NOT re-arm acknowledged alerts
    rs2 = c.post("/api/notify/alerts/sync", json={
        "device": "iphone_dev_01",
        "priceAlerts": [],
    })
    trig_ids = [t["id"] for t in rs2.json()["triggeredAlerts"]]
    assert set(trig_ids) == {"al_up", "al_cx"}

    rs3 = c.post("/api/notify/alerts/sync", json={
        "device": "iphone_dev_01",
        "ackAlertIds": ["al_up", "al_cx"],
    })
    assert rs3.json()["triggeredAlerts"] == []


def test_exact_time_news_scheduler_and_actual_hook():
    c = make_client()
    if notify.econ_events_actual_hook not in econ_events.ACTUAL_HOOKS:
        econ_events.ACTUAL_HOOKS.append(notify.econ_events_actual_hook)

    rel_t = time.time() + 400
    with econ_events._db() as db:
        db.execute(
            "INSERT OR REPLACE INTO events(id, t, cur, title, imp, src, unit, forecast, prev, series, kind, usual_time, source_url, updated) "
            "VALUES(?, ?, 'USD', 'US CPI Test Release', 'hi', 'bls', '%', 3.1, 3.0, 'us-cpi-test', 'infl', 1, 'https://bls.gov', ?)",
            ("ev_cpi_live_test", int(rel_t), time.time()),
        )

    c.post("/api/notify/register", json={
        "device": "desktop_chrome_1",
        "push": {"endpoint": "https://fcm.googleapis.com/fcm/send/testsub123"},
    })
    c.post("/api/notify/alerts/sync", json={
        "device": "desktop_chrome_1",
        "newsAlerts": {"eventIds": ["ev_cpi_live_test"], "highImpact": True, "preMin": 5},
    })

    ev_list = [{"id": "ev_cpi_live_test", "t": rel_t, "currency": "USD", "title": "US CPI Test Release", "imp": "hi", "forecast": 3.1, "prev": 3.0, "unit": "%"}]

    # 5 minutes before -> pre-release notification
    assert notify._check_news_alerts(ev_list, now=rel_t - 240) == 1
    j_pre = drain_outbox()
    assert len(j_pre) == 1
    assert j_pre[0]["data"]["type"] == "news_pre"
    assert j_pre[0]["data"]["category"] == "news"

    # Exact release timestamp (even with actual=None) -> exact release notification fires immediately
    assert notify._check_news_alerts(ev_list, now=rel_t) == 1
    j_rel = drain_outbox()
    assert len(j_rel) == 1
    assert j_rel[0]["data"]["type"] == "news_release"
    assert j_rel[0]["data"]["tag"] == "news:ev_cpi_live_test:release"
    # Second check 1s later deduplicates cleanly
    assert notify._check_news_alerts(ev_list, now=rel_t + 1) == 0

    # Actual value lands via econ_events.set_value -> ACTUAL_HOOKS triggers news_actual immediately with renotify=True
    assert econ_events.set_value("ev_cpi_live_test", "actual", 3.4, "BLS data API") is True
    j_act = drain_outbox()
    assert len(j_act) == 1
    assert j_act[0]["data"]["type"] == "news_actual"
    assert j_act[0]["data"]["renotify"] is True
    assert "3.4%" in j_act[0]["title"]


def test_dnd_and_silent_tones_propagate_to_push_payload():
    c = make_client()
    c.post("/api/notify/register", json={
        "device": "dnd_phone_1",
        "push": {"endpoint": "https://fcm.googleapis.com/fcm/send/dndtest123"},
    })
    c.post("/api/notify/alerts/sync", json={
        "device": "dnd_phone_1",
        "priceAlerts": [{"id": "al_dnd", "sym": "R_75", "derivSym": "R_75", "label": "Muted hit", "condition": "below", "price": 5000.0, "dp": 2}],
        "alertPrefs": {
            "news": {"enabled": True, "tone": "none", "volume": 0.0},
            "price": {"enabled": True, "tone": "bell", "volume": 0.8},
            "dnd": {"enabled": True, "quietHours": False, "tzOffsetMin": 0},
        },
    })
    notify._on_tick("R_75", 4990.0)
    jobs = drain_outbox()
    assert len(jobs) == 1
    assert jobs[0]["data"]["silent"] is True
