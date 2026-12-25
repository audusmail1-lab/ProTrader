"""News and events (static/events-v1.js) inside the real app, on data produced by econ_events.py:
the chip and light follow the trader's pause, synthetics are left alone, uncovered markets never
show "all clear", the ticket warns, asks for a tick or holds a new order as the rule says, every
order is recorded kept or broken, and both views render on a phone without sideways scroll.

Run: python3 tests/test_events_v1_browser.py"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
os.environ["ECON_DB"] = os.path.join(tempfile.mkdtemp(), "econ.db")
os.environ["PROTRADER_LOCAL_PREVIEW"] = "1"
import econ_events as E  # noqa: E402
import test_mobile_forest_browser as T  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

fails = []


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def data():
    E.seed()
    E.set_value("us-ppi-20261215", "forecast", 0.2, "Joel (instructor)", "bank previews")
    E.set_value("us-ppi-20261215", "prev", 0.3, "Joel (instructor)")
    E.set_value("us-ppi-20261215", "actual", 0.5, "Joel (instructor)")
    with E._db() as db:
        for m, mv in {"frxXAUUSD": (-0.15, -0.47, -0.61, -0.55), "frxEURUSD": (-0.08, -0.25, -0.32, -0.3), "frxNAS100": (-0.12, -0.37, -0.48, -0.4)}.items():
            for k, v in zip((1, 5, 15, 60), mv):
                db.execute("INSERT INTO reactions(event_id, market, k, move) VALUES(?,?,?,?)", ("us-ppi-20261215", m, k, v))
        for m, v in {"frxXAUUSD": 0.12, "frxEURUSD": 0.05, "frxNAS100": 0.14}.items():
            db.execute("INSERT INTO normal15(market, hour, value, n, computed) VALUES(?,?,?,?,?)", (m, 13, v, 80, 1797000000))
    for f, src, kind in (("fed_monetary.xml", "fed", "monetary"), ("fed_speeches.xml", "fed", "speech"), ("ecb_press.xml", "ecb", "press")):
        E.store_articles(E.parse_rss(open(os.path.join(HERE, "fixtures", "econ", f), encoding="utf-8").read(), src, kind))
    cat = E._catalogue()
    evs = E.events_between(1797000000 - 30 * 86400, 1797000000 + 60 * 86400)
    return {
        "status": {"enabled": True, "now": 0, "covered": E.COVERED, "coversUntil": E.calendar_doc()["covers_until"], "calendarBuilt": "2026-12-14",
                   "health": {}, "signedIn": False, "instructor": False, "blsApi": False, "sources": E.SOURCES},
        "coverage": {"markets": {m: E.coverage(m, cat) for m in cat}, "needNames": E.NEED_NAMES, "covered": E.COVERED},
        "calendar": {"events": evs, "usual": {s: E.usual_moves(s, 2 ** 31) for s in {e["series"] for e in evs}}, "normal": E.normal_moves()},
        "feed": {"items": E.news_items(0, 2 ** 31), "health": {}},
    }


SETUP = """
(sym) => {
  selectPair(sym); if (S.tf !== '1h') MOB.pickTf ? MOB.pickTf('1h') : null;
  const tf = 3600, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 240 * tf; let p = 2000;
  S.candles = Array.from({ length: 240 }, (_, i) => { const o = p, c = p + Math.sin(i / 7) * 3; p = c; return { time: t0 + i * tf, open: o, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, close: c, vol: 0 }; });
  S.wsConnected = true;
  const last = S.candles[S.candles.length - 1];
  otQuote = id => ({ ok: true, stale: false, bid: last.close, ask: last.close + 0.3, last: last.close, mid: last.close, hasSpread: true, spread: 0.3 });
  putQuote(S.sym, last.close, null, 'Deriv', true);
  return S.sym;
}
"""


def reply(body):
    return lambda route: route.fulfill(status=200, content_type="application/json", body=body)


def main():
    D = data()
    httpd = T.serve(); port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (("desktop", {"width": 1366, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)):
            ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, timezone_id="Africa/Lagos")
            pg = ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            for path, key in (("status", "status"), ("coverage", "coverage"), ("calendar*", "calendar")):
                pg.route(f"**/api/events/{path}", reply(json.dumps(D[key])))
            pg.route("**/api/news/feed*", reply(json.dumps(D["feed"])))
            pg.clock.install(time="2026-12-15T13:20:00Z")      # 14:20 Lagos: inside the pause before US PPI at 14:30
            pg.add_init_script(T.ISOLATE_FEED)
            pg.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("typeof OT !== 'undefined' && window.EVX && EVX.on && Object.keys(EVX._state().D.cov).length > 80", timeout=30000)
            pg.evaluate(SETUP, "frxXAUUSD"); pg.evaluate("EVX.refresh()"); pg.wait_for_timeout(300)
            if mob:      # the phone's panel starts tucked away: its tab row is out of sight, so the pause shows as a light in the row that stays
                lit = pg.evaluate("(() => { const e = document.getElementById('evxSum'), r = e.getBoundingClientRect(); return {away: MOB.sheet.isAway(), seen: r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight, cls: e.className, says: e.getAttribute('aria-label')}; })()")
                check(lit["away"] and lit["seen"] and lit["cls"].endswith(" win") and "News pause" in lit["says"], f"{name}: with the panel tucked away a news pause still shows", lit)
                pg.evaluate("MOB.sheet.glide('rest')"); pg.wait_for_timeout(600)
            shown = pg.evaluate("""(() => { const v = id => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; };
                const d = document.getElementById('evxDock'), row = d.parentNode.getBoundingClientRect(), r = d.getBoundingClientRect(), w = document.getElementById('evxWsBtn');
                return {ws: v('evxWsBtn'), wsTxt: w.querySelector('.ws-lbl').textContent, wsCls: w.className, dock: v('evxDock'), dockTxt: d.textContent, fits: !v('evxDock') || r.right <= row.right + 1}; })()""")
            want = {"ws": not mob, "wsTxt": "News pause · 14:30", "wsCls": "evx-ws win", "dock": mob, "dockTxt": "Wait", "fits": True}
            check(shown == want, f"{name}: the news status sits where there is room (workspace bar on a computer, the sheet's tab row on a phone)", shown)
            check("US PPI at 14:30" in pg.inner_text("#evxOracle") and "inside your news pause" in pg.inner_text("#evxOracle"), f"{name}: ORACLE gets the news context", pg.inner_text("#evxOracle"))
            # the ticket: warn (default) never holds the order; tick and block do; closing is not touched
            g = pg.evaluate("EVX.ticket('frxXAUUSD', 1)")
            check(g["show"] and g["inWindow"] and not g["block"] and "No new trades 14:00–14:45" in g["html"], f"{name}: warn mode shows the rule but never holds the order", g)
            pg.evaluate("EVX._state().D.prefs.policy.action = 'tick'")
            g = pg.evaluate("EVX.ticket('frxXAUUSD', 1)")
            check(g["block"] and "Tick the news-pause box" in g["msg"] and 'data-evx-tick="1"' in g["html"], f"{name}: tick mode waits for the box", g.get("msg"))
            check("Tick the news-pause box" in (pg.evaluate("OT.validate().general") or ""), f"{name}: the ticket's validation holds the order until ticked")
            pg.evaluate("EVX.setTick(true)")
            check(not pg.evaluate("EVX.ticket('frxXAUUSD', 1).block"), f"{name}: ticking releases it")
            pg.evaluate("EVX._state().D.prefs.policy.action = 'block'")
            check("blocks new orders until 14:45" in (pg.evaluate("OT.validate().general") or ""), f"{name}: block mode holds new orders until the pause ends")
            pg.evaluate("EVX._state().D.prefs.policy.action = 'warn'")
            # synthetics are left alone; uncovered markets never show all clear
            check(not pg.evaluate("EVX.ticket('R_75', 1).show") and not pg.evaluate("EVX.ticket('BOOM1000', 1).show"), f"{name}: synthetics get no news box")
            pg.evaluate(SETUP, "R_75"); pg.evaluate("EVX.refresh()"); pg.wait_for_timeout(200)
            check(pg.evaluate("document.getElementById('evxDock').hidden") and pg.evaluate("document.getElementById('evxWsBtn').className") == "evx-ws" and pg.inner_text("#evxOracle") == "",
                  f"{name}: Vol 75 gets no news status, no pause and no note")
            check("Tick" not in (pg.evaluate("OT.validate().general") or "") and "news" not in (pg.evaluate("OT.validate().general") or "").lower(), f"{name}: Vol 75 orders are never held by news")
            gj = pg.evaluate("EVX.ticket('frxGBPJPY', 1)")
            check(not gj.get("block"), f"{name}: GBP/JPY is now covered (no false block outside pause)", gj)
            # the overlay, Simple
            pg.evaluate(SETUP, "frxXAUUSD"); pg.evaluate("EVX.open()"); pg.wait_for_selector("#evx .light", timeout=8000)
            check(pg.inner_text("#evx .light .say") == "Wait: big news now" and "No new trades 14:00–14:45" in pg.inner_text("#evx .light"), f"{name}: Simple light says wait, with the pause times")
            pg.click("#evx [data-tab='news']"); pg.wait_for_timeout(200)
            check("waiting for US PPI at 14:30" in pg.inner_text("#evx .why"), f"{name}: before the release the market is waiting for it", pg.inner_text("#evx .why")[:100])
            check("Reading is fine. New trades are paused until 14:45." in pg.inner_text("#evx .nban.red"), f"{name}: reading is allowed, trading is paused")
            fed = pg.locator("#evx .nc", has_text="Fed interest-rate decision (FOMC statement)")
            check(fed.count() == 1 and "+2 more from Federal Reserve" in fed.inner_text(), f"{name}: the Fed's decision groups its statement and projections into one story")
            sw = pg.evaluate("document.documentElement.scrollWidth")
            # after the release: the measured reaction names the cause
            pg.clock.set_fixed_time("2026-12-15T13:55:00Z"); pg.evaluate("EVX.refresh()"); pg.wait_for_timeout(200)
            why = pg.inner_text("#evx .why")
            check("XAU/USD fell 0.55% in the 60 minutes after US PPI" not in why and "fell 0.61% in the 15 minutes after US PPI" in why and "about 5× a normal 15 minutes" in why,
                  f"{name}: after the release the measured move names the cause", why[:200])
            check("higher than expected" in pg.inner_text("#evx .nc") and "XAU/USD −0.61% in the 15 minutes after · 5× normal" in pg.inner_text("#evx .nc"), f"{name}: the release card shows the result and the reaction")
            check("Hotter US inflation usually means higher US interest rates for longer, which tends to weigh on XAU/USD" in pg.inner_text("#evx .nc"), f"{name}: what it means for gold, in plain words")
            pg.click("#evx [data-tab='events']"); pg.wait_for_timeout(200)
            pg.click("#evx [data-ev='us-ppi-20261215']"); pg.wait_for_timeout(200)
            check("It came out 0.5%: higher than expected" in pg.inner_text("#evx .det"), f"{name}: the event says what happened")
            # Pro views all render
            pg.click("#evx [data-mode='pro']"); pg.wait_for_timeout(200)
            for tab in ("events", "news", "forecasts", "rules", "data"):
                pg.click(f"#evx [data-tab='{tab}']"); pg.wait_for_timeout(150)
                sw = max(sw, pg.evaluate("document.documentElement.scrollWidth"))
            check("27 markets have their main scheduled news covered, 21 are partly covered and 0 are not covered yet" in pg.inner_text("#evx main"), f"{name}: coverage counts are stated")
            pg.click("#evx [data-tab='news']"); pg.wait_for_timeout(150)
            pg.click("#evx [data-nopen='ev:us-ppi-20261215']"); pg.wait_for_timeout(150)
            check("3 of 3 moved the way a number higher than expected usually pushes them" in pg.inner_text("#evx .rd"), f"{name}: Pro cross-market check", pg.inner_text("#evx .rd")[:300])
            check(sw <= vp["width"], f"{name}: no sideways scroll", sw)
            pg.keyboard.press("Escape"); pg.wait_for_timeout(150)
            check(pg.evaluate("document.getElementById('evx').hidden"), f"{name}: Escape closes it")
            # every new order is recorded with the news around it
            pg.clock.set_fixed_time("2026-12-15T13:25:00Z")
            pg.evaluate("EVX.onOrder({sym: 'frxXAUUSD', side: 'buy', account: 'paper', riskPct: 1})")
            row = pg.evaluate("EVX._state().D.prefs.log[0]")
            check(row["inWindow"] and row["kept"] is False and row["event"] == "us-ppi-20261215" and row["minutes"] == -5, f"{name}: an order inside the pause is recorded as broken", row)
            pg.clock.set_fixed_time("2026-12-15T09:00:00Z")
            pg.evaluate("EVX.onOrder({sym: 'frxXAUUSD', side: 'sell', account: 'paper'})")
            row = pg.evaluate("EVX._state().D.prefs.log[0]")
            check(not row["inWindow"] and row["kept"] and row["minutes"] == -270, f"{name}: an order hours before is recorded as kept", row)
            check(pg.evaluate("JSON.parse(localStorage.getItem('protrader.news.log.v1')).length") == 2, f"{name}: a guest's record stays on the device")
            check(not errs, f"{name}: no page errors", errs[:3])
            ctx.close()
        b.close()
    httpd.shutdown()
    print(f"\n{'all news and events checks passed' if not fails else str(len(fails)) + ' check(s) failed'}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
