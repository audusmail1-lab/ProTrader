'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'static', 'alert-engine.js'), 'utf8');

function createHarness(opts = {}) {
  const storage = new Map(Object.entries(opts.storage || {}));
  const swMessages = [];
  const notifCalls = [];
  const swNotifCalls = [];
  const audioLog = [];
  const htmlAudioLog = [];

  class FakeAudioContext {
    constructor() {
      this.state = opts.initialAudioState || 'running';
      this.currentTime = 1.0;
      this.destination = {};
      audioLog.push({ event: 'create', state: this.state });
    }
    resume() {
      this.state = opts.resumeFails ? 'suspended' : 'running';
      audioLog.push({ event: 'resume', state: this.state });
      return opts.resumeFails ? Promise.reject(new Error('blocked')) : Promise.resolve();
    }
    createBuffer() { return {}; }
    createBufferSource() {
      return { buffer: null, connect() {}, start() {} };
    }
    createOscillator() {
      const osc = { type: 'sine', frequency: { value: 440 }, connect() {}, start() {}, stop() {} };
      return osc;
    }
    createGain() {
      const g = {
        peak: 0,
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime(v) { g.peak = v; },
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
      audioLog.push({ event: 'gain', ref: g });
      return g;
    }
  }

  class FakeHtmlAudio {
    constructor(src) { this.src = src; this.volume = 1; }
    play() { htmlAudioLog.push({ src: this.src, volume: this.volume }); return Promise.resolve(); }
  }

  function FakeNotification(title, options) {
    notifCalls.push({ title, options });
  }
  FakeNotification.permission = opts.permission || 'granted';

  const swReg = {
    showNotification(title, options) {
      swNotifCalls.push({ title, options });
      return Promise.resolve();
    },
  };

  const listeners = new Map();
  const sandbox = {
    window: null,
    navigator: {
      serviceWorker: opts.noSw ? undefined : {
        ready: Promise.resolve(swReg),
        addEventListener(type, fn) { listeners.set(type, fn); },
      },
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    document: { addEventListener() {}, removeEventListener() {}, head: null, body: null },
    Notification: FakeNotification,
    AudioContext: opts.noAudioCtx ? undefined : FakeAudioContext,
    Audio: opts.noHtmlAudio ? undefined : FakeHtmlAudio,
    Date, Math, Number, String, Array, Object, Set, Map, JSON, Promise, RegExp, Error, Uint8Array, DataView, Buffer,
    setTimeout, clearTimeout,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const mod = { exports: {} };
  sandbox.module = mod;
  vm.runInContext(SRC, sandbox);

  return {
    AE: sandbox.ALERT_ENGINE,
    storage,
    audioLog,
    htmlAudioLog,
    notifCalls,
    swNotifCalls,
    triggerSwMessage(data) {
      const fn = listeners.get('message');
      if (fn) fn({ data });
    },
    flushMicrotasks: () => new Promise(res => setTimeout(res, 15)),
  };
}

test('Separate News vs Price tones and volumes persist and play independently', () => {
  const h = createHarness();
  const cfg0 = h.AE.config();
  assert.equal(cfg0.news.tone, 'chime');
  assert.equal(cfg0.price.tone, 'bell');

  h.AE.update({
    news: { tone: 'radar', volume: 0.35 },
    price: { tone: 'pulse', volume: 0.9 },
  });

  const saved = JSON.parse(h.storage.get('protrader.alertEngine.v1'));
  assert.equal(saved.news.tone, 'radar');
  assert.equal(saved.news.volume, 0.35);
  assert.equal(saved.price.tone, 'pulse');
  assert.equal(saved.price.volume, 0.9);

  const rNews = h.AE.playTone('news');
  assert.equal(rNews.played, true);
  assert.equal(rNews.tone, 'radar');
  assert.equal(rNews.volume, 0.35);

  const rPrice = h.AE.playTone('price');
  assert.equal(rPrice.played, true);
  assert.equal(rPrice.tone, 'pulse');
  assert.equal(rPrice.volume, 0.9);
});

test('HTML5 WAV fallback works when AudioContext is unavailable', () => {
  const h = createHarness({ noAudioCtx: true });
  const r = h.AE.playTone('price');
  assert.equal(r.played, true);
  assert.equal(r.method, 'htmlaudio');
  assert.equal(h.htmlAudioLog.length, 1);
  assert.ok(h.htmlAudioLog[0].src.startsWith('data:audio/wav;base64,'));
  const b64 = h.htmlAudioLog[0].src.split(',')[1];
  const buf = Buffer.from(b64, 'base64');
  assert.equal(buf.slice(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.slice(8, 12).toString('ascii'), 'WAVE');
});

test('Deduplication blocks duplicate alert tags across client + SW push, while :release and :actual both fire', async () => {
  const h = createHarness();
  const r1 = h.AE.fire({ category: 'news', id: 'ev1', tag: 'news:ev1:release', title: 'USD CPI Released', body: 'Exact release' });
  const r2 = h.AE.fire({ category: 'news', id: 'ev1', tag: 'news:ev1:release', title: 'USD CPI Released', body: 'Exact release' });
  assert.equal(r1.fired, true);
  assert.equal(r2.fired, false);
  assert.equal(r2.reason, 'dup');

  // Simulated SW push carrying same tag must also be deduplicated (no double ring)
  h.triggerSwMessage({ type: 'alert-push', category: 'news', tag: 'news:ev1:release', title: 'USD CPI Released', body: 'Exact release' });
  assert.equal(h.AE.stats().byCategory.news, 1);

  // Actual figure drop has a distinct :actual tag and fires cleanly with renotify
  const r3 = h.AE.fire({ category: 'news', id: 'ev1', tag: 'news:ev1:actual', title: 'USD CPI Actual', body: 'Actual 3.1%', renotify: true });
  assert.equal(r3.fired, true);
  assert.equal(h.AE.stats().byCategory.news, 2);

  await h.flushMicrotasks();
  assert.equal(h.swNotifCalls.length, 2);
  assert.equal(h.swNotifCalls[1].options.renotify, true);
  assert.equal(h.notifCalls.length, 0);
});

test('SW alert-push triggers sound when client had not fired yet', () => {
  const h = createHarness();
  h.triggerSwMessage({
    type: 'alert-push',
    category: 'price',
    tag: 'price:al_server_1',
    title: 'XAU/USD · Resistance',
    body: 'Rose to 3720.00 · Now 3720.50',
    sym: 'frxXAUUSD',
  });
  const stats = h.AE.stats();
  assert.equal(stats.byCategory.price, 1);
  assert.equal(stats.played, 1);
  assert.equal(h.swNotifCalls.length, 0); // SW already showed OS notification
});

test('DND toggle, Quiet Hours overnight window, tone=none, and volume=0 suppress sound and mark OS notification silent', async () => {
  const h = createHarness();
  h.AE.update({ dnd: { enabled: true } });
  const rDnd = h.AE.fire({ category: 'price', tag: 'p1', title: 'Hit', body: '100' });
  assert.equal(rDnd.fired, true);
  assert.equal(rDnd.silent, true);
  assert.equal(rDnd.audio.played, false);
  assert.equal(rDnd.audio.reason, 'dnd');

  // Quiet Hours wrapping overnight 22:00 -> 07:00
  h.AE.update({ dnd: { enabled: false, quietHours: true, quietStart: '22:00', quietEnd: '07:00' } });
  assert.equal(h.AE.isDndActive(new Date(2026, 0, 1, 23, 30)), true);
  assert.equal(h.AE.isDndActive(new Date(2026, 0, 2, 2, 15)), true);
  assert.equal(h.AE.isDndActive(new Date(2026, 0, 2, 14, 0)), false);

  h.AE.update({ dnd: { enabled: false, quietHours: false }, news: { tone: 'none' }, price: { volume: 0 } });
  assert.equal(h.AE.isSilent('news'), true);
  assert.equal(h.AE.isSilent('price'), true);

  await h.flushMicrotasks();
  assert.equal(h.swNotifCalls[0].options.silent, true);
});
