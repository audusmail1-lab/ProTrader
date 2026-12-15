"""
Quick Execution in a real browser, against protrader_mobile.html.
    LANG=en_US.UTF-8 python3 tests/test_quick_execution_browser.py

Quick Execution is opt-in: off by default, a setup with an explicit "I understand"
before it can be switched on, then one-tap BUY, SELL and CLOSE on the chart.
Every quick trade carries an emergency stop where it loses the max loss per trade,
is tagged "quick" for the journal, and the daily cap and cooldown lock the buttons.
It runs on the Paper account only: on a broker route the buttons stay locked.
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
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# EUR/USD at a fixed quote with a 0.8-pip spread, a paper balance of 10,000 and
# a 1-minute chart, so every number below can be worked out by hand.
SETUP = """
(() => {
  S.balance = 10000; S.riskPct = 1; S.trades = []; S.posStats = null;
  TR.positions = []; TR.orders = []; TR.seq = 1;
  window.__px = 1.08400;
  otQuote = id => ({ ok: true, stale: false, bid: window.__px, ask: +(window.__px + 0.00008).toFixed(5), last: window.__px,
                     hasSpread: true, spread: 0.00008, src: 'test', age: 0, exec: false });
  otMarketOpen = () => true;
  LIVE.routing = () => false; LIVE.on = false;
  Broker.latencyMs = 5;
  selectPair('frxEURUSD');
  S.tf = '1m';
  const tf = 60, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 239 * tf;
  // candles 10 pips high to low: ATR(14) is 0.0010
  S.candles = Array.from({ length: 240 }, (_, i) => ({ time: t0 + i * tf, open: 1.0840, high: 1.0845, low: 1.0835, close: 1.0840, vol: 0 }));
  S.wsConnected = true; drawChart();
  localStorage.removeItem(QX.KEY);
  QX.st = { setup: null, ack: false, on: false, lockDay: null, streakFrom: 0 };
  QX.busy = false; QX._last = 0; QX.render();
  document.querySelectorAll('dialog').forEach(d => d.remove());
})()
"""


def run(page, js):
    return page.evaluate(js)


def fresh(page):
    run(page, SETUP)
    page.wait_for_timeout(100)


def toggle(page):
    """The chart toolbar's Quick button on a desktop, the top bar's on a phone."""
    return "#qxToggle" if run(page, "getComputedStyle(document.getElementById('qxToggle')).display !== 'none'") else "#qxToggleM"


def turn_on(page, **over):
    """Set up through the real dialog: fixed 0.10 lots, 1% max loss, 3% daily cap, 3 losses / 15 min."""
    page.click(toggle(page))
    page.wait_for_selector("dialog.qx-dialog[open]")
    for sel, v in over.items():
        page.fill(sel, str(v))
    page.check("#qxsAck")
    page.click('[data-qx="save"]')
    page.wait_for_timeout(150)
    assert run(page, "QX.active()"), run(page, "document.getElementById('qxsErr')?.textContent")


def today_loss(page, n, pnl, ago_ms=1000):
    """n closed paper trades today with this P&L each, the last one `ago_ms` ago, as separate positions.
    The balance moves with them, as a real close moves it."""
    run(page, f"""(() => {{ const now = Date.now(); window.__tid = (window.__tid || 900);
      for (let i = 0; i < {n}; i++) S.trades.push({{ id: ++window.__tid, sym: 'frxEURUSD', pair: 'EUR/USD', type: 'buy', volume: 0.1,
        entry: 1.084, exit: 1.083, pnl: {pnl}, openTime: now - 60000 * ({n} - i) - 5000, closeTime: now - {ago_ms} - 1000 * ({n} - 1 - i),
        won: {str(True).lower()} && {pnl} > 0, reason: 'Quick close', mode: 'quick' }});
      S.balance += {n} * {pnl}; QX.render(); }})()""")


def check_off_by_default(page):
    """Nothing quick is on the chart until the trader sets it up; the toggle opens the setup."""
    fresh(page)
    r = run(page, "({ hidden: document.getElementById('qxBar').hidden, pressed: document.querySelector('%s').getAttribute('aria-pressed'), ready: QX.ready(), active: QX.active() })" % toggle(page))
    assert r == {"hidden": True, "pressed": "false", "ready": False, "active": False}, r
    # a tap that reaches trade() while off sends nothing
    run(page, "QX.trade('buy')")
    page.wait_for_timeout(100)
    assert run(page, "TR.positions.length") == 0
    page.click(toggle(page))
    page.wait_for_selector("dialog.qx-dialog[open]")
    assert "Set up Quick Execution" in page.text_content("dialog.qx-dialog h2")
    assert not run(page, "document.getElementById('qxsAck').checked"), "the acknowledgement starts unticked"


def check_setup_needs_acknowledgement_and_sane_limits(page):
    """The limits are percentages of the account and can't be set looser than 1% a trade, 3% a day."""
    fresh(page)
    page.click(toggle(page))
    page.wait_for_selector("dialog.qx-dialog[open]")
    d = run(page, "({ max: document.getElementById('qxsMax').value, cap: document.getElementById('qxsCap').value, money: [...document.querySelectorAll('[data-qx-money]')].map(e => e.textContent) })")
    assert d["max"] == "1" and d["cap"] == "3" and d["money"] == ["= $100.00 now", "= $300.00 today"], d
    page.click('[data-qx="save"]')
    assert "skips the guided checks" in page.text_content("#qxsErr"), page.text_content("#qxsErr")
    assert not run(page, "QX.ready()")
    page.check("#qxsAck")
    page.fill("#qxsMax", "2")            # looser than the 1% rule
    page.click('[data-qx="save"]')
    assert "at most 1%" in page.text_content("#qxsErr"), page.text_content("#qxsErr")
    page.fill("#qxsMax", "1")
    page.fill("#qxsCap", "5")            # looser than the 3% rule
    page.click('[data-qx="save"]')
    assert "at most 3%" in page.text_content("#qxsErr"), page.text_content("#qxsErr")
    page.fill("#qxsCap", "0.5")          # a cap below one max-loss trade
    page.click('[data-qx="save"]')
    assert "at least one max-loss trade" in page.text_content("#qxsErr"), page.text_content("#qxsErr")
    page.fill("#qxsMax", "0.5")          # tighter than the rules is allowed
    page.fill("#qxsCap", "2")
    page.click('[data-qx="save"]')
    page.wait_for_timeout(100)
    r = run(page, "({ active: QX.active(), hidden: document.getElementById('qxBar').hidden, stored: JSON.parse(localStorage.getItem(QX.KEY)), lim: QX.limits() })")
    assert r["active"] and not r["hidden"], r
    assert r["stored"]["ack"] is True and r["stored"]["setup"]["maxLossPct"] == 0.5 and r["stored"]["setup"]["dailyCapPct"] == 2, r
    assert r["lim"]["maxLoss"] == 50 and r["lim"]["dailyCap"] == 200, r
    # a setup stored looser than the rules (edited by hand, or the old dollar setup) is not loaded
    for bad in ('{"maxLossPct": 5, "dailyCapPct": 3}', '{"maxLoss": 500, "dailyCap": 1500}'):
        run(page, """(() => { const st = JSON.parse(localStorage.getItem(QX.KEY)); Object.assign(st.setup, %s);
            if (st.setup.maxLoss) { delete st.setup.maxLossPct; delete st.setup.dailyCapPct; }
            localStorage.setItem(QX.KEY, JSON.stringify(st)); QX.load(); QX.render(); })()""" % bad)
        assert run(page, "({ ready: QX.ready(), on: QX.active() })") == {"ready": False, "on": False}, bad
        run(page, "localStorage.setItem(QX.KEY, JSON.stringify({ setup: Object.assign({}, QX.DEF), ack: true, on: true })); QX.load()")


