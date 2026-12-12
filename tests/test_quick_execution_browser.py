"""
Quick Execution (opt-in one-tap Buy / Sell / Close), tested in a real browser
against protrader_mobile.html.   python3 tests/test_quick_execution_browser.py

Quotes are pinned (otQuote is replaced) so every check is deterministic.
No order leaves the browser: Quick trades Paper only.
"""
import functools
import http.server
import os
import socketserver
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(__file__), "..")
PROXY = os.environ.get("HTTPS_PROXY", "")
SHOTS = os.environ.get("QX_SHOTS", "")


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = functools.partial(Quiet, directory=ROOT)
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


SETUP = """
(() => {
  S.balance = 10000; S.riskPct = 1; S.trades = [];
  TR.positions = []; TR.orders = [];
  window.__px = 44000;
  otQuote = id => ({ ok: true, stale: false, bid: window.__px - 1, ask: window.__px + 1, last: window.__px, hasSpread: true, spread: 2 });
  otMarketOpen = () => true;
  LIVE.routing = () => false;
  Broker.latencyMs = 0;
  selectPair('R_75');
  const tf = TF_SEC[S.tf] || 900, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 239 * tf;
  S.candles = Array.from({ length: 240 }, (_, i) => { const o = 44000 + Math.sin(i / 9) * 120, c = 44000 + Math.sin((i + 1) / 9) * 120;
    return { time: t0 + i * tf, open: o, high: Math.max(o, c) + 40, low: Math.min(o, c) - 40, close: c, vol: 0 }; });
  S.wsConnected = true; drawChart();
  return otSpec('R_75');
})()
"""

# A valid first-time setup: fixed 0.5 lot, $50 max loss, $150 day cap, 2 losses -> 15 min.
FILL_SETUP = """
(() => {
  const b = document.getElementById('qxSetup');
  const set = (id, v) => { b.querySelector(id).value = v; };
  b.querySelector('[data-qx-size="lot"]').click();
  set('#qxLot', '0.5'); set('#qxMax', '50'); set('#qxDay', '150'); set('#qxN', '2'); set('#qxMin', '15');
})()
"""


def run(page, js):
    return page.evaluate(js)


def check_off_by_default(page):
    assert run(page, "localStorage.getItem('protrader.quick.v1')") is None, "opening the app must not write Quick settings"
    assert run(page, "document.getElementById('qxBar').hidden") is True
    assert run(page, "document.getElementById('qxPill').getAttribute('aria-pressed')") == "false"
    assert run(page, "QX.state().k") == "setup"
    # the guided ticket is unchanged: it still demands a stop
    e = run(page, "(() => { Object.assign(TK, {side:'buy', type:'market', volume: 0.5, slOn:false, sl:null, tpOn:false}); return OT.validate(); })()")
    assert "stop loss" in (e.get("sl") or ""), e


def check_setup(page):
    run(page, "QX.toggle()")                       # first tap on Quick opens the setup, does not turn it on
    assert run(page, "!document.getElementById('qxSetup').hidden")
    assert run(page, "QX.cfg().on") is False
    run(page, FILL_SETUP)
    go = page.locator("#qxSetup .qx-go")
    assert go.is_disabled(), "Turn on must wait for 'I understand'"
    page.locator("#qxAck").check()
    # a max loss above the 1% rule ($100 on $10,000) is refused
    run(page, "document.querySelector('#qxMax').value = '250'")
    go.click()
    err = run(page, "document.getElementById('qxErr').textContent")
    assert "at most $100" in err, err
    assert run(page, "localStorage.getItem('protrader.quick.v1')") is None
    # a daily cap above 3% is refused too
    run(page, "document.querySelector('#qxMax').value = '50'; document.querySelector('#qxDay').value = '400'")
    go.click()
    assert "at most $300" in run(page, "document.getElementById('qxErr').textContent")
    run(page, "document.querySelector('#qxDay').value = '150'")
    go.click()
    assert run(page, "document.getElementById('qxSetup').hidden") is True
    c = run(page, "QX.cfg()")
    assert c["setup"] and c["on"] and c["maxLoss"] == 50 and c["dayCap"] == 150 and c["lot"] == 0.5, c
    assert run(page, "document.getElementById('qxBar').hidden") is False
    assert run(page, "QX.state().k") == "ready"
    # after setup the switch is a plain toggle, both ways
    run(page, "QX.toggle()")
    assert run(page, "QX.cfg().on") is False and run(page, "document.getElementById('qxBar').hidden") is True
    run(page, "QX.toggle()")
    assert run(page, "QX.cfg().on") is True and run(page, "document.getElementById('qxSetup').hidden") is True


