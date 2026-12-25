"""On a phone the trade panel, pulled up, leaves the stop in view, on its own line, and it can be moved.
   python3 tests/test_stop_in_view_browser.py

Found on 25 Dec 2026: the panel lay over the lower half of the chart, stop included, and every label sat 26 pixels above its line."""
import os, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
from playwright.sync_api import sync_playwright

from tests.test_ipad_browser import BITCOIN
from tests.test_responsive_audit_browser import ISOLATE_FEED, _free_port, _isolated_env, _seed_teacher_session

TRADE = """(() => { const c = S.candles.at(-1).close; TR.positions = [{id: 't1', symbol: 'cryBTCUSD', label: 'BTC/USD', side: 'buy', vol: 0.06, volume: 0.06, entry: c - 300, sl: c - 1500, tp: c + 900, openedAt: Date.now(), margin: 1}]; AUTOP.pick('off'); OT.render(); LEVELS.schedule(); })()"""
STATE = """() => { const box = e => { const r = e.getBoundingClientRect(); return [r.top, r.bottom]; }, plot = box(document.getElementById('lwChart')), g = LEVELS.groups()[0], line = {entry: g.entry, sl: LEVELS.eff(g, 'sl'), tp: LEVELS.eff(g, 'tp')};
  return {dock: box(document.getElementById('tradeDock'))[0], plot, times: plot[1] - CH.chart.timeScale().height(), price: plot[0] + CH.toY(S.candles.at(-1).close),
    labels: Object.fromEntries([...document.querySelectorAll('.ws-trade-label')].filter(e => !e.hidden).map(e => { const k = e.dataset.key.split(':').pop(), [t, b] = box(e); return [k, {top: t, bottom: b, off: (t + b) / 2 - plot[0] - CH.toY(line[k]), out: e.classList.contains('is-offscreen'), below: e.classList.contains('is-below')}]; }))}; }"""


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
            for w, h, theme in ((402, 874, "light"), (390, 844, "dark"), (375, 667, "forest"), (430, 932, "light")):
                c = b.new_context(viewport={"width": w, "height": h}, is_mobile=True, has_touch=True); c.add_init_script(f"localStorage.setItem('protrader.theme.v1','{theme}')"); c.add_init_script(ISOLATE_FEED)
                c.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}]); g = c.new_page(); g.on("pageerror", lambda e: errors.append(str(e)[:200]))
                g.goto(base + "/app", wait_until="domcontentloaded"); g.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MOB !== 'undefined' && typeof LEVELS !== 'undefined'", timeout=40000)
                g.wait_for_timeout(2500); g.add_style_tag(content=".dx-pop{display:none!important}"); g.evaluate(BITCOIN); g.wait_for_timeout(500); g.evaluate(TRADE); g.wait_for_timeout(900)
                name = f"{w}x{h} {theme}"

                def look(what):
                    s = g.evaluate(STATE); assert s["plot"][1] <= s["dock"] + 1, (name, what, "the panel covers the chart", s)
                    for k, l in s["labels"].items():
                        assert l["top"] >= s["plot"][0] and l["bottom"] <= s["times"], (name, what, k, "is not in view", s)
                        assert l["out"] or abs(l["off"]) <= 34, (name, what, k, "is off its line", s)          # labels that would touch are moved apart by up to one label
                    assert s["plot"][0] <= s["price"] <= s["times"], (name, what, "the price is out of view", s)
                    return s

                s = look("panel down"); assert abs(s["labels"]["sl"]["off"]) <= 1, (name, "the stop's label sits on the stop's line", s)
                full = s["plot"][1]
                g.evaluate("MOB.sheet.open(); MOB.sheet.tab('positions')"); g.wait_for_timeout(900); s = look("panel up"); assert s["plot"][1] < full
                # the stop can be moved with the panel still up
                l = s["labels"]["sl"]; y, was = (l["top"] + l["bottom"]) / 2, g.evaluate("TR.positions[0].sl"); g.mouse.move(w - 150, y); g.mouse.down(); g.mouse.move(w - 150, y - 14, steps=5); g.mouse.up(); g.wait_for_timeout(700)
                assert g.evaluate("LEVELS.draft ? LEVELS.draft.sl.price : TR.positions[0].sl") > was, (name, "the stop did not move"); g.evaluate("LEVELS.draft && LEVELS.discard(true)")
                # far away: at the edge, marked, still in view. Many trades: the list scrolls, the chart keeps its room
                g.evaluate("TR.positions[0].sl -= 9000; for (let i = 2; i < 8; i++) TR.positions.push({...TR.positions[0], id: 't' + i, symbol: 'cryETHUSD', label: 'ETH/USD'}); OT.render(); LEVELS.schedule()"); g.wait_for_timeout(900)
                s = look("a far stop and many trades"); assert s["labels"]["sl"]["out"] and s["labels"]["sl"]["below"], (name, s)
                g.evaluate("MOB.sheet.close()"); g.wait_for_timeout(900); assert abs(look("panel down again")["plot"][1] - full) <= 1, name
                print("ok ", name); c.close()
            b.close(); assert not errors, errors
        print("all stop-in-view checks passed")
    finally:
        srv.terminate()


if __name__ == "__main__":
    main()
