"""Stand Aside in the real app: from ARIA's "No trade" and from the ticket, to a locked entry in the Journal.

Signed out it stays on the device. Signed in, the browser talks to the real decision_dna router.
Run: python3 tests/test_stand_aside_browser.py [screenshot-dir]"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
os.environ["DECISION_DNA_DB"] = os.path.join(tempfile.mkdtemp(), "dna.db")
import test_mobile_forest_browser as T  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

import decision_dna  # noqa: E402

T.socketserver.TCPServer.request_queue_size = 128   # the page asks for some 60 files at once; a queue of 5 drops some on a busy machine
from test_decision_dna import MockAccounts  # noqa: E402

SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
fails = []


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def shot(pg, name):
    if SHOTS:
        pg.wait_for_timeout(700)      # let a sheet finish sliding in
        pg.screenshot(path=os.path.join(SHOTS, name + ".png"))


def stored(pg):
    return pg.evaluate("JSON.parse(localStorage.getItem('protrader.standaside.v1') || '[]')")


def orders(pg):
    return pg.evaluate("[TR.positions.length, TR.orders.length, (S.trades || []).length]")


def check_panel(pg, mob):
    pg.evaluate("(m) => { m ? openMobilePanel('check') : setRTab('check', null); renderCheck(); }", mob)
    pg.wait_for_timeout(300)


GUEST = "ACCOUNT.booted = () => true; ACCOUNT.user = () => null;"
ROW = """(at, i) => ({id: 'local_seed-' + i, symbol: 'R_50', timeframe: '1h', account_mode: 'paper', created_at: Date.parse(at) / 1000, device: true, later: [],
  ...StandAsideCore.prepare({reason: 'setup', side: 'buy', evidence: {}}, false)})"""


def signed_out(pg, port, n, mob):
    T.boot(pg, port); pg.evaluate(GUEST); was = orders(pg)
    check_panel(pg, mob)
    check(pg.is_disabled("#check-panel .review-btn"), f"{n}: ARIA still holds back a plan below 7 of 10")
    check(pg.inner_text("#chkAside") == "Stand aside and note why", f"{n}: and now offers a way to stand aside")
    pg.locator("#chkAside").scroll_into_view_if_needed(); shot(pg, f"{n}-1-aria")

    pg.click("#chkAside"); check(pg.is_disabled("[data-sa-save]"), f"{n}: nothing can be saved without a reason")
    check(pg.get_attribute("[data-sa-side='buy']", "aria-pressed") == "true", f"{n}: ARIA's direction is filled in")
    check(pg.evaluate("document.activeElement.closest('#saSheet') !== null"), f"{n}: the sheet takes the focus")
    pg.keyboard.press("Escape")
    check(pg.query_selector("#saSheet") is None and stored(pg) == [], f"{n}: leaving the sheet records nothing")

    pg.click("#chkAside"); pg.fill("#saNote", "Waiting for a close"); pg.click("[data-sa-reason='confirm']")
    check(pg.input_value("#saNote") == "Waiting for a close", f"{n}: choosing a reason keeps what was typed")
    box = pg.evaluate("(() => { const r = document.querySelector('#saSheet .dna-modal').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom, innerWidth, innerHeight]; })()")
    check(box[0] >= 0 and box[1] <= box[4] and box[2] >= 0 and box[3] <= box[5], f"{n}: the sheet fits the screen", box); shot(pg, f"{n}-2-sheet")
    pg.evaluate("(() => { const b = document.querySelector('[data-sa-save]'); b.click(); b.click(); })()"); pg.wait_for_selector(".sa-v")
    check(len(stored(pg)) == 1, f"{n}: a double click saves one entry", len(stored(pg)))
    said = pg.inner_text("#saSheet")
    check("Supported by your rules" in said and "ARIA met 6 of 10 checks. It calls a setup aligned from 8." in said, f"{n}: the verdict names the check behind it", said)
    check("on this device only" in said, f"{n}: signed out, it says where it is kept"); shot(pg, f"{n}-3-verdict")
    first = stored(pg)[0]

    pg.click("[data-sa-journal]"); pg.wait_for_selector("#jv3 #jvasideTitle", timeout=15000)
    panel = pg.inner_text("#jv3 .panel")
    check(all(x.lower() in panel.lower() for x in ("Stand Aside", "Supported by your rules", "What you knew then", "6 of 10 met, buy", "Waiting for a close", "Added later")), f"{n}: the Journal shows what was known then", panel)
    check("score" not in panel.lower() and "$" not in panel, f"{n}: with no score and no money"); shot(pg, f"{n}-4-journal")
    pg.click("[data-later]"); check("Write a few words" in pg.inner_text("#jvlaterSave"), f"{n}: an empty later note is not added")
    pg.fill("#jvlater", "It went up without me"); pg.click("[data-later]"); pg.wait_for_timeout(200)
    check("It went up without me" in pg.inner_text("#jv3 .panel"), f"{n}: a later note appears under its own heading")
    now = stored(pg)[0]
    check([x["text"] for x in now["later"]] == ["It went up without me"] and {**now, "later": []} == {**first, "later": []}, f"{n}: and the record itself is unchanged")
    pg.click("[data-back]"); day = pg.inner_text("#jv3 .panel")
    check("stood aside" in day.lower() and "No trades closed this day" in day, f"{n}: the day lists it beside the trades", day); shot(pg, f"{n}-5-day")
    check(pg.inner_text("#jv3 [data-k='trades']") == "0" and pg.inner_text("#jv3 [data-k='winrate']") in ("—", "0%"), f"{n}: it is not counted as a trade", pg.inner_text("#jv3 #jvmonthSum"))
    check(pg.evaluate("document.documentElement.scrollWidth") <= pg.viewport_size["width"], f"{n}: no sideways scroll")
    pg.evaluate("JV3.close()")

    # late on 3 December in London is already the 4th in Lagos, and across a month end
    pg.evaluate("(src) => { const row = eval(src); localStorage.setItem('protrader.standaside.v1', JSON.stringify(['2026-12-03T23:30:00Z', '2026-11-30T23:30:00Z', '2026-12-03T22:30:00Z'].map(row))); }", ROW)
    pg.evaluate("JV3.open()"); pg.wait_for_selector("#jv3 .monthbar"); pg.wait_for_timeout(200)
    marked = pg.evaluate("[...document.querySelectorAll('#jv3 [data-day]')].filter(b => b.getAttribute('aria-label').includes('stood aside')).map(b => b.dataset.day)")
    check(marked == ["2026-12-01", "2026-12-03", "2026-12-04"], f"{n}: days follow the trader's own clock", marked); pg.evaluate("JV3.close()")

    # moving averages that cannot be read are unknown, never "mixed"
    seen = pg.evaluate("""() => { const real = checkModel, out = []; try { for (const pass of [null, false]) { checkModel = () => { const m = real(); m.gates.dir = 'neutral'; m.gates.gates.find(g => g.name === 'EMA Stack').pass = pass; return m; };
        out.push(StandAside._capture('aria').evidence.aria); } } finally { checkModel = real; } return out.map(a => a.known ? a.state : 'unknown'); }""")
    check(seen == ["unknown", "neutral"], f"{n}: averages that cannot be read are not called mixed", seen)

    # the ticket, a feeling without consent, and any account that is not Paper
    pg.evaluate("localStorage.removeItem('protrader.standaside.v1')"); pg.evaluate("(m) => { m ? openMobilePanel('trade') : setRTab('trade', null); OT.setStage('before'); OT.render(); }", mob); pg.wait_for_timeout(300)
    pg.locator("#otAside").scroll_into_view_if_needed(); check(pg.is_visible("#otAside"), f"{n}: the ticket offers it too"); shot(pg, f"{n}-6-ticket")
    pg.evaluate("OT.setSide && OT.setSide('sell'); TK.side = 'sell'"); pg.click("#otAside")
    check(pg.get_attribute("[data-sa-side='sell']", "aria-pressed") == "true", f"{n}: the ticket's side is filled in")
    pg.fill("#saNote", "angry after a loss"); pg.click("[data-sa-reason='state']")
    check(pg.query_selector("#saNote") is None and "Personal reason" in pg.inner_text("#saSheet"), f"{n}: without consent the sheet says no feeling is kept"); shot(pg, f"{n}-7-state")
    pg.click("[data-sa-save]"); pg.wait_for_selector(".sa-v"); kept = stored(pg)
    check(len(kept) == 1 and kept[0]["reason"] == "personal" and "angry" not in json.dumps(kept), f"{n}: and none is")
    check("Your own call" in pg.inner_text("#saSheet"), f"{n}: and it is not judged"); pg.click("#saSheet .dna-btn[data-sa-x]")
    check(orders(pg) == was, f"{n}: no order was placed or changed", orders(pg))
    pg.evaluate("window.__r = acctRoute; acctRoute = () => ({kind: 'ctr', paper: false, real: true, label: 'cTrader real', short: 'cTrader REAL'}); renderCheck(); OT.render(); StandAside.open('ticket')")
    check(pg.query_selector("#chkAside") is None and not pg.is_visible("#otAside") and pg.query_selector("#saSheet") is None, f"{n}: a real account is not offered it")
    refused = pg.evaluate("StandAside._save({client_key: 'key-real-0001', symbol: 'R_50', reason: 'setup'}).then(() => 'saved', e => e.message)")
    check(refused == "Stand Aside works on the Paper account only." and len(stored(pg)) == 1, f"{n}: and cannot save one", refused)
    pg.evaluate("acctRoute = window.__r; renderCheck(); OT.render()")


def signed_in(pg, port, n, mob):
    """Bob, who has agreed to keeping feelings, against the real router."""
    app = FastAPI(); decision_dna.mount(app, accounts_mod=MockAccounts()); api = TestClient(app); net = {"down": False, "posts": []}

    def handle(route):
        r = route.request
        if net["down"] == "offline":
            return route.abort()
        if net["down"]:
            return route.fulfill(status=503, body="{}")
        if r.method == "POST":
            net["posts"].append(json.loads(r.post_data)); a = api.post(r.url.split(str(port))[1], json=net["posts"][-1], headers={"x-test-token": "tok_bob"})
        else:
            a = api.get(r.url.split(str(port))[1], headers={"x-test-token": "tok_bob"})
        route.fulfill(status=a.status_code, content_type="application/json", body=a.text)
    pg.route("**/api/decisions**", handle); pg.route("**/api/decisions/**", handle)
    pg.route("**/api/account/privacy-consent", lambda r: r.fulfill(json={"emotionalConsent": True}))
    T.boot(pg, port); pg.evaluate("ACCOUNT.booted = () => true; ACCOUNT.user = () => ({id: 202, name: 'Bob'})")
    check_panel(pg, mob); pg.click("#chkAside"); pg.click("[data-sa-reason='state']"); pg.wait_for_selector("[data-sa-feel='Frustrated']")
    pg.click("[data-sa-feel='Frustrated']"); pg.fill("#saNote", "Two losses already")
    for down, words in ((True, "The server did not save this"), ("offline", "No connection")):
        net["down"] = down; pg.click("[data-sa-save]"); pg.wait_for_function("(w) => document.querySelector('.sa-err').textContent.includes(w)", arg=words)
    check(stored(pg) == [] and pg.query_selector(".sa-v") is None, f"{n}: signed in, a failed save says so and is not kept as if it worked")
    check(pg.input_value("#saNote") == "Two losses already", f"{n}: and nothing typed is lost")
    net["down"] = False; pg.click("[data-sa-save]"); pg.wait_for_selector(".sa-v")
    again = pg.evaluate("(b) => StandAside._save(b).then(r => r.id)", net["posts"][0])
    pg.click("[data-sa-journal]"); pg.wait_for_selector("#jv3 #jvasideTitle", timeout=15000)
    panel = pg.inner_text("#jv3 .panel")
    check("Frustrated" in panel and "Two losses already" in panel and "Your own call" in panel, f"{n}: with consent the feeling is kept, privately", panel)
    listed = api.get("/api/decisions/stand-aside", headers={"x-test-token": "tok_bob"}).json()["stand_asides"]
    check([x["id"] for x in listed].count(again) == 1 and stored(pg) == [], f"{n}: sending it again gives the same single entry", len(listed))
    pg.fill("#jvlater", "Glad I stopped"); pg.click("[data-later]"); pg.wait_for_function("document.querySelector('#jv3 .panel').innerText.includes('Glad I stopped') && !document.querySelector('#jvlater').value")
    pg.evaluate("JV3.close()"); net["down"] = True; pg.evaluate("JV3.open()"); pg.wait_for_selector("#jv3 .monthbar")
    check("could not be loaded" in pg.inner_text("#jvmainCard"), f"{n}: entries that cannot be read are not shown as none")
    pg.evaluate("JV3.close(); window.__s = window.StandAside; window.StandAside = undefined; JV3.open()"); pg.wait_for_selector("#jv3 .monthbar")
    check("could not be loaded" in pg.inner_text("#jvmainCard"), f"{n}: nor when the file behind them did not load"); pg.evaluate("window.StandAside = window.__s")


def main():
    httpd = T.serve(); port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (("desktop", {"width": 1366, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)):
            for run in (signed_out, signed_in):
                ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, timezone_id="Africa/Lagos", service_workers="block")
                pg = ctx.new_page(); pg.set_default_timeout(8000); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
                try:
                    run(pg, port, name, mob)
                except Exception as e:  # noqa: BLE001  (report it and go on to the next run)
                    check(False, f"{name} {run.__name__}: ran to the end", str(e)[:600]); shot(pg, f"{name}-{run.__name__}-stopped")
                check(not errs, f"{name} {run.__name__}: no page errors", errs[:3]); ctx.close()
        b.close()
    httpd.shutdown()
    print("\nALL PASSED" if not fails else f"\n{len(fails)} FAILED"); sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
