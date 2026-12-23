/* PROTrader Professional Indicator Suite — 4K Renderer, Sub-Pane, Settings Dialog & Legend (v133)
   Attaches cleanly to Lightweight Charts v5 via useBitmapCoordinateSpace primitive.
   Reads default colors from window.CHART_THEME; zero inline onclick handlers. */
(function (root) {
  'use strict';

  const SCHEMA = () => root.PRO_IND_SCHEMA;
  const ENGINE = () => root.PRO_IND_ENGINE;
  const STORAGE_KEY = 'protrader.proIndicators.v1';
  const DEFAULTS_KEY = 'protrader.proIndicators.defaults.v1';

  let _state = null;
  let _chart = null;
  let _series = null;
  let _attached = false;
  let _reqUpdate = null;
  let _lastResult = null;
  let _lastCandles = [];
  let _htfCache = new Map();
  let _selectedModId = 'emaCross';
  let _activeTab = 'inputs';
  let _search = '';
  let _modalMode = 'studio';   // 'studio' | 'focused'
  let _docked = false;
  let _openSnapshot = null;
  let _legendCollapsed = false;
  let _hoverTime = null;
  let _openSwatch = null;      // { key, anchorEl }
  let _defaultsOpen = false;
  let _rafSub = 0;
  let _recalcTimer = 0;
  let _liveTimer = 0;
  let _themeBound = false;
  let _docClickBound = false;

  // Lexical top-level bindings in protrader_mobile.html (`const S`, `const CH`, etc.)
  // are NOT properties of `window`, so resolve them via safe lexical access first.
  function appState() {
    try { if (typeof S !== 'undefined' && S) return S; } catch (_) {}
    return root.S || null;
  }
  function appChartHost() {
    try { if (typeof CH !== 'undefined' && CH) return CH; } catch (_) {}
    return root.CH || null;
  }
  function appPairMap() {
    try { if (typeof PAIR_MAP !== 'undefined' && PAIR_MAP) return PAIR_MAP; } catch (_) {}
    return root.PAIR_MAP || null;
  }
  function appFeedx() {
    try { if (typeof FEEDX !== 'undefined' && FEEDX) return FEEDX; } catch (_) {}
    return root.FEEDX || null;
  }
  function appDerivSym(sym) {
    try { if (typeof derivSym === 'function') return derivSym(sym); } catch (_) {}
    return typeof root.derivSym === 'function' ? root.derivSym(sym) : '';
  }
  function appSelectPair(sym) {
    try { if (typeof selectPair === 'function') { selectPair(sym); return; } } catch (_) {}
    if (typeof root.selectPair === 'function') root.selectPair(sym);
  }
  function ensureAttached() {
    if (_attached && _chart && _series) return true;
    const ch = appChartHost();
    if (ch && ch.ready && ch.chart && ch.candle) {
      attach(ch.chart, ch.candle);
      return true;
    }
    return false;
  }

  const TOKEN_MAP = {
    support: 'up',
    resistance: 'dn',
    fvg: 'choch',
    bos: 'bos',
    choch: 'choch',
    ob: 'alert',
    sweep: 'inv',
    liq: 'liq',
    sup: 'sup',
    res: 'res',
  };

  function loadState() {
    const sc = SCHEMA();
    if (!sc) return { version: 1, masterVisible: false, activePreset: 'clean', maxZones: 50, modules: {} };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      _state = sc.mergeState(raw);
    } catch (_) {
      _state = sc.defaultState();
    }
    return _state;
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(_state)); } catch (_) {}
  }
  function getState() {
    if (!_state) return loadState();
    return _state;
  }

  function themePal() {
    if (root.CHART_THEME && typeof root.CHART_THEME.get === 'function') return root.CHART_THEME.get();
    return {
      canvasBg: '#0C1018', text: '#E2E8F0', grid: '#1E293B',
      analysis: { support: '#34D399', resistance: '#F87171', fvg: '#A78BFA', bos: '#60A5FA', choch: '#F472B6', ob: '#38BDF8', sweep: '#FBBF24' },
    };
  }
  function isLight() {
    const t = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme');
    return t === 'light' || t === 'forest';
  }
  function hexToRgba(hex, alpha) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  function modColor(modId, styleKey, token) {
    const st = getState().modules[modId];
    const custom = st && st.style && st.style[styleKey];
    if (custom && /^#[0-9a-f]{6}$/i.test(custom)) return custom;
    const p = themePal();
    const mapped = TOKEN_MAP[token] || token;
    return (p.analysis && (p.analysis[token] || p.analysis[mapped])) || p.up || p.text || '#60A5FA';
  }
  function curTf() {
    const s = appState();
    return (s && s.tf) ? String(s.tf) : '15m';
  }
  function curSym() {
    const s = appState();
    return (s && s.sym) ? String(s.sym) : '';
  }
  function visibleOnTf(modId) {
    const st = getState();
    const m = st.modules[modId];
    if (!st.masterVisible || !m || !m.enabled || m.hidden) return false;
    const tf = curTf();
    return m.visibility ? m.visibility[tf] !== false : true;
  }

  function cloneJson(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; }
  }

  function syncToolbarClassicButtons() {
    try {
      const s = appState();
      const st = getState();
      const emaOn = !!(st.masterVisible && st.modules.emaCross && st.modules.emaCross.enabled);
      if (s && s.ind) s.ind.ema = emaOn;
      const emaBtn = document.getElementById('ind-ema');
      if (emaBtn) emaBtn.classList.toggle('active', emaOn);
      const stochOn = !!(st.masterVisible && st.modules.proStoch && st.modules.proStoch.enabled);
      const stBtn = document.getElementById('ind-stoch');
      if (stBtn) stBtn.classList.toggle('active', stochOn);
      const obOn = !!(st.masterVisible && st.modules.proOrderBlocks && st.modules.proOrderBlocks.enabled);
      const obBtn = document.getElementById('ind-ob');
      if (obBtn) obBtn.classList.toggle('active', obOn);
      if (typeof IND_PREFS !== 'undefined' && IND_PREFS.save) IND_PREFS.save();
    } catch (_) {}
  }

  function fmtPx(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    const abs = Math.abs(v);
    if (abs >= 1000) return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (abs >= 10) return v.toFixed(3);
    return v.toFixed(5);
  }

  function applyDash(ctx, style, hpr) {
    if (style === 'dashed') ctx.setLineDash([Math.max(4, Math.round(6 * hpr)), Math.max(3, Math.round(4 * hpr))]);
    else if (style === 'dotted') ctx.setLineDash([Math.max(1.5, Math.round(2 * hpr)), Math.max(2, Math.round(3 * hpr))]);
    else ctx.setLineDash([]);
  }

  // ── HTF Fetching (cached 60s via FEEDX, causal fallback to resampler) ───────
  function buildHtfMap(candles) {
    const eng = ENGINE();
    const map = {};
    if (!eng || !Array.isArray(candles) || candles.length < 5) return map;
    const sym = curSym();
    const needed = new Set(['5m', '15m', '1h', '4h', '1d']);
    const now = Date.now();
    needed.forEach(tf => {
      const k = sym + ':' + tf;
      const hit = _htfCache.get(k);
      if (hit && now - hit.at < 60000 && hit.bars.length) {
        map[tf] = hit.bars;
      } else {
        const sec = eng.TF_SEC[tf];
        if (sec) map[tf] = eng.resampleCandles(candles, sec);
      }
    });
    return map;
  }

  async function prefetchHtf() {
    const eng = ENGINE();
    const sym = curSym();
    const s = appState();
    const fx = appFeedx();
    if (!eng || !sym || !s || !s.wsConnected) return;
    if (!fx || typeof fx.request !== 'function') return;
    const dSym = appDerivSym(sym);
    if (!dSym) return;
    const st = getState();
    if (!st.masterVisible) return;
    const tfs = new Set();
    if (st.modules.emaCross && st.modules.emaCross.enabled && st.modules.emaCross.inputs.timeframe && st.modules.emaCross.inputs.timeframe !== 'cur') tfs.add(st.modules.emaCross.inputs.timeframe);
    if (st.modules.proOrderBlocks && st.modules.proOrderBlocks.enabled) (st.modules.proOrderBlocks.inputs.mtfTimeframes || []).forEach(t => { if (t !== 'cur') tfs.add(t); });
    if (st.modules.nsFvg && st.modules.nsFvg.enabled) (st.modules.nsFvg.inputs.mtfTimeframes || []).forEach(t => { if (t !== 'cur') tfs.add(t); });
    if (st.modules.nsLiquidity && st.modules.nsLiquidity.enabled) (st.modules.nsLiquidity.inputs.mtfTimeframes || []).forEach(t => { if (t !== 'cur') tfs.add(t); });
    if (st.modules.proMtfDash && st.modules.proMtfDash.enabled) (st.modules.proMtfDash.inputs.timeframes || []).forEach(t => tfs.add(t));
    const now = Date.now();
    for (const tf of tfs) {
      const sec = eng.TF_SEC[tf];
      if (!sec) continue;
      const k = sym + ':' + tf;
      const hit = _htfCache.get(k);
      if (hit && now - hit.at < 60000) continue;
      try {
        const msg = await fx.request(
          { ticks_history: dSym, adjust_start_time: 1, count: 160, end: 'latest', granularity: sec, style: 'candles' },
          9000, 3, { key: 'proind:' + k }
        );
        if (msg && Array.isArray(msg.candles) && msg.candles.length) {
          const bars = msg.candles.map(c => ({
            time: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close, vol: 0,
            confirmedTime: +c.epoch + sec,
          }));
          _htfCache.set(k, { at: Date.now(), bars });
          if (_htfCache.size > 30) _htfCache.delete(_htfCache.keys().next().value);
        }
      } catch (_) {}
    }
    recompute(true);
  }

  // ── Alerts bridge into window.ALERT_ENGINE ──────────────────────────────────
  function emitAlerts(alerts) {
    if (!alerts || !alerts.length || !root.ALERT_ENGINE || typeof root.ALERT_ENGINE.fire !== 'function') return;
    const st = getState();
    const sym = curSym();
    const s = appState();
    const symLbl = (s && s.symLabel) || sym;
    const tf = curTf().toUpperCase();
    for (const a of alerts) {
      let allowed = false;
      let title = '';
      let body = '';
      let modId = 'nsFvg';
      if (a.eventType === 'fvg_enter') {
        modId = 'nsFvg'; allowed = !!st.modules.nsFvg?.alerts?.fvgEnter;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} ${a.zoneType === 'ifvg' ? 'iFVG' : 'FVG'} Entry`;
        body = `${a.tf} zone ${Number(a.bottom).toFixed(4)} – ${Number(a.top).toFixed(4)}`;
      } else if (a.eventType === 'ifvg_flip') {
        modId = 'nsFvg'; allowed = !!st.modules.nsFvg?.alerts?.ifvgFlip;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} iFVG Flip`;
        body = `Closed through ${a.tf} FVG — flipped to ${a.dir === 'bull' ? 'Support' : 'Resistance'}.`;
      } else if (a.eventType === 'bos_confirmed') {
        modId = 'nsStructure'; allowed = !!st.modules.nsStructure?.alerts?.bosConfirmed;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} ${a.kind}`;
        body = `Confirmed break at ${Number(a.price).toFixed(4)}`;
      } else if (a.eventType === 'choch_confirmed') {
        modId = 'nsStructure'; allowed = !!st.modules.nsStructure?.alerts?.chochConfirmed;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} CHoCH`;
        body = `Structure shift confirmed at ${Number(a.price).toFixed(4)}`;
      } else if (a.eventType === 'ob_mitigated') {
        modId = 'nsStructure'; allowed = !!st.modules.nsStructure?.alerts?.obMitigated;
        title = `${symLbl} (${tf}) · OB Mitigated`;
        body = `${a.dir === 'bull' ? 'Bullish' : 'Bearish'} Order Block mitigated.`;
      } else if (a.eventType === 'liquidity_sweep') {
        modId = 'nsLiquidity'; allowed = !!st.modules.nsLiquidity?.alerts?.liquiditySweep;
        title = `${symLbl} (${tf}) · Liquidity Sweep (${a.side.toUpperCase()})`;
        body = `Swept level ${Number(a.price).toFixed(4)} and closed back inside.`;
      } else if (a.eventType === 'climax_exhaustion') {
        modId = 'proVolClimax'; allowed = !!st.modules.proVolClimax?.alerts?.climaxExhaustion;
        title = `${symLbl} (${tf}) · ${a.kind === 'BC' ? 'Buying Climax' : 'Selling Climax'}`;
        body = `Exhaustion spike near ${Number(a.price).toFixed(4)}.`;
      } else if (a.eventType === 'supertrend_flip') {
        modId = 'proTrendSuite'; allowed = !!st.modules.proTrendSuite?.alerts?.supertrendFlip;
        title = `${symLbl} (${tf}) · Supertrend ${a.dir === 'bull' ? 'BUY' : 'SELL'}`;
        body = `Direction flipped on close at ${Number(a.price).toFixed(4)}.`;
      } else if (a.eventType === 'ema_bull_cross' || a.eventType === 'ema_bear_cross') {
        modId = 'emaCross';
        allowed = a.eventType === 'ema_bull_cross' ? !!st.modules.emaCross?.alerts?.bullCross : !!st.modules.emaCross?.alerts?.bearCross;
        title = `${symLbl} (${tf}) · EMA ${a.fastLen}×${a.slowLen} ${a.dir === 'bull' ? 'Bullish Cross ↑' : 'Bearish Cross ↓'}`;
        body = `EMA ${a.fastLen} crossed ${a.dir === 'bull' ? 'above' : 'below'} EMA ${a.slowLen} at ${fmtPx(a.price)}.`;
      } else if (a.eventType === 'stoch_bull_cross' || a.eventType === 'stoch_bear_cross') {
        modId = 'proStoch';
        allowed = a.eventType === 'stoch_bull_cross' ? !!st.modules.proStoch?.alerts?.stochBullCross : !!st.modules.proStoch?.alerts?.stochBearCross;
        title = `${symLbl} (${tf}) · Stoch ${a.dir === 'bull' ? 'Oversold Bull Cross' : 'Overbought Bear Cross'}`;
        body = `%K ${Number(a.k).toFixed(1)} crossed %D ${Number(a.d).toFixed(1)}.`;
      } else if (a.eventType === 'ob_enter') {
        modId = 'proOrderBlocks';
        allowed = !!st.modules.proOrderBlocks?.alerts?.obTouch;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} ${a.tf} OB Touch${a.hasFvg ? ' ⚡FVG' : ''}`;
        body = `Price entered ${a.tf} Order Block ${fmtPx(a.bottom)} – ${fmtPx(a.top)}.`;
      } else if (a.eventType === 'ob_breaker_flip') {
        modId = 'proOrderBlocks';
        allowed = !!st.modules.proOrderBlocks?.alerts?.obBreakerFlip;
        title = `${symLbl} (${tf}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} Breaker Flip (${a.tf})`;
        body = `Broken OB flipped into Breaker Block ${fmtPx(a.bottom)} – ${fmtPx(a.top)}.`;
      }
      if (!allowed) continue;
      root.ALERT_ENGINE.fire({
        category: 'price',
        tag: `pro:${modId}:${a.eventType}:${sym}:${tf}:${a.barTime}`,
        title,
        body,
        sym,
        url: '/app?sym=' + encodeURIComponent(sym),
      });
    }
  }

  // ── Recomputation ───────────────────────────────────────────────────────────
  function recompute(immediate) {
    const run = () => {
      ensureAttached();
      const eng = ENGINE();
      const st = getState();
      if (!eng || !st.masterVisible) {
        _lastResult = null;
        if (_reqUpdate) _reqUpdate();
        renderSubPane();
        renderMtfHud();
        renderActiveStrip();
        return;
      }
      const s = appState();
      const candles = (s && Array.isArray(s.candles) && s.candles.length) ? s.candles : _lastCandles;
      if (!candles || candles.length < 5) return;
      _lastCandles = candles;
      const htfMap = buildHtfMap(candles);
      const masked = {
        masterVisible: st.masterVisible,
        maxZones: st.maxZones,
        modules: Object.fromEntries(Object.entries(st.modules).map(([id, m]) => [id, Object.assign({}, m, { enabled: visibleOnTf(id) })])),
      };
      _lastResult = eng.evaluateAll(candles, masked, { htfMap });
      emitAlerts(_lastResult.alerts);
      if (_reqUpdate) _reqUpdate();
      renderSubPane();
      renderMtfHud();
      renderActiveStrip();
    };
    if (immediate) { clearTimeout(_recalcTimer); run(); return; }
    clearTimeout(_recalcTimer);
    _recalcTimer = setTimeout(run, 80);
  }

  // ── 4K Bitmap Primitive Renderer ────────────────────────────────────────────
  function makePrimitive() {
    const drawImpl = (target) => {
      if (!_chart || !_series || !_lastResult || !getState().masterVisible) return;
      const res = _lastResult;
      const st = getState();
      const ts = _chart.timeScale();
      const candles = _lastCandles;
      if (!candles || !candles.length) return;
      const lastTime = candles[candles.length - 1].time;

      target.useBitmapCoordinateSpace(scope => {
        const ctx = scope.context;
        const hpr = scope.horizontalPixelRatio;
        const vpr = scope.verticalPixelRatio;
        const W = scope.bitmapSize.width;
        const H = scope.bitmapSize.height;
        const px = v => Math.round(v * hpr);
        const py = v => Math.round(v * vpr);
        const xOf = t => {
          const c = ts.timeToCoordinate(t);
          return c == null ? null : px(c);
        };
        const yOf = price => {
          const c = _series.priceToCoordinate(price);
          return c == null ? null : py(c);
        };
        const rightEdge = W - px(6);
        const fontPx = Math.max(9, Math.round(10 * vpr));
        ctx.font = `600 ${fontPx}px Geist, system-ui, sans-serif`;
        ctx.textBaseline = 'middle';

        /* Labels never print over each other: a taken spot moves the label a line up or down, and when
           there is no free line within two steps it is left out (its box or line still shows). */
        const taken = [];
        const label = (txt, x, y, away = 1) => {
          const w = ctx.measureText(txt).width, h = fontPx * 1.15;
          for (const k of [0, 1, 2, -1]) {
            const yy = y + away * k * h;
            if (taken.some(r => x < r.x + r.w + px(3) && x + w + px(3) > r.x && yy - h / 2 < r.y + r.h && yy + h / 2 > r.y)) continue;
            taken.push({ x, y: yy - h / 2, w, h }); ctx.fillText(txt, x, yy); return true;
          }
          return false;
        };

        const drawBox = (t0, t1, topP, botP, fillCol, borderCol, name, extend, midline) => {
          const y1 = yOf(topP), y2 = yOf(botP);
          if (y1 == null || y2 == null) return;
          const x0raw = xOf(t0);
          const x0 = x0raw != null ? x0raw : 0;
          const x1 = extend ? rightEdge : (xOf(t1) != null ? xOf(t1) : rightEdge);
          if (x1 <= x0 || x1 < 0 || x0 > W) return;
          const top = Math.min(y1, y2), h = Math.max(py(2), Math.abs(y2 - y1));
          ctx.fillStyle = fillCol;
          ctx.fillRect(x0, top, x1 - x0, h);
          ctx.strokeStyle = borderCol;
          ctx.lineWidth = Math.max(1, Math.round(hpr));
          ctx.strokeRect(x0, top, x1 - x0, h);
          if (midline) {
            ctx.save();
            ctx.setLineDash([px(4), px(3)]);
            ctx.beginPath();
            const ym = Math.round(top + h / 2);
            ctx.moveTo(x0, ym);
            ctx.lineTo(x1, ym);
            ctx.stroke();
            ctx.restore();
          }
          if (name) {
            const tw = ctx.measureText(name).width;
            const lx = Math.max(x0 + px(4), Math.min(x1 - tw - px(4), rightEdge - tw - px(4)));
            ctx.fillStyle = borderCol;
            label(name, lx, top + Math.min(h / 2, fontPx * 0.8 + py(2)));
          }
        };

        const drawHLine = (t0, price, col, name, dashed, endTime) => {
          const y = yOf(price);
          if (y == null) return;
          const x0 = Math.max(0, xOf(t0) != null ? xOf(t0) : 0);
          const x1 = endTime != null ? (xOf(endTime) != null ? Math.min(rightEdge, xOf(endTime)) : rightEdge) : rightEdge;
          if (x1 <= x0) return;
          ctx.save();
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(1, Math.round(hpr));
          if (dashed) ctx.setLineDash([px(4), px(3)]);
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
          ctx.stroke();
          if (name) {
            ctx.fillStyle = col;
            const tw = ctx.measureText(name).width;
            label(name, Math.max(x0 + px(3), x1 - tw - px(4)), y - fontPx * 0.75, -1);
          }
          ctx.restore();
        };

        const alphaBase = ((st.modules.nsFvg && st.modules.nsFvg.style.opacity) || 16) / 100;

        // 1. Sessions & Killzones (draw behind everything)
        if (res.sessions && st.modules.smcSessions.enabled) {
          const sc = st.modules.smcSessions;
          const sOp = (sc.style.opacity || 9) / 100;
          const p = themePal();
          const sMap = {
            asia: (p.sessions && p.sessions.tyo) || (p.analysis && p.analysis.alert) || '#38BDF8',
            london: (p.sessions && p.sessions.ldn) || (p.analysis && p.analysis.up) || '#34D399',
            ny_am: (p.sessions && p.sessions.nyc) || (p.analysis && p.analysis.bos) || '#F59E0B',
            ny_pm: (p.sessions && p.sessions.overlapAlt) || (p.analysis && p.analysis.choch) || '#A78BFA',
          };
          for (const bx of res.sessions.boxes) {
            const x0 = xOf(bx.startTime), x1 = xOf(bx.endTime);
            const y1 = yOf(bx.high), y2 = yOf(bx.low);
            if (x0 == null || x1 == null || y1 == null || y2 == null) continue;
            const col = sMap[bx.id] || p.analysis.bos;
            ctx.fillStyle = hexToRgba(col, sOp);
            const w = Math.max(px(4), x1 - x0);
            ctx.fillRect(x0, Math.min(y1, y2), w, Math.max(py(2), Math.abs(y2 - y1)));
            if (sc.style.showLabels !== false) {
              ctx.fillStyle = col;
              ctx.fillText(bx.name, x0 + px(3), Math.min(y1, y2) + fontPx * 0.7);
            }
            if (sc.inputs.showSessionHL) {
              const extEnd = sc.inputs.extendHL !== false ? null : bx.endTime;
              drawHLine(bx.startTime, bx.high, hexToRgba(col, 0.55), '', true, extEnd);
              drawHLine(bx.startTime, bx.low, hexToRgba(col, 0.55), '', true, extEnd);
            }
          }
        }

        // 2. Premium / Discount / EQ / OTE
        if (res.premDisc && st.modules.smcPremDisc.enabled) {
          const pd = res.premDisc, cfg = st.modules.smcPremDisc.inputs;
          const premC = modColor('smcPremDisc', 'premiumColor', 'resistance');
          const discC = modColor('smcPremDisc', 'discountColor', 'support');
          const oteC = modColor('smcPremDisc', 'oteColor', 'fvg');
          if (cfg.showZones !== false) {
            drawBox(pd.startTime, lastTime, pd.high, pd.eq, hexToRgba(premC, isLight() ? 0.06 : 0.08), hexToRgba(premC, 0.3), 'PREMIUM', true, false);
            drawBox(pd.startTime, lastTime, pd.eq, pd.low, hexToRgba(discC, isLight() ? 0.06 : 0.08), hexToRgba(discC, 0.3), 'DISCOUNT', true, false);
          }
          if (cfg.showEq !== false) drawHLine(pd.startTime, pd.eq, hexToRgba(themePal().text, 0.45), 'EQ 50%', true);
          if (cfg.showOte !== false) {
            drawBox(pd.startTime, lastTime, pd.oteTop, pd.oteBottom, hexToRgba(oteC, 0.14), oteC, 'OTE 62-79%', true, false);
            if (cfg.showSweetSpot !== false) drawHLine(pd.startTime, pd.sweetSpot, oteC, '70.5%', true);
          }
        }

        // 3. Volume Imbalance / NDOG / NWOG
        if (res.imbGaps && st.modules.smcImbGaps.enabled) {
          const cfg = st.modules.smcImbGaps.inputs;
          const viC = modColor('smcImbGaps', 'viColor', 'fvg');
          const gC = modColor('smcImbGaps', 'gapColor', 'sweep');
          for (const z of res.imbGaps.zones) {
            const col = z.type === 'vi' ? viC : gC;
            drawBox(z.startTime, z.confirmedTime, z.top, z.bottom, hexToRgba(col, 0.12), col, z.type.toUpperCase(), cfg.extendRight !== false, false);
          }
        }

        // 4b. Institutional Order Blocks (LuxAlgo ATR + Volumetric Meter + FVG + Breakers)
        if (res.orderBlocks && visibleOnTf('proOrderBlocks')) {
          const m = st.modules.proOrderBlocks;
          const bullC = modColor('proOrderBlocks', 'bullColor', 'support');
          const bearC = modColor('proOrderBlocks', 'bearColor', 'resistance');
          const brkC = modColor('proOrderBlocks', 'breakerColor', 'sweep');
          const obAlpha = Math.max(0.05, Math.min(0.42, (Number(m.style.opacity != null ? m.style.opacity : 15)) / 100));
          const ext = m.inputs.extendRight !== false;
          const showLbl = m.style.showLabels !== false;
          const showMid = m.inputs.showMidline !== false;
          const showMeter = m.inputs.showVolMeter !== false;
          const showFvg = m.inputs.showFvgBadge !== false;

          for (const ob of res.orderBlocks.orderBlocks) {
            if (ob.dir === 'bull' && m.style.showBull === false) continue;
            if (ob.dir === 'bear' && m.style.showBear === false) continue;
            const col = ob.dir === 'bull' ? bullC : bearC;
            const y1 = yOf(ob.top), y2 = yOf(ob.bottom);
            if (y1 == null || y2 == null) continue;
            const x0r = xOf(ob.startTime);
            const x0 = x0r != null ? Math.max(0, x0r) : 0;
            const x1 = ext ? rightEdge : (xOf(ob.confirmedTime) != null ? xOf(ob.confirmedTime) : rightEdge);
            if (x1 <= x0 || x1 < 0 || x0 > W) continue;
            const top = Math.min(y1, y2), h = Math.max(py(4), Math.abs(y2 - y1));
            const fillOp = ob.mitigated ? obAlpha * 0.45 : obAlpha;

            ctx.save();
            ctx.fillStyle = hexToRgba(col, fillOp);
            ctx.fillRect(x0, top, x1 - x0, h);
            ctx.strokeStyle = hexToRgba(col, ob.mitigated ? 0.35 : 0.82);
            ctx.lineWidth = Math.max(1, Math.round(hpr));
            ctx.strokeRect(x0, top, x1 - x0, h);

            if (showMid) {
              ctx.save();
              ctx.strokeStyle = hexToRgba(col, ob.mitigated ? 0.25 : 0.55);
              ctx.setLineDash([px(4), px(3)]);
              const ym = Math.round(top + h / 2);
              ctx.beginPath(); ctx.moveTo(x0, ym); ctx.lineTo(x1, ym); ctx.stroke();
              ctx.restore();
            }

            if (showMeter && h >= py(6)) {
              const barW = Math.max(px(3), Math.round(px(4)));
              const buyH = Math.round((ob.buyPct / 100) * h);
              const sellH = h - buyH;
              ctx.fillStyle = hexToRgba(bullC, ob.mitigated ? 0.45 : 0.92);
              ctx.fillRect(x0, top + sellH, barW, buyH);
              ctx.fillStyle = hexToRgba(bearC, ob.mitigated ? 0.45 : 0.92);
              ctx.fillRect(x0, top, barW, sellH);
            }

            if (showLbl) {
              const sign = ob.dir === 'bull' ? '+OB' : '-OB';
              const fvgTag = (showFvg && ob.hasFvg) ? ' · ⚡FVG' : '';
              const pctTag = showMeter ? ` · ${ob.strength}%` : '';
              const mitTag = ob.mitigated ? ' (MIT)' : '';
              const lbl = `${ob.tf} ${sign}${fvgTag}${pctTag}${mitTag}`;
              ctx.font = `700 ${fontPx}px Geist, system-ui, sans-serif`;
              const tw = ctx.measureText(lbl).width;
              const lx = Math.max(x0 + px(7), Math.min(x1 - tw - px(5), rightEdge - tw - px(5)));
              ctx.fillStyle = ob.mitigated ? hexToRgba(col, 0.55) : col;
              label(lbl, lx, top + Math.min(h / 2, fontPx * 0.78 + py(2)));
            }
            ctx.restore();
          }

          if (m.inputs.showBreakers !== false && res.orderBlocks.breakers.length) {
            for (const bb of res.orderBlocks.breakers) {
              const y1 = yOf(bb.top), y2 = yOf(bb.bottom);
              if (y1 == null || y2 == null) continue;
              const x0 = Math.max(0, xOf(bb.confirmedTime) != null ? xOf(bb.confirmedTime) : 0);
              const x1 = ext ? rightEdge : (x0 + px(60));
              if (x1 <= x0) continue;
              const top = Math.min(y1, y2), h = Math.max(py(3), Math.abs(y2 - y1));
              ctx.save();
              ctx.fillStyle = hexToRgba(brkC, obAlpha * 0.75);
              ctx.fillRect(x0, top, x1 - x0, h);
              ctx.strokeStyle = brkC;
              ctx.lineWidth = Math.max(1, Math.round(hpr));
              ctx.setLineDash([px(5), px(3)]);
              ctx.strokeRect(x0, top, x1 - x0, h);
              if (showLbl) {
                const lbl = `${bb.tf} ${bb.dir === 'bull' ? '+BB' : '-BB'}`;
                const tw = ctx.measureText(lbl).width;
                ctx.fillStyle = brkC;
                label(lbl, Math.max(x0 + px(4), x1 - tw - px(5)), top + Math.min(h / 2, fontPx * 0.78 + py(2)));
              }
              ctx.restore();
            }
          }
        }

        // 4. Nephew_Sam_ FVG / iFVG
        if (res.fvg && st.modules.nsFvg.enabled) {
          const m = st.modules.nsFvg;
          const bullC = modColor('nsFvg', 'bullColor', 'support');
          const bearC = modColor('nsFvg', 'bearColor', 'resistance');
          const ibullC = modColor('nsFvg', 'ifvgBullColor', 'fvg');
          const ibearC = modColor('nsFvg', 'ifvgBearColor', 'choch');
          for (const z of res.fvg.zones) {
            if (z.dir === 'bull' && m.style.showBull === false) continue;
            if (z.dir === 'bear' && m.style.showBear === false) continue;
            const col = z.inverted ? (z.dir === 'bull' ? ibullC : ibearC) : (z.dir === 'bull' ? bullC : bearC);
            const lbl = m.style.showLabels !== false ? `${z.tf} ${z.inverted ? 'iFVG' : 'FVG'}` : '';
            drawBox(z.startTime, z.confirmedTime, z.top, z.bottom, hexToRgba(col, alphaBase), col, lbl, m.inputs.extendRight !== false, m.inputs.showMidline !== false);
          }
        }

        // 5. Market Structure BOS/CHoCH/MSB + OB / BB / MB / Leg FVGs
        if (res.structure && st.modules.nsStructure.enabled) {
          const m = st.modules.nsStructure;
          const bosB = modColor('nsStructure', 'bosBullColor', 'bos');
          const bosS = modColor('nsStructure', 'bosBearColor', 'resistance');
          const chochC = modColor('nsStructure', 'chochColor', 'choch');
          const obB = modColor('nsStructure', 'obBullColor', 'ob');
          const obS = modColor('nsStructure', 'obBearColor', 'resistance');
          const bbC = modColor('nsStructure', 'bbColor', 'sweep');

          if (m.inputs.showOb !== false) {
            for (const b of res.structure.orderBlocks) {
              const c = b.dir === 'bull' ? obB : obS;
              drawBox(b.startTime, b.confirmedTime, b.top, b.bottom, hexToRgba(c, 0.14), c, `${b.dir === 'bull' ? '+' : '-'}OB`, m.inputs.obExtendRight !== false, true);
            }
          }
          if (m.inputs.showBb !== false) {
            for (const b of res.structure.breakerBlocks) {
              drawBox(b.startTime, b.confirmedTime, b.top, b.bottom, hexToRgba(bbC, 0.14), bbC, 'BB', true, false);
            }
          }
          if (m.inputs.showMb) {
            for (const b of res.structure.mitigationBlocks) {
              drawBox(b.startTime, b.confirmedTime, b.top, b.bottom, hexToRgba(bbC, 0.1), bbC, 'MB', true, false);
            }
          }
          if (m.inputs.showLegFvg !== false) {
            for (const b of res.structure.legFvgs) {
              const c = b.dir === 'bull' ? modColor('nsFvg', 'bullColor', 'support') : modColor('nsFvg', 'bearColor', 'resistance');
              drawBox(b.startTime, b.confirmedTime, b.top, b.bottom, hexToRgba(c, 0.1), c, 'L-FVG', true, false);
            }
          }
          // The same level broken at both scales is one event: the swing's name stands, not two names on top of each other.
          const shown = b => !((b.kind.startsWith('BOS') && m.inputs.showBos === false) || (b.kind.startsWith('CHoCH') && m.inputs.showChoch === false) || (b.kind.startsWith('MSB') && m.inputs.showMsb === false));
          const swings = new Set(res.structure.breaks.filter(b => b.scope === 'swing' && shown(b)).map(b => `${b.dir}|${b.pivotTime}`));
          for (const br of res.structure.breaks) {
            if (br.scope === 'internal' && (m.style.showInternalLines === false || swings.has(`${br.dir}|${br.pivotTime}`))) continue;
            if (!shown(br)) continue;
            const y = yOf(br.price);
            const x0 = xOf(br.pivotTime), x1 = xOf(br.confirmedTime);
            if (y == null || x0 == null || x1 == null) continue;
            const col = br.kind.startsWith('BOS') ? (br.dir === 'bull' ? bosB : bosS) : chochC;
            ctx.save();
            ctx.strokeStyle = col;
            ctx.lineWidth = Math.max(1, Math.round((br.scope === 'swing' ? 1.5 : 1) * hpr));
            if (br.tentative || br.scope === 'internal') ctx.setLineDash([px(3), px(3)]);
            ctx.beginPath();
            ctx.moveTo(x0, y);
            ctx.lineTo(x1, y);
            ctx.stroke();
            ctx.fillStyle = col;
            const tw = ctx.measureText(br.kind).width;
            label(br.kind, Math.round((x0 + x1 - tw) / 2), y + (br.dir === 'bull' ? -fontPx * 0.75 : fontPx * 0.75), br.dir === 'bull' ? -1 : 1);
            ctx.restore();
          }
        }

        // 6. Liquidity Pools, EQH/EQL, Sweeps, PDH/PDL/PWH/PWL/PMH/PML
        if (res.liquidity && st.modules.nsLiquidity.enabled) {
          const m = st.modules.nsLiquidity;
          const bslC = modColor('nsLiquidity', 'bslColor', 'resistance');
          const sslC = modColor('nsLiquidity', 'sslColor', 'support');
          const swC = modColor('nsLiquidity', 'sweepColor', 'sweep');
          const lblOn = m.style.showLabels !== false;
          for (const pl of res.liquidity.pools) {
            drawHLine(pl.startTime, pl.price, pl.side === 'bsl' ? hexToRgba(bslC, 0.7) : hexToRgba(sslC, 0.7), lblOn ? `${pl.tf} ${pl.side.toUpperCase()}` : '', true);
          }
          for (const eq of res.liquidity.eqLevels) {
            drawHLine(eq.startTime, eq.price, eq.side === 'bsl' ? bslC : sslC, lblOn ? eq.kind : '', false);
          }
          for (const rf of res.liquidity.refLevels) {
            drawHLine(rf.startTime, rf.price, rf.side === 'bsl' ? bslC : sslC, lblOn ? rf.label : '', true);
          }
          if (m.inputs.showSweeps !== false) {
            for (const sw of res.liquidity.sweeps) {
              const x = xOf(sw.barTime), y = yOf(sw.sweepPrice);
              if (x == null || y == null) continue;
              ctx.fillStyle = swC;
              ctx.beginPath();
              ctx.arc(x, y, px(3.5), 0, Math.PI * 2);
              ctx.fill();
              if (lblOn) ctx.fillText('⚡ SWP', x + px(4), y + (sw.side === 'bsl' ? -fontPx * 0.8 : fontPx * 0.8));
            }
          }
        }

        // 7. Volume Profile + Footprint Proxy + Absorption
        if (res.orderFlow && st.modules.proOrderFlow.enabled) {
          const m = st.modules.proOrderFlow;
          const of = res.orderFlow;
          const pocC = modColor('proOrderFlow', 'pocColor', 'sweep');
          const vaC = modColor('proOrderFlow', 'vaColor', 'bos');
          if (m.inputs.showVp !== false && of.vp && of.vp.bins.length) {
            const maxBin = Math.max(...of.vp.bins, 1e-9);
            const profW = px(78);
            const step = (of.vp.maxP - of.vp.minP) / of.vp.bins.length;
            for (let i = 0; i < of.vp.bins.length; i++) {
              const yA = yOf(of.vp.minP + i * step);
              const yB = yOf(of.vp.minP + (i + 1) * step);
              if (yA == null || yB == null) continue;
              const bw = Math.round((of.vp.bins[i] / maxBin) * profW);
              ctx.fillStyle = hexToRgba(vaC, 0.22);
              ctx.fillRect(rightEdge - bw, Math.min(yA, yB), bw, Math.max(1, Math.abs(yB - yA) - 1));
            }
            if (m.inputs.showPocVahVal !== false && of.vp.poc != null) {
              drawHLine(candles[0].time, of.vp.poc, pocC, 'POC (Proxy)', false);
              drawHLine(candles[0].time, of.vp.vah, hexToRgba(vaC, 0.75), 'VAH', true);
              drawHLine(candles[0].time, of.vp.val, hexToRgba(vaC, 0.75), 'VAL', true);
            }
          }
          if (m.inputs.showFootprint !== false) {
            for (const imb of of.imbalances) {
              const x = xOf(imb.time), y = yOf(imb.price);
              if (x == null || y == null) continue;
              ctx.fillStyle = imb.dir === 'bull' ? themePal().analysis.support : themePal().analysis.resistance;
              ctx.fillText(imb.dir === 'bull' ? '▲' : '▼', x - px(3), y + (imb.dir === 'bull' ? py(9) : -py(9)));
            }
          }
          if (m.inputs.showAbsorption !== false) {
            for (const ab of of.absorptions) {
              const x = xOf(ab.time), y = yOf(ab.price);
              if (x == null || y == null) continue;
              ctx.strokeStyle = pocC;
              ctx.lineWidth = Math.max(1, Math.round(1.5 * hpr));
              ctx.beginPath();
              ctx.arc(x, y, px(4), 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        }

        // 8. Displacement & Volume Climax markers
        if (res.displacement && st.modules.smcDisplacement.enabled && st.modules.smcDisplacement.style.showMarkers !== false) {
          for (const dm of res.displacement.markers) {
            const b = candles[dm.idx]; if (!b) continue;
            const x = xOf(dm.time), y = yOf(dm.dir === 'bull' ? b.low : b.high);
            if (x == null || y == null) continue;
            ctx.fillStyle = themePal().analysis.sweep;
            ctx.fillText('⚡', x - px(4), y + (dm.dir === 'bull' ? py(10) : -py(10)));
          }
        }
        if (res.climax && st.modules.proVolClimax.enabled && st.modules.proVolClimax.style.showLabels !== false) {
          for (const ev of res.climax.events) {
            const x = xOf(ev.time), y = yOf(ev.price);
            if (x == null || y == null) continue;
            ctx.fillStyle = ev.kind === 'SC' ? themePal().analysis.support : themePal().analysis.resistance;
            ctx.fillText(ev.label, x - px(6), y + (ev.kind === 'SC' ? py(12) : -py(12)));
          }
        }

        // 9. Trend Suite: Supertrend, KAMA, HMA, EMA Ribbon
        if (res.trend && st.modules.proTrendSuite.enabled) {
          const m = st.modules.proTrendSuite;
          const t = res.trend;
          const bullC = modColor('proTrendSuite', 'bullColor', 'support');
          const bearC = modColor('proTrendSuite', 'bearColor', 'resistance');
          const drawLineArr = (arr, colFn, width) => {
            ctx.lineWidth = Math.max(1, Math.round((width || 1.5) * hpr));
            let open = false;
            for (let i = 0; i < candles.length; i++) {
              const v = arr[i];
              if (v == null) { open = false; continue; }
              const x = xOf(candles[i].time), y = yOf(v);
              if (x == null || y == null) { open = false; continue; }
              const col = colFn(i);
              if (!open || (i > 0 && colFn(i - 1) !== col)) {
                if (open) ctx.stroke();
                ctx.beginPath();
                ctx.strokeStyle = col;
                ctx.moveTo(x, y);
                open = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
            if (open) ctx.stroke();
          };
          if (m.inputs.showSupertrend !== false) {
            drawLineArr(t.supertrend, i => t.dir[i] === 1 ? bullC : bearC, 1.8);
            if (m.inputs.showSignals !== false) {
              for (const fl of t.flips) {
                const x = xOf(fl.time), y = yOf(fl.price);
                if (x == null || y == null) continue;
                ctx.fillStyle = fl.dir === 'bull' ? bullC : bearC;
                ctx.fillText(fl.dir === 'bull' ? 'ST BUY' : 'ST SELL', x - px(14), y + (fl.dir === 'bull' ? py(13) : -py(13)));
              }
            }
          }
          if (m.inputs.showKama) drawLineArr(t.kama, () => modColor('proTrendSuite', 'kamaColor', 'sweep'), 1.5);
          if (m.inputs.showHma) drawLineArr(t.hma, () => modColor('proTrendSuite', 'hmaColor', 'bos'), 1.5);
          if (m.inputs.showEmaRibbon && t.ribbon.length) {
            t.ribbon.forEach((rb, idx) => drawLineArr(rb.values, () => hexToRgba(bullC, 0.35 + idx * 0.12), 1));
          }
        }

        // 10. EMA Cross (20 / 50 Close + Ribbon Cloud + Confirmed Cross Badges + Axis Pills)
        if (res.emaCross && visibleOnTf('emaCross')) {
          const ec = res.emaCross;
          const m = st.modules.emaCross;
          const fastC = modColor('emaCross', 'fastColor', 'sweep');
          const slowC = modColor('emaCross', 'slowColor', 'bos');
          const trendC = modColor('emaCross', 'trendColor', 'choch');
          const vwapC = modColor('emaCross', 'vwapColor', 'fvg');
          const cloudBullC = modColor('emaCross', 'cloudBullColor', 'support');
          const cloudBearC = modColor('emaCross', 'cloudBearColor', 'resistance');
          const crossBullC = modColor('emaCross', 'crossBullColor', 'support');
          const crossBearC = modColor('emaCross', 'crossBearColor', 'resistance');
          const cloudOp = Math.max(0, Math.min(0.45, (Number(m.style.cloudOpacity != null ? m.style.cloudOpacity : 14)) / 100));

          // 10a. Ribbon Cloud Fill with exact cross-point linear interpolation
          if (m.inputs.showCloud !== false && cloudOp > 0 && m.inputs.fastEnabled !== false && m.inputs.slowEnabled !== false) {
            ctx.save();
            for (let i = 1; i < candles.length; i++) {
              const f0 = ec.fast[i - 1], s0 = ec.slow[i - 1];
              const f1 = ec.fast[i], s1 = ec.slow[i];
              if (f0 == null || s0 == null || f1 == null || s1 == null) continue;
              const x0 = xOf(candles[i - 1].time), x1 = xOf(candles[i].time);
              const yf0 = yOf(f0), ys0 = yOf(s0), yf1 = yOf(f1), ys1 = yOf(s1);
              if (x0 == null || x1 == null || yf0 == null || ys0 == null || yf1 == null || ys1 == null) continue;
              if (x1 < 0 || x0 > rightEdge + px(12)) continue;
              const d0 = f0 - s0, d1 = f1 - s1;
              if ((d0 >= 0 && d1 >= 0) || (d0 <= 0 && d1 <= 0)) {
                ctx.fillStyle = hexToRgba(d0 + d1 >= 0 ? cloudBullC : cloudBearC, cloudOp);
                ctx.beginPath();
                ctx.moveTo(x0, yf0);
                ctx.lineTo(x1, yf1);
                ctx.lineTo(x1, ys1);
                ctx.lineTo(x0, ys0);
                ctx.closePath();
                ctx.fill();
              } else {
                const t = d0 / (d0 - d1);
                const xc = x0 + (x1 - x0) * t;
                const yc = yf0 + (yf1 - yf0) * t;
                ctx.fillStyle = hexToRgba(d0 > 0 ? cloudBullC : cloudBearC, cloudOp);
                ctx.beginPath();
                ctx.moveTo(x0, yf0); ctx.lineTo(xc, yc); ctx.lineTo(x0, ys0); ctx.closePath(); ctx.fill();
                ctx.fillStyle = hexToRgba(d1 > 0 ? cloudBullC : cloudBearC, cloudOp);
                ctx.beginPath();
                ctx.moveTo(xc, yc); ctx.lineTo(x1, yf1); ctx.lineTo(x1, ys1); ctx.closePath(); ctx.fill();
              }
            }
            ctx.restore();
          }

          const drawCrispMa = (arr, col, widthPx, styleName) => {
            ctx.save();
            ctx.strokeStyle = col;
            ctx.lineWidth = Math.max(1, (Number(widthPx) || 2) * hpr);
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            applyDash(ctx, styleName || 'solid', hpr);
            ctx.beginPath();
            let open = false;
            for (let i = 0; i < candles.length; i++) {
              const v = arr[i];
              if (v == null || !Number.isFinite(v)) { open = false; continue; }
              const x = xOf(candles[i].time), y = yOf(v);
              if (x == null || y == null) { open = false; continue; }
              if (!open) { ctx.moveTo(x, y); open = true; } else ctx.lineTo(x, y);
            }
            if (open) ctx.stroke();
            ctx.restore();
          };

          if (m.inputs.trendEnabled) drawCrispMa(ec.trend, trendC, m.style.trendWidth || 2, m.style.trendLineStyle || 'dashed');
          if (m.inputs.showVwap) drawCrispMa(ec.vwap, vwapC, m.style.vwapWidth || 1, m.style.vwapLineStyle || 'dashed');
          if (m.inputs.slowEnabled !== false) drawCrispMa(ec.slow, slowC, m.style.slowWidth || 2, m.style.slowLineStyle || 'solid');
          if (m.inputs.fastEnabled !== false) drawCrispMa(ec.fast, fastC, m.style.fastWidth || 2, m.style.fastLineStyle || 'solid');

          // 10b. Confirmed Crossover Markers & Labels
          if (m.inputs.showCrossMarkers !== false && ec.crosses.length) {
            ctx.save();
            const badgeFont = Math.max(9, Math.round(9.5 * vpr));
            ctx.font = `700 ${badgeFont}px Geist, system-ui, sans-serif`;
            ctx.textBaseline = 'middle';
            for (const cr of ec.crosses) {
              const x = xOf(cr.time);
              const yCross = yOf(cr.price);
              if (x == null || yCross == null || x < -px(20) || x > rightEdge + px(20)) continue;
              const isBull = cr.dir === 'bull';
              const col = isBull ? crossBullC : crossBearC;
              // Crisp ring at exact crossing point
              ctx.beginPath();
              ctx.fillStyle = themePal().canvasBg || '#0C1018';
              ctx.arc(x, yCross, px(4), 0, Math.PI * 2);
              ctx.fill();
              ctx.beginPath();
              ctx.strokeStyle = col;
              ctx.lineWidth = Math.max(1.5, Math.round(2 * hpr));
              ctx.arc(x, yCross, px(4), 0, Math.PI * 2);
              ctx.stroke();

              if (m.inputs.showCrossLabels !== false) {
                const anchorY = yOf(isBull ? cr.candleLow : cr.candleHigh);
                const pyLabel = anchorY != null ? (isBull ? anchorY + py(15) : anchorY - py(15)) : (isBull ? yCross + py(16) : yCross - py(16));
                const txt = cr.label;
                const tw = ctx.measureText(txt).width;
                const pw = tw + px(8), ph = badgeFont + py(6);
                const rx = Math.round(x - pw / 2), ry = Math.round(pyLabel - ph / 2);
                // solid underneath, so a structure label behind it does not show through
                ctx.fillStyle = themePal().canvasBg || (isLight() ? '#FFFFFF' : '#0C1018');
                if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(rx, ry, pw, ph, px(4)); ctx.fill(); } else ctx.fillRect(rx, ry, pw, ph);
                ctx.fillStyle = hexToRgba(col, isLight() ? 0.16 : 0.22);
                ctx.strokeStyle = col;
                ctx.lineWidth = Math.max(1, Math.round(hpr));
                if (ctx.roundRect) {
                  ctx.beginPath(); ctx.roundRect(rx, ry, pw, ph, px(4)); ctx.fill(); ctx.stroke();
                } else {
                  ctx.fillRect(rx, ry, pw, ph); ctx.strokeRect(rx, ry, pw, ph);
                }
                ctx.fillStyle = col;
                ctx.fillText(txt, rx + px(4), ry + ph / 2);
              }
            }
            ctx.restore();
          }

          // 10c. Crisp Right-Edge Value Pills
          if (m.style.showPriceLabels !== false) {
            const drawEndTag = (val, col, tag) => {
              if (val == null || !Number.isFinite(val)) return;
              const y = yOf(val);
              if (y == null || y < px(12) || y > H - px(12)) return;
              const txt = `${tag} ${fmtPx(val)}`;
              const tfPx = Math.max(9, Math.round(9.5 * vpr));
              ctx.save();
              ctx.font = `700 ${tfPx}px "JetBrains Mono", ui-monospace, monospace`;
              const tw = ctx.measureText(txt).width;
              const pw = tw + px(8), ph = tfPx + py(5);
              const rx = Math.round(W - pw - px(4)), ry = Math.round(y - ph / 2);
              ctx.fillStyle = col;
              if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(rx, ry, pw, ph, px(4)); ctx.fill(); }
              else ctx.fillRect(rx, ry, pw, ph);
              ctx.fillStyle = '#FFFFFF';
              ctx.fillText(txt, rx + px(4), ry + ph / 2);
              ctx.restore();
            };
            if (m.inputs.fastEnabled !== false) drawEndTag(ec.latest.fast, fastC, `E${ec.fastLen}`);
            if (m.inputs.slowEnabled !== false) drawEndTag(ec.latest.slow, slowC, `E${ec.slowLen}`);
            if (m.inputs.trendEnabled) drawEndTag(ec.latest.trend, trendC, `E${ec.trendLen}`);
          }
        }
      });
    };

    const view = { zOrder: () => 'top', renderer: () => ({ draw: drawImpl }) };
    return {
      attached(p) { _reqUpdate = p.requestUpdate; },
      detached() { _reqUpdate = null; },
      updateAllViews() {},
      paneViews() { return [view]; },
    };
  }

  // ── Synchronized Sub-Pane (CRSI / DPO / Multi-Osc / CVD) ───────────────────
  function ensureSubPane() {
    let sp = document.getElementById('proIndSubPane');
    if (sp) return sp;
    const row = document.getElementById('chartRow');
    if (!row || !row.parentNode) return null;
    sp = document.createElement('div');
    sp.id = 'proIndSubPane';
    sp.hidden = true;
    sp.innerHTML = '<canvas id="proIndSubCanvas"></canvas><div class="pro-sub-legend" id="proSubLegend"></div>';
    row.parentNode.insertBefore(sp, row.nextSibling);
    return sp;
  }

  function renderSubPane() {
    if (_rafSub) cancelAnimationFrame(_rafSub);
    _rafSub = requestAnimationFrame(() => {
      _rafSub = 0;
      ensureAttached();
      const st = getState();
      const showOsc = !!(st.masterVisible && _lastResult && _lastResult.oscillators && visibleOnTf('proOscillators'));
      const showCvd = !!(st.masterVisible && _lastResult && _lastResult.orderFlow && visibleOnTf('proOrderFlow') && st.modules.proOrderFlow.inputs.showCvd !== false);
      const showStoch = !!(st.masterVisible && _lastResult && _lastResult.stoch && visibleOnTf('proStoch'));
      const sp = ensureSubPane();
      if (!sp) return;
      const wasHidden = sp.hidden;
      if (!showOsc && !showCvd && !showStoch) {
        sp.hidden = true;
        if (!wasHidden) try { root.dispatchEvent(new Event('resize')); } catch (_) {}
        return;
      }
      sp.hidden = false;
      if (wasHidden) {
        try { root.dispatchEvent(new Event('resize')); } catch (_) {}
      }

      const cv = document.getElementById('proIndSubCanvas');
      const leg = document.getElementById('proSubLegend');
      if (!cv || !_chart) return;
      const rect = sp.getBoundingClientRect();
      const dpr = Math.max(1, root.devicePixelRatio || 1);
      const cw = Math.max(1, Math.floor(rect.width * dpr));
      const ch = Math.max(1, Math.floor(rect.height * dpr));
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, cw, ch);

      const p = themePal();
      const ts = _chart.timeScale();
      const candles = _lastCandles;
      const padT = Math.round(22 * dpr), padB = Math.round(8 * dpr);
      const drawH = Math.max(10, ch - padT - padB);
      const legParts = [];
      let subGearMod = 'proOscillators';

      const drawSeries = (times, values, lo, hi, col, width, lineStyle) => {
        const span = Math.max(1e-9, hi - lo);
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, (width || 1.5) * dpr);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        applyDash(ctx, lineStyle || 'solid', dpr);
        ctx.beginPath();
        let open = false;
        for (let i = 0; i < times.length; i++) {
          const v = values[i];
          if (v == null || !Number.isFinite(v)) { open = false; continue; }
          const x = ts.timeToCoordinate(times[i]);
          if (x == null) { open = false; continue; }
          const bx = Math.round(x * dpr);
          const by = Math.round(padT + (1 - (v - lo) / span) * drawH);
          if (!open) { ctx.moveTo(bx, by); open = true; } else ctx.lineTo(bx, by);
        }
        ctx.stroke();
        ctx.restore();
      };

      if (showStoch) {
        subGearMod = 'proStoch';
        const sto = _lastResult.stoch;
        const sm = st.modules.proStoch;
        const kCol = modColor('proStoch', 'kColor', 'bos');
        const dCol = modColor('proStoch', 'dColor', 'sweep');
        const bandOp = Math.max(0, Math.min(0.4, (Number(sm.style.bandOpacity != null ? sm.style.bandOpacity : 10)) / 100));
        const yOb = Math.round(padT + (1 - sto.obLevel / 100) * drawH);
        const yMid = Math.round(padT + 0.5 * drawH);
        const yOs = Math.round(padT + (1 - sto.osLevel / 100) * drawH);
        if (bandOp > 0) {
          ctx.fillStyle = hexToRgba(kCol, bandOp);
          ctx.fillRect(0, Math.min(yOb, yOs), cw, Math.max(1, Math.abs(yOs - yOb)));
        }
        ctx.save();
        ctx.strokeStyle = hexToRgba(p.text, 0.22);
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        [yOb, yMid, yOs].forEach(yy => {
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(cw, yy); ctx.stroke();
        });
        ctx.restore();
        drawSeries(sto.times, sto.d, 0, 100, dCol, sm.style.dWidth || 1.5, sm.style.dLineStyle || 'solid');
        drawSeries(sto.times, sto.k, 0, 100, kCol, sm.style.kWidth || 2, sm.style.kLineStyle || 'solid');
        if (sm.inputs.showCrossSignals !== false && sto.crosses.length) {
          sto.crosses.forEach(cr => {
            const x = ts.timeToCoordinate(cr.time);
            if (x == null) return;
            const bx = Math.round(x * dpr);
            const by = Math.round(padT + (1 - cr.k / 100) * drawH);
            ctx.fillStyle = cr.dir === 'bull' ? p.analysis.support : p.analysis.resistance;
            ctx.beginPath(); ctx.arc(bx, by, 3 * dpr, 0, Math.PI * 2); ctx.fill();
          });
        }
        const hi = hoverIdx(sto.times);
        const kv = hi >= 0 && sto.k[hi] != null ? sto.k[hi] : sto.latest.k;
        const dv = hi >= 0 && sto.d[hi] != null ? sto.d[hi] : sto.latest.d;
        legParts.push(`<span>Stoch ${sto.kLen} ${sto.kSmooth} ${sto.dLen}</span>`);
        legParts.push(`<span style="color:${kCol}">K ${kv != null ? kv.toFixed(1) : '—'}</span>`);
        legParts.push(`<span style="color:${dCol}">D ${dv != null ? dv.toFixed(1) : '—'}</span>`);
      }

      if (showOsc) {
        const osc = _lastResult.oscillators;
        const cfg = st.modules.proOscillators.inputs;
        // 20 / 50 / 80 guides
        ctx.save();
        ctx.strokeStyle = hexToRgba(p.text, 0.16);
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        [osc.osLevel, 50, osc.obLevel].forEach(lvl => {
          const y = Math.round(padT + (1 - lvl / 100) * drawH);
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke();
        });
        ctx.restore();
        if (cfg.showCrsi !== false) {
          const c = modColor('proOscillators', 'crsiColor', 'bos');
          drawSeries(osc.times, osc.crsi, 0, 100, c, 1.5);
          const last = osc.crsi.filter(x => x != null).at(-1);
          legParts.push(`<span style="color:${c}">CRSI ${last != null ? last.toFixed(1) : '—'}</span>`);
        }
        if (cfg.showMultiNorm !== false) {
          const c = modColor('proOscillators', 'multiColor', 'sweep');
          drawSeries(osc.times, osc.multi, 0, 100, c, 1.3);
          const last = osc.multi.filter(x => x != null).at(-1);
          legParts.push(`<span style="color:${c}">Multi-Osc ${last != null ? last.toFixed(1) : '—'}</span>`);
        }
        if (cfg.showDpo) {
          const vals = osc.dpo.filter(x => x != null);
          const mx = Math.max(1e-6, ...vals.map(Math.abs));
          const c = modColor('proOscillators', 'dpoColor', 'choch');
          drawSeries(osc.times, osc.dpo, -mx, mx, c, 1.2);
          legParts.push(`<span style="color:${c}">DPO ${vals.length ? vals.at(-1).toFixed(4) : '—'}</span>`);
        }
      }
      if (showCvd) {
        if (!showStoch && !showOsc) subGearMod = 'proOrderFlow';
        const of = _lastResult.orderFlow;
        const mn = Math.min(...of.cvd), mx = Math.max(...of.cvd);
        const c = modColor('proOrderFlow', 'cvdColor', 'fvg');
        drawSeries(of.times, of.cvd, mn, mx === mn ? mn + 1 : mx, c, 1.6);
        legParts.push(`<span style="color:${c}">CVD ${of.cvd.length ? of.cvd.at(-1).toFixed(1) : '—'}</span>`);
        legParts.push(`<span class="pro-proxy-badge">⚠ ${of.proxyLabel}</span>`);
      }

      if (leg) {
        leg.innerHTML = legParts.join('') +
          `<span class="pro-sub-acts"><button type="button" id="proSubGearBtn" aria-label="Sub-pane settings" title="Settings">⚙</button><button type="button" id="proSubHideBtn" aria-label="Hide sub-pane" title="Hide">×</button></span>`;
        const gb = document.getElementById('proSubGearBtn');
        if (gb) gb.addEventListener('click', () => openSettings(subGearMod));
        const hb = document.getElementById('proSubHideBtn');
        if (hb) hb.addEventListener('click', () => {
          if (showStoch && st.modules.proStoch) st.modules.proStoch.enabled = false;
          if (showOsc && st.modules.proOscillators) st.modules.proOscillators.enabled = false;
          if (showCvd && st.modules.proOrderFlow) st.modules.proOrderFlow.inputs.showCvd = false;
          saveState();
          syncToolbarClassicButtons();
          recompute(true);
        });
      }
      void candles;
    });
  }

  function hoverIdx(times) {
    if (_hoverTime == null || !Array.isArray(times) || !times.length) return -1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (times[i] === _hoverTime) return i;
    }
    return -1;
  }

  // ── On-Chart MTF Confluence HUD ─────────────────────────────────────────────
  function renderMtfHud() {
    const wrap = document.getElementById('chartWrap');
    if (!wrap) return;
    let hud = document.getElementById('proMtfHud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'proMtfHud';
      hud.hidden = true;
      wrap.appendChild(hud);
    }
    const dash = _lastResult && _lastResult.mtfDash;
    if (!dash || !visibleOnTf('proMtfDash')) { hud.hidden = true; return; }
    const mCfg = getState().modules.proMtfDash.inputs;
    const compact = !!mCfg.compact;
    hud.hidden = false;
    hud.className = [mCfg.position === 'bottom-right' ? 'pos-br' : '', compact ? 'is-compact' : ''].filter(Boolean).join(' ');
    const cls = b => (b === 'bull' || b === 'BULL' || b === 'BULLISH') ? 'pro-bull' : (b === 'bear' || b === 'BEAR' || b === 'BEARISH') ? 'pro-bear' : 'pro-neut';
    const gridHtml = compact
      ? `<span class="pro-hud-head">TF</span><span class="pro-hud-head">STR</span><span class="pro-hud-head">BIAS</span>` +
        dash.rows.map(r => `<span>${r.tf}</span><span class="${cls(r.structure)}">${r.structure}</span><span class="${cls(r.bias)}">${r.bias === 'bull' ? '▲' : r.bias === 'bear' ? '▼' : '•'}</span>`).join('')
      : `<span class="pro-hud-head">TF</span><span class="pro-hud-head">TRND</span><span class="pro-hud-head">STR</span><span class="pro-hud-head">RSI</span><span class="pro-hud-head">BIAS</span>` +
        dash.rows.map(r => `<span>${r.tf}</span><span class="${cls(r.trend)}">${r.trend}</span><span class="${cls(r.structure)}">${r.structure}</span><span>${r.rsi != null ? r.rsi : '—'}</span><span class="${cls(r.bias)}">${r.bias === 'bull' ? '▲' : r.bias === 'bear' ? '▼' : '•'}</span>`).join('');
    hud.innerHTML = `<div class="pro-hud-hd"><span>MTF${compact ? '' : ' Confluence'}</span><span class="${cls(dash.overall)}">${dash.overall} ${dash.score}%</span></div>
      <div class="pro-hud-grid">${gridHtml}</div>`;
  }

  // ── Unified TradingView-Style Collapsible On-Chart Legend ───────────────────
  function modLegendMeta(m, ms) {
    const res = _lastResult;
    if (m.id === 'emaCross') {
      const inp = ms.inputs;
      const parts = [];
      if (inp.fastEnabled !== false) parts.push(inp.fastLen || 20);
      if (inp.slowEnabled !== false) parts.push(inp.slowLen || 50);
      if (inp.trendEnabled) parts.push(inp.trendLen || 200);
      const src = inp.fastSource && inp.fastSource !== 'close' ? inp.fastSource : 'close';
      const tfTag = inp.timeframe && inp.timeframe !== 'cur' ? ` · ${inp.timeframe.toUpperCase()}` : '';
      const offTag = (inp.fastOffset || inp.slowOffset) ? ` · off ${inp.fastOffset || 0}/${inp.slowOffset || 0}` : '';
      const title = `EMA ${parts.join('/') || '20/50'} ${src}${tfTag}${offTag}`;
      const swatches = [];
      if (inp.fastEnabled !== false) swatches.push(modColor('emaCross', 'fastColor', 'sweep'));
      if (inp.slowEnabled !== false) swatches.push(modColor('emaCross', 'slowColor', 'bos'));
      let valsHtml = '';
      if (res && res.emaCross && ms.style.showLegendValues !== false && !ms.hidden) {
        const ec = res.emaCross;
        const hi = hoverIdx(ec.times);
        const fv = hi >= 0 ? ec.fast[hi] : ec.latest.fast;
        const sv = hi >= 0 ? ec.slow[hi] : ec.latest.slow;
        const tv = hi >= 0 ? ec.trend[hi] : ec.latest.trend;
        const bits = [];
        if (inp.fastEnabled !== false) bits.push(`<span style="color:${modColor('emaCross', 'fastColor', 'sweep')}">${fmtPx(fv)}</span>`);
        if (inp.slowEnabled !== false) bits.push(`<span style="color:${modColor('emaCross', 'slowColor', 'bos')}">${fmtPx(sv)}</span>`);
        if (inp.trendEnabled) bits.push(`<span style="color:${modColor('emaCross', 'trendColor', 'choch')}">${fmtPx(tv)}</span>`);
        if (ec.latest.regime === 'BULL' || ec.latest.regime === 'BEAR') {
          bits.push(`<span class="pro-leg-badge ${ec.latest.regime === 'BULL' ? 'is-bull' : 'is-bear'}">${ec.latest.regime}</span>`);
        }
        valsHtml = bits.join('');
      }
      return { title, swatches, valsHtml };
    }
    if (m.id === 'proStoch') {
      const inp = ms.inputs;
      const title = `Stoch ${inp.kLen || 14} ${inp.kSmooth || 1} ${inp.dLen || 3}`;
      const kC = modColor('proStoch', 'kColor', 'bos');
      const dC = modColor('proStoch', 'dColor', 'sweep');
      let valsHtml = '';
      if (res && res.stoch && !ms.hidden) {
        const sto = res.stoch;
        const hi = hoverIdx(sto.times);
        const kv = hi >= 0 && sto.k[hi] != null ? sto.k[hi] : sto.latest.k;
        const dv = hi >= 0 && sto.d[hi] != null ? sto.d[hi] : sto.latest.d;
        valsHtml = `<span style="color:${kC}">${kv != null ? kv.toFixed(1) : '—'}</span><span style="color:${dC}">${dv != null ? dv.toFixed(1) : '—'}</span>`;
      }
      return { title, swatches: [kC, dC], valsHtml };
    }
    if (m.id === 'proOrderBlocks') {
      const tfs = (ms.inputs.mtfTimeframes || []).map(t => t === 'cur' ? curTf().toUpperCase() : t.toUpperCase()).join(' ');
      const obs = (res && res.orderBlocks && res.orderBlocks.orderBlocks) || [];
      const nB = obs.filter(o => o.dir === 'bull').length;
      const nS = obs.filter(o => o.dir === 'bear').length;
      const cnt = obs.length ? `${nB} +OB · ${nS} -OB` : '';
      return { title: `Order Blocks ${tfs}`, swatches: [modColor('proOrderBlocks', 'bullColor', 'support'), modColor('proOrderBlocks', 'bearColor', 'resistance')], valsHtml: cnt ? `<span class="pro-leg-dim">${cnt}</span>` : '' };
    }
    if (m.id === 'nsFvg') {
      const tfs = (ms.inputs.mtfTimeframes || []).map(t => t === 'cur' ? curTf().toUpperCase() : t.toUpperCase()).join(' ');
      const cnt = (res && res.fvg && res.fvg.zones) ? `${res.fvg.zones.length}z` : '';
      return { title: `FVG / iFVG ${tfs}`, swatches: [modColor('nsFvg', 'bullColor', 'support'), modColor('nsFvg', 'bearColor', 'resistance')], valsHtml: cnt ? `<span class="pro-leg-dim">${cnt}</span>` : '' };
    }
    if (m.id === 'nsStructure') {
      const cnt = (res && res.structure && res.structure.breaks) ? `${res.structure.breaks.length}b` : '';
      return { title: `Structure ${ms.inputs.swingLen || 5}/${ms.inputs.internalLen || 3}`, swatches: [modColor('nsStructure', 'bosBullColor', 'bos'), modColor('nsStructure', 'chochColor', 'choch')], valsHtml: cnt ? `<span class="pro-leg-dim">${cnt}</span>` : '' };
    }
    const shortName = m.name.split('(')[0].split('+')[0].trim();
    return { title: shortName, swatches: [], valsHtml: '' };
  }

  function renderActiveStrip() {
    const wrap = document.getElementById('chartWrap');
    const sc = SCHEMA();
    if (!wrap || !sc) return;
    let strip = document.getElementById('proActiveStrip');
    if (!strip) {
      strip = document.createElement('div');
      strip.id = 'proActiveStrip';
      strip.setAttribute('aria-label', 'Active Indicators Legend');
      strip.hidden = true;
      wrap.appendChild(strip);
    }
    const st = getState();
    const s = appState();
    const enabledPro = sc.MODULES.filter(m => st.masterVisible && st.modules[m.id] && st.modules[m.id].enabled);
    const classics = [];
    if (s && s.ind) {
      if (s.ind.bb) classics.push({ key: 'bb', label: 'BB 20 2' });
      if (s.ind.vol) classics.push({ key: 'vol', label: 'Volume' });
      if (s.ind.rsi) classics.push({ key: 'rsi', label: 'RSI 14' });
    }
    if (s && s.showPatterns) classics.push({ key: 'pat', label: 'Patterns' });

    const total = enabledPro.length + classics.length;
    if (!total) { strip.hidden = true; strip.innerHTML = ''; return; }
    strip.hidden = false;
    strip.className = _legendCollapsed ? 'is-collapsed' : '';

    const rowsHtml = _legendCollapsed ? '' : enabledPro.map(m => {
      const ms = st.modules[m.id];
      const meta = modLegendMeta(m, ms);
      const dots = meta.swatches.map(c => `<i class="pro-leg-dot" style="background:${c}"></i>`).join('');
      const prox = m.proxyCaveat ? '<span class="pro-pill-warn" title="OHLCV Proxy (no tick/L2 tape)">⚠</span>' : '';
      return `<div class="pro-legend-row${ms.hidden ? ' is-hidden' : ''}" data-strip-mod="${m.id}">
        <button type="button" class="pro-leg-title" data-strip-open="${m.id}" title="Configure ${esc(m.name)}">${dots}<span>${esc(meta.title)}</span>${prox}</button>
        ${meta.valsHtml ? `<span class="pro-legend-vals">${meta.valsHtml}</span>` : ''}
        <span class="pro-legend-acts">
          <button type="button" class="pro-leg-act" data-strip-eye="${m.id}" title="${ms.hidden ? 'Show' : 'Hide'} ${esc(m.name)}" aria-label="${ms.hidden ? 'Show' : 'Hide'} ${esc(m.name)}">${ms.hidden ? '👁‍🗨' : '👁'}</button>
          <button type="button" class="pro-leg-act" data-strip-open="${m.id}" title="Settings" aria-label="Settings for ${esc(m.name)}">⚙</button>
          <button type="button" class="pro-leg-act is-del" data-strip-off="${m.id}" title="Remove ${esc(m.name)}" aria-label="Remove ${esc(m.name)}">×</button>
        </span>
      </div>`;
    }).join('') + classics.map(cl => `<div class="pro-legend-row is-classic" data-classic-key="${cl.key}">
        <span class="pro-leg-title"><span>${esc(cl.label)}</span></span>
        <span class="pro-legend-acts">
          <button type="button" class="pro-leg-act is-del" data-classic-off="${cl.key}" title="Remove ${esc(cl.label)}" aria-label="Remove ${esc(cl.label)}">×</button>
        </span>
      </div>`).join('');

    const toggleHtml = `<div class="pro-legend-toggle-row">
      <button type="button" class="pro-leg-collapse" id="proLegCollapse" title="${_legendCollapsed ? 'Show indicators legend' : 'Collapse indicators legend'}" aria-expanded="${String(!_legendCollapsed)}">${_legendCollapsed ? `⌄ ${total}` : `⌃`}</button>
      ${!_legendCollapsed && enabledPro.length > 1 ? `<button type="button" class="pro-leg-eye-all" id="proStripHideAll" title="Hide all Pro overlays" aria-label="Hide all Pro overlays">Hide all</button>` : ''}
    </div>`;

    strip.innerHTML = rowsHtml + toggleHtml;

    const colBtn = strip.querySelector('#proLegCollapse');
    if (colBtn) colBtn.addEventListener('click', () => { _legendCollapsed = !_legendCollapsed; renderActiveStrip(); });
    strip.querySelectorAll('[data-strip-open]').forEach(btn => btn.addEventListener('click', () => openSettings(btn.dataset.stripOpen)));
    strip.querySelectorAll('[data-strip-eye]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.stripEye;
      if (st.modules[id]) st.modules[id].hidden = !st.modules[id].hidden;
      saveState();
      recompute(true);
      const modal = document.getElementById('proIndModal');
      if (modal && !modal.hidden) renderStudio();
    }));
    strip.querySelectorAll('[data-strip-off]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.stripOff;
      if (st.modules[id]) { st.modules[id].enabled = false; st.modules[id].hidden = false; }
      st.activePreset = 'custom';
      saveState();
      syncToolbarClassicButtons();
      recompute(true);
      const modal = document.getElementById('proIndModal');
      if (modal && !modal.hidden) renderStudio();
    }));
    strip.querySelectorAll('[data-classic-off]').forEach(btn => btn.addEventListener('click', () => {
      const k = btn.dataset.classicOff;
      const el = document.getElementById('ind-' + k);
      if (k === 'pat' && typeof togPatterns === 'function' && el) togPatterns(el);
      else if (typeof togInd === 'function' && el) togInd(k, el);
      renderActiveStrip();
    }));
    const hideBtn = strip.querySelector('#proStripHideAll');
    if (hideBtn) hideBtn.addEventListener('click', () => {
      st.masterVisible = false;
      saveState();
      syncToolbarClassicButtons();
      recompute(true);
      const modal = document.getElementById('proIndModal');
      if (modal && !modal.hidden) renderStudio();
    });
  }

  // ── TradingView-Beating Settings Dialog & Studio ────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ensureModalEl() {
    let bd = document.getElementById('proIndModal');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'proIndModal';
      bd.className = 'pro-ind-backdrop';
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');
      bd.setAttribute('aria-label', 'Indicator Settings');
      bd.addEventListener('click', e => {
        if (e.target === bd && !_docked) {
          closeModal(false);
        }
      });
      document.body.appendChild(bd);
    }
    if (!_docClickBound && typeof document !== 'undefined') {
      _docClickBound = true;
      document.addEventListener('click', e => {
        if (_openSwatch && !e.target.closest('.pro-swatch-wrap')) {
          _openSwatch = null;
          const pop = document.querySelector('.pro-swatch-pop');
          if (pop) pop.remove();
        }
        if (_defaultsOpen && !e.target.closest('.pro-defaults-wrap')) {
          _defaultsOpen = false;
          const dm = document.querySelector('.pro-defaults-menu');
          if (dm) dm.remove();
        }
      });
    }
    return bd;
  }

  function openModalInternal(modId, mode) {
    ensureAttached();
    const sc = SCHEMA();
    if (modId && sc.MODULE_MAP[modId]) _selectedModId = modId;
    if (!sc.MODULE_MAP[_selectedModId]) _selectedModId = sc.MODULES[0].id;
    _modalMode = mode === 'focused' ? 'focused' : 'studio';
    _openSnapshot = cloneJson(getState());
    _openSwatch = null;
    _defaultsOpen = false;
    const mod = sc.MODULE_MAP[_selectedModId];
    if (_activeTab === 'alerts' && !(mod && mod.alerts && mod.alerts.length)) _activeTab = 'inputs';
    const bd = ensureModalEl();
    bd.hidden = false;
    renderStudio();
  }

  function openStudio(modId) { openModalInternal(modId, 'studio'); }
  function openSettings(modId) { openModalInternal(modId, 'focused'); }

  function closeModal(commit) {
    const bd = document.getElementById('proIndModal');
    _openSwatch = null;
    _defaultsOpen = false;
    if (!commit && _openSnapshot) {
      _state = SCHEMA().mergeState(_openSnapshot);
      saveState();
      syncToolbarClassicButtons();
      recompute(true);
    } else if (commit) {
      saveState();
      syncToolbarClassicButtons();
    }
    _openSnapshot = null;
    if (bd) bd.hidden = true;
  }

  function loadCustomDefaults() {
    try { return JSON.parse(localStorage.getItem(DEFAULTS_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function saveCustomDefaults(map) {
    try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify(map)); } catch (_) {}
  }

  function lineStyleGlyph(ls) {
    if (ls === 'dashed') return '— —';
    if (ls === 'dotted') return '····';
    return '———';
  }

  function renderStudio() {
    const bd = document.getElementById('proIndModal');
    const sc = SCHEMA();
    if (!bd || !sc) return;
    const st = getState();
    const mod = sc.MODULE_MAP[_selectedModId] || sc.MODULES[0];
    const mSt = st.modules[mod.id];
    const hasAlerts = !!(mod.alerts && mod.alerts.length);
    if (_activeTab === 'alerts' && !hasAlerts) _activeTab = 'inputs';
    const activeAlertCount = hasAlerts ? mod.alerts.filter(a => mSt.alerts && mSt.alerts[a.key]).length : 0;

    bd.classList.toggle('is-docked', _docked);
    bd.setAttribute('aria-modal', String(!_docked));

    const presetBtns = Object.values(sc.PRESETS).map(pr =>
      `<button type="button" class="pro-ind-chip ${st.activePreset === pr.id ? 'active' : ''}" data-pro-preset="${pr.id}" title="${esc(pr.desc)}">${esc(pr.name)}</button>`
    ).join('');

    const q = _search.trim().toLowerCase();
    const groupedHtml = sc.GROUPS.map(g => {
      const items = sc.MODULES.filter(m => m.group === g && (!q || m.name.toLowerCase().includes(q) || m.family.toLowerCase().includes(q) || m.summary.toLowerCase().includes(q)));
      if (!items.length) return '';
      return `<div class="pro-ind-grp">${esc(g)}</div>` + items.map(m => {
        const ms = st.modules[m.id];
        return `<div class="pro-ind-item ${m.id === mod.id ? 'sel' : ''}" data-pro-pick="${m.id}">
          <input type="checkbox" data-pro-tog="${m.id}" ${ms.enabled ? 'checked' : ''} aria-label="Enable ${esc(m.name)}">
          <div class="pro-ind-item-meta"><strong>${esc(m.name)}</strong><small>${esc(m.family)}${m.proxyCaveat ? ' · Proxy' : ''}</small></div>
        </div>`;
      }).join('');
    }).join('');

    const renderSectioned = (section, defs) => {
      const visible = (defs || []).filter(d => !d.hiddenInFlat);
      if (!visible.length) return '';
      let lastSec = '';
      let out = '';
      visible.forEach(def => {
        const secTitle = def.section || '';
        if (secTitle && secTitle !== lastSec) {
          out += `<div class="pro-sec-hdr">${esc(secTitle)}</div>`;
          lastSec = secTitle;
        }
        out += renderField(section, def);
      });
      return out;
    };

    const renderField = (section, def) => {
      const enabled = sc.isInputEnabled(mod.id, def, mSt);
      const val = mSt[section][def.key];
      const disAttr = enabled ? '' : 'disabled';
      const cls = `pro-field${enabled ? '' : ' is-disabled'}`;
      if (def.type === 'checkbox') {
        return `<label class="${cls}"><span>${esc(def.label)}</span><input type="checkbox" data-pro-sec="${section}" data-pro-key="${def.key}" ${val ? 'checked' : ''} ${disAttr}></label>`;
      }
      if (def.type === 'number') {
        return `<label class="${cls}"><span>${esc(def.label)}</span><input type="number" min="${def.min}" max="${def.max}" step="${def.step}" value="${esc(val)}" data-pro-sec="${section}" data-pro-key="${def.key}" ${disAttr}></label>`;
      }
      if (def.type === 'slider') {
        const unit = def.unit || '';
        return `<div class="${cls}"><span>${esc(def.label)}</span><div class="pro-slider-ctl"><input type="range" min="${def.min}" max="${def.max}" step="${def.step || 1}" value="${esc(val)}" data-pro-sec="${section}" data-pro-key="${def.key}" ${disAttr}><b data-pro-val-for="${def.key}">${esc(val)}${esc(unit)}</b></div></div>`;
      }
      if (def.type === 'select') {
        return `<label class="${cls}"><span>${esc(def.label)}</span><select data-pro-sec="${section}" data-pro-key="${def.key}" ${disAttr}>${def.options.map(o => `<option value="${esc(o.v)}" ${val === o.v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select></label>`;
      }
      if (def.type === 'color') {
        const resolved = modColor(mod.id, def.key, def.token || 'bos');
        const hex = /^#[0-9a-f]{6}$/i.test(resolved) ? resolved : '#2962FF';
        const isPopOpen = _openSwatch && _openSwatch.key === def.key;
        const popHtml = isPopOpen ? `<div class="pro-swatch-pop" role="dialog" aria-label="Pick color">
          <div class="pro-swatch-grid">${(sc.COLOR_PALETTE || []).map(c => `<button type="button" class="pro-sw-cell${c.toLowerCase() === hex.toLowerCase() ? ' is-sel' : ''}" data-sw-pick="${def.key}" data-sw-color="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`).join('')}</div>
          <div class="pro-swatch-ft">
            <input type="text" class="pro-sw-hex" data-sw-hex="${def.key}" value="${hex}" maxlength="7" aria-label="Hex color">
            <button type="button" class="pro-sw-reset" data-sw-reset="${def.key}">Theme</button>
          </div>
        </div>` : '';

        const leftToggle = def.toggleKey
          ? `<label class="pro-plot-lbl"><input type="checkbox" data-pro-sec="inputs" data-pro-key="${def.toggleKey}" ${mSt.inputs[def.toggleKey] ? 'checked' : ''}><span>${esc(def.label)}</span></label>`
          : `<span>${esc(def.label)}</span>`;

        const widthCtl = def.widthKey
          ? `<div class="pro-lw-seg" role="group" aria-label="Line width">${[1, 2, 3, 4].map(w => `<button type="button" class="${Number(mSt.style[def.widthKey] || 2) === w ? 'active' : ''}" data-pro-lw="${def.widthKey}" data-pro-val="${w}" ${disAttr}>${w}</button>`).join('')}</div>`
          : '';
        const styleCtl = def.styleKey
          ? `<div class="pro-ls-seg" role="group" aria-label="Line style">${['solid', 'dashed', 'dotted'].map(ls => `<button type="button" class="${(mSt.style[def.styleKey] || 'solid') === ls ? 'active' : ''}" data-pro-ls="${def.styleKey}" data-pro-val="${ls}" title="${ls}" ${disAttr}>${lineStyleGlyph(ls)}</button>`).join('')}</div>`
          : '';

        return `<div class="${cls} pro-plot-row">${leftToggle}<div class="pro-plot-ctls">
          <div class="pro-swatch-wrap">
            <button type="button" class="pro-swatch-btn" data-sw-open="${def.key}" ${disAttr} aria-label="Color for ${esc(def.label)}"><i style="background:${hex}"></i><span>▾</span></button>
            ${popHtml}
          </div>
          ${widthCtl}${styleCtl}
        </div></div>`;
      }
      if (def.type === 'multicheck') {
        const cur = Array.isArray(val) ? val : [];
        return `<div class="${cls}"><span style="grid-column:1 / -1">${esc(def.label)}</span><div class="pro-multi">${def.options.map(op => `<label><input type="checkbox" data-pro-multi="${def.key}" data-pro-val="${esc(op)}" ${cur.includes(op) ? 'checked' : ''} ${disAttr}><span>${esc(op.toUpperCase())}</span></label>`).join('')}</div></div>`;
      }
      return '';
    };

    const modPresetHtml = (mod.modulePresets && mod.modulePresets.length && _activeTab === 'inputs')
      ? `<div class="pro-mod-presets"><span class="pro-sec-hdr" style="margin:0;border:0;padding:0">QUICK PRESETS</span><div class="pro-mod-preset-row">${mod.modulePresets.map(mp => `<button type="button" class="pro-ind-chip" data-mod-preset="${mp.id}">${esc(mp.label)}</button>`).join('')}</div></div>`
      : '';

    let tabBody = '';
    if (_activeTab === 'inputs') {
      tabBody = modPresetHtml + (renderSectioned('inputs', mod.inputs) || '<div class="pro-doc-card">No inputs for this module.</div>');
    } else if (_activeTab === 'style') {
      tabBody = renderSectioned('style', mod.style) || '<div class="pro-doc-card">Uses automatic theme tokens.</div>';
    } else if (_activeTab === 'visibility') {
      tabBody = `<div class="pro-vis-quick">
          <button type="button" class="pro-ind-chip" data-vis-preset="all">All TFs</button>
          <button type="button" class="pro-ind-chip" data-vis-preset="intraday">Intraday (1M–1H)</button>
          <button type="button" class="pro-ind-chip" data-vis-preset="swing">Swing (4H–1W)</button>
        </div>
        <div class="pro-sec-hdr">TIMEFRAMES</div>` +
        `<div class="pro-vis-grid">` +
        sc.ALL_TFS.map(tf => `<label class="pro-vis-item"><input type="checkbox" data-pro-vis="${tf}" ${mSt.visibility[tf] !== false ? 'checked' : ''}><span>${tf.toUpperCase()}</span></label>`).join('') +
        `</div>`;
    } else if (_activeTab === 'alerts') {
      tabBody = `<div class="pro-sec-hdr">ALERT TRIGGERS (SHARED ALERT ENGINE)</div>` +
        (mod.alerts || []).map(al => `<label class="pro-field"><span>${esc(al.label)}</span><input type="checkbox" data-pro-sec="alerts" data-pro-key="${al.key}" ${mSt.alerts[al.key] ? 'checked' : ''}></label>`).join('') +
        `<div class="pro-doc-card" style="margin-top:8px"><strong>Delivery</strong><span>Triggers sound &amp; notification via ProTrader's unified Alert Engine strictly on confirmed bar close.</span></div>`;
    } else {
      const d = mod.docs || {};
      tabBody = `
        <div class="pro-doc-card"><strong>Formula & Definition</strong><span>${esc(d.formula || '')}</span></div>
        <div class="pro-doc-card"><strong>Non-Repainting Confirmation</strong><span>${esc(d.confirmation || '')}</span></div>
        <div class="pro-doc-card"><strong>Mitigation / Lifecycle</strong><span>${esc(d.mitigation || '')}</span></div>
        <div class="pro-doc-card"><strong>Notes & Data Caveats</strong><span>${esc(d.notes || '')}</span></div>
      `;
    }

    const tabs = ['inputs', 'style', 'visibility'].concat(hasAlerts ? ['alerts'] : []).concat(['docs']);
    const tabsHtml = tabs.map(t => {
      const lbl = t === 'alerts' && activeAlertCount ? `Alerts (${activeAlertCount})` : t[0].toUpperCase() + t.slice(1);
      return `<button type="button" class="pro-ind-tab ${_activeTab === t ? 'active' : ''}" data-pro-tab="${t}">${lbl}</button>`;
    }).join('');

    const isFocused = _modalMode === 'focused' || _docked;
    const customDefs = loadCustomDefaults();
    const hasMyDef = !!customDefs[mod.id];
    const defaultsMenuHtml = _defaultsOpen ? `<div class="pro-defaults-menu" role="menu">
      <button type="button" data-def-act="factory">Reset to factory defaults</button>
      <button type="button" data-def-act="save">Save as my default</button>
      ${hasMyDef ? `<button type="button" data-def-act="apply">Apply my default</button>` : ''}
    </div>` : '';

    const hdrTitle = isFocused ? esc(mod.name) : '✦ Pro Indicators Studio';
    const hdrLeftBtns = isFocused
      ? `<button type="button" class="pro-ind-chip" id="proExpandStudio" title="Browse all indicators">✦ All Indicators</button>`
      : `<button type="button" class="pro-ind-chip ${st.masterVisible ? 'master-on' : ''}" id="proMasterBtn">${st.masterVisible ? '👁 Overlays: ON' : 'Overlays: Hidden'}</button><button type="button" class="pro-ind-chip" id="proOpenScrBtn">⊞ FVG Screener</button>`;

    bd.innerHTML = `<div class="pro-ind-modal${isFocused ? ' is-focused' : ''}${_docked ? ' is-docked' : ''}">
      <div class="pro-ind-hdr">
        <h2>${hdrTitle}</h2>
        <div class="pro-ind-hdr-acts">
          ${hdrLeftBtns}
          <button type="button" class="pro-ind-chip${_docked ? ' active' : ''}" id="proDockBtn" title="${_docked ? 'Undock to center dialog' : 'Dock right for live chart preview'}" aria-pressed="${String(_docked)}">📌${_docked ? ' Docked' : ''}</button>
          <button type="button" class="pro-ind-close" id="proCloseStudio" aria-label="Close">×</button>
        </div>
      </div>
      ${isFocused ? '' : `<div class="pro-ind-presets">
        <span class="pro-ind-presets-lbl">Templates</span>
        ${presetBtns}
        <label class="pro-ind-budget"><span>Max zones</span><input type="number" id="proMaxZones" min="10" max="150" step="5" value="${st.maxZones}"></label>
      </div>`}
      <div class="pro-ind-body${isFocused ? ' is-single' : ''}">
        ${isFocused ? '' : `<div class="pro-ind-rail">
          <input type="search" class="pro-ind-search" id="proIndSearch" placeholder="Search indicators…" value="${esc(_search)}">
          <div class="pro-ind-list">${groupedHtml}</div>
        </div>`}
        <div class="pro-ind-pane">
          <div class="pro-ind-pane-hd">
            <div class="pro-ind-pane-title">
              <h3>${isFocused ? esc(mod.family) : esc(mod.name)}</h3>
              ${mod.proxyCaveat ? '<span class="pro-proxy-badge">⚠ OHLCV Proxy</span>' : ''}
              <label class="pro-inline-on"><input type="checkbox" data-pro-tog="${mod.id}" ${mSt.enabled ? 'checked' : ''}><span>${mSt.enabled ? 'Active' : 'Enable'}</span></label>
            </div>
            <p>${esc(mod.summary)}</p>
          </div>
          <div class="pro-ind-tabs pro-tv-tabs">${tabsHtml}</div>
          <div class="pro-ind-content">${tabBody}</div>
        </div>
      </div>
      <div class="pro-footer">
        <div class="pro-defaults-wrap">
          <button type="button" class="pro-ind-chip" id="proDefaultsBtn" aria-expanded="${String(_defaultsOpen)}">Defaults ▾</button>
          ${defaultsMenuHtml}
        </div>
        <div class="pro-footer-r">
          <button type="button" class="pro-btn-cancel" id="proCancelBtn">Cancel</button>
          <button type="button" class="pro-btn-ok" id="proOkBtn">Ok</button>
        </div>
      </div>
    </div>`;

    // Bind events (zero inline onclick)
    bd.querySelector('#proCloseStudio').addEventListener('click', () => closeModal(false));
    bd.querySelector('#proCancelBtn').addEventListener('click', () => closeModal(false));
    bd.querySelector('#proOkBtn').addEventListener('click', () => closeModal(true));
    bd.querySelector('#proDockBtn').addEventListener('click', () => {
      _docked = !_docked;
      renderStudio();
    });
    const expBtn = bd.querySelector('#proExpandStudio');
    if (expBtn) expBtn.addEventListener('click', () => { _modalMode = 'studio'; _docked = false; renderStudio(); });
    const scrBtn = bd.querySelector('#proOpenScrBtn');
    if (scrBtn) scrBtn.addEventListener('click', () => { closeModal(true); openScreener(); });
    const masterBtn = bd.querySelector('#proMasterBtn');
    if (masterBtn) masterBtn.addEventListener('click', () => {
      st.masterVisible = !st.masterVisible;
      saveState(); syncToolbarClassicButtons(); recompute(true); prefetchHtf(); renderStudio();
    });
    const budgetEl = bd.querySelector('#proMaxZones');
    if (budgetEl) budgetEl.addEventListener('change', e => {
      st.maxZones = Math.max(10, Math.min(150, Math.round(Number(e.target.value) || 50)));
      saveState(); recompute(true);
    });
    const searchEl = bd.querySelector('#proIndSearch');
    if (searchEl) searchEl.addEventListener('input', e => {
      _search = e.target.value;
      const pos = searchEl.selectionStart;
      renderStudio();
      const ns = bd.querySelector('#proIndSearch');
      if (ns) { ns.focus(); try { ns.setSelectionRange(pos, pos); } catch (_) {} }
    });
    bd.querySelectorAll('[data-pro-preset]').forEach(btn => btn.addEventListener('click', () => {
      _state = sc.applyPreset(btn.dataset.proPreset, _state);
      saveState(); syncToolbarClassicButtons(); recompute(true); prefetchHtf(); renderStudio();
    }));
    bd.querySelectorAll('[data-mod-preset]').forEach(btn => btn.addEventListener('click', () => {
      const mp = (mod.modulePresets || []).find(x => x.id === btn.dataset.modPreset);
      if (!mp) return;
      if (mp.inputs) Object.assign(mSt.inputs, cloneJson(mp.inputs));
      if (mp.style) Object.assign(mSt.style, cloneJson(mp.style));
      mSt.enabled = true;
      st.masterVisible = true;
      saveState(); syncToolbarClassicButtons(); recompute(true); prefetchHtf(); renderStudio();
    }));
    bd.querySelectorAll('[data-pro-pick]').forEach(row => row.addEventListener('click', e => {
      if (e.target.matches('input[type="checkbox"]')) return;
      _selectedModId = row.dataset.proPick;
      _openSwatch = null;
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-tog]').forEach(chk => chk.addEventListener('change', () => {
      const id = chk.dataset.proTog;
      st.modules[id].enabled = chk.checked;
      if (chk.checked) { st.modules[id].hidden = false; st.masterVisible = true; }
      st.activePreset = 'custom';
      saveState(); syncToolbarClassicButtons(); recompute(true); prefetchHtf(); renderStudio();
    }));
    bd.querySelectorAll('[data-pro-tab]').forEach(btn => btn.addEventListener('click', () => {
      _activeTab = btn.dataset.proTab;
      _openSwatch = null;
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-sec]').forEach(el => {
      const handler = () => {
        const sec = el.dataset.proSec, key = el.dataset.proKey;
        const val = el.type === 'checkbox' ? el.checked : (el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value);
        mSt[sec][key] = val;
        if (el.type === 'range') {
          const out = bd.querySelector(`[data-pro-val-for="${key}"]`);
          if (out) out.textContent = `${val}%`;
        }
        saveState();
        recompute(true);
        if (sec === 'inputs' && key === 'timeframe') prefetchHtf();
        if (el.type === 'checkbox') renderStudio();
      };
      el.addEventListener(el.type === 'number' || el.type === 'range' || el.type === 'color' ? 'input' : 'change', handler);
    });
    bd.querySelectorAll('[data-sw-open]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const k = btn.dataset.swOpen;
      _openSwatch = (_openSwatch && _openSwatch.key === k) ? null : { key: k };
      renderStudio();
    }));
    bd.querySelectorAll('[data-sw-pick]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      mSt.style[btn.dataset.swPick] = btn.dataset.swColor;
      _openSwatch = null;
      saveState(); recompute(true); renderStudio();
    }));
    bd.querySelectorAll('[data-sw-hex]').forEach(inp => inp.addEventListener('input', () => {
      const v = inp.value.trim();
      if (/^#[0-9a-f]{6}$/i.test(v)) {
        mSt.style[inp.dataset.swHex] = v;
        saveState(); recompute(true);
      }
    }));
    bd.querySelectorAll('[data-sw-reset]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      mSt.style[btn.dataset.swReset] = '';
      _openSwatch = null;
      saveState(); recompute(true); renderStudio();
    }));
    bd.querySelectorAll('[data-pro-lw]').forEach(btn => btn.addEventListener('click', () => {
      mSt.style[btn.dataset.proLw] = Number(btn.dataset.proVal);
      saveState(); recompute(true); renderStudio();
    }));
    bd.querySelectorAll('[data-pro-ls]').forEach(btn => btn.addEventListener('click', () => {
      mSt.style[btn.dataset.proLs] = btn.dataset.proVal;
      saveState(); recompute(true); renderStudio();
    }));
    bd.querySelectorAll('[data-pro-multi]').forEach(chk => chk.addEventListener('change', () => {
      const key = chk.dataset.proMulti, val = chk.dataset.proVal;
      const arr = Array.isArray(mSt.inputs[key]) ? mSt.inputs[key].slice() : [];
      mSt.inputs[key] = chk.checked ? Array.from(new Set(arr.concat(val))) : arr.filter(x => x !== val);
      saveState(); recompute(true); prefetchHtf();
    }));
    bd.querySelectorAll('[data-pro-vis]').forEach(chk => chk.addEventListener('change', () => {
      mSt.visibility[chk.dataset.proVis] = chk.checked;
      saveState(); recompute(true);
    }));
    bd.querySelectorAll('[data-vis-preset]').forEach(btn => btn.addEventListener('click', () => {
      const p = btn.dataset.visPreset;
      sc.ALL_TFS.forEach(tf => {
        if (p === 'all') mSt.visibility[tf] = true;
        else if (p === 'intraday') mSt.visibility[tf] = ['1m', '5m', '15m', '1h'].includes(tf);
        else if (p === 'swing') mSt.visibility[tf] = ['4h', '1d', '1w'].includes(tf);
      });
      saveState(); recompute(true); renderStudio();
    }));
    const defBtn = bd.querySelector('#proDefaultsBtn');
    if (defBtn) defBtn.addEventListener('click', e => {
      e.stopPropagation();
      _defaultsOpen = !_defaultsOpen;
      renderStudio();
    });
    bd.querySelectorAll('[data-def-act]').forEach(btn => btn.addEventListener('click', () => {
      const act = btn.dataset.defAct;
      const map = loadCustomDefaults();
      if (act === 'factory') {
        const fresh = sc.buildModuleDefault(mod);
        fresh.enabled = mSt.enabled;
        st.modules[mod.id] = fresh;
      } else if (act === 'save') {
        map[mod.id] = { inputs: cloneJson(mSt.inputs), style: cloneJson(mSt.style), visibility: cloneJson(mSt.visibility), alerts: cloneJson(mSt.alerts) };
        saveCustomDefaults(map);
      } else if (act === 'apply' && map[mod.id]) {
        Object.assign(mSt.inputs, cloneJson(map[mod.id].inputs || {}));
        Object.assign(mSt.style, cloneJson(map[mod.id].style || {}));
        Object.assign(mSt.visibility, cloneJson(map[mod.id].visibility || {}));
        Object.assign(mSt.alerts, cloneJson(map[mod.id].alerts || {}));
      }
      _defaultsOpen = false;
      saveState(); recompute(true); prefetchHtf(); renderStudio();
    }));
  }

  // ── Live Multi-Timeframe FVG Screener Modal ─────────────────────────────────
  function openScreener() {
    let bd = document.getElementById('proScreenerModal');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'proScreenerModal';
      bd.className = 'pro-ind-backdrop';
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');
      bd.setAttribute('aria-label', 'Multi-Timeframe FVG Screener');
      bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; });
      document.body.appendChild(bd);
    }
    bd.hidden = false;
    renderScreener();
  }

  function renderScreener() {
    const bd = document.getElementById('proScreenerModal');
    const eng = ENGINE();
    if (!bd || !eng) return;
    const st = getState();
    const cfg = (st.modules.nsScreener && st.modules.nsScreener.inputs) || {};
    const symMap = {};
    const cur = curSym();
    if (cur && _lastCandles.length) symMap[cur] = { candles: _lastCandles, htf: buildHtfMap(_lastCandles) };
    const scr = eng.computeScreener(symMap, cfg);
    if (cfg.alertOnEnter && st.modules.nsScreener?.alerts?.screenerEntry && root.ALERT_ENGINE) {
      scr.alerts.forEach(a => root.ALERT_ENGINE.fire({
        category: 'price',
        tag: `pro:nsScreener:${a.sym}:${a.tf}:${a.barTime}`,
        title: `${a.sym} (${a.tf.toUpperCase()}) · ${a.dir === 'bull' ? 'Bullish' : 'Bearish'} ${a.zoneType.toUpperCase()}`,
        body: 'Price entered active multi-timeframe gap zone.',
        sym: a.sym,
      }));
    }
    const pillHtml = c => {
      if (!c || c.status === 'CLEAR' || c.status === 'NONE') return '<span class="pro-scr-pill">CLEAR</span>';
      if (c.status === 'IN') return `<span class="pro-scr-pill ${c.dir === 'bull' ? 'in-bull' : 'in-bear'}">IN ${c.dir === 'bull' ? '▲' : '▼'} ${c.type === 'ifvg' ? 'iFVG' : 'FVG'}</span>`;
      return `<span class="pro-scr-pill near">NEAR ${c.dir === 'bull' ? '▲' : '▼'}</span>`;
    };
    const rowHtml = scr.rows.map(r => {
      const pm = appPairMap();
      const lbl = (pm && pm[r.sym] && pm[r.sym].label) || r.sym;
      return `<tr><td><button type="button" class="pro-scr-sym" data-scr-sym="${esc(r.sym)}">${esc(lbl)}</button></td>${scr.tfs.map(tf => `<td>${pillHtml(r.cells[tf])}</td>`).join('')}</tr>`;
    }).join('') || '<tr><td colspan="6" style="color:var(--tx-3);padding:18px">Load chart candles to scan active FVG/iFVG zones.</td></tr>';

    bd.innerHTML = `<div class="pro-ind-modal" style="height:min(460px,calc(100dvh - 32px));width:min(740px,100%)">
      <div class="pro-ind-hdr">
        <h2>⊞ MTF FVG &amp; iFVG Screener</h2>
        <div class="pro-ind-hdr-acts">
          <button type="button" class="pro-ind-chip" id="proScrRefresh">↻ Refresh</button>
          <button type="button" class="pro-ind-chip" id="proScrSettings">⚙ Settings</button>
          <button type="button" class="pro-ind-close" id="proScrClose" aria-label="Close">×</button>
        </div>
      </div>
      <div class="pro-ind-content" style="padding:12px 16px">
        <table class="pro-scr-table${st.modules.nsScreener && st.modules.nsScreener.style && st.modules.nsScreener.style.compact ? ' is-compact' : ''}">
          <thead><tr><th>Symbol</th>${scr.tfs.map(tf => `<th>${tf.toUpperCase()}</th>`).join('')}</tr></thead>
          <tbody>${rowHtml}</tbody>
        </table>
        <p style="font-size:11.5px;color:var(--tx-3);margin-top:8px">Scans confirmed closed-bar gaps across timeframes. Alerts route through the shared Alert Engine when enabled.</p>
      </div>
    </div>`;

    bd.querySelector('#proScrClose').addEventListener('click', () => { bd.hidden = true; });
    bd.querySelector('#proScrRefresh').addEventListener('click', () => { recompute(true); renderScreener(); });
    bd.querySelector('#proScrSettings').addEventListener('click', () => { bd.hidden = true; openStudio('nsScreener'); });
    bd.querySelectorAll('[data-scr-sym]').forEach(b => b.addEventListener('click', () => {
      bd.hidden = true;
      appSelectPair(b.dataset.scrSym);
    }));
  }

  // ── Attachment & Theme Wiring ───────────────────────────────────────────────
  function attach(chart, series) {
    if (_attached && _chart === chart && _series === series) return;
    _chart = chart;
    _series = series;
    _attached = true;
    loadState();
    try { _series.attachPrimitive(makePrimitive()); } catch (_) {}
    if (_chart && _chart.timeScale) {
      try { _chart.timeScale().subscribeVisibleLogicalRangeChange(() => renderSubPane()); } catch (_) {}
    }
    if (!_themeBound && typeof root.addEventListener === 'function') {
      _themeBound = true;
      root.addEventListener('protrader:theme', () => {
        if (_reqUpdate) _reqUpdate();
        renderSubPane();
        renderMtfHud();
        renderActiveStrip();
        const modal = document.getElementById('proIndModal');
        if (modal && !modal.hidden) renderStudio();
      });
    }
    const s = appState();
    if (s && Array.isArray(s.candles) && s.candles.length) _lastCandles = s.candles;
    setTimeout(() => { recompute(true); prefetchHtf(); }, 180);
  }

  function onCandles(candles) {
    ensureAttached();
    if (!Array.isArray(candles)) return;
    _lastCandles = candles;
    recompute(false);
  }

  function applyPreset(id) {
    ensureAttached();
    _state = SCHEMA().applyPreset(id, getState());
    saveState();
    recompute(true);
    prefetchHtf();
    const modal = document.getElementById('proIndModal');
    if (modal && !modal.hidden) renderStudio();
  }

  if (typeof document !== 'undefined') {
    const tryAutoAttach = () => {
      if (ensureAttached()) {
        const s = appState();
        if (s && Array.isArray(s.candles) && s.candles.length >= 5) {
          _lastCandles = s.candles;
          recompute(true);
          prefetchHtf();
        }
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(tryAutoAttach, 150), { once: true });
    else setTimeout(tryAutoAttach, 150);
  }

  function onLiveBar(candles) {
    if (!Array.isArray(candles)) return;
    _lastCandles = candles;
    const st = getState();
    if (!st.masterVisible) return;
    if (_liveTimer) return;
    _liveTimer = setTimeout(() => { _liveTimer = 0; recompute(true); }, 180);
  }

  function onCrosshair(time) {
    const next = time != null ? Number(time) : null;
    if (next === _hoverTime) return;
    _hoverTime = Number.isFinite(next) ? next : null;
    const st = getState();
    if (st.masterVisible && ((st.modules.emaCross && st.modules.emaCross.enabled) || (st.modules.proStoch && st.modules.proStoch.enabled))) {
      renderActiveStrip();
      if (st.modules.proStoch && st.modules.proStoch.enabled) renderSubPane();
    }
  }

  function setEmaEnabled(on) {
    ensureAttached();
    const st = getState();
    if (!st.modules.emaCross) return;
    st.modules.emaCross.enabled = !!on;
    if (on) {
      st.modules.emaCross.hidden = false;
      st.masterVisible = true;
    }
    st.activePreset = 'custom';
    saveState();
    syncToolbarClassicButtons();
    recompute(true);
    if (on) prefetchHtf();
  }

  function setStochEnabled(on) {
    ensureAttached();
    const st = getState();
    if (!st.modules.proStoch) return;
    st.modules.proStoch.enabled = !!on;
    if (on) {
      st.modules.proStoch.hidden = false;
      st.masterVisible = true;
    }
    st.activePreset = 'custom';
    saveState();
    syncToolbarClassicButtons();
    recompute(true);
  }

  function setOrderBlocksEnabled(on) {
    ensureAttached();
    const st = getState();
    if (!st.modules.proOrderBlocks) return;
    st.modules.proOrderBlocks.enabled = !!on;
    if (on) {
      st.modules.proOrderBlocks.hidden = false;
      st.masterVisible = true;
    }
    st.activePreset = 'custom';
    saveState();
    syncToolbarClassicButtons();
    recompute(true);
    if (on) prefetchHtf();
  }

  function handlesEma() {
    const sc = SCHEMA();
    return !!(sc && sc.MODULE_MAP && sc.MODULE_MAP.emaCross);
  }

  root.PRO_INDICATORS = {
    attach,
    onCandles,
    onLiveBar,
    onCrosshair,
    recompute,
    openStudio,
    openSettings,
    openScreener,
    applyPreset,
    getState,
    setEmaEnabled,
    setStochEnabled,
    setOrderBlocksEnabled,
    handlesEma,
    syncToolbarClassicButtons,
    refreshLegend: renderActiveStrip,
    lastResult: () => _lastResult,
    setMasterVisible(v) { getState().masterVisible = !!v; saveState(); syncToolbarClassicButtons(); recompute(true); },
  };
})(typeof window !== 'undefined' ? window : globalThis);
