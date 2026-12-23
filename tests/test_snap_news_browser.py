"""End-to-end Playwright browser verification for:
  1. Full-Workspace Snapshot (multi-chart panes + markups + workspace_state restore)
  2. Auto-Updating Economic News (/api/events/pulse) & two-sided scenario trade
     projections under "What it means for XAU/USD"

Run: python3 tests/test_snap_news_browser.py [screenshot-dir]
"""
from __future__ import annotations

import hashlib
import os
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

    with tempfile.TemporaryDirectory(prefix="pt_snap_news_") as tmp:
        port = _free_port()
        acc_db = os.path.join(tmp, "accounts.db")
        comm_db = os.path.join(tmp, "community.db")
        snap_dir = os.path.join(tmp, "snapshots")
        econ_db = os.path.join(tmp, "econ.db")
        env = os.environ.copy()
        env.update({
            "ACCOUNTS_DB": acc_db,
            "COMMUNITY_DB": comm_db,
            "COMMUNITY_SNAPSHOT_DIR": snap_dir,
            "ECON_EVENTS": "1",
            "ECON_DB": econ_db,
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
                    with urllib.request.urlopen(f"{base}/api/events/pulse", timeout=1) as r:
                        if r.status == 200:
                            break
                except Exception:
                    time.sleep(0.2)
            else:
                proc.terminate()
                _, err = proc.communicate(timeout=5)
                raise RuntimeError(f"Server failed to boot:\n{err.decode()}")

            session_token = _seed_teacher_session(acc_db)
            errors: list[str] = []

            with sync_playwright() as p:
                browser = p.chromium.launch()
                ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
                ctx.add_cookies([{"name": "pt_session", "value": session_token, "domain": "127.0.0.1", "path": "/"}])
                page = ctx.new_page()
                page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
                page.add_init_script(ISOLATE_FEED)

                page.goto(f"{base}/app", wait_until="networkidle", timeout=20000)
                page.wait_for_timeout(1200)
                page.wait_for_function("typeof CH !== 'undefined' && CH.ready && typeof COMMUNITY !== 'undefined' && typeof EVX !== 'undefined' && EVX.on", timeout=15000)

                # Populate XAU/USD candles + switch to 2-chart split layout to verify full-workspace snapshot!
                page.evaluate("""
                  (() => {
                    const gran = 900, n = 80, t0 = Math.floor(Date.now()/1000/gran)*gran - n*gran;
                    let p = 3700;
                    const cdles = Array.from({length: n}, (_, i) => {
                      const o = p, c = +(o + Math.sin(i/6)*2.4).toFixed(2); p = c;
                      return { time: t0 + i*gran, open: o, close: c, high: +(Math.max(o,c)+1.1).toFixed(2), low: +(Math.min(o,c)-1.1).toFixed(2), vol: 100 };
                    });
                    S.sym = 'frxXAUUSD'; S.symLabel = 'XAU/USD'; S.dp = 2; S.tf = '15m';
                    S.candles = cdles;
                    S.candleProvenance = { symbol: S.sym, timeframe: S.tf, source: 'Deriv', observedAt: Date.now()/1000, baseTime: cdles.at(-1).time, needsRefresh: false };
                    putQuote('frxXAUUSD', cdles.at(-1).close, 0.35, 'Deriv', true);
                    CH.sig = ''; drawChart(); runPatternScanner(); updateTopbar();
                  })()
                """)
                page.wait_for_timeout(450)

                # 1a. Capture Single-Pane Full-Workspace Snapshot (exact DOM + Chart + Right Panel!)
                single_snap = page.evaluate("""
                  (async () => {
                    const localSnap = await COMMUNITY.captureWorkspaceSnapshot({ stripOrders: true, fullWorkspace: true });
                    return { mode: localSnap.capture_mode, w: localSnap.width, h: localSnap.height, url: localSnap.dataUrl };
                  })()
                """)
                assert single_snap["mode"] == "full_dom_workspace", f"Expected full_dom_workspace capture mode, got: {single_snap['mode']}"
                assert single_snap["w"] >= 1000 and single_snap["h"] >= 600, f"Unexpected snapshot dimensions: {single_snap['w']}x{single_snap['h']}"
                if shot_dir:
                    import base64 as _b64
                    # Also render the captured dataUrl into a PNG file so we can inspect it directly
                    png_b64 = page.evaluate("""
                      async (u) => {
                        const img = new Image();
                        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = u; });
                        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
                        c.getContext('2d').drawImage(img, 0, 0);
                        return c.toDataURL('image/png').split(',')[1];
                      }
                    """, single_snap["url"])
                    with open(os.path.join(shot_dir, "actual_captured_workspace_snapshot.png"), "wb") as _f:
                        _f.write(_b64.b64decode(png_b64))

                # 1b. Switch to 2h split layout, Capture Full-Workspace Snapshot (2 panes!) & verify workspace_state round-trip restore
                page.evaluate("if (typeof MULTICHART !== 'undefined') MULTICHART.setLayout('2h');")
                page.wait_for_timeout(400)
                snap_res = page.evaluate("""
                  (async () => {
                    const localSnap = await COMMUNITY.captureWorkspaceSnapshot({ stripOrders: true, fullWorkspace: true });
                    const r = await fetch('/api/community/snapshots', {
                      method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'},
                      body: JSON.stringify({
                        image_base64: localSnap.dataUrl, symbol: localSnap.symbol, timeframe: localSnap.timeframe,
                        theme: localSnap.theme, width: localSnap.width, height: localSnap.height,
                        drawings_count: localSnap.drawings_count, indicators: localSnap.indicators,
                        workspace_state: localSnap.workspace_state, visibility: 'public'
                      })
                    });
                    const saved = await r.json();
                    return { mode: localSnap.capture_mode, localPanes: localSnap.panes_count, savedId: saved.id, savedPanes: saved.panes_count, hasWs: saved.has_workspace_state, wsLayout: localSnap.workspace_state.layout, b64Len: localSnap.dataUrl.length };
                  })()
                """)
                assert snap_res["mode"] == "full_dom_workspace", f"Expected full_dom_workspace: {snap_res}"
                assert snap_res["localPanes"] == 2 and snap_res["savedPanes"] == 2, f"Expected 2 panes captured: {snap_res}"
                assert snap_res["hasWs"] is True and snap_res["wsLayout"] == "2h"

                # Reset to single chart, then restore snapshot by ID -> layout must restore back to '2h'!
                page.evaluate("MULTICHART.setLayout('1')")
                assert page.evaluate("MULTICHART.layout()") == "1"
                restored = page.evaluate(f"COMMUNITY.restoreSnapshotById('{snap_res['savedId']}')")
                assert restored is True
                assert page.evaluate("MULTICHART.layout()") == "2h", "Workspace snapshot restore did not restore 2h split layout!"

                # 2. Open News modal on XAU/USD -> verify auto-updating badge + two-sided scenario projections!
                page.evaluate("EVX.open('news')")
                page.locator("#evx:not([hidden])").wait_for(state="visible", timeout=8000)
                page.locator("#evx [data-k='liveAge']").wait_for(state="visible", timeout=5000)
                assert "Auto-updating" in page.locator("#evx [data-k='liveAge']").inner_text()

                # Verify side panel "What it means for XAU/USD" has two-sided scenarios + probabilistic note
                side_txt = page.locator("#evx [data-k='side']").inner_text()
                assert "what it means for xau/usd" in side_txt.lower(), f"Missing XAU/USD panel: {side_txt[:200]}"
                assert "XAU/USD is likely to face downward pressure" in side_txt or "XAU/USD is likely to gain" in side_txt
                assert "probabilistic" in side_txt.lower()

                # Verify pure scenario helper for US CPI & Unemployment Rate on XAU/USD
                sc_check = page.evaluate("""
                  (() => {
                    const cpi = EVX._scenarios({ cur: ['USD'], topics: ['infl'], title: 'US CPI' }, 'frxXAUUSD');
                    const unemp = EVX._scenarios({ cur: ['USD'], topics: ['jobs'], title: 'US Unemployment Rate' }, 'frxXAUUSD');
                    return { cpi, unemp };
                  })()
                """)
                assert sc_check["cpi"]["scenarios"][0]["dir"] == "dn"
                assert "hotter than expected" in sc_check["cpi"]["scenarios"][0]["condition"]
                assert sc_check["cpi"]["scenarios"][1]["dir"] == "up"
                assert "cooler than expected" in sc_check["cpi"]["scenarios"][1]["condition"]
                # Inverted labor: higher unemployment -> XAU/USD likely to gain!
                assert sc_check["unemp"]["scenarios"][0]["dir"] == "up"
                assert sc_check["unemp"]["scenarios"][1]["dir"] == "dn"

                # 3. Simulate a brand-new US CPI news release landing in econ.db -> auto-pulse updates UI with ZERO manual refresh!
                now_i = int(time.time())
                con = sqlite3.connect(econ_db)
                with con:
                    con.execute(
                        "INSERT INTO articles(id, src, kind, t, title, descr, link, cur, topics, imp, event_id, fetched) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                        ("live_cpi_auto_1", "bls", "data", now_i - 5, "US CPI Consumer Price Index — Live Release", "Official BLS Consumer Price Index inflation update.", "https://www.bls.gov/cpi/", "USD", '["infl"]', "hi", None, float(now_i)),
                    )
                con.close()

                # Trigger pulse check (runs automatically every 10-20s in live timer)
                page.evaluate("EVX.checkPulse()")
                page.locator("#evx .badge-new").first.wait_for(state="visible", timeout=8000)
                # Expand the newly arrived CPI item (if in Pro mode) so we verify its two-sided XAU/USD scenarios too
                pro_btn = page.locator("#evx button[data-nopen='live_cpi_auto_1']")
                if pro_btn.count() > 0:
                    pro_btn.first.click()
                    page.wait_for_timeout(150)
                board_txt = page.locator("#evx [data-k='board']").inner_text()
                assert "US CPI Consumer Price Index" in board_txt
                assert "If US CPI" in board_txt and "hotter than expected" in board_txt and "cooler than expected" in board_txt
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "news_auto_update_xau_scenarios.png"))

                # 4. Switch to Pro -> Events tab: verify auto-updating badge, live forecast/actual update, and side panel sync!
                page.click("#evx [data-mode='pro']")
                page.click("#evx [data-tab='events']")
                page.locator("#evx [data-k='liveAge']").wait_for(state="visible", timeout=5000)
                assert "Auto-updating" in page.locator("#evx [data-k='liveAge']").inner_text()

                # Simulate FairEconomy + Biquote updating PPI forecast/actual and adding Retail Sales in econ.db
                con = sqlite3.connect(econ_db)
                with con:
                    con.execute(
                        "UPDATE events SET forecast=-0.1, forecast_by='FairEconomy consensus', prev=0.3, prev_by='BLS data API', actual=-0.1, actual_by='BLS data API', updated=?, t=? WHERE id='us-ppi-20261215'",      # moved to tomorrow, so the test does not go stale
                        (float(now_i + 10), now_i + 86400),
                    )
                    con.execute(
                        "UPDATE events SET forecast=-0.4, forecast_by='FairEconomy consensus', prev=1.1, prev_by='FairEconomy calendar', updated=?, t=? WHERE id='us-impx-20261217'",
                        (float(now_i + 10), now_i + 2 * 86400),
                    )
                con.close()
                page.evaluate("EVX.checkPulse()")
                page.wait_for_timeout(400)
                ev_board = page.locator("#evx [data-k='board']").inner_text()
                assert "-0.1%" in ev_board and "-0.4%" in ev_board and "1.1%" in ev_board, f"Expected live synced forecast/prev in Events board: {ev_board[:300]}"
                assert "UPDATED" in ev_board, "Expected UPDATED badge on refreshed event row"

                # Click US Producer Price Index -> right panel MUST immediately update from US import prices to US PPI!
                ppi_row = page.locator("#evx [data-ev='us-ppi-20261215']")
                if ppi_row.count() > 0:
                    ppi_row.first.click()
                    page.wait_for_timeout(200)
                    side_after = page.locator("#evx [data-k='side']").inner_text()
                    assert "US PPI" in side_after, f"Expected side panel to sync to clicked US PPI event: {side_after[:250]}"
                if shot_dir:
                    page.screenshot(path=os.path.join(shot_dir, "events_live_auto_sync.png"))

                browser.close()

            assert not errors, f"Page errors: {errors}"
            print("ALL WORKSPACE SNAPSHOT & NEWS AUTO-UPDATE/SCENARIO BROWSER CHECKS PASSED!")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    main()
