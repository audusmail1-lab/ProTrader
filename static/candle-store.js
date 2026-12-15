/* IndexedDB LRU candle cache (Task 1.3).
 * Exposes window.ProTraderCandleStore (and CommonJS module.exports):
 *   get(sym, gran) -> Promise<{ bars, meta, updatedAt, accessedAt } | null>
 *   put(sym, gran, bars, meta) -> Promise<boolean>
 *   clear() -> Promise<boolean>
 *   stats() -> Promise<{ count, maxEntries, backend }>
 * Bounded to MAX_ENTRIES (60) with LRU eviction; gracefully falls back to
 * bounded in-memory / no-op when IndexedDB is unavailable or blocked.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ProTraderCandleStore = api;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  'use strict';

  const DB_NAME = 'protrader_candle_store_v1';
  const DB_VERSION = 1;
  const STORE_NAME = 'candles';
  const MAX_ENTRIES = 60;
  const MAX_BARS_PER_ENTRY = 2000;

  function makeKey(sym, gran) {
    const s = String(sym || '').trim();
    const g = String(gran || '').trim();
    if (!s || !g) return '';
    return `${s}|${g}`;
  }

  function cloneSafe(val) {
    try { return val == null ? null : JSON.parse(JSON.stringify(val)); }
    catch (_) { return null; }
  }

  function sanitizeBars(bars) {
    if (!Array.isArray(bars)) return [];
    const slice = bars.slice(-MAX_BARS_PER_ENTRY);
    const out = [];
    for (const b of slice) {
      if (Array.isArray(b) && b.length >= 5) {
        const nums = b.slice(0, 5).map(Number);
        if (nums.every(Number.isFinite) && nums[0] > 0 && nums[3] > 0) out.push(nums);
      } else if (b && typeof b === 'object') {
        const t = Number(b.time ?? b.t);
        const o = Number(b.open ?? b.o);
        const h = Number(b.high ?? b.h);
        const l = Number(b.low ?? b.l);
        const c = Number(b.close ?? b.c);
        if ([t, o, h, l, c].every(Number.isFinite) && t > 0 && l > 0) {
          out.push({ time: t, open: o, high: h, low: l, close: c });
        }
      }
    }
    return out;
  }

  function createStore(options = {}) {
    const maxEntries = Math.max(1, Math.min(200, Number(options.maxEntries) || MAX_ENTRIES));
    const idbFactory = options.indexedDB !== undefined ? options.indexedDB : (root && root.indexedDB);
    const useMemoryFallback = options.memoryFallback !== false;

    let dbPromise = null;
    let idbFailed = !idbFactory || typeof idbFactory.open !== 'function';
    const mem = new Map(); // LRU order: oldest first, newest last

    function openDB() {
      if (idbFailed) return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(resolve => {
        try {
          const req = idbFactory.open(options.dbName || DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            try {
              const db = req.result;
              if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
                store.createIndex('accessedAt', 'accessedAt', { unique: false });
              }
            } catch (_) {}
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => { idbFailed = true; dbPromise = null; resolve(null); };
          req.onblocked = () => { idbFailed = true; dbPromise = null; resolve(null); };
        } catch (_) {
          idbFailed = true;
          dbPromise = null;
          resolve(null);
        }
      });
      return dbPromise;
    }

    function memGet(key) {
      if (!useMemoryFallback || !mem.has(key)) return null;
      const rec = mem.get(key);
      rec.accessedAt = Date.now();
      mem.delete(key);
      mem.set(key, rec);
      return cloneSafe({ bars: rec.bars, meta: rec.meta, updatedAt: rec.updatedAt, accessedAt: rec.accessedAt });
    }

    function memPut(key, bars, meta) {
      if (!useMemoryFallback) return false;
      const now = Date.now();
      mem.delete(key);
      mem.set(key, { key, bars: cloneSafe(bars), meta: cloneSafe(meta || {}), updatedAt: now, accessedAt: now });
      while (mem.size > maxEntries) {
        const oldest = mem.keys().next().value;
        if (oldest === undefined) break;
        mem.delete(oldest);
      }
      return true;
    }

    function evictIDB(store) {
      return new Promise(resolve => {
        try {
          const countReq = store.count();
          countReq.onsuccess = () => {
            const excess = (countReq.result || 0) - maxEntries;
            if (excess <= 0) return resolve();
            let removed = 0;
            const idx = store.index('accessedAt');
            const curReq = idx.openCursor();
            curReq.onsuccess = () => {
              const cursor = curReq.result;
              if (!cursor || removed >= excess) return resolve();
              cursor.delete();
              removed++;
              cursor.continue();
            };
            curReq.onerror = () => resolve();
          };
          countReq.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }

    async function get(sym, gran) {
      const key = makeKey(sym, gran);
      if (!key) return null;
      const db = await openDB();
      if (!db) return memGet(key);
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(key);
          req.onsuccess = () => {
            const rec = req.result;
            if (!rec) return resolve(null);
            rec.accessedAt = Date.now();
            try { store.put(rec); } catch (_) {}
            resolve({
              bars: Array.isArray(rec.bars) ? rec.bars : [],
              meta: (rec.meta && typeof rec.meta === 'object') ? rec.meta : {},
              updatedAt: rec.updatedAt,
              accessedAt: rec.accessedAt,
            });
          };
          req.onerror = () => resolve(memGet(key));
        } catch (_) {
          idbFailed = true;
          resolve(memGet(key));
        }
      });
    }

    async function put(sym, gran, bars, meta = {}) {
      const key = makeKey(sym, gran);
      if (!key) return false;
      const cleanBars = sanitizeBars(bars);
      const cleanMeta = cloneSafe(meta && typeof meta === 'object' ? meta : {}) || {};
      const now = Date.now();
      const db = await openDB();
      if (!db) return memPut(key, cleanBars, cleanMeta);
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          store.put({ key, sym: String(sym), gran: String(gran), bars: cleanBars, meta: cleanMeta, updatedAt: now, accessedAt: now });
          evictIDB(store).then(() => {});
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(memPut(key, cleanBars, cleanMeta));
        } catch (_) {
          idbFailed = true;
          resolve(memPut(key, cleanBars, cleanMeta));
        }
      });
    }

    async function clear() {
      mem.clear();
      const db = await openDB();
      if (!db) return true;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    }

    async function stats() {
      const db = await openDB();
      if (!db) {
        return { count: useMemoryFallback ? mem.size : 0, maxEntries, backend: useMemoryFallback ? 'memory' : 'noop' };
      }
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).count();
          req.onsuccess = () => resolve({ count: req.result || 0, maxEntries, backend: 'indexeddb' });
          req.onerror = () => resolve({ count: mem.size, maxEntries, backend: 'memory' });
        } catch (_) {
          resolve({ count: mem.size, maxEntries, backend: 'memory' });
        }
      });
    }

    return { get, put, clear, stats, MAX_ENTRIES: maxEntries, createStore };
  }

  return createStore();
});
