"""
Pro Indicator Suite v126 browser verification on Desktop (1440x900) and Mobile (390x844).
    LANG=en_US.UTF-8 python3 tests/test_pro_indicators_browser.py
"""
import functools
import http.server
import os
import socketserver
import threading

from playwright.sync_api import sync_playwright

from no_live_feed import no_live_feed

ROOT = os.path.join(os.path.dirname(__file__), "..")
PROXY = os.environ.get("HTTPS_PROXY", "")


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = functools.partial(Quiet, directory=ROOT)
    class Server(http.server.ThreadingHTTPServer):
        request_queue_size = 128
        daemon_threads = True
        allow_reuse_address = True

    httpd = Server(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


SEED_CANDLES = """
(() => {
  const tf = 900, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 260 * tf;
  let px = 1.0800;
  const arr = [];
  for (let i = 0; i < 260; i++) {
    let d = Math.sin(i * 0.24) * 0.0020 + (i % 45 === 20 ? 0.009 : i % 45 === 35 ? -0.0095 : 0);
    const open = px, close = +(open + d).toFixed(5);
    const high = +(Math.max(open, close) + 0.0008).toFixed(5);
    const low = +(Math.min(open, close) - 0.0008).toFixed(5);
    arr.push({ time: t0 + i * tf, open, high, low, close, vol: 0 });
    px = close;
  }
  S.sym = 'frxEURUSD';
  S.symLabel = 'EUR/USD';
  S.tf = '15m';
  S.candles = arr;
  S.wsConnected = true;
  if (typeof drawChart === 'function') drawChart();
  if (window.PRO_INDICATORS) PRO_INDICATORS.onCandles(arr);
})()
"""


def attach_errors(page, bucket):
    page.on("pageerror", lambda err: bucket.append(f"pageerror: {err}"))
    def _on_console(msg):
        if msg.type != "error":
            return
        loc = msg.location.get("url", "") if msg.location else ""
        # Static http.server has no backend /api/ routes; still fail on any missing /static/ or /vendor/ asset.
        if "/api/" in loc or "fonts.g" in loc:
            return
        bucket.append(f"console.{msg.type}: {msg.text} ({loc})")
    page.on("console", _on_console)
    page.on("response", lambda res: bucket.append(f"404 static: {res.url}") if res.status == 404 and ("/static/" in res.url or "/vendor/" in res.url) else None)


def check_flow(browser, url, label, viewport, theme_list):
    errors = []
    ctx = browser.new_context(viewport=viewport, service_workers="block")
    no_live_feed(ctx)
    page = ctx.new_page()
    attach_errors(page, errors)

    page.goto(url, wait_until="load")
    page.wait_for_function("() => window.PRO_INDICATORS && window.PRO_IND_SCHEMA && window.PRO_IND_ENGINE", timeout=15000)
    page.wait_for_timeout(300)

    # 1. Clean default state (masterVisible starts false)
    st0 = page.evaluate("() => PRO_INDICATORS.getState()")
    assert st0["masterVisible"] is False, f"{label}: expected clean default masterVisible=false"

    # Seed deterministic zero-volume candles so proxy badge & overlays have rich data
    page.evaluate(SEED_CANDLES)
    page.wait_for_timeout(250)

    # 2. Open Studio via Indicators menu on desktop or API fallback on mobile
    if label == "desktop":
        page.evaluate("() => { const d = document.querySelector('#ind-pro-studio')?.closest('details'); if (d) d.open = true; }")
        page.click("#ind-pro-studio")
    else:
        page.evaluate("() => PRO_INDICATORS.openStudio('nsFvg')")
    page.wait_for_selector("#proIndModal:not([hidden])", timeout=5000)

    # 3. Verify all 4 Studio tabs: Inputs / Style / Visibility / Docs
    for tab_key in ["inputs", "style", "visibility", "docs"]:
        page.click(f"#proIndModal [data-pro-tab='{tab_key}']")
        page.wait_for_timeout(60)
    page.click("#proIndModal [data-pro-tab='inputs']")

    # 4. Verify conditional dependsOn: disabling enableIfvg disables ifvgDeleteFilled
    page.evaluate("() => PRO_INDICATORS.openStudio('nsFvg')")
    page.wait_for_timeout(80)
    before_disabled = page.evaluate("""() => {
      const cb = document.querySelector("#proIndModal [data-pro-key='enableIfvg']");
      const dep = document.querySelector("#proIndModal [data-pro-key='ifvgDeleteFilled']");
      return { cb: !!cb, cbChecked: cb ? cb.checked : null, depDisabled: dep ? dep.disabled : null };
    }""")
    assert before_disabled["cb"] and before_disabled["depDisabled"] is False, f"{label}: {before_disabled}"
    page.click("#proIndModal [data-pro-key='enableIfvg']")
    page.wait_for_timeout(120)
    after_disabled = page.evaluate("""() => {
      const dep = document.querySelector("#proIndModal [data-pro-key='ifvgDeleteFilled']");
      return dep ? dep.disabled : null;
    }""")
    assert after_disabled is True, f"{label}: ifvgDeleteFilled did not disable when enableIfvg turned off"
    # Turn enableIfvg back on
    page.click("#proIndModal [data-pro-key='enableIfvg']")

    # 5. Test presets: ICT Scalper -> Swing SMC -> Order Flow Pro -> Clean
    page.click("#proIndModal [data-pro-preset='ict_scalper']")
    page.wait_for_timeout(200)
    ict = page.evaluate("() => ({ vis: PRO_INDICATORS.getState().masterVisible, hud: !document.getElementById('proMtfHud')?.hidden, strip: document.querySelectorAll('#proActiveStrip .pro-legend-row').length, breaks: PRO_INDICATORS.lastResult()?.structure?.breaks?.length || 0 })")
    assert ict["vis"] is True and ict["hud"] is True and ict["strip"] >= 5, f"{label}: ICT Scalper failed {ict}"

    # Verify themes render cleanly with zero errors
    for th in theme_list:
        page.evaluate(f"() => setThemeMode('{th}')")
        page.wait_for_timeout(100)

    page.click("#proIndModal [data-pro-preset='swing_smc']")
    page.wait_for_timeout(150)
    assert page.evaluate("() => PRO_INDICATORS.getState().activePreset") == "swing_smc"

    page.click("#proIndModal [data-pro-preset='order_flow_pro']")
    page.wait_for_timeout(220)
    page.click("#proIndModal [data-pro-pick='proOrderFlow']")
    page.wait_for_timeout(120)
    ofp = page.evaluate("""() => ({
      subVisible: !document.getElementById('proIndSubPane')?.hidden,
      isProxy: PRO_INDICATORS.lastResult()?.orderFlow?.isProxy,
      proxyBadge: !!document.querySelector('#proIndModal .pro-proxy-badge'),
      proxyText: document.querySelector('#proIndModal .pro-proxy-badge')?.textContent || '',
      subText: document.getElementById('proSubLegend')?.textContent || ''
    })""")
    assert ofp["subVisible"] is True, f"{label}: #proIndSubPane did not appear for Order Flow Pro: {ofp}"
    assert ofp["isProxy"] is True, f"{label}: expected Order Flow isProxy=true on zero-volume OHLCV"
    assert ofp["proxyBadge"] is True and "proxy" in ofp["proxyText"].lower(), f"{label}: missing .pro-proxy-badge: {ofp}"
    assert len(ofp["subText"].strip()) > 0, f"{label}: #proSubLegend is empty (sub-pane failed to paint): {ofp}"

    # 6. Test Master Hide-All toggle button (#proMasterBtn)
    page.click("#proMasterBtn")
    page.wait_for_timeout(120)
    assert page.evaluate("() => PRO_INDICATORS.getState().masterVisible") is False, f"{label}: #proMasterBtn did not hide overlays"
    assert page.evaluate("() => document.getElementById('proIndSubPane')?.hidden !== false"), f"{label}: subpane should hide when masterVisible=false"
    page.click("#proMasterBtn")
    page.wait_for_timeout(150)
    assert page.evaluate("() => PRO_INDICATORS.getState().masterVisible") is True, f"{label}: #proMasterBtn did not restore overlays"

    # 7. Test persistence across reload
    page.evaluate("() => { const m = document.getElementById('proIndModal'); if (m) m.hidden = true; }")
    page.reload(wait_until="load")
    page.wait_for_function("() => window.PRO_INDICATORS", timeout=15000)
    page.wait_for_timeout(200)
    reloaded = page.evaluate("() => ({ preset: PRO_INDICATORS.getState().activePreset, vis: PRO_INDICATORS.getState().masterVisible })")
    assert reloaded["preset"] == "order_flow_pro" and reloaded["vis"] is True, f"{label}: persistence failed {reloaded}"

    # 8. Open FVG Screener modal and verify table rows render
    page.evaluate(SEED_CANDLES)
    page.wait_for_timeout(120)
    page.evaluate("() => PRO_INDICATORS.openScreener()")
    page.wait_for_selector("#proScreenerModal:not([hidden])", timeout=5000)
    page.wait_for_timeout(200)
    scr_info = page.evaluate("() => ({ rows: document.querySelectorAll('#proScreenerModal tbody tr').length, txt: document.querySelector('#proScreenerModal tbody')?.textContent || '' })")
    assert scr_info["rows"] >= 1 and "EUR/USD" in scr_info["txt"], f"{label}: FVG Screener missing EUR/USD row: {scr_info}"
    scr_rows = scr_info["rows"]

    # 9. Test v133 EMA 20/50 Close Cross + Focused Settings + Dock + Swatch Popover + Cancel Rollback + Stoch + Legend Eye/Collapse
    page.evaluate("() => { document.getElementById('proScreenerModal').hidden = true; PRO_INDICATORS.setEmaEnabled(true); PRO_INDICATORS.setStochEnabled(true); }")
    page.wait_for_timeout(250)
    ema_info = page.evaluate("""() => ({
      emaOn: PRO_INDICATORS.getState().modules.emaCross.enabled,
      fastLen: PRO_INDICATORS.lastResult()?.emaCross?.fastLen,
      slowLen: PRO_INDICATORS.lastResult()?.emaCross?.slowLen,
      regime: PRO_INDICATORS.lastResult()?.emaCross?.latest?.regime,
      stochSub: !document.getElementById('proIndSubPane')?.hidden,
      legendText: document.getElementById('proActiveStrip')?.textContent || '',
      hasEye: document.querySelectorAll('#proActiveStrip [data-strip-eye]').length,
      hasGear: document.querySelectorAll('#proActiveStrip [data-strip-open]').length,
    })""")
    assert ema_info["emaOn"] and ema_info["fastLen"] == 20 and ema_info["slowLen"] == 50, f"{label}: EMA Cross failed {ema_info}"
    assert ema_info["stochSub"] is True and ema_info["hasEye"] >= 2 and ema_info["hasGear"] >= 2, f"{label}: Stoch/Legend failed {ema_info}"
    assert "EMA 20/50" in ema_info["legendText"] and "Stoch 14 1 3" in ema_info["legendText"], f"{label}: legend text missing {ema_info}"

    # Open Focused Settings Dialog for EMA Cross & check organized sections
    page.evaluate("() => PRO_INDICATORS.openSettings('emaCross')")
    page.wait_for_selector("#proIndModal .pro-ind-modal.is-focused", timeout=4000)
    secs = page.evaluate("() => Array.from(document.querySelectorAll('#proIndModal .pro-sec-hdr')).map(e => e.textContent.trim())")
    assert "FAST EMA" in secs and "SLOW EMA" in secs and "CROSSOVER & CLOUD" in secs, f"{label}: missing section headers {secs}"

    # Cancel rollback check
    page.fill("#proIndModal [data-pro-key='fastLen']", "12")
    page.wait_for_timeout(120)
    assert page.evaluate("() => PRO_INDICATORS.getState().modules.emaCross.inputs.fastLen") == 12
    page.click("#proCancelBtn")
    page.wait_for_timeout(120)
    assert page.evaluate("() => PRO_INDICATORS.getState().modules.emaCross.inputs.fastLen") == 20, f"{label}: Cancel did not revert fastLen"

    # Style tab: swatch popover + line width + line style + dock-to-right
    page.evaluate("() => PRO_INDICATORS.openSettings('emaCross')")
    page.click("#proIndModal [data-pro-tab='style']")
    page.wait_for_timeout(100)
    page.click("#proIndModal [data-sw-open='fastColor']")
    page.wait_for_selector("#proIndModal .pro-swatch-pop", timeout=3000)
    page.click("#proIndModal [data-sw-pick='fastColor'][data-sw-color='#2962FF']")
    page.wait_for_timeout(100)
    assert page.evaluate("() => PRO_INDICATORS.getState().modules.emaCross.style.fastColor") == "#2962FF"
    page.click("#proIndModal [data-pro-lw='fastWidth'][data-pro-val='3']")
    page.wait_for_timeout(80)
    assert page.evaluate("() => PRO_INDICATORS.getState().modules.emaCross.style.fastWidth") == 3
    page.click("#proDockBtn")
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.getElementById('proIndModal').classList.contains('is-docked')") is True
    page.click("#proOkBtn")
    page.wait_for_timeout(120)

    # 10. Test Institutional Order Blocks (proOrderBlocks) toggle, sections, boundsMode & zero errors
    page.evaluate("() => { PRO_INDICATORS.setOrderBlocksEnabled(true); PRO_INDICATORS.openSettings('proOrderBlocks'); }")
    page.wait_for_selector("#proIndModal .pro-ind-modal.is-focused", timeout=4000)
    page.click("#proIndModal [data-pro-tab='inputs']")
    page.wait_for_timeout(80)
    ob_secs = page.evaluate("() => Array.from(document.querySelectorAll('#proIndModal .pro-sec-hdr')).map(e => e.textContent.trim())")
    assert "TIMEFRAMES & DETECTION" in ob_secs and "MITIGATION & BREAKERS" in ob_secs and "VOLUMETRIC & CONFLUENCE" in ob_secs, f"{label}: OB sections missing {ob_secs}"
    page.select_option("#proIndModal [data-pro-key='boundsMode']", "body")
    page.wait_for_timeout(120)
    assert page.evaluate("() => PRO_INDICATORS.getState().modules.proOrderBlocks.inputs.boundsMode") == "body"
    page.click("#proOkBtn")
    page.wait_for_timeout(120)

    # Restore clean preset and verify active strip hides cleanly
    page.evaluate("() => { PRO_INDICATORS.applyPreset('clean'); }")
    page.wait_for_timeout(120)
    assert page.evaluate("() => document.getElementById('proActiveStrip')?.hidden !== false"), f"{label}: #proActiveStrip should hide on clean preset"

    # Ignore benign external font/network errors when offline
    real_errors = [e for e in errors if "fonts.g" not in e and "ERR_INTERNET_DISCONNECTED" not in e and "ERR_NAME_NOT_RESOLVED" not in e and "ERR_FAILED" not in e and "favicon" not in e]
    assert not real_errors, f"{label}: unexpected errors: {real_errors}"
    ctx.close()
    print(f"PASS {label}: clean default, 4 Studio tabs, dependsOn gating, 4 presets, proxy badge, subpane, MTF HUD, themes={theme_list}, persistence, screener ({scr_rows} rows), 0 page/console errors")


def main():
    httpd = serve()
    port = httpd.server_address[1]
    url = f"http://127.0.0.1:{port}/protrader_mobile.html"
    launch_kw = {"headless": True}
    if PROXY:
        launch_kw["proxy"] = {"server": PROXY, "bypass": "127.0.0.1,localhost"}          # the page itself is served from here
    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kw)
        try:
            check_flow(browser, url, "desktop", {"width": 1440, "height": 900}, ["dark", "light"])
            check_flow(browser, url, "mobile", {"width": 390, "height": 844}, ["dark", "light", "forest"])
        finally:
            browser.close()
            httpd.shutdown()
    print("ALL PRO INDICATOR BROWSER CHECKS PASSED")


if __name__ == "__main__":
    main()
