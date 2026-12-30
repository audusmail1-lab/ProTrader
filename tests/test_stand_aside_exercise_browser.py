"""The ten-minute exercise in the real app: five charts, a go in the workspace, five more, then the answers.

Signed out it stays on the device. Signed in, the browser talks to the real decision_dna router.
Run: python3 tests/test_stand_aside_exercise_browser.py [screenshot-dir]   (ONLY=desktop or ONLY=phone for one size)"""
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

T.socketserver.TCPServer.request_queue_size = 128
from test_decision_dna import MockAccounts  # noqa: E402

SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
KEY = json.load(open(os.path.join(HERE, "fixtures", "stand_aside_exercise_key.json"), encoding="utf-8"))
LS = "protrader.standaside.exercise.v1"
GUEST = "ACCOUNT.booted = () => true; ACCOUNT.user = () => null;"
fails = []


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def shot(pg, name):
    if SHOTS:
        pg.wait_for_timeout(500)
        pg.screenshot(path=os.path.join(SHOTS, name + ".png"))


def kept(pg):
    return pg.evaluate("(k) => JSON.parse(localStorage.getItem(k) || 'null')", LS)


def state(pg):
    return pg.evaluate("[TR.positions.length, TR.orders.length, (S.trades || []).length, JSON.parse(localStorage.getItem('protrader.standaside.v1') || '[]').length]")


def fits(pg, n, what):
    bad = pg.evaluate("""(() => { const d = document.getElementById('lessonPracticeDialog'), w = d.getBoundingClientRect(), out = [];
      if (d.scrollWidth > d.clientWidth + 1) out.push('sideways ' + d.scrollWidth + '>' + d.clientWidth);
      d.querySelectorAll('button, label.lp-choice').forEach(b => { const r = b.getBoundingClientRect(); if (r.width && (r.left < w.left - 1 || r.right > w.right + 1 || r.height < (b.matches('#lpAside label') ? 44 : 28))) out.push(b.innerText.slice(0, 30) + ' ' + Math.round(r.right) + ' ' + Math.round(r.height)); }); return out; })()""")
    check(not bad, f"{n}: {what} fits the screen", bad)


def open_it(pg):
    pg.evaluate("LessonPractice.open()"); pg.click("[data-action='tab-aside']"); pg.wait_for_selector("#lpAside h2")


def start(pg, new="yes"):
    pg.click("[data-sax='start']"); pg.wait_for_function("document.querySelector('#lpAside .lp-error').textContent.includes('Choose one first')")
    pg.check(f"[name='sax-new'][value='{new}']"); pg.click("[data-sax='start']"); pg.wait_for_selector("[data-sax-at]")


def five(pg, pick=None, stop=5):
    """Answer the charts on screen; returns their ids in the order shown."""
    seen = []
    for i in range(stop):
        pg.wait_for_function("(i) => (document.querySelector('[data-sax-at]') || {}).innerText === `Chart ${i} of 5`", arg=i + 1)
        cid = pg.get_attribute("[data-sax='next']", "data-id"); seen.append(cid)
        pg.check(f"[name='sax-answer'][value='{pick or (KEY[cid] or ['none'])[0]}']"); pg.click("[data-sax='next']")
    return seen


def practise(pg, n, mob, snap=False):
    pg.click("[data-sax='go']"); pg.wait_for_selector("#saxBar")
    check(not pg.evaluate("document.getElementById('lessonPracticeDialog').open") and pg.is_visible("#check-panel"), f"{n}: ARIA's real checks open for the practice")
    box = pg.evaluate("(() => { const r = document.getElementById('saxBar').getBoundingClientRect(); return [r.left, r.right, r.bottom, innerWidth, innerHeight]; })()")
    check(box[0] >= 0 and box[1] <= box[3] and box[2] <= box[4], f"{n}: the practice bar is on the screen", box)
    if snap: shot(pg, f"{n}-3-workspace")
    pg.click("[data-sax-aside]"); said = pg.inner_text("#saSheet")
    check("Practice" in said and "Nothing is saved" in said and "Save to Journal" not in said, f"{n}: the sheet says it is practice", said)
    pg.click("[data-sa-reason='setup']"); pg.click("[data-sa-save]"); pg.wait_for_selector(".sa-v"); said = pg.inner_text("#saSheet")
    check("Supported by your rules" in said and "ARIA met 6 of 10 checks" in said and "nothing was saved" in said and "Locked" not in said, f"{n}: the verdict comes from the real checks", said)
    if snap: shot(pg, f"{n}-4-verdict")
    pg.click("#saSheet .dna-btn[data-sa-x]"); pg.wait_for_selector("[data-sax-at], #lpAside .lp-error:not(:empty)")
    check(pg.query_selector("#saxBar") is None, f"{n}: and the practice is over")


