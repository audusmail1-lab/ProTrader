/* PROTrader service worker.
   Caches the app shell (page + chart library + icons) so the terminal opens
   instantly and even offline; market data always goes to the network.
   Bump CACHE_VERSION whenever the shell changes to evict the old copy. */
const CACHE_VERSION = 'protrader-shell-v194-usability-sandbox-labels';
const VENDOR = '/vendor/lightweight-charts.standalone.production.js?v=5.0.9';
const DRAWING = '/vendor/lightweight-charts-drawing.umd.js?v=0.2.5';
const SCREENSHOT_LIB = '/vendor/modern-screenshot.umd.js?v=4.6.6';
const REVIEW_ASSETS = [
  '/static/lesson-practice.css?v=v192-20261230', '/static/oracle-workspace.css?v=readiness-20261022-stylefix', '/static/oracle-analyst.css?v=oracle-md-20261207', '/static/community-v1.css?v=v157-20261225', '/static/video-studio-v1.css?v=v158-20261225', '/static/patterns-v1.css?v=v110-20261215', '/static/prop-mode-v1.css?v=v188-20261229', '/static/pro-indicators-v1.css?v=v133-20261222', '/static/mobile-parity-v1.css?v=v156-20261225', '/static/journal-pro-v1.css?v=v136-20261223',
  '/static/tool-icons-v1.js?v=v151-20261225', '/static/candle-store.js?v=v100-20261214', '/static/alert-engine.js?v=v124-20261216', '/static/decision-dna.js?v=v191-20261230', '/static/stand-aside-core.js?v=v190-20261230', '/static/stand-aside-patterns.js?v=v191-20261230', '/static/stand-aside-v1.js?v=v192-20261230', '/static/stand-aside-exercise.js?v=v192-20261230', '/static/stand-aside-exercise.json?v=v192-20261230', '/static/support-privacy.js?v=v136-20261223',
  '/static/academy-catalog.json',
  '/static/lesson-practice.js?v=v192-20261230', '/static/mtf-analysis.js?v=readiness-20261022-final',
  '/static/oracle-market.js?v=candle-cache-20261207', '/static/oracle-review.js?v=1',
  '/static/oracle-workspace.js?v=v118-20261216', '/static/oracle-evidence.js?v=v84-20261209',
  '/static/oracle-conversation.js?v=candle-cache-20261207', '/static/oracle-analyst.js?v=v84-20261209',
  '/static/ctrader-trade.js?v=v186-20261229', '/static/paper-sync.js?v=v188-20261229', '/static/day-core.js?v=v137-20261223', '/static/plan-watch.js?v=v186-20261229', '/static/plan-score.js?v=v186-20261229', '/static/plan-watch-v1.js?v=v186-20261229', '/static/plan-story.js?v=v146-20261224', '/static/plan-story-v1.js?v=v146-20261224', '/static/journal-pro-v1.js?v=v186-20261229', '/static/journal-v3.js?v=v192-20261230', '/static/events-v1.js?v=v155-20261225', '/static/day-v1.js?v=v189-living-breath', '/static/day-v1.css?v=v189-living-breath', '/static/replay-core.js?v=v136-20261223', '/static/trade-review-v1.js?v=v147-20261224', '/static/trade-review-v1.css?v=v182-quant-icons', '/static/sessions-v1.js?v=v103-20261215', '/static/frvp-poc-v1.js?v=v145-20261224', '/static/multichart-v1.js?v=v151-20261225', '/static/community-v1.js?v=v186-20261229', '/static/video-studio-v1.js?v=v158-20261225', '/static/patterns-v1.js?v=v136-20261223', '/static/prop-paper.js?v=v188-20261229', '/static/prop-mode-v1.js?v=v188-20261229', '/static/pro-indicators-schema.js?v=v133-20261222', '/static/pro-indicators-engine.js?v=v133-20261222', '/static/pro-indicators-ui.js?v=v136-20261223',
];
const SHELL = ['/', '/mobile', '/app', VENDOR, DRAWING, SCREENSHOT_LIB, '/static/manifest.webmanifest', '/static/icon-192.png', '/static/icon-512.png', ...REVIEW_ASSETS];

