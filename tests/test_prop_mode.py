"""Comprehensive tests for ProTrader Prop Mode backend, rule engine, worker, and API."""
from __future__ import annotations

import os
import sys
import tempfile
import time
import types
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

# Isolate DBs before importing app modules
_TMPDIR = tempfile.mkdtemp(prefix="prop_mode_test_")
os.environ.setdefault("ACCOUNTS_DB", os.path.join(_TMPDIR, "accounts.db"))
os.environ.setdefault("NOTIFY_STATE", os.path.join(_TMPDIR, "notify.json"))
os.environ["PROP_DB"] = os.path.join(_TMPDIR, "prop_mode.db")

import notify
import prop_api
import prop_engine
import prop_presets
from prop_presets import DrawdownModel
from prop_store import PropStore
from prop_worker import PropWorker


# ── 1. Presets & Schema Verification ────────────────────────────────────────
def test_all_six_firm_presets_and_custom_verified_2026():
    presets = {p["id"]: p for p in prop_presets.list_presets()}
    expected = {
        "FTMO_2STEP_STANDARD",
        "FTMO_2STEP_SWING",
        "FUNDINGPIPS_2STEP_STANDARD",
        "ALPHA_PRO_10_2STEP",
        "FUNDEDNEXT_STELLAR_2STEP",
        "THE5ERS_HIGH_STAKES_2STEP",
        "CUSTOM_PROP",
    }
    assert expected.issubset(presets.keys())
    for pid in expected:
        p = presets[pid]
        assert p["verified_at"] == "2026-12-16"
        assert p["version_tag"] == "2026.12"
        assert p["us_ctrader_supported"] is False

    assert presets["FTMO_2STEP_STANDARD"]["reset_timezone"] == "Europe/Prague"
    assert presets["FTMO_2STEP_STANDARD"]["phases"]["funded"]["news_window_minutes_before"] == 2
    assert presets["FTMO_2STEP_STANDARD"]["phases"]["funded"]["weekend_holding_allowed"] is False

    assert presets["FTMO_2STEP_SWING"]["max_leverage"] == 30
    assert presets["FTMO_2STEP_SWING"]["phases"]["funded"]["news_restriction_enabled"] is False
    assert presets["FTMO_2STEP_SWING"]["phases"]["funded"]["weekend_holding_allowed"] is True

    assert presets["FUNDINGPIPS_2STEP_STANDARD"]["daily_loss_basis"] == "max_of_balance_equity"
    assert presets["FUNDINGPIPS_2STEP_STANDARD"]["phases"]["funded"]["consistency_cap_pct"] == 35.0

    assert presets["ALPHA_PRO_10_2STEP"]["daily_loss_basis"] == "day_start_balance"
    assert presets["ALPHA_PRO_10_2STEP"]["phases"]["funded"]["consistency_cap_pct"] == 40.0

    assert presets["FUNDEDNEXT_STELLAR_2STEP"]["daily_loss_basis"] == "initial_balance"
    assert presets["FUNDEDNEXT_STELLAR_2STEP"]["api_bot_policy"] == "prohibited_auto_bots_on_ctrader_manual_execution_only"
    assert presets["FUNDEDNEXT_STELLAR_2STEP"]["max_ctrader_allocation_usd"] == 50000

    assert presets["THE5ERS_HIGH_STAKES_2STEP"]["phases"]["phase_1"]["min_profitable_day_pct"] == 0.5
    assert presets["THE5ERS_HIGH_STAKES_2STEP"]["phases"]["phase_1"]["news_restriction_enabled"] is True
    assert presets["THE5ERS_HIGH_STAKES_2STEP"]["phases"]["phase_1"]["news_window_minutes_before"] == 2

    assert set(presets["CUSTOM_PROP"]["supported_drawdown_models"]) == set(prop_presets.ALL_DRAWDOWN_MODELS)


# ── 2. All 5 Drawdown Models & Daily Loss Bases ─────────────────────────────
def test_all_five_drawdown_models():
    base = {
        "initial_balance": 100_000.0,
        "day_start_balance": 102_000.0,
        "day_start_equity": 102_000.0,
        "current_balance": 104_000.0,
        "current_equity": 106_000.0,
        "hwm_balance": 104_000.0,
        "hwm_equity": 106_000.0,
        "eod_hwm_balance": 102_000.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "safety_buffer_pct": 20.0,
        "daily_loss_basis": "day_start_balance",
    }

    # 1. STATIC: always $90,000
    f1 = prop_engine.recalculate_floors({**base, "drawdown_model": DrawdownModel.STATIC.value})
    assert f1["max_loss_floor"] == 90_000.0

    # 2. TRAILING_HWM_BALANCE: 104k - 10k = 94k
    f2 = prop_engine.recalculate_floors({**base, "drawdown_model": DrawdownModel.TRAILING_HWM_BALANCE.value})
    assert f2["max_loss_floor"] == 94_000.0

    # 3. TRAILING_HWM_EQUITY: 106k - 10k = 96k
    f3 = prop_engine.recalculate_floors({**base, "drawdown_model": DrawdownModel.TRAILING_HWM_EQUITY.value})
    assert f3["max_loss_floor"] == 96_000.0

    # 4. TRAILING_LOCK_AT_INITIAL: below 110k trails, >=110k locks at 100k
    f4_mid = prop_engine.recalculate_floors({**base, "drawdown_model": DrawdownModel.TRAILING_LOCK_AT_INITIAL.value})
    assert f4_mid["max_loss_floor"] == 96_000.0
    f4_lock = prop_engine.recalculate_floors({
        **base,
        "current_balance": 115_000.0,
        "current_equity": 115_000.0,
        "hwm_equity": 115_000.0,
        "drawdown_model": DrawdownModel.TRAILING_LOCK_AT_INITIAL.value,
    })
    assert f4_lock["max_loss_floor"] == 100_000.0

    # 5. EOD_TRAILING: uses eod_hwm_balance (102k - 10k = 92k), ignores intraday 106k equity spike
    f5 = prop_engine.recalculate_floors({**base, "drawdown_model": DrawdownModel.EOD_TRAILING.value})
    assert f5["max_loss_floor"] == 92_000.0


