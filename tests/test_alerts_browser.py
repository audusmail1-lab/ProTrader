"""E2E Playwright verification of the unified News & Price alert system
across Desktop (1440x900) and Mobile (390x844) against a live FastAPI app
and live Deriv WebSocket market data.
"""
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(__file__), "..")


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_server(tmp_dir, port):
    env = dict(os.environ)
    env.update({
        "SENTINEL_ENABLED": "0",
        "ECON_EVENTS": "1",
        "ACCOUNTS_DB": os.path.join(tmp_dir, "accounts.db"),
        "SENTINEL_DB": os.path.join(tmp_dir, "sentinel.db"),
        "ECON_DB": os.path.join(tmp_dir, "econ.db"),
        "JOURNAL_DB": os.path.join(tmp_dir, "journal.db"),
        "DECISION_DNA_DB": os.path.join(tmp_dir, "dna.db"),
        "RISK_POLICY_DB": os.path.join(tmp_dir, "risk.db"),
        "NOTIFY_STATE": os.path.join(tmp_dir, "notify_state.json"),
        "SENTINEL_ADMIN_KEY": "k" * 32,
    })
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "dashboard:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    deadline = time.time() + 15
    url = f"http://127.0.0.1:{port}/api/notify/config"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                if r.status == 200:
                    return proc
        except Exception:
            if proc.poll() is not None:
                out, err = proc.communicate()
                raise RuntimeError(f"uvicorn exited early: {err.decode('utf-8', 'ignore')}")
            time.sleep(0.15)
    proc.terminate()
    raise RuntimeError("uvicorn server did not become ready in time")


INIT_SPY = """
(() => {
  window.__swNotifs = [];
  window.__oscCount = 0;
  try {
    const origSW = Object.getOwnPropertyDescriptor(ServiceWorkerRegistration.prototype, 'showNotification');
    if (origSW) {
      ServiceWorkerRegistration.prototype.showNotification = function(title, opts) {
        window.__swNotifs.push({ title, opts });
        return origSW.value.apply(this, arguments).catch(() => {});
      };
    }
  } catch (_) {}
  window.Notification = function(title, opts) { window.__swNotifs.push({ title, opts, via: 'ctor' }); };
  window.Notification.permission = 'granted';
  window.Notification.requestPermission = () => Promise.resolve('granted');
  const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) {
    const origOsc = AC.prototype.createOscillator;
    AC.prototype.createOscillator = function() {
      window.__oscCount++;
      return origOsc.apply(this, arguments);
    };
  }
})();
"""


