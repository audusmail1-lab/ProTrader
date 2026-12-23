"""The trading day in the real page: a signed-in trader on paper, then on cTrader (static/day-v1.js).

   python3 tests/test_trading_day_browser.py          (DAY_SHOTS=dir also saves screenshots)

Runs the real page, accounts, journal, trading_day.py and ctrader_trade.py against
tests/ctrader_fake_broker.py. Nothing contacts cTrader or sends an order anywhere real."""
import os, sys, tempfile, threading, time

os.environ["DAY_DB"] = os.path.join(tempfile.mkdtemp(), "day.db")
os.environ["JOURNAL_DB"] = os.path.join(tempfile.mkdtemp(), "journal.db")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import requests, uvicorn
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright

import tests.test_ctrader_trade_browser as H
import journal_store, trading_day
from tests.no_live_feed import no_live_feed

journal_store.mount(H.app, accounts_mod=H.accounts)
trading_day.mount(H.app, H.accounts, H.ct)
H.broker.add_user("tok-ben", [(3003, False, 5553003)])
BEN = {"id": 21, "name": "Ben", "email": "ben@example.com", "role": "student", "status": "accepted", "verified": True}
CAROL = {**BEN, "id": 22, "name": "Carol", "email": "carol@example.com"}
SHOTS = os.environ.get("DAY_SHOTS", "")
MINE = ("/api/brokers/ctrader/", "/api/account/", "/api/day/", "/api/journal/")
fails = []


def check(ok, what, detail=""):
    print(("ok  " if ok else "FAIL ") + what + ("" if ok else f": {detail}"))
    if not ok:
        fails.append(what)


def page(b, who, phone):
    ctx = b.new_context(viewport={"width": 390, "height": 844} if phone else {"width": 1440, "height": 900}, is_mobile=phone,
                        has_touch=phone, locale="en-NG", timezone_id="Africa/Lagos", device_scale_factor=2 if SHOTS else 1)
    no_live_feed(ctx)
    ctx.add_cookies([{"name": "pt_session", "value": H.sign_in(who), "url": H.ORIGIN}])
    ctx.route("**/api/**", lambda r: r.continue_() if any(m in r.request.url for m in MINE) else r.fulfill(status=404, body="{}"))

    def consent(route):
        q = parse_qs(urlsplit(route.request.url).query)
        route.fulfill(status=302, headers={"location": f"{q['redirect_uri'][0]}?code=consented&state={q['state'][0]}"})
    ctx.route("https://id.ctrader.com/**", consent)
    pg = ctx.new_page(); pg.errs = []
    pg.on("pageerror", lambda e: pg.errs.append(str(e)))
    load(pg)
    return pg


def load(pg):
    pg.goto(H.ORIGIN + "/mobile", wait_until="domcontentloaded")
    pg.wait_for_function("window.TDAY && TDAY._state().ready && TDAY._state().signed && typeof CTR !== 'undefined'", timeout=20000)
    pg.wait_for_timeout(1500)
    pg.evaluate(H.SETUP)


