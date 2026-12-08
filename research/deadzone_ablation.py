"""Run: python research_lab.py fetch, then python research/deadzone_ablation.py

Does ARIA's 02:00-06:00 UTC "dead zone" protect anything? (one year of Deriv bars)

Replays the incumbent Sentinel model (research_lab.INCUMBENT_RULES) twice over the
cached history: with the 7.1 dead zone (02-06 UTC bars classified DEAD_ZONE) and
without it (engine 7.1b, which removed it after this study; nothing else changes). In the second run
the trades opened 02-06 UTC are the ones the rule had been removing. They are
compared with the trades opened at other hours, per market group, with a
permutation test against random subsets of the same size.
"""
import json, os, random, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import research_lab as lab
import sentinel_engine as eng

SYN = {"R_75", "1HZ75V"}
TFS = ["15m", "1h", "4h"]

data = lab.load_history(lab.FOCUS, TFS)
slices = [(m, tf) for m in lab.FOCUS for tf in TFS if (m, tf) in data]
print("slices", len(slices), file=sys.stderr)

orig = eng.aria_mcc
def with_dead_zone(cdles, closes, e20, e50, atr, utc_hour):      # engine 7.1's rule
    if 2 <= utc_hour < 6:
        return {"code": "DEAD_ZONE", "label": "Dead Zone"}
    return orig(cdles, closes, e20, e50, atr, utc_hour)
eng.aria_mcc = with_dead_zone
base = lab.replay(lab.INCUMBENT_RULES, data, slices, workers=4)
eng.aria_mcc = orig
free = lab.replay(lab.INCUMBENT_RULES, data, slices, workers=4)

done = lambda ts: [t for t in ts if t.get("status") in ("win", "loss", "timeout")]
hour = lambda t: time.gmtime(t["opened_at"]).tm_hour
inz = lambda t: 2 <= hour(t) < 6

def stats(ts, mult=1.0):
    ts = done(ts)
    n = len(ts)
    if not n:
        return {"n": 0}
    rs = [lab.net_r(t, mult) for t in ts]
    m = sum(rs) / n
    sd = (sum((r - m) ** 2 for r in rs) / (n - 1)) ** 0.5 if n > 1 else 0
    early = sum(1 for t in ts if t["status"] == "loss" and (t.get("mfe_r") or 0) < 0.5)
    return {"n": n, "mean_r": round(m, 3), "se": round(sd / n ** 0.5, 3) if n > 1 else None,
            "win": round(sum(1 for t in ts if (t["r"] or 0) > 0) / n, 3),
            "stopped_before_half_r": round(early / n, 3),
            "cost_r": round(sum((t.get("cost_r") or 0) for t in ts) / n, 3)}

def perm_p(group, pool, n_perm=4000, seed=5):
    """Share of random same-size subsets of the pool whose mean is at or below the group's."""
    g = [lab.net_r(t) for t in done(group)]
    p = [lab.net_r(t) for t in done(pool)]
    if not g or len(g) >= len(p):
        return None
    gm = sum(g) / len(g)
    rnd = random.Random(seed)
    k = len(g)
    below = sum(1 for _ in range(n_perm) if sum(rnd.sample(p, k)) / k <= gm)
    return round(below / n_perm, 4)

out = {"slices": slices, "groups": {}}
for name, sel in (("all", lambda t: True), ("synthetic", lambda t: t["market"] in SYN),
                  ("real", lambda t: t["market"] not in SYN)):
    b = [t for t in base if sel(t)]
    f = [t for t in free if sel(t)]
    fin = [t for t in f if inz(t)]
    fout = [t for t in f if not inz(t)]
    out["groups"][name] = {
        "with_rule": stats(b), "without_rule": stats(f),
        "without_rule_x1.5_costs": stats(f, 1.5), "with_rule_x1.5_costs": stats(b, 1.5),
        "opened_02_06": stats(fin), "opened_other_hours": stats(fout),
        "opened_02_06_x1.5": stats(fin, 1.5), "opened_other_x1.5": stats(fout, 1.5),
        "perm_p_02_06_worse_than_random": perm_p(fin, f),
    }
# per market, trades opened 02-06 vs other hours (rule off)
per = {}
for m in lab.FOCUS:
    f = [t for t in free if t["market"] == m]
    per[m] = {"02_06": stats([t for t in f if inz(t)]), "other": stats([t for t in f if not inz(t)])}
out["per_market"] = per
# hour-of-day profile (rule off), real markets and synthetics
for name, sel in (("real", lambda t: t["market"] not in SYN), ("synthetic", lambda t: t["market"] in SYN)):
    prof = {}
    for h in range(24):
        prof[h] = stats([t for t in free if sel(t) and hour(t) == h])
    out["hours_" + name] = prof
span = [t["opened_at"] for t in done(free)]
out["span"] = [time.strftime("%Y-%m-%d", time.gmtime(min(span))), time.strftime("%Y-%m-%d", time.gmtime(max(span)))]
json.dump(out, open(os.path.join(HERE, "deadzone_results.json"), "w"), indent=1)
for name, g in out["groups"].items():
    print(name)
    for k, v in g.items():
        print("  ", k, v)
print("span", out["span"])