def check_quick_trade(page):
    page.locator("#qxBar .qx-buy").click()
    page.wait_for_function("TR.positions.length === 1")
    p = run(page, "TR.positions[0]")
    assert p["mode"] == "quick" and p["side"] == "buy" and p["volume"] == 0.5, p
    assert p["sl"] is not None and p["sl"] < p["entry"] and p["tp"] is None, p
    loss = run(page, "-otPnl('buy', TR.positions[0].entry, TR.positions[0].sl, 0.5, 'R_75')")
    assert 45 <= loss <= 50.01, f"emergency stop must lose at most the max loss: {loss}"
    # the guided ticket was left as the trader had it
    assert run(page, "TK.slOn") is False
    # a double tap does not open a second trade
    page.wait_for_timeout(750)
    page.locator("#qxBar .qx-sell").click()
    page.locator("#qxBar .qx-sell").click()
    page.wait_for_timeout(300)
    assert run(page, "TR.positions.length") == 2, "the second tap inside 700 ms must be ignored"
    # CLOSE exits everything on this symbol in one tap and the journal fills say "quick"
    page.wait_for_timeout(600)
    run(page, "QX.render()")
    assert not page.locator("#qxBar .qx-close").is_disabled()
    page.locator("#qxBar .qx-close").click()
    page.wait_for_function("TR.positions.length === 0")
    modes = run(page, "S.trades.map(t => t.mode)")
    assert modes == ["quick", "quick"], modes
    assert run(page, "S.trades[0].reason") == "Quick close"


def check_take_profit(page):
    run(page, "QX._cfg.tpOn = true; QX._cfg.tpUsd = 25; QX.save(); QX._last = 0")
    pl = run(page, "QX.plan('sell')")
    assert pl["tp"] is not None and pl["tp"] < pl["entry"] < pl["sl"], pl
    gain = run(page, f"otPnl('sell', {pl['entry']}, {pl['tp']}, {pl['lots']}, 'R_75')")
    assert 24.99 <= gain <= 27, gain
    run(page, "QX._cfg.tpOn = false; QX.save()")


def check_cooldown(page):
    now = run(page, "Date.now()")
    run(page, f"""(() => {{ QX._cfg.streakFrom = 0; S.trades = [
        {{id: 501, sym:'R_75', type:'buy', entry: 1, exit: 1, volume: 0.5, pnl: -40, closeTime: {now} - 60000, final: true, mode: 'quick'}},
        {{id: 502, sym:'R_75', type:'buy', entry: 2, exit: 2, volume: 0.5, pnl: -38, closeTime: {now} - 30000, final: true, mode: 'quick'}}];
        QX.render(); }})()""")
    st = run(page, "QX.state()")
    assert st["k"] == "cool" and "2 quick losses in a row" in st["msg"], st
    assert page.locator("#qxBar .qx-buy").is_disabled() and page.locator("#qxBar .qx-sell").is_disabled()
    run(page, "QX._last = 0; QX.trade('buy')")
    page.wait_for_timeout(200)
    assert run(page, "TR.positions.length") == 0, "a locked Quick must not trade"
    # a guided loss in between does not count toward the quick streak; a quick win resets it
    run(page, f"S.trades[1].mode = 'guided'; QX.render()")
    assert run(page, "QX.state().k") == "ready"
    run(page, f"S.trades[1].mode = 'quick'; S.trades.push({{id: 503, sym:'R_75', type:'buy', entry: 3, exit: 3, volume: 0.5, pnl: 12, closeTime: {now} - 1000, final: true, mode: 'quick'}}); QX.render()")
    assert run(page, "QX.state().k") == "ready"
    # once the pause is served, the count starts again from zero
    run(page, f"S.trades.pop(); S.trades.forEach(t => t.closeTime -= 16 * 60000); QX.render()")
    assert run(page, "QX.state().k") == "ready"
    assert run(page, "QX.streak().n") == 0
    run(page, "S.trades = []; QX._cfg.streakFrom = 0; QX.save(); QX.render()")


