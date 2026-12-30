"""Versioned 2026 Prop Firm Presets & Drawdown Models for ProTrader Prop Mode.

Verified 2026-12-16 against official firm rulebooks (FTMO, Funding Pips,
Alpha Capital Group, FundedNext, The5ers). App-calculated helpers are an
assistive guardrail layer; firm server records remain the sole official
authority.
"""
from __future__ import annotations

from copy import deepcopy
from enum import Enum
from typing import Any, Optional

VERIFIED_AT = "2026-12-16"
VERSION_TAG = "2026.12"


class DrawdownModel(str, Enum):
    STATIC = "STATIC"
    TRAILING_HWM_BALANCE = "TRAILING_HWM_BALANCE"
    TRAILING_HWM_EQUITY = "TRAILING_HWM_EQUITY"
    TRAILING_LOCK_AT_INITIAL = "TRAILING_LOCK_AT_INITIAL"
    EOD_TRAILING = "EOD_TRAILING"


ALL_DRAWDOWN_MODELS = tuple(m.value for m in DrawdownModel)
VALID_DAILY_LOSS_BASES = ("day_start_balance", "initial_balance", "max_of_balance_equity")
VALID_PHASES = ("phase_1", "phase_2", "funded")


PRESETS: dict[str, dict[str, Any]] = {
    "FTMO_2STEP_STANDARD": {
        "id": "FTMO_2STEP_STANDARD",
        "firm_id": "ftmo",
        "firm": "FTMO",
        "program": "2-Step Standard",
        "reset_timezone": "Europe/Prague",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "day_start_balance",
        "daily_loss_amount_basis": "initial_balance",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "allowed_personal_only_avoid_3p_signal_overlap",
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": False,
        "notes": (
            "Daily loss amount = 5% of initial balance subtracted from 00:00 "
            "Europe/Prague balance baseline (live equity checked). Funded news ban "
            "covers SL/TP/pending fills (+/-2 min). US clients routed via "
            "ftmo.oanda.com (MT5/OANDA only, no cTrader)."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 10.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 4,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 4,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": None,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": False,
            },
        },
    },
    "FTMO_2STEP_SWING": {
        "id": "FTMO_2STEP_SWING",
        "firm_id": "ftmo",
        "firm": "FTMO",
        "program": "2-Step Swing",
        "reset_timezone": "Europe/Prague",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "day_start_balance",
        "daily_loss_amount_basis": "initial_balance",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "allowed_personal_only_avoid_3p_signal_overlap",
        "max_leverage": 30,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": False,
        "notes": (
            "1:30 max leverage; news trading and weekend holding permitted in all phases. "
            "cTrader not supported for US residents."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 10.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 4,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 4,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
        },
    },
    "FUNDINGPIPS_2STEP_STANDARD": {
        "id": "FUNDINGPIPS_2STEP_STANDARD",
        "firm_id": "fundingpips",
        "firm": "Funding Pips",
        "program": "2-Step Standard",
        "reset_timezone": "Europe/Athens",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "max_of_balance_equity",
        "daily_loss_amount_basis": "daily_baseline",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "risk_manager_allowed_3p_auto_ea_banned_personal_requires_source",
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": False,
        "notes": (
            "Daily loss = 5% of max(day_start_balance, day_start_equity). Master 35% "
            "consistency applies to On-Demand/Monthly payout cycles. Master news +/-5m "
            "soft breach and no weekend holding unless Swing Add-on."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 8.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": 35.0,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 5,
                "news_window_minutes_after": 5,
                "weekend_holding_allowed": False,
            },
        },
    },
    "ALPHA_PRO_10_2STEP": {
        "id": "ALPHA_PRO_10_2STEP",
        "firm_id": "alphacapital",
        "firm": "Alpha Capital Group",
        "program": "Alpha Pro 10% (2-Step)",
        "reset_timezone": "Europe/Athens",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "day_start_balance",
        "daily_loss_amount_basis": "daily_baseline",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "allowed_within_risk_and_news_rules",
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": False,
        "notes": (
            "Reset baseline is day-start balance (prior floating equity ignored), "
            "but live equity triggers hard breach. Qualified accounts enforce 40% "
            "Best Day consistency, +/-5m news window, and no weekend holding."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 10.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": 40.0,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 5,
                "news_window_minutes_after": 5,
                "weekend_holding_allowed": False,
            },
        },
    },
    "FUNDEDNEXT_STELLAR_2STEP": {
        "id": "FUNDEDNEXT_STELLAR_2STEP",
        "firm_id": "fundednext",
        "firm": "FundedNext",
        "program": "Stellar 2-Step",
        "reset_timezone": "Europe/Athens",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "initial_balance",
        "daily_loss_amount_basis": "initial_balance",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "prohibited_auto_bots_on_ctrader_manual_execution_only",
        "max_ctrader_allocation_usd": 50000,
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": False,
        "notes": (
            "cTrader accounts capped at <=$50K and strictly prohibit automated EAs/bots "
            "(manual execution only). Funded +/-5m news window applies 40% profit rule. "
            "Weekend holding permitted across all phases."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 8.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 5,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 5,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 0,
                "news_window_minutes_after": 0,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": None,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 5,
                "news_window_minutes_after": 5,
                "weekend_holding_allowed": True,
            },
        },
    },
    "THE5ERS_HIGH_STAKES_2STEP": {
        "id": "THE5ERS_HIGH_STAKES_2STEP",
        "firm_id": "the5ers",
        "firm": "The5ers",
        "program": "High Stakes (2-Step)",
        "reset_timezone": "Europe/Athens",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "max_of_balance_equity",
        "daily_loss_amount_basis": "daily_baseline",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": True,
        "us_ctrader_supported": False,
        "api_bot_policy": "allowed_within_news_and_arbitrage_rules",
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable_target": True,
        "notes": (
            "P1 target defaults to 8% (editable to 10% for newer High Stakes variants). "
            "Requires 3 profitable days (>=0.5% closed profit/day). News +/-2m blackout "
            "applies to ALL phases (Challenge & Funded). Weekend holding allowed."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 8.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "min_profitable_day_pct": 0.5,
                "consistency_cap_pct": None,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "min_profitable_day_pct": 0.5,
                "consistency_cap_pct": None,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "min_profitable_day_pct": None,
                "consistency_cap_pct": None,
                "news_restriction_enabled": True,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
        },
    },
    "CUSTOM_PROP": {
        "id": "CUSTOM_PROP",
        "firm_id": "custom",
        "firm": "Custom",
        "program": "Custom Prop Rules",
        "reset_timezone": "Europe/Prague",
        "reset_time": "00:00:00",
        "drawdown_model": DrawdownModel.STATIC.value,
        "daily_loss_basis": "day_start_balance",
        "daily_loss_amount_basis": "daily_baseline",
        "equity_based_loss_check": True,
        "include_floating_swaps_fees": True,
        "us_restricted": False,
        "us_ctrader_supported": False,
        "api_bot_policy": "custom",
        "max_leverage": 100,
        "verified_at": VERIFIED_AT,
        "version_tag": VERSION_TAG,
        "editable": True,
        "editable_target": True,
        "supported_drawdown_models": list(ALL_DRAWDOWN_MODELS),
        "notes": (
            "Fully customizable rule template supporting all 5 drawdown models "
            "(STATIC, TRAILING_HWM_BALANCE, TRAILING_HWM_EQUITY, "
            "TRAILING_LOCK_AT_INITIAL, EOD_TRAILING) and custom reset clocks. "
            "Suitable for demo practice or custom firm rules."
        ),
        "phases": {
            "phase_1": {
                "profit_target_pct": 8.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
            "phase_2": {
                "profit_target_pct": 5.0,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 3,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
            "funded": {
                "profit_target_pct": None,
                "daily_loss_pct": 5.0,
                "max_loss_pct": 10.0,
                "min_trading_days": 0,
                "consistency_cap_pct": None,
                "news_restriction_enabled": False,
                "news_window_minutes_before": 2,
                "news_window_minutes_after": 2,
                "weekend_holding_allowed": True,
            },
        },
    },
}


def get_preset(preset_id: str) -> Optional[dict[str, Any]]:
    p = PRESETS.get(str(preset_id or "").strip().upper())
    return deepcopy(p) if p else None


def list_presets() -> list[dict[str, Any]]:
    return [deepcopy(v) for v in PRESETS.values()]


# What a trader may set for a phase, with the range that makes sense. None is a real answer only where a rule can be absent.
_PHASE_NUMBERS: dict[str, tuple[float, float]] = {
    "profit_target_pct": (0.0, 100.0),
    "daily_loss_pct": (0.1, 100.0),
    "max_loss_pct": (0.1, 100.0),
    "min_trading_days": (0, 365),
    "min_profitable_day_pct": (0.0, 100.0),
    "consistency_cap_pct": (1.0, 100.0),
    "news_window_minutes_before": (0, 240),
    "news_window_minutes_after": (0, 240),
}
_PHASE_MAY_BE_NONE = ("profit_target_pct", "min_profitable_day_pct", "consistency_cap_pct")
_PHASE_SWITCHES = ("news_restriction_enabled", "weekend_holding_allowed")
_NEWS_WINDOW = ("news_window_minutes_before", "news_window_minutes_after")


def _apply_phase_choices(phase_cfg: dict[str, Any], chosen: Any, from_form: bool = False) -> None:
    """Write the trader's own phase settings over the preset's. Anything unreadable leaves the preset's value.

    The form has no box for the news window: it saves whatever the phase opened first had, often 0 minutes. So a window from the form
    can make the firm's blackout longer, never shorter."""
    if not isinstance(chosen, dict):
        return
    for key, (low, high) in _PHASE_NUMBERS.items():
        if key not in chosen:
            continue
        val = chosen[key]
        if val is None or val == "":
            if key in _PHASE_MAY_BE_NONE:
                phase_cfg[key] = None
            continue
        try:
            number = float(val)
        except (TypeError, ValueError):
            continue
        if isinstance(val, bool) or number != number:
            continue
        number = max(low, min(high, number))
        if from_form and key in _NEWS_WINDOW:
            number = max(number, float(phase_cfg.get(key) or 0))
        phase_cfg[key] = int(number) if isinstance(low, int) else number
    for key in _PHASE_SWITCHES:
        if key in chosen and chosen[key] is not None:
            phase_cfg[key] = bool(chosen[key])


def resolve_account_rules(
    preset_id: str,
    phase: str = "phase_1",
    overrides: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Merge a versioned preset, selected phase, and per-account overrides."""
    base = get_preset(preset_id) or get_preset("CUSTOM_PROP")
    assert base is not None
    ph = phase if phase in VALID_PHASES else "phase_1"
    phase_cfg = deepcopy(base["phases"][ph])
    ov = dict(overrides or {})

    # Allow overrides on top-level rules and current phase fields.
    drawdown_model = str(ov.get("drawdown_model") or base["drawdown_model"])
    if drawdown_model not in ALL_DRAWDOWN_MODELS:
        drawdown_model = base["drawdown_model"]

    daily_loss_basis = str(ov.get("daily_loss_basis") or base["daily_loss_basis"])
    if daily_loss_basis not in VALID_DAILY_LOSS_BASES:
        daily_loss_basis = base["daily_loss_basis"]

    daily_loss_amount_basis = str(
        ov.get("daily_loss_amount_basis") or base.get("daily_loss_amount_basis") or "daily_baseline"
    )
    reset_timezone = str(ov.get("reset_timezone") or base["reset_timezone"])
    reset_time = str(ov.get("reset_time") or base["reset_time"])

    # The setup form sends the whole rulebook with the limits typed into the chosen phase. Until Dec 2026 only top-level values were
    # read here, so a typed 3% daily limit was kept on file while the guard went on using the preset's 5%.
    typed = ov.get("phases")
    _apply_phase_choices(phase_cfg, typed.get(ph) if isinstance(typed, dict) else None, from_form=True)
    _apply_phase_choices(phase_cfg, ov)

    max_risk_per_trade_pct = ov.get("max_risk_per_trade_pct")
    if max_risk_per_trade_pct is not None:
        max_risk_per_trade_pct = max(0.05, min(5.0, float(max_risk_per_trade_pct)))
    else:
        max_risk_per_trade_pct = 1.0

    return {
        "preset_id": base["id"],
        "firm": base["firm"],
        "program": base["program"],
        "phase": ph,
        "verified_at": base["verified_at"],
        "version_tag": base["version_tag"],
        "drawdown_model": drawdown_model,
        "daily_loss_basis": daily_loss_basis,
        "daily_loss_amount_basis": daily_loss_amount_basis,
        "reset_timezone": reset_timezone,
        "reset_time": reset_time,
        "equity_based_loss_check": bool(ov.get("equity_based_loss_check", base["equity_based_loss_check"])),
        "include_floating_swaps_fees": bool(ov.get("include_floating_swaps_fees", base["include_floating_swaps_fees"])),
        "us_restricted": bool(base["us_restricted"]),
        "us_ctrader_supported": bool(base["us_ctrader_supported"]),
        "api_bot_policy": base["api_bot_policy"],
        "max_ctrader_allocation_usd": base.get("max_ctrader_allocation_usd"),
        "max_risk_per_trade_pct": max_risk_per_trade_pct,
        "phase_cfg": phase_cfg,
        **phase_cfg,
    }
