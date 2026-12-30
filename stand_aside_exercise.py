"""
The ten-minute Paper exercise: can someone name a valid reason to stand aside,
before and after using the workspace?

Pure functions, no database and no network. `decision_dna.py` stores the answers;
`static/stand-aside-exercise.js` draws the exercise and marks it for the trader.
Both read the same ten made-up charts from `static/stand-aside-exercise.json`.

What keeps it honest:
  - An answer is marked by `stand_aside.judge`, the rules the app itself uses. There
    is no separate answer key, so the exercise and the app cannot disagree.
  - Two charts in each five have no valid reason to wait. Always standing aside
    fails them, so doing nothing is not rewarded.
  - The two sets of five differ but match in kind and difficulty, and half the
    people get them the other way round.
  - Nobody is told what price did next. There is no such field.
  - Accounts, starts and completions are separate counts, and averages wait for
    enough people. A score here says someone matched reasons to rules, not that
    they trade better.
"""
from __future__ import annotations

import json
import os
import statistics
from typing import Any, Iterable, Optional

import stand_aside

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "stand-aside-exercise.json"), encoding="utf-8") as _f:
    DATA: dict[str, Any] = json.load(_f)

VERSION: str = DATA["version"]
REASONS = ("setup", "confirm", "news", "risk")
CHOICES = REASONS + ("none",)
ORDERS = ("AB", "BA")
ENOUGH = 5            # no average from fewer people than this: it would say more about one person than about the exercise
RUSHED = 120          # seconds


def form(order: str, part: str) -> list[dict[str, Any]]:
    """The five charts shown in this part ('before' or 'after') for this order."""
    return DATA["forms"][order[0 if part == "before" else 1]]


def evidence(case: dict[str, Any]) -> dict[str, Any]:
    """What is on the card, in the shape the app's own checks give it."""
    r, n = DATA["rules"], case["news"]
    paused = n["impact"] == "high" and -r["news_after"] <= n["minutes"] <= r["news_before"]
    return stand_aside.clean_evidence({
        "open": True,
        "aria": {"known": True, "state": "scored", "dir": case["side"],
                 "gates": [{"name": g, "pass": g not in case["failed"]} for g in DATA["gates"]]},
        "news": {"known": True, "cls": "win" if paused else "sched" if n["impact"] == "high" else "calm", "title": n["title"]},
        "risk": {"has_stop": True, "side": case["side"], "risk_pct": case["loss"] / case["account"] * 100, "open_pct": 0},
    })


def valid_reasons(case: dict[str, Any]) -> list[str]:
    ev = evidence(case)
    return [r for r in REASONS if stand_aside.judge(r, case["side"], ev)["code"] == "supported"]


def right(case: dict[str, Any], answer: str) -> bool:
    ok = valid_reasons(case)
    return answer in ok if ok else answer == "none"


def score(order: str, part: str, answers: dict[str, str]) -> dict[str, int]:
    """Right answers, split into finding a valid reason and seeing that there was none."""
    out = {"right": 0, "found": 0, "clear": 0}
    for c in form(order, part):
        if right(c, answers.get(c["id"], "")):
            out["right"] += 1
            out["found" if valid_reasons(c) else "clear"] += 1
    return out


def clean_answers(order: str, part: str, raw: Any) -> dict[str, str]:
    """Exactly one listed answer for each of the five charts. Raises ValueError in plain words."""
    want = [c["id"] for c in form(order, part)]
    if not isinstance(raw, dict) or set(raw) != set(want) or any(raw[i] not in CHOICES for i in want):
        raise ValueError("Answer all five charts first.")
    return {i: raw[i] for i in want}


def report(runs: Iterable[dict[str, Any]], signed_up: Optional[int], can_sign_in: Optional[int]) -> dict[str, Any]:
    """Totals for the owner. No names, no ids and no single person's answers."""
    runs = list(runs)
    done = [r for r in runs if r["completed_at"]]
    # only someone new to the checks has a real "before"
    fresh = [r for r in done if r["new_to"] and r["version"] == VERSION]
    took = [r["completed_at"] - r["started_at"] for r in done]
    out: dict[str, Any] = {
        "version": VERSION, "signed_up": signed_up, "can_sign_in": can_sign_in,
        "started": len(runs), "before_done": sum(1 for r in runs if r["before"]),
        "tried": sum(1 for r in runs if r["tried_at"]), "completed": len(done),
        "completed_new": len(fresh), "enough": ENOUGH, "results": None,
        "median_minutes": round(statistics.median(took) / 60, 1) if len(took) >= ENOUGH else None,
        "rushed": sum(1 for t in took if t < RUSHED),
    }
    if len(fresh) >= ENOUGH:
        pairs = [(score(r["order"], "before", r["before"]), score(r["order"], "after", r["after"])) for r in fresh]
        avg = lambda k, i: round(sum(p[i][k] for p in pairs) / len(pairs), 1)
        diff = [b["right"] - a["right"] for a, b in pairs]
        out["results"] = {
            **{k: [avg(k, 0), avg(k, 1)] for k in ("right", "found", "clear")},
            "higher": sum(d > 0 for d in diff), "same": sum(d == 0 for d in diff), "lower": sum(d < 0 for d in diff),
        }
    return out