self.addEventListener('install', e => {
  // cache:'reload' bypasses the HTTP cache so a version bump really refetches.
  e.waitUntil(caches.open(CACHE_VERSION)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isShell = url => url.pathname === '/' || url.pathname === '/mobile' || url.pathname === '/app'
  || url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/static/');

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;            // live data: network only
  if (url.pathname === '/apex' || url.pathname.startsWith('/apex/')) return; // PROTrader APEX autonomous workspace: network only
  if (url.pathname === '/broker-connections' || url.pathname.startsWith('/broker-connections/')) return; // private broker pages: network only
  if (url.pathname.startsWith('/auth/')) return;           // sign-in redirects: never cached
  if (url.pathname.startsWith('/s/') || url.pathname.startsWith('/i/') || url.pathname.startsWith('/v/')) return; // public community share & video streams: network only
  if (!isShell(url)) return;

  // Shell: answer from cache immediately (instant launch, even when the
  // host is asleep or the network is poor) and revalidate in the background
  // so the next open has the latest deploy.
  e.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const key = e.request.mode === 'navigate' ? new Request(url.pathname) : e.request;
    const cached = await cache.match(key, { ignoreSearch: false });
    const refresh = fetch(e.request, { cache: 'no-cache' }).then(async res => {
      if (res && res.ok && !res.redirected && res.type === 'basic' && !/\b(?:no-store|private)\b/i.test(res.headers.get("Cache-Control") || "")) {
        // If the page itself changed since the copy we just served, tell the
        // open tabs so they can offer a reload instead of waiting for the
        // *next* launch to pick the deploy up.
        if (cached && e.request.mode === 'navigate') {
          try {
            const [a, b] = await Promise.all([cached.clone().text(), res.clone().text()]);
            if (a !== b) {
              const cs = await self.clients.matchAll({ type: 'window' });
              cs.forEach(c => c.postMessage({ type: 'shell-updated' }));
            }
          } catch (_) {}
        }
        await cache.put(key, res.clone()).catch(() => {});
      }
      return res;
    }).catch(() => null);
    if (cached) { e.waitUntil(refresh); return cached; }
    const live = await refresh;
    if (live) return live;
    // nothing cached and offline: fall back to the app page for navigations
    const fallback = e.request.mode === 'navigate' ? await cache.match('/') : null;
    return fallback || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});

/* ── Phone notifications ──────────────────────────────────────────────────
   The server pushes {title, body, tag, data} for fills, stops and targets.
   One notification per event (tag), so a duplicate never stacks. Tapping it
   opens the app on that instrument. */
self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (_) { p = { title: 'PROTrader', body: e.data ? e.data.text() : '' }; }
  const data = p.data || {};
  const tag = p.tag || data.tag || undefined;
  const silent = Boolean(p.silent || data.silent);
  const renotify = Boolean(p.renotify || data.renotify);
  const category = data.category || (String(data.type || '').startsWith('news') ? 'news' : String(data.type || '') === 'price_alert' ? 'price' : 'trade');
  const url = data.url || (data.eventId ? '/app?open=events&ev=' + encodeURIComponent(data.eventId) : ('/app' + (data.sym ? '?sym=' + encodeURIComponent(data.sym) : '')));
  const notifOpts = {
    body: p.body || '',
    tag,
    renotify,
    silent,
    icon: '/static/icon-192.png',
    badge: '/static/icon-192.png',
    timestamp: Date.now(),
    data: { url, type: data.type || '', category, sym: data.sym || '', eventId: data.eventId || '', tag },
  };
  if (!silent) notifOpts.vibrate = [180, 70, 180];
  e.waitUntil(Promise.all([
    self.registration.showNotification(p.title || 'PROTrader', notifOpts),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
      cs.forEach(c => c.postMessage({
        type: 'alert-push',
        category,
        title: p.title || 'PROTrader',
        body: p.body || '',
        tag,
        sym: data.sym || '',
        eventId: data.eventId || '',
        url,
        renotify,
        silent,
      }));
    }).catch(() => {}),
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/app';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const open = cs.find(c => 'focus' in c);
    if (open) { open.postMessage({ type: 'notification-open', url }); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});

/* A push subscription can be rotated by the browser; re-register it. */
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ type: 'push-resubscribe' }))));
});
