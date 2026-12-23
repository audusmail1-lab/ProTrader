"""Browser E2E tests for Journal Pro Suite (Process and Results scores, Exit Efficiency MAE/MFE,
What-If Simulator, Playbooks + Missed Trades, Statement Importer, the trade's replay and full review).
Run: LANG=en_US.UTF-8 python3 tests/test_journal_pro_browser.py"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_mobile_forest_browser as T  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

FILLS = json.load(open(os.path.join(HERE, "fixtures", "journal_paper_fills.json")))
fails = []
MARKET = """() => { FEEDX.request = async m => {            // a steady market that passes through each trade's entry and exit
  const J = document.getElementById('jv3').__journal, p = J.POS.find(x => x.key === J.ST.trade) || J.POS[0], a = p.openTime / 1000, b = p.closeTime / 1000, out = [], g = m.granularity || 60;
  for (let t = Math.ceil(m.start / g) * g; t <= +m.end; t += g) { const f = Math.max(0, Math.min(1, (t - a) / (b - a))), v = p.entry + (p.exit - p.entry) * f; out.push({epoch: t, open: v, high: v * 1.00005, low: v * 0.99995, close: v}); }
  return {candles: out.slice(-2000)}; }; }"""


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def main():
    httpd = T.serve()
    port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (("desktop", {"width": 1366, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)):
            ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, timezone_id="Africa/Lagos")
            pg = ctx.new_page()
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.add_init_script(T.ISOLATE_FEED)
            pg.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("window.JV3 && window.JPRO && typeof REPLAY !== 'undefined'", timeout=30000)
            pg.evaluate("(f) => { localStorage.clear(); S.trades = f; S.posStats = null; S.balance = 10000 + f.reduce((a, t) => a + t.pnl, 0); }", FILLS)
            pg.evaluate("JV3.open()")
            pg.wait_for_selector("#jv3 #jvtabPlaybooks", timeout=15000)
            pg.wait_for_timeout(300)

            # 1. Stats tab: Process and Results + Exit Efficiency + What-If Simulator
            pg.click("#jvtabStats")
            pg.wait_for_selector("#jproEdgeCard", timeout=5000)
            for k in ("process-score", "results-score"):
                score = pg.inner_text(f"[data-k='{k}']")
                enough = pg.evaluate("JV3._last() && new Set(S.trades.map(t => t.id + '@' + t.entry)).size >= 30")
                check((score.isdigit() and 0 <= int(score) <= 100) if enough else score == "—", f"{name}: {k} is 0–100, or a dash before 30 trades", score)
            check(pg.query_selector("#jproExitCard svg") is not None, f"{name}: Exit Efficiency scatter renders")
            pg.click("[data-jpro-witog='stripHabits']")
            pg.wait_for_timeout(120)
            delta_txt = pg.inner_text("[data-k='wi-delta']")
            check(delta_txt != "$0.00", f"{name}: What-If Simulator updates delta when stripping habits", delta_txt)
            check(pg.evaluate("document.documentElement.scrollWidth") <= vp["width"], f"{name}: stats no sideways scroll")

            # 2. Playbooks tab: adopt starter template & log missed trade
            pg.click("#jvtabPlaybooks")
            pg.wait_for_selector("[data-jpro-pbadopt='tpl_ict_fvg']", timeout=5000)
            pg.click("[data-jpro-pbadopt='tpl_ict_fvg']")
            pg.wait_for_timeout(200)
            check("ICT London FVG Retest" in pg.inner_text("#jvmainCard"), f"{name}: adopted playbook renders scorecard")

            pg.click("[data-jpro='missed-new']")
            pg.wait_for_selector("#jmsPair", timeout=5000)
            pg.fill("#jmsPair", "XAU/USD")
            pg.fill("#jmsEstR", "2.5")
            pg.click("#jmsSaveBtn")
            pg.wait_for_timeout(200)
            check("Missed Trades (1)" in pg.inner_text("#jvmainCard"), f"{name}: missed trade logged")

            # 3. Mentor / Coach Notes tab renders cleanly
            pg.click("#jvtabMentor")
            pg.wait_for_timeout(150)
            check("Coach Feedback" in pg.inner_text("#jvmainCard") or "Mentor" in pg.inner_text("#jvmainCard"), f"{name}: Mentor/Coach Notes tab renders")

            # 4. Trade detail shows the playbook, its replay on real candles, and opens into the full review
            pg.evaluate(MARKET)
            pg.click("#jvtabCal")
            pg.wait_for_timeout(150)
            pg.click("#jv3 [data-day='2026-12-03']")
            pg.wait_for_timeout(150)
            pg.click("#jv3 .trow")
            pg.wait_for_timeout(200)
            check(pg.query_selector("[data-jpro-tpb]") is not None, f"{name}: trade detail shows Playbook selector")
            pg.wait_for_selector("#jvReplay [data-rp=play]:not([disabled])", timeout=8000)
            check("1m candles" in pg.inner_text("#jvReplay [data-rp=src]"), f"{name}: the replay in the panel loads the trade's own prices", pg.inner_text("#jvReplay [data-rp=src]"))
            pg.evaluate("document.querySelector('#jvReplay canvas').dataset.same = '1'")
            pg.click("#jvtagBox [data-tag]"); pg.wait_for_timeout(200)
            check(pg.query_selector("#jvReplay canvas[data-same]") is not None, f"{name}: ticking a tag does not start the replay again")
            pg.evaluate("localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1}))")
            pg.click("[data-act='full']")
            pg.wait_for_selector("#rv:not([hidden]) #rvRp [data-rp=play]:not([disabled])", timeout=8000)
            check("Back to the journal" in pg.inner_html("#rvHd"), f"{name}: the full review opens over the journal")
            pg.keyboard.press("Escape"); pg.wait_for_timeout(250)
            check(pg.query_selector("#jv3") is not None and pg.evaluate("document.getElementById('rv').hidden"), f"{name}: Escape goes back to the journal, not past it")

            # 5. Statement Importer modal opens and previews CSV cleanly (guest mode)
            if name == "desktop":
                pg.evaluate("JV3.open()")
                pg.wait_for_selector("#jvimportBtn", timeout=8000)
                pg.click("#jvimportBtn")
                pg.wait_for_selector("#jimpDrop", timeout=5000)
                csv_sample = "Symbol,Side,Lots,Entry,Exit,Net USD,Open Time,Close Time\nEURUSD,buy,0.1,1.0800,1.0830,30.0,2026-12-10 08:00:00,2026-12-10 09:00:00\n"
                pg.set_input_files("#jimpFile", {"name": "demo.csv", "mimeType": "text/csv", "buffer": csv_sample.encode("utf-8")})
                pg.wait_for_timeout(250)
                check("1 new trade" in pg.inner_text("#jimpStatus"), "desktop: CSV importer previews trade count", pg.inner_text("#jimpStatus"))
                pg.click("#jimpCommit")
                pg.wait_for_timeout(300)
                check("Imported Broker" in pg.inner_text("#jvaccts"), "desktop: imported account appears in account switcher")

            check(not errs, f"{name}: zero page errors", errs[:3])
            ctx.close()
        b.close()
    httpd.shutdown()
    print(f"\n{'all journal-pro browser checks passed' if not fails else str(len(fails)) + ' check(s) failed'}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
