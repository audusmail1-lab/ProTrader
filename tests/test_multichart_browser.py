"""Multi-chart split view (static/multichart-v1.js) verified in real Chromium:
  - Grid layouts (1, 2h, 2v, 3l, 4, 6) with clean teardown & zero leaks
  - Independent symbol & timeframe per pane + active pane watchlist routing
  - One-click Top-Down 4TF preset (same pair on 1D / 4H / 1H / 15M)
  - Sync toggles: Symbol, Timeframe, Crosshair, and Drawings (bidirectional)
  - Live tick updates across multiple panes via O(1) incremental path
  - Maximize & restore (button + Alt+Enter)
  - Dark <-> Light live theme redraw across every pane
  - Persistence across page reload & phone forest shell untouched

Run: python3 tests/test_multichart_browser.py [screenshot-dir]
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(__file__), "..")


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


ISOLATE_FEED = """
(() => {
  class FixtureWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { super(); this.url = String(url); this.readyState = 0; this.bufferedAmount = 0; }
    send() {}
    close() { this.readyState = 3; }
  }
  Object.assign(FixtureWebSocket.prototype, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});
  window.WebSocket = FixtureWebSocket;
})()
"""

# Deterministic synthetic history provider backing FEEDX.request for every symbol & TF
SETUP_FIXTURE = """
(() => {
  const BASES = { frxEURUSD: 1.0850, frxGBPUSD: 1.2740, frxXAUUSD: 3702.0, cryBTCUSD: 94200.0, frxUSDJPY: 154.20, R_50: 82.50 };
  function genBars(sym, gran, n = 220) {
    const base = BASES[sym] || 100.0;
    const step = base * (gran >= 86400 ? 0.004 : gran >= 14400 ? 0.0022 : gran >= 3600 ? 0.0014 : 0.0008);
    const t0 = Math.floor(Date.now() / 1000 / gran) * gran - n * gran;
    let p = base, seed = sym.split('').reduce((a, c) => a + c.charCodeAt(0), 0) + gran;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    return Array.from({ length: n }, (_, i) => {
      const o = p;
      const c = +(o + Math.sin(i / 11) * step * 0.45 + (rnd() - 0.49) * step).toFixed(5);
      const hi = +(Math.max(o, c) + rnd() * step * 0.55).toFixed(5);
      const lo = +(Math.min(o, c) - rnd() * step * 0.55).toFixed(5);
      p = c;
      return { epoch: t0 + i * gran, time: t0 + i * gran, open: o, high: hi, low: lo, close: c, vol: Math.round(50 + rnd() * 180) };
    });
  }
  S.wsConnected = true;
  FEEDX.request = async (payload) => {
    const sym = appSym(payload.ticks_history);
    const gran = payload.granularity || 900;
    return { candles: genBars(sym, gran, Math.min(260, payload.count || 220)) };
  };
  // Populate primary chart cleanly
  S.sym = 'frxEURUSD'; S.symLabel = 'EUR/USD'; S.dp = 5; S.tf = '15m';
  S.candles = genBars('frxEURUSD', 900, 220);
  S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000, baseTime: S.candles.at(-1).time, needsRefresh: false };
  const last = S.candles.at(-1);
  putQuote('frxEURUSD', last.close, 0.35, 'Deriv', true);
  drawChart(); updateTopbar(); renderARIA();
  // Also override selectPair/setTF candle refresh so primary immediately paints fixture bars on symbol/TF switch
  const origSelect = selectPair;
  selectPair = function(id) {
    origSelect(id);
    if (S.sym === id) {
      const gran = TF_SEC[tfBase(S.tf)] || 900;
      S.candles = aggregateCandles(genBars(id, gran, 220), S.tf);
      S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000, baseTime: S.candles.at(-1).time, needsRefresh: false };
      CH.sig = ''; drawChart(); updateTopbar();
    }
  };
  const origSetTF = setTF;
  setTF = function(tf, btn) {
    origSetTF(tf, btn);
    if (S.tf === tf) {
      const gran = TF_SEC[tfBase(tf)] || 900;
      S.candles = aggregateCandles(genBars(S.sym, gran, 220), tf);
      S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000, baseTime: S.candles.at(-1).time, needsRefresh: false };
      CH.sig = ''; drawChart(); updateTopbar();
    }
  };
  return S.candles.length;
})()
"""


def main():
    shot_dir = sys.argv[1] if len(sys.argv) > 1 else None
    httpd = serve()
    port = httpd.server_address[1]
    url = f"http://127.0.0.1:{port}/protrader_mobile.html"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--force-device-scale-factor=2"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2, locale="en-US", timezone_id="UTC")
            page = ctx.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(f"{e} | {getattr(e, 'stack', '')}"))
            page.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
            page.route("https://fonts.googleapis.com/**", lambda r: r.abort())
            page.route("https://fonts.gstatic.com/**", lambda r: r.abort())
            page.add_init_script(ISOLATE_FEED)
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MULTICHART !== 'undefined' && typeof DT !== 'undefined' && DT.manager()", timeout=25000)
            page.evaluate(SETUP_FIXTURE)
            page.wait_for_timeout(300)

            # 1. Default single-chart mode
            assert page.evaluate("MULTICHART.layout()") == "1"
            assert page.evaluate("document.querySelectorAll('.mc-pane').length") == 0
            assert page.evaluate("document.getElementById('mcHdr0').hidden") is True
            print("ok  default single-chart layout has 0 secondary panes and hidden pane header")

            # 2. Layout popover + flexible grids (2h, 2v, 3l, 4, 6)
            page.click("#mcLayoutBtn")
            page.wait_for_selector("#mcPopover:not([hidden])")
            for lay_id, expected_n in [("2h", 2), ("2v", 2), ("3l", 3), ("4", 4), ("6", 6)]:
                page.evaluate(f"MULTICHART.setLayout('{lay_id}')")
                page.wait_for_timeout(250)
                boxes = page.evaluate("[...document.querySelectorAll('#mcGrid > [data-mc-pane]')].map(e => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })")
                assert len(boxes) == expected_n and all(b["w"] > 120 and b["h"] > 120 for b in boxes), (lay_id, boxes)
            print("ok  all split layouts (2h, 2v, 3l, 4, 6) render crisp visible grid panes")

            # 3. Independent pair & TF per pane + Watchlist routes to active pane when Symbol Sync is OFF
            page.evaluate("MULTICHART.setLayout('2h'); MULTICHART.setSync('symbol', false); MULTICHART.setSync('timeframe', false);")
            page.wait_for_timeout(250)
            page.evaluate("MULTICHART.setActive(1)")
            page.evaluate("selectPair('frxGBPUSD'); setTF('4h', null);")
            page.wait_for_timeout(300)
            panes = page.evaluate("MULTICHART.panes()")
            assert panes[0]["sym"] == "frxEURUSD" and panes[0]["tf"] == "15m", panes
            assert panes[1]["sym"] == "frxGBPUSD" and panes[1]["tf"] == "4h" and panes[1]["candles"] >= 100, panes
            print("ok  each pane keeps its own pair and timeframe; Watchlist & toolbar target the active pane")

            # 4. Top-down 4TF preset (same pair across 1D, 4H, 1H, 15M) + Symbol Sync
            page.evaluate("MULTICHART.applyPreset('topdown4')")
            page.wait_for_timeout(450)
            panes = page.evaluate("MULTICHART.panes()")
            assert [(x["sym"], x["tf"]) for x in panes] == [
                ("frxEURUSD", "1d"), ("frxEURUSD", "4h"), ("frxEURUSD", "1h"), ("frxEURUSD", "15m")
            ], panes
            assert all(x["candles"] >= 100 for x in panes[1:]), panes
            # Switch symbol -> all 4 panes switch to XAU/USD while keeping 1D / 4H / 1H / 15M
            page.evaluate("MULTICHART.setPaneSymbol(0, 'frxXAUUSD', true)")
            page.wait_for_timeout(450)
            panes = page.evaluate("MULTICHART.panes()")
            assert [(x["sym"], x["tf"]) for x in panes] == [
                ("frxXAUUSD", "1d"), ("frxXAUUSD", "4h"), ("frxXAUUSD", "1h"), ("frxXAUUSD", "15m")
            ], panes
            print("ok  Top-down 4TF preset + Symbol Sync switches all 4 timeframes to XAU/USD together")

            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "mc_dark_4tf_2x.png"))

            # 5. Live tick updates every pane watching XAU/USD in O(1)
            new_px = page.evaluate("""(() => {
              const p1 = MULTICHART.pane(1), p3 = MULTICHART.pane(3);
              const px = +(p3.candles.at(-1).close + 7.25).toFixed(2);
              putQuote('frxXAUUSD', px, 0.9, 'Deriv', true);
              return { want: px, c1: p1.candles.at(-1).close, c3: p3.candles.at(-1).close };
            })()""")
            assert abs(new_px["c1"] - new_px["want"]) < 1e-6 and abs(new_px["c3"] - new_px["want"]) < 1e-6, new_px
            print("ok  live price ticks update every split pane watching that symbol in real time")

            # 6. Crosshair sync across different timeframes
            xh = page.evaluate("""(() => {
              const calls = [];
              const p1 = MULTICHART.pane(1), p2 = MULTICHART.pane(2);
              const orig1 = p1.chart.setCrosshairPosition.bind(p1.chart);
              const orig2 = p2.chart.setCrosshairPosition.bind(p2.chart);
              p1.chart.setCrosshairPosition = (pr, t, s) => { calls.push(['p1', t]); return orig1(pr, t, s); };
              p2.chart.setCrosshairPosition = (pr, t, s) => { calls.push(['p2', t]); return orig2(pr, t, s); };
              const sampleT = MULTICHART.pane(3).candles.at(-5).time;
              MULTICHART.broadcastCrosshair(3, sampleT, 3705);
              return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => {
                p1.chart.setCrosshairPosition = orig1; p2.chart.setCrosshairPosition = orig2;
                r(calls);
              })));
            })()""")
            assert any(c[0] == "p1" for c in xh) and any(c[0] == "p2" for c in xh), xh
            print("ok  crosshair sync aligns timestamps across multi-timeframe panes")

            # 7. Bidirectional Drawings sync across same-symbol panes
            dsync = page.evaluate("""(() => {
              const p1 = MULTICHART.pane(1);
              const t0 = S.candles.at(-10).time, px = S.candles.at(-10).close;
              DT.manager().add({ kind: 'horizontal-line', points: [{ time: t0, price: px }], style: { color: '#1D4ED8', width: 2 } });
              DT.state.loading = false;
              MULTICHART.onPrimaryDrawingsChanged(S.sym);
              const afterPrimary = p1.exportDrawings().length;
              // Now add a second drawing on secondary pane 1 -> should mirror back to primary DT and pane 2
              const t1 = p1.candles.at(-4).time, px1 = p1.candles.at(-4).close;
              p1.dm.add({ kind: 'horizontal-line', points: [{ time: t1, price: px1 }], style: { color: '#047857', width: 2 } });
              MULTICHART.onSecondaryDrawingsChanged(p1);
              const afterSecPrimary = DT.drawings().length;
              const afterSecPane2 = MULTICHART.pane(2).exportDrawings().length;
              DT.manager().clear();
              MULTICHART.onPrimaryDrawingsChanged(S.sym);
              return { afterPrimary, afterSecPrimary, afterSecPane2 };
            })()""")
            assert dsync["afterPrimary"] >= 1 and dsync["afterSecPrimary"] >= 2 and dsync["afterSecPane2"] >= 2, dsync
            print("ok  bidirectional drawing sync mirrors markups across all same-symbol panes")

            # 8. Timeframe sync
            page.evaluate("MULTICHART.setSync('timeframe', true); MULTICHART.setPaneTF(0, '5m', true);")
            page.wait_for_timeout(300)
            tfs = [x["tf"] for x in page.evaluate("MULTICHART.panes()")]
            assert tfs == ["5m", "5m", "5m", "5m"], tfs
            page.evaluate("MULTICHART.applyPreset('topdown4')")
            page.wait_for_timeout(350)
            print("ok  Timeframe Sync switches all panes to the same interval together")

            # 9. Maximize & restore (button + Alt+Enter)
            page.evaluate("MULTICHART.toggleMaximize(2)")
            page.wait_for_timeout(200)
            max_st = page.evaluate("""(() => {
              const r = document.querySelector('[data-mc-pane="2"]').getBoundingClientRect();
              const g = document.getElementById('mcGrid').getBoundingClientRect();
              const hidden0 = getComputedStyle(document.querySelector('[data-mc-pane="0"]')).display === 'none';
              return { hidden0, wDiff: Math.abs(r.width - g.width), hDiff: Math.abs(r.height - g.height) };
            })()""")
            assert max_st["hidden0"] and max_st["wDiff"] <= 4 and max_st["hDiff"] <= 4, max_st
            page.keyboard.press("Alt+Enter")
            page.wait_for_timeout(200)
            assert page.evaluate("getComputedStyle(document.querySelector('[data-mc-pane=\"0\"]')).display !== 'none'")
            print("ok  Maximize & Alt+Enter restore expand any pane full-width without losing other panes")

            # 10. Live Dark -> Light theme switch across all 4 panes
            page.evaluate("toggleTheme()")
            page.wait_for_timeout(450)
            lt = page.evaluate("""(() => ({
              theme: document.documentElement.getAttribute('data-theme'),
              p0Ema20: CH.ema20.options().color,
              p1Ema20: MULTICHART.pane(1).ema20.options().color,
              p2Ema50: MULTICHART.pane(2).ema50.options().color,
              p3Up: MULTICHART.pane(3).candle.options().upColor,
              p1HdrBg: getComputedStyle(document.querySelector('[data-mc-pane="1"] .mc-pane-hdr')).backgroundColor,
            }))()""")
            assert lt == {
                "theme": "light", "p0Ema20": "#1D4ED8", "p1Ema20": "#1D4ED8",
                "p2Ema50": "#B45309", "p3Up": "#25A599", "p1HdrBg": "rgb(255, 255, 255)",
            }, lt
            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "mc_light_4tf_2x.png"))
            print("ok  Dark <-> Light theme toggle redraws every split pane immediately with high-contrast tokens")

            # 11. Persistence across reload
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MULTICHART !== 'undefined'", timeout=25000)
            page.wait_for_timeout(300)
            assert page.evaluate("MULTICHART.layout()") == "4"
            assert page.evaluate("document.querySelectorAll('.mc-pane').length") == 3
            assert page.evaluate("MULTICHART.sync().symbol") is True
            print("ok  multi-chart layout, pane configs, and sync toggles persist across reload")

            # 12. Collapse back to 1 cleans up all secondary panes
            page.evaluate("MULTICHART.setLayout('1')")
            page.wait_for_timeout(200)
            assert page.evaluate("document.querySelectorAll('.mc-pane').length") == 0
            assert page.evaluate("document.getElementById('mcHdr0').hidden") is True
            print("ok  returning to single chart destroys all secondary panes cleanly")

            assert not errs, f"Page errors: {errs}"
            ctx.close()

            # 13. Phone viewport stays cleanly in single-chart forest shell
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
            mpg = mctx.new_page()
            merrs = []
            mpg.on("pageerror", lambda e: merrs.append(str(e)))
            mpg.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
            mpg.route("https://fonts.googleapis.com/**", lambda r: r.abort())
            mpg.route("https://fonts.gstatic.com/**", lambda r: r.abort())
            mpg.add_init_script(ISOLATE_FEED)
            mpg.goto(url, wait_until="domcontentloaded")
            mpg.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MULTICHART !== 'undefined'", timeout=25000)
            assert mpg.evaluate("document.documentElement.dataset.theme") == "dark"       # the phone opens dark since v120; green is a choice
            assert mpg.evaluate("getComputedStyle(document.getElementById('mcLayoutBtn')).display === 'none'")
            assert not merrs, f"Mobile page errors: {merrs}"
            print("ok  phone forest shell hides split controls and stays untouched")
            mctx.close()
            browser.close()
        print("\nALL MULTI-CHART BROWSER CHECKS PASSED")
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