def test_daily_loss_bases_with_floating_pnl():
    # Funding Pips max_of_balance_equity: day_start_equity (105k) > day_start_balance (100k)
    f_max = prop_engine.recalculate_floors({
        "initial_balance": 100_000.0,
        "day_start_balance": 100_000.0,
        "day_start_equity": 105_000.0,
        "current_balance": 100_000.0,
        "current_equity": 100_000.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "daily_loss_basis": "max_of_balance_equity",
    })
    assert f_max["daily_baseline"] == 105_000.0
    assert f_max["daily_loss_floor"] == 99_750.0  # 105k - 5% (5250)

    # FundedNext: the amount is fixed at 5% of the initial balance, counted from where the day began (their help article 8019811)
    f_init = prop_engine.recalculate_floors({
        "initial_balance": 100_000.0,
        "day_start_balance": 108_000.0,
        "day_start_equity": 108_000.0,
        "current_balance": 108_000.0,
        "current_equity": 108_000.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "daily_loss_basis": "initial_balance",
    })
    assert f_init["daily_loss_limit"] == 5_000.0
    assert f_init["daily_loss_floor"] == 103_000.0


def test_fundednext_published_daily_loss_examples():
    """Every worked example on FundedNext's own page (help article 8019811), on a $100,000 Stellar 2-Step account."""
    rules = prop_presets.resolve_account_rules("FUNDEDNEXT_STELLAR_2STEP", "phase_1")

    def day(start: float, closed: float, floating: float = 0.0) -> dict:
        return prop_engine.recalculate_floors({
            "initial_balance": 100_000.0,
            "day_start_balance": start,
            "day_start_equity": start,
            "current_balance": start + closed,
            "current_equity": start + closed + floating,
            "daily_loss_pct": rules["daily_loss_pct"],
            "max_loss_pct": rules["max_loss_pct"],
            "daily_loss_basis": rules["daily_loss_basis"],
            "daily_loss_amount_basis": rules["daily_loss_amount_basis"],
        })

    assert day(110_000.0, -5_000.0)["breached"] is True                     # out at $105,000, long before $95,000
    assert day(110_000.0, -4_999.0)["breached"] is False
    assert day(100_000.0, 2_000.0)["daily_loss_room"] == 7_000.0            # $2,000 up by noon: $7,000 may be lost from there
    assert day(100_000.0, 5_000.0)["daily_loss_room"] == 10_000.0
    assert day(100_000.0, -3_000.0)["daily_loss_room"] == 2_000.0
    assert day(100_000.0, 2_000.0, -6_000.0)["daily_loss_room"] == 1_000.0  # $4,000 down on the day, still in
    assert day(102_000.0, 0.0, -6_000.0)["breached"] is True                # the same open trade after midnight
    # and after a bad week the day still has its full $5,000, down to the overall floor
    low = day(96_000.0, 0.0)
    assert (low["daily_loss_floor"], low["max_loss_floor"]) == (91_000.0, 90_000.0)


def test_limits_typed_in_the_setup_form_are_the_ones_used():
    """The form sends the whole rulebook, with the typed values inside the chosen phase."""
    store = PropStore(os.path.join(_TMPDIR, "typed_limits.db"))
    book = prop_presets.get_preset("FTMO_2STEP_STANDARD")
    book["phases"]["phase_1"].update(
        daily_loss_pct=3.0, max_loss_pct=6.0, profit_target_pct=12.0, min_trading_days=7, consistency_cap_pct=40,
        weekend_holding_allowed=False, news_restriction_enabled=True, news_window_minutes_before=10,
    )
    acct = store.create_account("u1", {
        "preset_id": "FTMO_2STEP_STANDARD", "phase": "phase_1", "initial_balance": 100_000.0,
        "broker_type": "ctrader_demo", "broker_account_id": "77", "rules_config": book,
    })
    view = store.enrich_account(acct)
    assert (view["daily_loss_limit"], view["max_loss_limit"], view["profit_target_amount"]) == (3_000.0, 6_000.0, 12_000.0)
    assert (view["min_trading_days"], view["consistency_cap_pct"], view["weekend_holding_allowed"]) == (7, 40.0, False)

    # and they are what stops an account: $3,100 down on the day is out at 3%, though the preset's 5% would allow it
    worker = PropWorker(store, notify_mod=None)
    res = worker.process_account_tick(acct["id"], 96_900.0, 96_900.0, now_ts=time.time())
    assert res["account"]["is_breached"] is True

    # another phase keeps the firm's own numbers; an untouched rulebook changes nothing; nonsense leaves the preset alone
    same = lambda rules: {k: v for k, v in rules.items()}
    assert prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "phase_2", book)["daily_loss_pct"] == 5.0
    for pid in prop_presets.PRESETS:
        for ph in prop_presets.VALID_PHASES:
            assert same(prop_presets.resolve_account_rules(pid, ph, prop_presets.get_preset(pid))) == same(prop_presets.resolve_account_rules(pid, ph)), (pid, ph)
    odd = {"phases": {"phase_1": {"daily_loss_pct": "abc", "max_loss_pct": None, "profit_target_pct": None, "min_trading_days": True}}}
    rules = prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "phase_1", odd)
    assert (rules["daily_loss_pct"], rules["max_loss_pct"], rules["profit_target_pct"], rules["min_trading_days"]) == (5.0, 10.0, None, 4)
    # a value set directly on the account still wins over the form's
    assert prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "phase_1", {**book, "daily_loss_pct": 2.0})["daily_loss_pct"] == 2.0


