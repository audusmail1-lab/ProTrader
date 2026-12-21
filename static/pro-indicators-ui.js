/* PROTrader Professional Indicator Suite — 4K Renderer, Sub-Pane, Studio & Screener (v126)
   Attaches cleanly to Lightweight Charts v5 via useBitmapCoordinateSpace primitive.
   Reads default colors from window.CHART_THEME; zero inline onclick handlers. */
(function (root) {
  'use strict';

  const SCHEMA = () => root.PRO_IND_SCHEMA;
  const ENGINE = () => root.PRO_IND_ENGINE;
  const STORAGE_KEY = 'protrader.proIndicators.v1';

  let _state = null;
  let _chart = null;
  let _series = null;
  let _attached = false;
  let _reqUpdate = null;
  let _lastResult = null;
  let _lastCandles = [];
  let _htfCache = new Map();
  let _selectedModId = 'nsFvg';
  let _activeTab = 'inputs';
  let _search = '';
  let _rafSub = 0;
  let _recalcTimer = 0;
  let _themeBound = false;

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
    if (!st.masterVisible || !m || !m.enabled) return false;
    const tf = curTf();
    return m.visibility ? m.visibility[tf] !== false : true;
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
        const rightEdge = W - px(62);
        const fontPx = Math.max(9, Math.round(10 * vpr));
        ctx.font = `600 ${fontPx}px Geist, system-ui, sans-serif`;
        ctx.textBaseline = 'middle';

        const drawBox = (t0, t1, topP, botP, fillCol, borderCol, label, extend, midline) => {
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
          if (label) {
            const tw = ctx.measureText(label).width;
            const lx = Math.max(x0 + px(4), Math.min(x1 - tw - px(4), rightEdge - tw - px(4)));
            ctx.fillStyle = borderCol;
            ctx.fillText(label, lx, top + Math.min(h / 2, fontPx * 0.8 + py(2)));
          }
        };

        const drawHLine = (t0, price, col, label, dashed, endTime) => {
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
          if (label) {
            ctx.fillStyle = col;
            const tw = ctx.measureText(label).width;
            ctx.fillText(label, Math.max(x0 + px(3), x1 - tw - px(4)), y - fontPx * 0.75);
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
          for (const br of res.structure.breaks) {
            if (br.scope === 'internal' && m.style.showInternalLines === false) continue;
            if (br.kind.startsWith('BOS') && m.inputs.showBos === false) continue;
            if (br.kind.startsWith('CHoCH') && m.inputs.showChoch === false) continue;
            if (br.kind.startsWith('MSB') && m.inputs.showMsb === false) continue;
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
            ctx.fillText(br.kind, Math.round((x0 + x1 - tw) / 2), y + (br.dir === 'bull' ? -fontPx * 0.75 : fontPx * 0.75));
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
      const sp = ensureSubPane();
      if (!sp) return;
      const wasHidden = sp.hidden;
      if (!showOsc && !showCvd) {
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
      const padT = Math.round(20 * dpr), padB = Math.round(8 * dpr);
      const drawH = Math.max(10, ch - padT - padB);
      const legParts = [];

      const drawSeries = (times, values, lo, hi, col, width) => {
        const span = Math.max(1e-9, hi - lo);
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, width * dpr);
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
      };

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
        const of = _lastResult.orderFlow;
        const mn = Math.min(...of.cvd), mx = Math.max(...of.cvd);
        const c = modColor('proOrderFlow', 'cvdColor', 'fvg');
        drawSeries(of.times, of.cvd, mn, mx === mn ? mn + 1 : mx, c, 1.6);
        legParts.push(`<span style="color:${c}">CVD ${of.cvd.length ? of.cvd.at(-1).toFixed(1) : '—'}</span>`);
        legParts.push(`<span class="pro-proxy-badge">⚠ ${of.proxyLabel}</span>`);
      }

      if (leg) {
        leg.innerHTML = legParts.join('') + '<button type="button" id="proSubHideBtn" aria-label="Hide sub-pane">×</button>';
        const hb = document.getElementById('proSubHideBtn');
        if (hb) hb.addEventListener('click', () => {
          if (st.modules.proOscillators) st.modules.proOscillators.enabled = false;
          if (st.modules.proOrderFlow) st.modules.proOrderFlow.inputs.showCvd = false;
          saveState();
          recompute(true);
        });
      }
      void candles;
    });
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

  // ── TradingView-Style Active Indicator Strip ────────────────────────────────
  function renderActiveStrip() {
    const wrap = document.getElementById('chartWrap');
    const sc = SCHEMA();
    if (!wrap || !sc) return;
    let strip = document.getElementById('proActiveStrip');
    if (!strip) {
      strip = document.createElement('div');
      strip.id = 'proActiveStrip';
      strip.setAttribute('aria-label', 'Active Pro Indicators');
      strip.hidden = true;
      wrap.appendChild(strip);
    }
    const st = getState();
    const enabled = sc.MODULES.filter(m => st.masterVisible && st.modules[m.id] && st.modules[m.id].enabled);
    if (!st.masterVisible || !enabled.length) { strip.hidden = true; strip.innerHTML = ''; return; }
    strip.hidden = false;
    strip.innerHTML = enabled.map(m => {
      const shortName = m.name.split('(')[0].split('+')[0].trim();
      const prox = m.proxyCaveat ? '<span class="pro-pill-warn" title="OHLCV Proxy (no tick/L2 tape)">⚠</span>' : '';
      return `<span class="pro-pill" data-strip-mod="${m.id}"><button type="button" class="pro-pill-lbl" data-strip-open="${m.id}" title="Configure ${esc(m.name)}">${esc(shortName)}${prox}</button><button type="button" class="pro-pill-x" data-strip-off="${m.id}" aria-label="Remove ${esc(m.name)}" title="Hide ${esc(m.name)}">×</button></span>`;
    }).join('') + `<button type="button" class="pro-pill-eye" id="proStripHideAll" title="Hide all Pro overlays" aria-label="Hide all Pro overlays">👁</button>`;

    strip.querySelectorAll('[data-strip-open]').forEach(btn => btn.addEventListener('click', () => openStudio(btn.dataset.stripOpen)));
    strip.querySelectorAll('[data-strip-off]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.stripOff;
      if (st.modules[id]) st.modules[id].enabled = false;
      st.activePreset = 'custom';
      saveState();
      recompute(true);
      const modal = document.getElementById('proIndModal');
      if (modal && !modal.hidden) renderStudio();
    }));
    const hideBtn = strip.querySelector('#proStripHideAll');
    if (hideBtn) hideBtn.addEventListener('click', () => {
      st.masterVisible = false;
      saveState();
      recompute(true);
      const modal = document.getElementById('proIndModal');
      if (modal && !modal.hidden) renderStudio();
    });
  }

  // ── Studio Settings Modal ───────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function openStudio(modId) {
    ensureAttached();
    if (modId && SCHEMA().MODULE_MAP[modId]) _selectedModId = modId;
    let bd = document.getElementById('proIndModal');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'proIndModal';
      bd.className = 'pro-ind-backdrop';
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');
      bd.setAttribute('aria-label', 'Pro Indicators Studio');
      bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; });
      document.body.appendChild(bd);
    }
    bd.hidden = false;
    renderStudio();
  }

  function renderStudio() {
    const bd = document.getElementById('proIndModal');
    const sc = SCHEMA();
    if (!bd || !sc) return;
    const st = getState();
    const mod = sc.MODULE_MAP[_selectedModId] || sc.MODULES[0];
    const mSt = st.modules[mod.id];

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
      if (def.type === 'select') {
        return `<label class="${cls}"><span>${esc(def.label)}</span><select data-pro-sec="${section}" data-pro-key="${def.key}" ${disAttr}>${def.options.map(o => `<option value="${esc(o.v)}" ${val === o.v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select></label>`;
      }
      if (def.type === 'color') {
        const resolved = modColor(mod.id, def.key, def.token || 'bos');
        const hex = /^#[0-9a-f]{6}$/i.test(resolved) ? resolved : '#60a5fa';
        return `<label class="${cls}"><span>${esc(def.label)}</span><input type="color" value="${hex}" data-pro-sec="${section}" data-pro-key="${def.key}" ${disAttr}></label>`;
      }
      if (def.type === 'multicheck') {
        const cur = Array.isArray(val) ? val : [];
        return `<div class="${cls}"><span style="grid-column:1 / -1">${esc(def.label)}</span><div class="pro-multi">${def.options.map(op => `<label><input type="checkbox" data-pro-multi="${def.key}" data-pro-val="${esc(op)}" ${cur.includes(op) ? 'checked' : ''} ${disAttr}><span>${esc(op.toUpperCase())}</span></label>`).join('')}</div></div>`;
      }
      return '';
    };

    let tabBody = '';
    if (_activeTab === 'inputs') {
      tabBody = (mod.inputs || []).map(d => renderField('inputs', d)).join('') || '<div class="pro-doc-card">No inputs for this module.</div>';
      if (mod.alerts && mod.alerts.length) {
        tabBody += `<div class="pro-ind-grp" style="padding:10px 0 2px">Alerts (via shared Alert Engine)</div>` +
          mod.alerts.map(al => `<label class="pro-field"><span>${esc(al.label)}</span><input type="checkbox" data-pro-sec="alerts" data-pro-key="${al.key}" ${mSt.alerts[al.key] ? 'checked' : ''}></label>`).join('');
      }
    } else if (_activeTab === 'style') {
      tabBody = (mod.style || []).map(d => renderField('style', d)).join('') || '<div class="pro-doc-card">Uses automatic theme tokens.</div>';
    } else if (_activeTab === 'visibility') {
      tabBody = sc.ALL_TFS.map(tf => `<label class="pro-field"><span>Show on ${tf.toUpperCase()}</span><input type="checkbox" data-pro-vis="${tf}" ${mSt.visibility[tf] !== false ? 'checked' : ''}></label>`).join('');
    } else {
      const d = mod.docs || {};
      tabBody = `
        <div class="pro-doc-card"><strong>Formula & Definition</strong><span>${esc(d.formula || '')}</span></div>
        <div class="pro-doc-card"><strong>Non-Repainting Confirmation</strong><span>${esc(d.confirmation || '')}</span></div>
        <div class="pro-doc-card"><strong>Mitigation / Lifecycle</strong><span>${esc(d.mitigation || '')}</span></div>
        <div class="pro-doc-card"><strong>Notes & Data Caveats</strong><span>${esc(d.notes || '')}</span></div>
      `;
    }

    bd.innerHTML = `<div class="pro-ind-modal">
      <div class="pro-ind-hdr">
        <h2>✦ Pro Indicators Studio</h2>
        <div class="pro-ind-hdr-acts">
          <button type="button" class="pro-ind-chip ${st.masterVisible ? 'master-on' : ''}" id="proMasterBtn">${st.masterVisible ? '👁 Overlays: ON' : 'Overlays: Hidden'}</button>
          <button type="button" class="pro-ind-chip" id="proOpenScrBtn">⊞ FVG Screener</button>
          <button type="button" class="pro-ind-close" id="proCloseStudio" aria-label="Close">×</button>
        </div>
      </div>
      <div class="pro-ind-presets">
        <span class="pro-ind-presets-lbl">Templates</span>
        ${presetBtns}
        <label class="pro-ind-budget"><span>Max zones</span><input type="number" id="proMaxZones" min="10" max="150" step="5" value="${st.maxZones}"></label>
      </div>
      <div class="pro-ind-body">
        <div class="pro-ind-rail">
          <input type="search" class="pro-ind-search" id="proIndSearch" placeholder="Search modules…" value="${esc(_search)}">
          <div class="pro-ind-list">${groupedHtml}</div>
        </div>
        <div class="pro-ind-pane">
          <div class="pro-ind-pane-hd">
            <div class="pro-ind-pane-title">
              <h3>${esc(mod.name)}</h3>
              ${mod.proxyCaveat ? '<span class="pro-proxy-badge">⚠ OHLCV Proxy (no tick/L2 tape)</span>' : ''}
            </div>
            <p>${esc(mod.summary)}</p>
          </div>
          <div class="pro-ind-tabs">
            ${['inputs', 'style', 'visibility', 'docs'].map(t => `<button type="button" class="pro-ind-tab ${_activeTab === t ? 'active' : ''}" data-pro-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
          </div>
          <div class="pro-ind-content">${tabBody}</div>
        </div>
      </div>
    </div>`;

    // Bind events (zero inline onclick)
    bd.querySelector('#proCloseStudio').addEventListener('click', () => { bd.hidden = true; });
    bd.querySelector('#proOpenScrBtn').addEventListener('click', () => { bd.hidden = true; openScreener(); });
    bd.querySelector('#proMasterBtn').addEventListener('click', () => {
      st.masterVisible = !st.masterVisible;
      saveState();
      recompute(true);
      prefetchHtf();
      renderStudio();
    });
    bd.querySelector('#proMaxZones').addEventListener('change', e => {
      st.maxZones = Math.max(10, Math.min(150, Math.round(Number(e.target.value) || 50)));
      saveState();
      recompute(true);
    });
    const searchEl = bd.querySelector('#proIndSearch');
    searchEl.addEventListener('input', e => {
      _search = e.target.value;
      const pos = searchEl.selectionStart;
      renderStudio();
      const ns = bd.querySelector('#proIndSearch');
      if (ns) { ns.focus(); try { ns.setSelectionRange(pos, pos); } catch (_) {} }
    });
    bd.querySelectorAll('[data-pro-preset]').forEach(btn => btn.addEventListener('click', () => {
      _state = sc.applyPreset(btn.dataset.proPreset, _state);
      saveState();
      recompute(true);
      prefetchHtf();
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-pick]').forEach(row => row.addEventListener('click', e => {
      if (e.target.matches('input[type="checkbox"]')) return;
      _selectedModId = row.dataset.proPick;
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-tog]').forEach(chk => chk.addEventListener('change', () => {
      const id = chk.dataset.proTog;
      st.modules[id].enabled = chk.checked;
      if (chk.checked) st.masterVisible = true;
      st.activePreset = 'custom';
      saveState();
      recompute(true);
      prefetchHtf();
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-tab]').forEach(btn => btn.addEventListener('click', () => {
      _activeTab = btn.dataset.proTab;
      renderStudio();
    }));
    bd.querySelectorAll('[data-pro-sec]').forEach(el => {
      const handler = () => {
        const sec = el.dataset.proSec, key = el.dataset.proKey;
        let val = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? Number(el.value) : el.value);
        mSt[sec][key] = val;
        saveState();
        recompute(true);
        if (el.type === 'checkbox') renderStudio(); // update conditional dependsOn dimming
      };
      el.addEventListener(el.type === 'number' || el.type === 'color' ? 'input' : 'change', handler);
    });
    bd.querySelectorAll('[data-pro-multi]').forEach(chk => chk.addEventListener('change', () => {
      const key = chk.dataset.proMulti, val = chk.dataset.proVal;
      const arr = Array.isArray(mSt.inputs[key]) ? mSt.inputs[key].slice() : [];
      const next = chk.checked ? Array.from(new Set(arr.concat(val))) : arr.filter(x => x !== val);
      mSt.inputs[key] = next;
      saveState();
      recompute(true);
      prefetchHtf();
    }));
    bd.querySelectorAll('[data-pro-vis]').forEach(chk => chk.addEventListener('change', () => {
      mSt.visibility[chk.dataset.proVis] = chk.checked;
      saveState();
      recompute(true);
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

  root.PRO_INDICATORS = {
    attach,
    onCandles,
    recompute,
    openStudio,
    openScreener,
    applyPreset,
    getState,
    lastResult: () => _lastResult,
    setMasterVisible(v) { getState().masterVisible = !!v; saveState(); recompute(true); },
  };
})(typeof window !== 'undefined' ? window : globalThis);