def signed_out(pg, port, n, mob):
    T.boot(pg, port); pg.evaluate(GUEST); was = state(pg)
    pg.evaluate("LessonPractice.open()"); check("Explain your trade idea" in pg.inner_text("#lessonPracticeContent"), f"{n}: Learn still opens on its lesson"); fits(pg, n, "Learn with its new tab")
    pg.click("[data-action='tab-aside']"); pg.wait_for_selector("#lpAside h2"); intro = pg.inner_text("#lessonPracticeContent")
    check("About 10 minutes" in intro and "No trade is placed" in intro and "isn't counted" in intro, f"{n}: the start says what it is and that signed out is not counted", intro)
    check(kept(pg) is None, f"{n}: looking at it stores nothing"); fits(pg, n, "the start"); shot(pg, f"{n}-1-start")
    start(pg); pg.click("[data-sax='next']"); check("Choose an answer first" in pg.inner_text("#lpAside"), f"{n}: a chart cannot be skipped")
    text = pg.inner_text("#lpAside"); check(all(x in text for x in ("Is there a valid reason to stand aside?", "ARIA's checks:", "The rules for this trader", "No more than 1%", "Yes. Too much risk", "No. Nothing here breaks the rules")), f"{n}: a chart shows its facts, its rules and the question", text)
    fits(pg, n, "a chart"); shot(pg, f"{n}-2-chart")
    if SHOTS: pg.locator("#lpAside fieldset").scroll_into_view_if_needed(); shot(pg, f"{n}-2-chart-lower")
    first = five(pg, "none", 2)                                            # leave half way and come back after a reload
    pg.reload(wait_until="domcontentloaded"); pg.wait_for_function("typeof CH !== 'undefined' && CH.ready && window.StandAsideExercise"); pg.wait_for_timeout(600); pg.evaluate(T.SETUP); pg.wait_for_timeout(500); pg.evaluate(GUEST); open_it(pg)
    check(pg.inner_text("[data-sax-at]") == "Chart 3 of 5", f"{n}: closing it half way loses nothing", pg.inner_text("[data-sax-at]"))
    for i in range(3):
        pg.wait_for_function("(i) => document.querySelector('[data-sax-at]').innerText === `Chart ${i} of 5`", arg=i + 3)
        first.append(pg.get_attribute("[data-sax='next']", "data-id")); pg.check("[name='sax-answer'][value='none']"); pg.click("[data-sax='next']")
    pg.wait_for_selector("[data-sax='go']"); body = pg.inner_text("#lpAside")
    check("Now try it" in body and "The rules say" not in body and "2 of 5" not in body, f"{n}: no answers or marks are given half way", body); fits(pg, n, "the middle step")
    pg.evaluate("window.__r = acctRoute; acctRoute = () => ({kind: 'ctr', paper: false, real: true, label: 'cTrader real', short: 'cTrader REAL'})"); pg.click("[data-action='close']"); open_it(pg)
    check(pg.is_disabled("[data-sax='go']") and "Switch to Paper" in pg.inner_text("#lpAside"), f"{n}: on a real account the practice waits for Paper"); pg.evaluate("acctRoute = window.__r"); pg.click("[data-action='close']"); open_it(pg)

    pg.click("[data-sax='go']"); pg.click("[data-sax-home]"); pg.wait_for_selector("[data-sax='go']")
    check(kept(pg)["run"]["tried_at"] is None, f"{n}: coming back without trying does not count as trying")
    pg.click("[data-sax='go']"); pg.click("[data-sax-aside]"); pg.keyboard.press("Escape"); check(kept(pg)["run"]["tried_at"] is None and pg.is_visible("#saxBar"), f"{n}: nor does opening the sheet"); pg.click("[data-sax-home]"); pg.wait_for_selector("[data-sax='go']")
    practise(pg, n, mob, True); check(state(pg) == was, f"{n}: no order, no trade and no Journal entry came of it", state(pg))
    check(pg.inner_text("[data-sax-at]") == "Chart 1 of 5", f"{n}: the second five follow"); second = five(pg)
    pg.wait_for_selector(".sax-score"); check(not set(first) & set(second) and len(set(first + second)) == 10, f"{n}: with ten different charts", [first, second])
    rows = [r.split("\t") for r in pg.inner_text(".sax-score tbody").splitlines()]
    check(rows == [["Matched the rules", "2 of 5", "5 of 5"], ["Found the valid reason", "0 of 3", "3 of 3"], ["Saw there was none", "2 of 2", "2 of 2"]], f"{n}: before and after are shown side by side", rows)
    end = pg.inner_text("#lpAside"); check("It doesn't show that you will make money" in end and end.count("The rules say") == 3 and "$" not in end, f"{n}: the answers explain themselves and promise nothing", end[:400])
    fits(pg, n, "the answers"); shot(pg, f"{n}-5-answers")
    if SHOTS: pg.locator("#lpAside .lp-checks").first.scroll_into_view_if_needed(); shot(pg, f"{n}-5-answers-lower")
    pg.click("[data-sax='patterns']"); pg.wait_for_selector("#jv3 [data-exercise]"); check("Nothing here yet" in pg.inner_text("#jv3 #jvmainCard"), f"{n}: the Journal has no entry from the practice")
    pg.click("#jv3 [data-exercise]"); pg.wait_for_selector(".sax-score"); check(pg.query_selector("[data-sax='start']") is None, f"{n}: and it links back to the answers, with no second try")
    pg.click("[data-action='close']"); check(pg.evaluate("document.documentElement.scrollWidth") <= pg.viewport_size["width"], f"{n}: no sideways scroll")
    pg.evaluate("(m) => { m ? openMobilePanel('check') : setRTab('check', null); renderCheck(); }", mob); pg.click("#chkAside"); check("Save to Journal" in pg.inner_text("#saSheet"), f"{n}: afterwards a real Stand Aside is real again")
    pg.click("[data-sa-reason='setup']"); pg.click("[data-sa-save]"); pg.wait_for_selector(".sa-v"); check(state(pg)[3] == was[3] + 1, f"{n}: and is saved"); pg.click("#saSheet .dna-btn[data-sa-x]")


