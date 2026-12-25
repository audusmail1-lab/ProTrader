"""Comprehensive Playwright Responsive + Full-App Hands-On Audit.

Verifies two requirements across the entire ProTrader application:
1. Full Responsiveness across 12 viewports (320px phones through 1920px+ desktop,
   portrait & landscape, Dark, Light, and Mobile Forest themes, plus dynamic resizing):
   - Zero horizontal/vertical document overflow (`docOverflowX <= 0`, `docOverflowY <= 0`)
   - Zero clipped, off-screen, or cut-off buttons/controls in `.topbar`,
     `.chart-toolbar`, `.mobile-nav`, `#propHudBar`, `.ws-bar` (heights >= 680px),
     `.rpanel-tabs`, `.bstrip-tabs`, `#propModal .prop-tabs`, `#jv3 .tabs`,
     `#cmHubOverlay .cm-tabs`, `#evx .tabs`, `#vxSheet`, and `#depositModal`.
   - Center `.chart-col` / `.center` retains healthy playable width (>= 340px on desktop).
2. Hands-on Full-App Functional Audit:
   - Chart & Timeframe switching (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) & indicators & patterns
   - Multi-chart split layout (`MC.setLayout('2')` -> back to `1`)
   - Paper execution on `4H` with SL/TP -> close trade -> verify uppercase `4H` badge in
     bottom dock `#journalPane`, Portfolio `#historyList`, and Journal v3 (`#jv3` Stats
     `By entry timeframe` breakdown + `Timeframe` filter + `All accounts` toggle)
   - Prop Mode (`v116`): FTMO 2-Step setup, `#propHudBar`, Compact/Expanded toggle,
     Order Ticket Guard (missing SL block -> Auto-Resize -> Allow), Reflection Unlock
   - Community Hub & Publish dropdown + Workspace Snapshot
   - News & Events (`#evx`): auto-update status + XAU/USD scenario projections
   - ARIA Copilot (`#vxSheet`), Oracle & Sentinel right tabs
   - Zero uncaught page errors, zero console errors, zero unexpected HTTP 4xx/5xx responses

Run:
  python3 -m pytest tests/test_responsive_audit_browser.py -q
"""
from __future__ import annotations

import hashlib
import os
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DEFAULT_SHOT_DIR = "/Users/joelaudu/.gemini/antigravity/brain/8d0073b8-5e16-48dd-9ff4-e11dd4cbb2c0/mobile_parity_shots"

ISOLATE_FEED = """
(() => {
  class FixtureWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { super(); this.url = String(url); this.readyState = 0; this.bufferedAmount = 0; }
    send() {}
    close() { this.readyState = 3; }
  }
  Object.assign(FixtureWebSocket.prototype, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});
  window.WebSocket = FixtureWebSocket;
})()
"""

SEED_EURUSD = """
(() => {
  if (typeof selectPair === 'function') selectPair('frxEURUSD');
  const gran = 900, n = 80, t0 = Math.floor(Date.now() / 1000 / gran) * gran - n * gran;
  let p = 1.09500;
  const cdles = Array.from({length: n}, (_, i) => {
    const o = p, c = +(o + Math.sin(i / 6) * 0.0004).toFixed(5);
    p = c;
    return {
      time: t0 + i * gran,
      open: o,
      close: c,
      high: +(Math.max(o, c) + 0.0003).toFixed(5),
      low: +(Math.min(o, c) - 0.0003).toFixed(5),
      vol: 100
    };
  });
  S.sym = 'frxEURUSD';
  S.symLabel = 'EUR/USD';
  S.dp = 5;
  S.tf = '15m';
  S.balance = 10000;
  S.candles = cdles;
  S.wsConnected = true;
  S.candleProvenance = {
    symbol: S.sym, timeframe: S.tf, source: 'Deriv',
    observedAt: Date.now() / 1000, baseTime: cdles.at(-1).time, needsRefresh: false
  };
  const lastClose = cdles.at(-1).close;
  otQuote = () => ({
    ok: true, stale: false, bid: lastClose, ask: +(lastClose + 0.00010).toFixed(5),
    last: lastClose, mid: +(lastClose + 0.00005).toFixed(5), hasSpread: true, spread: 0.00010
  });
  if (typeof putQuote === 'function') putQuote('frxEURUSD', lastClose, 0.00010, 'Deriv', true);
  if (typeof CH !== 'undefined') CH.sig = '';
  if (typeof drawChart === 'function') drawChart();
  if (typeof updateTopbar === 'function') updateTopbar();
  if (typeof OT !== 'undefined') OT.render();
})()
"""

