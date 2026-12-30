"""Pure deterministic rule engine for ProTrader Prop Mode.

Zero network or DB I/O; safe to import and unit-test deterministically.
"""
from __future__ import annotations

import math
import re
from datetime import datetime, time as dt_time, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

from prop_presets import DrawdownModel


def _num(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _parse_reset_hms(reset_time: str) -> tuple[int, int, int]:
    parts = str(reset_time or "00:00:00").strip().split(":")
    try:
        h = max(0, min(23, int(parts[0]))) if len(parts) > 0 else 0
        m = max(0, min(59, int(parts[1]))) if len(parts) > 1 else 0
        s = max(0, min(59, int(parts[2]))) if len(parts) > 2 else 0
        return h, m, s
    except (TypeError, ValueError):
        return 0, 0, 0


def _local_trading_day(ts: float, tz: ZoneInfo, h: int, m: int, s: int):
    dt = datetime.fromtimestamp(float(ts), tz=timezone.utc).astimezone(tz)
    shifted = dt - timedelta(hours=h, minutes=m, seconds=s)
    return shifted.date()


def next_reset_timestamp(now_utc_ts: float, tz_name: str, reset_time: str = "00:00:00") -> float:
    """Return the exact UTC epoch timestamp of the next DST-aware daily reset."""
    tz = ZoneInfo(tz_name or "UTC")
    h, m, s = _parse_reset_hms(reset_time)
    day = _local_trading_day(now_utc_ts, tz, h, m, s) + timedelta(days=1)
    nxt_local = datetime.combine(day, dt_time(h, m, s), tzinfo=tz)
    return nxt_local.astimezone(timezone.utc).timestamp()


def recalculate_floors(state: dict[str, Any]) -> dict[str, Any]:
    """Compute daily loss & max drawdown floors across all 5 drawdown models."""
    initial_balance = max(0.01, _num(state.get("initial_balance"), 100_000.0))
    current_balance = _num(state.get("current_balance", state.get("balance")), initial_balance)
    current_equity = _num(state.get("current_equity", state.get("equity")), current_balance)
    day_start_balance = _num(state.get("day_start_balance"), current_balance)
    day_start_equity = _num(state.get("day_start_equity"), day_start_balance)
    hwm_balance = max(_num(state.get("hwm_balance"), initial_balance), initial_balance)
    hwm_equity = max(_num(state.get("hwm_equity"), initial_balance), initial_balance)
    eod_hwm_balance = max(_num(state.get("eod_hwm_balance"), initial_balance), initial_balance)

    daily_loss_pct = max(0.0, _num(state.get("daily_loss_pct"), 5.0))
    max_loss_pct = max(0.0, _num(state.get("max_loss_pct"), 10.0))
    safety_buffer_pct = max(0.0, min(95.0, _num(state.get("safety_buffer_pct"), 20.0)))

    model = str(state.get("drawdown_model") or DrawdownModel.STATIC.value)
    daily_basis = str(state.get("daily_loss_basis") or "day_start_balance")
    amount_basis = str(state.get("daily_loss_amount_basis") or "")

    # 1) Daily loss baseline & limit. "initial_balance" fixes the AMOUNT (5% of a $100,000 account is $5,000 every day); the day's
    #    loss is still counted from where the day began. FundedNext's own example: start a day at $110,000, lose $5,000, and the
    #    account is out at $105,000 (help.fundednext.com article 8019811, read 29 Dec 2026).
    if daily_basis == "initial_balance":
        daily_baseline = day_start_balance
        daily_loss_limit = initial_balance * (daily_loss_pct / 100.0)
    elif daily_basis == "max_of_balance_equity":
        daily_baseline = max(day_start_balance, day_start_equity)
        ref = initial_balance if amount_basis == "initial_balance" else daily_baseline
        daily_loss_limit = ref * (daily_loss_pct / 100.0)
    else:  # day_start_balance
        daily_baseline = day_start_balance
        ref = initial_balance if amount_basis == "initial_balance" else daily_baseline
        daily_loss_limit = ref * (daily_loss_pct / 100.0)

    daily_loss_floor = daily_baseline - daily_loss_limit

    # 2) Overall drawdown floor & updated watermarks
    max_loss_limit = initial_balance * (max_loss_pct / 100.0)
    new_hwm_balance = max(hwm_balance, current_balance, initial_balance)
    new_hwm_equity = max(hwm_equity, current_equity, initial_balance)
    new_eod_hwm_balance = eod_hwm_balance

    if model == DrawdownModel.TRAILING_HWM_BALANCE.value:
        anchor = new_hwm_balance
        max_loss_floor = anchor - max_loss_limit
    elif model == DrawdownModel.TRAILING_HWM_EQUITY.value:
        anchor = new_hwm_equity
        max_loss_floor = anchor - max_loss_limit
    elif model == DrawdownModel.TRAILING_LOCK_AT_INITIAL.value:
        anchor = max(new_hwm_equity, new_hwm_balance)
        max_loss_floor = min(initial_balance, anchor - max_loss_limit)
    elif model == DrawdownModel.EOD_TRAILING.value:
        anchor = new_eod_hwm_balance
        max_loss_floor = anchor - max_loss_limit
    else:  # STATIC
        anchor = initial_balance
        max_loss_floor = initial_balance - max_loss_limit

    # 3) Used, room, and internal safety buffer
    daily_loss_used = max(0.0, daily_baseline - current_equity)
    daily_loss_room = current_equity - daily_loss_floor
    max_loss_used = max(0.0, anchor - current_equity)
    max_loss_room = current_equity - max_loss_floor

    daily_cushion = daily_loss_limit * (safety_buffer_pct / 100.0)
    max_cushion = max_loss_limit * (safety_buffer_pct / 100.0)
    internal_daily_floor = daily_loss_floor + daily_cushion
    internal_max_floor = max_loss_floor + max_cushion

    daily_safety_room = current_equity - internal_daily_floor
    max_safety_room = current_equity - internal_max_floor
    safety_buffer_room = min(daily_safety_room, max_safety_room)

    daily_util_pct = (daily_loss_used / daily_loss_limit * 100.0) if daily_loss_limit > 0 else 0.0
    max_util_pct = (max_loss_used / max_loss_limit * 100.0) if max_loss_limit > 0 else 0.0

    return {
        "drawdown_model": model,
        "daily_loss_basis": daily_basis,
        "daily_baseline": round(daily_baseline, 2),
        "daily_loss_limit": round(daily_loss_limit, 2),
        "daily_loss_floor": round(daily_loss_floor, 2),
        "daily_loss_used": round(daily_loss_used, 2),
        "daily_loss_room": round(daily_loss_room, 2),
        "daily_util_pct": round(daily_util_pct, 2),
        "max_loss_anchor": round(anchor, 2),
        "max_loss_limit": round(max_loss_limit, 2),
        "max_loss_floor": round(max_loss_floor, 2),
        "max_loss_used": round(max_loss_used, 2),
        "max_loss_room": round(max_loss_room, 2),
        "max_util_pct": round(max_util_pct, 2),
        "effective_floor": round(max(daily_loss_floor, max_loss_floor), 2),
        "internal_daily_floor": round(internal_daily_floor, 2),
        "internal_max_floor": round(internal_max_floor, 2),
        "safety_buffer_pct": round(safety_buffer_pct, 2),
        "safety_buffer_room": round(safety_buffer_room, 2),
        "hwm_balance": round(new_hwm_balance, 2),
        "hwm_equity": round(new_hwm_equity, 2),
        "eod_hwm_balance": round(new_eod_hwm_balance, 2),
        "breached": (daily_loss_room <= 0.0) or (max_loss_room <= 0.0),
    }


def evaluate_midnight_rollover(
    account: dict[str, Any],
    now_utc_ts: float,
    rules_config: dict[str, Any],
) -> dict[str, Any]:
    """Perform DST-safe midnight rollover when crossing reset_time in reset_timezone.

    Resets day_start_balance = current_balance and day_start_equity = current_equity,
    preserving any carried floating loss/profit inside current_equity for the new day's
    live equity check. For EOD_TRAILING, updates eod_hwm_balance at rollover.
    """
    tz_name = str(rules_config.get("reset_timezone") or account.get("reset_timezone") or "Europe/Prague")
    reset_time = str(rules_config.get("reset_time") or account.get("reset_time") or "00:00:00")
    tz = ZoneInfo(tz_name)
    h, m, s = _parse_reset_hms(reset_time)

    last_reset_ts = _num(account.get("last_reset_ts"), float(now_utc_ts))
    last_day = _local_trading_day(last_reset_ts, tz, h, m, s)
    curr_day = _local_trading_day(now_utc_ts, tz, h, m, s)
    next_ts = next_reset_timestamp(now_utc_ts, tz_name, reset_time)

    if curr_day <= last_day:
        return {
            "rolled_over": False,
            "trading_date": curr_day.isoformat(),
            "prev_trading_date": last_day.isoformat(),
            "next_reset_ts": next_ts,
            "account_updates": {},
        }

    initial_balance = max(0.01, _num(account.get("initial_balance"), 100_000.0))
    current_balance = _num(account.get("current_balance", account.get("balance")), initial_balance)
    current_equity = _num(account.get("current_equity", account.get("equity")), current_balance)
    prev_start_bal = _num(account.get("day_start_balance"), current_balance)
    prev_day_pnl = current_balance - prev_start_bal

    model = str(rules_config.get("drawdown_model") or account.get("drawdown_model") or DrawdownModel.STATIC.value)
    prev_eod_hwm = max(_num(account.get("eod_hwm_balance"), initial_balance), initial_balance)
    new_eod_hwm = max(prev_eod_hwm, current_balance) if model == DrawdownModel.EOD_TRAILING.value else prev_eod_hwm

    min_prof_pct = rules_config.get("min_profitable_day_pct")
    if min_prof_pct is not None and float(min_prof_pct) > 0:
        day_counted = prev_day_pnl >= (initial_balance * float(min_prof_pct) / 100.0)
    else:
        day_counted = abs(prev_day_pnl) > 1e-6 or bool(account.get("traded_today"))

    trading_days = int(account.get("trading_days_completed") or 0) + (1 if day_counted else 0)
    is_breached = bool(account.get("is_breached"))

    updates = {
        "day_start_balance": round(current_balance, 2),
        "day_start_equity": round(current_equity, 2),
        "eod_hwm_balance": round(new_eod_hwm, 2),
        "is_daily_locked": False if not is_breached else bool(account.get("is_daily_locked")),
        "trading_days_completed": trading_days,
        "last_reset_ts": float(now_utc_ts),
        "traded_today": False,
    }
    return {
        "rolled_over": True,
        "trading_date": curr_day.isoformat(),
        "prev_trading_date": last_day.isoformat(),
        "prev_day_pnl": round(prev_day_pnl, 2),
        "profitable_day_met": bool(day_counted),
        "next_reset_ts": next_ts,
        "account_updates": updates,
    }


def evaluate_consistency(
    daily_profits: list[float] | dict[str, float],
    total_net_profit: float,
    max_best_day_share_pct: Optional[float],
) -> dict[str, Any]:
    """Evaluate Best-Day consistency rule (e.g. Funding Pips 35%, Alpha Capital 40%)."""
    values = list(daily_profits.values()) if isinstance(daily_profits, dict) else list(daily_profits or [])
    pos_days = [float(v) for v in values if _num(v) > 0]
    best_day = max(pos_days, default=0.0)
    net = float(total_net_profit or 0.0)

    if max_best_day_share_pct is None or float(max_best_day_share_pct) <= 0:
        share = (best_day / net * 100.0) if net > 0 else 0.0
        return {
            "enabled": False,
            "compliant": True,
            "best_day_profit": round(best_day, 2),
            "total_net_profit": round(net, 2),
            "share_pct": round(share, 2),
            "cap_pct": None,
            "required_total_profit": None,
            "additional_profit_needed": 0.0,
        }

    cap = float(max_best_day_share_pct)
    if best_day <= 0:
        return {
            "enabled": True,
            "compliant": True,
            "best_day_profit": 0.0,
            "total_net_profit": round(net, 2),
            "share_pct": 0.0,
            "cap_pct": cap,
            "required_total_profit": 0.0,
            "additional_profit_needed": 0.0,
        }

    req_total = best_day / (cap / 100.0)
    if net <= 0:
        share = 100.0
        compliant = False
    else:
        share = (best_day / net) * 100.0
        compliant = share <= (cap + 1e-9)

    return {
        "enabled": True,
        "compliant": compliant,
        "best_day_profit": round(best_day, 2),
        "total_net_profit": round(net, 2),
        "share_pct": round(share, 2),
        "cap_pct": cap,
        "required_total_profit": round(req_total, 2),
        "additional_profit_needed": round(max(0.0, req_total - net), 2),
    }


def calc_relative_sl_points(entry_price: float, sl_price: float, digits: int) -> int:
    """Spotware relativeStopLoss formula: round(round(|entry - sl|, digits) * 100_000),
    aligned cleanly to 10 ** max(0, 5 - digits) to avoid invalid-precision rejections.
    """
    d = max(0, min(8, int(digits)))
    dist = round(abs(float(entry_price) - float(sl_price)), d)
    if dist <= 0:
        return 0
    raw_points = round(dist * 100_000)
    step = 10 ** max(0, 5 - d)
    snapped = int(round(raw_points / step) * step)
    return max(step, snapped)


def _fallback_app_symbol(symbol: str) -> str:
    s = str(symbol or "").strip()
    if s.startswith(("frx", "OTC_", "cry", "WLD")):
        return s
    cleaned = re.sub(r"[^A-Za-z0-9]", "", s.upper())
    for suffix in ("CASH", "RAW", "PRO", "ECN", "STD", "MICRO", "MINI", "M", "I"):
        if len(cleaned) > 6 and cleaned.endswith(suffix):
            cleaned = cleaned[: -len(suffix)]
            break
    if cleaned in ("NAS100", "USTEC", "USTECH100", "US100", "NDX", "NDX100", "OTCNDX"):
        return "frxNAS100"
    if cleaned in ("SPX500", "US500", "SP500"):
        return "frxSPX500"
    if cleaned in ("US30", "DJ30", "WS30"):
        return "frxUS30"
    if cleaned in ("GER40", "DE40", "DAX", "DAX40", "GDAXI"):
        return "OTC_GDAXI"
    if cleaned in ("UK100", "FTSE", "FTSE100"):
        return "OTC_FTSE"
    if re.fullmatch(r"(BTC|ETH|LTC|XRP|SOL)USD", cleaned):
        return "cry" + cleaned
    if re.fullmatch(r"[A-Z]{6}", cleaned):
        return "frx" + cleaned
    return s


def check_news_restriction(
    symbol: str,
    now_ts: float,
    phase_cfg: dict[str, Any],
    econ_mod: Any,
    ctrader_mod: Any = None,
) -> dict[str, Any]:
    """Check if symbol falls inside a high-impact news blackout window."""
    if not phase_cfg or not phase_cfg.get("news_restriction_enabled"):
        return {"restricted": False, "reason": None, "events": [], "currencies": []}
    if econ_mod is None:
        return {"restricted": False, "reason": None, "events": [], "currencies": []}

    app_sym = ""
    if ctrader_mod is not None and hasattr(ctrader_mod, "app_symbol_for"):
        try:
            app_sym = ctrader_mod.app_symbol_for(symbol) or ""
        except Exception:
            app_sym = ""
    if not app_sym:
        app_sym = _fallback_app_symbol(symbol)

    currencies = list(econ_mod.needs(app_sym)) if hasattr(econ_mod, "needs") else []
    if not currencies:
        cleaned = re.sub(r"[^A-Z]", "", str(symbol or "").upper())
        if len(cleaned) >= 6:
            a, b = cleaned[:3], cleaned[3:6]
            currencies = [b] if a in ("XAU", "XAG", "XPT", "XPD") else [a, b]

    if not currencies:
        return {"restricted": False, "reason": None, "events": [], "currencies": []}

    before_min = max(0, int(phase_cfg.get("news_window_minutes_before") or 0))
    after_min = max(0, int(phase_cfg.get("news_window_minutes_after") or 0))
    before_s = before_min * 60
    after_s = after_min * 60

    # Event t blocks now_ts when t - before_s <= now_ts <= t + after_s
    t0 = int(now_ts - after_s)
    t1 = int(now_ts + before_s)
    events = econ_mod.events_between(t0, t1) if hasattr(econ_mod, "events_between") else []
    sources = getattr(econ_mod, "SOURCES", {}) or {}
    cur_set = set(currencies)

    hits = []
    for ev in events:
        if ev.get("imp") != "hi":
            continue
        src = ev.get("src") or ""
        if src in sources and not sources[src].get("drives", True):
            continue
        if ev.get("cur") not in cur_set:
            continue
        ev_t = float(ev.get("t") or 0)
        if (ev_t - before_s) <= now_ts <= (ev_t + after_s):
            hits.append({
                "id": ev.get("id"),
                "title": ev.get("title") or ev.get("series") or "High-impact news",
                "cur": ev.get("cur"),
                "t": ev_t,
            })

    if not hits:
        return {"restricted": False, "reason": None, "events": [], "currencies": currencies}

    first = hits[0]
    reason = (
        f"High-impact {first['cur']} news blackout ({first['title']}, "
        f"-{before_min}m / +{after_min}m window)."
    )
    return {
        "restricted": True,
        "reason": reason,
        "events": hits,
        "currencies": currencies,
    }


def check_upcoming_news_warning(
    symbols: list[str] | str,
    now_ts: float,
    phase_cfg: dict[str, Any],
    econ_mod: Any,
    ctrader_mod: Any = None,
    lead_minutes: int = 15,
) -> dict[str, Any]:
    """Warn traders before a restricted high-impact news window opens (default 15m prior)."""
    if not phase_cfg or not phase_cfg.get("news_restriction_enabled") or econ_mod is None:
        return {"warning": False, "reason": None, "minutes_to_event": None, "event": None}
    sym_list = [symbols] if isinstance(symbols, str) else [str(s) for s in (symbols or []) if s]
    if not sym_list:
        return {"warning": False, "reason": None, "minutes_to_event": None, "event": None}

    cur_set: set[str] = set()
    for sym in sym_list:
        app_sym = ""
        if ctrader_mod is not None and hasattr(ctrader_mod, "app_symbol_for"):
            try:
                app_sym = ctrader_mod.app_symbol_for(sym) or ""
            except Exception:
                app_sym = ""
        if not app_sym:
            app_sym = _fallback_app_symbol(sym)
        if hasattr(econ_mod, "needs"):
            cur_set.update(econ_mod.needs(app_sym))
        if not cur_set:
            cleaned = re.sub(r"^(?:FRX|CRY)", "", re.sub(r"[^A-Z]", "", str(sym or "").upper()))
            if len(cleaned) >= 6:
                a, b = cleaned[:3], cleaned[3:6]
                cur_set.update([b] if a in ("XAU", "XAG", "XPT", "XPD") else [a, b])

    if not cur_set or not hasattr(econ_mod, "events_between"):
        return {"warning": False, "reason": None, "minutes_to_event": None, "event": None}

    before_min = max(0, int(phase_cfg.get("news_window_minutes_before") or 0))
    lead_s = max(before_min + 1, int(lead_minutes)) * 60
    events = econ_mod.events_between(int(now_ts), int(now_ts + lead_s))
    sources = getattr(econ_mod, "SOURCES", {}) or {}
    soonest = None
    for ev in events:
        if ev.get("imp") != "hi":
            continue
        src = ev.get("src") or ""
        if src in sources and not sources[src].get("drives", True):
            continue
        if ev.get("cur") not in cur_set:
            continue
        ev_t = float(ev.get("t") or 0)
        secs_away = ev_t - float(now_ts)
        if (before_min * 60) < secs_away <= lead_s:
            if soonest is None or ev_t < soonest["t"]:
                soonest = {
                    "id": ev.get("id"),
                    "title": ev.get("title") or ev.get("series") or "High-impact news",
                    "cur": ev.get("cur"),
                    "t": ev_t,
                }
    if not soonest:
        return {"warning": False, "reason": None, "minutes_to_event": None, "event": None}
    mins_left = max(1, math.ceil((soonest["t"] - float(now_ts)) / 60.0))
    return {
        "warning": True,
        "minutes_to_event": mins_left,
        "event": soonest,
        "reason": f"{soonest['cur']} high-impact news ({soonest['title']}) in {mins_left}m — prepare positions.",
    }


def check_weekend_cutoff(
    now_ts: float,
    phase_cfg: dict[str, Any],
    tz_name: str = "Europe/Prague",
    buffer_minutes: int = 120,
    warn_before_minutes: int = 30,
) -> dict[str, Any]:
    """Check Friday market-close buffer / weekend restriction and pre-cutoff warning."""
    if not phase_cfg or phase_cfg.get("weekend_holding_allowed", True):
        return {"restricted": False, "warning": False, "minutes_to_cutoff": None, "reason": None}

    ny_tz = ZoneInfo("America/New_York")
    ny_dt = datetime.fromtimestamp(float(now_ts), tz=timezone.utc).astimezone(ny_tz)
    wd = ny_dt.weekday()  # Mon=0 .. Fri=4, Sat=5, Sun=6
    cutoff_minutes = max(0, 17 * 60 - int(buffer_minutes))
    warn_minutes = max(0, cutoff_minutes - int(warn_before_minutes))
    now_minutes = ny_dt.hour * 60 + ny_dt.minute

    restricted = False
    warning = False
    mins_to_cutoff: Optional[int] = None
    if wd == 4 and now_minutes >= cutoff_minutes:
        restricted = True
    elif wd == 4 and warn_minutes <= now_minutes < cutoff_minutes:
        warning = True
        mins_to_cutoff = max(1, cutoff_minutes - now_minutes)
    elif wd == 5:
        restricted = True
    elif wd == 6 and now_minutes < 17 * 60:
        restricted = True

    if not restricted and not warning:
        return {"restricted": False, "warning": False, "minutes_to_cutoff": None, "reason": None}

    local_dt = datetime.fromtimestamp(float(now_ts), tz=timezone.utc).astimezone(ZoneInfo(tz_name or "UTC"))
    if restricted:
        return {
            "restricted": True,
            "warning": False,
            "minutes_to_cutoff": 0,
            "reason": (
                f"Weekend holding is prohibited in this phase (local time "
                f"{local_dt.strftime('%a %H:%M %Z')}; close positions before weekend market break)."
            ),
        }
    return {
        "restricted": False,
        "warning": True,
        "minutes_to_cutoff": mins_to_cutoff,
        "reason": f"Weekend closing window begins in {mins_to_cutoff}m — flatten open swing positions.",
    }


def compute_protect_the_pass(
    account: dict[str, Any],
    rules_cfg: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Protect-the-Pass dynamic risk throttling once trader approaches challenge profit target.

    - >= 90% of Profit Target: throttles max per-trade risk down to <= 0.25%
    - >= 75% of Profit Target: throttles max per-trade risk down to <= 0.50%
    """
    cfg = rules_cfg or (account.get("rules_config") if isinstance(account.get("rules_config"), dict) else {}) or {}
    base_cap = _num(account.get("max_risk_per_trade_pct", cfg.get("max_risk_per_trade_pct")), 1.0)
    enabled = cfg.get("protect_the_pass", account.get("protect_the_pass", True))
    target_pct = cfg.get("profit_target_pct", account.get("profit_target_pct"))
    init_bal = max(1.0, _num(account.get("initial_balance"), 100_000.0))
    bal = _num(account.get("current_balance", account.get("balance")), init_bal)

    if not enabled or target_pct is None or float(target_pct) <= 0:
        return {
            "active": False,
            "tier": "none",
            "effective_max_risk_pct": round(base_cap, 2),
            "base_max_risk_pct": round(base_cap, 2),
            "progress_pct": None,
            "reason": None,
        }

    target_amt = init_bal * (float(target_pct) / 100.0)
    progress = max(0.0, ((bal - init_bal) / max(1e-9, target_amt)) * 100.0)
    if progress >= 90.0:
        eff = min(base_cap, 0.25)
        return {
            "active": True,
            "tier": "final_stretch",
            "effective_max_risk_pct": round(eff, 2),
            "base_max_risk_pct": round(base_cap, 2),
            "progress_pct": round(progress, 2),
            "reason": f"Protect-the-Pass ({progress:.0f}% to target): max risk throttled to {eff:.2f}% per trade.",
        }
    if progress >= 75.0:
        eff = min(base_cap, 0.50)
        return {
            "active": True,
            "tier": "protect_pass",
            "effective_max_risk_pct": round(eff, 2),
            "base_max_risk_pct": round(base_cap, 2),
            "progress_pct": round(progress, 2),
            "reason": f"Protect-the-Pass ({progress:.0f}% to target): max risk throttled to {eff:.2f}% per trade.",
        }
    return {
        "active": False,
        "tier": "none",
        "effective_max_risk_pct": round(base_cap, 2),
        "base_max_risk_pct": round(base_cap, 2),
        "progress_pct": round(progress, 2),
        "reason": None,
    }


def evaluate_pre_trade_order(
    order: dict[str, Any],
    account: dict[str, Any],
    open_positions_worst_case_risk: float = 0.0,
    safety_buffer_pct: float = 20.0,
    slippage_buffer_multiplier: float = 1.05,
    rules_context: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Evaluate a proposed order against Prop Mode safety buffers and firm rules."""
    ctx = dict(rules_context or {})
    now_ts = _num(ctx.get("now_ts"), datetime.now(timezone.utc).timestamp())

    floors = recalculate_floors({**account, "safety_buffer_pct": safety_buffer_pct})
    entry_price = _num(order.get("entry_price"), 0.0)
    stop_loss = order.get("stop_loss")
    sl_val = _num(stop_loss, 0.0) if stop_loss not in (None, "") else None
    digits = max(0, min(8, int(order.get("digits", 5))))
    sl_points = calc_relative_sl_points(entry_price, sl_val, digits) if (entry_price > 0 and sl_val and sl_val > 0) else 0

    def _block(code: str, msg: str, worst_loss: float = 0.0, rem_after: Optional[float] = None) -> dict[str, Any]:
        rem = floors["safety_buffer_room"] - float(open_positions_worst_case_risk or 0.0) if rem_after is None else rem_after
        return {
            "decision": "BLOCK",
            "reason_code": code,
            "message": msg,
            "worst_case_loss": round(worst_loss, 2),
            "remaining_buffer_after_loss": round(rem, 2),
            "suggested_lots": 0.0,
            "suggested_risk_pct": 0.0,
            "relative_stop_loss_points": sl_points,
            "floors": floors,
        }

    conn_state = str(account.get("connection_state") or "connected").lower()
    status = str(account.get("status") or "").lower()
    if conn_state == "disconnected" or status == "disconnected" or account.get("is_disconnected"):
        return _block(
            "STREAM_DISCONNECTED",
            "Fail-safe active: broker stream is disconnected. Reconnect before opening new trades (closing positions remains permitted).",
        )

    if bool(account.get("is_breached")) or status == "breached" or floors["breached"]:
        return _block(
            "ACCOUNT_BREACHED",
            "Prop account drawdown limit has been breached. New entries are blocked.",
        )

    if bool(account.get("is_daily_locked")) or status == "locked":
        return _block(
            "DAILY_LOCKOUT",
            "Daily soft-lock is active until the next daily reset. New entries are blocked (closing positions remains permitted).",
        )

    tilt_until = _num(ctx.get("tilt_cooldown_until", account.get("tilt_cooldown_until")), 0.0)
    if tilt_until > now_ts:
        mins = max(1, math.ceil((tilt_until - now_ts) / 60.0))
        return _block(
            "TILT_COOLDOWN",
            f"Behavioral Tilt Guard cooldown is active for ~{mins} min. Pause before placing another order.",
        )

    if sl_val is None or sl_val <= 0:
        return _block(
            "MISSING_STOP_LOSS",
            "A protective Stop Loss is required in Prop Mode before calculating risk or sending an order.",
        )

    side = str(order.get("side") or "").lower()
    if entry_price > 0:
        if side == "buy" and sl_val >= entry_price:
            return _block(
                "INVALID_STOP_LOSS_DIRECTION",
                "For a Buy order, Stop Loss must sit strictly below the entry price.",
            )
        if side == "sell" and sl_val <= entry_price:
            return _block(
                "INVALID_STOP_LOSS_DIRECTION",
                "For a Sell order, Stop Loss must sit strictly above the entry price.",
            )

    phase_cfg = ctx.get("phase_cfg") or account.get("phase_cfg") or {}
    if phase_cfg:
        news_res = check_news_restriction(
            str(order.get("symbol") or ""),
            now_ts,
            phase_cfg,
            ctx.get("econ_mod"),
            ctx.get("ctrader_mod"),
        )
        if news_res["restricted"]:
            return _block("NEWS_BLACKOUT", str(news_res["reason"]))

        tz_name = str(ctx.get("tz_name") or account.get("reset_timezone") or "Europe/Prague")
        wk_res = check_weekend_cutoff(
            now_ts,
            phase_cfg,
            tz_name=tz_name,
            buffer_minutes=int(ctx.get("weekend_buffer_minutes", 120)),
        )
        if wk_res["restricted"]:
            return _block("WEEKEND_HOLDING_RESTRICTED", str(wk_res["reason"]))

    remaining_before = floors["safety_buffer_room"] - float(open_positions_worst_case_risk or 0.0)
    if remaining_before <= 0:
        return _block(
            "SAFETY_BUFFER_EXHAUSTED",
            "Internal safety buffer is exhausted after accounting for open-position stop risk. Close or reduce risk first.",
            rem_after=remaining_before,
        )

    # Calculate per-lot worst-case loss including slippage buffer + round-turn commission
    requested_lots = _num(
        order.get("lots") if order.get("lots") is not None else order.get("volume"),
        0.01,
    )
    requested_lots = max(0.0, requested_lots)

    if order.get("sl_pips") is not None:
        sl_pips = max(0.0, _num(order.get("sl_pips"), 0.0))
    elif entry_price > 0:
        pip_size = _num(order.get("pip_size"), 0.01 if digits in (2, 3) else 0.0001)
        sl_pips = abs(entry_price - sl_val) / max(pip_size, 1e-9)
    else:
        sl_pips = 0.0

    pip_val = max(0.0, _num(order.get("pip_value_per_lot"), 10.0))
    comm_rt = max(0.0, _num(order.get("commission_per_lot_round_turn"), 0.0))
    mult = max(1.0, float(slippage_buffer_multiplier or 1.0))

    if order.get("loss_per_lot") is not None:
        risk_per_lot = max(0.0, _num(order.get("loss_per_lot"), 0.0)) * mult + comm_rt
    else:
        risk_per_lot = (sl_pips * pip_val * mult) + comm_rt

    if risk_per_lot <= 0:
        return _block(
            "INVALID_STOP_LOSS_DIRECTION",
            "Stop loss distance must be greater than zero to compute worst-case loss.",
        )

    worst_case_loss = requested_lots * risk_per_lot
    equity = max(1.0, _num(account.get("current_equity", account.get("equity")), account.get("initial_balance", 100_000.0)))

    # Optional per-trade risk cap from rules_context / account (+ Protect-the-Pass dynamic throttle)
    base_max_pct = ctx.get("max_risk_per_trade_pct")
    ptp = compute_protect_the_pass(
        {**account, "max_risk_per_trade_pct": base_max_pct if base_max_pct is not None else 1.0},
        {**(phase_cfg or {}), **(account.get("rules_config") if isinstance(account.get("rules_config"), dict) else {})},
    )
    max_trade_pct = ptp["effective_max_risk_pct"] if ptp["active"] else base_max_pct
    if max_trade_pct is not None and float(max_trade_pct) > 0:
        cap_usd = equity * (float(max_trade_pct) / 100.0)
        effective_budget = min(remaining_before, cap_usd)
    else:
        effective_budget = remaining_before

    rem_after = remaining_before - worst_case_loss
    min_lot = max(0.001, _num(order.get("min_lot_size"), 0.01))
    lot_step = max(0.001, _num(order.get("lot_step"), 0.01))

    if worst_case_loss <= effective_budget + 1e-6:
        return {
            "decision": "ALLOW",
            "reason_code": "OK",
            "message": (
                f"Trade fits within safety buffer (worst-case ${worst_case_loss:,.2f} incl. "
                f"{round((mult - 1) * 100)}% slippage cushion; ${rem_after:,.2f} buffer remaining)."
            ),
            "worst_case_loss": round(worst_case_loss, 2),
            "remaining_buffer_after_loss": round(rem_after, 2),
            "suggested_lots": round(requested_lots, 4),
            "suggested_risk_pct": round(worst_case_loss / equity * 100.0, 2),
            "relative_stop_loss_points": sl_points,
            "floors": floors,
        }

    raw_max_lots = effective_budget / risk_per_lot
    steps = math.floor((raw_max_lots - min_lot + 1e-12) / lot_step)
    if raw_max_lots < min_lot - 1e-12 or steps < 0:
        min_lot_loss = min_lot * risk_per_lot
        return _block(
            "EXCEEDS_BUFFER_EVEN_AT_MIN_LOT",
            (
                f"Even minimum {min_lot:.2f} lot risks ${min_lot_loss:,.2f}, exceeding your "
                f"remaining ${effective_budget:,.2f} safety buffer. Tighten stop or wait for reset."
            ),
            worst_loss=worst_case_loss,
            rem_after=rem_after,
        )

    suggested_lots = round(min_lot + steps * lot_step, 4)
    suggested_loss = suggested_lots * risk_per_lot
    return {
        "decision": "RESIZE_SUGGESTED",
        "reason_code": "EXCEEDS_SAFETY_BUFFER",
        "message": (
            f"{requested_lots:.2f} lots risks ${worst_case_loss:,.2f}, exceeding your "
            f"${effective_budget:,.2f} buffer. Resize to {suggested_lots:.2f} lots "
            f"(${suggested_loss:,.2f} worst-case risk)."
        ),
        "worst_case_loss": round(worst_case_loss, 2),
        "remaining_buffer_after_loss": round(remaining_before - suggested_loss, 2),
        "suggested_lots": suggested_lots,
        "suggested_risk_pct": round(suggested_loss / equity * 100.0, 2),
        "relative_stop_loss_points": sl_points,
        "floors": floors,
    }


def classify_status(
    account: dict[str, Any],
    floors: dict[str, Any],
    now_ts: float,
    stale_after_s: float = 45.0,
) -> str:
    """Classify Prop account status: disconnected|breached|locked|danger|caution|safe."""
    conn_state = str(account.get("connection_state") or "connected").lower()
    last_sync = account.get("last_sync_ts")
    is_stale = (
        last_sync is not None
        and _num(last_sync, 0.0) > 0
        and (float(now_ts) - _num(last_sync, 0.0)) > float(stale_after_s)
        and conn_state != "practice"
    )
    if conn_state == "disconnected" or bool(account.get("is_disconnected")) or is_stale:
        return "disconnected"
    if bool(account.get("is_breached")) or bool(floors.get("breached")):
        return "breached"
    if bool(account.get("is_daily_locked")):
        return "locked"

    util = max(_num(floors.get("daily_util_pct"), 0.0), _num(floors.get("max_util_pct"), 0.0))
    if util >= 85.0 or _num(floors.get("safety_buffer_room"), 1.0) <= 0.0:
        return "danger"
    if util >= 70.0:
        return "caution"
    return "safe"


def single_action_coach_tip(
    account: dict[str, Any],
    floors: dict[str, Any],
    rules_ctx: Optional[dict[str, Any]] = None,
) -> str:
    """Return one clear, actionable coach tip matched to current account state."""
    ctx = rules_ctx or {}
    status = str(account.get("status") or "safe")
    if status == "disconnected":
        return "Reconnect your broker feed before opening new risk."
    if status == "breached":
        return "Account breached a hard drawdown floor. Stop trading and verify firm dashboard."
    if status == "locked":
        return "Daily soft-lock is active. Step away until the daily reset clock hits 00:00."
    if ctx.get("outside_trade_alert"):
        return "Outside trade detected from cTrader — verify Stop Loss and buffer immediately."
    if ctx.get("news_restricted"):
        return "High-impact news blackout active on selected symbol. Wait until window clears."
    if ctx.get("weekend_restricted"):
        return "Weekend close buffer active — flatten positions before market break."
    if ctx.get("news_warning"):
        return str(ctx["news_warning"])
    if ctx.get("weekend_warning"):
        return str(ctx["weekend_warning"])
    if ctx.get("protect_the_pass_reason"):
        return str(ctx["protect_the_pass_reason"])
    if status == "danger":
        return f"Only ${floors['safety_buffer_room']:,.0f} safety buffer left — cut size by 50% or pause today."
    if status == "caution":
        return f"Drawdown above 70% threshold (${floors['daily_loss_room']:,.0f} daily room left) — cap next trade at 0.25% risk."
    days_done = int(account.get("trading_days_completed") or 0)
    min_days = int(ctx.get("min_trading_days") or 0)
    if min_days > 0 and days_done < min_days:
        return f"Keep risk <=0.5% per setup ({days_done}/{min_days} minimum trading days completed)."
    return "Buffers healthy — stick to A+ setups with mandatory Stop Loss."


def compute_challenge_plan(params: dict[str, Any]) -> dict[str, Any]:
    """Calculate realistic challenge pacing & risk-of-ruin metrics."""
    account_size = max(100.0, _num(params.get("account_size"), 100_000.0))
    profit_target_pct = max(0.5, _num(params.get("profit_target_pct"), 10.0))
    daily_loss_pct = max(0.5, _num(params.get("daily_loss_pct"), 5.0))
    max_loss_pct = max(0.5, _num(params.get("max_loss_pct"), 10.0))
    risk_per_trade_pct = max(0.05, min(5.0, _num(params.get("risk_per_trade_pct"), 0.5)))
    reward_to_risk = max(0.25, _num(params.get("reward_to_risk"), 2.0))
    winrate_pct = max(5.0, min(95.0, _num(params.get("winrate_pct"), 45.0)))
    target_days = max(1, int(_num(params.get("target_days"), 20)))

    target_amount = account_size * (profit_target_pct / 100.0)
    risk_per_trade_usd = account_size * (risk_per_trade_pct / 100.0)
    max_consec_daily = int(math.floor(daily_loss_pct / risk_per_trade_pct))
    max_consec_overall = int(math.floor(max_loss_pct / risk_per_trade_pct))

    p_win = winrate_pct / 100.0
    expected_r = (p_win * reward_to_risk) - ((1.0 - p_win) * 1.0)
    target_r = profit_target_pct / risk_per_trade_pct
    est_trades = math.ceil(target_r / expected_r) if expected_r > 0.01 else None
    req_winrate = (1.0 / (1.0 + reward_to_risk)) * 100.0
    daily_target_usd = target_amount / target_days

    warnings: list[str] = []
    if expected_r <= 0:
        warnings.append("Negative expectancy at current winrate and R:R; increase R:R or selectivity.")
    if max_consec_daily < 5:
        warnings.append(f"Only {max_consec_daily} consecutive losses hit your daily limit; consider <=0.5% risk.")
    if risk_per_trade_pct > 1.0:
        warnings.append("Risk >1% per trade elevates challenge fail rate during losing streaks.")

    return {
        "account_size": round(account_size, 2),
        "target_amount": round(target_amount, 2),
        "risk_per_trade_usd": round(risk_per_trade_usd, 2),
        "max_consecutive_losses_daily": max_consec_daily,
        "max_consecutive_losses_overall": max_consec_overall,
        "expected_r_per_trade": round(expected_r, 3),
        "estimated_trades_needed": est_trades,
        "required_winrate_pct": round(req_winrate, 1),
        "daily_target_usd": round(daily_target_usd, 2),
        "warnings": warnings,
    }


def detect_cross_account_conflicts(
    accounts: list[dict[str, Any]],
    open_positions_by_acct: Optional[dict[str, list[dict[str, Any]]]] = None,
) -> list[dict[str, Any]]:
    """Detect opposite-side hedging or same-symbol simultaneous positions across accounts."""
    pos_map = open_positions_by_acct or {}
    by_symbol: dict[str, list[tuple[dict[str, Any], dict[str, Any]]]] = {}
    for acct in accounts:
        aid = str(acct.get("id") or "")
        positions = pos_map.get(aid) or acct.get("open_positions") or []
        for p in positions:
            sym = re.sub(r"[^A-Z0-9]", "", str(p.get("symbol") or "").upper())
            if sym:
                by_symbol.setdefault(sym, []).append((acct, p))

    conflicts: list[dict[str, Any]] = []
    for sym, entries in by_symbol.items():
        if len(entries) < 2:
            continue
        sides = {str(p.get("side") or "").lower() for _, p in entries}
        acct_ids = [str(a.get("id")) for a, _ in entries]
        firms = {str(a.get("firm") or "") for a, _ in entries}
        if "buy" in sides and "sell" in sides:
            conflicts.append({
                "type": "CROSS_ACCOUNT_HEDGING",
                "severity": "critical",
                "symbol": sym,
                "account_ids": acct_ids,
                "message": (
                    f"Opposite BUY/SELL exposure detected on {sym} across accounts "
                    f"({', '.join(acct_ids)}). Most prop firms ban cross-account hedging."
                ),
            })
        elif len(set(acct_ids)) > 1 and len(firms) == 1:
            conflicts.append({
                "type": "DUPLICATE_SYMBOL_SAME_FIRM",
                "severity": "warning",
                "symbol": sym,
                "account_ids": acct_ids,
                "message": (
                    f"Simultaneous {next(iter(sides), '').upper()} exposure on {sym} across "
                    f"multiple {next(iter(firms))} accounts — check max allocation & copy-trading rules."
                ),
            })
    return conflicts
