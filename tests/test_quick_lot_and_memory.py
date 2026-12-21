"""Unit tests for manual cTrader lot reduction and Render 512 MB memory guards."""
import asyncio
import math
import os
import sys
import tempfile
import time
from decimal import Decimal as D
from types import SimpleNamespace

os.environ["PROTRADER_LOCAL_PREVIEW"] = "1"
os.environ["ACCOUNTS_DB"] = os.path.join(tempfile.mkdtemp(), "a.db")
os.environ["ECON_DB"] = os.path.join(tempfile.mkdtemp(), "e.db")
os.environ["SENTINEL_DB"] = os.path.join(tempfile.mkdtemp(), "s.db")
os.environ["NOTIFY_STATE"] = os.path.join(tempfile.mkdtemp(), "n.json")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
import ctrader_trade
import dashboard
import oracle_api


def _fake_sym():
    return SimpleNamespace(
        symbolId=1,
        digits=5,
        minVolume=100_000,       # 0.01 lot
        maxVolume=10_000_000_000,
        stepVolume=100_000,      # 0.01 lot
        lotSize=10_000_000,      # 1.00 lot = 100,000 units * 100 cents
        tradingMode=0,
        enableShortSelling=True,
        slDistance=0,
        distanceSetIn=0,
        HasField=lambda name: name in ("lotSize", "enableShortSelling", "slDistance"),
    )


def _fake_acct():
    return ctrader_trade.Account(
        equity=D("10000"),
        balance=D("10000"),
        start_equity=D("10000"),
        losses_today=0,
        open_risk=D("0"),
        unprotected=(),
        currency="USD",
    )


def test_ctrader_manual_lots_can_reduce_to_min_and_blocks_over_risk():
    sym = _fake_sym()
    acct = _fake_acct()
    # Risk-sized max on 100-pip stop (0.01000) with $100 budget ≈ 0.09 lots
    auto = ctrader_trade.Intent.parse({
        "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
        "entryRef": "1.10000", "sl": "1.09000", "riskPct": "1",
    })
    p_auto = ctrader_trade.plan_order(auto, acct, sym, D("1.09990"), D("1.10000"), D("1"))
    assert D(p_auto["lots"]) >= D("0.09")

    # Manual reduction down to minimum 0.01 lot succeeds
    manual_min = ctrader_trade.Intent.parse({
        "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
        "entryRef": "1.10000", "sl": "1.09000", "riskPct": "1", "lots": "0.01",
    })
    p_min = ctrader_trade.plan_order(manual_min, acct, sym, D("1.09990"), D("1.10000"), D("1"))
    assert p_min["lots"] == "0.01"
    assert D(p_min["risk"]) <= D("15.00")

    # Below minimum lot is blocked
    below = ctrader_trade.Intent.parse({
        "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
        "entryRef": "1.10000", "sl": "1.09000", "riskPct": "1", "lots": "0.001",
    })
    with pytest.raises(ctrader_trade.Blocked, match="Minimum lot"):
        ctrader_trade.plan_order(below, acct, sym, D("1.09990"), D("1.10000"), D("1"))

    # Above risk cap is blocked
    too_big = ctrader_trade.Intent.parse({
        "symbol": "frxEURUSD", "label": "EUR/USD", "side": "buy", "type": "market",
        "entryRef": "1.10000", "sl": "1.09000", "riskPct": "1", "lots": "1.0",
    })
    with pytest.raises(ctrader_trade.Blocked, match="exceeds your risk cap"):
        ctrader_trade.plan_order(too_big, acct, sym, D("1.09990"), D("1.10000"), D("1"))


def test_memory_bounds_and_health_rss():
    assert dashboard.HISTORY_CACHE_MAX == 8
    assert dashboard.QUOTE_CACHE_MAX == 150
    assert oracle_api._GEMINI_ORACLE_MAX_IMAGE_BYTES == 12 * 1024 * 1024
    h = dashboard.health()
    assert h["ok"] is True
    assert isinstance(h["memoryRssMb"], (int, float)) and math.isfinite(h["memoryRssMb"]) and h["memoryRssMb"] > 0
    rss = dashboard._trim_memory()
    assert math.isfinite(rss) and rss > 0

    gw = ctrader_trade.Gateway(ctrader_trade.Config.read({}))
    now = time.time()
    for i in range(250):
        gw._details[(1, i)] = (now - (2000 if i < 10 else 0), SimpleNamespace())
    for a in range(25):
        gw._lists[a] = (now - (a * 10), {})
    gw._prune_ref_cache(now)
    assert len(gw._details) <= gw._DETAILS_CACHE_MAX
    assert len(gw._lists) <= gw._LIST_CACHE_MAX