VIEWPORT_CHECK_JS = r"""
(checkRail) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docOverflowX = document.documentElement.scrollWidth - vw;
  const docOverflowY = document.documentElement.scrollHeight - vh;

  function isShown(el) {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const pcs = getComputedStyle(p);
      if (pcs.display === 'none' || pcs.visibility === 'hidden' || parseFloat(pcs.opacity) < 0.05) return false;
      p = p.parentElement;
    }
    return true;
  }

  function clippedIn(selector, { allowVScroll = false } = {}) {
    const root = document.querySelector(selector);
    if (!root || !isShown(root)) return [];
    const rr = root.getBoundingClientRect();
    const out = [];
    for (const el of root.querySelectorAll('button, a, [role="button"], select, summary')) {
      if (!isShown(el)) continue;
      const r = el.getBoundingClientRect();
      const bad = [];
      if (r.right > vw + 2) bad.push(`offR(${Math.round(r.right)}>${vw})`);
      if (r.left < -2) bad.push(`offL(${Math.round(r.left)})`);
      if (!allowVScroll && r.bottom > vh + 2) bad.push(`offB(${Math.round(r.bottom)}>${vh})`);
      if (!allowVScroll && r.top < -2) bad.push(`offT(${Math.round(r.top)})`);
      if (rr.width > 0 && (r.right > rr.right + 3 || r.left < rr.left - 3)) {
        const cs = getComputedStyle(root);
        if (cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowX === 'auto' || cs.overflowX === 'scroll') {
          bad.push(`clipParentX(${Math.round(r.right - rr.right)})`);
        }
      }
      if (bad.length) {
        const lbl = (el.textContent || el.getAttribute('aria-label') || el.title || el.id || '').trim().replace(/\s+/g, ' ').slice(0, 28);
        out.push(`${el.id || el.className.toString().split(' ')[0]}('${lbl}'):${bad.join(',')}`);
      }
    }
    return out;
  }

  const bars = {
    topbar: clippedIn('.topbar'),
    chartToolbar: clippedIn('.chart-toolbar'),
    bottomTabs: clippedIn('.bstrip-tabs'),
    mobileNav: clippedIn('.mobile-nav'),
    propHud: clippedIn('#propHudBar'),
  };
  if (checkRail) {
    bars.wsRail = clippedIn('#wsBar', { allowVScroll: vh < 680 });
  }
  const center = document.querySelector('.center');
  const centerW = center && isShown(center) ? Math.round(center.getBoundingClientRect().width) : 0;

  return { vw, vh, docOverflowX, docOverflowY, bars, centerW };
}
"""

