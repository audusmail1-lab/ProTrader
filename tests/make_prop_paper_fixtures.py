"""Writes tests/fixtures_prop_paper.json: random Paper histories, with the answers of the server's own rule engine (prop_engine.py).
And tests/fixtures_prop_rules.json: what decides a result in each firm's rules (prop_presets.py), for the copy the page starts from.

    python3 tests/make_prop_paper_fixtures.py

The page counts a practice challenge with static/prop-paper.js. These answers are what it has to match (tests/prop-paper.test.cjs), and
tests/test_prop_paper.py checks that the engine still gives them.
"""
from __future__ import annotations

import json
import os
import random
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import prop_engine  # noqa: E402
import prop_presets  # noqa: E402

OUT = os.path.join(HERE, "fixtures_prop_paper.json")
RULES = os.path.join(HERE, "fixtures_prop_rules.json")
MODELS = ("STATIC", "TRAILING_HWM_BALANCE", "TRAILING_HWM_EQUITY", "TRAILING_LOCK_AT_INITIAL", "EOD_TRAILING")
BASES = (("day_start_balance", "initial_balance"), ("day_start_balance", "daily_baseline"), ("initial_balance", "initial_balance"), ("max_of_balance_equity", "daily_baseline"))
ZONES = ("Europe/Prague", "Europe/Athens", "America/New_York", "UTC", "Asia/Kolkata", "Africa/Lagos")


def engine_answer(case: dict) -> dict:
    """Runs one history through the server's engine: a tick at each reset it passes and one after each close, as its worker does."""
    r, start = case["rules"], case["initial"]
    rules = {"reset_timezone": r["tz"], "reset_time": r["reset"], "drawdown_model": r["model"], "min_profitable_day_pct": r["minDayPct"]}
    acct = {"initial_balance": start, "balance": start, "equity": start, "day_start_balance": start, "day_start_equity": start,
            "hwm_balance": start, "hwm_equity": start, "eod_hwm_balance": start, "last_reset_ts": case["since"] / 1000.0, "trading_days_completed": 0}
    limits = {"daily_loss_pct": r["dailyPct"], "max_loss_pct": r["maxPct"], "drawdown_model": r["model"], "daily_loss_basis": r["basis"],
              "daily_loss_amount_basis": r["amountBasis"], "safety_buffer_pct": r["buffer"]}
    day_profit: dict[str, float] = {}
    ended = None

    def tick(ts: float, balance: float, equity: float) -> dict:
        acct.update(balance=balance, equity=equity)
        roll = prop_engine.evaluate_midnight_rollover({**acct, "current_balance": balance, "current_equity": equity}, ts, rules)
        acct.update(roll["account_updates"])
        # a trade carried over a reset: what it stood at then is not in the Paper record, so the page starts the day from the balance
        acct["day_start_equity"] = acct["day_start_balance"]
        f = prop_engine.recalculate_floors({**acct, **limits})
        acct.update(hwm_balance=f["hwm_balance"], hwm_equity=f["hwm_equity"], eod_hwm_balance=f["eod_hwm_balance"])
        return {**f, "day": roll["trading_date"]}

    bal = start
    for t, pnl in case["fills"]:
        day = tick(t / 1000.0, bal, bal)["day"]
        bal = round(bal + pnl, 2)
        day_profit[day] = day_profit.get(day, 0.0) + pnl
        f = tick(t / 1000.0, bal, bal)
        if ended is None and f["breached"]:
            ended = [t, "max" if f["max_loss_room"] <= 0 else "daily"]
    f = tick(case["now"] / 1000.0, bal, round(bal + case["floating"], 2))
    c = prop_engine.evaluate_consistency(day_profit, round(bal - start, 2), r["consistencyPct"])
    status = prop_engine.classify_status({"connection_state": "practice", "is_breached": bool(ended)}, f, case["now"] / 1000.0)
    return {
        "balance": bal, "equity": round(bal + case["floating"], 2), "dayBalance": acct["day_start_balance"], "days": acct["trading_days_completed"],
        "dailyLimit": f["daily_loss_limit"], "dailyFloor": f["daily_loss_floor"], "dailyUsed": f["daily_loss_used"], "dailyRoom": f["daily_loss_room"],
        "maxLimit": f["max_loss_limit"], "maxFloor": f["max_loss_floor"], "maxUsed": f["max_loss_used"], "maxRoom": f["max_loss_room"],
        "safeRoom": f["safety_buffer_room"], "bestDay": c["best_day_profit"], "share": c["share_pct"], "ended": ended, "status": status,
    }


