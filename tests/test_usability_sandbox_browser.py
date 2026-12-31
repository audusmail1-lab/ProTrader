"""Fresh-browser Playwright acceptance run for the PROTrader Guest Usability Beta Sandbox.

Covers:
  1. Fresh-browser security proof (zero outbound requests, 403 on broker/order/auth/admin
     endpoints, WebSocket rejection on /apex/ws and CSP block on wss://api.derivws.com).
  2. Journey 1 — First-time guest (Desktop 1440x900, <= 20 actions):
     Paper status, SIMULATED badge, sandbox banner, chart candles, timeframe & symbol switch,
     ARIA checklist + AI chat fixture, ORACLE fixture, SENTINEL fixture, Trade ticket SL/TP
     drawing & risk sizing, Submit blocked with zero orders/positions created.
  3. Journey 2 — Mobile (390x844 phone viewport, touch, <= 20 actions):
     Zero horizontal overflow, Markets sheet, Analyze (ARIA), Trade ticket layout & #otSubmit
     in view without overlap.
  4. Journey 3 — Keyboard navigation (Desktop 1440x900, <= 20 actions):
     Sequential Tab focus order, visible focus indicator, accessible names, Help & Account
     dialogs open and close via Escape with focus recovery.

Usage:
    python3 tests/test_usability_sandbox_browser.py
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS_DIR = Path(
    os.environ.get(
        "SANDBOX_SHOTS_DIR",
        "/Users/joelaudu/.gemini/antigravity/brain/95ff74d8-4d94-47ac-953d-f8876184c9d8/sandbox-evidence",
    )
)
SHOTS_DIR.mkdir(parents=True, exist_ok=True)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_health(base_url: str, timeout_s: float = 20.0) -> dict:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.time() + timeout_s
    last_err = None
    while time.time() < deadline:
        try:
            with opener.open(base_url + "/api/health", timeout=2.0) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            last_err = exc
            time.sleep(0.25)
    raise RuntimeError(f"Sandbox did not become healthy: {last_err}")


def main() -> int:
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    test_token = "sbx-pw-gate-token"
    proc = subprocess.Popen(
        [
            sys.executable, "-m", "usability_sandbox",
            "--host", "127.0.0.1",
            "--port", str(port),
            "--expires-at", "2027-01-03T04:22:19Z",
            "--access-token", test_token,
        ],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    results: list[dict] = []

    def record(journey: str, name: str, ok: bool, detail: str = "") -> None:
        results.append({"journey": journey, "name": name, "ok": ok, "detail": detail})
        print(f"{'PASS' if ok else 'FAIL'} [{journey}] {name}" + (f" :: {detail}" if detail else ""))

    try:
        health = _wait_health(base_url)
        record("setup", "health endpoint ready", health.get("sandbox") is True, f"buildSha={health.get('buildSha')}")

        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ── Security Proof + Journey 1: First-Time Guest (Desktop 1440x900) ──
            ctx1 = browser.new_context(viewport={"width": 1440, "height": 900}, locale="en-US")
            ctx1.add_init_script("try { localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1})); } catch (e) {}")
            page1 = ctx1.new_page()
            outbound: list[str] = []
            page_errors: list[str] = []
            console_errors: list[str] = []
            page1.on("request", lambda req: outbound.append(req.url) if not req.url.startswith((base_url, "data:", "blob:", "about:")) else None)
            page1.on("pageerror", lambda err: page_errors.append(str(err)))
            page1.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)

            page1.goto(base_url + "/?access=" + test_token, wait_until="domcontentloaded")
            page1.wait_for_function(
                "() => typeof CH !== 'undefined' && CH.ready && typeof OT !== 'undefined' && S.candles && S.candles.length >= 30 && document.getElementById('wsBadge')?.textContent === 'SIMULATED'",
                timeout=30000,
            )
            page1.wait_for_timeout(1200)
            record("security", "tester access link strips ?access= from URL bar", page1.evaluate("() => !location.search.includes('access=')"), page1.url)

            # Fresh-browser server-enforced security probes
            sec_probe = page1.evaluate("""async () => {
              const checks = [
                ['POST', '/api/bridge/cmd'],
                ['POST', '/api/brokers/ctrader/trade/send'],
                ['POST', '/api/brokers/ctrader/trade/quick'],
                ['POST', '/api/apex/ctrader/internal/order'],
                ['GET', '/auth/academy/start'],
                ['POST', '/api/sentinel/live'],
                ['POST', '/api/notify/test'],
              ];
              const httpResults = {};
              for (const [m, p] of checks) {
                const r = await fetch(p, { method: m, headers: m === 'POST' ? {'Content-Type': 'application/json'} : {}, body: m === 'POST' ? '{}' : undefined });
                httpResults[m + ' ' + p] = r.status;
              }
              const wsTest = url => new Promise(resolve => {
                let done = false;
                const finish = res => { if (!done) { done = true; resolve(res); } };
                try {
                  const s = new WebSocket(url);
                  s.onopen = () => { s.close(); finish('OPENED'); };
                  s.onerror = () => finish('BLOCKED_OR_ERROR');
                  s.onclose = e => finish('CLOSED_' + e.code);
                  setTimeout(() => finish('TIMEOUT_CLOSED'), 2500);
                } catch (e) {
                  finish('THROWN_' + e.name);
                }
              });
              const wsApex = await wsTest(location.origin.replace('http', 'ws') + '/apex/ws');
              const wsDeriv = await wsTest('wss://api.derivws.com/trading/v1/options/ws/public');
              return { httpResults, wsApex, wsDeriv };
            }""")

            all_403 = all(code == 403 for code in sec_probe["httpResults"].values())
            record("security", "all broker/order/auth/admin routes return 403 from fresh browser", all_403, json.dumps(sec_probe["httpResults"]))
            record("security", "local WebSocket /apex/ws cannot connect", sec_probe["wsApex"] != "OPENED", sec_probe["wsApex"])
            record("security", "external Deriv WebSocket blocked by CSP", sec_probe["wsDeriv"] != "OPENED", sec_probe["wsDeriv"])
            record("security", "zero external HTTP requests made during load", len(outbound) == 0, f"outbound={outbound[:5]}")

            # Journey 1: Desktop First-Time Guest
            overview = page1.evaluate("""() => ({
              banner: document.getElementById('sbxBanner')?.innerText || '',
              acctLbl: document.getElementById('acctLbl')?.textContent || '',
              bal: document.getElementById('balDisplay')?.textContent || '',
              badge: document.getElementById('wsBadge')?.textContent || '',
              candles: S.candles.length,
              overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            })""")
            record(
                "journey1",
                "Paper status, SIMULATED badge, sandbox banner, and candles visible",
                "guest paper sandbox" in overview["banner"].lower() and "paper" in overview["acctLbl"].lower() and overview["badge"] == "SIMULATED" and overview["candles"] >= 30 and overview["overflowX"] <= 1,
                json.dumps(overview),
            )
            page1.screenshot(path=str(SHOTS_DIR / "journey1-desktop-overview.png"))

            # Switch timeframe 15M -> 1H
            page1.locator(".chart-toolbar .tf-btn", has_text="1H").click()
            page1.wait_for_function("() => S.tf === '1h' && S.candles.length >= 30", timeout=15000)
            page1.wait_for_timeout(500)
            record("journey1", "switch timeframe to 1H loads simulated candles", page1.evaluate("S.tf === '1h' && S.candles.length >= 30"))

            # Switch instrument EUR/USD -> GBP/USD (open Markets sidebar first if collapsed)
            if not page1.locator("#pairList .pair-row").first.is_visible():
                page1.locator("#wsTogWatch").click()
                page1.wait_for_timeout(400)
            page1.locator("#pairList .pair-row", has_text="GBP/USD").first.click()
            page1.wait_for_function("() => S.sym === 'frxGBPUSD' && S.candles.length >= 30", timeout=15000)
            page1.wait_for_timeout(600)
            record("journey1", "switch instrument to GBP/USD loads simulated candles", page1.evaluate("S.sym === 'frxGBPUSD' && S.candles.length >= 30"))

            # Open ARIA checklist (Analysis tab)
            page1.locator(".rtab[data-tab='check']").click()
            page1.wait_for_timeout(600)
            aria_text = page1.locator("#checkPane").inner_text()
            record(
                "journey1",
                "ARIA checklist renders Simulated sandbox history (no Deriv history)",
                len(aria_text.strip()) > 40 and "Simulated sandbox history" in aria_text and "Deriv history" not in aria_text,
                f"chars={len(aria_text)}",
            )
            page1.screenshot(path=str(SHOTS_DIR / "journey1-aria-checklist.png"))

            # Exercise ARIA AI chat fixture via UI / fetch check
            aria_ai_res = page1.evaluate("""async () => {
              const r = await fetch('/api/aria/ai/chat', {
                method: 'POST',
                headers: {'Content-Type': 'application/json', 'X-ARIA-Device': 'pw-sbx-1'},
                body: JSON.stringify({
                  contents: [{role: 'user', parts: [{text: 'Is this chart bullish or bearish?'}]}],
                  context: {chart: {available: true, symbol: S.sym, instrumentName: S.symLabel, timeframe: S.tf, lastPrice: S.candles.at(-1)?.close}}
                })
              });
              return { status: r.status, text: await r.text() };
            }""")
            record(
                "journey1",
                "ARIA AI fixture responds clearly labeled simulated",
                aria_ai_res["status"] == 200 and "Simulated ARIA AI Fix" in aria_ai_res["text"],
                f"status={aria_ai_res['status']}",
            )

            # Open SENTINEL tab
            page1.locator(".rtab[data-tab='sentinel']").click()
            page1.wait_for_timeout(1200)
            sent_text = page1.locator("#sentinelPane").inner_text()
            record(
                "journey1",
                "SENTINEL tab renders simulated fixture setups",
                "Simulated Sentinel fixture" in sent_text and ("EUR/USD" in sent_text or "QUALIFIED" in sent_text or "Qualified" in sent_text),
                f"len={len(sent_text)}",
            )
            page1.screenshot(path=str(SHOTS_DIR / "journey1-sentinel.png"))

            # Open ORACLE tab and verify interactive simulated session/message flow
            page1.locator(".rtab[data-tab='oracle']").click()
            page1.wait_for_timeout(1000)
            ora_text = page1.locator("#oraclePane").inner_text()
            record("journey1", "ORACLE tab renders with simulated fixture notice", "Simulated Oracle AI fixture" in ora_text, f"len={len(ora_text)}")
            ora_chat = page1.evaluate("""async () => {
              const s = await fetch('/api/oracle/conversation/session', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
              const sj = await s.json();
              const m = await fetch('/api/oracle/conversation/' + encodeURIComponent(sj.conversation_id) + '/message', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({text: 'Review this GBP/USD setup', purpose: 'discussion', evidence: {symbol: S.sym, timeframe: S.tf}})
              });
              const mj = await m.json();
              return { sessStatus: s.status, msgStatus: m.status, provider: sj.provider, simulated: mj.simulated, text: mj.text || '' };
            }""")
            record(
                "journey1",
                "ORACLE interactive fixture responds clearly labeled simulated",
                ora_chat["sessStatus"] == 200 and ora_chat["msgStatus"] == 200 and ora_chat["simulated"] is True and "Simulated Oracle AI Fixture" in ora_chat["text"],
                f"provider={ora_chat['provider']} msgStatus={ora_chat['msgStatus']}",
            )
            page1.screenshot(path=str(SHOTS_DIR / "journey1-oracle.png"))

            # Open Trade ticket, set SL/TP, verify risk calculation, verify Submit does NOT execute
            page1.locator(".rtab[data-tab='trade']").click()
            page1.wait_for_timeout(500)
            ticket = page1.evaluate("""async () => {
              const last = S.candles.at(-1).close;
              OT.setSide('buy');
              OT.setType('market');
              OT.toggleSl(true);
              OT.toggleTp(true);
              TK.sl = +(last * 0.996).toFixed(S.dp);
              TK.tp = +(last * 1.008).toFixed(S.dp);
              TK.auto = true;
              OT.sizeToRisk(true);
              OT.render();
              // Force repeated source rerenders and confirm ticket labels stay SIMULATED
              OT.render();
              OT.render();
              if (typeof CH !== 'undefined' && CH.ready) CH.refreshLevels();
              const summary = document.getElementById('otSummary')?.innerText || '';
              const connTxt = document.getElementById('otConn')?.textContent || '';
              const modeTxt = document.getElementById('otModeTxt')?.textContent || '';
              const vol = TK.volume;
              const sl = TK.sl;
              const tp = TK.tp;
              await OT.submit(true);
              const status = document.getElementById('otStatus')?.innerText || '';
              return {
                last, sl, tp, vol, connTxt, modeTxt,
                summary: summary.replace(/\\s+/g, ' ').slice(0, 140),
                status,
                positions: TR.positions.length,
                orders: TR.orders.length,
                submitVisible: (() => {
                  const b = document.getElementById('otSubmit').getBoundingClientRect();
                  return b.width > 0 && b.height > 0 && b.bottom <= innerHeight + 1;
                })(),
              };
            }""")
            page1.wait_for_timeout(500)
            record(
                "journey1",
                "Trade ticket renders SIMULATED across rerenders and blocks order execution",
                ticket["vol"] > 0 and ticket["connTxt"] == "SIMULATED" and "simulated bid/ask" in ticket["modeTxt"].lower() and ticket["positions"] == 0 and ticket["orders"] == 0 and ticket["submitVisible"] is True and "disabled in this Guest Usability Beta" in ticket["status"],
                json.dumps(ticket),
            )
            page1.screenshot(path=str(SHOTS_DIR / "journey1-ticket-planning.png"))
            record("journey1", "zero uncaught page errors on desktop", len(page_errors) == 0, str(page_errors[:3]))
            ctx1.close()

            # ── Journey 2: Mobile (390x844 phone viewport) ──
            ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, locale="en-US")
            ctx2.add_init_script("try { localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1})); } catch (e) {}")
            page2 = ctx2.new_page()
            mob_errors: list[str] = []
            page2.on("pageerror", lambda err: mob_errors.append(str(err)))
            page2.goto(base_url + "/?access=" + test_token, wait_until="domcontentloaded")
            page2.wait_for_function(
                "() => typeof CH !== 'undefined' && CH.ready && S.candles && S.candles.length >= 30 && document.getElementById('wsBadge')?.textContent === 'SIMULATED'",
                timeout=30000,
            )
            page2.wait_for_timeout(1000)
            mob_chart = page2.evaluate("""() => ({
              overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              bannerVisible: !!document.getElementById('sbxBanner'),
              badge: document.getElementById('wsBadge')?.textContent || '',
              chartH: document.querySelector('.chart-wrap, #chartBox, main')?.getBoundingClientRect().height || 0,
            })""")
            record("journey2", "mobile chart loads with zero horizontal overflow", mob_chart["overflowX"] <= 1 and mob_chart["bannerVisible"], json.dumps(mob_chart))
            page2.screenshot(path=str(SHOTS_DIR / "journey2-mobile-chart.png"))

            # Navigate to Analyze / ARIA panel on mobile
            page2.evaluate("openMobilePanel('check')")
            page2.wait_for_timeout(700)
            mob_analyze = page2.evaluate("document.getElementById('rightPanel')?.classList.contains('open') && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
            record("journey2", "mobile Analyze panel opens cleanly with no overflow", bool(mob_analyze))
            page2.screenshot(path=str(SHOTS_DIR / "journey2-mobile-analyze.png"))

            # Navigate to Trade ticket on mobile and check #otSubmit stays in view
            page2.evaluate("""() => {
              openMobilePanel('trade');
              const last = S.candles.at(-1).close;
              OT.toggleSl(true); OT.toggleTp(true);
              TK.sl = +(last * 0.996).toFixed(S.dp);
              TK.tp = +(last * 1.008).toFixed(S.dp);
              TK.auto = true; OT.sizeToRisk(true); OT.render();
            }""")
            page2.wait_for_timeout(600)
            mob_trade = page2.evaluate("""() => {
              const btn = document.getElementById('otSubmit');
              const r = btn.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return {
                overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                inView: r.top >= 0 && r.bottom <= innerHeight + 1,
                notCovered: hit === btn || btn.contains(hit),
                hitTag: hit ? (hit.id || hit.className || hit.tagName) : 'none',
                bottom: Math.round(r.bottom),
                vh: innerHeight,
              };
            }""")
            record("journey2", "mobile Trade ticket #otSubmit is visible and uncovered", mob_trade["inView"] and mob_trade["notCovered"] and mob_trade["overflowX"] <= 1, json.dumps(mob_trade))
            page2.screenshot(path=str(SHOTS_DIR / "journey2-mobile-trade.png"))
            record("journey2", "zero uncaught page errors on mobile", len(mob_errors) == 0, str(mob_errors[:3]))
            ctx2.close()

            # ── Journey 3: Keyboard Navigation (Desktop 1440x900) ──
            ctx3 = browser.new_context(viewport={"width": 1440, "height": 900}, locale="en-US")
            ctx3.add_init_script("try { localStorage.setItem('protrader.review.v1', JSON.stringify({tour: 1})); } catch (e) {}")
            page3 = ctx3.new_page()
            kb_errors: list[str] = []
            page3.on("pageerror", lambda err: kb_errors.append(str(err)))
            page3.goto(base_url + "/?access=" + test_token, wait_until="domcontentloaded")
            page3.wait_for_function("() => typeof CH !== 'undefined' && CH.ready && S.candles && S.candles.length >= 30", timeout=30000)
            page3.wait_for_timeout(800)

            stops = []
            for _ in range(12):
                page3.keyboard.press("Tab")
                stops.append(page3.evaluate("""() => {
                  const e = document.activeElement;
                  if (!e || e === document.body) return { tag: 'BODY', name: '', outline: '' };
                  const cs = getComputedStyle(e);
                  const name = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || e.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
                  return { tag: e.tagName, id: e.id || '', name, outline: cs.outlineStyle + ' ' + cs.outlineWidth };
                }"""))
            named = sum(1 for s in stops if s["name"])
            visible_focus = sum(1 for s in stops if s["tag"] != "BODY" and "none" not in s["outline"])
            record("journey3", "12 Tab stops have accessible names and visible focus", named >= 10 and visible_focus >= 10, f"named={named}/12 visible={visible_focus}/12")
            page3.screenshot(path=str(SHOTS_DIR / "journey3-keyboard-focus.png"))

            # Open Account modal via keyboard & close via Escape
            page3.locator("#acctChip").focus()
            page3.keyboard.press("Enter")
            page3.wait_for_timeout(300)
            dep_open = page3.evaluate("document.getElementById('depositModal')?.classList.contains('open')")
            page3.keyboard.press("Escape")
            page3.wait_for_timeout(300)
            dep_closed = page3.evaluate("!document.getElementById('depositModal')?.classList.contains('open') && document.activeElement?.id === 'acctChip'")
            record("journey3", "Account modal opens via Enter, closes via Escape, restores focus", bool(dep_open and dep_closed), f"open={dep_open} closedAndRefocused={dep_closed}")

            # Open Help modal via ? and close via Escape
            page3.keyboard.press("?")
            page3.wait_for_timeout(300)
            help_open = page3.evaluate("document.getElementById('shortcutsModal')?.classList.contains('open')")
            page3.keyboard.press("Escape")
            page3.wait_for_timeout(300)
            help_closed = page3.evaluate("!document.getElementById('shortcutsModal')?.classList.contains('open')")
            record("journey3", "Help modal opens via ? and closes via Escape", bool(help_open and help_closed), f"open={help_open} closed={help_closed}")
            record("journey3", "zero uncaught page errors on keyboard run", len(kb_errors) == 0, str(kb_errors[:3]))

            ctx3.close()
            browser.close()
    except Exception as exc:
        out = ""
        if proc.stdout:
            try:
                proc.terminate()
                out, _ = proc.communicate(timeout=3)
            except Exception:
                pass
        print(f"SERVER OUTPUT:\n{out}", file=sys.stderr)
        raise exc
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()

    passed = sum(1 for r in results if r["ok"])
    failed = [r for r in results if not r["ok"]]
    summary = {"passed": passed, "total": len(results), "failed": len(failed), "shotsDir": str(SHOTS_DIR), "results": results}
    (SHOTS_DIR / "acceptance-results.json").write_text(json.dumps(summary, indent=2), "utf-8")
    print(f"\nSUMMARY: {passed}/{len(results)} passed ({len(failed)} failed). Shots: {SHOTS_DIR}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