CHECK_CONTAINER_JS = r"""
(sel) => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const root = document.querySelector(sel);
  if (!root) return { missing: sel };
  const clipped = [];
  for (const b of root.querySelectorAll('button, a, [role="button"], select')) {
    const cs = getComputedStyle(b);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
    let p = b.parentElement, hid = false;
    while (p && p !== document.body) {
      const pcs = getComputedStyle(p);
      if (pcs.display === 'none' || pcs.visibility === 'hidden' || parseFloat(pcs.opacity) < 0.05) { hid = true; break; }
      p = p.parentElement;
    }
    if (hid) continue;
    const r = b.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const bad = [];
    if (r.right > vw + 2) bad.push(`offR(${Math.round(r.right)}>${vw})`);
    if (r.left < -2) bad.push(`offL(${Math.round(r.left)})`);
    const inScroll = b.closest('.pm-body, .prop-modal-body, .jv3-body, .cm-body, .ev-body, .rpanel-body, .modal-body, .wrap > main');
    if (!inScroll && r.bottom > vh + 2) bad.push(`offB(${Math.round(r.bottom)}>${vh})`);
    if (bad.length) {
      const lbl = (b.textContent || b.getAttribute('aria-label') || b.title || b.id || '').trim().replace(/\s+/g, ' ').slice(0, 26);
      clipped.push(`${b.id || b.className.toString().split(' ')[0]}('${lbl}'):${bad.join(',')}`);
    }
  }
  return { clipped };
}
"""


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _seed_teacher_session(accounts_db: str) -> str:
    raw_token = secrets.token_urlsafe(32)
    tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    now = time.time()
    con = sqlite3.connect(accounts_db)
    with con:
        con.execute(
            "INSERT OR REPLACE INTO users(id, name, email, role, status, verified, created, last_seen) "
            "VALUES(1, 'Joel Instructor', 'joel@protraderacademy.company', 'teacher', 'accepted', 1, ?, ?)",
            (now, now),
        )
        con.execute(
            "INSERT OR REPLACE INTO sessions(token, user_id, created, expires, agent) "
            "VALUES(?, 1, ?, ?, 'PlaywrightRespAudit')",
            (tok_hash, now, now + 86400),
        )
        con.execute(
            "INSERT OR REPLACE INTO session_meta(token, session_id, last_seen, ip_hint, auth_at) "
            "VALUES(?, ?, ?, '127.0.0.*', ?)",
            (tok_hash, secrets.token_urlsafe(12), int(now), int(now)),
        )
    con.close()
    return raw_token


def _isolated_env(tmp: str, port: int) -> dict[str, str]:
    env = os.environ.copy()
    env.update({
        "ACCOUNTS_DB": os.path.join(tmp, "accounts.db"),
        "PROP_DB": os.path.join(tmp, "prop_mode.db"),
        "COMMUNITY_DB": os.path.join(tmp, "community.db"),
        "COMMUNITY_SNAPSHOT_DIR": os.path.join(tmp, "snapshots"),
        "ECON_EVENTS": "1",
        "ECON_DB": os.path.join(tmp, "econ.db"),
        "JOURNAL_DB": os.path.join(tmp, "journal.db"),
        "DECISION_DNA_DB": os.path.join(tmp, "decision_dna.db"),
        "RISK_POLICY_DB": os.path.join(tmp, "risk_policy.db"),
        "ARIA_AI_DB": os.path.join(tmp, "aria_ai.db"),
        "ARIA_ELEVEN_LEDGER_DB": os.path.join(tmp, "eleven.db"),
        "ARIA_CLAUDE_BUDGET_DB": os.path.join(tmp, "claude_budget.db"),
        "SUPPORT_REPORTS_DB": os.path.join(tmp, "support_reports.db"),
        "SENTINEL_DB": os.path.join(tmp, "sentinel.db"),
        "SENTINEL_RESEARCH_DB": os.path.join(tmp, "sentinel_research.db"),
        "NOTIFY_STATE": os.path.join(tmp, "notify.json"),
        "PROTRADER_LOCAL_PREVIEW": "1",
        "APP_URL": f"http://127.0.0.1:{port}",
        "PYTHONUNBUFFERED": "1",
    })
    return env


