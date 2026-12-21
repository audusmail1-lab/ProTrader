/* Shared Client Alert Engine for PROTrader (News & Price Alerts).
   Provides one unified audio synthesizer + WAV fallback, cross-tab/reload
   deduplication, in-app toast banner, ServiceWorker/OS Notification dispatch,
   separate News vs Price tone & volume controls, and DND/Quiet Hours respect. */
(function (root) {
  'use strict';

  const CFG_KEY = 'protrader.alertEngine.v1';
  const FIRED_KEY = 'protrader.alertEngine.fired.v1';
  const TONES = ['chime', 'bell', 'pulse', 'radar', 'soft', 'none'];
  const DEFAULTS = {
    news:  { enabled: true, tone: 'chime', volume: 0.80, highImpactAuto: true, preReleaseMin: 5 },
    price: { enabled: true, tone: 'bell',  volume: 0.85 },
    dnd:   { enabled: false, quietHours: false, quietStart: '22:00', quietEnd: '07:00' },
  };

  let _ctx = null;
  let _unlocked = false;
  let _unlockBound = false;
  let _cssInjected = false;
  const _wavCache = new Map();
  const _listeners = new Set();
  const _history = [];
  const _fired = new Map();
  const _stats = { played: 0, suppressed: 0, byCategory: { news: 0, price: 0 }, lastAudio: null, lastFired: null };

  function lsGet(key) {
    try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null; } catch (_) { return null; }
  }
  function lsSet(key, val) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, val); } catch (_) {}
  }

  function clampVol(v, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
  }
  function cleanTone(t, fallback) {
    const s = String(t || '').toLowerCase();
    return TONES.includes(s) ? s : fallback;
  }
  function cleanTime(s, fallback) {
    return /^\d{2}:\d{2}$/.test(String(s || '')) ? String(s) : fallback;
  }

  function sanitizeConfig(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const rn = r.news && typeof r.news === 'object' ? r.news : {};
    const rp = r.price && typeof r.price === 'object' ? r.price : {};
    const rd = r.dnd && typeof r.dnd === 'object' ? r.dnd : {};
    const pre = Number(rn.preReleaseMin);
    return {
      news: {
        enabled: rn.enabled !== false,
        tone: cleanTone(rn.tone, DEFAULTS.news.tone),
        volume: clampVol(rn.volume, DEFAULTS.news.volume),
        highImpactAuto: rn.highImpactAuto !== false,
        preReleaseMin: [0, 5, 15].includes(pre) ? pre : DEFAULTS.news.preReleaseMin,
      },
      price: {
        enabled: rp.enabled !== false,
        tone: cleanTone(rp.tone, DEFAULTS.price.tone),
        volume: clampVol(rp.volume, DEFAULTS.price.volume),
      },
      dnd: {
        enabled: !!rd.enabled,
        quietHours: !!rd.quietHours,
        quietStart: cleanTime(rd.quietStart, DEFAULTS.dnd.quietStart),
        quietEnd: cleanTime(rd.quietEnd, DEFAULTS.dnd.quietEnd),
      },
    };
  }

  let _cfg = sanitizeConfig(null);
  function loadConfig() {
    try {
      const raw = lsGet(CFG_KEY);
      if (raw) _cfg = sanitizeConfig(JSON.parse(raw));
    } catch (_) {
      _cfg = sanitizeConfig(null);
    }
    return config();
  }
  function saveConfig() {
    lsSet(CFG_KEY, JSON.stringify(_cfg));
  }
  function config() {
    return JSON.parse(JSON.stringify(_cfg));
  }

  function loadFired() {
    _fired.clear();
    try {
      const raw = lsGet(FIRED_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      const cutoff = Date.now() - 24 * 3600 * 1000;
      if (obj && typeof obj === 'object') {
        for (const [k, ts] of Object.entries(obj)) {
          if (Number.isFinite(ts) && ts >= cutoff) _fired.set(k, ts);
        }
      }
    } catch (_) {}
  }
  function saveFired() {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const entries = Array.from(_fired.entries()).filter(([, ts]) => ts >= cutoff).slice(-250);
    _fired.clear();
    const out = {};
    for (const [k, ts] of entries) { _fired.set(k, ts); out[k] = ts; }
    lsSet(FIRED_KEY, JSON.stringify(out));
  }

  function update(patch, opts) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const merged = {
      news:  Object.assign({}, _cfg.news,  p.news  || {}),
      price: Object.assign({}, _cfg.price, p.price || {}),
      dnd:   Object.assign({}, _cfg.dnd,   p.dnd   || {}),
    };
    _cfg = sanitizeConfig(merged);
    saveConfig();
    const snap = config();
    for (const fn of _listeners) { try { fn(snap); } catch (_) {} }
    if (!(opts && opts.silent) && typeof root.NOTIFY !== 'undefined' && typeof root.NOTIFY.syncAlerts === 'function') {
      try { root.NOTIFY.syncAlerts(); } catch (_) {}
    }
    return snap;
  }

  function onChange(fn) {
    if (typeof fn === 'function') _listeners.add(fn);
    return () => _listeners.delete(fn);
  }

  function parseMinutes(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return null;
    const hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function isDndActive(nowDate) {
    if (_cfg.dnd.enabled) return true;
    if (!_cfg.dnd.quietHours) return false;
    const start = parseMinutes(_cfg.dnd.quietStart);
    const end = parseMinutes(_cfg.dnd.quietEnd);
    if (start == null || end == null || start === end) return false;
    const d = nowDate instanceof Date ? nowDate : new Date();
    const mins = d.getHours() * 60 + d.getMinutes();
    if (start < end) return mins >= start && mins < end;
    return mins >= start || mins < end; // wraps midnight, e.g. 22:00 -> 07:00
  }

  function isSilent(category, nowDate) {
    if (isDndActive(nowDate)) return true;
    const cat = category === 'news' ? _cfg.news : _cfg.price;
    return !cat.enabled || cat.tone === 'none' || cat.volume <= 0;
  }

  /* ── Web Audio synthesis & HTML5 WAV fallback ─────────────────────────── */
  function toneSteps(tone) {
    switch (tone) {
      case 'bell':
        return [
          { f: 880,   delay: 0.00, dur: 0.36, type: 'triangle', gain: 0.38 },
          { f: 1318.5, delay: 0.00, dur: 0.30, type: 'sine',     gain: 0.22 },
          { f: 1760,  delay: 0.02, dur: 0.28, type: 'sine',     gain: 0.14 },
          { f: 1318.5, delay: 0.20, dur: 0.35, type: 'triangle', gain: 0.32 },
        ];
      case 'pulse':
        return [
          { f: 880, delay: 0.00, dur: 0.12, type: 'sine', gain: 0.38 },
          { f: 880, delay: 0.16, dur: 0.14, type: 'sine', gain: 0.38 },
        ];
      case 'radar':
        return [
          { f: 784,    delay: 0.00, dur: 0.11, type: 'triangle', gain: 0.36 },
          { f: 987.8,  delay: 0.13, dur: 0.11, type: 'triangle', gain: 0.38 },
          { f: 1174.7, delay: 0.26, dur: 0.18, type: 'triangle', gain: 0.38 },
        ];
      case 'soft':
        return [
          { f: 523.25, delay: 0.00, dur: 0.24, type: 'sine', gain: 0.28 },
          { f: 659.25, delay: 0.14, dur: 0.30, type: 'sine', gain: 0.26 },
        ];
      case 'chime':
      default:
        return [
          { f: 1046.5, delay: 0.00, dur: 0.22, type: 'sine',     gain: 0.36 },
          { f: 1046.5, delay: 0.00, dur: 0.18, type: 'triangle', gain: 0.14 },
          { f: 1568.0, delay: 0.11, dur: 0.36, type: 'sine',     gain: 0.38 },
        ];
    }
  }

  function ensureAudioCtx() {
    if (_ctx) return _ctx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try { _ctx = new AC(); } catch (_) { _ctx = null; }
    return _ctx;
  }

  function unlock() {
    const ctx = ensureAudioCtx();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      if (!_unlocked && typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        if (typeof src.start === 'function') src.start(0);
      }
      _unlocked = ctx.state === 'running';
      return true;
    } catch (_) {
      return false;
    }
  }

  function bindAutoUnlock() {
    if (_unlockBound || typeof document === 'undefined' || !document.addEventListener) return;
    _unlockBound = true;
    const handler = () => {
      unlock();
      if (_unlocked) {
        for (const ev of ['pointerdown', 'touchstart', 'click', 'keydown']) {
          try { document.removeEventListener(ev, handler, true); } catch (_) {}
        }
      }
    };
    for (const ev of ['pointerdown', 'touchstart', 'click', 'keydown']) {
      try { document.addEventListener(ev, handler, { capture: true, passive: true }); } catch (_) {}
    }
  }

  function makeToneWavDataUri(tone, volume) {
    const qv = Math.round(clampVol(volume, 0.8) * 20) / 20;
    const key = tone + ':' + qv;
    if (_wavCache.has(key)) return _wavCache.get(key);
    const sampleRate = 11025;
    const steps = toneSteps(tone);
    const maxT = Math.max(...steps.map(s => s.delay + s.dur), 0.3) + 0.04;
    const numSamples = Math.floor(sampleRate * maxT);
    const bytes = new Uint8Array(44 + numSamples * 2);
    const view = new DataView(bytes.buffer);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      let sample = 0;
      for (const s of steps) {
        if (t < s.delay || t > s.delay + s.dur) continue;
        const local = t - s.delay;
        const att = Math.min(1, local / 0.012);
        const dec = Math.exp(-3.4 * (local / s.dur));
        const osc = s.type === 'triangle'
          ? 2 * Math.abs(2 * ((t * s.f) % 1) - 1) - 1
          : Math.sin(2 * Math.PI * s.f * t);
        sample += osc * s.gain * qv * att * dec;
      }
      const clamped = Math.max(-0.95, Math.min(0.95, sample));
      view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
    const uri = 'data:audio/wav;base64,' + b64;
    _wavCache.set(key, uri);
    return uri;
  }

  function scheduleWebAudio(ctx, tone, volume) {
    const now = ctx.currentTime || 0;
    for (const s of toneSteps(tone)) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = s.type || 'sine';
      o.frequency.value = s.f;
      const peak = Math.max(0.002, Math.min(0.45, s.gain * volume));
      const t0 = now + s.delay;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + s.dur);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + s.dur + 0.02);
    }
  }

  function playHtmlAudioFallback(tone, volume) {
    if (typeof root.Audio !== 'function') return false;
    try {
      const el = new root.Audio(makeToneWavDataUri(tone, volume));
      el.volume = Math.max(0, Math.min(1, volume));
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function playTone(categoryOrTone, volumeOverride, opts) {
    const isCat = categoryOrTone === 'news' || categoryOrTone === 'price';
    const category = isCat ? categoryOrTone : 'custom';
    const catCfg = category === 'news' ? _cfg.news : _cfg.price;
    const tone = isCat ? catCfg.tone : cleanTone(categoryOrTone, 'chime');
    const volume = volumeOverride != null ? clampVol(volumeOverride, catCfg.volume) : (isCat ? catCfg.volume : 0.8);
    const ignoreDnd = !!(opts && opts.ignoreDnd);
    if (!ignoreDnd && isCat && !catCfg.enabled) {
      const r = { played: false, method: 'none', reason: 'disabled', tone, volume, category };
      _stats.suppressed++; _stats.lastAudio = r;
      return r;
    }
    if (!ignoreDnd && isDndActive()) {
      const r = { played: false, method: 'none', reason: 'dnd', tone, volume, category };
      _stats.suppressed++; _stats.lastAudio = r;
      return r;
    }
    if (tone === 'none' || volume <= 0) {
      const r = { played: false, method: 'none', reason: 'muted', tone, volume, category };
      _stats.suppressed++; _stats.lastAudio = r;
      return r;
    }

    const ctx = ensureAudioCtx();
    if (ctx) {
      try {
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().then(() => {
            try { scheduleWebAudio(ctx, tone, volume); } catch (_) {}
          }).catch(() => { playHtmlAudioFallback(tone, volume); });
        } else {
          scheduleWebAudio(ctx, tone, volume);
        }
        const r = { played: true, method: 'webaudio', reason: 'ok', tone, volume, category };
        _stats.played++; _stats.lastAudio = r;
        return r;
      } catch (_) {}
    }

    const fallbackOk = playHtmlAudioFallback(tone, volume);
    const r = { played: fallbackOk, method: fallbackOk ? 'htmlaudio' : 'none', reason: fallbackOk ? 'ok' : 'unavailable', tone, volume, category };
    if (fallbackOk) _stats.played++; else _stats.suppressed++;
    _stats.lastAudio = r;
    return r;
  }

  function preview(category) {
    unlock();
    const cat = category === 'news' ? 'news' : 'price';
    const c = _cfg[cat];
    return playTone(c.tone === 'none' ? 'chime' : c.tone, c.volume > 0 ? c.volume : 0.5, { ignoreDnd: true });
  }

  /* ── UI banner & OS/ServiceWorker Notification dispatch ────────────────── */
  function ensureBannerStyles() {
    if (_cssInjected || typeof document === 'undefined' || !document.head) return;
    _cssInjected = true;
    const st = document.createElement('style');
    st.id = 'ptAlertEngineCss';
    st.textContent = [
      '.pt-al-stack{position:fixed;top:calc(env(safe-area-inset-top,0px) + 56px);right:14px;z-index:960;display:flex;flex-direction:column;gap:8px;max-width:min(360px,calc(100vw - 28px));pointer-events:none}',
      '@media(max-width:820px){.pt-al-stack{left:12px;right:12px;max-width:none}}',
      '.pt-al-card{pointer-events:auto;display:grid;grid-template-columns:1fr auto;gap:4px 10px;padding:11px 13px;border-radius:12px;background:var(--bg-2);border:1px solid var(--bd-2);box-shadow:var(--sh-card);color:var(--tx-1);cursor:pointer;animation:ptAlIn .2s ease-out}',
      '.pt-al-card.news{border-left:3px solid var(--amber)}.pt-al-card.price{border-left:3px solid var(--blue)}',
      '.pt-al-tag{font-size:10px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--blue)}',
      '.pt-al-card.news .pt-al-tag{color:var(--amber)}',
      '.pt-al-title{font-size:13px;font-weight:700;line-height:1.25;color:var(--tx-1)}',
      '.pt-al-body{font-size:12px;line-height:1.35;color:var(--tx-2)}',
      '.pt-al-x{grid-row:1 / span 3;grid-column:2;align-self:start;background:transparent;border:0;color:var(--tx-3);font-size:16px;line-height:1;padding:2px 6px;cursor:pointer}',
      '@keyframes ptAlIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}',
    ].join('\n');
    document.head.appendChild(st);
  }

  function showBanner(ev) {
    if (typeof document === 'undefined' || !document.body) return;
    ensureBannerStyles();
    let stack = document.getElementById('ptAlertStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'ptAlertStack';
      stack.className = 'pt-al-stack';
      stack.setAttribute('aria-live', 'assertive');
      document.body.appendChild(stack);
    }
    const card = document.createElement('div');
    card.className = 'pt-al-card ' + (ev.category === 'news' ? 'news' : 'price');
    const left = document.createElement('div');
    const tagEl = document.createElement('div');
    tagEl.className = 'pt-al-tag';
    tagEl.textContent = ev.category === 'news' ? 'News Release' : 'Price Alert';
    const titleEl = document.createElement('div');
    titleEl.className = 'pt-al-title';
    titleEl.textContent = ev.title || 'PROTrader Alert';
    const bodyEl = document.createElement('div');
    bodyEl.className = 'pt-al-body';
    bodyEl.textContent = ev.body || '';
    left.appendChild(tagEl);
    left.appendChild(titleEl);
    if (ev.body) left.appendChild(bodyEl);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pt-al-x';
    closeBtn.setAttribute('aria-label', 'Dismiss alert');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', e => { e.stopPropagation(); card.remove(); });
    card.addEventListener('click', () => {
      card.remove();
      if (ev.category === 'news' && typeof root.EVX !== 'undefined' && typeof root.EVX.open === 'function') {
        root.EVX.open();
      } else if (ev.sym && typeof root.selectPair === 'function') {
        root.selectPair(ev.sym);
      }
    });
    card.appendChild(left);
    card.appendChild(closeBtn);
    stack.insertBefore(card, stack.firstChild);
    while (stack.children.length > 4) stack.lastChild.remove();
    setTimeout(() => { if (card.parentNode) card.remove(); }, 8000);
  }

  function dispatchOsNotification(ev, silent) {
    if (typeof root.Notification === 'undefined' || root.Notification.permission !== 'granted') return;
    const opts = {
      body: ev.body || '',
      tag: ev.tag || undefined,
      silent: !!silent,
      renotify: !!ev.renotify,
      icon: '/static/icon-192.png',
      badge: '/static/icon-192.png',
      timestamp: Date.now(),
      data: { url: ev.url || '/app', sym: ev.sym || '', eventId: ev.eventId || '', category: ev.category, tag: ev.tag },
    };
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (nav && nav.serviceWorker && nav.serviceWorker.ready) {
      Promise.race([nav.serviceWorker.ready, new Promise(res => setTimeout(() => res(null), 1200))])
        .then(reg => {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(ev.title || 'PROTrader', opts);
          }
          return new root.Notification(ev.title || 'PROTrader', opts);
        })
        .catch(() => { try { new root.Notification(ev.title || 'PROTrader', opts); } catch (_) {} });
      return;
    }
    try { new root.Notification(ev.title || 'PROTrader', opts); } catch (_) {}
  }

  function fire(raw) {
    const ev = raw && typeof raw === 'object' ? raw : {};
    const category = ev.category === 'news' ? 'news' : 'price';
    const catCfg = _cfg[category];
    if (!catCfg.enabled) {
      return { fired: false, reason: 'disabled', category };
    }
    const tag = String(ev.tag || `${category}:${ev.id || ev.sym || ''}:${ev.title || Date.now()}`);
    if (!ev.force && _fired.has(tag)) {
      return { fired: false, reason: 'dup', tag, category };
    }
    _fired.set(tag, Date.now());
    saveFired();

    const silent = isSilent(category);
    const audio = silent
      ? { played: false, method: 'none', reason: isDndActive() ? 'dnd' : 'muted', tone: catCfg.tone, volume: catCfg.volume, category }
      : playTone(category);

    const record = {
      category,
      tag,
      title: String(ev.title || 'PROTrader Alert'),
      body: String(ev.body || ''),
      sym: ev.sym || null,
      eventId: ev.eventId || null,
      url: ev.url || (category === 'news' ? '/app?open=events' : '/app'),
      renotify: !!ev.renotify,
      source: ev.source || 'client',
      silent,
      audio,
      at: Date.now(),
    };
    _history.push(record);
    if (_history.length > 50) _history.shift();
    _stats.byCategory[category] = (_stats.byCategory[category] || 0) + 1;
    _stats.lastFired = record;

    if (!ev.noBanner) showBanner(record);
    if (record.source !== 'sw-push' && !ev.noOsNotify) dispatchOsNotification(record, silent);
    return { fired: true, tag, category, silent, audio };
  }

  function bindSwBridge() {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!nav || !nav.serviceWorker || typeof nav.serviceWorker.addEventListener !== 'function') return;
    nav.serviceWorker.addEventListener('message', ev => {
      const d = ev && ev.data;
      if (!d || d.type !== 'alert-push') return;
      fire({
        category: d.category === 'news' ? 'news' : 'price',
        tag: d.tag,
        title: d.title,
        body: d.body,
        sym: d.sym || null,
        eventId: d.eventId || null,
        url: d.url || '/app',
        renotify: !!d.renotify,
        source: 'sw-push',
      });
    });
  }

  loadConfig();
  loadFired();
  bindAutoUnlock();
  bindSwBridge();

  const ALERT_ENGINE = {
    TONES: TONES.slice(),
    config,
    loadConfig,
    update,
    onChange,
    isDndActive,
    isSilent,
    unlock,
    playTone,
    preview,
    fire,
    makeToneWavDataUri,
    hasFired: tag => _fired.has(String(tag || '')),
    clearFired: () => { _fired.clear(); saveFired(); },
    history: () => _history.slice(),
    stats: () => JSON.parse(JSON.stringify(_stats)),
    resetStats: () => {
      _stats.played = 0; _stats.suppressed = 0;
      _stats.byCategory = { news: 0, price: 0 };
      _stats.lastAudio = null; _stats.lastFired = null;
      _history.length = 0;
    },
  };

  root.ALERT_ENGINE = ALERT_ENGINE;
  if (!root.ALERTS) root.ALERTS = ALERT_ENGINE;
  if (typeof module !== 'undefined' && module.exports) module.exports = ALERT_ENGINE;
})(typeof window !== 'undefined' ? window : globalThis);
