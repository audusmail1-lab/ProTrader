"""
The order ticket's default stop in a real browser, against protrader_mobile.html.
    LANG=en_US.UTF-8 python3 tests/test_structure_stop_browser.py

Ticking "Stop Loss" puts the stop just past the nearest market-structure level
(structureStop) and says why under the stop. The lot is still sized from the stop
so a stop-out loses at most 1% of the balance. Paper account only: no order is sent.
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
    httpd = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# EUR/USD at 1.08400 bid / 1.08408 ask, balance 10,000, 1-minute chart of identical
# 10-pip candles (ATR 0.0010) with one swing low at 1.08100 and one swing high at 1.08700.
SETUP = """
(() => {
  S.balance = 10000; S.riskPct = 1; S.trades = []; S.posStats = null;
  TR.positions = []; TR.orders = []; TR.seq = 1;
  otQuote = id => ({ ok: true, stale: false, bid: 1.08400, ask: 1.08408, last: 1.08400,
                     hasSpread: true, spread: 0.00008, src: 'test', age: 0, exec: false });
  otMarketOpen = () => true;
  LIVE.routing = () => false; LIVE.on = false;
  selectPair('frxEURUSD');
  S.tf = '1m';
  const tf = 60, t0 = Math.floor(Date.now() / 1000 / tf) * tf - 239 * tf;
  S.candles = Array.from({ length: 240 }, (_, i) => ({ time: t0 + i * tf, open: 1.0840, high: 1.0845, low: 1.0835, close: 1.0840, vol: 0 }));
  S.candles[200].low = 1.0810; S.candles[205].high = 1.0870;
  S.wsConnected = true; drawChart();
  if (LEVELS.draft) LEVELS.discard(true); Broker.latencyMs = 5;
  OT.toggleSl(false); TK.sl = null; TK.slAuto = null; TK.auto = true;
  OT.setType('market'); OT.setSide('buy');
  document.getElementById('otSlOn').checked = false;
})()
"""


def run(page, js):
    return page.evaluate(js)


def state(page):
    return run(page, """({ sl: TK.sl, input: document.getElementById('otSl').value,
        why: document.getElementById('otSlWhy').textContent, shown: document.getElementById('otSlWhy').style.display,
        lots: TK.volume, err: OT.validate ? JSON.stringify(OT.validate()) : '' })""")


def check_buy_stop_goes_past_the_swing_low(page):
    run(page, SETUP)
    run(page, "OT.toggleSl(true); OT.render()")
    s = state(page)
    # 1.08100 - 0.2 x 0.0010 - 0.00008 spread = 1.08072, rounded away from the entry
    assert s["sl"] == 1.08072, s
    assert s["input"] == "1.08072", s
    assert s["shown"] == "block" and "swing low at 1.08100" in s["why"], s
    assert '"sl"' not in s["err"], s


def check_lot_is_sized_to_one_percent(page):
    run(page, SETUP)
    run(page, "OT.toggleSl(true); OT.render()")
    r = run(page, "(() => { const e = OT.entryRef(), r = riskLots(S.sym, e, TK.sl, S.balance); return { lots: TK.volume, loss: -otPnl('buy', e, TK.sl, TK.volume, S.sym), want: r.lots }; })()")
    # 33.6 pips at $10 a pip a lot: 100 / 336 = 0.297 -> 0.29 lots, never rounded up
    assert r["lots"] == r["want"] == 0.29, r
    assert r["loss"] <= 100.0 + 1e-6, r


def check_side_switch_moves_the_untouched_stop(page):
    run(page, SETUP)
    run(page, "OT.toggleSl(true); OT.setSide('sell'); OT.render()")
    s = state(page)
    # sell: past the swing high 1.08700 + 0.0002 + 0.00008 = 1.08728, rounded up
    assert s["sl"] == 1.08728, s
    assert "swing high at 1.08700" in s["why"], s


def check_a_moved_stop_is_left_alone(page):
    run(page, SETUP)
    run(page, "OT.toggleSl(true); OT.onSlInput('1.08000'); OT.render()")
    s = state(page)
    assert s["sl"] == 1.08 and s["shown"] == "none", s
    run(page, "OT.setSide('sell'); OT.render()")       # a stop the trader set is never moved for them
    assert state(page)["sl"] == 1.08


def check_no_level_says_so(page):
    run(page, SETUP)
    run(page, "S.candles[200].low = 1.0835; S.candles[205].high = 1.0845; OT.toggleSl(true); OT.render()")
    s = state(page)
    # no swing: 1.5 x ATR = 15 pips under the 1.08408 ask, rounded down
    assert s["sl"] == 1.08258, s
    assert "No clear low" in s["why"], s


def check_without_candles_keeps_the_old_seed(page):
    run(page, SETUP)
    run(page, "S.candles = S.candles.slice(0, 10); OT.toggleSl(true); OT.render()")
    s = state(page)
    # 10 x the broker minimum (20 points = 0.0002): 1.08408 - 0.0020
    assert s["sl"] == 1.08208 and s["shown"] == "none", s


def summary(page):
    return run(page, "document.getElementById('otSummary').innerText")


def check_review_shows_the_structure_and_max_stop(page):
    """Review: the structural level next to the planned stop, inside or outside it, and the widest stop at this size."""
    run(page, SETUP)
    run(page, "OT.toggleSl(true); OT.onSlInput('1.08250'); TK.auto = false; OT.setLots(0.29); OT.render()")
    t = summary(page)
    assert "Your stop" in t and "1.08250" in t, t
    assert "Swing low" in t and "1.08100" in t, t
    assert "15.0 pips inside" in t, t
    # $100 at 0.29 lots ($2.90 a pip) = 34.48 pips from 1.08408, rounded toward the entry
    assert "Max stop" in t and "1.08064" in t, t
    # one tap: stop past the structure, lot sized back to 1%
    run(page, "OT.stopPastStructure()")
    r = run(page, "({ sl: TK.sl, auto: TK.auto, lots: TK.volume })")
    assert r == {"sl": 1.08072, "auto": True, "lots": 0.29}, r
    assert "past the swing low" in summary(page) or "outside the structure" in summary(page), summary(page)


OPEN = """(() => { Broker.latencyMs = 5; if (LEVELS.draft) LEVELS.discard(true);
  OT.openPosition({ symbol: 'frxEURUSD', side: 'buy', volume: %s, stopLoss: %s, takeProfit: 1.0890, accountId: TR.acct.id }, 1.08408);
  LEVELS.render(); const g = LEVELS.groups().find(x => x.kind === 'paper'); LEVELS.begin(g); LEVELS.renderEditor(); return TR.positions[0].id; })()"""


def editor(page):
    return run(page, "document.getElementById('lvlStruct').innerText")


def check_editor_max_stop_and_room_to_structure(page):
    """Open trade: rows for stop, structure and max; the structure past the max is reached by closing part, at 1%."""
    run(page, SETUP)
    pid = run(page, OPEN % ("0.5", "1.0825"))
    t = editor(page)
    assert "Current stop" in t and "Swing low" in t and "Max allowed stop" in t, t
    # $100 at 0.5 lots ($5 a pip) = 20 pips: 1.08208
    assert "1.08208" in t and "1% a trade" in t, t
    run(page, "LEVELS.setStopToMax()")
    assert run(page, "LEVELS.draft.sl.price") == 1.08208
    run(page, "LEVELS.draft.sl = { intent: 'unchanged', price: null }; LEVELS.renderEditor()")
    label = run(page, "document.getElementById('lvlRoom')?.textContent || ''")
    assert "Close 0.21 lots" in label, label
    run(page, "document.getElementById('lvlRoom').click()")
    page.wait_for_timeout(600)
    r = run(page, f"(() => {{ const p = TR.positions.find(x => x.id === {pid}); return {{ vol: p.volume, sl: p.sl, loss: -otPnl('buy', p.entry, p.sl, p.volume, 'frxEURUSD') }}; }})()")
    assert r["vol"] == 0.29 and r["sl"] == 1.08072 and r["loss"] <= 100.0 + 1e-6, r


def check_daily_cap_blocks_a_wider_stop(page):
    """A wider stop that would let today's losses pass 3% is refused, and the max stop says why."""
    run(page, SETUP)
    run(page, "S.trades.push({ id: 991, sym: 'frxEURUSD', pair: 'EUR/USD', type: 'sell', volume: 1, entry: 1.08, exit: 1.0825, pnl: -250, openTime: Date.now() - 60000, closeTime: Date.now() - 1000, won: false, reason: 'Stop' })")
    run(page, OPEN % ("0.5", "1.0825"))
    assert "3% daily cap" in editor(page), editor(page)
    run(page, "LEVELS.draft.sl = { intent: 'set', price: 1.0824 }; LEVELS.renderEditor()")
    err = run(page, "document.getElementById('lvlErr').textContent")
    assert "3% daily cap" in err, err
    assert run(page, "document.getElementById('lvlConfirm').disabled")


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
            page = no_live_feed(b.new_context(**ctx)).new_page()      # real prices landing mid-test would replace the practice candles
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            page.wait_for_function("typeof OT !== 'undefined' && CH.ready")
            page.wait_for_timeout(1500)
            for name, fn in [("buy stop goes past the swing low", check_buy_stop_goes_past_the_swing_low),
                             ("lot is sized to 1%", check_lot_is_sized_to_one_percent),
                             ("side switch moves the untouched stop", check_side_switch_moves_the_untouched_stop),
                             ("a moved stop is left alone", check_a_moved_stop_is_left_alone),
                             ("no level says so", check_no_level_says_so),
                             ("without candles keeps the old seed", check_without_candles_keeps_the_old_seed),
                             ("review shows the structure and max stop", check_review_shows_the_structure_and_max_stop),
                             ("editor: max stop and room to structure", check_editor_max_stop_and_room_to_structure),
                             ("daily cap blocks a wider stop", check_daily_cap_blocks_a_wider_stop)]:
                try:
                    fn(page)
                    print(f"ok  [{label}] {name}")
                except AssertionError as e:
                    failed.append(f"[{label}] {name}")
                    print(f"FAIL [{label}] {name}: {e}")
            if errs:
                failed.append(f"[{label}] page errors")
                print("page errors:", errs)
            page.close()
        b.close()
    httpd.shutdown()
    if failed:
        raise SystemExit(f"{len(failed)} check(s) failed: {failed}")
    print("all structure-stop browser checks passed")


if __name__ == "__main__":
    main()
