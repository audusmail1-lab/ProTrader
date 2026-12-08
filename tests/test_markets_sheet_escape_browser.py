"""
Escape must dismiss an open modal/sheet even while focus sits inside a form
field, tested in a real browser against protrader_mobile.html.
    LANG=en_US.UTF-8 python3 tests/test_markets_sheet_escape_browser.py

The Markets sheet (the mobile bottom sheet opened by togglePairMenu()) auto-
focuses its search box on open. The app's global keydown shortcut handler
used to bail out for every key, Escape included, whenever the event target
was an INPUT/TEXTAREA/SELECT -- so once that search box held focus, Escape
silently did nothing and the sheet stayed open. Other shortcuts ('b', 's',
'?', ...) must stay suppressed while typing; only Escape gets the carve-out.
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


def check_escape_closes_markets_sheet_while_search_focused(page):
    run(page, "togglePairMenu()")
    page.wait_for_selector("#pairSheet.open")
    page.wait_for_function("document.activeElement && document.activeElement.id === 'pairSheetSearch'")
    assert run(page, "document.activeElement.id") == "pairSheetSearch"
    page.keyboard.type("gold")
    assert run(page, "document.getElementById('pairSheetSearch').value") == "gold"
    page.keyboard.press("Escape")
    page.wait_for_function("!document.getElementById('pairSheet').classList.contains('open')")
    assert "open" not in run(page, "document.getElementById('pairSheet').className")


def check_other_shortcuts_still_suppressed_while_typing(page):
    """Escape gets a carve-out, but letters typed into a focused field must
    still type -- not fire the 'b' (buy-side) shortcut."""
    run(page, "togglePairMenu()")
    page.wait_for_selector("#pairSheet.open")
    page.wait_for_function("document.activeElement && document.activeElement.id === 'pairSheetSearch'")
    run(page, "TK.side = 'sell'")
    page.keyboard.type("b")
    r = run(page, "({ value: document.getElementById('pairSheetSearch').value, side: TK.side })")
    assert "b" in r["value"] and r["side"] == "sell", r   # the 'b' shortcut (buy) must not have fired
    run(page, "document.getElementById('pairSheet').classList.remove('open')")


def main():
    httpd = serve()
    port = httpd.server_address[1]
    args = ["--ignore-certificate-errors"]
    if PROXY:
        args += [f"--proxy-server={PROXY}", "--proxy-bypass-list=127.0.0.1;localhost;<local>"]
    with sync_playwright() as p:
        b = p.chromium.launch(args=args)
        page = b.new_context(locale="en-US", timezone_id="UTC", ignore_https_errors=True,
                              viewport={"width": 390, "height": 800}).new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
        page.wait_for_function("typeof OT !== 'undefined' && typeof togglePairMenu === 'function'")
        page.wait_for_timeout(1000)
        checks = [
            ("Escape closes the Markets sheet while its search box is focused", check_escape_closes_markets_sheet_while_search_focused),
            ("other shortcuts stay suppressed while typing", check_other_shortcuts_still_suppressed_while_typing),
        ]
        failed = []
        for name, fn in checks:
            try:
                fn(page)
                print(f"ok  {name}")
            except AssertionError as e:
                failed.append(name)
                print(f"FAIL {name}: {e}")
        assert not errs, errs
        b.close()
    httpd.shutdown()
    if failed:
        raise SystemExit(f"{len(failed)} check(s) failed: {failed}")
    print("all markets-sheet escape browser checks passed")


if __name__ == "__main__":
    main()
