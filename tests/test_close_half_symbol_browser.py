"""
closeHalf() must snap the partial-close volume to the POSITION's own lot
step, not the lot step of whatever symbol happens to be selected on the
chart.   python3 tests/test_close_half_symbol_browser.py

Regression for: OT.snapVolume() always read otSpec(S.sym) — the chart's
current symbol — even when called from closeHalf(id) on an arbitrary open
position, which can be for a different instrument (e.g. a forex pair with
lotStep 0.01 closed while an index with lotStep 0.10 is on the chart). That
silently closed the wrong size with no error shown to the user.
"""
import functools
import http.server
import os
import socketserver
import threading

from playwright.sync_api import sync_playwright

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


def run(page, js):
    return page.evaluate(js)


def check_close_half_uses_position_symbol(page):
    r = run(page, """(async () => {
      otQuote = id => ({ ok: true, stale: false, bid: 1.1000, ask: 1.1002, mid: 1.1001 });
      SPEC_OVERRIDE.frxUS30 = { lotStep: 0.10, minLot: 0.10 };      // paper markets all step 0.01 today; a broker's may not
      S.sym = 'frxUS30';
      S.balance = 10000; S.trades = [];
      TR.positions = [{ id: 9001, symbol: 'frxEURUSD', label: 'EUR/USD', side: 'buy',
                         volume: 0.25, entry: 1.0900, sl: null, tp: null, margin: 1, openTime: Date.now() }];
      await OT.closeHalf(9001);
      const p = TR.positions.find(x => x.id === 9001);
      return { remaining: p ? p.volume : null, closedVol: S.trades.length ? S.trades[0].volume : null };
    })()""")
    # EUR/USD's own lot step is 0.01, so half of 0.25 must snap to 0.12 or
    # 0.13 — never a multiple of the chart index's 0.10 step (0.20/0.30) —
    # and the two legs of the position must always add back to 0.25 lots.
    assert r["closedVol"] in (0.12, 0.13), r
    assert abs(r["remaining"] + r["closedVol"] - 0.25) < 1e-9, r


def main():
    httpd = serve()
    port = httpd.server_address[1]
    args = ["--ignore-certificate-errors"]
    if PROXY:
        args += [f"--proxy-server={PROXY}", "--proxy-bypass-list=127.0.0.1;localhost;<local>"]
    with sync_playwright() as p:
        b = p.chromium.launch(args=args)
        page = b.new_context(locale="en-US", timezone_id="UTC", ignore_https_errors=True).new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
        page.wait_for_function("typeof OT !== 'undefined'")
        page.wait_for_timeout(1500)
        check_close_half_uses_position_symbol(page)
        # what the app hands the server for the "closed" message: the worth of one point, never with the side in it
        units = run(page, """(() => { TR.positions = ['buy', 'sell'].map((side, i) => ({ id: 9100 + i, symbol: 'frxEURUSD', label: 'EUR/USD', side, volume: 0.25, entry: 1.0900, sl: null, tp: null, margin: 1, openTime: Date.now() })); const u = NOTIFY.paperSnapshot().map(p => p.unit); TR.positions = []; return u; })()""")
        assert units[0] > 0 and units[0] == units[1], units
        print("ok  closeHalf uses the position's own symbol, not the chart's")
        assert not errs, errs
        b.close()
    httpd.shutdown()
    print("all closeHalf symbol-mismatch checks passed")


if __name__ == "__main__":
    main()
