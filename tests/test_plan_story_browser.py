"""How the plan plays out, in the real page (static/plan-story.js, plan-story-v1.js).

   python3 tests/test_plan_story_browser.py          (STORY_SHOTS=dir also saves screenshots)

Made-up candles, no price feed, no broker. The card is read back in the three places it lives, played, stepped
through and switched to real examples; the test fails if any order is sent or a ticket is touched."""
import os, sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from playwright.sync_api import sync_playwright
from tests.no_live_feed import no_live_feed
from tests.test_plan_watch_browser import BOOT, serve

SHOTS = os.environ.get("STORY_SHOTS", "")
fails = []


def check(ok, what, detail=""):
    print(("ok  " if ok else "FAIL ") + what + ("" if ok else f": {detail}"))
    if not ok:
        fails.append(what)


CARD = """(() => { const e = document.querySelector('.ps'), s = PSTORY._state(); if (!e || !e.isConnected) return null; const t = q => (e.querySelector(q) || {}).textContent || '';
  return {where: e.parentNode.dataset.pstory, say: t('.ps-say'), tag: t('.ps-tag'), n: t('.ps-checks b'), on: [...e.querySelectorAll('.ps-checks .on')].map(x => x.textContent.slice(1)), odds: t('.ps-odds'), nth: t('.ps-nth'), play: t('.ps-ctl .pri'),
    steps: s.sc ? s.sc.beats.map(b => b.text) : [], parts: s.sc ? s.sc.beats.map(b => b.part) : [], beat: s.beat, running: s.on, bad: s.bad || '', cards: document.querySelectorAll('.ps').length, labels: (s.tags || []).map(x => x.txt), wide: e.scrollWidth - e.clientWidth, h: e.querySelector('canvas').height}; })()"""
INK = """(() => { const c = document.querySelector('.ps canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set(); for (let i = 0; i < d.length; i += 400) s.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return s.size; })()"""
# a longer history, so the plan has completed twice before: once on to the target, once to the stop
HISTORY = """(() => { const hi = x => x + 42, flat = Array.from({length: 30}, (_, i) => 100 + (i % 2)), leg = [102, 104, 106, 108, 110, 108.5, 107, 105, 103, 101.5, 100, 103, 106, 109], up = [112, 115, 118];
  window.LONG = PATH.start.concat(up, [115, 112, 109, 113, 118, 123, 128, 133, 138, 141, 144], flat.map(hi), leg.concat(up, [115, 112, 109, 104, 98, 96, 95]).map(hi),
    flat.map(x => 96 + (x - 100) * .8).map(hi), [98, 100, 102, 104, 106, 104.5, 103, 101, 99, 97.5, 96, 99, 102, 105].map(hi)); })()"""


