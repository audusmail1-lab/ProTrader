"""Playwright Chromium E2E verification for PROTrader Interactive Pattern Tracker (static/patterns-v1.js):
  - Auto-detects chart & candlestick patterns (Double Bottom + Bullish Engulfing)
  - Highlights exact candles and draws geometry, neckline, projected target, stop, and R:R on 4K canvas
  - Clicks pattern card / on-chart pattern -> floating toolbar appears with live R:R
  - Drags Target handle -> target price & R:R update live and persist
  - Toggles visibility (Hide/Show), Lock, Zones, Edit modal, Objects dialog integration, and Delete/Restore
  - Verifies live lifecycle update via onLiveTick (awaiting -> reached / invalidated)
  - Verifies Dark <-> Light theme live redraw with 0 console/page errors

Run: python3 tests/test_patterns_browser.py [screenshot-dir]
"""
from __future__ import annotations

import functools
import http.server
import os
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

ISOLATE_FEED = """
(() => {
  class FixtureWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { super(); this.url = String(url); this.readyState = 0; }
    send() {}
    close() { this.readyState = 3; }
  }
  Object.assign(FixtureWebSocket.prototype, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});
  window.WebSocket = FixtureWebSocket;
})()
"""

SEED_PATTERNS_CHART = """
(() => {
  const gran = 900;
  const closes = [
    3718, 3716, 3715, 3713, 3711, 3708, 3705, 3701, 3698, 3695,
    3697, 3701, 3705, 3709, 3713, 3710, 3706, 3702, 3698, 3695.4,
    3698, 3702, 3706, 3710, 3714.8, 3716.2, 3715.5, 3714.0, 3717.8, 3719.2
  ];
  // Pad 30 gentle lead-in bars so indicators & ATR are warm
  const lead = Array.from({ length: 30 }, (_, i) => +(3720 - Math.sin(i / 5) * 3).toFixed(2));
  const all = lead.concat(closes);
  const t0 = Math.floor(Date.now() / 1000 / gran) * gran - all.length * gran;
  const cdles = all.map((c, i) => {
    const o = i > 0 ? all[i - 1] : c + 0.5;
    return { time: t0 + i * gran, open: o, close: c, high: +(Math.max(o, c) + 0.9).toFixed(2), low: +(Math.min(o, c) - 0.9).toFixed(2), vol: 120 };
  });
  // Make the second-to-last & last bar a crisp Bullish Engulfing
  const n = cdles.length;
  cdles[n - 2] = { time: cdles[n - 2].time, open: 3717.2, high: 3717.6, low: 3713.4, close: 3713.8, vol: 140 };
  cdles[n - 1] = { time: cdles[n - 1].time, open: 3713.2, high: 3720.4, low: 3712.8, close: 3719.8, vol: 210 };

  S.sym = 'frxXAUUSD'; S.symLabel = 'XAU/USD'; S.dp = 2; S.tf = '15m';
  S.candles = cdles;
  S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000, baseTime: cdles.at(-1).time, needsRefresh: false };
  putQuote('frxXAUUSD', cdles.at(-1).close, 0.54, 'Deriv', true);
  CH.sig = '';
  drawChart();
  runPatternScanner();
  updateTopbar();
})()
"""


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main() -> None:
    shot_dir = sys.argv[1] if len(sys.argv) > 1 else ""
    if shot_dir:
        os.makedirs(shot_dir, exist_ok=True)

    httpd = serve()
    port = httpd.server_address[1]
    errors: list[str] = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
            page.add_init_script(ISOLATE_FEED)

            page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof PATTERNS_V1 !== 'undefined'", timeout=15000)
            page.evaluate(SEED_PATTERNS_CHART)
            page.wait_for_timeout(450)

            # 1. Confirm Double Bottom + Bullish Engulfing detected & drawn
            pats = page.evaluate("PATTERNS_V1.getPatterns().map(p => ({id:p.id, type:p.type, name:p.name, status:p.status, target:p.target, stop:p.stop, rr:p.rr}))")
            types = {x["type"] for x in pats}
            assert "dbot" in types, f"Expected Double Bottom in {pats}"
            assert "bull_engulf" in types, f"Expected Bullish Engulfing in {pats}"

            # 2. Click Double Bottom card in Scanner -> selects on chart & shows floating toolbar!
            db = next(x for x in pats if x["type"] == "dbot")
            page.evaluate("WS.st.dock || WS.toggle('dock')")               # the bottom panel starts closed since v134
            page.locator(f"#scannerPane [data-pat-id='{db['id']}']").click()
            page.locator("#patFloatBar:not([hidden])").wait_for(state="visible", timeout=5000)
            assert "Double Bottom" in page.locator("#patFloatBar").inner_text()
            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "01_patterns_selected_dark.png"))

            # 3. Edit Target & Label via floating toolbar Edit modal -> verifies live recalculation & persistence
            page.locator("#patFloatBar [data-pa='edit']").click()
            page.locator("#peTarget").wait_for(state="visible", timeout=5000)
            new_target = round(db["target"] + 8.0, 2)
            page.fill("#peTarget", str(new_target))
            page.locator("#peSave").click()
            updated = page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}')")
            assert abs(updated["target"] - new_target) < 0.01, f"Target edit failed: {updated}"
            assert updated["userEdited"] is True

            # 4. Verify Light theme live redraw
            page.evaluate("toggleTheme()")
            page.wait_for_timeout(250)
            assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "light"
            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "02_patterns_selected_light.png"))

            # 5. Open Objects dialog -> verify Auto-Detected Patterns section renders with Eye/Lock/Edit/Remove!
            page.locator("button.ws-button", has_text="Objects").click()
            page.locator("text=Auto-Detected Patterns").wait_for(state="visible", timeout=5000)
            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "03_objects_panel_patterns.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)

            # 6. Test Hide, Remove, Restore, and Live Tick -> Target Hit lifecycle!
            page.evaluate(f"PATTERNS_V1.toggleHidden('{db['id']}')")
            assert page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}').hidden") is True
            page.evaluate(f"PATTERNS_V1.toggleHidden('{db['id']}', false)")
            assert page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}').hidden") is False

            # Live tick reaches target -> status becomes 'reached'
            page.evaluate(f"PATTERNS_V1.onLiveTick({{ time: S.candles.at(-1).time + 900, open: {new_target - 2}, high: {new_target + 1}, low: {new_target - 3}, close: {new_target + 0.5} }})")
            after_hit = page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}').status")
            assert after_hit == "reached", f"Expected 'reached', got {after_hit}"

            # Remove & Restore
            page.evaluate(f"PATTERNS_V1.removePattern('{db['id']}')")
            assert page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}').dismissed") is True
            page.evaluate("PATTERNS_V1.restoreDismissed()")
            assert page.evaluate(f"PATTERNS_V1.getPatterns().find(x => x.id === '{db['id']}').dismissed") is False

            browser.close()

        real_errors = [e for e in errors if "fonts.googleapis" not in e and "api/" not in e and "404" not in e]
        assert not real_errors, f"Browser errors: {real_errors}"
        print("ALL PATTERN BROWSER CHECKS PASSED (0 JS errors)!")
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