def shot(pg, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        pg.wait_for_timeout(250); pg.screenshot(path=os.path.join(SHOTS, name + ".png"))


def ticket(pg, **kw):
    pg.evaluate("""k => { Object.assign(TK, {side:'buy', type:'market', slOn:true, sl:1.08310, tpOn:true, tp:1.08910, auto:true}, k); S.riskPct = 0.3; OT.syncProt && OT.syncProt(); OT.sizeToRisk && TK.auto && OT.sizeToRisk(); OT.render(); }""", kw)


def set_limits(pg, taps):
    pg.evaluate("TDAY.open('limits')")
    pg.click("[data-dx=preset]")
    for sel in taps:
        pg.click(sel)
    pg.click("[data-dx=lsave]")
    pg.wait_for_function("!document.querySelector('[data-dx=lsave]')", timeout=8000)


def no_sideways(pg, name):
    for t in ("today", "limits", "playbook", "reviews", "links"):
        pg.evaluate("t => TDAY.open(t)", t); pg.wait_for_timeout(150)
        w = pg.evaluate("[document.documentElement.scrollWidth, innerWidth, document.getElementById('dx').scrollWidth, document.getElementById('dx').clientWidth]")
        check(w[0] <= w[1] and w[2] <= w[3], f"{name}: {t} has no sideways scroll", w)
        shot(pg, f"{name}_{t}")


def paper(b, phone):
    n = "phone" if phone else "desktop"
    who = BEN if phone else CAROL
    pg = page(b, who, phone)
    pg.evaluate("() => { S.trades = []; S.balance = 10000; TR.positions = []; TR.orders = []; }")
    pg.evaluate("TDAY.open('playbook')")
    pg.click("[data-dx=new]")
    pg.fill("#dxpName", "Morning retest"); pg.fill("#dxpRr", "1.5")
    pg.fill("#dxpRules", "Bias agrees\nRisk 1% or less\nTarget at least 2R"); pg.fill("#dxpMan", "Leave the stop alone until 1R")
    pg.click("[data-dx=pbsave]")
    pg.wait_for_function("document.querySelector('.dx-tag.ok')", timeout=8000)
    check("Morning retest" in pg.inner_text(".dx-card.on") and "Leave the stop alone" in pg.inner_text(".dx-card.on"), f"{n}: a playbook written here is in use at once")
    set_limits(pg, ["[data-dx=num][data-v^='maxTrades|-1']"])                # three trades becomes two
    lim = pg.evaluate("TDAY._state().P.limits")
    check((lim["maxTrades"], lim["lossPct"], lim["action"]) == (2, 2, "lock"), f"{n}: the limits are saved", lim)

    # the morning steps tick themselves
    pg.evaluate("TDAY.open('playbook')"); pg.wait_for_timeout(2800)
    pg.evaluate("TDAY.open('today','prepare')")
    pg.fill("#dxFocus", "Only the retest"); pg.press("#dxFocus", "Tab"); pg.wait_for_timeout(200)
    done = pg.evaluate("Object.keys(TDAY._state().DAYS.get('me|' + TDAY.view().date).done || {}).sort()")
    check(done == ["focus", "playbook"], f"{n}: reading the playbook and writing a focus tick themselves", done)
    pg.click("[data-dx=own][data-v=news]")                                    # no news service here: ticked by hand
    pg.evaluate("TDAY.close(); S.tf = '1h'"); pg.wait_for_timeout(7600)
    v = pg.evaluate("(({ready, next}) => ({ready, next}))(TDAY.view())")
    check(v == {"ready": True, "next": "trade"}, f"{n}: five seconds on the 1H finishes the preparation", v)
    pg.evaluate("S.tf = '15m'")

    # the ticket: playbook ready, measured rules ticked, cost shown
    pg.evaluate("openMobilePanel('trade')" if phone else "document.querySelector('.rtab[data-tab=trade]').click()")
    ticket(pg); pg.wait_for_timeout(300)
    box = pg.inner_text("#otPlaybookBox")
    check("2 of 3 rules" in box and "R planned" in box, f"{n}: the ticket checks what it can measure", box)
    pg.click("#otPlaybookBox [data-otpb-rule] >> nth=0"); pg.wait_for_timeout(150)
    check("3 of 3 rules" in pg.inner_text("#otPlaybookBox"), f"{n}: the rest is ticked by hand")
    check("Cost to open" in pg.inner_text("#otDay"), f"{n}: the ticket says what the trade costs to open", pg.inner_text("#otDay"))
    shot(pg, f"{n}_ticket")

    pg.evaluate("OT.submit()"); pg.wait_for_function("TR.positions.length === 1", timeout=8000); pg.wait_for_timeout(800)
    ticket(pg)
    check("Last trade of the day: 2 of 2" in pg.inner_text("#otDay"), f"{n}: the last allowed trade is announced", pg.inner_text("#otDay"))
    pg.evaluate("OT.submit()"); pg.wait_for_function("TR.positions.length === 2", timeout=8000); pg.wait_for_timeout(800)
    ticket(pg); pg.wait_for_timeout(200)
    check(pg.evaluate("document.getElementById('otSubmit').disabled") and "2 of 2 trades" in pg.inner_text("#otDay"), f"{n}: the next ticket trade is held", pg.inner_text("#otDay"))
    pg.evaluate("OT.submit()"); pg.wait_for_timeout(900)
    check(pg.evaluate("TR.positions.length") == 2, f"{n}: and nothing is opened")
    shot(pg, f"{n}_held")

    # Direct goes straight through, and only the record knows
    pg.evaluate("""() => { QX.st = {setup: QX.clean({mode:'direct', lots:0.05, maxLots:0.5}), ack:true, ackLive:false, on:true, lockDay:null, streakFrom:0}; QX.render(); }""")
    pg.evaluate("QX.trade('buy')"); pg.wait_for_function("TR.positions.length === 3", timeout=8000); pg.wait_for_timeout(300)
    over = pg.evaluate("(TDAY._state().DAYS.get('paper|' + TDAY.view().date).overrides || []).map(o => [o.via, o.ids.join()])")
    check(over == [["direct", "trades"]], f"{n}: a Direct trade past the limit is not stopped, only written down", over)
    check(pg.evaluate("QX.check('buy').err || ''") == "", f"{n}: Direct's own check never mentions My limits", pg.evaluate("QX.check('buy').err"))
    pg.evaluate("QX.st.setup = QX.clean({mode:'protected', size:'lots', lots:0.05, maxLossPct:1, dailyCapPct:3, streak:3, coolMin:15})")
    check("My limits" in pg.evaluate("QX.check('buy').err || ''"), f"{n}: Quick Protected keeps My limits", pg.evaluate("QX.check('buy').err"))
    pg.evaluate("QX.setOn(false)")

    # closing: a quick trade never interrupts, a ticket trade speaks up and opens into its review
    pg.evaluate("OT.closePosition(TR.positions[2].id, null, 'Manual')"); pg.wait_for_timeout(1300)
    check(pg.query_selector("#dxAsk") is None, f"{n}: a quick trade closes without a card")
    pg.evaluate("OT.closePosition(TR.positions[0].id, null, 'Manual')"); pg.wait_for_selector("#dxAsk", timeout=5000)
    shot(pg, f"{n}_ask")
    pg.click("#dxAsk [data-dx=ans][data-v=Partly]"); pg.fill("#dxAsk [data-dxc=note]", "Wait for the close"); pg.press("#dxAsk [data-dxc=note]", "Tab"); pg.wait_for_timeout(1500)
    pg.evaluate("localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1}))")
    pg.click("#dxAsk [data-dx=full]"); pg.wait_for_selector("#rv:not([hidden]) [data-f=why]", timeout=5000)
    check(pg.input_value("#rvNote") == "Wait for the close" and pg.get_attribute("#rvQ [data-f=follow][data-v=Partly]", "aria-pressed") == "true", f"{n}: the review opens with what was already answered")
    pg.click("#rvQ [data-f=why][data-v=News]"); pg.wait_for_timeout(1500)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    check(pg.evaluate("document.getElementById('rv').hidden") and pg.query_selector("#dxAsk") is None, f"{n}: Escape leaves the review, and the card does not come back")
    notes = requests.get(H.ORIGIN + "/api/journal/data", cookies={c["name"]: c["value"] for c in pg.context.cookies()}).json()["notes"]
    k = [x for x in notes.values() if x.get("follow")]
    check(len(k) == 1 and (k[0]["follow"], k[0]["why"], k[0]["note"]) == ("Partly", "News", "Wait for the close") and k[0].get("playbookId") and len(k[0]["checkedRules"]) >= 2,
          f"{n}: the answers join the playbook already on the trade, on the server", notes)
    v = pg.evaluate("(({toReview, breaks}) => ({toReview, breaks}))(TDAY.view())")
    check(v["toReview"] == 1 and v["breaks"] >= 1, f"{n}: the quick trade waits in Review and the override counts", v)
    if not phone:
        check("Today" in pg.inner_text("#dxBar") and "Review 1 trade" in pg.inner_text("#dxBar"), f"{n}: the Today card says what is next", pg.inner_text("#dxBar"))
    else:
        pg.evaluate("closeMobilePanel()"); pg.wait_for_timeout(300)
        check(pg.inner_text("#dxChip") == "Review 1", f"{n}: the chip says what is next", pg.inner_text("#dxChip"))

    # loosening waits, and everything is still there after a reload
    pg.evaluate("TDAY.open('limits')"); pg.click("[data-dx=num][data-v^='maxTrades|1']")
    check("waits until tomorrow" in pg.inner_text("#dx"), f"{n}: a looser limit says it waits")
    pg.click("[data-dx=lsave]"); pg.wait_for_function("!document.querySelector('[data-dx=lsave]')", timeout=8000)
    pg.evaluate("TDAY.open('reviews')"); pg.fill("[data-dxc=rvtext][data-f=well]", "Took only the retest"); pg.wait_for_timeout(1500)
    load(pg)
    s = pg.evaluate("(() => { const P = TDAY._state().P; return [P.limits.maxTrades, P.pending && P.pending.limits.maxTrades, !!P.active]; })()")
    check(s == [2, 3, True], f"{n}: limits, tomorrow's change and the playbook survive a reload", s)
    pg.evaluate("TDAY.open('reviews')"); pg.wait_for_timeout(1200)
    check(pg.input_value("[data-dxc=rvtext][data-f=well]") == "Took only the retest", f"{n}: the review text survives a reload")
    no_sideways(pg, n)
    pg.keyboard.press("Escape"); check(pg.evaluate("document.getElementById('dx').hidden"), f"{n}: Escape goes back to the chart")
    check(not pg.errs, f"{n}: no page errors", pg.errs[:3])
    pg.context.close()


def ctrader(b):
    H.TOKEN["next"] = "tok-ada"
    pg = page(b, H.STUDENT, True)
    set_limits(pg, ["[data-dx=num][data-v^='maxTrades|-1']"] * 2)
    pg.evaluate("TDAY.open('playbook')"); pg.click("[data-dx=adopt] >> nth=0"); pg.wait_for_function("document.querySelector('.dx-tag.ok')", timeout=8000)
    pg.evaluate("TDAY.close(); openDeposit()"); pg.wait_for_function("!document.getElementById('acctOptCtrader').hidden")
    pg.click("#acctOptCtrader .ctr-link"); pg.wait_for_url("**/mobile", timeout=15000)
    pg.wait_for_function("typeof CTR !== 'undefined' && CTR.routing() && CTR.state && window.TDAY && TDAY._state().signed", timeout=20000); pg.wait_for_timeout(1500)
    pg.evaluate(H.SETUP)
    f = pg.evaluate("TDAY._facts()")
    check(f["key"] == "ctrader:1001" and f["trades"] == 0 and abs(f["start"] - 10000) < 1, "cTrader: today's figures come from cTrader", f)
    pg.evaluate("openMobilePanel('trade')"); ticket(pg); pg.wait_for_timeout(300)
    check("commission not known yet" in pg.inner_text("#otDay"), "cTrader: an unknown commission is said to be unknown", pg.inner_text("#otDay"))
    pg.click("#otSubmit"); pg.wait_for_selector("#ctrSheet", timeout=15000); pg.click("#ctrSend")
    pg.wait_for_function("CTR.state && CTR.state.positions.length === 1", timeout=20000); pg.wait_for_timeout(2600)
    n = len(H.broker.new_orders)
    ticket(pg); pg.wait_for_timeout(300)
    check("1 of 1 trades" in pg.inner_text("#otDay") and pg.evaluate("document.getElementById('otSubmit').disabled"), "cTrader: the next ticket order is held in the app", pg.inner_text("#otDay"))
    r = pg.evaluate("""async () => { try { await CTR.api('/review', {symbol:'frxEURUSD',label:'EUR/USD',side:'buy',type:'market',entryRef:'1.08510',sl:'1.08310',tp:'',riskPct:'0.3'}); return 'allowed'; } catch (e) { return e.message; } }""")
    check("My limits" in r and len(H.broker.new_orders) == n, "cTrader: and on the server, whatever the app thinks", r)
    pg.evaluate("""async () => { QX.st = {setup: QX.clean({mode:'direct', lots:1, maxLots:2, safeOn:true, safePct:10}), ack:true, ackLive:false, on:true, lockDay:null, streakFrom:0}; QX.render(); await QX.trade('buy'); }""")
    pg.wait_for_function("CTR.state && CTR.state.positions.length === 2", timeout=20000)
    check(len(H.broker.new_orders) == n + 1, "cTrader: a Direct order past the limit goes straight through")
    pg.wait_for_timeout(1500); pg.evaluate("CTR.refresh(true)"); pg.wait_for_timeout(1200)
    sl = pg.evaluate("Math.min(...CTR.state.positions.map(p => p.sl || 9))")
    check(1.0745 < sl < 1.0757, "cTrader: the optional safety stop appears at 10% of the account", sl)
    ov = trading_day.export_user_data(uid(pg))["days"]
    check(any(d["account"] == "ctrader:1001" and [o["via"] for o in d.get("overrides", [])] == ["direct"] for d in ov), "cTrader: the Direct trade past the limit is on the record", ov)
    pg.evaluate("QX.setOn(false)")

    # the ticket trade is closed at the broker: the app notices, asks, and saves on the right trade
    first = pg.evaluate("CTR.state.positions.map(p => p.id).sort((a, b) => a - b)[0]")
    H.broker.call(lambda: H.broker.accounts[1001]["positions"][int(first)].update(sl=H.D("1.08310")))
    H.broker.hit_stop(1001, int(first))
    pg.evaluate("CTR.refresh(true)"); pg.wait_for_selector("#dxAsk", timeout=25000)
    check("EURUSD" in pg.inner_text("#dxAsk").replace("/", ""), "cTrader: a trade closed at the broker is asked about too", pg.inner_text("#dxAsk"))
    check("Commission and swap" in pg.inner_html("#dxAsk"), "cTrader: the card breaks the result down into its costs")
    pg.click("#dxAsk [data-dx=ans][data-v=Yes]"); pg.wait_for_timeout(1500)
    notes = requests.get(H.ORIGIN + "/api/journal/data", cookies={c["name"]: c["value"] for c in pg.context.cookies()}).json()["notes"]
    k = notes.get(f"trade:ctrader:1001|{first}") or {}
    check(k.get("follow") == "Yes" and k.get("playbookId"), "cTrader: the answer and the playbook are on that trade", notes)
    shot(pg, "ctrader_ask")
    check(not pg.errs, "cTrader: no page errors", pg.errs[:3])
    pg.context.close()


def uid(pg):
    return str(requests.get(H.ORIGIN + "/api/account/me", cookies={c["name"]: c["value"] for c in pg.context.cookies()}).json()["user"]["id"])


def main():
    threading.Thread(target=uvicorn.Server(uvicorn.Config(H.app, host="127.0.0.1", port=H.PORT, log_level="warning")).run, daemon=True).start()
    for _ in range(100):
        try:
            requests.get(H.ORIGIN + "/api/brokers/ctrader/trade/status", timeout=1); break
        except Exception:
            time.sleep(0.1)
    with sync_playwright() as p:
        b = p.chromium.launch()
        paper(b, True)
        paper(b, False)
        ctrader(b)
        b.close()
    print("\nall trading day browser checks passed" if not fails else f"\n{len(fails)} FAILED: {fails}")
    sys.exit(bool(fails))


if __name__ == "__main__":
    main()