# ── 3. Europe/Prague CET<->CEST Midnight Rollover & Floating Loss Carry ─────
def test_europe_prague_dst_midnight_rollover_and_floating_carry():
    prague = ZoneInfo("Europe/Prague")
    # Spring forward: 2026-03-29 clocks jump 02:00 CET -> 03:00 CEST (23-hour day)
    before_midnight = datetime(2026, 3, 28, 23, 50, 0, tzinfo=prague).timestamp()
    after_spring_midnight = datetime(2026, 3, 29, 0, 5, 0, tzinfo=prague).timestamp()
    next_day = datetime(2026, 3, 30, 0, 5, 0, tzinfo=prague).timestamp()

    rules = prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "phase_1")
    acct = {
        "initial_balance": 100_000.0,
        "balance": 101_000.0,
        "equity": 99_000.0,  # -$2,000 open floating loss carried into midnight
        "day_start_balance": 100_000.0,
        "day_start_equity": 100_000.0,
        "eod_hwm_balance": 100_000.0,
        "last_reset_ts": before_midnight,
        "trading_days_completed": 0,
        "is_daily_locked": True,
        "is_breached": False,
    }
    no_roll = prop_engine.evaluate_midnight_rollover(acct, before_midnight + 60, rules)
    assert no_roll["rolled_over"] is False

    roll = prop_engine.evaluate_midnight_rollover(acct, after_spring_midnight, rules)
    assert roll["rolled_over"] is True
    upd = roll["account_updates"]
    assert upd["day_start_balance"] == 101_000.0
    assert upd["day_start_equity"] == 99_000.0
    assert upd["is_daily_locked"] is False
    assert upd["trading_days_completed"] == 1

    # Next midnight UTC distance on 2026-03-29 (DST spring day) is 23h = 82800s from 2026-03-29 00:00
    midnight_mar29 = datetime(2026, 3, 29, 0, 0, 0, tzinfo=prague).timestamp()
    nxt = prop_engine.next_reset_timestamp(after_spring_midnight, "Europe/Prague", "00:00:00")
    assert nxt - midnight_mar29 == 23 * 3600
    assert nxt <= next_day

    # Verify carried -$2k floating loss leaves only $3k daily room under FTMO (101k - 5k = 96k floor, eq=99k)
    floors = prop_engine.recalculate_floors({
        **acct,
        **upd,
        "current_balance": 101_000.0,
        "current_equity": 99_000.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "daily_loss_basis": rules["daily_loss_basis"],
        "daily_loss_amount_basis": rules["daily_loss_amount_basis"],
        "safety_buffer_pct": 0.0,
    })
    assert floors["daily_loss_floor"] == 96_000.0
    assert floors["daily_loss_room"] == 3_000.0


# ── 4. Spotware Relative SL, News Blackout, Weekend, Pre-Trade Sizing ───────
def test_relative_sl_spotware_precision_alignment():
    assert prop_engine.calc_relative_sl_points(1.08510, 1.08310, 5) == 200
    assert prop_engine.calc_relative_sl_points(150.200, 150.000, 3) == 20_000
    assert prop_engine.calc_relative_sl_points(2650.00, 2645.00, 2) == 500_000
    # 2-digit symbol must snap to multiples of 10**(5-2) = 1000
    pts = prop_engine.calc_relative_sl_points(2650.1234, 2645.001, 2)
    assert pts % 1000 == 0


def test_a_saved_form_never_shortens_the_firms_news_blackout():
    """The form has no box for the window: a funded account can be saved with the 0 minutes of the phase the form was opened on."""
    for pid, preset in prop_presets.PRESETS.items():
        for ph in prop_presets.VALID_PHASES:
            for minutes in (0, 1, 45, None, "x"):
                book = prop_presets.get_preset(pid)
                book["phases"][ph].update(news_window_minutes_before=minutes, news_window_minutes_after=minutes)
                rules = prop_presets.resolve_account_rules(pid, ph, book)
                for key in ("news_window_minutes_before", "news_window_minutes_after"):
                    own = preset["phases"][ph][key]
                    want = max(own, minutes) if isinstance(minutes, int) else own
                    assert (rules[key], rules["phase_cfg"][key]) == (want, want), (pid, ph, minutes)

    # one minute before US inflation, such an account is still held back
    now_ts = datetime(2026, 5, 13, 12, 29, 0, tzinfo=timezone.utc).timestamp()
    econ_mod = types.SimpleNamespace(
        SOURCES={"faireconomy": {"drives": True}}, needs=lambda s: ["USD"],
        events_between=lambda t0, t1: [e for e in [{"id": "cpi", "t": int(now_ts + 60), "cur": "USD", "imp": "hi", "src": "faireconomy", "title": "US CPI"}] if t0 <= e["t"] <= t1],
    )
    book = prop_presets.get_preset("FTMO_2STEP_STANDARD")
    book["phases"]["funded"].update(news_window_minutes_before=0, news_window_minutes_after=0)
    res = prop_engine.evaluate_pre_trade_order(
        {"symbol": "EURUSD", "side": "buy", "lots": 1.0, "entry_price": 1.1000, "stop_loss": 1.0980, "digits": 5},
        {"initial_balance": 100_000.0, "balance": 100_000.0, "equity": 100_000.0, "day_start_balance": 100_000.0, "day_start_equity": 100_000.0,
         "daily_loss_pct": 5.0, "max_loss_pct": 10.0, "drawdown_model": "STATIC", "daily_loss_basis": "day_start_balance",
         "daily_loss_amount_basis": "initial_balance", "connection_state": "connected", "status": "safe"},
        rules_context={"now_ts": now_ts, "phase_cfg": prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "funded", book)["phase_cfg"], "econ_mod": econ_mod},
    )
    assert (res["decision"], res["reason_code"]) == ("BLOCK", "NEWS_BLACKOUT")