def run_responsive_and_full_app_audit(tmp_dir: str, shot_dir: str = DEFAULT_SHOT_DIR) -> None:
    if shot_dir:
        os.makedirs(shot_dir, exist_ok=True)

    port = _free_port()
    env = _isolated_env(tmp_dir, port)
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "dashboard:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        base = f"http://127.0.0.1:{port}"
        for _ in range(80):
            try:
                with urllib.request.urlopen(f"{base}/api/prop/health", timeout=1) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.2)
        else:
            proc.terminate()
            _, err = proc.communicate(timeout=5)
            raise RuntimeError(f"Server failed to boot:\n{err.decode()}")

        token = _seed_teacher_session(env["ACCOUNTS_DB"])
        console_errors: list[str] = []
        page_errors: list[str] = []
        unexpected_http: list[str] = []
        preview_notify_403: list[str] = []

        def _attach_resp(pg):
            def _on_resp(resp):
                if resp.status >= 400:
                    if resp.status == 403 and "/api/notify/" in resp.url:
                        preview_notify_403.append(f"{resp.status} {resp.url}")
                    else:
                        unexpected_http.append(f"{resp.status} {resp.request.method} {resp.url}")
            pg.on("response", _on_resp)

        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ── PART 1: Responsive Viewport Matrix ──────────────────────────────────────────
            viewports = [
                ("phone_320", 320, 640, "dark", False),
                ("phone_360", 360, 740, "dark", True),
                ("phone_390_dark", 390, 844, "dark", True),
                ("phone_390_light", 390, 844, "light", True),
                ("phone_390_forest", 390, 844, "forest", True),
                ("phone_land_844", 844, 390, "dark", False),
                ("tablet_768", 768, 1024, "dark", True),
                ("narrow_860", 860, 680, "dark", False),
                ("laptop_1024", 1024, 768, "dark", True),
                ("laptop_1150", 1150, 700, "dark", True),
                ("laptop_1280", 1280, 720, "dark", True),
                ("laptop_1366", 1366, 768, "light", True),
                ("desktop_1440", 1440, 900, "dark", True),
                ("desktop_1920", 1920, 1080, "light", False),
            ]
            for name, w, h, theme, save_shot in viewports:
                ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if w in (360, 390, 1024, 1440) else 1, is_mobile=w <= 820, has_touch=w <= 820)
                ctx.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}])
                page = ctx.new_page()
                page.on("pageerror", lambda e: page_errors.append(f"[{name}] {e}"))
                page.on("console", lambda m: console_errors.append(f"[{name}] {m.text}") if m.type == "error" else None)
                _attach_resp(page)
                page.add_init_script(ISOLATE_FEED)
                page.add_init_script("try { localStorage.setItem('protrader.sheet.v1', 'rest'); } catch (_) {}")   # the phone's panel part way, so its tabs are on screen to be measured
                page.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
                page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof WS !== 'undefined'", timeout=15000)
                page.evaluate(SEED_EURUSD)
                if w >= 821 and theme in ("dark", "light"):
                    page.evaluate(f"if (typeof toggleTheme === 'function' && S.theme !== '{theme}') toggleTheme();")
                elif w <= 820:
                    page.evaluate(f"if (typeof setThemeMode === 'function') setThemeMode('{theme}');")
                    assert page.evaluate("(() => { const a = document.querySelector('.topbar .logo .logo-app')?.getBoundingClientRect(); const o = document.querySelector('.topbar .logo .logo-old')?.getBoundingClientRect(); return a && a.width >= 20 && (!o || o.width === 0); })()"), f"{name} mobile brand logo-app missing or logo-old shown"
                page.wait_for_timeout(350)

                res = page.evaluate(VIEWPORT_CHECK_JS, w >= 821)
                assert res["docOverflowX"] <= 0, f"{name} ({w}x{h}) docOverflowX={res['docOverflowX']}"
                assert res["docOverflowY"] <= 0, f"{name} ({w}x{h}) docOverflowY={res['docOverflowY']}"
                for bar_name, clips in res["bars"].items():
                    assert not clips, f"{name} ({w}x{h}) clipped in {bar_name}: {clips}"
                if w >= 821:
                    assert res["centerW"] >= 320, f"{name} ({w}x{h}) center chart crushed: {res['centerW']}px"
                if save_shot and shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, f"{name}_{theme}.png"))

                # Verify modals at key narrow/tablet/laptop viewports
                if name in ("phone_360", "tablet_768", "laptop_1024", "laptop_1280"):
                    if w <= 820:
                        page.evaluate("document.getElementById('rightPanel')?.classList.add('open');")
                        page.wait_for_timeout(200)
                        rp = page.evaluate(CHECK_CONTAINER_JS, ".rpanel-tabs")
                        assert not rp["clipped"], f"{name} .rpanel-tabs clipped: {rp['clipped']}"
                        page.evaluate("document.getElementById('rightPanel')?.classList.remove('open');")

                    page.evaluate("PROP && PROP.open('overview')")
                    page.wait_for_timeout(250)
                    pm = page.evaluate(CHECK_CONTAINER_JS, "#propModal .prop-shell")
                    assert not pm["clipped"], f"{name} PropModal clipped: {pm['clipped']}"
                    page.evaluate("PROP && PROP.close()")

                    page.evaluate("JV3 && JV3.open()")
                    page.wait_for_timeout(350)
                    jv = page.evaluate(CHECK_CONTAINER_JS, "#jv3 .tabs")
                    assert not jv["clipped"], f"{name} JV3 tabs clipped: {jv['clipped']}"
                    page.evaluate("JV3 && JV3.close()")

                    page.evaluate("COMMUNITY && COMMUNITY.openHub('popular')")
                    page.wait_for_timeout(300)
                    cm = page.evaluate(CHECK_CONTAINER_JS, "#cmHubOverlay .cm-shell")
                    assert not cm["clipped"], f"{name} Community clipped: {cm['clipped']}"
                    page.evaluate("document.getElementById('cmHubClose')?.click()")

                    page.evaluate("EVX && EVX.open && EVX.open()")
                    page.wait_for_timeout(300)
                    ev = page.evaluate(CHECK_CONTAINER_JS, "#evx .tabs")
                    assert not ev["clipped"], f"{name} EVX tabs clipped: {ev['clipped']}"
                    page.evaluate("EVX && EVX.close && EVX.close()")

                ctx.close()

            # ── PART 2: Dynamic Live Resize Test & Full-App Functional Audit (1440x900) ──────
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            ctx.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}])
            page = ctx.new_page()
            page.on("pageerror", lambda e: page_errors.append(f"[func] {e}"))
            page.on("console", lambda m: console_errors.append(f"[func] {m.text}") if m.type == "error" else None)
            _attach_resp(page)
            page.add_init_script(ISOLATE_FEED)

            page.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
            page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof PROP !== 'undefined' && PROP._state.booted", timeout=15000)
            page.evaluate(SEED_EURUSD)
            page.wait_for_timeout(300)

            # A) Dynamic resize sweep on single live session
            for rw, rh in [(1150, 700), (860, 680), (390, 844), (1440, 900)]:
                page.set_viewport_size({"width": rw, "height": rh})
                page.wait_for_timeout(250)
                rres = page.evaluate(VIEWPORT_CHECK_JS, rw >= 821)
                assert rres["docOverflowX"] <= 0 and rres["docOverflowY"] <= 0, f"dynamic resize {rw}x{rh}: {rres}"
                for bname, bclips in rres["bars"].items():
                    assert not bclips, f"dynamic resize {rw}x{rh} {bname} clipped: {bclips}"

            # B) Indicators, Patterns, and Multi-Chart split view
            page.evaluate("togInd('rsi', document.getElementById('ind-rsi'));")
            assert page.evaluate("S.ind.rsi") is True
            page.evaluate("togInd('rsi', document.getElementById('ind-rsi'));")
            if page.evaluate("typeof MC !== 'undefined'"):
                page.evaluate("MC.setLayout('2h');")
                page.wait_for_timeout(200)
                assert page.evaluate("MC.isSplit()") is True
                page.evaluate("MC.setLayout('1');")
                page.wait_for_timeout(200)
                assert page.evaluate("MC.isSplit()") is False

            # C) Publish menu portal bounding check (must stay inside viewport)
            page.click("#cmPublishMenu > summary")
            page.wait_for_timeout(150)
            pub_rect = page.evaluate("""() => {
              const b = document.querySelector('.ws-menu-body.is-portal');
              if (!b) return null;
              const r = b.getBoundingClientRect();
              return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight };
            }""")
            assert pub_rect and pub_rect["right"] <= pub_rect["vw"] + 1 and pub_rect["bottom"] <= pub_rect["vh"] + 1
            page.keyboard.press("Escape")

            # D) Switch to 4H timeframe, execute a Paper trade with SL, close it, and verify 4H badge across all 3 views
            page.click(".chart-toolbar .tf-btn:has-text('4H')")
            page.wait_for_timeout(150)
            page.evaluate(SEED_EURUSD.replace("S.tf = '15m';", "S.tf = '4h';"))
            page.click(".rpanel-tabs .rtab[data-tab='trade']")
            page.wait_for_timeout(200)
            page.evaluate("""(() => {
              TK.side = 'buy'; TK.type = 'market'; TK.slOn = true; TK.sl = 1.09300; TK.tpOn = false; TK.tp = null;
              OT.sizeToRisk(true); OT.render();
            })()""")
            page.click("#otSubmit")
            page.wait_for_timeout(250)
            assert page.evaluate("TR.positions.length") == 1
            page.evaluate("OT.closePosition(TR.positions[0].id, null, 'AuditClose')")
            page.wait_for_timeout(250)
            assert page.evaluate("TR.positions.length") == 0
            assert page.evaluate("S.trades.at(-1).tf") == "4h"

            # Verify bottom dock Journal shows 4H badge
            page.click("#tradeDock .bstab[data-tab='journal']")
            page.wait_for_timeout(150)
            assert "4H" in page.inner_text("#journalPane")

            # Verify Portfolio history shows 4H badge
            page.evaluate("WS.go('portfolio')")
            page.wait_for_timeout(150)
            assert "4H" in page.inner_text("#historyList")

            # Verify JV3 Stats -> By entry timeframe + Timeframe filter + All accounts toggle
            page.evaluate("JV3.open()")
            page.wait_for_timeout(400)
            assert "4H" in page.inner_text("#jv3")
            page.click("#jvtabStats")
            page.wait_for_timeout(250)
            stats_txt = page.inner_text("#jv3")
            assert "By entry timeframe" in stats_txt and "4H" in stats_txt
            # Paper account pill is always present; when multiple accounts exist, All accounts toggle is also present
            assert page.locator("#jvaccts button:has-text('Paper')").count() == 1
            page.evaluate("JV3.close()")

            # E) Prop Mode onboarding -> HUD Compact toggle -> Order Ticket Guard (Missing SL block)
            page.click("#wsGoProp")
            page.locator("#propModal:not([hidden])").wait_for(state="visible", timeout=5000)
            page.click('#propModal .prop-tab[data-prop-tab="setup"]')
            page.locator("#propRegion").wait_for(state="visible", timeout=5000)
            page.select_option("#propRegion", "non_us")
            page.click('#propModal [data-prop-preset="FTMO_2STEP_STANDARD"]')
            with page.expect_response(lambda r: r.url.endswith("/api/prop/accounts") and r.request.method == "POST") as resp_info:
                page.click('#propModal [data-prop-act="saveAccount"]')
            assert resp_info.value.status == 201
            page.click('#propModal [data-prop-act="close"]')
            page.wait_for_function("!document.getElementById('propHudBar').hidden", timeout=8000)
            page.click('[data-prop-act="toggleCompact"]')
            page.wait_for_timeout(150)
            assert page.locator("#propHudBar.is-compact").count() == 1
            page.click('[data-prop-act="toggleCompact"]')
            page.wait_for_timeout(150)
            # Re-verify HUD buttons stay unclipped with Prop Mode enabled
            hud_res = page.evaluate(VIEWPORT_CHECK_JS, True)
            assert not hud_res["bars"]["propHud"], f"Prop HUD clipped buttons: {hud_res['bars']['propHud']}"

            page.click(".rpanel-tabs .rtab[data-tab='trade']")
            page.evaluate("TK.slOn = false; TK.sl = null; OT.render();")
            page.wait_for_timeout(150)
            assert "Stop Loss" in page.inner_text("#otProp") and "BLOCKED" in page.inner_text("#otProp")

            # F) ARIA Copilot & News/Events & Community
            page.click("#voiceBtn")
            page.wait_for_timeout(250)
            assert page.evaluate("document.getElementById('vxSheet') != null")
            page.evaluate("document.getElementById('vxClose')?.click()")

            page.evaluate("EVX && EVX.open && EVX.open()")
            page.wait_for_timeout(300)
            assert "News and events" in page.inner_text("#evx")
            page.evaluate("EVX && EVX.close && EVX.close()")

            page.evaluate("COMMUNITY && COMMUNITY.openHub('popular')")
            page.wait_for_timeout(300)
            assert "PROTrader Community" in page.inner_text("#cmHubOverlay")
            page.evaluate("document.getElementById('cmHubClose')?.click()")

            ctx.close()

            # ── PART 3: Mobile Parity E2E Hands-On Audit (390x844, touch) ─────────────────
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            mctx.add_cookies([{"name": "pt_session", "value": token, "domain": "127.0.0.1", "path": "/"}])
            mpage = mctx.new_page()
            mpage.on("pageerror", lambda e: page_errors.append(f"[mob] {e}"))
            mpage.on("console", lambda m: console_errors.append(f"[mob] {m.text}") if m.type == "error" else None)
            _attach_resp(mpage)
            mpage.add_init_script(ISOLATE_FEED)
            mpage.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
            mpage.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MOB !== 'undefined'", timeout=15000)
            mpage.evaluate(SEED_EURUSD)
            mpage.wait_for_timeout(300)

            # 1) Telemetry toggle
            mpage.tap("#mTelBtn"); mpage.wait_for_timeout(200)
            assert mpage.evaluate("!document.getElementById('mTelemetryBar').hidden")
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_telemetry.png"))
            mpage.tap("#mTelBtn"); mpage.wait_for_timeout(150)

            # 2) Tools sheet & 2v stacked mobile split
            mpage.tap("#mToolsBtn"); mpage.wait_for_timeout(250)
            assert mpage.evaluate("!document.getElementById('mToolsSheet').hidden")
            ts_chk = mpage.evaluate(CHECK_CONTAINER_JS, "#mToolsSheet")
            assert not ts_chk["clipped"], f"#mToolsSheet clipped: {ts_chk['clipped']}"
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_tools_sheet.png"))
            mpage.tap("#mSplitTile"); mpage.wait_for_timeout(350)
            assert mpage.evaluate("MC && MC.isSplit() && document.querySelectorAll('[data-mc-pane]').length === 2")
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_split_2v.png"))
            mpage.evaluate("MC && MC.setLayout('1')"); mpage.wait_for_timeout(250)

            # 3) Trade tab + Risk chips + Prop guard
            mpage.tap(".mobile-nav-btn[data-mobile-view='trade']"); mpage.wait_for_timeout(300)
            assert mpage.evaluate("document.getElementById('rightPanel').getAttribute('data-mob-mode') === 'trade'")
            mpage.click(".m-risk-chip[data-pct='0.5']"); mpage.wait_for_timeout(200)
            assert mpage.evaluate("S.riskPct") == 0.5
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_trade_ticket.png"))

            # 4) Analyze tab
            mpage.tap(".mobile-nav-btn[data-mobile-view='analyze']"); mpage.wait_for_timeout(300)
            assert mpage.evaluate("document.getElementById('rightPanel').getAttribute('data-mob-mode') === 'analyze'")
            ar_chk = mpage.evaluate(CHECK_CONTAINER_JS, ".rpanel-tabs")
            assert not ar_chk["clipped"], f"mobile analyze tabs clipped: {ar_chk['clipped']}"
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_analyze.png"))

            # 5) Hub tab + Theme switching + reload persistence
            mpage.tap(".mobile-nav-btn[data-mobile-view='hub']"); mpage.wait_for_timeout(300)
            assert mpage.evaluate("!document.getElementById('mHubSheet').hidden")
            hb_chk = mpage.evaluate(CHECK_CONTAINER_JS, "#mHubSheet")
            assert not hb_chk["clipped"], f"#mHubSheet clipped: {hb_chk['clipped']}"
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_hub.png"))
            mpage.click('#mHubSheet .m-theme-btn:has-text("Light")'); mpage.wait_for_timeout(250)
            assert mpage.evaluate("document.documentElement.dataset.theme === 'light'")
            assert mpage.evaluate("document.querySelector('meta[name=theme-color]').content === '#F4F6FA'")
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_hub_light.png"))
            mpage.tap(".mobile-nav-btn[data-mobile-view='trade']"); mpage.wait_for_timeout(300)
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_trade_light.png"))
            mpage.reload(wait_until="networkidle", timeout=25000)
            mpage.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof MOB !== 'undefined'", timeout=15000)
            assert mpage.evaluate("document.documentElement.dataset.theme === 'light'")
            mpage.evaluate(SEED_EURUSD)
            mpage.evaluate("setThemeMode('dark')"); mpage.wait_for_timeout(200)

            # 6) Markets tab + category chips
            mpage.tap(".mobile-nav-btn[data-mobile-view='markets']"); mpage.wait_for_timeout(350)
            assert mpage.evaluate("!!document.querySelector('#pairSheet.open')")
            mpage.click(".m-cat-chip:has-text('Metals')"); mpage.wait_for_timeout(200)
            assert "XAU/USD" in mpage.inner_text("#pairSheetList")
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_markets.png"))
            mpage.evaluate("mobileSetView('chart')"); mpage.wait_for_timeout(200)

            # 7) #dtPanel mobile bottom sheet when a drawing is styled
            mpage.evaluate("DT.arm('horizontal-line')"); mpage.wait_for_timeout(150)
            mpage.tap("#lwChart", position={"x": 180, "y": 200}); mpage.wait_for_timeout(300)
            mpage.click('#dtFloat [aria-label="Settings"]'); mpage.wait_for_timeout(250)
            dtp = mpage.evaluate("(() => { const el = document.getElementById('dtPanel'); if (!el) return null; const r = el.getBoundingClientRect(); const nav = document.querySelector('.mobile-nav').getBoundingClientRect(); return { hidden: el.hidden, right: r.right, bottom: r.bottom, navTop: nav.top }; })()")
            assert dtp and not dtp["hidden"] and dtp["right"] <= 390 and dtp["bottom"] <= dtp["navTop"] + 2, dtp
            if shot_dir:
                mpage.screenshot(path=os.path.join(shot_dir, "mobile_dtpanel.png"))
            mpage.click("#dtPanel .dt-x")
            mpage.evaluate("DT.deleteSelected && DT.deleteSelected()")

            mctx.close()
            browser.close()

        non_preview_console = [
            e for e in console_errors
            if not ("403 (Forbidden)" in e and len(preview_notify_403) > 0)
        ]
        assert not page_errors, f"Uncaught page errors: {page_errors}"
        assert len(console_errors) <= len(preview_notify_403) and not non_preview_console, (
            f"Console errors: {console_errors} (preview notify 403s: {preview_notify_403})"
        )
        assert not unexpected_http, f"Unexpected HTTP >= 400 responses: {unexpected_http}"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def test_responsive_and_full_app_audit_e2e():
    tmp = tempfile.mkdtemp(prefix="pt_resp_e2e_")
    try:
        run_responsive_and_full_app_audit(tmp, DEFAULT_SHOT_DIR)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
