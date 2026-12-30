"""End-to-end Playwright browser verification for ProTrader Prop Mode MVP.

Verifies:
  1. Desktop (1440x900) and Mobile (390x844) in dark and light themes
  2. Onboarding Wizard (#wsGoProp / PROP.open('setup')): US cTrader notice,
     FTMO 2-Step Standard creation (POST /api/prop/accounts -> 201),
     Test Connection & Relative-SL verification
  3. Always-visible Pinned Dock (#propHudBar) above .chart-toolbar with all
     badges, meters, markers, heartbeat, disclaimer, and zero horizontal overflow
  4. Order Ticket Guard (#otProp + OT.validate()): missing SL block,
     over-buffer RESIZE_SUGGESTED + 1-Tap Auto-Resize -> ALLOW,
     Disconnect lockout + restore, Outside Trade banner + Audit Log update
  5. Audit CSV export (GET /api/prop/accounts/{id}/audit.csv -> 200 OK)
  6. Zero console errors, zero uncaught page errors, zero failed /api/prop/* calls

Run:
  python3 -m pytest tests/test_prop_mode_browser.py -q
  python3 tests/test_prop_mode_browser.py [screenshot-dir]
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import secrets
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
sys.path.insert(0, ROOT)
import prop_presets  # noqa: E402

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
  S.balance = 100000;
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
            "VALUES(?, 1, ?, ?, 'PlaywrightPropTest')",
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


def _attach_error_listeners(
    page,
    console_errors: list[str],
    page_errors: list[str],
    failed_prop: list[str],
    unexpected_http: list[str],
    preview_notify_403: list[str],
) -> None:
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

    def _on_resp(resp):
        if "/api/prop/" in resp.url and resp.status >= 400:
            failed_prop.append(f"{resp.status} {resp.request.method} {resp.url}")
        elif resp.status >= 400:
            if resp.status == 403 and "/api/notify/" in resp.url:
                preview_notify_403.append(f"{resp.status} {resp.request.method} {resp.url}")
            else:
                unexpected_http.append(f"{resp.status} {resp.request.method} {resp.url}")

    page.on("response", _on_resp)


def run_prop_mode_browser(tmp_dir: str, shot_dir: str = "") -> None:
    if shot_dir:
        os.makedirs(shot_dir, exist_ok=True)

    port = _free_port()
    env = _isolated_env(tmp_dir, port)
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
                with urllib.request.urlopen(f"{base}/api/prop/health", timeout=1) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.2)
        else:
            proc.terminate()
            _, err = proc.communicate(timeout=5)
            raise RuntimeError(f"Server failed to boot:\n{err.decode()}")

        session_token = _seed_teacher_session(env["ACCOUNTS_DB"])
        console_errors: list[str] = []
        page_errors: list[str] = []
        failed_prop: list[str] = []
        unexpected_http: list[str] = []
        preview_notify_403: list[str] = []

        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ── PART A: Desktop 1440x900 (Dark Theme -> Full End-to-End -> Light Theme) ──
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            ctx.add_cookies([{"name": "pt_session", "value": session_token, "domain": "127.0.0.1", "path": "/"}])
            page = ctx.new_page()
            _attach_error_listeners(page, console_errors, page_errors, failed_prop, unexpected_http, preview_notify_403)
            page.add_init_script(ISOLATE_FEED)

            page.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
            page.wait_for_function(
                "typeof CH !== 'undefined' && CH.ready && typeof PROP !== 'undefined' && PROP._state.booted && typeof OT !== 'undefined'",
                timeout=15000,
            )
            page.wait_for_function("PROP._state.signedIn === true", timeout=10000)
            page.evaluate(SEED_EURUSD)
            page.wait_for_timeout(300)

            # 1. Open Onboarding Wizard via #wsGoProp -> switch to Setup & Rules tab
            page.locator("#wsGoProp").click()
            page.locator("#propModal:not([hidden])").wait_for(state="visible", timeout=5000)
            page.locator('#propModal .prop-tab[data-prop-tab="setup"]').click()
            page.locator("#propRegion").wait_for(state="visible", timeout=5000)

            # Select US -> verify US cTrader regional restriction notice appears
            page.select_option("#propRegion", "us")
            page.wait_for_timeout(150)
            modal_txt_us = page.locator("#propModal").inner_text()
            assert "US cTrader Prop Firm Restriction Notice" in modal_txt_us, f"Missing US restriction notice: {modal_txt_us[:300]}"

            # Switch back to non_us, verify humanized FundedNext policy & $10k chip, then create FTMO 2-Step Standard account
            page.select_option("#propRegion", "non_us")
            page.locator('#propModal [data-prop-preset="FUNDEDNEXT_STELLAR_2STEP"]').click()
            fn_txt = page.locator("#propModal").inner_text()
            assert "prohibited_auto_bots_on_ctrader" not in fn_txt, f"Raw policy leaked: {fn_txt[:400]}"
            assert "Manual UI execution only" in fn_txt
            assert page.locator('#propModal .prop-size-chip[data-prop-size="10000"]').count() == 1
            page.locator('#propModal [data-prop-preset="FTMO_2STEP_STANDARD"]').click()
            # the workspace is on Paper, and a prop account only guards the account in use: a practice one
            page.select_option("#propBrokerType", "paper_practice")
            with page.expect_response(lambda r: r.url.endswith("/api/prop/accounts") and r.request.method == "POST") as resp_info:
                page.locator('#propModal [data-prop-act="saveAccount"]').click()
            create_resp = resp_info.value
            assert create_resp.status == 201, f"Expected 201 on POST /api/prop/accounts, got {create_resp.status}"
            created_data = create_resp.json()
            account_id = created_data["account"]["id"]
            assert created_data["account"]["preset_id"] == "FTMO_2STEP_STANDARD"

            # Go back to Setup tab and pass Test Connection & Relative-SL verification
            page.locator('#propModal [data-prop-tab="setup"]').click()
            with page.expect_response(lambda r: f"/api/prop/accounts/{account_id}/sync" in r.url and r.request.method == "POST") as sync_info:
                page.locator('#propModal [data-prop-act="testSync"]').click()
            sync_resp = sync_info.value
            assert sync_resp.status == 200, f"Expected 200 on sync, got {sync_resp.status}"
            sync_json = sync_resp.json()
            assert sync_json["relative_sl_test"]["passed"] is True
            assert "relativeStopLoss" in page.locator("#propModal").inner_text()

            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "prop_command_center_modal.png"))

            # Close modal and verify Pinned HUD Dock (#propHudBar) above .chart-toolbar
            page.locator('#propModal [data-prop-act="close"]').click()
            page.locator("#propHudBar:not([hidden])").wait_for(state="visible", timeout=5000)

            hud_layout = page.evaluate("""
              (() => {
                const hud = document.getElementById('propHudBar');
                const tb = document.querySelector('.chart-toolbar');
                const hr = hud.getBoundingClientRect();
                const tr = tb.getBoundingClientRect();
                return {
                  hudBottom: hr.bottom,
                  tbTop: tr.top,
                  hudWidth: hr.width,
                  scrollW: document.documentElement.scrollWidth,
                  innerW: window.innerWidth,
                  bufMarkers: hud.querySelectorAll('.prop-buf-marker').length,
                  hardMarkers: hud.querySelectorAll('.prop-hard-marker').length,
                  meters: hud.querySelectorAll('.prop-meter').length,
                  text: hud.innerText,
                  hasVerifiedBtn: !!hud.querySelector('button[data-prop-act="openSetup"]'),
                  statusAttr: hud.querySelector('.prop-status-pill')?.getAttribute('data-status'),
                };
              })()
            """)
            assert hud_layout["hudBottom"] <= hud_layout["tbTop"] + 1, f"#propHudBar not above .chart-toolbar: {hud_layout}"
            assert hud_layout["scrollW"] <= hud_layout["innerW"], f"Desktop horizontal overflow: {hud_layout['scrollW']} > {hud_layout['innerW']}"
            assert "PROP MODE ON" in hud_layout["text"]
            assert "FTMO" in hud_layout["text"]
            assert "Phase 1" in hud_layout["text"]
            assert "Rules Verified: 2026-12-16" in hud_layout["text"]
            assert hud_layout["hasVerifiedBtn"] is True
            assert hud_layout["statusAttr"] == "safe" and "SAFE" in hud_layout["text"]
            assert hud_layout["meters"] == 3
            assert hud_layout["bufMarkers"] == 2 and hud_layout["hardMarkers"] == 2
            assert "Daily Loss" in hud_layout["text"]
            assert "Max DD" in hud_layout["text"]
            assert "Profit Target" in hud_layout["text"]
            assert "App-Calculated" in hud_layout["text"]

            # Click Rules Verified pill -> opens Setup tab cleanly
            page.locator('#propHudBar button[data-prop-act="openSetup"]').click()
            page.locator("#propModal:not([hidden])").wait_for(state="visible", timeout=5000)
            assert page.locator('#propModal [data-prop-tab="setup"].active').count() == 1
            page.locator('#propModal [data-prop-act="close"]').click()

            # 2. Order Ticket Guard (#otProp + OT.validate())
            # Ensure right panel & trade tab are visible
            page.evaluate("if (typeof WS !== 'undefined' && !WS.st.analysis) WS.toggle('analysis'); if (typeof setRTab === 'function') setRTab('trade', null);")
            page.locator("#otProp").wait_for(state="visible", timeout=5000)

            # 2a. Missing Stop Loss blocks order
            page.evaluate("OT.toggleSl(false); OT.render();")
            page.wait_for_timeout(150)
            missing_sl = page.evaluate("""
              (() => {
                const v = OT.validate();
                const box = document.getElementById('otProp');
                const btn = document.getElementById('otSubmit');
                return {
                  errs: v,
                  decision: box.getAttribute('data-decision'),
                  text: box.innerText,
                  hasSlBtn: !!box.querySelector('[data-prop-act="enableSl"]'),
                  disabled: btn.disabled,
                };
              })()
            """)
            assert missing_sl["decision"] == "BLOCK", f"Expected BLOCK on missing SL: {missing_sl}"
            assert missing_sl["hasSlBtn"] is True
            assert missing_sl["disabled"] is True
            assert missing_sl["errs"].get("general") or missing_sl["errs"].get("sl")

            # 2b. Over-buffer lot size -> RESIZE_SUGGESTED + 1-Tap Auto-Resize -> ALLOW
            # On $100k FTMO (15% safety buffer => $4,250 usable daily room):
            # 25 lots with 20 pip SL = ~$5,250 loss -> RESIZE_SUGGESTED!
            page.evaluate("""
              (() => {
                const entry = OT.entryRef();
                TK.slOn = true;
                TK.sl = +(entry - 0.00200).toFixed(5);
                const slEl = document.getElementById('otSl');
                if (slEl) slEl.value = TK.sl.toFixed(5);
                OT.syncProt();
                TK.auto = false;
                OT.setLots(25);
                OT.render();
              })()
            """)
            page.wait_for_timeout(350)
            resize_state = page.evaluate("""
              (() => {
                const box = document.getElementById('otProp');
                return {
                  decision: box.getAttribute('data-decision'),
                  text: box.innerText,
                  hasResizeBtn: !!box.querySelector('[data-prop-act="autoResize"]'),
                  lots: TK.volume,
                };
              })()
            """)
            assert resize_state["decision"] == "RESIZE_SUGGESTED", f"Expected RESIZE_SUGGESTED: {resize_state}"
            assert resize_state["hasResizeBtn"] is True

            page.locator("#otProp").scroll_into_view_if_needed()
            page.wait_for_timeout(150)
            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "prop_dark_workspace_hud_ticket.png"))

            # Verify stale #otStatus from Prop block clears automatically after auto-resize -> ALLOW
            page.evaluate("OT.status('Prop Mode requires a Stop Loss on every order to calculate worst-case drawdown.', 'bad');")
            # Click 1-Tap Auto-Resize -> shrinks lots and flips to ALLOW
            page.locator('#otProp [data-prop-act="autoResize"]').click()
            page.wait_for_timeout(450)
            after_resize = page.evaluate("""
              (() => {
                const box = document.getElementById('otProp');
                const v = OT.validate();
                const st = document.getElementById('otStatus');
                return {
                  decision: box.getAttribute('data-decision'),
                  lots: TK.volume,
                  errs: v,
                  disabled: document.getElementById('otSubmit').disabled,
                  otStatusText: st ? st.textContent.trim() : '',
                };
              })()
            """)
            assert after_resize["lots"] < 25, f"Expected lots to shrink, got {after_resize['lots']}"
            assert after_resize["decision"] == "ALLOW", f"Expected ALLOW after auto-resize: {after_resize}"
            assert not after_resize["errs"], f"Unexpected validation errors after auto-resize: {after_resize['errs']}"
            assert after_resize["otStatusText"] == "", f"Expected stale Prop #otStatus to clear, got {after_resize['otStatusText']!r}"

            # 2b2. No broker sends a practice account a heartbeat: ten minutes later it is still safe and trades are still allowed
            quiet = page.evaluate("""
              (async () => {
                await PROP.refresh();
                const real = Date.now; Date.now = () => real() + 600e3;
                try {
                  PROP.renderHud(); const a = PROP.activeAccountForCurrentRoute();
                  return {
                    status: a.status, link: a.connection_state,
                    pill: document.querySelector('#propHudBar .prop-status-pill')?.getAttribute('data-status'),
                    block: PROP.validateTicket({sym: S.sym, side: TK.side, type: TK.type, sl: TK.sl, slOn: TK.slOn, volume: TK.volume, riskPct: S.riskPct}).block,
                  };
                } finally { Date.now = real; PROP.renderHud(); OT.render(); }
              })()
            """)
            assert quiet == {"status": "safe", "link": "practice", "pill": "safe", "block": False}, f"A quiet practice account was locked: {quiet}"

            # 2c. Simulate Disconnect -> DISCONNECTED + Order Ticket lockout -> Clear Disconnect
            disc_res = page.evaluate(f"""
              (async () => {{
                const r = await fetch('/api/prop/accounts/{account_id}/simulate', {{
                  method: 'POST', credentials: 'same-origin',
                  headers: {{'Content-Type': 'application/json'}},
                  body: JSON.stringify({{event: 'disconnect'}})
                }});
                await PROP.refresh();
                OT.render();
                return r.status;
              }})()
            """)
            assert disc_res == 200
            page.wait_for_timeout(200)
            disc_check = page.evaluate("""
              (() => ({
                hudStatus: document.querySelector('#propHudBar .prop-status-pill')?.getAttribute('data-status'),
                hudText: document.querySelector('#propHudBar .prop-status-pill')?.innerText,
                otDecision: document.getElementById('otProp')?.getAttribute('data-decision'),
                otText: document.getElementById('otProp')?.innerText,
                submitDisabled: document.getElementById('otSubmit')?.disabled,
              }))()
            """)
            assert disc_check["hudStatus"] == "disconnected"
            assert "DISCONNECTED" in (disc_check["hudText"] or "")
            assert disc_check["otDecision"] == "BLOCK"
            assert "Closing or protecting existing positions remains permitted" in (disc_check["otText"] or "")
            assert disc_check["submitDisabled"] is True

            # Clear disconnect -> restores SAFE & ALLOW
            clr_res = page.evaluate(f"""
              (async () => {{
                const r = await fetch('/api/prop/accounts/{account_id}/simulate', {{
                  method: 'POST', credentials: 'same-origin',
                  headers: {{'Content-Type': 'application/json'}},
                  body: JSON.stringify({{event: 'clear_disconnect'}})
                }});
                await PROP.refresh();
                OT.render();
                return r.status;
              }})()
            """)
            assert clr_res == 200
            page.wait_for_timeout(200)
            page.evaluate("if (typeof OT !== 'undefined' && OT.status) OT.status('');")
            assert page.locator("#propHudBar .prop-status-pill").get_attribute("data-status") == "safe"
            assert page.locator("#otProp").get_attribute("data-decision") == "ALLOW"

            # 2d. Simulate Outside Trade -> Outside Trade banner & Audit Log updates
            out_res = page.evaluate(f"""
              (async () => {{
                const r = await fetch('/api/prop/accounts/{account_id}/simulate', {{
                  method: 'POST', credentials: 'same-origin',
                  headers: {{'Content-Type': 'application/json'}},
                  body: JSON.stringify({{event: 'outside_trade', symbol: 'EURUSD'}})
                }});
                await PROP.refresh();
                return r.status;
              }})()
            """)
            assert out_res == 200
            page.wait_for_timeout(200)
            assert page.locator("#propHudBar .prop-outside-pill").is_visible()

            page.locator('#propHudBar [data-prop-act="openModal"]').click()
            page.locator("#propModal:not([hidden])").wait_for(state="visible", timeout=5000)
            assert "Outside Trade Detected" in page.locator("#propModal").inner_text()

            # Audit Log tab + CSV export
            page.locator('#propModal [data-prop-tab="audit"]').click()
            page.wait_for_timeout(400)
            audit_txt = page.locator("#propModal").inner_text()
            assert "OUTSIDE_TRADE" in audit_txt, f"Expected OUTSIDE_TRADE in audit log: {audit_txt[:300]}"
            assert "SYNC_VERIFIED" in audit_txt

            csv_check = page.evaluate(f"""
              (async () => {{
                const r = await fetch('/api/prop/accounts/{account_id}/audit.csv', {{credentials: 'same-origin'}});
                return {{ status: r.status, ct: r.headers.get('content-type'), text: await r.text() }};
              }})()
            """)
            assert csv_check["status"] == 200
            assert "text/csv" in (csv_check["ct"] or "")
            rows = list(csv.reader(io.StringIO(csv_check["text"])))
            assert len(rows) >= 3
            assert any("OUTSIDE_TRADE" in ",".join(row) for row in rows)

            # Clear outside trade alert for clean light-theme screenshot
            page.locator('#propModal [data-prop-tab="overview"]').click()
            page.locator('#propModal [data-prop-act="ackOutside"]').click()
            page.locator('#propModal [data-prop-act="close"]').click()

            # 3. Light Theme Verification on Desktop 1440x900
            page.evaluate("if (typeof toggleTheme === 'function') toggleTheme();")
            page.wait_for_timeout(350)
            light_check = page.evaluate("""
              (() => {
                const theme = document.documentElement.getAttribute('data-theme');
                const hud = document.getElementById('propHudBar');
                const csHud = getComputedStyle(hud);
                const csName = getComputedStyle(hud.querySelector('.prop-acct-name'));
                return {
                  theme,
                  hudBg: csHud.backgroundColor,
                  nameColor: csName.color,
                  scrollW: document.documentElement.scrollWidth,
                  innerW: window.innerWidth,
                };
              })()
            """)
            assert light_check["theme"] == "light", f"Expected light theme, got {light_check['theme']}"
            assert light_check["scrollW"] <= light_check["innerW"]
            assert light_check["hudBg"] != light_check["nameColor"]

            if shot_dir:
                page.screenshot(path=os.path.join(shot_dir, "prop_light_workspace_hud.png"))

            ctx.close()

            # ── PART B: Mobile 390x844 (Zero Horizontal Overflow + Light & Mobile Checks) ──
            m_ctx = browser.new_context(
                viewport={"width": 390, "height": 844},
                is_mobile=True,
                has_touch=True,
                device_scale_factor=2,
            )
            m_ctx.add_cookies([{"name": "pt_session", "value": session_token, "domain": "127.0.0.1", "path": "/"}])
            m_page = m_ctx.new_page()
            _attach_error_listeners(m_page, console_errors, page_errors, failed_prop, unexpected_http, preview_notify_403)
            m_page.add_init_script(ISOLATE_FEED)

            m_page.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
            m_page.wait_for_function(
                "typeof CH !== 'undefined' && CH.ready && typeof PROP !== 'undefined' && PROP._state.booted && typeof OT !== 'undefined'",
                timeout=15000,
            )
            m_page.wait_for_function("PROP._state.signedIn === true && PROP.active()", timeout=10000)
            m_page.evaluate(SEED_EURUSD)
            m_page.wait_for_timeout(300)

            mob_hud = m_page.evaluate("""
              (() => {
                const hud = document.getElementById('propHudBar');
                const tb = document.querySelector('.chart-toolbar');
                const hr = hud.getBoundingClientRect();
                const tr = tb.getBoundingClientRect();
                return {
                  visible: !hud.hidden && hr.height > 0,
                  aboveToolbar: hr.bottom <= tr.top + 1,
                  scrollW: document.documentElement.scrollWidth,
                  innerW: window.innerWidth,
                  hudScrollW: hud.scrollWidth,
                  hudClientW: hud.clientWidth,
                  theme: document.documentElement.getAttribute('data-theme'),
                };
              })()
            """)
            assert mob_hud["visible"] is True
            assert mob_hud["aboveToolbar"] is True
            assert mob_hud["scrollW"] <= mob_hud["innerW"], f"Mobile horizontal overflow: {mob_hud}"
            assert mob_hud["hudScrollW"] <= mob_hud["hudClientW"] + 1, f"HUD overflow on 390px mobile: {mob_hud}"
            assert m_page.locator("#propHudBar.is-compact").count() == 1, "Expected compact HUD default on 390px mobile"
            m_page.locator('#propHudBar [data-prop-act="toggleCompact"]').click()
            assert m_page.locator("#propHudBar.is-compact").count() == 0, "Expected compact toggle to expand HUD"
            m_page.locator('#propHudBar [data-prop-act="toggleCompact"]').click()
            assert m_page.locator("#propHudBar.is-compact").count() == 1

            if shot_dir:
                m_page.screenshot(path=os.path.join(shot_dir, "prop_mobile_hud_390.png"))

            # Verify Command Center & Order Ticket on 390x844 in light theme as well
            m_page.evaluate("document.documentElement.setAttribute('data-theme', 'light'); PROP.open('setup');")
            m_page.wait_for_timeout(250)
            mob_modal_light = m_page.evaluate("""
              (() => ({
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
                shellW: document.querySelector('#propModal .prop-shell')?.getBoundingClientRect().width || 0,
              }))()
            """)
            assert mob_modal_light["scrollW"] <= mob_modal_light["innerW"]
            assert mob_modal_light["shellW"] <= 390
            m_page.locator('#propModal [data-prop-act="close"]').click()

            m_page.evaluate("if (typeof openMobilePanel === 'function') openMobilePanel('trade');")
            m_page.wait_for_timeout(300)
            assert m_page.locator("#otProp").is_visible()
            assert m_page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")

            m_ctx.close()

            # ── PART C: a practice challenge counts Paper trades, for a member and for a guest ──
            # A closed trade is written the way OT.closePosition writes one; nothing is ordered.
            helpers = """
              (() => {
                let id = 7000;
                window.fill = (pnl, extra) => {
                  const t = Date.now();
                  S.trades.push(Object.assign({id: ++id, sym: 'frxEURUSD', pair: 'EUR/USD', type: 'buy', volume: 1, entry: 1.05 + id / 1e6, exit: 1.05, pnl,
                    openTime: t - 2, closeTime: t, won: pnl >= 0, reason: 'Manual', risk0: 1000, tf: '1m', final: true, mode: 'guided'}, extra || {}));
                  S.balance += pnl; OT.save();
                };
                window.stands = () => {
                  const a = PROP.activeAccountForCurrentRoute(), r = a.paper;
                  return [Math.round(a.balance), Math.round(a.daily_loss_used), a.status, r.count, r.ended && r.ended.kind];
                };
                window.ticket = risk => {
                  S.riskPct = risk; const q = otQuote(S.sym);
                  TK.side = 'buy'; TK.type = 'market'; TK.slOn = true; TK.sl = +(q.bid - 0.002).toFixed(5); TK.auto = true;
                  OT.sizeToRisk(true); OT.render(); OT.validate();
                  return [PROP._state.lastPreTrade.decision, PROP._state.lastPreTrade.msg];
                };
              })()
            """
            for who in ("member", "guest"):
                c_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                if who == "member":
                    c_ctx.add_cookies([{"name": "pt_session", "value": session_token, "domain": "127.0.0.1", "path": "/"}])
                c_page = c_ctx.new_page()
                c_page.on("pageerror", lambda e, w=who: page_errors.append(f"{w}: {e}"))
                c_page.add_init_script(ISOLATE_FEED)
                ready = "typeof CH !== 'undefined' && CH.ready && typeof PROP !== 'undefined' && PROP._state.booted && typeof OT !== 'undefined'"
                c_page.goto(f"{base}/app", wait_until="networkidle", timeout=25000)
                c_page.wait_for_function(ready, timeout=15000)
                c_page.evaluate(SEED_EURUSD)
                c_page.evaluate("S.balance = 10000; S.trades = []; OT.save()")      # what Paper starts with; the practice chart above gives itself 100,000
                c_page.evaluate(helpers)
                c_page.evaluate("fill(-400)")                                       # before the challenge: never counted
                if who == "member":                                                   # the account from part A is this member's too: put it away
                    c_page.evaluate("Promise.all(PROP._state.accounts.map(a => fetch('/api/prop/accounts/' + a.id, {method: 'DELETE', credentials: 'same-origin'}))).then(() => PROP.refresh())")
                    c_page.wait_for_function("PROP._state.accounts.length === 0", timeout=5000)

                # Paper holds a tenth of the challenge: that gap is no loss, it is said, and one press closes it for good
                c_page.evaluate("PROP.open('setup')")
                if who == "member":                                                   # a form nobody typed in gives each firm's own rules, for every firm and phase
                    sent = c_page.evaluate("""
                      async () => {
                        const real = window.fetch, sent = [], pause = ms => new Promise(ok => setTimeout(ok, ms));
                        window.fetch = (u, o) => /\\/accounts$/.test(String(u)) && o && o.method === 'POST'
                          ? (sent.push(JSON.parse(o.body)), Promise.resolve(new Response('{"detail":"kept out by the test"}', {status: 503, headers: {'Content-Type': 'application/json'}}))) : real(u, o);
                        try {
                          for (const p of PROP._state.presets) for (const ph of ['phase_1', 'phase_2', 'funded']) {
                            document.querySelector(`#propModal [data-prop-preset="${p.preset_id || p.id}"]`).click(); await pause(30);
                            const sel = document.querySelector('#pfPhase'); sel.value = ph; sel.dispatchEvent(new Event('change', {bubbles: true})); await pause(30);
                            document.querySelector('#propModal [data-prop-act="saveAccount"]').click(); await pause(40);
                          }
                        } finally { window.fetch = real; }
                        return sent;
                      }
                    """)
                    assert len(sent) == 3 * len(prop_presets.PRESETS)
                    for d in sent:
                        got, own = (prop_presets.resolve_account_rules(d["preset_id"], d["phase"], o) for o in (d["rules_config"], None))
                        assert got == own, (d["preset_id"], d["phase"], {k: (got[k], own[k]) for k in own if got[k] != own[k]})
                    c_page.evaluate("document.querySelector('#propModal [data-prop-preset=FTMO_2STEP_STANDARD]').click()")
                c_page.select_option("#propBrokerType", "paper_practice")
                c_page.locator('#propModal [data-prop-act="saveAccount"]').click()
                c_page.wait_for_function("PROP.active()", timeout=5000)
                c_page.evaluate("PROP.close()")
                assert c_page.evaluate("stands()") == [100000, 0, "safe", 0, None], f"{who}: a fresh challenge starts clean"
                strip = c_page.locator("#propHudBar .prop-paper-note")
                assert "Paper holds $9,600, this challenge $100,000" in strip.inner_text(), f"{who}: {strip.inner_text()}"
                c_page.locator('#propHudBar [data-prop-act="matchPaper"]').click()
                c_page.wait_for_function("S.balance === 100000", timeout=5000)
                assert strip.count() == 0
                assert '"balance":100000' in c_page.evaluate("localStorage.getItem(TRADE_STORE_KEY)"), f"{who}: the matched balance is kept, not just shown"

                # APEX's own record, arriving later, does not put the balance back to where APEX stands
                c_page.evaluate("""
                  (async () => {
                    const real = window.fetch, kept = S.trades; S.trades = [];
                    window.toApex = [];
                    window.fetch = (u, o) => String(u).includes('/api/apex/paper-sync') ? (o && o.method === 'POST' && toApex.push(JSON.parse(o.body).balance), Promise.resolve(new Response(JSON.stringify({online: true, activeAccountKind: 'paper', balance: 9712.5, openPositions: [], closedFills: []}), {headers: {'Content-Type': 'application/json'}}))) : real(u, o);
                    try { await APEX_SYNC.pull(true); } finally { window.fetch = real; S.trades = kept; }
                  })()
                """)
                assert c_page.evaluate("S.balance") == 100000, f"{who}: APEX's record undid the matched balance"
                assert c_page.evaluate("toApex") == [100000], f"{who}: APEX is told of it, once: {c_page.evaluate('toApex')}"

                # a trade of exactly the cap goes through, a bigger one is refused with the size that fits
                assert c_page.evaluate("ticket(1)")[0] == "ALLOW", f"{who}: 1% with a 1% cap: {c_page.evaluate('ticket(1)')}"
                c_page.evaluate("TK.auto = false; OT.setLots(8); OT.render(); OT.validate()")
                big = c_page.evaluate("[PROP._state.lastPreTrade.decision, PROP._state.lastPreTrade.msg]")
                assert big[0] == "RESIZE_SUGGESTED" and "Your cap is $1,000 a trade" in big[1], f"{who}: {big}"

                # results count as they close; APEX's own do not
                c_page.wait_for_timeout(20)
                c_page.evaluate("fill(-1500)")
                c_page.evaluate("fill(-900, {id: 'apex-1', mode: 'apex', reason: 'APEX stop'})")
                assert c_page.evaluate("stands()") == [98500, 1500, "safe", 1, None], f"{who}: {c_page.evaluate('stands()')}"
                assert "App-Calculated from 1 Paper trade since" in c_page.locator("#propHudBar").inner_text()
                c_page.evaluate("fill(-2200)")
                assert c_page.evaluate("stands()") == [96300, 3700, "caution", 2, None]
                left = c_page.evaluate("ticket(1)")
                assert left[0] == "RESIZE_SUGGESTED" and "of safe room is left" in left[1], f"{who}: {left}"

                # a new day gives the daily room back; the overall loss stays
                assert c_page.evaluate("(() => { const real = Date.now; Date.now = () => real() + 864e5; try { return stands(); } finally { Date.now = real; } })()") == [96300, 0, "safe", 2, None]

                # past the firm's limit it is over, stays over after a reload, and the ticket says so
                c_page.evaluate("fill(-1400)")
                c_page.evaluate("fill(4000)")
                assert c_page.evaluate("stands()")[2:] == ["breached", 4, "daily"]
                over = c_page.evaluate("ticket(1)")
                assert over[0] == "BLOCK" and "the daily loss limit ($5,000) was reached on" in over[1], f"{who}: {over}"
                assert "This attempt is over" in strip.inner_text()
                if who == "member":                                                   # the balance and the trades reach the account before the page goes
                    c_page.wait_for_timeout(3600)
                c_page.reload(wait_until="networkidle")
                c_page.wait_for_function(ready + " && PROP.active()", timeout=15000)
                c_page.evaluate(helpers)
                assert c_page.evaluate("stands()")[2:] == ["breached", 4, "daily"], f"{who}: after a reload {c_page.evaluate('stands()')}"

                # a new attempt is asked for twice, starts clean, and puts a matched Paper account back at the challenge size
                again = c_page.locator('#propHudBar [data-prop-act="newAttempt"]')
                again.click()
                assert again.inner_text() == "Tap again to start over" and c_page.evaluate("stands()")[2] == "breached"
                again.click()
                c_page.wait_for_function("stands()[2] === 'safe'", timeout=5000)
                assert c_page.evaluate("[...stands(), S.balance]") == [100000, 0, "safe", 0, None, 100000]

                # Paper can go back to what it held before it was matched; the challenge keeps its own count
                c_page.evaluate("PROP.open('overview')")
                back = c_page.locator('#propModal [data-prop-act="paperBack"]')
                assert back.inner_text() == "Put Paper back to $9,600", f"{who}: {back.inner_text()}"
                assert ("on any of your devices" in c_page.locator("#propModal").inner_text()) == (who == "member"), f"{who}: a guest's trades stay on this device"
                back.click()
                c_page.wait_for_function("S.balance === 9600", timeout=5000)
                assert back.count() == 0 and c_page.evaluate("stands()") == [100000, 0, "safe", 0, None]
                c_page.evaluate("PROP.close()")
                assert "Paper holds $9,600, this challenge $100,000" in strip.inner_text()
                c_page.locator('#propHudBar [data-prop-act="matchPaper"]').click()
                c_page.wait_for_function("S.balance === 100000 && S.balanceSet.own === 9600", timeout=5000)

                # an open trade counts while it runs: one bad price ends nothing, a limit touched for two seconds does, even if price comes back
                c_page.evaluate(SEED_EURUSD)
                c_page.evaluate("""
                  (() => {
                    const base = otQuote; window.shift = 0;
                    otQuote = (...a) => { const q = base(...a); return Object.assign({}, q, {bid: q.bid + shift, ask: q.ask + shift}); };
                    TR.positions.push({id: 8001, symbol: 'frxEURUSD', label: 'EUR/USD', side: 'buy', volume: 10, entry: base('frxEURUSD').bid, sl: 1, tp: null, margin: 0, trail: 0, openTime: Date.now(), tf: '1m', mode: 'guided'});
                    shift = -0.0052;
                  })()
                """)
                assert c_page.evaluate("stands()")[1:3] == [5200, "danger"], f"{who}: {c_page.evaluate('stands()')}"
                c_page.evaluate("shift = 0")
                c_page.wait_for_timeout(2500)
                assert c_page.evaluate("stands()")[1:3] == [0, "safe"], f"{who}: one bad price ended the attempt"
                c_page.evaluate("shift = -0.0052")
                c_page.wait_for_function("stands()[2] === 'breached'", timeout=6000)
                c_page.evaluate("shift = 0.001")
                assert c_page.evaluate("stands()")[2:] == ["breached", 1, "daily"]
                if who == "member":                                                   # every device is told
                    c_page.wait_for_function("(async () => (await (await fetch('/api/prop/accounts', {credentials: 'same-origin'})).json()).accounts.some(a => (a.rules_config.paper_ended || {}).kind === 'daily'))()", timeout=5000)

                # a press on the bar is not lost while its numbers move
                off = c_page.locator('#propHudBar [data-prop-act="toggleOff"]')
                off.hover()
                c_page.mouse.down()
                c_page.evaluate("shift = 0.002; OT.save()")
                c_page.wait_for_timeout(300)
                c_page.mouse.up()
                c_page.wait_for_function("!PROP.active()", timeout=5000)
                c_ctx.close()
            browser.close()

        non_preview_console = [
            e for e in console_errors
            if not ("403 (Forbidden)" in e and len(preview_notify_403) > 0)
        ]
        assert not unexpected_http, f"Unexpected HTTP >=400 responses: {unexpected_http}"
        assert len(console_errors) <= len(preview_notify_403) and not non_preview_console, (
            f"Unexpected console errors: {console_errors} (preview 403s: {preview_notify_403})"
        )
        assert not page_errors, f"Uncaught page errors observed: {page_errors}"
        assert not failed_prop, f"Failed /api/prop/* requests observed: {failed_prop}"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_prop_mode_browser(tmp_path: Path) -> None:
    shot_dir = os.environ.get("PROP_SCREENSHOT_DIR", "")
    run_prop_mode_browser(str(tmp_path), shot_dir=shot_dir)


if __name__ == "__main__":
    out_dir = sys.argv[1] if len(sys.argv) > 1 else ""
    with tempfile.TemporaryDirectory(prefix="pt_prop_browser_") as tmp:
        run_prop_mode_browser(tmp, shot_dir=out_dir)
    print("ALL PROP MODE BROWSER VERIFICATION CHECKS PASSED!")