def check_limits_follow_the_account(page):
    """1% of the lower of balance and equity a trade; 3% of today's starting equity a day."""
    fresh(page)
    turn_on(page)
    run(page, "S.balance = 20000; QX.render()")
    assert run(page, "QX.limits()") == {"base": 20000, "start": 20000, "maxLoss": 200, "dailyCap": 600}
    page.click("#qxBuy")
    page.wait_for_timeout(150)
    loss = run(page, "(() => { const p = TR.positions[0]; return otPnl(p.side, p.entry, p.sl, p.volume, p.symbol); })()")
    assert -200 - 1e-6 <= loss <= -199, loss
    # the open trade is 40 pips down: equity 19,960, so the next trade's max loss is 1% of that
    run(page, "window.__px = 1.08008; QX.render()")
    lim = run(page, "QX.limits()")
    assert lim["base"] == 19960 and lim["maxLoss"] == 199.6 and lim["dailyCap"] == 600, lim


def check_buy_has_an_emergency_stop_at_the_max_loss(page):
    fresh(page)
    turn_on(page)
    page.click("#qxBuy")
    page.wait_for_timeout(150)
    p = run(page, """(() => { const p = TR.positions[0]; return p && { side: p.side, volume: p.volume, entry: p.entry, sl: p.sl, tp: p.tp, mode: p.mode,
        loss: otPnl(p.side, p.entry, p.sl, p.volume, p.symbol) }; })()""")
    assert p and p["side"] == "buy" and p["volume"] == 0.1 and p["mode"] == "quick", p
    assert p["entry"] == 1.08408, p                       # filled at the ask
    assert p["tp"] is None, "no forced take profit"
    assert -100.0 - 1e-6 <= p["loss"] <= -99.0, p        # the stop loses the max loss (1% of 10,000), never more
    assert abs(p["sl"] - 1.07408) < 1e-9, p               # 100 pips on 0.10 lots of EUR/USD = $100
    # the guided ticket was not touched
    assert run(page, "TK.slOn === false || TK.slOn === true") and run(page, "document.querySelectorAll('#positionsPane .qx-tag').length") == 1


