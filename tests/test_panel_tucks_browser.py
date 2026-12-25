"""On a phone the panel under the chart tucks away under the bottom bar, leaving its dash and the Open / P&L row, and comes back by a tap or a drag.
   python3 tests/test_panel_tucks_browser.py

Asked for by Joel on 25 Dec 2026: it could only be opened further, never put away, so it always took room from the chart."""
import os, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
from playwright.sync_api import sync_playwright

from tests.test_ipad_browser import BITCOIN
from tests.test_responsive_audit_browser import ISOLATE_FEED, _free_port, _isolated_env, _seed_teacher_session
from tests.test_stop_in_view_browser import TRADE

STATE = """() => { const box = e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }, q = s => document.querySelector(s), seen = s => { const e = q(s); return !!e && e.getClientRects().length > 0; };
  return {place: MOB.sheet.place(), dock: box(q('#tradeDock')), row: box(q('#mDockSum')), rowSeen: seen('#mDockSum'), tabs: seen('#tradeDock .bstrip-tabs'), news: seen('#evxSum'), plot: box(q('#lwChart')), nav: box(q('.mobile-nav'))[0], text: q('#mDockSum').textContent,
    edges: [...q('#mDockSum').children].filter(e => e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; })}; }"""


def main():
    tmp, port = tempfile.mkdtemp(), _free_port()
    env = _isolated_env(tmp, port); env["SENTINEL_ENABLED"] = "0"
    srv = subprocess.Popen([sys.executable, "-m", "uvicorn", "dashboard:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "error"], cwd=ROOT, env=env)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(120):
            try:
                urllib.request.urlopen(base + "/api/health", timeout=2); break
            except Exception:
                time.sleep(0.5)
        token = _seed_teacher_session(env["ACCOUNTS_DB"])
        with sync_playwright() as p:
            b = p.chromium.launch(); errors = []
            for w, h, theme in ((402, 874, "light"), (320, 568, "dark"), (375, 812, "forest")):
                c = b.new_context(viewport={"width": w, "height": h}, is_mobile=True, has_touch=True); c.add_init_script(f"localStorage.setItem('protrader.theme.v1','{theme}')"); c.add_init_script(ISOLATE_FEED)
                c.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}]); g = c.new_page(); g.on("pageerror", lambda e: errors.append(str(e)[:200])); name = f"{w}x{h} {theme}"

                def load():
                    g.goto(base + "/app", wait_until="domcontentloaded"); g.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MOB !== 'undefined' && typeof LEVELS !== 'undefined'", timeout=40000)
                    g.wait_for_timeout(2500); g.add_style_tag(content=".dx-pop{display:none!important}"); g.evaluate(BITCOIN); g.wait_for_timeout(500); g.evaluate(TRADE); g.wait_for_timeout(700)

                def look(place, why):
                    g.wait_for_timeout(700); s = g.evaluate(STATE); assert s["place"] == place, (name, why, s)
                    assert s["dock"][1] == s["nav"] and s["rowSeen"], (name, why, "the row that stays", s)
                    assert s["tabs"] == (place != "away"), (name, why, "the tabs", s)
                    assert place in ("up", "full") or s["plot"][1] <= s["dock"][0], (name, why, "the panel covers the chart", s)
                    assert s["edges"][-1][1] <= w and all(a[1] <= z[0] for a, z in zip(s["edges"], s["edges"][1:])), (name, why, "the row's parts touch", s)
                    return s

                touch = c.new_cdp_session(g)
                def drag(dy, x=None, y=None, wait=0):
                    s = g.evaluate(STATE); x = x or w // 2; y = y or s["dock"][0] + 8
                    touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
                    for i in range(1, 9):
                        touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y + dy * i / 8}]}); g.wait_for_timeout(16)
                    if wait: g.wait_for_timeout(wait)
                    mid = g.evaluate(STATE); touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []}); return s, mid
                tap = lambda: g.touchscreen.tap(w // 2, g.evaluate(STATE)["dock"][0] + 8)

                load(); away = look("away", "first open"); assert "Open 1" in away["text"] and "P&L" in away["text"] and away["dock"][1] - away["dock"][0] <= 62, (name, away)
                tap(); up = look("up", "a tap opens it"); assert up["plot"][1] < away["plot"][1], (name, up)
                tap(); assert look("away", "a tap puts it back")["plot"][1] == away["plot"][1], name

                # it follows the finger, and the chart ends where it begins, all the way
                was, mid = drag(-70, wait=250); assert 45 <= was["dock"][0] - mid["dock"][0] <= 70 and abs(mid["plot"][1] - mid["dock"][0]) <= 1, (name, was, mid)
                part = look("rest", "pulled part way"); assert away["plot"][1] > part["plot"][1], (name, part)
                g.evaluate("MOB.sheet.open()"); look("up", "opened by the app"); g.evaluate("MOB.sheet.close()"); look("rest", "and closed by it")
                load(); look("rest", "remembered after a reload")
                drag(60, wait=250); look("away", "pushed down"); drag(3); look("up", "a touch that hardly moves is a tap"); tap(); look("away", "back")

                # the row drags it too, and a drag that starts on a button does not press it
                g.evaluate("window.__j = 0; window.__l = []; JV3.open = () => { window.__j++; }; ['pointerdown', 'pointerup', 'pointercancel', 'click'].forEach(t => addEventListener(t, e => __l.push([t, Math.round(e.timeStamp), e.target.id || e.target.className, Math.round(e.clientY), MOB._dragged]), true))"); s = g.evaluate(STATE); x, y = w - 40, sum(s["row"]) // 2
                drag(-70, x=x, y=y, wait=250); look("rest", "dragged by the row"); assert g.evaluate("__j") == 0, (name, "the drag pressed Journal", g.evaluate("__l"))
                s = g.evaluate(STATE); g.touchscreen.tap(x, sum(s["row"]) // 2); g.wait_for_timeout(500); assert g.evaluate("__j") == 1, (name, "Journal still opens on a tap"); drag(60, wait=250); look("away", "down again")

                # a long list opens to half the screen, so the chart can still be read, and to the whole list when pulled up once more
                g.evaluate("(() => { for (let i = 2; i < 9; i++) TR.positions.push({...TR.positions[0], id: 't' + i, symbol: 'cryETHUSD', label: 'ETH/USD'}); OT.render(); MOB.sheet.tab('scanner'); document.getElementById('scannerPane').innerHTML = '<div style=\"height:900px\">a long list</div>'; })()")
                tap(); s = look("up", "a long list opens to half"); assert s["dock"][0] >= min(h * 0.49, s["dock"][1] - 301) and s["plot"][1] - s["plot"][0] >= 150, (name, s)
                assert g.evaluate("(() => { const b = document.querySelector('#tradeDock .bstrip-body'); b.scrollTop = 9999; return b.scrollTop > 300 && b.getBoundingClientRect().bottom <= document.querySelector('.mobile-nav').getBoundingClientRect().top + 1; })()"), (name, "the list scrolls to its end above the bar")
                half = s["dock"][0]; drag(-60, wait=250); f = look("full", "pulled up once more"); assert f["dock"][0] < half - 24 and f["dock"][0] >= g.evaluate("Math.floor(document.querySelector('.topbar').getBoundingClientRect().bottom)"), (name, "stays under the top bar", f)
                drag(60, wait=250); assert look("up", "and back to half")["dock"][0] == half, name
                g.evaluate("MOB.journal()"); look("full", "the Journal opens as the whole list") if g.evaluate("MOB.sheet.heights().full > MOB.sheet.heights().up + 24") else None; g.evaluate("MOB.sheet.close(); MOB.sheet.tab('insights')"); look("away", "closed")

                # a news caution is not hidden with the panel
                assert not g.evaluate(STATE)["news"], (name, "no caution, no light"); g.evaluate("(() => { const n = document.getElementById('evxSum'); n.hidden = false; n.className = 'evx-sum evx-bstab win'; })()"); assert look("away", "news caution")["news"], name
                print("ok ", name); c.close()
            # turned on its side the row still shows, and a computer keeps its own panel
            c = b.new_context(viewport={"width": 1280, "height": 800}); c.add_init_script(ISOLATE_FEED); c.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}]); g = c.new_page(); g.on("pageerror", lambda e: errors.append(str(e)[:200]))
            g.goto(base + "/app", wait_until="domcontentloaded"); g.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof WS !== 'undefined'", timeout=40000); g.wait_for_timeout(1500); g.evaluate("WS.st.dock || WS.toggle('dock')"); g.wait_for_timeout(500)
            assert g.evaluate("document.querySelector('#tradeDock .bstrip-tabs').getClientRects().length && document.querySelector('#tradeDock .bstrip-body').getBoundingClientRect().height > 60"), "a computer's trade panel is unchanged"; print("ok  computer"); c.close()
            b.close(); assert not errors, errors
        print("all tuck-away checks passed")
    finally:
        srv.terminate()


if __name__ == "__main__":
    main()