def test_news_blackout_weekend_and_pretrade_resize_block():
    now_ts = datetime(2026, 5, 13, 12, 30, 0, tzinfo=timezone.utc).timestamp()  # Wednesday
    fake_econ = types.SimpleNamespace(
        SOURCES={"faireconomy": {"drives": True}, "biquote": {"drives": False}},
        needs=lambda s: ["USD"] if "USD" in s else [],
        events_between=lambda t0, t1: [
            {"id": "cpi1", "t": int(now_ts + 60), "cur": "USD", "imp": "hi", "src": "faireconomy", "title": "US CPI"},
            {"id": "low1", "t": int(now_ts), "cur": "USD", "imp": "lo", "src": "faireconomy", "title": "Minor"},
        ],
    )
    rules = prop_presets.resolve_account_rules("FTMO_2STEP_STANDARD", "funded")
    acct = {
        "initial_balance": 100_000.0,
        "balance": 100_000.0,
        "equity": 100_000.0,
        "day_start_balance": 100_000.0,
        "day_start_equity": 100_000.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "drawdown_model": "STATIC",
        "daily_loss_basis": "day_start_balance",
        "daily_loss_amount_basis": "initial_balance",
        "connection_state": "connected",
        "status": "safe",
    }

    # News blackout blocks within +/-2 min
    res_news = prop_engine.evaluate_pre_trade_order(
        {"symbol": "EURUSD", "side": "buy", "lots": 1.0, "entry_price": 1.1000, "stop_loss": 1.0980, "digits": 5},
        acct,
        rules_context={"now_ts": now_ts, "phase_cfg": rules["phase_cfg"], "econ_mod": fake_econ},
    )
    assert res_news["decision"] == "BLOCK"
    assert res_news["reason_code"] == "NEWS_BLACKOUT"

    # Weekend cutoff blocks Friday afternoon NY (e.g. 16:00 NY = 22:00 Prague)
    fri_ny = datetime(2026, 5, 15, 16, 0, 0, tzinfo=ZoneInfo("America/New_York")).timestamp()
    res_wk = prop_engine.evaluate_pre_trade_order(
        {"symbol": "EURUSD", "side": "buy", "lots": 1.0, "entry_price": 1.1000, "stop_loss": 1.0980, "digits": 5},
        acct,
        rules_context={"now_ts": fri_ny, "phase_cfg": rules["phase_cfg"], "tz_name": "Europe/Prague"},
    )
    assert res_wk["decision"] == "BLOCK"
    assert res_wk["reason_code"] == "WEEKEND_HOLDING_RESTRICTED"

    # Missing SL and Invalid SL direction
    res_nosl = prop_engine.evaluate_pre_trade_order(
        {"symbol": "EURUSD", "side": "buy", "lots": 1.0, "entry_price": 1.1000, "stop_loss": None},
        acct,
    )
    assert res_nosl["decision"] == "BLOCK" and res_nosl["reason_code"] == "MISSING_STOP_LOSS"

    res_bad_dir = prop_engine.evaluate_pre_trade_order(
        {"symbol": "EURUSD", "side": "buy", "lots": 1.0, "entry_price": 1.1000, "stop_loss": 1.1020},
        acct,
    )
    assert res_bad_dir["decision"] == "BLOCK" and res_bad_dir["reason_code"] == "INVALID_STOP_LOSS_DIRECTION"

    # Slippage > SL & cumulative open-position risk -> RESIZE_SUGGESTED and BLOCK at min lot
    # Safety buffer 20% on 5k limit -> 4k usable; open risk $3,600 -> $400 remaining!
    # 20 pips SL * $10/pip * 1.05 slippage = $210/lot + $7 comm = $217/lot.
    # 2.0 lots = $434 > $400 -> RESIZE_SUGGESTED to 1.84 lots!
    res_resize = prop_engine.evaluate_pre_trade_order(
        {
            "symbol": "EURUSD",
            "side": "buy",
            "lots": 2.0,
            "entry_price": 1.1000,
            "stop_loss": 1.0980,
            "digits": 5,
            "pip_value_per_lot": 10.0,
            "commission_per_lot_round_turn": 7.0,
            "min_lot_size": 0.01,
            "lot_step": 0.01,
        },
        acct,
        open_positions_worst_case_risk=3_600.0,
        safety_buffer_pct=20.0,
        slippage_buffer_multiplier=1.05,
    )
    assert res_resize["decision"] == "RESIZE_SUGGESTED"
    assert res_resize["suggested_lots"] == 1.84
    assert res_resize["worst_case_loss"] == 434.0

    # If remaining buffer is only $50 (< min 0.01 lot? no, 0.01 lot = $2.17; if open_risk=$3999 -> $1 left < $2.17 -> BLOCK)
    res_min_block = prop_engine.evaluate_pre_trade_order(
        {
            "symbol": "EURUSD",
            "side": "buy",
            "lots": 0.1,
            "entry_price": 1.1000,
            "stop_loss": 1.0980,
            "digits": 5,
            "pip_value_per_lot": 10.0,
            "commission_per_lot_round_turn": 7.0,
            "min_lot_size": 0.01,
            "lot_step": 0.01,
        },
        acct,
        open_positions_worst_case_risk=3_999.0,
        safety_buffer_pct=20.0,
        slippage_buffer_multiplier=1.05,
    )
    assert res_min_block["decision"] == "BLOCK"
    assert res_min_block["reason_code"] == "EXCEEDS_BUFFER_EVEN_AT_MIN_LOT"


# ── 5. Consistency & Cross-Account Conflict Detection ───────────────────────
def test_consistency_and_cross_account_conflicts():
    c = prop_engine.evaluate_consistency([1200.0, 2800.0, 1000.0], 5000.0, 40.0)
    assert c["compliant"] is False
    assert c["share_pct"] == 56.0
    assert c["required_total_profit"] == 7000.0
    assert c["additional_profit_needed"] == 2000.0

    c_ok = prop_engine.evaluate_consistency([2000.0, 2000.0, 2000.0], 6000.0, 35.0)
    assert c_ok["compliant"] is True

    conflicts = prop_engine.detect_cross_account_conflicts(
        [
            {"id": "a1", "firm": "FTMO"},
            {"id": "a2", "firm": "Funding Pips"},
        ],
        {
            "a1": [{"symbol": "EURUSD", "side": "buy"}],
            "a2": [{"symbol": "EUR/USD", "side": "sell"}],
        },
    )
    assert len(conflicts) == 1
    assert conflicts[0]["type"] == "CROSS_ACCOUNT_HEDGING"


