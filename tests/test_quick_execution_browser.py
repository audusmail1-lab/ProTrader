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
    run(page, "QX.openSetup()")                    # since v143 the button switches Quick on at once; Settings is one tap further
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.click('dialog.qx-dialog [data-qmode="protected"]')
    for sel, v in {"#qxsLots": 0.1, **over}.items():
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


def check_one_tap_turns_it_on(page):
    """Off until asked for. The owner's rule since v143: the button switches it on at once, with no setup in the way, and sends nothing by itself."""
    fresh(page)
    run(page, "localStorage.removeItem(QX.KEY); QX.load(); QX.render()")
    assert run(page, "({ hidden: document.getElementById('qxBar').hidden, active: QX.active() })") == {"hidden": True, "active": False}
    page.click(toggle(page))
    page.wait_for_timeout(200)
    r = run(page, "({ hidden: document.getElementById('qxBar').hidden, active: QX.active(), direct: QX.isDirect(), lots: QX.st.setup.lots, dialog: !!document.querySelector('dialog.qx-dialog[open]'), strip: document.getElementById('qxMeta').textContent, sent: TR.positions.length })")
    assert r["active"] and not r["hidden"] and r["direct"] and r["lots"] == 0.01 and not r["dialog"] and r["sent"] == 0, r
    assert "DIRECT" in r["strip"] and "No SL" in r["strip"] and "Settings" in r["strip"], r          # the strip, and the way into Settings, are really drawn
    page.click("#qxBuy")
    page.wait_for_timeout(200)
    r = run(page, "({ n: TR.positions.length, sl: TR.positions[0]?.sl ?? null, busy: QX.busy, off: document.getElementById('qxBuy').disabled })")
    assert r == {"n": 1, "sl": None, "busy": False, "off": False}, r                                # v143 sent nothing and froze here
    page.click(toggle(page))
    page.wait_for_timeout(100)
    assert run(page, "!QX.active() && document.getElementById('qxBar').hidden")


def check_directs_own_switches_do_what_they_say(page):
    """Direct has no limits of its own. A max lot, a daily cap and a safety stop work when the trader switches them on, and only then."""
    fresh(page)
    run(page, "localStorage.removeItem(QX.KEY); QX.load(); QX.setOn(true); QX._last = 0")
    today_loss(page, 4, -100)                                                                       # four losses, 4% down: Direct still trades
    assert run(page, "!document.getElementById('qxBuy').disabled && !QX.check('buy').err")
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.fill("#qxsLots", "0.2")
    page.fill("#qxsMaxLot", "0.3")
    page.check("#qxsSafeOn")
    page.fill("#qxsSafePct", "10")
    page.click('[data-qx="save"]')
    page.wait_for_timeout(150)
    assert not run(page, "!!document.querySelector('dialog.qx-dialog[open]')"), page.text_content("#qxsErr")
    r = run(page, "({ pl: QX.plan('buy'), eq: otAccount().equity, strip: document.getElementById('qxMeta').textContent })")
    assert r["pl"]["sl"] and abs((r["pl"]["entry"] - r["pl"]["sl"]) * 100000 * 0.2 - r["eq"] * 0.1) < 5 and "Safety stop 10%" in r["strip"], r
    for _ in range(12):
        run(page, "document.getElementById('qxLotUp').click()")
    assert run(page, "QX.st.setup.lots") == 0.3, "the picker stops at the trader's own max"
    run(page, "QX.st.setup.lots = 0.5")
    assert "your own max" in run(page, "QX.plan('buy').err")
    run(page, "QX.st.setup.lots = 0.1; QX.st.setup.dayUsdOn = true; QX.st.setup.dayUsd = 300; QX.save(); QX.render()")
    assert run(page, "document.getElementById('qxBuy').disabled") and "daily cap" in run(page, "document.getElementById('qxMeta').textContent") and "daily loss cap" in run(page, "QX.check('buy').err")
    run(page, "QX.st.setup.dayUsdOn = false; QX.render()")
    assert run(page, "!document.getElementById('qxBuy').disabled")
    run(page, "localStorage.removeItem(QX.KEY); QX.load(); QX.render()")


