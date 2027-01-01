"""PROTrader opened from an iPad's Home Screen: nothing sits under the clock, every button of the top bar can be reached, and
the page uses the whole screen.   python3 tests/test_ipad_browser.py   (IPAD_SHOTS=dir also saves pictures)

An installed app starts at the very top of the screen, under the clock and the Wi-Fi sign, and iPadOS then reports a page
height that is short by that bar. Reported by Joel on 25 Dec 2026: the header was hidden, the account button and the bell were
off the right edge with Bitcoin on the chart, and a strip at the bottom was empty."""
import os, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
from playwright.sync_api import sync_playwright

from tests.test_responsive_audit_browser import ISOLATE_FEED, _free_port, _isolated_env, _seed_teacher_session

SHOTS, CLOCK, HOME = os.environ.get("IPAD_SHOTS", ""), 32, 20
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
BITCOIN = """(() => { const g = 900, n = 140, t0 = Math.floor(Date.now() / 1000 / g) * g - n * g; let p = 47100;
  const c = Array.from({length: n}, (_, i) => { const o = p, x = o + Math.sin(i / 7) * 160 + Math.cos(i / 3) * 60 + 16; p = x; return {time: t0 + i * g, open: o, close: x, high: Math.max(o, x) + 70, low: Math.min(o, x) - 70, vol: 100}; });
  selectPair('cryBTCUSD'); Object.assign(S, {sym: 'cryBTCUSD', symLabel: 'BTC/USD', dp: 3, tf: '15m', candles: c, wsConnected: true, candleProvenance: {symbol: 'cryBTCUSD', timeframe: '15m', source: 'Deriv', observedAt: Date.now() / 1000, baseTime: c.at(-1).time, needsRefresh: false}});
  putQuote('cryBTCUSD', c.at(-1).close, 20, 'Deriv', true); CH.sig = ''; drawChart(); updateTopbar(); })()"""
STATE = """() => { const box = e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }, seen = e => e.offsetWidth && getComputedStyle(e).visibility !== 'hidden';
  const bar = [...document.querySelectorAll('.topbar button, .topbar .live-price')].filter(seen).map(e => [e.id || e.className, ...box(e)]);
  return {bar, app: box(document.querySelector('.app')), chart: box(document.querySelector('.center')), ids: bar.map(b => b[0]), wide: innerWidth, tablet: document.documentElement.classList.contains('is-tablet-app')}; }"""
