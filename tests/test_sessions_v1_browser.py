"""Market sessions clock (static/sessions-v1.js) inside the real app: on a computer the top bar's
Session cell becomes four city tags (Sydney, Tokyo, London, New York) that light up while each
is open, and a click opens the 24-hour panel in the trader's own time. Daylight saving follows
each city's clock, the forex weekend shows closed, and a phone keeps its own top bar.

Run: python3 tests/test_sessions_v1_browser.py"""
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import test_mobile_forest_browser as T  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

fails = []


def check(cond, what, got=None):
    print(("ok   " if cond else "FAIL ") + what + ("" if cond or got is None else f"  (got {got!r})"))
    if not cond:
        fails.append(what)


def ms(iso):
    return int(datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp() * 1000)


def at(pg, iso, utc=False):
    pg.evaluate(f"SESSIONS.now = () => {ms(iso)}; SESSIONS.useUtc = {'true' if utc else 'false'}; SESSIONS.render()")
    return pg.evaluate("""(() => {
      const on = [...document.querySelectorAll('.ssn-cell .ssn-tag.on')].map(e => e.textContent.trim());
      const pop = document.querySelector('.ssn-pop');
      const lanes = [...document.querySelectorAll('.ssn-pop .ssn-lane:not(.ssn-ovl)')].map(l => ({
        city: l.querySelector('.ssn-city b').childNodes[1].textContent.trim(),
        hours: l.querySelector('.ssn-city span').textContent, open: l.classList.contains('on'),
        mine: l.classList.contains('mine'), status: l.querySelector('.ssn-st').textContent }));
      return { on, open: !pop.hidden, head: pop.hidden ? '' : pop.querySelector('.ssn-hero').innerText, lanes,
               note: pop.hidden ? '' : pop.querySelector('.ssn-note').innerText };
    })()""")


