"""The trade review, its replay, the plan beside the chart and the workspace messages, in the real page
(static/trade-review-v1.js, replay-core.js, day-v1.js).

   python3 tests/test_trade_review_browser.py          (DAY_SHOTS=dir also saves screenshots)

Prices are a made-up market served 2,000 rows at a time, the way Deriv answers. The accounts, journal and
cTrader servers are the real ones against tests/ctrader_fake_broker.py. No order leaves this machine."""
import sys, threading, time, os

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import tests.test_trading_day_browser as D
from tests.test_trading_day_browser import BEN, CAROL, H, check, fails, page, shot, ticket
import requests, uvicorn
from playwright.sync_api import sync_playwright

# A 1-second market: a slow wave, so every candle of every timeframe can be worked out again in the test.
MARKET = """() => {
  window.PX = t => +(1.07 + 0.0004 * Math.sin(t / 700) + 0.0001 * Math.sin(t / 37)).toFixed(5);
  window.ASKED = [];
  FEEDX.request = async m => {
    if (m.start == null) return {candles: []};
    ASKED.push([m.style, m.granularity || 0, +m.start, +m.end]);
    const now = Math.floor(Date.now() / 1000), to = Math.min(+m.end, now);
    if (m.style === 'ticks') { const times = [], prices = []; for (let t = Math.max(+m.start, to - 1999); t <= to; t++) { times.push(t); prices.push(PX(t)); } return {history: {times, prices}}; }
    const g = m.granularity, out = [];
    for (let t = Math.ceil(m.start / g) * g; t <= to; t += g) { let h = -9, l = 9; for (let k = t; k < Math.min(t + g, now); k++) { const v = PX(k); h = Math.max(h, v); l = Math.min(l, v); } if (h > 0) out.push({epoch: t, open: PX(t), high: h, low: l, close: PX(Math.min(t + g, now) - 1)}); }
    return {candles: out.slice(-2000)};
  }; }"""
# Two closed paper trades today, filled exactly on that market. ago/held in seconds.
SEED = """() => {
  const now = Math.floor(Date.now() / 1000), mk = (id, side, ago, held, reason) => { const a = now - ago, b = a + held, e = PX(a), x = PX(b), s = side === 'buy' ? 1 : -1, sl = +(e - s * 0.0012).toFixed(5);
    return {id, sym: 'frxEURUSD', pair: 'EUR/USD', type: side, volume: 0.1, entry: e, exit: x, pnl: +((x - e) * s * 10000).toFixed(2), risk0: 12, sl0: sl, tp0: +(e + s * 0.0024).toFixed(5), openTime: a * 1000 + 400, closeTime: b * 1000 + 400, tf: '15m', reason, final: true, mode: 'guided', won: true}; };
  S.trades = [mk(901, 'buy', 6000, 3000, 'Manual'), mk(902, 'sell', 2400, 420, 'Stop loss')]; S.balance = 10000 + S.trades.reduce((a, t) => a + t.pnl, 0); TR.positions = []; TR.orders = [];
  localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1})); JV3.forgetDay(); return JV3.dayLoad(true).then(() => S.trades.map(t => `paper|id${t.id}@${t.entry}`)); }"""
READY = "document.querySelector('#rvRp [data-rp=play]') && !document.querySelector('#rvRp [data-rp=play]').disabled"
PL = "TREV._v.player"


def notes_of(pg):
    return requests.get(H.ORIGIN + "/api/journal/data", cookies={c["name"]: c["value"] for c in pg.context.cookies()}).json()["notes"]