def check_sell_with_optional_take_profit(page):
    fresh(page)
    turn_on(page)
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.check("#qxsTpOn")
    page.fill("#qxsTp", "30")
    page.click('[data-qx="save"]')
    page.wait_for_timeout(100)
    page.click("#qxSell")
    page.wait_for_timeout(150)
    p = run(page, "(() => { const p = TR.positions[0]; return { side: p.side, entry: p.entry, sl: p.sl, tp: p.tp, win: otPnl(p.side, p.entry, p.tp, p.volume, p.symbol), loss: otPnl(p.side, p.entry, p.sl, p.volume, p.symbol) }; })()")
    assert p["side"] == "sell" and p["entry"] == 1.084, p
    assert p["sl"] > p["entry"] and p["tp"] < p["entry"], p
    assert 30 - 1e-6 <= p["win"] <= 31, p
    assert -100 - 1e-6 <= p["loss"] <= -99, p


def check_close_is_one_tap_and_tagged_quick(page):
    fresh(page)
    turn_on(page)
    page.click("#qxBuy")
    page.wait_for_timeout(700)
    page.click("#qxSell")
    page.wait_for_timeout(150)
    # a guided (ticket) trade on the same chart is not closed by the quick CLOSE
    run(page, "OT.openPosition({ symbol: 'frxEURUSD', side: 'buy', volume: 0.1, stopLoss: 1.083, takeProfit: null, accountId: TR.acct.id }, 1.08408)")
    run(page, "window.__px = 1.08450; QX.render()")
    page.wait_for_timeout(600)
    assert "2 open" in page.text_content("#qxCloseSub"), page.text_content("#qxCloseSub")
    page.click("#qxClose")
    page.wait_for_timeout(300)
    r = run(page, "({ open: TR.positions.map(p => p.mode), trades: S.trades.map(t => ({ mode: t.mode, reason: t.reason, type: t.type })) })")
    assert r["open"] == ["guided"], r
    assert sorted(t["type"] for t in r["trades"]) == ["buy", "sell"] and all(t["mode"] == "quick" and t["reason"] == "Quick close" for t in r["trades"]), r
    assert run(page, "document.getElementById('qxClose').disabled"), "CLOSE is greyed out with nothing quick open"
    # journal positions keep the tag; the paper list nets them per position
    assert run(page, "paperPositions(S.trades).every(p => p.mode === 'quick')")