# ── 5b. Practice accounts run on the app's own Paper account: no broker will ever send them a heartbeat
def test_practice_accounts_are_never_waited_on():
    path = os.path.join(_TMPDIR, "practice_test.db")
    store = PropStore(path)
    sent_alerts: list[str] = []

    class FakeNotify:
        def send_user_alert(self, user_id, title, body, **kw):
            sent_alerts.append(title)
            return {"sent": True}

    worker = PropWorker(store, notify_mod=FakeNotify(), stale_after_s=45.0)
    kinds = ("paper_practice", "practice", "paper")          # the setup form saves the first
    ids = {b: store.create_account("u9", {"preset_id": "FTMO_2STEP_STANDARD", "initial_balance": 100_000.0, "broker_type": b})["id"]
           for b in (*kinds, "ctrader_demo")}
    assert [store.get_account("u9", ids[b])["connection_state"] for b in kinds] == ["practice"] * 3
    assert store.get_account("u9", ids["ctrader_demo"])["connection_state"] == "connected"

    # an hour of silence: only the broker account is locked, and only its owner is told
    later = time.time() + 3600
    os.environ["PROP_ALLOW_TEST_ALERTS"] = "1"
    try:
        assert worker.check_staleness(now_ts=later) == [ids["ctrader_demo"]]
    finally:
        os.environ.pop("PROP_ALLOW_TEST_ALERTS", None)
    assert len(sent_alerts) == 1
    for b in kinds:
        assert store.enrich_account(store.get_account("u9", ids[b]), now_ts=later)["status"] == "safe", b

    # accounts an earlier version marked by mistake are put right when the server starts; a breach, a lock and a broker account stay
    off = {"connection_state": "disconnected", "status": "disconnected"}
    store.update_telemetry(ids["paper_practice"], off)
    store.update_telemetry(ids["practice"], {**off, "is_breached": True})
    store.update_telemetry(ids["paper"], {**off, "is_daily_locked": True})
    again = PropStore(path)
    assert [(again.get_account("u9", ids[b])["connection_state"], again.get_account("u9", ids[b])["status"]) for b in (*kinds, "ctrader_demo")] == [
        ("practice", "safe"), ("practice", "breached"), ("practice", "locked"), ("disconnected", "disconnected")]


# ── 6. Worker: 70/85/95 Alerts, Disconnect Fail-Safe, Outside Trade & Auto-Close
def test_worker_alerts_disconnect_and_external_trade_detection():
    store = PropStore(os.path.join(_TMPDIR, "worker_test.db"))
    sent_alerts: list[dict] = []

    class FakeNotify:
        def send_user_alert(self, user_id, title, body, **kw):
            sent_alerts.append({"user_id": user_id, "title": title, "body": body, **kw})
            return {"sent": True}

    os.environ["PROP_ALLOW_TEST_ALERTS"] = "1"
    try:
        worker = PropWorker(store, notify_mod=FakeNotify(), stale_after_s=45.0)
        acct = store.create_account("u1", {
            "preset_id": "FTMO_2STEP_STANDARD",
            "initial_balance": 100_000.0,
            "safety_buffer_pct": 10.0,
            "auto_close_outside_breach": True,
        })
        aid = acct["id"]
        t0 = 1_770_000_000.0

        # 70% of 5k = $3,500 loss -> equity 96,400 (72%)
        r1 = worker.process_account_tick(aid, 100_000.0, 96_400.0, now_ts=t0)
        assert "tier_70" in r1["alerts_triggered"]
        # Repeat tick at 73% must NOT duplicate tier_70 alert
        r2 = worker.process_account_tick(aid, 100_000.0, 96_350.0, now_ts=t0 + 5)
        assert "tier_70" not in r2["alerts_triggered"]

        # 85% of 5k = $4,250 loss -> equity 95,600 (88%)
        r3 = worker.process_account_tick(aid, 100_000.0, 95_600.0, now_ts=t0 + 10)
        assert "tier_85" in r3["alerts_triggered"]

        # 95% of 5k = $4,750 loss -> equity 95,200 (96%) + soft lock (buffer=10% => 95,500)
        r4 = worker.process_account_tick(aid, 100_000.0, 95_200.0, now_ts=t0 + 15)
        assert "tier_95" in r4["alerts_triggered"]
        assert "soft_lock" in r4["alerts_triggered"]
        assert r4["account"]["is_daily_locked"] is True

        # ProTrader-tagged order should NOT trigger outside trade
        ok_pt = worker.process_execution_event(aid, {
            "execution_type": "ORDER_FILLED",
            "is_server_event": False,
            "closing_order": False,
            "client_order_id": "pt1234567890abcdef123456",
            "label": "PROTRADER",
            "symbol": "EURUSD",
            "side": "buy",
            "volume": 1.0,
        }, now_ts=t0 + 20)
        assert ok_pt["outside_trade"] is False

        # Native cTrader order with no SL while daily locked -> OUTSIDE_TRADE + auto_close_callback
        closed_calls = []
        ext = worker.process_execution_event(
            aid,
            {
                "execution_type": "ORDER_FILLED",
                "is_server_event": False,
                "closing_order": False,
                "client_order_id": "",
                "label": "",
                "symbol": "XAUUSD",
                "side": "sell",
                "volume": 1.0,
                "order_id": "998877",
                "stop_loss": None,
            },
            now_ts=t0 + 25,
            close_all_callback=lambda a, al: closed_calls.append((a["id"], al["symbol"])),
        )
        assert ext["outside_trade"] is True
        assert ext["breach_risk"] is True
        assert ext["auto_closed"] is True
        assert closed_calls == [(aid, "XAUUSD")]

        # Staleness (>45s) triggers disconnect fail-safe & lockout
        flagged = worker.check_staleness(now_ts=t0 + 100.0)
        assert aid in flagged
        disc_acct = store.get_account_by_id(aid)
        assert disc_acct["connection_state"] == "disconnected"
        assert disc_acct["status"] == "disconnected"
        assert any(a["alert_type"] == "prop_disconnect" for a in sent_alerts)

        # Pre-trade evaluation rejects disconnected account
        pre = prop_engine.evaluate_pre_trade_order(
            {"symbol": "EURUSD", "side": "buy", "lots": 0.1, "entry_price": 1.1, "stop_loss": 1.098},
            disc_acct,
        )
        assert pre["decision"] == "BLOCK"
        assert pre["reason_code"] == "STREAM_DISCONNECTED"
    finally:
        os.environ.pop("PROP_ALLOW_TEST_ALERTS", None)