def review(b, phone):
    n = "phone" if phone else "desktop"
    pg = page(b, BEN if phone else CAROL, phone)
    ev = pg.evaluate
    ev(MARKET); first, second = ev(SEED)

    # ── the replay is the trade: right candles, right place, right result ──
    ev("k => TDAY.review(k)", first); pg.wait_for_selector("#rv:not([hidden])", timeout=8000); pg.wait_for_function(READY, timeout=8000); pg.wait_for_timeout(300)
    check("1 of 2" in pg.inner_text("#rvHd") and "EUR/USD" in pg.inner_text("#rvHd"), f"{n}: the review knows it is trade 1 of 2 today", pg.inner_text("#rvHd"))
    shot(pg, f"rv_{n}_open")
    bad = ev("""() => { const P = TREV._v.player, g = P.tf; return P.bars.filter(b => { let h = -9, l = 9; for (let k = b.time; k < b.time + g; k++) { h = Math.max(h, PX(k)); l = Math.min(l, PX(k)); } return b.time + g < Date.now() / 1000 - 60 && (Math.abs(b.high - h) > 1e-9 || Math.abs(b.low - l) > 1e-9 || Math.abs(b.open - PX(b.time)) > 1e-9); }).length; }""")
    check(bad == 0, f"{n}: every candle on the replay matches the market", bad)
    where = """() => { const P = TREV._v.player, ts = P.chart.timeScale(), one = ts.logicalToCoordinate(1) - ts.logicalToCoordinate(0);
      const inside = ms => { const t = ms / 1000, b = P.bars.filter(x => x.time <= t).pop(), left = ts.timeToCoordinate(b.time) - one / 2, want = left + (t - b.time) / P.tf * one; return Math.abs(P.marks.x(ms) - want); };
      return [inside(P.p.openTime), inside(P.p.closeTime), Math.abs(P.marks.y(P.p.entry) - P.candle.priceToCoordinate(P.p.entry))]; }"""
    off = ev(where); check(max(off) < 0.6, f"{n}: entry and exit sit at their own moment inside their candle", off)
    ex = ev("""() => { const p = TREV._v.p, a = Math.ceil(p.openTime / 1000), b = Math.floor(p.closeTime / 1000); let h = -9, l = 9; for (let k = a; k <= b; k++) { h = Math.max(h, PX(k)); l = Math.min(l, PX(k)); } const f = TREV._v.facts.ex; return [f.mfe - (Math.max(h, p.exit) - p.entry) / 0.0012, f.mae - (Math.min(l, p.entry) - p.entry) / 0.0012]; }""")
    check(all(abs(x) < 0.03 for x in ex), f"{n}: the best and worst it reached are right", ex)
    ev(f"{PL}.do_in()"); r0 = pg.inner_text(".trp-live"); shot(pg, f"rv_{n}_entry")
    ev(f"{PL}.seek(5)"); before = pg.inner_text(".trp-live"); lab = ev(f"{PL}.lv.entry.options().axisLabelVisible")
    check("Before your entry" in before and lab is False and r0[:1] in "+\u22120", f"{n}: before the entry the replay gives nothing away", [before, lab, r0])
    ev(f"{PL}.do_out()"); live, real = pg.inner_text(".trp-live"), ev("TREV._v.p.r")
    check(live.startswith("Closed") and f"{abs(real):.2f}R" in live, f"{n}: the replay ends on the real result", [live, real])
    view = f"JSON.stringify({PL}.chart.timeScale().getVisibleLogicalRange())"
    pg.wait_for_timeout(200); v0 = ev(view); ev(f"(() => {{ const P = {PL}, n = P.rows.length; [.2, .7, .4, .9, .3].forEach(q => P.seek(n * q)); }})()"); pg.wait_for_timeout(200)
    check(ev(view) == v0, f"{n}: a fast drag along the replay does not push the picture away", [v0, ev(view)]); ev(f"{PL}.do_out()")
    ev(f"{PL}.do_play()"); v0 = ev(view); pg.wait_for_timeout(1500); k1 = ev(f"{PL}.k"); pg.wait_for_timeout(500)
    check(ev(f"{PL}.k") > k1 and ev(view) == v0, f"{n}: it plays, and the picture stays still while it does", [k1, ev(f"{PL}.k")])
    pg.click("#rvRp [data-rp=play]"); k2 = ev(f"{PL}.k"); pg.wait_for_timeout(400); check(ev(f"{PL}.k") == k2, f"{n}: pause holds it")
    ev(f"{PL}.seek(REPLAYCORE.at({PL}.rows, ({PL}.p.openTime + {PL}.p.closeTime) / 2, {PL}.base))")      # halfway through the trade
    at = ev(f"{PL}.now"); pg.click("#rvRp [data-tf='60']"); pg.wait_for_function(f"{PL}.tf === 60 && {PL}.job && document.querySelector('.trp-wait').hidden", timeout=8000); pg.wait_for_timeout(200)
    check(abs(ev(f"{PL}.now") - at) <= 61000, f"{n}: another candle size keeps the same moment", [at, ev(f"{PL}.now")])

    # ── a short trade is rebuilt from every tick, however many replies that takes ──
    ev("ASKED.length = 0"); pg.click("#rvHd [data-rv=next]"); pg.wait_for_function(READY, timeout=8000); pg.wait_for_timeout(500)
    got = ev(f"[{PL}.base, {PL}.rows.length, {PL}.rows[{PL}.rows.length-1].t - {PL}.rows[0].t, ASKED.filter(a => a[0] === 'ticks').length]")
    check(got[0] == 0 and got[1] == got[2] + 1, f"{n}: seven minutes are rebuilt from ticks with none missing or doubled", got)
    ev("async () => { TREV._v.player.list = [5]; const p = Object.assign({}, TREV._v.p, {key: 'long', openTime: TREV._v.p.openTime - 2200e3}); window.LONG = new TREV.Player(document.createElement('div'), p); await LONG.load(15); }")
    long = ev("[LONG.base, LONG.rows.length, LONG.rows[LONG.rows.length-1].t - LONG.rows[0].t]"); ev("LONG.destroy()")
    check(long[0] == 0 and long[1] > 2000 and long[1] == long[2] + 1, f"{n}: past 2,000 ticks the parts join without a gap", long)
    check("Stop hit" in pg.inner_text("#rv") and pg.query_selector("#rvQ [data-q=why]") is None, f"{n}: a stopped trade is not asked why it was closed")

    # ── the review counts as it goes, saves as you tap ──
    q = "document.querySelector('.rv-prog b').textContent"
    total = int(ev(q).split()[-1]); check(ev(q).startswith("0 of"), f"{n}: nothing answered yet", ev(q))
    for f, v in (("follow", "No"), ("grade", "B"), ("exec", "Poor")):
        pg.click(f"#rvQ [data-f={f}][data-v={v}]")
    pg.click("#rvQ [data-v='Chased it']"); pg.fill("#rvNote", "Wait for the close"); pg.wait_for_timeout(1700)
    check(ev(q) == f"{total} of {total}" and "Finish review" in pg.inner_text("#rvBar"), f"{n}: the count reaches the end", ev(q))
    note = notes_of(pg)["trade:" + second]
    check((note["follow"], note["grade"], note["exec"], note["tags"], note["note"]) == ("No", "B", "Poor", ["Chased it"], "Wait for the close"), f"{n}: every answer is on the server", note)
    pg.click("#rvQ [data-v='Nothing stood out']"); check(ev("TREV._v.p.tags.join()") == "Nothing stood out", f"{n}: 'nothing stood out' clears the others")
    check(pg.query_selector("#rvQ [data-q=feel]") is None, f"{n}: feelings are not asked about until they are switched on")
    shot(pg, f"rv_{n}_answers")
    pg.click("#rvBar [data-rv=finish]"); pg.wait_for_selector("#rvDone")
    check("1 more trade" in pg.inner_text("#rvDone"), f"{n}: finishing points to the trade still waiting", pg.inner_text("#rvDone"))
    pg.click("#rvDone [data-rv=nexttodo]"); pg.wait_for_function(READY, timeout=8000)
    check("1 of 2" in pg.inner_text("#rvHd") and pg.query_selector("#rvQ [data-q=why]") is not None, f"{n}: and opens it")
    pg.click("#rvQ [data-f=follow][data-v=Yes]"); pg.wait_for_timeout(200); pg.click("#rvBar [data-rv=finish]"); pg.wait_for_selector("#rvDone")
    txt = pg.inner_text("#rvDone"); ok = ev("[...document.querySelectorAll('#rvDone li')].map(l => [l.querySelector('b').textContent, l.className])")
    check(ok == [["Prepared", ""], ["Protected", ""], ["Traded your plan", ""], ["Journaled", "ok"], ["Reviewed", "ok"]] and "1 of 2 followed the plan" in txt and "Set limits" in txt, f"{n}: the day's process is ticked only where it is true", [ok, txt])
    shot(pg, f"rv_{n}_done")
    pg.click("#rvDone [data-rv=endday]"); pg.wait_for_timeout(500)
    check(ev("!!TDAY.view().ended") and ev("document.getElementById('rv').hidden"), f"{n}: the day can be closed from there")
    check(ev("document.documentElement.scrollWidth <= innerWidth"), f"{n}: no sideways scroll")
    ev("TDAY.close()")

    # ── feelings: only when asked for, hiding the money, and no prices at all ──
    ev("TDAY.open('today')"); pg.click("[data-dxc=feel]"); pg.wait_for_timeout(500); ev("TDAY.close()")
    ev("k => TDAY.review(k)", first); pg.wait_for_function(READY, timeout=8000); pg.click("#rvQ [data-f=feelIn][data-v=Calm]"); pg.wait_for_timeout(1300)
    check(notes_of(pg)["trade:" + first].get("feelIn") == "Calm", f"{n}: switched on, a feeling is kept")
    pg.click("#rvHd [data-rv=hide]"); check(ev("getComputedStyle(document.querySelector('.rv-money')).display") == "none" and pg.is_visible(".rv-r"), f"{n}: the money can be hidden, the R stays")
    pg.click("#rvHd [data-rv=hide]"); ev("TREV.close()")
    ev("void (FEEDX.request = async () => { throw new Error('offline'); })"); ev("t => { S.trades.push(Object.assign({}, S.trades[0], {id: 903, openTime: S.trades[0].openTime - 9e5})); return JV3.dayLoad(true); }")
    ev("k => TDAY.review(k)", first.replace("901", "903")); pg.wait_for_selector(".trp-wait.none", timeout=8000)
    check("Try again" in pg.inner_text(".trp-wait.none") and pg.is_visible("#rvQ"), f"{n}: without prices the review still works and says why")
    ev(MARKET); pg.click(".trp-wait.none [data-rp=again]"); pg.wait_for_function(READY, timeout=8000); check(True, f"{n}: and tries again when asked")
    pg.keyboard.press("Escape"); pg.wait_for_timeout(200)

    # ── the plan beside the chart ──
    ev("TDAY.open('playbook')"); pg.click("[data-dx=new]"); pg.fill("#dxpName", "Range retest"); pg.fill("#dxpRules", "Bias agrees\nTarget at least 2R"); pg.fill("#dxpProc", "Mark the 4H direction\nWait for the 15min zone"); pg.fill("#dxpMan", "Leave the stop alone until 1R")
    pg.click("[data-dx=pbsave]"); pg.wait_for_function("document.querySelector('.dx-tag.ok')", timeout=8000); ev("TDAY.close()"); ev("S.trades = []; TR.positions = []")
    ev("openMobilePanel('plan')" if phone else "setRTab('plan', null)"); ev("TK.slOn = false; TK.tpOn = false; JPRO.clearTicketSelection(); TDAY.paint()"); pg.wait_for_timeout(200)
    score = lambda: pg.inner_text(".dxp-ring b").replace("\n", "")
    check(score() == "0/4" and "Mark the 4H direction" in pg.inner_text(".dxp-score"), f"{n}: the plan says what comes first", pg.inner_text(".dxp-score"))
    if not phone:
        pg.click("[data-dx=plantf][data-v='4h']"); pg.wait_for_timeout(400); check(ev("S.tf") == "4h", f"{n}: a step takes the chart to its timeframe", ev("S.tf")); ev("S.tf = '15m'")
    pg.click("[data-dx=planstep][data-v='0']"); pg.click("[data-dx=planstep][data-v='1']"); check(score() == "2/4", f"{n}: ticked steps count", score())
    ticket(pg); ev("TDAY.paint()"); pg.wait_for_timeout(200); check(score() == "3/4", f"{n}: a rule the app can measure ticks itself from the ticket", [score(), pg.inner_text("#planPane")])
    pg.click("[data-dx=planrule] >> nth=0"); pg.wait_for_timeout(150)
    check(score() == "4/4" and "Matches your plan" in pg.inner_text(".dxp-score"), f"{n}: and it says when the setup matches", pg.inner_text(".dxp-score")); shot(pg, f"rv_{n}_plan")
    check("2 of 2 rules" in ev("(OT.render(), JPRO.renderTicketPlaybook(), document.getElementById('otPlaybookBox').textContent)"), f"{n}: the ticket holds the same ticks")
    pg.click("[data-dx=planread]"); pg.wait_for_timeout(300)
    check("Plan read" in pg.inner_text("#planPane") and "playbook" in ev("Object.keys(TDAY._state().DAYS.get('me|' + TDAY.view().date).done || {})"), f"{n}: reading it is confirmed and ticks the morning step")

    # ── the workspace speaks, one message at a time, and can be told not to ──
    if phone: ev("closeMobilePanel()")
    ev("localStorage.removeItem('protrader.day.told.v1')"); ev("OT.submit()"); pg.wait_for_function("TR.positions.length === 1", timeout=8000); pg.wait_for_selector("#dxSay", timeout=8000)
    say = pg.inner_text("#dxSay"); check("You bought EUR/USD" in say and "at risk" in say and "Leave the stop alone until 1R" in say, f"{n}: a filled order says what is at risk and what the plan asks now", say); shot(pg, f"rv_{n}_say")
    ev("openMobilePanel('plan')" if phone else "TDAY.paint()"); pg.wait_for_timeout(300)
    check("2 of 2 rules were met" in pg.inner_text(".dxp-score") or "Every rule was met" in pg.inner_text(".dxp-score"), f"{n}: in the trade, the plan turns to managing it", pg.inner_text(".dxp-score"))
    check(ev("[...document.querySelectorAll('.dxp-part')].map(d => d.open).join()") == "false,false,true", f"{n}: and opens at what to do once in", ev("[...document.querySelectorAll('.dxp-part')].map(d => d.open).join()"))
    ev("OT.closePosition(TR.positions[0].id, null, 'Manual')"); pg.wait_for_selector("#dxAsk", timeout=6000)
    check(pg.query_selector("#dxSay") is None and "Breakdown" in pg.inner_text("#dxAsk"), f"{n}: the close card takes its place, never two at once")
    pg.click("#dxAsk [data-dx=asklater]"); ev("TDAY.open('today')"); pg.click("[data-dxc=talk]"); pg.wait_for_timeout(500); ev("TDAY.close(); localStorage.removeItem('protrader.day.told.v1')")
    ticket(pg); ev("OT.submit()"); pg.wait_for_function("TR.positions.length === 1", timeout=8000); pg.wait_for_timeout(4200)
    check(pg.query_selector("#dxSay") is None, f"{n}: switched off, it stays quiet")
    check(not pg.errs, f"{n}: no page errors", pg.errs[:3])
    pg.context.close()


