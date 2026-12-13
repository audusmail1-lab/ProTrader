"""The journal (static/journal-v3.js) inside the real app: its counts match the Portfolio, habits are
judged on every closed trade, the ticket warning is advice only, and paper trades record what it needs.

Run: python3 tests/test_journal_v3_browser.py"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_mobile_forest_browser as T  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

FILLS = json.load(open(os.path.join(HERE, "fixtures", "journal_paper_fills.json")))
fails = []


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def boot(pg, port):
    pg.add_init_script(T.ISOLATE_FEED)
    pg.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
    pg.wait_for_function("typeof OT !== 'undefined' && typeof paperPositions === 'function' && window.JV3 && typeof MOB !== 'undefined'", timeout=30000)
    # the balance today is where these trades left it, so balances at entry work back correctly
    pg.evaluate("(f) => { S.trades = f; S.posStats = null; S.balance = 10000 + f.reduce((a, t) => a + t.pnl, 0); }", FILLS)


def open_journal(pg):
    pg.evaluate("JV3.open()")
    pg.wait_for_selector("#jv3 #jvmainCard .monthbar", timeout=15000)
    pg.wait_for_timeout(300)


def main():
    httpd = T.serve(); port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (("desktop", {"width": 1366, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)):
            ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, timezone_id="Africa/Lagos")
            pg = ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            boot(pg, port)
            port_stats = pg.evaluate("""() => { const st = posStats(); const ps = paperPositions(S.trades);
                return {wins: st.wins, losses: st.losses, flat: st.flat, n: ps.length, net: Math.round(ps.reduce((x, q) => x + q.pnl, 0) * 100)}; }""")
            open_journal(pg)
            jr = pg.evaluate("""() => { const P = document.getElementById('jv3').__journal.POS.filter(p => p.account === 'paper');
                return {wins: P.filter(p => p.res === 'win').length, losses: P.filter(p => p.res === 'loss').length, flat: P.filter(p => p.res === 'flat').length,
                        n: P.length, net: P.reduce((x, p) => x + p.c, 0)}; }""")
            check(jr == port_stats == {"wins": 24, "losses": 24, "flat": 2, "n": 50, "net": 162198}, f"{name}: journal counts equal the Portfolio's", (jr, port_stats))
            wk = pg.evaluate("[...document.querySelectorAll('#jv3 #jvcal .week b')].map(x => +x.dataset.wc).reduce((a, b) => a + b, 0)")
            month = pg.evaluate("""() => { const J = document.getElementById('jv3').__journal; return J.summarize(J.scoped(), '2026-12').c; }""")
            check(wk == month, f"{name}: week totals add up to the month", (wk, month))
            pg.click("#jvtabHabits"); pg.wait_for_timeout(300)
            check(pg.inner_text("#jv3 [data-k='hab-union']").replace("\n", " ") == "13 of 50 trades · −2.3R · −$124.81", f"{name}: habits headline counts each trade once",
                  pg.inner_text("#jv3 [data-k='hab-union']"))
            check(pg.inner_text("#jv3 [data-k='hab-status-revenge']") == "Likely real" and pg.inner_text("#jv3 [data-k='hab-revenge']").startswith("5 trades"),
                  f"{name}: five revenge re-entries are judged unlikely to be luck")
            check("Risk over the cap" in pg.inner_text("#jvhabClear"), f"{name}: rules kept are listed as cleared")
            pg.click("#jvtabCoach"); pg.wait_for_timeout(300)
            check(pg.query_selector("#jv3 #jvearned .box") is not None and pg.query_selector("#jv3 #jvready") is not None, f"{name}: coach shows earned-or-lucky and readiness")
            pg.click("#jvtabStats"); pg.wait_for_timeout(300)
            check(pg.inner_text("#jv3 [data-k='plannedR']") == "2.50R", f"{name}: planned R from the stop and target at entry")
            check(pg.evaluate("document.documentElement.scrollWidth") <= vp["width"], f"{name}: no sideways scroll")
            pg.click("#jvtabCal"); pg.wait_for_timeout(200)
            pg.click("#jv3 [data-day='2026-12-03']"); pg.wait_for_timeout(200); pg.click("#jv3 .trow"); pg.wait_for_timeout(500)
            check("Filled at" in pg.inner_text("#jv3 #jvtimeline"), f"{name}: the trade shows what happened")
            pg.keyboard.press("Escape"); pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
            check(not pg.evaluate("!!document.getElementById('jv3')"), f"{name}: Escape closes the journal")
            check(not errs, f"{name}: no page errors", errs[:3])
            ctx.close()
        # a load() failure must not trap the trader in a full-screen, unscrollable dialog with no way out
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, timezone_id="Africa/Lagos")
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        boot(pg, port)
        pg.evaluate("Object.defineProperty(window.ProTraderDNA, 'listDecisions', {get() { throw new Error('boom'); }})")
        pg.evaluate("JV3.open()")
        pg.wait_for_selector("#jv3 .jvload", timeout=15000)
        check(pg.query_selector("#jv3 [data-jvclose]") is not None, "load failure: still offers a way to close the journal")
        pg.click("#jv3 [data-jvclose]"); pg.wait_for_timeout(200)
        check(not pg.evaluate("!!document.getElementById('jv3')"), "load failure: the close control actually closes it")
        check(pg.evaluate("document.documentElement.style.overflow") == "", "load failure: closing it restores page scrolling")
        check(not errs, "load failure: no page errors", errs[:3])
        ctx.close()
        # the order ticket's warning: the trader's own history, at 14:30 Lagos (their costliest block), never blocking
        ctx = b.new_context(viewport={"width": 1366, "height": 900}, timezone_id="Africa/Lagos")
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.clock.install(time="2026-12-11T13:30:00Z")
        boot(pg, port)
        pg.wait_for_function("typeof CH !== 'undefined' && CH.ready", timeout=30000); pg.wait_for_timeout(800)
        pg.evaluate(T.SETUP); pg.wait_for_timeout(600)
        adv = pg.evaluate("JV3.ticketAdvice({pair: 'XAU/USD', aria: 7})")
        check(len(adv) == 1 and adv[0].startswith("Your trades opened 14:00–16:00 average"), "ticket: warns about the trader's costliest 2-hour block", adv)
        check(pg.evaluate("JV3.ticketAdvice({pair: 'XAU/USD', aria: 7}).length") <= 2, "ticket: at most two lines")
        # a paper trade records balance, spread and ARIA at the fill, and the best and worst price while open
        rec = pg.evaluate("""() => {
            const q = otQuote(S.sym); if (!q.ok) return {skip: true};
            const n = S.trades.length;
            OT.openPosition({symbol: S.sym, side: 'buy', volume: 0.01, stopLoss: +(q.ask * 0.99).toFixed(otSpec(S.sym).dp), takeProfit: +(q.ask * 1.02).toFixed(otSpec(S.sym).dp)}, q.ask);
            const pos = TR.positions[TR.positions.length - 1];
            OT.closePosition(pos.id, null, 'Manual', q.bid);
            const t = S.trades[S.trades.length - 1];
            return {added: S.trades.length === n + 1, bal0: t.bal0, spread0: t.spread0, mx: t.mx, mn: t.mn, entry: t.entry, exit: t.exit};
        }""")
        if rec.get("skip"):
            print("skip paper-record check: no quote in the fixture")
        else:
            check(rec["added"] and rec["bal0"] and rec["spread0"] is not None and rec["mx"] >= max(rec["entry"], rec["exit"]) and rec["mn"] <= min(rec["entry"], rec["exit"]),
                  "paper close keeps balance, spread, best and worst price", rec)
        check(not errs, "ticket and paper: no page errors", errs[:3])
        ctx.close(); b.close()
    httpd.shutdown()
    print(f"\n{'all journal checks passed' if not fails else str(len(fails)) + ' check(s) failed'}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