# ── 7. notify.send_user_alert Mute Bypass ───────────────────────────────────
def test_notify_send_user_alert_bypasses_mute_for_critical_prop():
    notify._state["devices"].clear()
    notify._state["acct_seen"] = {}
    while not notify._outbox.empty():
        notify._outbox.get_nowait()

    notify._state["devices"]["dev_prop_1"] = {
        "user": "77",
        "push": {"endpoint": "https://push.example.com/1", "keys": {"p256dh": "k", "auth": "a"}},
        "prefs": {"prop_disconnect": False, "prop_alert": False},
        "seen": [],
    }
    res_normal = notify.send_user_alert("77", "Info", "Muted info", key="k1", alert_type="prop_alert")
    assert res_normal["sent"] is False and res_normal.get("muted") is True

    res_crit = notify.send_user_alert("77", "Disconnected", "Critical", key="k2", alert_type="prop_disconnect")
    assert res_crit["sent"] is True and res_crit["push"] == 1
    job = notify._outbox.get_nowait()
    assert job["title"] == "Disconnected"


# ── 8. FastAPI /api/prop/* Endpoints & CSV Export & GDPR Delete ─────────────
def test_prop_api_endpoints_and_gdpr_delete():
    store = PropStore(os.path.join(_TMPDIR, "api_test.db"))
    app = FastAPI()
    users = {"tok-1": {"id": 42, "email": "trader@example.com", "role": "student"}}

    fake_accounts = types.SimpleNamespace(
        user_from_request=lambda req: users.get(req.cookies.get("pt_session", "")),
        _same_origin=lambda req: None,
    )
    prop_api.mount(app, accounts_mod=fake_accounts, store=store)

    c_anon = TestClient(app, base_url="http://127.0.0.1:8000")
    h_anon = c_anon.get("/api/prop/health")
    assert h_anon.status_code == 200 and h_anon.json()["signed_in"] is False
    assert c_anon.get("/api/prop/presets").status_code == 200
    assert c_anon.get("/api/prop/accounts").status_code == 401

    c = TestClient(app, base_url="http://127.0.0.1:8000")
    c.cookies.set("pt_session", "tok-1")
    h_auth = c.get("/api/prop/health")
    assert h_auth.status_code == 200 and h_auth.json()["signed_in"] is True

    r_create = c.post("/api/prop/accounts", json={
        "preset_id": "THE5ERS_HIGH_STAKES_2STEP",
        "initial_balance": 50_000,
        "profit_target_pct": 10.0,
        "label": "=FormulaTest",
        "broker_type": "practice",
    })
    assert r_create.status_code == 201, r_create.text
    aid = r_create.json()["account"]["id"]
    assert r_create.json()["account"]["profit_target_pct"] == 10.0

    r_list = c.get("/api/prop/accounts")
    assert r_list.status_code == 200
    assert r_list.json()["active_account_id"] == aid

    r_sync = c.post(f"/api/prop/accounts/{aid}/sync", json={
        "balance": 50_500,
        "equity": 50_250,
        "entry_price": 2650.00,
        "sl_price": 2645.00,
        "digits": 2,
    })
    assert r_sync.status_code == 200
    assert r_sync.json()["relative_sl_test"]["passed"] is True
    assert r_sync.json()["relative_sl_test"]["points"] == 500_000

    r_pre = c.post(f"/api/prop/accounts/{aid}/pretrade", json={
        "symbol": "EURUSD",
        "side": "buy",
        "order_type": "market",
        "volume": 0.5,
        "entry_price": 1.10000,
        "stop_loss": 1.09800,
        "digits": 5,
    })
    assert r_pre.status_code == 200
    assert r_pre.json()["decision"] == "ALLOW"

    # Over 1% per-trade risk cap ($502.50 on $50,250 equity -> 2.39 lots at $210/lot) must RESIZE_SUGGESTED
    r_pre_cap = c.post(f"/api/prop/accounts/{aid}/pretrade", json={
        "symbol": "EURUSD",
        "side": "buy",
        "order_type": "market",
        "volume": 10.0,
        "entry_price": 1.10000,
        "stop_loss": 1.09800,
        "digits": 5,
    })
    assert r_pre_cap.status_code == 200
    assert r_pre_cap.json()["decision"] == "RESIZE_SUGGESTED"
    assert r_pre_cap.json()["suggested_lots"] == 2.39
    assert r_pre_cap.json()["suggested_risk_pct"] <= 1.0

    r_sim_disc = c.post(f"/api/prop/accounts/{aid}/simulate", json={"event": "disconnect"})
    assert r_sim_disc.status_code == 200
    assert r_sim_disc.json()["account"]["status"] == "disconnected"

    r_sim_clr = c.post(f"/api/prop/accounts/{aid}/simulate", json={"event": "clear_disconnect"})
    assert r_sim_clr.status_code == 200
    assert r_sim_clr.json()["account"]["status"] == "safe"

    r_sim_ext = c.post(f"/api/prop/accounts/{aid}/simulate", json={"event": "outside_trade", "symbol": "NAS100"})
    assert r_sim_ext.status_code == 200
    assert r_sim_ext.json()["result"]["outside_trade"] is True

    r_sim_roll = c.post(f"/api/prop/accounts/{aid}/simulate", json={"event": "rollover"})
    assert r_sim_roll.status_code == 200
    assert r_sim_roll.json()["result"]["rolled_over"] is True

    r_plan = c.post("/api/prop/planner", json={
        "account_size": 100_000,
        "profit_target_pct": 8.0,
        "daily_loss_pct": 5.0,
        "max_loss_pct": 10.0,
        "risk_per_trade_pct": 0.5,
        "reward_to_risk": 2.0,
        "winrate_pct": 45.0,
        "target_days": 20,
    })
    assert r_plan.status_code == 200
    assert r_plan.json()["target_amount"] == 8_000.0
    assert r_plan.json()["max_consecutive_losses_daily"] == 10

    r_audit = c.get(f"/api/prop/accounts/{aid}/audit")
    assert r_audit.status_code == 200
    assert len(r_audit.json()["events"]) >= 4

    r_csv = c.get(f"/api/prop/accounts/{aid}/audit.csv")
    assert r_csv.status_code == 200
    assert "text/csv" in r_csv.headers["content-type"]
    assert "OUTSIDE_TRADE" in r_csv.text

    # Toggle off/on and GDPR delete
    r_tog = c.post(f"/api/prop/accounts/{aid}/toggle", json={"is_enabled": False})
    assert r_tog.status_code == 200 and r_tog.json()["account"]["is_enabled"] is False

    removed = store.delete_user_data(42)
    assert removed >= 1
    assert store.list_accounts(42) == []


