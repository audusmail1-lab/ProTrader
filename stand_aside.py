"""
Stand Aside: a deliberate decision not to take a trade, checked against what was
known at that moment.

Pure functions, no database and no network. `decision_dna.py` stores the result
as an ordinary decision record with status 'wait'. `static/stand-aside-core.js`
is the same rules in the browser, for people who are not signed in; both are held
to `tests/fixtures/stand_aside_cases.json`, so change them together.

What the verdict is, and is not:
  - It judges the REASON given against the evidence captured with it: ARIA's
    checks, the active playbook, the trader's limits, news and the ticket's risk.
  - It never sees what price did next. There is no field for a result, and
    anything that is not listed in `clean_evidence` is dropped.
  - Missing evidence gives "Not enough information", never a pass.
  - It is a verdict and not a score: nothing here can be added up into points for
    not trading.
"""
from __future__ import annotations

import math
import re
from typing import Any, Optional

RUBRIC = "sa-1"

REASONS: dict[str, str] = {
    "setup": "The setup isn't valid",
    "confirm": "Not enough confirmation",
    "news": "News or session",
    "risk": "Too much risk",
    "state": "My state of mind",
    "personal": "Personal reason",
    "other": "Something else",
}
LABELS = {
    "supported": "Supported by your rules",
    "unsupported": "Not supported by the checks",
    "not_enough": "Not enough information",
    "own_call": "Your own call",
}

# The app's own lines, not new ones: ARIA_PLAN_MIN and ARIA_QUAL_MIN with its three
# must-pass checks, the 1% and 2% paper caps, and the Cost Law (Law 8).
PLAN_FROM = 7
ALIGNED_FROM = 8
MUST_PASS = ("EMA Stack", "Market Structure", "ATR Band")
RISK_CAP = 1.0
OPEN_CAP = 2.0
SPREAD_LINE = 0.10

ARIA_STATES = ("scored", "neutral", "paused")
NEWS_STATES = ("calm", "sched", "elev", "react", "win", "none", "na")
LIMIT_IDS = ("trades", "loss", "profit", "hours", "paper")
MAX_NOTE = 600


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v) if math.isfinite(v) else None


def _text(v: Any, cap: int) -> str:
    return re.sub(r"\s+", " ", v).strip()[:cap].strip() if isinstance(v, str) else ""


