/* Trust, Sessions, Privacy & In-App Support Module (Tasks 2.2, 2.4, 2.5).
 * Exposes window.ProTraderTrust (and CommonJS module.exports):
 *  - renderSessionsPanel(container): list /api/account/sessions, revoke one / revoke all
 *  - renderPrivacyPanel(container): /privacy link, AI disclosures, emotional-state
 *    consent toggle, Export My Data, confirmed Delete My Data
 *  - renderSupportPanel(container) & openSupportDrawer(): /api/status live pills,
 *    strictly allowlisted Copy Diagnostics (zero secrets/keys/balances),
 *    rate-limited Report Bug/Issue form, concise FAQ.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ProTraderTrust = api;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  'use strict';

  const REPORT_COOLDOWN_MS = 15000;
  const ALLOWED_DIAG_KEYS = Object.freeze([
    'appVersion', 'userAgent', 'viewport', 'online', 'language',
    'timezone', 'activeMode', 'symbol', 'timeframe', 'statusPills', 'timestamp',
  ]);
  const FAQ_ITEMS = Object.freeze([
    {
      q: 'What is the difference between Paper and cTrader Demo?',
      a: 'Paper runs inside your PROTrader workspace using simulated fills. cTrader Demo routes orders you confirm to your own connected cTrader demo broker account.',
    },
    {
      q: 'Why does Decision DNA need 20 closed reviewed trades?',
      a: 'Small samples produce noisy behavioural conclusions. Per-trade process reviews work right away, while aggregate DNA profiles unlock honestly at 20 closed reviewed trades per mode.',
    },
    {
      q: 'Why does Oracle show Weekend Study Mode?',
      a: 'Forex, metals, and stock indices close over the weekend. Weekend Study Mode lets you study the last completed trading session without mistaking a closed market for a broken feed.',
    },
    {
      q: 'What data is sent to AI providers?',
      a: 'ARIA and Oracle send only your questions and chart context — never your name, email, balances, positions, or journal. See /privacy for full provider disclosures.',
    },
  ]);

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let lastReportAt = 0;
  let lastStatusCache = null;

  function getDoc() { return root && root.document ? root.document : null; }
  function getFetch() { return typeof root?.fetch === 'function' ? root.fetch.bind(root) : null; }

  async function req(url, opts = {}) {
    const f = getFetch();
    if (!f) throw new Error('Network unavailable');
    const init = { credentials: 'same-origin', cache: 'no-store', ...opts };
    if (init.body && typeof init.body === 'object') {
      init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
      init.body = JSON.stringify(init.body);
    }
    const r = await f(url, init);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(data.detail || data.error || data.message || `Request failed (${r.status})`);
      err.status = r.status;
      throw err;
    }
    return data;
  }

  function injectStyle() {
    const doc = getDoc();
    if (!doc || !doc.head || doc.getElementById('ptTrustStyle')) return;
    const s = doc.createElement('style');
    s.id = 'ptTrustStyle';
    s.textContent = `
      .pt-trust-card{border:1px solid var(--bd,rgba(148,163,184,.25));border-radius:12px;padding:14px;background:var(--bg-2,rgba(15,23,42,.45));color:var(--tx-1,#f8fafc);display:grid;gap:10px;font-size:13px}
      .pt-trust-h{margin:0;font-size:15px;font-weight:800}
      .pt-trust-sub{margin:0;font-size:12px;color:var(--tx-3,#94a3b8);line-height:1.45}
      .pt-trust-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.2))}
      .pt-trust-pills{display:flex;flex-wrap:wrap;gap:6px}
      .pt-trust-pill{font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;border:1px solid rgba(148,163,184,.35)}
      .pt-trust-pill.ok{background:rgba(34,197,94,.16);border-color:rgba(34,197,94,.5);color:#86efac}
      .pt-trust-pill.bad{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.5);color:#fca5a5}
      .pt-trust-btn{border:1px solid rgba(59,130,246,.5);background:rgba(59,130,246,.16);color:inherit;border-radius:8px;padding:7px 11px;font-size:12px;font-weight:700;cursor:pointer}
      .pt-trust-btn.danger{border-color:rgba(239,68,68,.55);background:rgba(239,68,68,.16);color:#fca5a5}
      .pt-trust-btn.quiet{border-color:rgba(148,163,184,.35);background:transparent}
      .pt-trust-btn:disabled{opacity:.5;cursor:default}
      [data-theme="light"] .pt-trust-pill.ok{color:#166534}[data-theme="light"] .pt-trust-pill.bad,[data-theme="light"] .pt-trust-btn.danger{color:#991b1b}
      .pt-trust-in,.pt-trust-ta,.pt-trust-sel{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid var(--bd,rgba(148,163,184,.3));background:var(--bg-1,#0f172a);color:inherit;font-size:13px}
      .pt-trust-msg{font-size:12px;padding:7px 9px;border-radius:8px;background:rgba(59,130,246,.12)}
      .pt-trust-msg.err{background:rgba(239,68,68,.14);color:#fca5a5}
      .pt-trust-drawer-bg{position:fixed;inset:0;z-index:9910;background:rgba(2,6,23,.72);display:flex;justify-content:flex-end}
      .pt-trust-drawer{width:100%;max-width:440px;height:100%;overflow-y:auto;background:var(--bg-1,#0f172a);color:var(--tx-1,#f8fafc);padding:16px;box-sizing:border-box;border-left:1px solid var(--bd,rgba(148,163,184,.25));display:grid;gap:12px;align-content:start}
      .pt-trust-faq details{border-top:1px solid var(--bd,rgba(148,163,184,.18));padding:7px 0}
      .pt-trust-faq summary{cursor:pointer;font-weight:700;font-size:12px}
      .pt-trust-faq p{margin:6px 0 0;font-size:12px;color:var(--tx-3,#94a3b8);line-height:1.45}
    `;
    doc.head.appendChild(s);
  }

  /* ── Strictly Allowlisted Diagnostics (ZERO secrets, tokens, keys, balances, emails) ── */
  function buildDiagnostics(extra = {}) {
    const nav = root?.navigator || {};
    const scr = root?.screen || {};
    const winW = root?.innerWidth || scr.width || null;
    const winH = root?.innerHeight || scr.height || null;
    let tz = 'UTC';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) {}

    const raw = {
      appVersion: typeof extra.appVersion === 'string' ? extra.appVersion.slice(0, 32) : 'v2.1',
      userAgent: String(extra.userAgent || nav.userAgent || 'unknown').slice(0, 180),
      viewport: extra.viewport || (winW && winH ? `${winW}x${winH}` : 'unknown'),
      online: typeof extra.online === 'boolean' ? extra.online : (typeof nav.onLine === 'boolean' ? nav.onLine : true),
      language: String(extra.language || nav.language || 'en').slice(0, 24),
      timezone: String(extra.timezone || tz).slice(0, 64),
      activeMode: String(extra.activeMode || (root?.CTR?.routing?.() ? 'demo' : 'paper')).slice(0, 24),
      symbol: String(extra.symbol || root?.S?.sym || '').slice(0, 32),
      timeframe: String(extra.timeframe || root?.S?.tf || '').slice(0, 16),
      statusPills: extra.statusPills || (lastStatusCache ? {
        marketFeed: Boolean(lastStatusCache.marketFeed),
        ai: Boolean(lastStatusCache.ai),
        ctrader: Boolean(lastStatusCache.ctrader),
        mt5: Boolean(lastStatusCache.mt5),
        storagePersistent: Boolean(lastStatusCache.storagePersistent),
      } : null),
      timestamp: new Date().toISOString(),
    };

    // Enforce strict allowlist: drop any unexpected/sensitive keys even if passed in `extra`
    const out = {};
    for (const key of ALLOWED_DIAG_KEYS) out[key] = raw[key];
    return out;
  }

  /* ── Task 2.2: Sessions & Devices Panel ── */
  async function renderSessionsPanel(container) {
    const doc = getDoc();
    const el = typeof container === 'string' ? doc?.getElementById(container) || doc?.querySelector(container) : container;
    if (!el) return null;
    injectStyle();
    el.innerHTML = '<div class="pt-trust-card"><h3 class="pt-trust-h">Sessions &amp; Devices</h3><p class="pt-trust-sub">Loading active sessions…</p></div>';

    let sessions = [];
    let errMsg = '';
    try {
      const data = await req('/api/account/sessions');
      sessions = Array.isArray(data.sessions) ? data.sessions : [];
    } catch (e) {
      errMsg = e.status === 401 ? 'Sign in with your Academy account to manage active sessions.' : e.message;
    }

    const fmtTs = ts => ts ? new Date(ts * 1000).toLocaleString() : '—';
    el.innerHTML = `<div class="pt-trust-card" data-pt-sessions>
      <h3 class="pt-trust-h">Sessions &amp; Devices</h3>
      <p class="pt-trust-sub">Review browsers signed into your PROTrader account and revoke any device you no longer recognize.</p>
      ${errMsg ? `<div class="pt-trust-msg err">${esc(errMsg)}</div>` : ''}
      ${sessions.map(s => `
        <div class="pt-trust-row" data-session-id="${esc(s.session_id)}">
          <div>
            <strong>${esc(s.agent || 'Browser session')}</strong> ${s.current ? '<span class="pt-trust-pill ok">Current</span>' : ''}
            <div class="pt-trust-sub">IP: ${esc(s.ip_hint || '—')} · Last active: ${esc(fmtTs(s.last_seen || s.created))}</div>
          </div>
          ${s.current ? '' : `<button type="button" class="pt-trust-btn danger" data-pt-revoke="${esc(s.session_id)}">Revoke</button>`}
        </div>
      `).join('')}
      ${!errMsg && !sessions.length ? '<p class="pt-trust-sub">No active sessions found.</p>' : ''}
      ${!errMsg && sessions.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="pt-trust-btn quiet" data-pt-revoke-others>Revoke all other devices</button>
        <button type="button" class="pt-trust-btn danger" data-pt-revoke-all>Sign out everywhere</button>
      </div>` : ''}
      <div data-pt-sess-status></div>
    </div>`;

    if (!el._ptSessBound) {
      el._ptSessBound = true;
      el.addEventListener('click', async ev => {
        const btn = ev.target?.closest?.('button');
        if (!btn) return;
        const statusEl = el.querySelector('[data-pt-sess-status]');
        try {
          if (btn.dataset.ptRevoke) {
            btn.disabled = true;
            await req('/api/account/sessions/' + encodeURIComponent(btn.dataset.ptRevoke), { method: 'DELETE' });
            await renderSessionsPanel(el);
          } else if (btn.hasAttribute('data-pt-revoke-others')) {
            btn.disabled = true;
            await req('/api/account/sessions/revoke-all', { method: 'POST', body: { includeCurrent: false } });
            await renderSessionsPanel(el);
          } else if (btn.hasAttribute('data-pt-revoke-all')) {
            btn.disabled = true;
            await req('/api/account/sessions/revoke-all', { method: 'POST', body: { includeCurrent: true } });
            await renderSessionsPanel(el);
          }
        } catch (e) {
          btn.disabled = false;
          if (statusEl) statusEl.innerHTML = `<div class="pt-trust-msg err">${esc(e.message)}</div>`;
        }
      });
    }
    return sessions;
  }

  /* ── Task 2.4: Privacy & Data Controls Panel ── */
  async function renderPrivacyPanel(container) {
    const doc = getDoc();
    const el = typeof container === 'string' ? doc?.getElementById(container) || doc?.querySelector(container) : container;
    if (!el) return null;
    injectStyle();

    let consent = false;
    let signedIn = true;
    try {
      const data = await req('/api/account/privacy-consent');
      consent = Boolean(data.emotional_consent || data.emotionalConsent);
      if (root?.ProTraderDNA?.setEmotionalConsent) root.ProTraderDNA.setEmotionalConsent(consent);
    } catch (e) {
      if (e.status === 401) signedIn = false;
    }

    el.innerHTML = `<div class="pt-trust-card" data-pt-privacy>
      <h3 class="pt-trust-h">Privacy &amp; Data Controls</h3>
      <p class="pt-trust-sub">
        AI analysis may use <b>Anthropic Claude</b> (promotional API credits; inputs not used for training by default),
        <b>Google Gemini</b> (free tier may be used by Google to improve its products), or <b>ElevenLabs</b> (Oracle voice).
        Personal account details, balances, and journals are never sent to AI models.
        <a href="/privacy" target="_blank" rel="noopener" style="color:#93c5fd">Read Privacy Policy (/privacy)</a>.
      </p>
      <div class="pt-trust-row">
        <div>
          <strong>Emotional-state tagging consent</strong>
          <div class="pt-trust-sub">Allow storing optional pre-trade emotional tags in Decision DNA. Off by default.</div>
        </div>
        <button type="button" class="pt-trust-btn${consent ? '' : ' quiet'}" data-pt-consent="${consent ? '0' : '1'}" ${!signedIn ? 'disabled' : ''}>${consent ? 'Enabled' : 'Disabled'}</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="pt-trust-btn" data-pt-export ${!signedIn ? 'disabled' : ''}>Export My Data (JSON)</button>
      </div>
      <div class="pt-trust-row" style="flex-direction:column;align-items:stretch;gap:8px">
        <strong>Delete My Data</strong>
        <span class="pt-trust-sub">Permanently deletes your workspace, Decision DNA history, broker tokens, and active sessions on this app. Type <b>DELETE</b> to confirm.</span>
        <div style="display:flex;gap:8px">
          <input class="pt-trust-in" data-pt-del-input placeholder="Type DELETE" ${!signedIn ? 'disabled' : ''} />
          <button type="button" class="pt-trust-btn danger" data-pt-delete ${!signedIn ? 'disabled' : ''}>Delete My Data</button>
        </div>
      </div>
      ${!signedIn ? '<div class="pt-trust-msg">Sign in with your Academy account to manage consent, export, or delete saved data.</div>' : ''}
      <div data-pt-priv-status></div>
    </div>`;

    if (!el._ptPrivBound) {
      el._ptPrivBound = true;
      el.addEventListener('click', async ev => {
        const btn = ev.target?.closest?.('button');
        if (!btn) return;
        const statusEl = el.querySelector('[data-pt-priv-status]');
        const say = (msg, isErr) => { if (statusEl) statusEl.innerHTML = `<div class="pt-trust-msg${isErr ? ' err' : ''}">${esc(msg)}</div>`; };
        try {
          if (btn.hasAttribute('data-pt-consent')) {
            const want = btn.dataset.ptConsent === '1';
            btn.disabled = true;
            const res = await req('/api/account/privacy-consent', { method: 'POST', body: { emotional_consent: want, emotionalConsent: want } });
            const nextVal = Boolean(res.emotional_consent ?? res.emotionalConsent ?? want);
            if (root?.ProTraderDNA?.setEmotionalConsent) root.ProTraderDNA.setEmotionalConsent(nextVal);
            await renderPrivacyPanel(el);
          } else if (btn.hasAttribute('data-pt-export')) {
            btn.disabled = true;
            const exported = await req('/api/account/export');
            const blob = typeof Blob === 'function' ? new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' }) : null;
            if (blob && root?.URL?.createObjectURL && doc?.createElement) {
              const a = doc.createElement('a');
              a.href = root.URL.createObjectURL(blob);
              a.download = 'protrader-data-export.json';
              doc.body.appendChild(a);
              a.click();
              a.remove();
            }
            btn.disabled = false;
            say('Data export ready.');
          } else if (btn.hasAttribute('data-pt-delete')) {
            const val = (el.querySelector('[data-pt-del-input]')?.value || '').trim();
            if (val !== 'DELETE') return say('Type DELETE in all caps to confirm account data deletion.', true);
            btn.disabled = true;
            const res = await req('/api/account/data', { method: 'DELETE', body: { confirm: 'DELETE' } });
            const idp = res.idpDeleteUrl ? ` To also delete your Academy login, visit ${res.idpDeleteUrl}.` : '';
            say('Your PROTrader app data has been deleted.' + idp, false);
          }
        } catch (e) {
          btn.disabled = false;
          say(e.message, true);
        }
      });
    }
    return { signedIn, consent };
  }

  /* ── Task 2.5: In-App Support & System Status ── */
  async function fetchStatus() {
    try {
      lastStatusCache = await req('/api/status');
      return lastStatusCache;
    } catch (_) {
      return null;
    }
  }

  async function renderSupportPanel(container) {
    const doc = getDoc();
    const el = typeof container === 'string' ? doc?.getElementById(container) || doc?.querySelector(container) : container;
    if (!el) return null;
    injectStyle();

    const st = await fetchStatus();
    const pill = (label, ok) => `<span class="pt-trust-pill ${ok === true ? 'ok' : ok === false ? 'bad' : ''}">${esc(label)}: ${ok === true ? 'OK' : ok === false ? 'Degraded' : 'Unknown'}</span>`;

    el.innerHTML = `<div class="pt-trust-card" data-pt-support>
      <h3 class="pt-trust-h">System Status &amp; Support</h3>
      <div class="pt-trust-pills" data-pt-status-pills>
        ${pill('Market Feed', st?.marketFeed)}
        ${pill('ARIA AI', st?.ai)}
        ${pill('cTrader', st?.ctrader)}
        ${pill('MT5 Bridge', st?.mt5)}
        ${pill('Persistent Disk', st?.storagePersistent)}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="pt-trust-btn quiet" data-pt-copy-diag>Copy Redacted Diagnostics</button>
        <button type="button" class="pt-trust-btn quiet" data-pt-refresh-status>Refresh Status</button>
      </div>
      <form data-pt-bug-form style="display:grid;gap:8px">
        <strong style="font-size:13px">Report a Bug or Issue</strong>
        <select class="pt-trust-sel" name="category">
          <option value="bug">Bug / UI issue</option>
          <option value="data">Market feed / chart data</option>
          <option value="broker">cTrader / MT5 broker issue</option>
          <option value="feature">Feature request</option>
          <option value="other">Other</option>
        </select>
        <textarea class="pt-trust-ta" name="message" rows="3" maxlength="1500" placeholder="Describe what happened and what you expected (never include passwords or API keys)…"></textarea>
        <label style="font-size:12px;display:flex;align-items:center;gap:6px"><input type="checkbox" name="includeDiag" checked /> Attach redacted technical diagnostics (zero secrets/balances)</label>
        <button type="submit" class="pt-trust-btn" data-pt-send-report>Send Report</button>
      </form>
      <div data-pt-sup-status></div>
      <div class="pt-trust-faq">
        <strong style="font-size:13px">Quick FAQ</strong>
        ${FAQ_ITEMS.map(item => `<details><summary>${esc(item.q)}</summary><p>${esc(item.a)}</p></details>`).join('')}
      </div>
    </div>`;

    if (!el._ptSupBound) {
      el._ptSupBound = true;
      el.addEventListener('click', async ev => {
        const btn = ev.target?.closest?.('button');
        if (!btn) return;
        const statusEl = el.querySelector('[data-pt-sup-status]');
        if (btn.hasAttribute('data-pt-copy-diag')) {
          const text = JSON.stringify(buildDiagnostics(), null, 2);
          let copied = false;
          try {
            if (root?.navigator?.clipboard?.writeText) {
              await root.navigator.clipboard.writeText(text);
              copied = true;
            }
          } catch (_) {}
          if (statusEl) statusEl.innerHTML = `<div class="pt-trust-msg">${copied ? 'Redacted diagnostics copied to clipboard.' : 'Diagnostics prepared (clipboard unavailable in this browser).'}</div>`;
        } else if (btn.hasAttribute('data-pt-refresh-status')) {
          await renderSupportPanel(el);
        }
      });

      el.addEventListener('submit', async ev => {
        const form = ev.target?.closest?.('[data-pt-bug-form]');
        if (!form) return;
        ev.preventDefault();
        const statusEl = el.querySelector('[data-pt-sup-status]');
        const say = (msg, isErr) => { if (statusEl) statusEl.innerHTML = `<div class="pt-trust-msg${isErr ? ' err' : ''}">${esc(msg)}</div>`; };
        const now = Date.now();
        if (now - lastReportAt < REPORT_COOLDOWN_MS) {
          return say(`Please wait ${Math.ceil((REPORT_COOLDOWN_MS - (now - lastReportAt)) / 1000)}s before sending another report.`, true);
        }
        const message = (form.querySelector('[name="message"]')?.value || '').trim();
        if (message.length < 5) return say('Please describe the issue (at least 5 characters).', true);
        const category = form.querySelector('[name="category"]')?.value || 'bug';
        const includeDiag = form.querySelector('[name="includeDiag"]')?.checked !== false;
        const btn = form.querySelector('[data-pt-send-report]');
        if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
        try {
          await req('/api/support/report', {
            method: 'POST',
            body: { category, message, diagnostics: includeDiag ? buildDiagnostics() : {} },
          });
          lastReportAt = Date.now();
          form.reset();
          say('Report sent. Thank you for helping improve PROTrader.');
        } catch (e) {
          say(e.status === 429 ? 'Too many reports sent recently. Please try again shortly.' : e.message, true);
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = 'Send Report'; }
        }
      });
    }
    return st;
  }

  function openSupportDrawer() {
    const doc = getDoc();
    if (!doc) return null;
    injectStyle();
    const prev = doc.getElementById('ptSupportDrawerBg');
    if (prev) prev.remove();
    const bg = doc.createElement('div');
    bg.id = 'ptSupportDrawerBg';
    bg.className = 'pt-trust-drawer-bg';
    bg.innerHTML = `<aside class="pt-trust-drawer" role="dialog" aria-label="Support, privacy and sessions">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:16px">Support, Privacy &amp; Security</strong>
        <button type="button" class="pt-trust-btn quiet" data-pt-close-drawer>Close ×</button>
      </div>
      <div id="ptDrawerSupport"></div>
      <div id="ptDrawerPrivacy"></div>
      <div id="ptDrawerSessions"></div>
    </aside>`;
    doc.body.appendChild(bg);
    bg.addEventListener('click', ev => {
      if (ev.target === bg || ev.target?.closest?.('[data-pt-close-drawer]')) bg.remove();
    });
    renderSupportPanel(bg.querySelector('#ptDrawerSupport'));
    renderPrivacyPanel(bg.querySelector('#ptDrawerPrivacy'));
    renderSessionsPanel(bg.querySelector('#ptDrawerSessions'));
    return bg;
  }

  return {
    ALLOWED_DIAG_KEYS,
    FAQ_ITEMS,
    buildDiagnostics,
    fetchStatus,
    renderSessionsPanel,
    renderPrivacyPanel,
    renderSupportPanel,
    openSupportDrawer,
    _resetCooldownForTest: () => { lastReportAt = 0; },
  };
});