def test_ctrader_prop_hooks_integration():
    from decimal import Decimal as D
    import ctrader_trade as ct

    store = PropStore(os.path.join(_TMPDIR, "hooks_test.db"))
    worker = PropWorker(store)
    acct = store.create_account("u99", {
        "preset_id": "FTMO_2STEP_STANDARD",
        "initial_balance": 100_000.0,
        "broker_account_id": "5551001",
    })
    hooks = prop_api._build_ctrader_hooks(store, worker, ctrader_mod=ct)
    app = FastAPI()
    ct.register_prop_hooks(hooks["gate"], hooks["on_execution"], app=app)

    snap = ct.Account(D("100000"), D("100000"), D("100000"), 0, D("0"), (), "USD")
    res_ok = hooks["gate"]("u99", "5551001", {
        "symbol": "EURUSD",
        "side": "buy",
        "order_type": "market",
        "lots": 1.0,
        "entry_price": 1.10000,
        "stop_loss": 1.09800,
        "digits": 5,
    }, snap=snap)
    assert res_ok is not None
    assert res_ok["decision"] == "ALLOW"

    # Simulate disconnect -> server-side gate must BLOCK
    worker.handle_disconnect(acct["id"], "Test drop")
    res_blk = hooks["gate"]("u99", "5551001", {
        "symbol": "EURUSD",
        "side": "buy",
        "order_type": "market",
        "lots": 1.0,
        "entry_price": 1.10000,
        "stop_loss": 1.09800,
        "digits": 5,
    }, snap=snap)
    assert res_blk is not None
    assert res_blk["decision"] == "BLOCK"
    assert res_blk["reason_code"] == "STREAM_DISCONNECTED"

    hooks["on_execution"]("u99", "5551001", {"state": "filled", "symbol": "EURUSD"})
    events = store.list_audit_events("u99", acct["id"])
    assert any(e["event_type"] == "ORDER_EXECUTION" for e in events)

    # Different cTrader account (personal $204.71 live) must NOT hijack or breach the $100k Prop profile
    other_snap = ct.Account(D("204.71"), D("204.71"), D("204.71"), 0, D("0"), (), "USD")
    res_other = hooks["gate"]("u99", "9998887", {
        "symbol": "BTCUSD",
        "side": "buy",
        "order_type": "market",
        "lots": 0.01,
        "entry_price": 45000.0,
        "stop_loss": None,
        "digits": 2,
    }, snap=other_snap)
    assert res_other is None
    assert hooks["on_execution"]("u99", "9998887", {"state": "filled", "symbol": "BTCUSD"}) is None
    still_acct = store.get_account("u99", acct["id"])
    assert still_acct["balance"] == 100_000.0
    assert still_acct["status"] != "breached"
    assert not any(e.get("payload", {}).get("symbol") == "BTCUSD" for e in store.list_audit_events("u99", acct["id"]))


def test_sync_from_ctrader_state_skips_auto_bind_on_balance_mismatch():
    store = PropStore(os.path.join(_TMPDIR, "sync_mismatch.db"))
    worker = PropWorker(store)
    acct = store.create_account("u10k_m", {
        "preset_id": "FTMO_2STEP_STANDARD",
        "broker_type": "ctrader_live",
        "broker_account_id": "",
        "initial_balance": 10_000.0,
    })
    # A personal $204.71 live account must NOT auto-bind onto an unlinked $10,000 Prop profile
    res = worker.sync_from_ctrader_state(
        uid="u10k_m",
        broker_account_id="8880204",
        live=True,
        state={"balance": 204.71, "equity": 204.71, "positions": []},
        now_ts=1770000000.0,
    )
    assert res == []
    untouched = store.get_account("u10k_m", acct["id"])
    assert untouched["broker_account_id"] == ""
    assert untouched["balance"] == 10_000.0
    assert untouched["status"] == "safe"


def test_process_account_tick_blocks_false_breach_on_scale_mismatch_and_reset_breach():
    store = PropStore(os.path.join(_TMPDIR, "scale_guard.db"))
    worker = PropWorker(store)
    acct = store.create_account("u_scale", {
        "preset_id": "FTMO_2STEP_STANDARD",
        "broker_type": "ctrader_live",
        "broker_account_id": "777000",
        "initial_balance": 10_000.0,
    })
    res = worker.process_account_tick(acct["id"], 204.71, 204.71, now_ts=1770000000.0)
    assert res and res.get("skipped_mismatch") is True
    after = store.get_account("u_scale", acct["id"])
    assert after["is_breached"] is False
    assert after["balance"] == 10_000.0
    events = store.list_audit_events("u_scale", acct["id"])
    assert any(e["event_type"] == "BALANCE_SCALE_MISMATCH" for e in events)

    # Simulate a pre-existing stuck breach row and verify reset_breach restores cleanly
    store.update_telemetry(acct["id"], {"balance": 204.71, "equity": 204.71, "is_breached": True, "is_daily_locked": True, "status": "breached"})
    reset = store.reset_breach("u_scale", acct["id"], disable=True)
    assert reset["is_breached"] is False
    assert reset["is_daily_locked"] is False
    assert reset["is_enabled"] is False
    assert reset["status"] == "safe"
    assert reset["balance"] == 10_000.0