def check_daily_cap(page):
    now = run(page, "Date.now()")
    run(page, f"S.trades = [{{id: 601, sym:'R_75', type:'sell', entry: 1, exit: 1, volume: 1, pnl: -151, closeTime: {now} - 1000, final: true, mode: 'guided'}}]; QX._cfg.streakFrom = {now}; QX.render()")
    st = run(page, "QX.state()")
    assert st["k"] == "day" and "Done for today" in st["msg"], st
    assert page.locator("#qxBar .qx-buy").is_disabled()
    run(page, "S.trades = []; QX.render()")
    assert run(page, "QX.state().k") == "ready"


def check_account_rules_still_apply(page):
    # three losing trades today: the account's own day stop locks Quick as well
    now = run(page, "Date.now()")
    run(page, f"""S.trades = [1,2,3].map(i => ({{id: 700 + i, sym:'R_75', pair:'Vol 75', type:'buy', entry: i, exit: i, volume: 0.01, pnl: -5, closeTime: {now} - i * 1000, final: true, mode: 'guided'}})); QX.render()""")
    assert run(page, "QX.state().k") == "day"
    run(page, "S.trades = []; QX.render()")
    # a lot too big for the max loss is refused before anything is sent
    run(page, "QX._cfg.lot = 50; QX.save(); QX._last = 0")
    pl = run(page, "QX.plan('buy')")
    assert pl.get("err") and "closer than this market allows" in pl["err"], pl
    run(page, "QX._cfg.lot = 0.5; QX.save()")
    # risk-% sizing: the lot is chosen so the wide stop loses at most the budget
    run(page, "QX._cfg.sizeMode = 'pct'; QX._cfg.pct = 0.4; QX.save()")
    pl = run(page, "QX.plan('buy')")
    loss = run(page, f"-otPnl('buy', {pl['entry']}, {pl['sl']}, {pl['lots']}, 'R_75')")
    assert not pl.get("err") and loss <= 40.01, (pl, loss)
    run(page, "QX._cfg.sizeMode = 'lot'; QX.save()")


def check_paper_only(page):
    # a broker route (MT5 / cTrader) refuses Quick in this build: nothing is sent
    run(page, "window.__route = acctRoute; acctRoute = () => ({ kind: 'ctr', paper: false, real: false, label: 'cTrader demo', short: 'cTrader DEMO' }); QX.render()")
    st = run(page, "QX.state()")
    assert st["k"] == "route" and "Paper only" in st["msg"], st
    assert page.locator("#qxBar .qx-buy").is_disabled()
    run(page, "QX._last = 0; QX.trade('buy')")
    page.wait_for_timeout(200)
    assert run(page, "TR.positions.length") == 0
    run(page, "acctRoute = window.__route; QX.render()")
    assert run(page, "QX.state().k") == "ready"


def shoot(page, name):
    if SHOTS:
        page.screenshot(path=os.path.join(SHOTS, name))


def main():
    httpd = serve()
    port = httpd.server_address[1]
    args = ["--ignore-certificate-errors"]
    if PROXY:
        args += [f"--proxy-server={PROXY}", "--proxy-bypass-list=127.0.0.1;localhost;<local>"]
    with sync_playwright() as p:
        b = p.chromium.launch(args=args)
        for label, opts in [("desktop", {"viewport": {"width": 1440, "height": 900}}), ("phone", dict(p.devices["iPhone 13"]))]:
            ctx = b.new_context(locale="en-US", timezone_id="UTC", ignore_https_errors=True, **opts)
            page = ctx.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            page.wait_for_function("typeof OT !== 'undefined' && typeof QX !== 'undefined' && typeof LEVELS !== 'undefined'")
            page.wait_for_timeout(1500)
            run(page, SETUP)
            for name, fn in [("off by default", check_off_by_default), ("first-time setup", check_setup),
                             ("one-tap trade and close", check_quick_trade), ("optional take profit", check_take_profit),
                             ("cooldown", check_cooldown), ("daily cap", check_daily_cap),
                             ("account rules still apply", check_account_rules_still_apply), ("paper only", check_paper_only)]:
                fn(page)
                print(f"ok  {label}: {name}")
            assert not errs, errs
            ctx.close()
        b.close()
    httpd.shutdown()
    print("all quick-execution browser checks passed")


if __name__ == "__main__":
    main()