def run(pg, phone):
    who = "phone" if phone else "desktop"; ev = pg.evaluate
    ev(BOOT); ev(HISTORY); ev("localStorage.setItem('protrader.planstory.v1', new Date().toDateString()); feedPath('frxGBPUSD', PATH.start); feedPath('frxEURUSD', LONG); 0")
    before = ev("JSON.stringify([TK.side, TK.sl, TK.tp, TK.slOn, TK.tpOn])")
    ev("TDAY.open('today', 'prepare')"); pg.wait_for_timeout(1800); pg.evaluate("document.querySelector('.ps').scrollIntoView({block: 'center'})"); pg.wait_for_timeout(200)
    c = ev(CARD)
    check(c and c["where"] == "today" and "would look like on EUR/USD" in c["say"] and c["tag"] == "Example, not a forecast" and c["n"] == "0/5", f"{who}: the card sits under today's focus and says it is an example", c)
    below = ev("(() => { const f = document.getElementById('dxFocus').getBoundingClientRect(), p = document.querySelector('.ps').getBoundingClientRect(); return p.top > f.bottom; })()"); check(below, f"{who}: right under the place you fill in")
    check(ev(INK) > 6 and c["h"] > 200 and not c["bad"], f"{who}: the picture is drawn", c["bad"])
    check(c["parts"][:2] == ["start", "ask"] and c["parts"][-4:] == ["stop", "target", "enter", "ends"], f"{who}: the story has a beginning, what it waits for, the order and both endings", c["parts"])

    # step by step
    pg.click(".ps [data-ps=next]"); pg.wait_for_timeout(150); a = ev(CARD); check(a["say"].startswith("EUR/USD is at") and a["n"] == "0/5", f"{who}: it starts from the real price", a["say"])
    pg.click(".ps [data-ps=next]"); pg.wait_for_timeout(150); b = ev(CARD); side = "above" if "close above" in b["say"] else "below"; check(f"has to close {side}" in b["say"] and f"Close {side} here" in b["labels"], f"{who}: it names the level that has to break, and draws it", b)
    pg.click(".ps [data-ps=next]"); pg.wait_for_timeout(150); d = ev(CARD); check(d["say"].startswith(f"Break of structure: closed {side}") and "Break" in d["on"] and "Entry zone" not in d["on"], f"{who}: the check ticks when the candle has closed", d)
    pg.click(".ps [data-ps=back]"); pg.wait_for_timeout(150); check(ev(CARD)["on"] == [], f"{who}: stepping back takes the tick off again")
    for _ in range(12):
        if pg.is_disabled(".ps [data-ps=next]"):
            break
        pg.click(".ps [data-ps=next]"); pg.wait_for_timeout(60)
    pg.wait_for_timeout(200); z = ev(CARD); check(z["n"] == "5/5" and "one of two ways" in z["say"] and {"Buy here" if side == "above" else "Sell here", "Stop", "Target"} <= set(z["labels"]), f"{who}: at the end every check is in, with the entry, the stop and the target", z)
    check(any("If exactly this happens, your plan is complete, and you can enter." == t for t in z["steps"]), f"{who}: it says when you can enter")
    check(ev("(TDAY.view().prep.find(p => p.kind === 'playbook') || {}).at > 0"), f"{who}: watching it to the end counts as reading the playbook")
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f"{SHOTS}/{who}.png")

    # it plays by itself, the words wait for the candle, and the page around it can redraw without disturbing it
    pg.click(".ps-ctl [data-ps=play]"); pg.wait_for_timeout(700); r = ev(CARD); check(r["running"] and r["play"] == "Pause" and r["beat"] == 0, f"{who}: play starts from the top", r)
    ev("PSTORY._state().beat = 1; PSTORY.act.next(); 0"); ev("PSTORY.act.back(); PSTORY.play()"); early = False
    for _ in range(60):
        s = ev("(() => { const s = PSTORY._state(), t = document.querySelector('.ps-say').textContent; return [s.on, !!s.moving, t, s.beat]; })()")
        if s[1] and s[2].startswith("Break of structure"):
            early = True
        if s[3] >= 2 and not s[1]:
            break
        pg.wait_for_timeout(120)
    check(not early and s[2].startswith("Break of structure"), f"{who}: the words wait for the candle", s)
    ev("document.getElementById('dx')._h = ''; TDAY.paint()"); pg.wait_for_timeout(200); r = ev(CARD); check(r["cards"] == 1 and r["running"] and r["where"] == "today", f"{who}: a redraw of the page does not stop it", r)
    ev("PSTORY.pause()"); ev("feedPath('frxEURUSD', LONG.concat([110])); 0"); pg.wait_for_timeout(1800); check(ev(CARD)["beat"] >= 2, f"{who}: a new candle never restarts a story someone is in")

    # what really happened
    pg.click(".ps [data-ps=past]"); pg.wait_for_timeout(400); p = ev(CARD); check(p["tag"].startswith("Real, ") and "1 reached 2.5R first, 2 hit the stop first." in p["odds"], f"{who}: real examples come with the plan's own record", p)
    check("hit the stop" in p["nth"] and p["steps"][-1].startswith("This one hit the stop"), f"{who}: a loss is shown as a loss", p["nth"])
    pg.click(".ps [data-ps=older]"); pg.wait_for_timeout(200); pg.click(".ps [data-ps=older]"); pg.wait_for_timeout(300); o = ev(CARD); check("reached the target" in o["nth"] and o["steps"][-1].startswith("This one reached the target"), f"{who}: and a win as a win", o["nth"])
    pg.click(".ps .ps-mk button >> nth=1"); pg.wait_for_timeout(400); g = ev(CARD); check("GBP/USD" in g["say"] and "no real example here yet" in g["say"], f"{who}: a market where it never completed says so", g["say"])

    # the other two places, one card
    ev("TDAY.open('playbook')"); pg.wait_for_timeout(1800); q = ev(CARD); check(q and q["where"] == "playbook" and q["cards"] == 1, f"{who}: the same card is in the Playbook tab", q)
    ev("TDAY.close()"); ev("openMobilePanel('plan')" if phone else "setRTab('plan', null)"); pg.wait_for_timeout(500); pg.click("#planPane [data-part^=story] summary >> nth=0"); pg.wait_for_timeout(1900); q = ev(CARD); check(q and q["where"] == "plan" and q["cards"] == 1 and q["wide"] <= 0, f"{who}: and beside the chart in the Plan tab", q)
    check(ev("JSON.stringify([TK.side, TK.sl, TK.tp, TK.slOn, TK.tpOn])") == before and ev("PWSENT") == 0, f"{who}: the ticket was never touched and no order was sent")
    check(ev("document.documentElement.scrollWidth - innerWidth") <= 0 and not ev(CARD)["bad"], f"{who}: nothing runs off the side")

    # first look of the day plays by itself, once; a trader who asked for less motion is never auto-played
    ev("localStorage.removeItem('protrader.planstory.v1'); PSTORY.act.today(); PSTORY._state().seen = false; TDAY.open('today', 'prepare')"); pg.wait_for_timeout(300); ev("document.querySelector('.ps') && document.querySelector('.ps').scrollIntoView({block: 'center'})"); pg.wait_for_timeout(3300); check(ev(CARD)["running"], f"{who}: the first look of the day plays by itself", ev(CARD))
    pg.emulate_media(reduced_motion="reduce"); ev("PSTORY.pause(); localStorage.removeItem('protrader.planstory.v1'); PSTORY.act.today(); PSTORY._state().seen = false; 0"); pg.wait_for_timeout(1900); check(not ev(CARD)["running"], f"{who}: but not when the device asks for less motion"); pg.emulate_media(reduced_motion="no-preference")
    check(not pg.errs, f"{who}: no page errors", pg.errs[:3])


def main():
    httpd = serve()
    with sync_playwright() as p:
        b = p.chromium.launch()
        for phone in (False, True):
            ctx = b.new_context(viewport={"width": 390, "height": 844} if phone else {"width": 1440, "height": 900}, is_mobile=phone, has_touch=phone, locale="en-NG", timezone_id="Africa/Lagos")
            no_live_feed(ctx); ctx.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
            pg = ctx.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e) + " @ " + (e.stack or "")[:300]))
            pg.goto(f"http://127.0.0.1:{httpd.server_address[1]}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("window.TDAY && TDAY._state().ready && window.PSTORY && typeof CH !== 'undefined' && CH.ready", timeout=30000); pg.wait_for_timeout(1200)
            run(pg, phone); ctx.close()
        b.close()
    httpd.shutdown()
    print("FAILED: " + ", ".join(fails) if fails else "all good"); sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