def signed_in(pg, port, n, mob):
    accts = MockAccounts(); accts.users["tok_owner"] = {"id": 9, "name": "Owner", "email": "", "role": "teacher"}; accts.member_ids = lambda: {101: True, 202: True, 303: False}
    os.environ["DECISION_DNA_DB"] = os.path.join(tempfile.mkdtemp(), "dna.db")
    app = FastAPI(); decision_dna.mount(app, accounts_mod=accts); api = TestClient(app); net = {"down": False, "tok": "tok_bob"}

    def handle(route):
        r = route.request
        if net["down"]:
            return route.fulfill(status=503, body="{}")
        a = (api.post(r.url.split(str(port))[1], json=json.loads(r.post_data), headers={"x-test-token": net["tok"]}) if r.method == "POST" else api.get(r.url.split(str(port))[1], headers={"x-test-token": net["tok"]}))
        route.fulfill(status=a.status_code, content_type="application/json", body=a.text)
    pg.route("**/api/decisions**", handle); pg.route("**/api/decisions/**", handle)
    mine = lambda: api.get("/api/decisions/exercise", headers={"x-test-token": "tok_bob"}).json()["run"]
    T.boot(pg, port); pg.evaluate("ACCOUNT.booted = () => true; ACCOUNT.user = () => ({id: 202, name: 'Bob'})")
    net["down"] = True; open_it(pg); check("could not be loaded" in pg.inner_text("#lpAside") and pg.query_selector("[data-sax='start']") is None, f"{n}: signed in, a lost connection does not start it again on the device")
    net["down"] = False; pg.click("[data-sax='reload']"); pg.wait_for_selector("[data-sax='start']"); check("totals only" in pg.inner_text("#lpSave"), f"{n}: it says who sees what"); start(pg)
    check(bool(mine()["started_at"]) and not (kept(pg) or {}).get("run"), f"{n}: the run is kept in the account")
    five(pg, "none", 4); net["down"] = True; five_last(pg, "none"); pg.wait_for_function("document.querySelector('#lpAside .lp-error').textContent.includes('did not save')")
    check(mine()["before"] is None and pg.is_checked("[name='sax-answer'][value='none']"), f"{n}: a failed save says so and keeps the answer")
    net["down"] = False; pg.click("[data-sax='next']"); pg.wait_for_selector("[data-sax='go']"); check(len(mine()["before"]) == 5, f"{n}: and works the second time")
    pg.click("[data-sax='go']"); pg.click("[data-sax-aside]"); pg.click("[data-sa-reason='setup']"); net["down"] = True; pg.click("[data-sa-save]"); pg.wait_for_selector(".sa-v")
    net["down"] = False; pg.click("#saSheet .dna-btn[data-sa-x]"); pg.wait_for_selector("[data-sax='again']"); check(mine()["tried_at"] is None, f"{n}: a practice that could not be recorded is not counted yet")
    pg.click("[data-sax='again']"); pg.wait_for_selector("[data-sax-at]"); check(mine()["tried_at"] is not None, f"{n}: and can be recorded without doing it over")
    check(api.get("/api/decisions/stand-aside", headers={"x-test-token": "tok_bob"}).json()["count"] == 0, f"{n}: practice puts nothing in the account's Journal")
    five(pg); pg.wait_for_selector(".sax-score"); check(mine()["completed_at"] is not None, f"{n}: finishing is recorded"); pg.click("[data-action='close']")
    pg.evaluate("ACCOUNT.user = () => ({id: 101, name: 'Alice'})"); net["tok"] = "tok_alice"; open_it(pg); check(pg.query_selector("[data-sax='start']") is not None, f"{n}: another account starts its own")
    start(pg); five(pg); pg.wait_for_selector("[data-sax='go']"); pg.click("[data-sax='go']"); pg.click("[data-sax-aside]"); pg.click("[data-sa-reason='setup']"); pg.evaluate("LessonPractice.clearForAccountChange(); LessonPractice.reloadStorage()")
    check(pg.query_selector("#saSheet") is None and pg.query_selector("#saxBar") is None, f"{n}: changing account ends the practice")
    check(api.get("/api/decisions/exercise", headers={"x-test-token": "tok_alice"}).json()["run"]["tried_at"] is None, f"{n}: and counts nothing for it"); pg.evaluate("StandAside.open('aria')"); check("Save to Journal" in pg.inner_text("#saSheet"), f"{n}: a real Stand Aside is real for the next account"); pg.keyboard.press("Escape")

    net["tok"] = "tok_owner"; pg.evaluate("(() => { const d = document.createElement('div'); d.id = 'rep'; d.style.cssText = 'position:fixed;inset:0;z-index:99999;background:var(--bg-1);padding:12px;overflow:auto'; document.body.appendChild(d); StandAsideExercise.report(d); })()"); pg.wait_for_selector("#rep table")
    rep = pg.inner_text("#rep"); check(all(x in rep for x in ("Have opened PROTrader with an account\t3", "Approved to sign in\t2", "Started the exercise\t2", "Completed it\t1", "Averages appear once 5 people")), f"{n}: the owner sees accounts and completions apart", rep)
    check("→" not in rep and "Bob" not in rep, f"{n}: with no average from one person and no name"); shot(pg, f"{n}-6-owner"); net["down"] = True
    pg.evaluate("StandAsideExercise.report(document.getElementById('rep'))"); pg.wait_for_selector("#rep [role='alert']"); check("0" not in pg.inner_text("#rep"), f"{n}: totals that cannot be read are not shown as zero")


def five_last(pg, pick):
    pg.wait_for_function("document.querySelector('[data-sax-at]').innerText === 'Chart 5 of 5'"); pg.check(f"[name='sax-answer'][value='{pick}']"); pg.click("[data-sax='next']")


def main():
    httpd = T.serve(); port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (v for v in (("desktop", {"width": 1366, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)) if os.environ.get("ONLY", v[0]) == v[0]):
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