def make(n: int = 160) -> list[dict]:
    rnd, cases = random.Random(20261229), []
    for i in range(n):
        size = rnd.choice((5_000, 10_000, 50_000, 100_000, 200_000))
        # half of them around a change of the clocks, where a day has 23 or 25 hours
        since = datetime(2026, *rnd.choice(((3, 24), (10, 20), (6, 3), (11, 26))), rnd.randrange(24), rnd.randrange(60), tzinfo=timezone.utc).timestamp()
        basis, amount = BASES[i % len(BASES)]
        rules = {"model": MODELS[i % len(MODELS)], "basis": basis, "amountBasis": amount, "dailyPct": rnd.choice((3, 4, 5)), "maxPct": rnd.choice((6, 8, 10)),
                 "minDayPct": rnd.choice((None, None, 0.5)), "consistencyPct": rnd.choice((None, None, 35, 40)), "buffer": rnd.choice((0, 15, 20)),
                 "tz": rnd.choice(ZONES), "reset": rnd.choice(("00:00:00", "00:00:00", "00:00:00", "17:00:00", "22:30:00"))}
        t, fills, edge = since, [], rnd.choice((-0.25, 0.0, 0.25, 0.5))
        for _ in range(rnd.randrange(0, 45)):
            t += rnd.expovariate(1 / 21_600.0) + 60
            win = rnd.random() < 0.35 + edge * 0.4
            pnl = round(size * 0.01 * (rnd.uniform(0.5, 2.6) if win else -rnd.uniform(0.6, 1.05)), 2)
            fills.append([int(t * 1000), pnl or 0.01])
        now = t + rnd.choice((30, 3_600, 40_000, 200_000))
        cases.append({"initial": size, "since": int(since * 1000), "now": int(now * 1000), "rules": rules, "fills": fills,
                      "floating": rnd.choice((0.0, 0.0, round(size * rnd.uniform(-0.03, 0.03), 2)))})
    return cases


def deciding_rules() -> dict[str, dict]:
    """The part of each firm's rules that decides a result. A news window only counts where news is restricted."""
    top = ("drawdown_model", "daily_loss_basis", "daily_loss_amount_basis", "reset_timezone", "reset_time")
    phase = ("profit_target_pct", "daily_loss_pct", "max_loss_pct", "min_trading_days", "min_profitable_day_pct", "consistency_cap_pct",
             "news_restriction_enabled", "weekend_holding_allowed")
    window = ("news_window_minutes_before", "news_window_minutes_after")
    return {pid: {**{k: p[k] for k in top}, "phases": {
        name: {k: ph.get(k) for k in phase + (window if ph["news_restriction_enabled"] else ())} for name, ph in p["phases"].items()}}
        for pid, p in prop_presets.PRESETS.items()}


if __name__ == "__main__":
    with open(RULES, "w") as fh:
        json.dump(deciding_rules(), fh, indent=1)
        fh.write("\n")
    data = [{**c, "expect": engine_answer(c)} for c in make()]
    with open(OUT, "w") as fh:
        fh.write("[\n" + ",\n".join(json.dumps(c, separators=(",", ":")) for c in data) + "\n]\n")
    ended = sum(1 for c in data if c["expect"]["ended"])
    print(f"{len(data)} histories, {sum(len(c['fills']) for c in data)} closed trades, {ended} ended by a limit ->", os.path.relpath(OUT))