UNDER = """top => [...document.querySelectorAll('button,a,input,select,summary,h1,h2,h3,[role=tab]')].filter(e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); if (!r.width || !r.height || r.bottom <= 0 || r.top >= top - 2 || c.visibility === 'hidden' || +c.opacity < .05) return false;
  const h = document.elementFromPoint(Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)), Math.max(1, r.top + Math.min(r.height / 2, 12))); return h && (h === e || e.contains(h) || h.contains(e)); }).map(e => (e.id || e.className) + ' ' + (e.textContent || '').trim().slice(0, 20))"""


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

            def page(w, h, screen=None, clock=0, app=False):
                c = b.new_context(viewport={"width": w, "height": h}, has_touch=app, user_agent=UA if app else None)
                sw, sh = screen or (w, h)
                if app:
                    c.add_init_script(f"for (const [o, k, v] of [[navigator, 'platform', 'MacIntel'], [navigator, 'maxTouchPoints', 5], [navigator, 'standalone', true], [screen, 'width', {min(sw, sh)}], [screen, 'height', {max(sw, sh)}]]) Object.defineProperty(o, k, {{get: () => v}});")
                c.add_init_script("localStorage.setItem('protrader.theme.v1','light')"); c.add_init_script(ISOLATE_FEED)
                c.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}])
                g = c.new_page(); g.on("pageerror", lambda e: errors.append(str(e)[:200]))
                c.new_cdp_session(g).send("Emulation.setSafeAreaInsetsOverride", {"insets": {"top": clock, "bottom": HOME if clock else 0, "left": 0, "right": 0}})
                g.goto(base + "/app", wait_until="domcontentloaded")
                g.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MOB !== 'undefined' && typeof WS !== 'undefined'", timeout=40000)
                g.wait_for_timeout(1500); g.evaluate(BITCOIN); g.wait_for_timeout(700)
                return g

            def slim(g, name):
                s = g.evaluate("""() => { const b = s => document.querySelector(s).getBoundingClientRect(), c = b('.center'), d = b('#dtBar'), w = b('.chart-wrap'), t = b('.bstrip-tabs'), a = b('#wsSummary'), st = getComputedStyle(document.getElementById('dtBar')), cut = e => e.scrollWidth - e.clientWidth;
                  const r = document.createRange(); r.selectNodeContents(document.getElementById('wsDockBtn')); const seen = [...document.querySelectorAll('#wsSummary>*')].filter(e => e.offsetWidth).map(e => e.getBoundingClientRect());
                  return {top: b('.topbar').height - parseFloat(getComputedStyle(document.querySelector('.topbar')).paddingTop), tools: b('.chart-toolbar').height, menu: b('#wsBar').width, button: b('#wsTogWatch').width, draw: [d.left - c.left - 1, w.left - d.right, d.top - w.top, st.borderTopWidth + st.borderRightWidth, st.boxShadow],
                    row: [t.top - a.top, t.height - a.height, t.height], cut: [cut(document.querySelector('.bstrip-tabs')), cut(document.getElementById('wsSummary'))], inside: Math.min(...seen.map(r => r.left)) >= a.left - 1 && Math.max(...seen.map(r => r.right)) <= a.right + 1, end: c.right - 1 - r.getBoundingClientRect().right}; }""")
                assert s["top"] == 48 and s["menu"] == 52 and s["button"] >= 44, (name, s)
                assert s["tools"] <= 39 or s["tools"] >= 60, (name, "the row of timeframes", s)        # one row of 39; two when the boxes either side leave no room
                assert s["draw"] == [0, 0, 0, "0px0px", "none"], (name, "the drawing tools", s["draw"])
                assert s["row"][:2] == [0, 0] and s["row"][2] <= 45, (name, "one row under the chart", s["row"])
                assert max(s["cut"]) <= 1 and s["inside"] and abs(s["end"] - 12) <= 1.5, (name, "cut off under the chart", s)

            def measure(g, name, tall):
                """one gap, 4 pixels, round and between the boxes, with either side panel open or closed; one inner margin, 12 pixels; the
                drawing tools flat against the chart; one row under it, with nothing cut (Jan 2027: the chart gets the room)"""
                if g.evaluate("matchMedia('(max-width:820px)').matches"): return
                was = g.evaluate("({...WS.st})"); g.evaluate("(() => { const px = S.candles.at(-1).close; TR.positions.push({id: 'row', symbol: 'cryBTCUSD', label: 'BTC/USD', side: 'buy', vol: 1, volume: 1, entry: px + 2345.67, sl: null, tp: null, openedAt: Date.now(), margin: 1}); OT.render(); WS.summary(); })()")     # an open trade: the longest the row gets
                for left, right in ((False, True), (True, True), (True, False), (False, False)):
                    g.evaluate("([l, r]) => { WS._narrowPrefer = l && !r ? 'watch' : 'analysis'; WS.st.watch = l; WS.st.analysis = r; WS.apply(); }", [left, right]); g.wait_for_timeout(250)
                    boxes = g.evaluate("['#wsBar', '#sidebar', '.center', '#rightPanel'].map(s => document.querySelector(s)).filter(e => e.offsetWidth > 2 && getComputedStyle(e).visibility !== 'hidden').map(e => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.bottom]; })")
                    edges = [0] + [x for l, r, _ in boxes for x in (l, r)] + [g.evaluate("innerWidth")]
                    assert [round(edges[i + 1] - edges[i], 1) for i in range(0, len(edges), 2)] == [4] * (len(boxes) + 1), (name, left, right, edges)
                    assert {round(tall - b, 1) for _, _, b in boxes} == {4}, (name, left, right, boxes, tall)
                    slim(g, (name, left, right))
                starts = g.evaluate("""() => { const c = document.querySelector('.center').getBoundingClientRect().left + 1, w = document.querySelector('.chart-wrap').getBoundingClientRect().left;
                  const x = s => { const r = document.createRange(), e = [...document.querySelectorAll(s)].find(e => e.offsetWidth); r.selectNodeContents(e); return r.getBoundingClientRect().left; };
                  return {pill: document.querySelector('.chart-toolbar .tf-btn').getBoundingClientRect().left - c, name: x('.ohlc-bar') - w, tab: x('.bstrip-tabs .bstab') - c}; }""")
                assert all(abs(v - 12) <= 1 for v in starts.values()), (name, starts)
                g.evaluate("s => { TR.positions = TR.positions.filter(p => p.id !== 'row'); OT.render(); WS.summary(); Object.assign(WS.st, s); WS.apply(); }", was); g.wait_for_timeout(200)

            def check(g, name, clock, tall):
                s = g.evaluate(STATE)
                assert {"acctChip", "acctBtn", "notifyBtn", "voiceBtn", "symChip"} <= set(s["ids"]), (name, s["ids"])
                for i, left, top, right, bottom in s["bar"]:
                    assert left >= 0 and right <= s["wide"] and top >= clock, (name, i, left, top, right, "cut off or under the clock")
                assert s["app"][3] == tall, (name, "the page ends at", s["app"][3], "of", tall)
                assert tall - 24 <= s["chart"][3] <= tall, (name, s["chart"])
                measure(g, name, tall)
                assert g.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
                return s

            # Home Screen: the page is told a height that is short by the clock bar, and still fills the screen
            for w, tall in ((1376, 1032), (1366, 1024), (1180, 820), (1133, 744), (1024, 1366), (834, 1194)):
                g = page(w, tall - CLOCK, (w, tall), CLOCK, app=True); s = check(g, f"ipad {w}x{tall}", CLOCK, tall); assert s["tablet"]
                if SHOTS:
                    g.set_viewport_size({"width": w, "height": tall}); g.wait_for_timeout(500); g.screenshot(path=f"{SHOTS}/ipad_{w}.png")
                g.context.close()
            # the page is told its full height, but the style sheet's own measure (100dvh) is still short: as in Joel's second picture
            g = page(1376, 1000, (1376, 1032), CLOCK, app=True); g.evaluate("Object.defineProperty(window, 'innerHeight', {get: () => 1032, configurable: true}); window.dispatchEvent(new Event('resize'))"); g.wait_for_timeout(600)
            assert g.evaluate("Math.round(document.querySelector('.app').getBoundingClientRect().bottom)") == 1032; g.context.close()
            # a stop far below the view: its label stays above the time scale, and Auto sits in the corner between the two scales
            g = page(1376, 1000, (1376, 1032), CLOCK, app=True)
            g.evaluate("""(() => { const px = S.candles.at(-1).close; TR.positions.push({id: 't1', symbol: 'cryBTCUSD', label: 'BTC/USD', side: 'buy', vol: 0.06, volume: 0.06, entry: px - 1700, sl: px - 9000, tp: px + 9000, openedAt: Date.now(), margin: 1}); OT.render();
              CH.chart.priceScale('right').applyOptions({autoScale: false}); CH.syncScaleUi(); })()"""); g.wait_for_timeout(900)
            r = g.evaluate("""() => { const w = document.querySelector('.chart-wrap').getBoundingClientRect(), t = CH.chart.timeScale().height(), a = document.getElementById('chAuto').getBoundingClientRect(), ax = CH.chart.priceScale('right').width();
              return {low: Math.max(...[...document.querySelectorAll('.ws-trade-label')].filter(e => !e.hidden).map(e => e.getBoundingClientRect().bottom)) - (w.bottom - t), n: document.querySelectorAll('.ws-trade-label').length, auto: [a.top - (w.bottom - t), a.left - (w.right - ax), a.right - w.right]}; }""")
            assert r["n"] == 3 and r["low"] <= 0, ("a trade label lies over the times", r); assert all(abs(v) <= 1 for v in r["auto"]), ("Auto is not in its corner", r); g.context.close()
            # turned round, and beside another app: there the height the page is told is the right one
            g = page(1366, 992, (1366, 1024), CLOCK, app=True); g.set_viewport_size({"width": 1024, "height": 1334}); g.wait_for_timeout(900); check(g, "turned", CLOCK, 1366)
            g.set_viewport_size({"width": 900, "height": 700}); g.wait_for_timeout(900); check(g, "a window", CLOCK, 700); g.context.close()
            # the panels and full pages
            for name, js in (("news", "document.getElementById('evxWsBtn').click()"), ("day", "document.getElementById('dxWsBtn').click()"), ("portfolio", "WS.go('portfolio')"), ("learn", "WS.go('learn')"), ("account", "ACCOUNT.open()"), ("bell", "NOTIFY.open()"), ("voice", "VOICE.toggle()"), ("prop", "document.getElementById('wsGoProp').click()"), ("community", "document.getElementById('wsGoCommunity').click()")):
                g = page(1366, 992, (1366, 1024), CLOCK, app=True); g.evaluate(js); g.wait_for_timeout(1200); u = g.evaluate(UNDER, CLOCK); assert not u, (name, "under the clock", u); g.context.close()
            # the round ARIA button never keeps the last lines of the right panel covered
            g = page(1376, 1000, (1376, 1032), CLOCK, app=True); g.evaluate("VOICE.toggle()"); g.wait_for_timeout(600); g.evaluate("VOICE.minimize()"); g.wait_for_timeout(600)
            free = g.evaluate("""() => { [...document.querySelectorAll('.rpanel-tabs .rtab')].find(e => e.textContent.trim() === 'Journal').click(); const b = document.querySelector('.right-panel .rpanel-body'); b.scrollTop = 1e6;
              const last = Math.max(...[...b.querySelectorAll('*')].filter(e => e.offsetHeight && !e.children.length && e.textContent.trim()).map(e => e.getBoundingClientRect().bottom)); return [last, document.querySelector('.vx-orb.vx-bub').getBoundingClientRect().top]; }""")
            assert free[0] <= free[1] + 6, ("the ARIA button covers the last lines", free); g.context.close()
            # a browser window and a laptop: no clock, no gap, and the buttons still fit
            for w, h in ((1280, 800), (1366, 768), (1440, 900), (1540, 900), (1700, 950), (1920, 1080)):
                g = page(w, h); s = check(g, f"laptop {w}", 0, h); assert not s["tablet"] and s["bar"][0][2] < 20, s["bar"][0]; g.context.close()
            assert not errors, errors[:3]
            b.close()
    finally:
        srv.terminate()
    print("all iPad checks passed")


if __name__ == "__main__":
    main()