def check_daily_cap_room_and_lock(page):
    fresh(page)
    turn_on(page)
    today_loss(page, 1, -150)            # $150 of the $300 cap left; a trade can lose 1% of 9,850 = $98.50
    page.click("#qxBuy")                 # allowed
    page.wait_for_timeout(700)
    assert run(page, "TR.positions.length") == 1
    page.click("#qxSell")                # $51.50 left once the open trade's stop counts: refused
    page.wait_for_timeout(150)
    assert run(page, "TR.positions.length") == 1, "a trade that could pass the cap is refused"
    msg = run(page, "document.getElementById('voiceText').textContent")
    # the open buy is $0.80 down (the spread), so 1% of the lower equity: $98.49, the stop rounded inside it
    assert "Only $51.50" in msg and "$300.00 cap" in msg and "can lose $98.40" in msg, msg
    # another loss closes on the account: today's loss reaches the 3% cap
    today_loss(page, 1, -150)
    page.wait_for_timeout(600)
    r = run(page, "({ lock: QX.lock(), day: QX.st.lockDay, sell: document.getElementById('qxSell').disabled, buy: document.getElementById('qxBuy').disabled, close: document.getElementById('qxClose').disabled, meta: document.getElementById('qxMeta').textContent })")
    assert r["lock"] and r["lock"]["kind"] == "day" and r["day"] == run(page, "QX.dayKey()"), r
    assert "3% of the account" in r["lock"]["text"], r
    assert r["sell"] and r["buy"] and not r["close"], ("entries lock, exiting stays one tap", r)
    assert "Locked until tomorrow" in r["meta"], r
    run(page, "QX.trade('buy')")
    page.wait_for_timeout(100)
    assert run(page, "TR.positions.length") == 1
    # closing the trade and a later win do not unlock the day
    page.click("#qxClose")
    page.wait_for_timeout(300)
    assert run(page, "TR.positions.length") == 0
    today_loss(page, 1, 300)
    assert run(page, "QX.lock() && QX.lock().kind") == "day"
    # the limits cannot be loosened while locked
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    assert run(page, "document.querySelector('[data-qx=\"save\"]').disabled && !!document.querySelector('[data-qx-locked]')")
    run(page, "document.querySelectorAll('dialog').forEach(d => d.close())")
    # tomorrow it opens again
    assert run(page, "(() => { const real = Date.now; Date.now = () => real() + 86400000; try { return QX.lock(); } finally { Date.now = real; } })()") is None


def check_cooldown_after_losses_in_a_row(page):
    fresh(page)
    turn_on(page)
    today_loss(page, 2, -10, ago_ms=120000)
    page.wait_for_timeout(100)
    assert run(page, "QX.lock()") is None and "2/3" in page.text_content("#qxMeta")
    today_loss(page, 1, -10, ago_ms=60000)
    page.wait_for_timeout(600)
    r = run(page, "({ lock: QX.lock(), buy: document.getElementById('qxBuy').disabled, meta: document.getElementById('qxMeta').textContent })")
    assert r["lock"] and r["lock"]["kind"] == "cool" and r["buy"], r
    assert "Cooldown 14:" in r["meta"], r
    run(page, "QX.trade('buy')")
    page.wait_for_timeout(100)
    assert run(page, "TR.positions.length") == 0
    # after 15 minutes the buttons unlock and the count starts again
    r = run(page, "(() => { const real = Date.now; Date.now = () => real() + 15 * 60000; try { const l = QX.lock(); return { l, d: QX.day().streak }; } finally { Date.now = real; } })()")
    assert r["l"] is None and r["d"] == 0, r


def check_live_routes_stay_locked(page):
    fresh(page)
    turn_on(page)
    run(page, "window.__route = acctRoute; acctRoute = () => ({ kind: 'mt5', paper: false, real: true, label: 'MT5 real', short: 'MT5 REAL' }); QX.render()")
    page.wait_for_timeout(100)
    try:
        r = run(page, "({ buy: document.getElementById('qxBuy').disabled, sell: document.getElementById('qxSell').disabled, meta: document.getElementById('qxMeta').textContent })")
        assert r["buy"] and r["sell"] and "Paper only" in r["meta"], r
        run(page, "QX.trade('buy')")
        page.wait_for_timeout(100)
        assert run(page, "TR.positions.length") == 0
    finally:
        run(page, "acctRoute = window.__route; QX.render()")