def test_sync_from_ctrader_state_10k_and_external_order():
    store = PropStore(os.path.join(_TMPDIR, "sync10k.db"))
    worker = PropWorker(store)
    acct = store.create_account("u10k", {
        "preset_id": "FTMO_2STEP_STANDARD",
        "broker_type": "ctrader_demo",
        "broker_account_id": "",
        "initial_balance": 10_000.0,
    })
    res = worker.sync_from_ctrader_state(
        uid="u10k",
        broker_account_id="77710000",
        live=False,
        state={
            "balance": 10_000.0,
            "equity": 9_850.0,
            "positions": [
                {"id": "pos-ext-1", "symbol": "XAUUSD", "side": "buy", "lots": 0.25, "fromApp": False}
            ],
        },
        now_ts=1770000000.0,
    )
    assert len(res) == 1
    synced = store.get_account("u10k", acct["id"])
    assert synced["broker_account_id"] == "77710000"
    assert synced["balance"] == 10_000.0
    assert synced["equity"] == 9_850.0
    assert synced["outside_trade_alert"] is not None
    # Re-polling the same external position must NOT spam duplicate OUTSIDE_TRADE events
    worker.sync_from_ctrader_state(
        uid="u10k",
        broker_account_id="77710000",
        live=False,
        state={
            "balance": 10_000.0,
            "equity": 9_860.0,
            "positions": [
                {"id": "pos-ext-1", "symbol": "XAUUSD", "side": "buy", "lots": 0.25, "fromApp": False}
            ],
        },
        now_ts=1770000020.0,
    )
    out_events = [e for e in store.list_audit_events("u10k", acct["id"]) if e["event_type"] == "OUTSIDE_TRADE"]
    assert len(out_events) == 1


def test_protect_the_pass_warnings_and_reflection_unlock():
    store = PropStore(os.path.join(_TMPDIR, "p2.db"))
    worker = PropWorker(store)
    acct = store.create_account("42", {
        "preset_id": "FTMO_2STEP_STANDARD",
        "initial_balance": 10_000.0,
        "safety_buffer_pct": 15.0,
        "max_risk_per_trade_pct": 1.0,
    })
    # 76% of $1,000 target ($760 profit) -> tier protect_pass (<= 0.50% risk)
    worker.process_account_tick(acct["id"], 10_760.0, 10_760.0, now_ts=1770001000.0)
    a75 = store.enrich_account(store.get_account("42", acct["id"]))
    assert a75["protect_the_pass_active"] is True
    assert a75["protect_the_pass_tier"] == "protect_pass"
    assert a75["effective_max_risk_pct"] == 0.5

    # 92% of $1,000 target ($920 profit) -> tier final_stretch (<= 0.25% risk)
    worker.process_account_tick(acct["id"], 10_920.0, 10_920.0, now_ts=1770001100.0)
    a90 = store.enrich_account(store.get_account("42", acct["id"]))
    assert a90["protect_the_pass_tier"] == "final_stretch"
    assert a90["effective_max_risk_pct"] == 0.25

    # 15m pre-news warning & 30m pre-weekend warning
    class _MockEcon:
        def events_between(self, _a, _b):
            return [{"id": "nfp1", "imp": "hi", "title": "US NFP", "cur": "USD", "t": 1770001800.0}]
    nw = prop_engine.check_upcoming_news_warning(
        ["frxEURUSD"], 1770001200.0, {"news_restriction_enabled": True}, econ_mod=_MockEcon(), lead_minutes=15
    )
    assert nw["warning"] is True and nw["minutes_to_event"] == 10

    # Friday 14:40 NY (20m before 15:00 cutoff when buffer_minutes=120) -> weekend warning
    fri_1440_nyc = datetime(2026, 2, 6, 14, 40, 0, tzinfo=ZoneInfo("America/New_York")).timestamp()
    wk = prop_engine.check_weekend_cutoff(fri_1440_nyc, {"weekend_holding_allowed": False}, warn_before_minutes=30)
    assert wk["warning"] is True and wk["restricted"] is False and wk["minutes_to_cutoff"] == 20

    # Test API daily lockout reflection unlock
    class _FakeAccounts:
        @staticmethod
        def user_from_request(_req):
            return {"id": 42, "role": "student", "status": "accepted", "verified": True}
        @staticmethod
        def _same_origin(_req):
            return None

    app = FastAPI()
    prop_api.mount(app, accounts_mod=_FakeAccounts(), store=store)
    c = TestClient(app, base_url="http://127.0.0.1:8000")

    store.update_telemetry(acct["id"], {"is_daily_locked": True, "status": "locked"})
    r_bad = c.post(f"/api/prop/accounts/{acct['id']}/unlock", json={"reflection": "hi"})
    assert r_bad.status_code == 400
    r_ok = c.post(f"/api/prop/accounts/{acct['id']}/unlock", json={"reflection": "Stepping size down to 0.25% per setup."})
    assert r_ok.status_code == 200
    assert r_ok.json()["account"]["is_daily_locked"] is False
    assert any(e["event_type"] == "DAILY_UNLOCK_REFLECTION" for e in store.list_audit_events("42", acct["id"]))


def test_accounts_get_user_by_id():
    import accounts
    with tempfile.TemporaryDirectory(prefix="pt_acc_") as td:
        orig_db = accounts.DB_PATH
        accounts.DB_PATH = os.path.join(td, "acc.db")
        try:
            accounts.init()
            u = accounts.upsert_academy_user({
                "id": 9001,
                "email": "joel@protraderacademy.company",
                "name": "Joel",
                "role": "teacher",
                "status": "accepted",
                "verified": True,
            })
            fetched = accounts.get_user_by_id(u["id"])
            assert fetched is not None and fetched["email"] == "joel@protraderacademy.company"
            assert accounts.get_user_by_id(999999) is None
        finally:
            accounts.DB_PATH = orig_db