def _dict(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _count(v: Any, top: int) -> int:
    n = _num(v)
    return int(max(0, min(top, n))) if n is not None else 0


def _side(v: Any) -> str:
    return v if v in ("buy", "sell") else ""


def _fmt(n: float) -> str:
    # rounded half up first, so the browser copy prints the same digits
    return f"{math.floor(n * 100 + 0.5) / 100:.2f}".rstrip("0").rstrip(".")


def clean_evidence(raw: Any) -> dict[str, Any]:
    """Only the listed facts survive: no result, price path or later field can be stored."""
    e = _dict(raw)
    a, p, lim, n, r = (_dict(e.get(k)) for k in ("aria", "plan", "limits", "news", "risk"))

    gates = []
    for g in (a.get("gates") if isinstance(a.get("gates"), list) else [])[:12]:
        name = _text(_dict(g).get("name"), 40)
        if name:
            ok = g.get("pass")
            gates.append({"name": name, "pass": ok if isinstance(ok, bool) else None})
    state = a.get("state") if a.get("state") in ARIA_STATES else ""
    known = bool(a.get("known")) and bool(state) and (state != "scored" or (bool(gates) and bool(_side(a.get("dir")))))
    aria = {
        "known": known, "state": state if known else "", "dir": _side(a.get("dir")) if known else "",
        "score": sum(1 for g in gates if g["pass"] is True), "total": len(gates),
        "why": _text(a.get("why"), 80), "gates": gates,
    }

    total = _count(p.get("total"), 40)
    met = min(_count(p.get("met"), 40), total)
    # failed: rules the app measured and found not met. A rule nobody has ticked yet is neither.
    plan = {"known": bool(p.get("known")) and total > 0, "name": _text(p.get("name"), 60),
            "met": met, "failed": min(_count(p.get("failed"), 40), total - met), "total": total}

    hits = []
    for h in (lim.get("hits") if isinstance(lim.get("hits"), list) else [])[:6]:
        h = _dict(h)
        if h.get("id") in LIMIT_IDS:
            hits.append({"id": h["id"], "text": _text(h.get("text"), 180)})
    limits = {"known": bool(lim.get("known")), "hits": hits}

    cls = n.get("cls") if n.get("cls") in NEWS_STATES else ""
    news = {"known": bool(n.get("known")) and cls not in ("", "none"), "cls": cls, "title": _text(n.get("title"), 120)}

    pct = _num(r.get("risk_pct"))
    spread = _num(r.get("spread_share"))
    open_pct = _num(r.get("open_pct"))
    risk = {
        "has_stop": bool(r.get("has_stop")), "side": _side(r.get("side")),
        "risk_pct": pct if pct is not None and pct >= 0 else None,
        "open_pct": open_pct if open_pct is not None and open_pct >= 0 else None,
        "spread_share": spread if spread is not None and spread >= 0 else None,
    }
    price = _num(e.get("price"))
    return {
        "price": price if price is not None and price > 0 else None,
        "session": _text(e.get("session"), 40), "open": e.get("open") if isinstance(e.get("open"), bool) else None,
        "aria": aria, "plan": plan, "limits": limits, "news": news, "risk": risk,
    }


# ── one question per reason: what agrees with it, what speaks against it ─────────

Lines = tuple[list[str], list[str], str]          # agrees, against, what was missing


def _aria_setup(ev: dict[str, Any], side: str, aligned: bool) -> tuple[Optional[bool], str]:
    """(True agrees with waiting, False against it, None unknown) and the sentence that says so."""
    a = ev["aria"]
    if not a["known"]:
        return None, ""
    if a["state"] == "neutral":
        return True, "The moving averages were mixed, so ARIA had no direction."
    if a["state"] == "paused":
        return True, f"ARIA had paused planning{': ' + a['why'] if a['why'] else ''}."
    if side and a["dir"] != side:
        return True, f"ARIA's checks pointed to {a['dir'].title()}, not the {side.title()} you were considering."
    met = f"ARIA met {a['score']} of {a['total']} checks"
    line = ALIGNED_FROM if aligned else PLAN_FROM
    # a check that could not be read is not a failed one: only call it when it could not change the answer
    if a["score"] + sum(1 for g in a["gates"] if g["pass"] is None) < line:
        return True, f"{met}. It calls a setup aligned from {line}." if aligned else f"{met}. A plan opens from {line}."
    if a["score"] < line:
        return None, ""
    if not aligned:
        return False, f"{met}, enough to open a plan."
    must = [g["pass"] for g in a["gates"] if g["name"] in MUST_PASS]
    if False in must:
        return True, f"{met}, but trend, structure or volatility had not passed."
    return (None, "") if None in must else (False, f"{met} and called the setup aligned.")


def _setup(ev: dict[str, Any], side: str, aligned: bool) -> Lines:
    yes: list[str] = []
    no: list[str] = []
    ok, line = _aria_setup(ev, side, aligned)
    if ok is not None:
        (yes if ok else no).append(line)
    p = ev["plan"]
    if p["known"]:
        name = f' "{p["name"]}"' if p["name"] else ""
        if p["failed"]:
            yes.append(f"Your playbook{name} had {p['failed']} of {p['total']} rules not met.")
        elif p["met"] == p["total"]:
            no.append(f"Your playbook{name} had every rule met.")
    return yes, no, "There was not enough checklist or playbook evidence to check the setup."


def _news(ev: dict[str, Any], side: str) -> Lines:
    yes: list[str] = []
    no: list[str] = []
    n = ev["news"]
    if n["known"] and n["cls"] == "win":
        yes.append(f"You were inside your news pause{': ' + n['title'] if n['title'] else ''}.")
    if ev["open"] is False:
        yes.append("The market was closed.")
    yes += [h["text"] or "You were outside your trading hours." for h in ev["limits"]["hits"] if h["id"] == "hours"]
    if n["known"] and n["cls"] == "na":
        no.append("Scheduled news does not apply to this market.")
    elif n["known"] and n["cls"] != "win":
        no.append(f"Your news pause was not running{'. Next: ' + n['title'] if n['title'] else ''}.")
    return yes, no, "News was not loaded for this market, so it could not be checked."


def _risk(ev: dict[str, Any], side: str) -> Lines:
    yes = [h["text"] or "One of your limits was reached." for h in ev["limits"]["hits"] if h["id"] != "hours"]
    no: list[str] = []
    r = ev["risk"]
    # the ticket's numbers only count when they are for the trade being skipped
    mine = r["has_stop"] and r["risk_pct"] is not None and (not side or not r["side"] or side == r["side"])
    if mine:
        pct, opened = r["risk_pct"], r["open_pct"]
        if pct > RISK_CAP + 0.005:
            yes.append(f"The trade would have risked {_fmt(pct)}%, over the {_fmt(RISK_CAP)}% cap.")
        elif opened is not None and opened + pct > OPEN_CAP + 0.005:
            yes.append(f"With {_fmt(opened)}% already at risk, it would have passed the {_fmt(OPEN_CAP)}% open cap.")
        if r["spread_share"] is not None and r["spread_share"] > SPREAD_LINE:
            yes.append(f"The spread was {math.floor(r['spread_share'] * 100 + 0.5)}% of the stop, over the Cost Law's {math.floor(SPREAD_LINE * 100 + 0.5)}%.")
        no.append(f"The trade would have risked {_fmt(pct)}%, inside your limits.")
    return yes, no, "There was no stop on the ticket for this trade, so its risk could not be measured."


def _lines(code: str, ev: dict[str, Any], side: str) -> Lines:
    if code == "setup":
        return _setup(ev, side, False)
    if code == "confirm":
        return _setup(ev, side, True)
    return _news(ev, side) if code == "news" else _risk(ev, side)


def judge(reason: str, side: str, ev: dict[str, Any]) -> dict[str, Any]:
    """The verdict on the reason given, from cleaned evidence only."""
    def out(code: str, because: list[str], also: list[str]) -> dict[str, Any]:
        return {"code": code, "label": LABELS[code], "because": because, "also": also, "rubric": RUBRIC}

    checked = reason in ("setup", "confirm", "news", "risk")
    yes, no, missing = _lines(reason, ev, side) if checked else ([], [], "")
    if yes:
        return out("supported", yes, no if reason in ("setup", "confirm") else [])

    also: list[str] = []
    for code in ("setup", "confirm", "news", "risk"):
        if code == reason or (code == "confirm" and also):
            continue
        also += _lines(code, ev, side)[0][:1]
    if reason in ("state", "personal"):
        return out("own_call", ["The app can't check this, and it doesn't need to. Stepping back is your call."], also)
    if no:
        return out("unsupported", no, also)
    return out("not_enough", [missing or "The app can't check this reason against your rules."], also)


# ── what gets stored ─────────────────────────────────────────────────────────────

def prepare(body: Any, consent: bool) -> dict[str, Any]:
    """Validate one Stand Aside and return the record to lock. Raises ValueError in plain words."""
    b = _dict(body)
    reason = b.get("reason")
    if reason not in REASONS:
        raise ValueError("Choose why you are standing aside.")
    side = _side(b.get("side"))
    note = _text(b.get("note"), MAX_NOTE)
    reconsider = _text(b.get("reconsider"), 280)
    emotion = _text(b.get("emotion"), 40)
    # How someone feels is kept only with their consent. Without it, all that is
    # stored is that the reason was personal: no feeling, and no words about it.
    if reason == "state" and not consent:
        reason = "personal"
    if reason == "personal":
        note = reconsider = emotion = ""
    if reason != "state":
        emotion = ""
    if reason == "other" and len(note) < 3:
        raise ValueError("Write a few words about why.")
    ev = clean_evidence(b.get("evidence"))
    return {
        "reason": reason, "reason_label": REASONS[reason], "side": side, "setup": _text(b.get("setup"), 60),
        "note": note, "reconsider": reconsider, "emotion": emotion,
        "source": b.get("source") if b.get("source") in ("aria", "ticket") else "",
        "evidence": ev, "verdict": judge(reason, side, ev),
    }