def check_risk_percent_sizes_to_a_wide_stop(page):
    fresh(page)
    turn_on(page)
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.click('[data-size="risk"]')
    page.fill("#qxsRisk", "0.3")          # $30, under the 1% ($100) max loss
    page.click('[data-qx="save"]')
    page.wait_for_timeout(100)
    page.click("#qxBuy")
    page.wait_for_timeout(150)
    p = run(page, "(() => { const p = TR.positions[0]; return { volume: p.volume, dist: p.entry - p.sl, loss: otPnl(p.side, p.entry, p.sl, p.volume, p.symbol) }; })()")
    assert p["volume"] == 0.1, p                           # $30 over three ATRs (30 pips) = 0.10 lots
    assert -30 - 1e-6 <= p["loss"] <= -29, p
    assert p["dist"] >= 0.0029, p


def check_survives_a_reload(page, port):
    fresh(page)
    turn_on(page)
    page.click("#qxBuy")
    page.wait_for_timeout(150)
    run(page, "OT.save()")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("typeof QX !== 'undefined' && typeof OT !== 'undefined' && CH.ready")
    page.wait_for_timeout(1200)
    r = run(page, "({ active: QX.active(), mode: TR.positions.map(p => p.mode), hidden: document.getElementById('qxBar').hidden })")
    assert r["active"] and r["mode"] == ["quick"] and not r["hidden"], r
    run(page, "TR.positions = []; OT.save(); localStorage.removeItem(QX.KEY)")


def main():
    httpd = serve()
    port = httpd.server_address[1]
    args = ["--ignore-certificate-errors"]
    if PROXY:
        args += [f"--proxy-server={PROXY}", "--proxy-bypass-list=127.0.0.1;localhost;<local>"]
    failed = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=args)
        for label, ctx in (("desktop", {"viewport": {"width": 1440, "height": 900}}),
                           ("phone", {"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True})):
            page = no_live_feed(b.new_context(**ctx)).new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            page.wait_for_function("typeof QX !== 'undefined' && typeof OT !== 'undefined' && CH.ready")
            page.wait_for_timeout(1500)
            checks = [
                ("off by default", check_off_by_default),
                ("setup needs the acknowledgement and sane limits", check_setup_needs_acknowledgement_and_sane_limits),
                ("buy carries an emergency stop at the max loss", check_buy_has_an_emergency_stop_at_the_max_loss),
                ("limits follow the account: 1% a trade, 3% a day", check_limits_follow_the_account),
                ("sell with the optional take profit", check_sell_with_optional_take_profit),
                ("close is one tap and trades are tagged quick", check_close_is_one_tap_and_tagged_quick),
                ("daily cap: room check and lock for the day", check_daily_cap_room_and_lock),
                ("cooldown after losses in a row", check_cooldown_after_losses_in_a_row),
                ("broker routes stay locked", check_live_routes_stay_locked),
                ("risk % sizes to a wide stop", check_risk_percent_sizes_to_a_wide_stop),
            ]
            if label == "phone":
                checks = checks[:3] + [("close is one tap and trades are tagged quick", check_close_is_one_tap_and_tagged_quick)]
            for name, fn in checks:
                try:
                    fn(page)
                    print(f"ok  [{label}] {name}")
                except AssertionError as e:
                    failed.append(f"[{label}] {name}")
                    print(f"FAIL [{label}] {name}: {e}")
            if label == "desktop":
                try:
                    check_survives_a_reload(page, port)
                    print("ok  [desktop] survives a reload")
                except AssertionError as e:
                    failed.append("[desktop] survives a reload")
                    print(f"FAIL [desktop] survives a reload: {e}")
            if errs:
                failed.append(f"[{label}] page errors")
                print("page errors:", errs)
            page.close()
        b.close()
    httpd.shutdown()
    if failed:
        raise SystemExit(f"{len(failed)} check(s) failed: {failed}")
    print("all quick-execution browser checks passed")


if __name__ == "__main__":
    main()
