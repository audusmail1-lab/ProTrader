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