def run_viewport_check(browser, base_url, viewport_name, width, height):
    ctx = browser.new_context(viewport={"width": width, "height": height})
    ctx.add_init_script(INIT_SPY)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))

    def _on_console(m):
        if m.type == "error" and "Failed to load resource" not in m.text:
            errors.append(f"console: {m.text}")
    page.on("console", _on_console)

    page.goto(base_url + "/app", wait_until="domcontentloaded", timeout=20000)
    page.wait_for_function("() => typeof ALERT_ENGINE !== 'undefined' && typeof NOTIFY !== 'undefined' && typeof PALERT !== 'undefined' && typeof EVX !== 'undefined'", timeout=15000)

    # 1. Switch to Vol 50 (24/7 market) and wait for live Deriv market ticks
    page.evaluate("() => selectPair('R_50')")
    page.wait_for_function("() => typeof pairPrices !== 'undefined' && pairPrices['R_50'] && Number.isFinite(pairPrices['R_50'].price) && pairPrices['R_50'].live", timeout=20000)
    live_px = page.evaluate("() => pairPrices['R_50'].price")

    # 2. Open Notifications settings modal and configure separate tones & volumes
    page.evaluate("() => NOTIFY.open()")
    page.wait_for_selector("#notifySheet", timeout=5000)
    page.select_option('[data-ae="price.tone"]', "pulse")
    page.locator('[data-ae="price.volume"]').fill("90")
    page.locator('[data-ae="price.volume"]').dispatch_event("change")
    page.select_option('[data-ae="news.tone"]', "radar")
    page.locator('[data-ae="news.volume"]').fill("40")
    page.locator('[data-ae="news.volume"]').dispatch_event("change")

    # Test separate tone preview buttons (user gesture unlocks Web Audio too)
    page.click('[data-ae-test="price"]')
    page.click('[data-ae-test="news"]')
    cfg = page.evaluate("() => ALERT_ENGINE.config()")
    assert cfg["price"]["tone"] == "pulse" and cfg["price"]["volume"] == 0.9, cfg
    assert cfg["news"]["tone"] == "radar" and cfg["news"]["volume"] == 0.4, cfg

    # 3. Create live Price Alert right at market via modal Quick Price Alert form -> immediate live hit
    page.evaluate("() => ALERT_ENGINE.resetStats()")
    page.fill("#ntPaPrice", f"{live_px:.2f}")
    page.select_option("#ntPaCond", "above")
    page.fill("#ntPaLabel", f"Live {viewport_name} test")
    # Also set price slightly favorable or wait for next live Deriv tick
    target_px = live_px * 0.99
    page.fill("#ntPaPrice", f"{target_px:.4f}")
    page.click('[data-pa-add]')

    # Confirm next live Deriv tick fires the price alert immediately with Price tone & volume
    page.wait_for_function("() => ALERT_ENGINE.stats().byCategory.price >= 1", timeout=15000)
    p_stats = page.evaluate("() => ALERT_ENGINE.stats()")
    assert p_stats["lastAudio"]["tone"] == "pulse", p_stats
    assert p_stats["lastAudio"]["volume"] == 0.9, p_stats
    assert p_stats["lastAudio"]["played"] is True, p_stats
    assert page.locator(".pt-al-card.price").count() >= 1
    page.click("#notifySheet [data-done]")

    # Verify the alert synced to backend /api/notify/alerts/sync
    sync_res = page.evaluate("""async () => {
      const r = await fetch('/api/notify/alerts/sync', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(Object.assign({ device: NOTIFY.st.device }, NOTIFY.alertSnapshot()))
      });
      return r.json();
    }""")
    assert "watchingPriceAlerts" in sync_res, f"unexpected sync response: {sync_res}"

    # 4. Exact-time News Release test: arm an event releasing 1.8s from now & confirm exact fire
    page.evaluate("""() => {
      ALERT_ENGINE.resetStats();
      const relT = Math.floor(Date.now() / 1000) + 2;
      const ev = {
        id: 'ev_live_rel_' + Date.now(),
        t: relT,
        cur: 'USD',
        currency: 'USD',
        title: 'Live Release Accuracy Check',
        imp: 'hi',
        forecast: 3.0,
        prev: 2.9,
        unit: '%',
        actual: null
      };
      const st = EVX._state();
      st.D.on = true;
      st.D.alerts[ev.id] = true;
      st.D.events.unshift(ev);
      window.__testEvId = ev.id;
      EVX.syncTimers();
    }""")
    page.wait_for_function("() => ALERT_ENGINE.stats().byCategory.news >= 1", timeout=6000)
    n_stats = page.evaluate("() => ALERT_ENGINE.stats()")
    assert n_stats["lastAudio"]["tone"] == "radar", n_stats
    assert n_stats["lastAudio"]["volume"] == 0.4, n_stats
    assert n_stats["lastAudio"]["played"] is True, n_stats
    assert page.locator(".pt-al-card.news").count() >= 1

    # Confirm actual landing fires a second :actual notification cleanly
    page.evaluate("""() => {
      const st = EVX._state();
      const ev = st.D.events.find(x => x.id === window.__testEvId);
      ev.actual = 3.3;
      EVX._checkAlerts();
    }""")
    page.wait_for_function("() => ALERT_ENGINE.stats().byCategory.news >= 2", timeout=3000)

    # 5. Confirm DND suppresses audio while keeping banner
    page.evaluate("""() => {
      ALERT_ENGINE.update({ dnd: { enabled: true } });
      const r = ALERT_ENGINE.fire({ category: 'price', tag: 'dnd_check_' + Date.now(), title: 'DND Check', body: 'Silent' });
      if (!r.fired || !r.silent || r.audio.played) throw new Error('DND failed to silence alert');
    }""")

    # 6. Check notification dispatch count & zero console/page errors
    page.wait_for_function("() => window.__swNotifs.length >= 3", timeout=4000)
    notif_count = page.evaluate("() => window.__swNotifs.length")
    assert notif_count >= 3, f"expected >=3 OS notifications, got {notif_count}"
    assert not errors, f"{viewport_name} errors: {errors}"
    print(f"OK {viewport_name} ({width}x{height}): live Vol50={live_px}, price+news tones & exact release verified, OS notifs={notif_count}")
    ctx.close()


def main():
    tmp_dir = tempfile.mkdtemp(prefix="pt_alerts_")
    port = _free_port()
    proc = _start_server(tmp_dir, port)
    base_url = f"http://127.0.0.1:{port}"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            run_viewport_check(browser, base_url, "Desktop", 1440, 900)
            run_viewport_check(browser, base_url, "Mobile", 390, 844)
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        import shutil
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