def ctrader(b):
    """A cTrader trade replays on the broker's own candles, and Direct trading is never spoken over."""
    H.TOKEN["next"] = "tok-ada"
    pg = page(b, H.STUDENT, False); ev = pg.evaluate
    ev("openDeposit()"); pg.wait_for_function("!document.getElementById('acctOptCtrader').hidden"); pg.click("#acctOptCtrader .ctr-link"); pg.wait_for_url("**/mobile", timeout=15000)
    pg.wait_for_function("typeof CTR !== 'undefined' && CTR.routing() && CTR.state && window.TDAY && TDAY._state().signed", timeout=20000); pg.wait_for_timeout(1500); ev(H.SETUP); ev(MARKET)
    ev("""async () => { QX.st = {setup: QX.clean({mode:'direct', lots:1, maxLots:2}), ack:true, ackLive:false, on:true, lockDay:null, streakFrom:0}; QX.render(); await QX.trade('buy'); }""")
    pg.wait_for_function("CTR.state && CTR.state.positions.length === 1", timeout=20000); pg.wait_for_timeout(4500)
    check(pg.query_selector("#dxSay") is None, "cTrader: nothing speaks over a Direct trade")
    pid = int(ev("CTR.state.positions[0].id")); now = int(time.time())
    sid = next(k for k, v in __import__("tests.ctrader_fake_broker", fromlist=["SYMBOLS"]).SYMBOLS.items() if v[0] == "EURUSD")
    H.broker.bars[sid] = {now // 60 - i: (1.0850, 1.0853, 1.0849, 1.0851) for i in range(400)}
    H.broker.call(lambda: H.broker.accounts[1001]["positions"][pid].update(sl=H.D("1.08310"))); H.broker.hit_stop(1001, pid)
    ev("CTR.refresh(true)"); pg.wait_for_function("CTR.state.positions.length === 0", timeout=20000); pg.wait_for_timeout(6000)
    check(pg.query_selector("#dxAsk") is None, "cTrader: and its close waits in Review, no card")
    ev("QX.setOn(false); localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1}))"); sent = len(H.broker.new_orders)
    ev("id => TDAY.review('ctrader:1001|' + id)", str(pid)); pg.wait_for_selector("#rv:not([hidden])", timeout=10000); pg.wait_for_function(READY, timeout=12000); pg.wait_for_timeout(400)
    check("broker" in pg.inner_text(".trp-src") and ev(f"{PL}.rows.every(r => r.h === 1.0853 && r.l === 1.0849)"), "cTrader: the replay uses the broker's own candles when Deriv's price is elsewhere", pg.inner_text(".trp-src"))
    check("Commission" in pg.inner_text("#rvDet") and "cTrader" in pg.inner_text("#rvHd"), "cTrader: the costs are broken down", pg.inner_text("#rvDet"))
    check(len(H.broker.new_orders) == sent, "cTrader: looking back sends nothing to the broker")
    shot(pg, "rv_ctrader"); check(not pg.errs, "cTrader: no page errors", pg.errs[:3])
    pg.context.close()


def main():
    threading.Thread(target=uvicorn.Server(uvicorn.Config(H.app, host="127.0.0.1", port=H.PORT, log_level="warning")).run, daemon=True).start()
    for _ in range(100):
        try:
            requests.get(H.ORIGIN + "/api/brokers/ctrader/trade/status", timeout=1); break
        except Exception:
            time.sleep(0.1)
    with sync_playwright() as p:
        b = p.chromium.launch()
        review(b, False)
        review(b, True)
        ctrader(b)
        b.close()
    print("\nall trade review browser checks passed" if not fails else f"\n{len(fails)} FAILED: {fails}")
    sys.exit(bool(fails))


if __name__ == "__main__":
    main()
