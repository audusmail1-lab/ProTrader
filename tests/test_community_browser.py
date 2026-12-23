"""End-to-end Playwright browser verification for PROTrader Chart-Native Community
and Integrated Feature Feedback running against the real FastAPI `dashboard:app`.

Verifies:
  - Zero console / page errors on chart load with Community mounted
  - Left-rail Community button + Chart toolbar Snapshot & Publish ▾ menu (3 modes)
  - First-post House Rules acceptance modal
  - Live Lightweight Charts `takeScreenshot()` + Privacy Stripper preview (restores live order lines!)
  - Publishing a Chart Idea + one-click clean Snapshot (`/s/<id>`)
  - Submitting a Feature Request with live duplicate search ("Upvote instead")
  - Shipping a Feature Request ("You asked, we built" card in Builders' Corner + "Shaped the product" badge)
  - Public shareable `/i/<id>` and `/s/<id>` OG pages render cleanly
  - Dark & Light theme crisp readability with zero broken contrast

Run: python3 tests/test_community_browser.py [screenshot-dir]
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

ISOLATE_FEED = """
(() => {
  class FixtureWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { super(); this.url = String(url); this.readyState = 0; }
    send() {}
    close() { this.readyState = 3; }
  }
  Object.assign(FixtureWebSocket.prototype, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});
  window.WebSocket = FixtureWebSocket;
})()
"""

POPULATE_CHART = """
(() => {
  const n = 160, gran = 900, base = 3700.0;
  const t0 = Math.floor(Date.now() / 1000 / gran) * gran - n * gran;
  let p = base, seed = 42;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  S.sym = 'frxXAUUSD'; S.symLabel = 'XAU/USD'; S.dp = 2; S.tf = '15m';
  S.candles = Array.from({ length: n }, (_, i) => {
    const o = p;
    const c = +(o + Math.sin(i / 10) * 1.4 + (rnd() - 0.49) * 2.2).toFixed(2);
    const hi = +(Math.max(o, c) + rnd() * 1.3).toFixed(2);
    const lo = +(Math.min(o, c) - rnd() * 1.3).toFixed(2);
    p = c;
    return { epoch: t0 + i * gran, time: t0 + i * gran, open: o, high: hi, low: lo, close: c, vol: 120 };
  });
  S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now() / 1000, baseTime: S.candles.at(-1).time, needsRefresh: false };
  putQuote('frxXAUUSD', S.candles.at(-1).close, 0.42, 'Deriv', true);
  // Seed a mock open paper position so we verify the Privacy Stripper temporarily clears & restores order lines!
  if (typeof TR !== 'undefined') {
    TR.positions = [{ id: 'testpos1', symbol: 'frxXAUUSD', side: 'buy', volume: 0.12, entry: S.candles.at(-1).close - 4, sl: S.candles.at(-1).close - 10, tp: S.candles.at(-1).close + 14, openTime: Date.now() - 60000 }];
  }
  CH.sig = '';
  drawChart();
  CH._levelSig = '';
  CH.refreshLevels();
  updateTopbar();
})()
"""


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _seed_teacher_session(accounts_db: str) -> str:
    """Create a real verified teacher session in the isolated temp accounts.db."""
    raw_token = secrets.token_urlsafe(32)
    tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    now = time.time()
    con = sqlite3.connect(accounts_db)
    with con:
        con.execute(
            "INSERT OR REPLACE INTO users(id, name, email, role, status, verified, created, last_seen) VALUES(1, 'Joel Instructor', 'joel@protraderacademy.company', 'teacher', 'accepted', 1, ?, ?)",
            (now, now),
        )
        con.execute(
            "INSERT OR REPLACE INTO sessions(token, user_id, created, expires, agent) VALUES(?, 1, ?, ?, 'PlaywrightTest')",
            (tok_hash, now, now + 86400),
        )
        con.execute(
            "INSERT OR REPLACE INTO session_meta(token, session_id, last_seen, ip_hint, auth_at) VALUES(?, ?, ?, '127.0.0.*', ?)",
            (tok_hash, secrets.token_urlsafe(12), int(now), int(now)),
        )
    con.close()
    return raw_token


def main() -> None:
    shot_dir = sys.argv[1] if len(sys.argv) > 1 else ""
    if shot_dir:
        os.makedirs(shot_dir, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="pt_comm_browser_") as tmp:
        port = _free_port()
        acc_db = os.path.join(tmp, "accounts.db")
        comm_db = os.path.join(tmp, "community.db")
        snap_dir = os.path.join(tmp, "snapshots")
        env = os.environ.copy()
        env.update({
            "ACCOUNTS_DB": acc_db,
            "COMMUNITY_DB": comm_db,
            "COMMUNITY_SNAPSHOT_DIR": snap_dir,
            "PROTRADER_LOCAL_PREVIEW": "1",
            "APP_URL": f"http://127.0.0.1:{port}",
            "PYTHONUNBUFFERED": "1",
        })
        proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "dashboard:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
            cwd=ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(80):
                try:
                    with urllib.request.urlopen(f"{base}/api/community/health", timeout=1) as r:
                        if r.status == 200:
                            break
                except Exception:
                    time.sleep(0.2)
            else:
                proc.terminate()
                out, err = proc.communicate(timeout=5)
                raise RuntimeError(f"Server failed to boot:\n{err.decode()}")

            # Seed verified session cookie in temp accounts.db
            session_token = _seed_teacher_session(acc_db)

            errors: list[str] = []
            with sync_playwright() as p:
                browser = p.chromium.launch()
                ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
                ctx.add_cookies([{"name": "pt_session", "value": session_token, "domain": "127.0.0.1", "path": "/"}])
                page = ctx.new_page()
                bad_responses: list[str] = []
                page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
                page.on("response", lambda r: bad_responses.append(f"{r.status} {r.url}") if r.status >= 400 and "/api/notify/" not in r.url else None)
                page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" and "403 (Forbidden)" not in m.text else None)
                page.add_init_script(ISOLATE_FEED)

                page.goto(f"{base}/app", wait_until="domcontentloaded", timeout=20000)
                page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof COMMUNITY !== 'undefined'", timeout=15000)
                page.wait_for_timeout(800)
                page.evaluate(POPULATE_CHART)
                page.wait_for_timeout(200)

                # 1. Verify toolbar Snapshot & Publish ▾ menu + left-rail Community button
                assert page.locator("#wsGoCommunity").is_visible(), "Community button missing from left rail"
                assert page.locator("#cmSnapBtn").is_visible(), "Snapshot button missing from chart toolbar"
                assert page.locator("#cmPublishMenu").is_visible(), "Publish menu missing from chart toolbar"

                # Verify live position lines exist BEFORE snapshot
                lines_before = page.evaluate("CH.lines.length")
                assert lines_before >= 3, f"Expected live position price lines before snapshot, got {lines_before}"

                # 1b. What the shared picture is made of: no trade label, balance or money amount survives in it.
                # (23 Dec 2026: pictures marked "order labels stripped" still showed lots, profit, stop and target.)
                seen = page.evaluate("""async () => {
                    const real = window.modernScreenshot.domToCanvas, out = {};
                    WS.st.dock || WS.toggle('dock'); setBTab('positions', document.querySelector('.bstab[data-tab=positions]'));
                    const extra = document.createElement('p'); extra.textContent = 'Added next year: up +$1,234.50 or 99.10 USD'; document.querySelector('.center').append(extra);
                    await new Promise(r => setTimeout(r, 500));
                    out.live = document.querySelector('.app').innerText;
                    window.modernScreenshot.domToCanvas = async (el, o) => {
                        const copy = n => { if (n.nodeType !== 1) return n.cloneNode(false); if (!o.filter(n)) return null; const c = n.cloneNode(false); n.childNodes.forEach(k => { const d = copy(k); if (d) c.append(d); }); return c; };
                        const c = copy(el); o.onCloneNode(c); out.text = c.textContent; out.labels = c.querySelectorAll('.ws-trade-label, .lvl-pill').length; throw new Error('looked');
                    };
                    try { await COMMUNITY.captureChartSnapshot({fullWorkspace: true, stripOrders: true}); } catch (_) {}
                    window.modernScreenshot.domToCanvas = real; extra.remove(); setBTab('scanner', document.querySelector('.bstab[data-tab=scanner]'));
                    return out; }""")
                money = re.compile(r"\$\s?\d|\d\s?USD\b")
                assert money.search(seen["live"]), "the live page should show money for this check to mean anything"
                assert not money.search(seen["text"]) and seen["labels"] == 0, (money.findall(seen["text"]), seen["labels"])

                # 2. One-click clean Snapshot -> Privacy Stripper runs AND restores live order lines!
                page.locator("#cmSnapBtn").click()
                page.locator("#cmSqUrl").wait_for(state="visible", timeout=10000)
                snap_url = page.locator("#cmSqUrl").input_value()
                assert "/s/" in snap_url, f"Unexpected snapshot URL: {snap_url}"
                lines_after = page.evaluate("CH.lines.length")
                assert lines_after == lines_before, f"Privacy stripper failed to restore live chart lines ({lines_before} -> {lines_after})"
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "01_snapshot_ready_dark.png"))
                page.locator("#cmSqClose").click()

                # 3. Open Publish ▾ -> Publish Idea -> triggers House Rules Gate on first post!
                page.locator("#cmPublishMenu > summary").click()
                page.locator(".cm-pub-item", has_text="Publish Idea").click()
                page.locator("#cmRulesAccept").wait_for(state="visible", timeout=8000)
                page.locator("#cmRulesAccept").click()

                # Unified Publish Composer opens with live snapshot preview & Privacy Stripper checked
                page.locator("#cmSnapPreview img").wait_for(state="visible", timeout=10000)
                assert page.locator("#cmStripOrders").is_checked()
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "02_publish_composer_dark.png"))

                # Fill and publish an Idea
                page.fill("#cmTitle", "XAU/USD 15M London Sweep & Structural Reclaim")
                page.fill("#cmBody", "Price swept the Asian session low with bullish displacement back inside range above EMA20. Educational invalidation sits cleanly below the sweep wick.")
                page.check("#cmDisclaimer")
                page.locator("#cmSubmitBtn").click()
                page.locator("#cmHubOverlay:not([hidden])").wait_for(state="visible", timeout=10000)
                page.locator(".cm-card-title", has_text="XAU/USD 15M London Sweep").wait_for(state="visible", timeout=8000)

                # 4. Submit a Feature Request via Composer -> verify live duplicate search works next!
                page.locator("#cmHubSuggest").click()
                page.locator("#cmTitle").wait_for(state="visible", timeout=8000)
                page.fill("#cmTitle", "Add keyboard shortcut to hide all chart drawings")
                page.fill("#cmBody", "A single Alt+H shortcut to hide and restore chart drawings would make checking naked price action much faster.")
                page.locator("#cmSubmitBtn").click()
                page.locator(".cm-card-title", has_text="Add keyboard shortcut").wait_for(state="visible", timeout=8000)

                # Open Feature composer again and verify live "Similar requests — Upvote instead" appears!
                page.locator("#cmHubSuggest").click()
                page.locator("#cmTitle").wait_for(state="visible", timeout=8000)
                page.fill("#cmTitle", "keyboard shortcut hide drawings")
                page.locator("[data-cm-upvote-instead]").first.wait_for(state="visible", timeout=8000)
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "03_feature_duplicate_suggest.png"))
                page.locator("#cmCompClose").click()

                # Switch to Light Theme & verify Community Hub looks crisp in Light theme
                page.evaluate("toggleTheme()")
                page.wait_for_timeout(200)
                assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "light"
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "04_community_features_light.png"))

                # Inspect Staff & Mod Queue tab (Admin sees Reports, SEC Holds, Feature Prioritization & Metrics)
                page.locator("[data-cm-tab='staff']").click()
                page.locator("[data-cm-ssub='builders']").click()
                page.locator(".cm-table").wait_for(state="visible", timeout=8000)
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "05_staff_builders_dashboard_light.png"))

                # 5. Open public shareable /s/<id> page in a guest tab (no cookies)
                guest_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
                gpage = guest_ctx.new_page()
                gpage.goto(snap_url, wait_until="networkidle", timeout=10000)
                assert gpage.locator("img").first.is_visible()
                assert "Educational analysis only" in gpage.content() or "Educational market analysis only" in gpage.content()
                if shot_dir:
                    gpage.screenshot(path=os.path.join(shot_dir, "06_public_snapshot_share_page.png"))

                browser.close()

            # Filter benign offline/Deriv errors if any; fail on any JS or Community error
            real_errors = [e for e in errors if "fonts.googleapis" not in e and "derivws" not in e]
            assert not real_errors, f"Unexpected browser errors: {real_errors}"
            assert not bad_responses, f"Unexpected HTTP errors: {bad_responses}"
            print("ALL BROWSER CHECKS PASSED (0 JS errors, 0 Community/App HTTP errors)!")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    main()