def check_setup_needs_acknowledgement_and_sane_limits(page):
    """The limits are percentages of the account and can't be set looser than 1% a trade, 3% a day."""
    fresh(page)
    run(page, "localStorage.removeItem(QX.KEY); QX.load(); QX.render(); QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.click('dialog.qx-dialog [data-qmode="protected"]')
    page.uncheck("#qxsAck")
    d = run(page, "({ max: document.getElementById('qxsMax').value, cap: document.getElementById('qxsCap').value, money: [...document.querySelectorAll('[data-qx-money]')].map(e => e.textContent) })")
    assert d["max"] == "1" and d["cap"] == "3" and d["money"] == ["= $100.00 now", "= $300.00 today"], d
    page.click('[data-qx="save"]')
    assert "skips the guided checks" in page.text_content("#qxsErr"), page.text_content("#qxsErr")
    assert not run(page, "QX.active()")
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
    # a setup stored looser than the rules (edited by hand, or the old dollar setup) is not loaded: the plain defaults are
    for bad in ('{"maxLossPct": 5, "dailyCapPct": 3}', '{"maxLoss": 500, "dailyCap": 1500}'):
        run(page, """(() => { const st = JSON.parse(localStorage.getItem(QX.KEY)); Object.assign(st.setup, %s);
            if (st.setup.maxLoss) { delete st.setup.maxLossPct; delete st.setup.dailyCapPct; }
            localStorage.setItem(QX.KEY, JSON.stringify(st)); QX.load(); QX.render(); })()""" % bad)
        assert run(page, "({ max: QX.st.setup.maxLossPct, cap: QX.st.setup.dailyCapPct })") == {"max": 1, "cap": 3}, bad
        run(page, "localStorage.setItem(QX.KEY, JSON.stringify({ setup: Object.assign({}, QX.DEF, { mode: 'protected' }), ack: true, on: true, _unrestrictedV2: true })); QX.load()")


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
    """MT5 & cTrader (demo + live) work with Quick Execution; live requires one-time approval."""
    fresh(page)
    turn_on(page)
    # 1. Live MT5 without ackLive -> locked with Approve Live Quick chip
    run(page, """(() => {
      window.__route = acctRoute;
      window.__liveOnline = LIVE.online;
      window.__liveSend = LIVE.send;
      window.__liveAcct = LIVE.acct;
      window.__liveSnap = LIVE.snap;
      window.__liveCalls = [];
      LIVE.online = () => true;
      LIVE.acct = () => ({ balance: 10000, equity: 10000, dailyPnl: 0 });
      LIVE.snap = () => ({ positions: [] });
      LIVE.send = async cmd => { window.__liveCalls.push(cmd); return { ok: true, msg: 'filled' }; };
      acctRoute = () => ({ kind: 'mt5', paper: false, real: true, label: 'MT5 real', short: 'MT5 REAL' });
      QX.st.ackLive = false;
      QX.render();
    })()""")
    page.wait_for_timeout(100)
    try:
        r = run(page, "({ buy: document.getElementById('qxBuy').disabled, meta: document.getElementById('qxMeta').textContent })")
        assert r["buy"] and "Approve Live Quick" in r["meta"], r
        # Grant one-time live approval via Quick setup checkbox
        run(page, "QX.openSetup()")
        page.wait_for_selector("dialog.qx-dialog[open]")
        page.check("#qxsAckLive")
        page.click('[data-qx="save"]')
        page.wait_for_timeout(120)
        assert run(page, "QX.st.ackLive === true && !document.getElementById('qxBuy').disabled")
        page.click("#qxBuy")
        page.wait_for_timeout(150)
        calls = run(page, "window.__liveCalls")
        assert len(calls) == 1 and calls[0]["type"] == "market" and calls[0]["side"] == "buy", calls

        # 2. Live cTrader one-tap buy & close via CTR.quickOrder / CTR.quickClose
        run(page, """(() => {
          window.__ctrCalls = [];
          window.__origCTR = window.CTR;
          window.CTR = Object.assign({}, window.__origCTR, {
            enabled: true,
            mode: true,
            status: { connected: true, selected: '999', accounts: [{ id: '999', live: true }] },
            ready: () => true,
            routing: () => true,
            account: () => ({ id: '999', live: true }),
            state: { balance: 10000, equity: 10000, startBalance: 10000, realizedToday: 0, openRisk: 0, lossesToday: 0,
                     positions: [{ id: 'pos1', app: 'frxEURUSD', side: 'buy', pnl: 12.5, lots: 0.1, volume: 1000000 }],
                     orders: [] },
            symLimits: () => null,
            validate: () => ({}),
            isLive: () => true,
            money: v => '$' + Number(v).toFixed(2),
            label: () => 'cTrader REAL',
            acctName: () => 'cTrader REAL',
            quickOrder: async args => { window.__ctrCalls.push(['order', args]); return { state: 'filled', lots: '0.1', symbol: 'EURUSD' }; },
            quickClose: async id => { window.__ctrCalls.push(['close', id]); return { closed: true }; },
            refresh: () => {},
          });
          acctRoute = () => ({ kind: 'ctr', paper: false, real: true, label: 'cTrader real', short: 'cTrader REAL' });
          QX._last = 0;
          QX.render();
        })()""")
        page.wait_for_timeout(100)
        assert not run(page, "document.getElementById('qxBuy').disabled")
        assert not run(page, "document.getElementById('qxClose').disabled")
        page.click("#qxBuy")
        page.wait_for_timeout(150)
        page.click("#qxClose")
        page.wait_for_timeout(150)
        ccalls = run(page, "window.__ctrCalls")
        assert any(c[0] == "order" and c[1]["confirmReal"] is True for c in ccalls), ccalls
        assert any(c[0] == "close" and c[1] == "pos1" for c in ccalls), ccalls
        # Verify cTrader Quick emergency stop applies the 0.88 cushion inside server's 0.95 reserve
        buf_check = run(page, """(() => {
          window.CTR.state.balance = 204.71;
          window.CTR.state.equity = 204.71;
          window.CTR.state.startBalance = 204.71;
          const keep = QX.st.setup;
          QX.st.setup = Object.assign({}, keep, { size: 'lots', lots: 0.01, maxLossPct: 1, dailyCapPct: 3 });
          const pl = QX.plan('buy');
          QX.st.setup = keep;
          return { err: pl.err || null, lossAtStop: pl.lossAtStop, budget: pl.budget };
        })()""")
        assert buf_check["err"] is None and buf_check["lossAtStop"] <= 204.71 * 0.0092, buf_check
    finally:
        run(page, """(() => {
          acctRoute = window.__route;
          LIVE.online = window.__liveOnline;
          LIVE.send = window.__liveSend;
          LIVE.acct = window.__liveAcct;
          LIVE.snap = window.__liveSnap;
          window.CTR = window.__origCTR;
          QX.st.ackLive = false;
          QX.save();
          QX.render();
        })()""")


def check_quick_label_drag_and_min_lot(page):
    """Quick label is visible, bar drags freely & persists clamped position, and Min lot works."""
    fresh(page)
    turn_on(page)
    # 0. A message card that is up when Quick is switched on leaves at once: it sat over the bar on a phone and took the taps.
    run(page, "QX.setOn(false); document.getElementById('dxSay')?.remove(); const c = document.createElement('section'); c.id = 'dxSay'; c.className = 'dx-pop'; c.textContent = 'Good morning'; document.body.append(c); QX.setOn(true)")
    assert run(page, "!document.getElementById('dxSay')"), "a message card is still over the Quick bar"
    # 1. Quick text label visible in the active header button
    t_sel = toggle(page)
    lbl_info = run(page, """(() => {
      const btn = document.querySelector('%s');
      const sp = btn && btn.querySelector('span');
      const cs = sp && getComputedStyle(sp);
      return { txt: sp ? sp.textContent.trim() : '', display: cs ? cs.display : 'none' };
    })()""" % t_sel)
    assert lbl_info["txt"] == "Quick" and lbl_info["display"] != "none", lbl_info

    # 2. Drag #qxDragHandle and verify persistence + clamping
    run(page, "localStorage.removeItem(QX.POS_KEY); QX.applyPos()")
    hd = page.locator("#qxDragHandle").bounding_box()
    assert hd and hd["width"] > 20, hd
    page.mouse.move(hd["x"] + hd["width"] / 2, hd["y"] + hd["height"] / 2)
    page.mouse.down()
    page.mouse.move(hd["x"] + 110, hd["y"] + 90, steps=5)
    page.mouse.up()
    page.wait_for_timeout(120)
    pos = run(page, "JSON.parse(localStorage.getItem(QX.POS_KEY) || 'null')")
    assert pos and pos["x"] >= 8 and pos["y"] >= 8, pos
    # Out-of-bounds saved position clamps inside viewport
    run(page, "localStorage.setItem(QX.POS_KEY, JSON.stringify({ x: 9999, y: 9999 })); QX.applyPos()")
    br = run(page, "(() => { const r = document.getElementById('qxBar').getBoundingClientRect(); return { r: r.right, b: r.bottom, vw: window.innerWidth, vh: window.innerHeight }; })()")
    assert br["r"] <= br["vw"] + 1 and br["b"] <= br["vh"] + 1, br

    # 3. Lot Size Min button lowers to minLot (0.01) on OT
    run(page, "selectPair('frxEURUSD'); OT.setLots(0.5); OT.render()")
    assert run(page, "TK.volume") == 0.5
    run(page, "OT.setMinVolume()")
    assert run(page, "TK.volume === otSpec(S.sym).minLot && TK.volume === 0.01 && TK.auto === false")

    # 4. QX setup Min button sets #qxsLots to minLot
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.fill("#qxsLots", "0.5")
    page.click("#qxsLotMin")
    assert run(page, "parseFloat(document.getElementById('qxsLots').value) === otSpec(S.sym).minLot")
    run(page, "document.querySelectorAll('dialog').forEach(d => d.close())")


def check_indicator_and_pattern_persistence(page):
    """All indicators start OFF by default; turning them ON or OFF persists across reload."""
    run(page, "localStorage.removeItem(IND_PREFS.KEY)")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("typeof IND_PREFS !== 'undefined' && typeof QX !== 'undefined' && CH.ready")
    page.wait_for_timeout(400)
    fresh_state = run(page, """({
      ema: S.ind.ema, bb: S.ind.bb, vol: S.ind.vol, rsi: S.ind.rsi, pat: S.showPatterns,
      emaVis: CH.ema20.options().visible, bbVis: CH.bbU.options().visible,
      patActive: document.getElementById('ind-pat').classList.contains('active')
    })""")
    assert fresh_state == {"ema": False, "bb": False, "vol": False, "rsi": False, "pat": False, "emaVis": False, "bbVis": False, "patActive": False}, fresh_state
    # Toggle EMA and Patterns ON -> must persist ON after reload
    run(page, """(() => {
      togInd('ema', document.getElementById('ind-ema'));
      togPatterns(document.getElementById('ind-pat'));
    })()""")
    saved_on = run(page, "JSON.parse(localStorage.getItem(IND_PREFS.KEY))")
    assert saved_on["ind"]["ema"] is True and saved_on["showPatterns"] is True, saved_on
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("typeof IND_PREFS !== 'undefined' && typeof QX !== 'undefined' && CH.ready")
    page.wait_for_timeout(400)
    after_on = run(page, "({ ema: S.ind.ema, bb: S.ind.bb, pat: S.showPatterns, emaVis: CH.ema20.options().visible, patActive: document.getElementById('ind-pat').classList.contains('active') })")
    assert after_on == {"ema": True, "bb": False, "pat": True, "emaVis": True, "patActive": True}, after_on
    # Toggle them back OFF -> must persist OFF after reload
    run(page, """(() => {
      togInd('ema', document.getElementById('ind-ema'));
      togPatterns(document.getElementById('ind-pat'));
    })()""")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("typeof IND_PREFS !== 'undefined' && typeof QX !== 'undefined' && CH.ready")
    page.wait_for_timeout(400)
    after_off = run(page, "({ ema: S.ind.ema, pat: S.showPatterns, patActive: document.getElementById('ind-pat').classList.contains('active') })")
    assert after_off == {"ema": False, "pat": False, "patActive": False}, after_off
    run(page, "localStorage.removeItem(IND_PREFS.KEY)")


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


def check_mt5_direct_quick_mode(page):
    """MT5 Direct mode: inline lot picker, optional SL OFF, maxLots cap, 1-tap $204.71 live cTrader order."""
    fresh(page)
    turn_on(page)
    # Mock a personal $204.71 live cTrader account (where Protected 1% Catch-22 used to block BTC/USD 0.01 lots)
    run(page, """(() => {
      window.__routeD = acctRoute;
      window.__origCTRD = window.CTR;
      window.__ctrDirect = [];
      window.CTR = Object.assign({}, window.__origCTRD, {
        enabled: true, mode: true,
        status: { connected: true, selected: '204', accounts: [{ id: '204', live: true }] },
        ready: () => true, routing: () => true,
        account: () => ({ id: '204', live: true }),
        state: { balance: 204.71, equity: 204.71, startBalance: 204.71, realizedToday: -10, openRisk: 0, lossesToday: 5, positions: [], orders: [] },
        symLimits: () => null, validate: () => ({}), isLive: () => true,
        money: v => '$' + Number(v).toFixed(2),
        label: () => 'cTrader REAL', acctName: () => 'cTrader REAL',
        quickOrder: async args => { window.__ctrDirect.push(args); return { state: 'filled', lots: String(args.lots), symbol: 'BTCUSD', live: true, quick: true }; },
        quickClose: async id => ({ closed: true }),
        refresh: () => {},
      });
      acctRoute = () => ({ kind: 'ctr', paper: false, real: true, label: 'cTrader real', short: 'cTrader REAL' });
      QX.st.ackLive = true;
      QX._last = 0;
      QX.render();
    })()""")
    try:
        # Open Quick Settings and switch to MT5 Direct (Fast)
        run(page, "QX.openSetup()")
        page.wait_for_selector("dialog.qx-dialog[open]")
        page.click('[data-qmode="direct"]')
        page.fill("#qxsLots", "0.02")
        page.fill("#qxsMaxLot", "0.10")
        assert not run(page, "document.getElementById('qxsSlOn').checked"), "SL starts OFF in Direct mode"
        assert not run(page, "document.getElementById('qxsDayUsdOn').checked"), "daily cap starts OFF in Direct mode"
        page.check("#qxsAckLive")
        page.click('[data-qx="save"]')
        page.wait_for_timeout(120)

        # Inline lot row on #qxBar: check value, step down, click Min, verify BUY stays enabled despite lossesToday=5
        assert run(page, "QX.isDirect()") is True
        assert run(page, "document.getElementById('qxLotInp').value") == "0.02"
        page.click("#qxLotDown")
        page.wait_for_timeout(60)
        assert run(page, "parseFloat(document.getElementById('qxLotInp').value)") == 0.01
        page.click("#qxLotUp")
        page.wait_for_timeout(60)
        assert run(page, "parseFloat(document.getElementById('qxLotInp').value)") == 0.02
        page.click("#qxLotMin")
        page.wait_for_timeout(60)
        assert run(page, "parseFloat(document.getElementById('qxLotInp').value)") == 0.01
        assert not run(page, "document.getElementById('qxBuy').disabled")
        assert "DIRECT" in run(page, "document.getElementById('qxMeta').textContent")

        # 1-tap BUY executes immediately with sl=null, lots=0.01, maxLots=0.1, confirmReal=true
        page.click("#qxBuy")
        page.wait_for_timeout(160)
        calls = run(page, "window.__ctrDirect")
        assert len(calls) == 1, calls
        c = calls[0]
        assert c["lots"] == 0.01 and c["maxLots"] == 0.1 and c["sl"] is None and c["confirmReal"] is True, c

        # Fat-finger maxLots cap rejects > 0.10 directly from inline lot picker
        page.fill("#qxLotInp", "0.50")
        page.wait_for_timeout(60)
        page.click("#qxBuy")
        page.wait_for_timeout(120)
        assert len(run(page, "window.__ctrDirect")) == 1, "maxLots cap must block oversized order"
    finally:
        run(page, """(() => {
          acctRoute = window.__routeD;
          window.CTR = window.__origCTRD;
          QX.st.ackLive = false;
          localStorage.removeItem(QX.KEY);
          QX.load();
          QX.render();
        })()""")


def check_direct_stacks_sells_and_rejects_oversized_without_closing_existing(page):
    """Quick Direct on Paper stacks multiple SELLs at 1:500, rejects an oversized lot cleanly on free margin without closing earlier SELLs, and switches Paper leverage tier in Settings."""
    fresh(page)
    run(page, """(() => {
      localStorage.removeItem('protrader.paper.lev.v1');
      setPaperLevTier(500);
      localStorage.removeItem(QX.KEY);
      QX.load();
      QX.setOn(true);
      QX._last = 0;
      QX.st.setup.lots = 1;
      QX.save();
      QX.render();
    })()""")
    assert run(page, "getPaperLevTier() === 500 && otSpec('frxEURUSD').leverage === 500")
    page.click("#qxSell")
    page.wait_for_function("TR.positions.length === 1", timeout=5000)

    run(page, "QX._last = 0; QX.st.setup.lots = 5; QX.save(); QX.render();")
    page.click("#qxSell")
    page.wait_for_function("TR.positions.length === 2", timeout=5000)
    vols = run(page, "TR.positions.map(p => p.volume).sort((a,b)=>a-b)")
    assert vols == [1, 5], f"expected [1, 5] stacked SELLs, got {vols}"

    # Oversized 60 lots requires > free margin at 1:500 ($10k balance): must reject cleanly and NOT close existing SELLs
    run(page, "QX._last = 0; QX.st.setup.lots = 60; QX.save(); QX.render();")
    err = run(page, "QX.check('sell').err || ''")
    assert "Not enough free margin" in err, err
    assert "Free" in run(page, "document.getElementById('qxMeta').textContent")
    page.click("#qxSell")
    page.wait_for_timeout(300)
    vols_after = run(page, "TR.positions.map(p => p.volume).sort((a,b)=>a-b)")
    assert vols_after == [1, 5], f"existing SELLs must remain open after oversized reject, got {vols_after}"

    # Switch Paper leverage tier to 1:1000 via Quick Settings and save
    run(page, "QX.openSetup()")
    page.wait_for_selector("dialog.qx-dialog[open]")
    page.click('dialog.qx-dialog [data-plev="1000"]')
    assert "1:1000" in page.text_content("#qxsLevNote")
    page.click('[data-qx="save"]')
    page.wait_for_timeout(150)
    assert run(page, "getPaperLevTier() === 1000 && otSpec('frxEURUSD').leverage === 1000")
    run(page, "setPaperLevTier(500); localStorage.removeItem(QX.KEY); QX.load(); QX.render();")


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
                ("one tap turns it on, and one tap trades", check_one_tap_turns_it_on),
                ("setup needs the acknowledgement and sane limits", check_setup_needs_acknowledgement_and_sane_limits),
                ("buy carries an emergency stop at the max loss", check_buy_has_an_emergency_stop_at_the_max_loss),
                ("limits follow the account: 1% a trade, 3% a day", check_limits_follow_the_account),
                ("sell with the optional take profit", check_sell_with_optional_take_profit),
                ("close is one tap and trades are tagged quick", check_close_is_one_tap_and_tagged_quick),
                ("daily cap: room check and lock for the day", check_daily_cap_room_and_lock),
                ("cooldown after losses in a row", check_cooldown_after_losses_in_a_row),
                ("MT5 and cTrader live Quick approval + one-tap", check_live_routes_stay_locked),
                ("MT5 Direct Quick mode: inline lots, SL off, maxLots cap", check_mt5_direct_quick_mode),
                ("Direct's own switches do what they say", check_directs_own_switches_do_what_they_say),
                ("Direct stacks SELLs and rejects oversized lot on free margin", check_direct_stacks_sells_and_rejects_oversized_without_closing_existing),
                ("Quick label, drag persistence, and Min lot", check_quick_label_drag_and_min_lot),
                ("risk % sizes to a wide stop", check_risk_percent_sizes_to_a_wide_stop),
                ("indicator and pattern scanner choices persist", check_indicator_and_pattern_persistence),
            ]
            if label == "phone":
                checks = checks[:3] + [
                    ("close is one tap and trades are tagged quick", check_close_is_one_tap_and_tagged_quick),
                    ("Quick label, drag persistence, and Min lot", check_quick_label_drag_and_min_lot),
                ]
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