def main():
    httpd = T.serve(); port = httpd.server_address[1]
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, vp, mob in (("desktop", {"width": 1440, "height": 900}, False), ("phone", {"width": 390, "height": 844}, True)):
            ctx = b.new_context(viewport=vp, is_mobile=mob, has_touch=mob, timezone_id="Africa/Lagos", locale="en-GB")
            pg = ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.route("**/api/**", lambda r: r.fulfill(status=404, body="{}"))
            pg.clock.install(time="2026-12-14T13:20:00Z")   # Monday 14:20 in Lagos
            pg.add_init_script(T.ISOLATE_FEED)
            pg.goto(f"http://127.0.0.1:{port}/protrader_mobile.html", wait_until="domcontentloaded")
            pg.wait_for_function("typeof OT !== 'undefined' && window.SESSIONS && typeof selectPair === 'function'", timeout=30000)
            pg.evaluate("selectPair('frxEURUSD')"); pg.wait_for_timeout(200)
            vis = pg.evaluate("""(() => { const v = e => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
              return { cell: v(document.querySelector('.ssn-cell')), old: v(document.getElementById('topSession')?.closest('.topbar-stat')) }; })()""")
            if mob:
                check(not vis["cell"], "phone: no city tags in the phone top bar (its layout is unchanged)", vis)
                check(not errs, "phone: no page errors", errs)
                ctx.close(); continue
            check(vis == {"cell": True, "old": False}, "desktop: the Session cell is replaced by the city tags", vis)

            s = at(pg, "2026-12-14T13:20:00")
            check(s["on"] == ["LDN", "NY"] and not s["open"], "Mon 14:20 Lagos: London and New York lit, panel closed", s["on"])
            pg.click(".ssn-cell"); s = at(pg, "2026-12-14T13:20:00")
            check(s["open"] and "London + New York overlap" in s["head"] and "3h 40m" in s["head"] and "18:00" in s["head"],
                  "click opens the panel: London + New York overlap ends in 3h 40m at 18:00", s["head"])
            hrs = {l["city"]: l["hours"] for l in s["lanes"]}
            check(hrs == {"Sydney": "21:00–06:00", "Tokyo": "01:00–10:00", "London": "09:00–18:00", "New York": "14:00–23:00"},
                  "December hours in Lagos time", hrs)
            mine = [l["city"] for l in s["lanes"] if l["mine"]]
            check(mine == ["London", "New York"] and "EUR/USD" in s["note"], "EUR/USD marks London and New York as its sessions", (mine, s["note"]))
            st = {l["city"]: l["status"] for l in s["lanes"]}
            check(st["London"] == "OpenCloses in 3h 40m" and st["Sydney"] == "Opens in 6h 40m", "each city counts down to its next open or close", st)

            s = at(pg, "2026-12-14T13:20:00", utc=True)
            hrs = {l["city"]: l["hours"] for l in s["lanes"]}
            check(hrs["London"] == "08:00–17:00" and hrs["New York"] == "13:00–22:00", "the UTC switch shows the same hours in UTC", hrs)

            s = at(pg, "2026-07-15T11:00:00")   # summer: London and New York on daylight time, Sydney on standard time
            hrs = {l["city"]: l["hours"] for l in s["lanes"]}
            check(hrs == {"Sydney": "22:00–07:00", "Tokyo": "01:00–10:00", "London": "08:00–17:00", "New York": "13:00–22:00"},
                  "July hours follow each city's daylight saving", hrs)

            s = at(pg, "2026-12-14T22:07:00")
            check(s["on"] == ["SYD"] and "Sydney session" in s["head"] and "Tokyo opens in 1h 53m" in s["head"] and "6h 53m" in s["head"],
                  "Mon 23:07 Lagos: Sydney alone, Tokyo next, Sydney closes in 6h 53m", s["head"])

            s = at(pg, "2026-12-19T12:00:00")
            check(s["on"] == [] and "Weekend · forex closed" in s["head"] and "Sun 23:00" in s["head"],
                  "Saturday: everything closed, reopens Sunday 23:00 Lagos", s["head"])

            s = at(pg, "2026-12-18T21:30:00")   # Friday 22:30 Lagos: it is already Saturday morning in Sydney
            check(s["on"] == ["NY"], "Friday night: only New York; Sydney's Saturday is not a session", s["on"])
            s = at(pg, "2026-12-18T22:30:00")   # Friday 23:30 Lagos, after the 17:00 New York close
            check(s["on"] == [] and "Weekend" in s["head"], "Friday after 17:00 New York counts as the weekend", s["head"])
            s = at(pg, "2026-12-20T22:30:00")   # Sunday 23:30 Lagos: the week reopens with Sydney's Monday
            check(s["on"] == ["SYD"], "Sunday night: Sydney opens the week", s["on"])

            pg.evaluate("selectPair('R_50')"); s = at(pg, "2026-12-14T13:20:00")
            check("around the clock" in s["note"] and not any(l["mine"] for l in s["lanes"]), "a synthetic index is told sessions do not apply", s["note"])

            pg.keyboard.press("Escape"); s = at(pg, "2026-12-14T13:20:00")
            check(not s["open"], "Escape closes the panel")
            pg.focus(".ssn-cell"); pg.keyboard.press("Enter"); s = at(pg, "2026-12-14T13:20:00")
            check(s["open"], "Enter on the cell opens it from the keyboard")
            box = pg.evaluate("(() => { const r = document.querySelector('.ssn-pop').getBoundingClientRect(); return [r.left, r.right, innerWidth]; })()")
            check(box[0] >= 0 and box[1] <= box[2], "the panel stays inside the window", box)
            pg.mouse.click(300, 700); s = at(pg, "2026-12-14T13:20:00")
            check(not s["open"], "a click elsewhere closes the panel")
            check(not errs, "desktop: no page errors", errs)
            ctx.close()
        b.close()
    httpd.shutdown()
    print("\n" + ("ALL OK" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
