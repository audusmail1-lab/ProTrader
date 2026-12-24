/* PROTrader Range Volume Profile (FRVP / AVP) & POC Detector (v145)
   Fixes zero-volume Deriv feeds by synthesizing exact TPO overlap weights
   so histogram bars, Value Area (VAH/VAL), and Point of Control (POC) reflect
   true price acceptance instead of collapsing to row 0.
   Renders 4K bitmap POC/VAH/VAL tags, Naked/Tested POC ray, subtle TPO marker,
   and right price-axis POC badges directly on Lightweight Charts v5.
   Zero inline onclick handlers. Works in both Node unit tests and browser. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FRVP_POC = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const MAX_ROWS = 5000;
  const VP_KINDS = new Set(['fixed-range-volume-profile', 'anchored-volume-profile']);

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function barTime(b) {
    if (!b) return null;
    const t = b.time;
    if (typeof t === 'number' && Number.isFinite(t)) return t;
    if (t && typeof t === 'object' && 'year' in t) {
      return Math.floor(Date.UTC(t.year, (t.month || 1) - 1, t.day || 1) / 1000);
    }
    return null;
  }

  function rawBarVol(b) {
    if (!b) return 0;
    const v = b.vol != null ? b.vol : b.volume;
    return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0;
  }

  function hasRealVolume(candles) {
    if (!Array.isArray(candles) || !candles.length) return false;
    let nonzero = 0;
    for (let i = 0; i < candles.length; i++) {
      if (rawBarVol(candles[i]) > 0) nonzero++;
    }
    return nonzero >= Math.max(3, Math.floor(candles.length * 0.1));
  }

  function medianPositiveRange(candles) {
    const ranges = [];
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const r = Math.abs(num(c.high, 0) - num(c.low, 0));
      if (r > 0) ranges.push(r);
    }
    if (!ranges.length) return 1e-4;
    ranges.sort((a, b) => a - b);
    const mid = Math.floor(ranges.length / 2);
    return ranges.length % 2 ? ranges[mid] : (ranges[mid - 1] + ranges[mid]) / 2;
  }

  /**
   * Normalizes candles for LightweightChartsDrawing.DrawingManager `bars` callback.
   * When exchange volume is present (>=10% of bars, min 3), preserves real volume.
   * When absent (Deriv FX, Gold, Indices, Synthetics), substitutes range so inside
   * the vendor engine's `(overlap / range) * volume` formula the range cancels out,
   * producing exact Time-Price Opportunity (TPO) overlap density per price row.
   */
  function normalizeBarsForVolumeProfile(candles) {
    if (!Array.isArray(candles) || !candles.length) return [];
    const real = hasRealVolume(candles);
    const minRange = real ? 0 : Math.max(1e-6, medianPositiveRange(candles) * 0.05);
    const out = new Array(candles.length);
    for (let i = 0; i < candles.length; i++) {
      const b = candles[i];
      const open = num(b.open, 0);
      const close = num(b.close, open);
      const high = Math.max(num(b.high, Math.max(open, close)), open, close);
      const low = Math.min(num(b.low, Math.min(open, close)), open, close);
      const volume = real ? rawBarVol(b) : Math.max(minRange, Math.abs(high - low));
      out[i] = { time: b.time, open, high, low, close, volume };
    }
    return out;
  }

  function findPocIdx(totals) {
    if (!totals.length) return 0;
    let best = 0;
    let bestVal = totals[0];
    const center = Math.floor(totals.length / 2);
    for (let i = 1; i < totals.length; i++) {
      const v = totals[i];
      if (v > bestVal + 1e-12) {
        best = i;
        bestVal = v;
      } else if (Math.abs(v - bestVal) <= 1e-12) {
        if (Math.abs(i - center) < Math.abs(best - center)) {
          best = i;
        }
      }
    }
    return best;
  }

  function expandValueArea(totals, pocIdx, vaShare) {
    const grand = totals.reduce((a, x) => a + x, 0);
    let loI = pocIdx;
    let hiI = pocIdx;
    let acc = totals[pocIdx] || 0;
    const target = grand * vaShare;
    while (acc < target && (loI > 0 || hiI < totals.length - 1)) {
      const up = hiI < totals.length - 1 ? totals[hiI + 1] : -1;
      const dn = loI > 0 ? totals[loI - 1] : -1;
      if (up >= dn) {
        hiI++;
        acc += totals[hiI];
      } else {
        loI--;
        acc += totals[loI];
      }
    }
    return [loI, hiI];
  }

  /**
   * Computes exact Range Volume Profile metrics for candles inside [fromTime, toTime].
   * Matches the vendor drawing library's row overlap & value-area expansion math,
   * while fixing zero-volume feeds, deterministic POC tie-breaks, and Naked POC tracking.
   */
  function computeRangeProfile(candles, fromTime, toTime, opts) {
    if (!Array.isArray(candles) || !candles.length) return null;
    const o = opts || {};
    const tA = Math.min(num(fromTime, -Infinity), num(toTime, Infinity));
    const tB = Math.max(num(fromTime, -Infinity), num(toTime, Infinity));
    if (!Number.isFinite(tA) || !Number.isFinite(tB)) return null;

    const realVol = hasRealVolume(candles);
    const norm = normalizeBarsForVolumeProfile(candles);
    const rangeBars = [];
    let lastRangeIdx = -1;
    for (let i = 0; i < norm.length; i++) {
      const t = barTime(norm[i]);
      if (t != null && t >= tA && t <= tB) {
        rangeBars.push(norm[i]);
        lastRangeIdx = i;
      }
    }
    if (!rangeBars.length) return null;

    const vaShare = Math.min(1, Math.max(0, o.vaShare != null ? Number(o.vaShare) : 0.7));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < rangeBars.length; i++) {
      if (rangeBars[i].low < lo) lo = rangeBars[i].low;
      if (rangeBars[i].high > hi) hi = rangeBars[i].high;
    }
    if (!(hi > lo)) hi = lo + 1e-6;

    let rowCount;
    let step;
    if (o.rowsLayout === 'ticks' && num(o.tick, 0) > 0) {
      step = Math.max(1, Math.round(num(o.rows, 1))) * num(o.tick, 1e-4);
      rowCount = Math.min(MAX_ROWS, Math.max(1, Math.ceil((hi - lo) / step)));
      if (rowCount === MAX_ROWS) step = (hi - lo) / rowCount;
      hi = lo + rowCount * step;
    } else {
      rowCount = Math.min(MAX_ROWS, Math.max(1, Math.round(num(o.rows, 24))));
      step = (hi - lo) / rowCount;
    }

    const rows = Array.from({ length: rowCount }, () => ({ up: 0, down: 0, total: 0 }));
    const totals = new Array(rowCount).fill(0);

    for (let i = 0; i < rangeBars.length; i++) {
      const b = rangeBars[i];
      const vol = b.volume > 0 ? b.volume : 0;
      if (vol <= 0) continue;
      const isUp = b.close >= b.open;
      const rng = b.high - b.low;
      if (rng <= 0) {
        const idx = Math.min(rowCount - 1, Math.max(0, Math.floor((b.close - lo) / step)));
        if (isUp) rows[idx].up += vol; else rows[idx].down += vol;
        rows[idx].total += vol;
        totals[idx] += vol;
      } else {
        const r0 = Math.max(0, Math.floor((b.low - lo) / step));
        const r1 = Math.min(rowCount - 1, Math.floor((b.high - lo) / step));
        for (let r = r0; r <= r1; r++) {
          const ovLo = Math.max(b.low, lo + r * step);
          const ovHi = Math.min(b.high, lo + (r + 1) * step);
          const share = ovHi > ovLo ? ((ovHi - ovLo) / rng) * vol : 0;
          if (isUp) rows[r].up += share; else rows[r].down += share;
          rows[r].total += share;
          totals[r] += share;
        }
      }
    }

    const pocIdx = findPocIdx(totals);
    const [vaFrom, vaTo] = expandValueArea(totals, pocIdx, vaShare);
    const poc = lo + (pocIdx + 0.5) * step;
    const vah = lo + (vaTo + 1) * step;
    const val = lo + vaFrom * step;

    // Naked POC (nPOC): untouched by any completed/forming bar strictly after the profile range.
    let testedTime = null;
    for (let j = lastRangeIdx + 1; j < norm.length; j++) {
      const b = norm[j];
      if (b.low <= poc && b.high >= poc) {
        testedTime = barTime(b);
        break;
      }
    }

    return {
      lo,
      hi,
      step,
      rows,
      pocIdx,
      poc,
      vah,
      val,
      vaFrom,
      vaTo,
      maxTotal: Math.max(...totals, 0),
      barsCount: rangeBars.length,
      fromTime: barTime(rangeBars[0]),
      toTime: barTime(rangeBars[rangeBars.length - 1]),
      isProxy: !realVol,
      isNaked: testedTime == null,
      testedTime,
    };
  }

  // ── Browser Chart Primitive ─────────────────────────────────────────────────
  let _chart = null;
  let _series = null;
  let _attached = false;
  let _reqUpdate = null;
  let _cacheKey = '';
  let _profiles = [];
  let _axisItems = [];
  let _refreshTimer = 0;

  function appState() {
    try { if (typeof S !== 'undefined' && S) return S; } catch (_) {}
    return root && root.S ? root.S : null;
  }

  function appDt() {
    try { if (typeof DT !== 'undefined' && DT) return DT; } catch (_) {}
    return root && root.DT ? root.DT : null;
  }

  function appDrawLib() {
    return root && root.LightweightChartsDrawing ? root.LightweightChartsDrawing : null;
  }

  function appTheme() {
    try {
      if (root && root.CHART_THEME && typeof root.CHART_THEME.get === 'function') {
        return root.CHART_THEME.get();
      }
    } catch (_) {}
    return null;
  }

  function resolveVpStyle(d) {
    const lib = appDrawLib();
    const theme = appTheme();
    const base = (lib && typeof lib.volumeProfileStyle === 'function')
      ? lib.volumeProfileStyle(d.kind, d.style || {})
      : Object.assign({}, (d.style && d.style.vp) || {});
    const vpRaw = (d.style && d.style.vp) || {};
    const pocColFallback = (theme && theme.down) || '#F23645';
    const vaColFallback = (theme && theme.analysis && theme.analysis.bos) || '#2962FF';

    if (!base.poc || typeof base.poc !== 'object') {
      base.poc = { visible: true, color: pocColFallback, width: 2, style: 'solid' };
    } else if (!vpRaw.poc && /^#dbdbdb$/i.test(String(base.poc.color || ''))) {
      base.poc = Object.assign({}, base.poc, { color: pocColFallback });
    }
    if (!base.vah || typeof base.vah !== 'object') {
      base.vah = { visible: true, color: vaColFallback, width: 1, style: 'dashed' };
    }
    if (!base.val || typeof base.val !== 'object') {
      base.val = { visible: true, color: vaColFallback, width: 1, style: 'dashed' };
    }
    base.extendPocRight = vpRaw.extendPocRight !== undefined ? !!vpRaw.extendPocRight : true;
    return base;
  }

  function fmtPrice(px) {
    const s = appState();
    const dp = s && Number.isFinite(s.dp) ? s.dp : (Math.abs(px) >= 1000 ? 2 : Math.abs(px) >= 10 ? 3 : 5);
    return Number.isFinite(px) ? px.toFixed(dp) : '—';
  }

  function contrastText(bg) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(bg || ''));
    if (!m) return '#FFFFFF';
    const n = parseInt(m[1], 16);
    const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    return lum >= 165 ? '#0F172A' : '#FFFFFF';
  }

  function hexToRgba(color, alpha) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
    if (!m) return color;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  function drawingBounds(d, candles) {
    if (!d || !Array.isArray(d.points) || !d.points.length || !candles.length) return null;
    const t0 = barTime(d.points[0]);
    if (t0 == null) return null;
    const lastT = barTime(candles[candles.length - 1]);
    if (d.kind === 'anchored-volume-profile') {
      return lastT != null ? [t0, lastT] : null;
    }
    if (d.points.length < 2) return null;
    const t1 = barTime(d.points[1]);
    if (t1 == null) return null;
    const vp = (d.style && d.style.vp) || {};
    const a = Math.min(t0, t1);
    const b = (vp.extendRight && lastT != null) ? Math.max(a, lastT) : Math.max(t0, t1);
    return [a, b];
  }

  function computeSingle(d, candles) {
    if (!d || !VP_KINDS.has(d.kind) || d.hidden) return null;
    const bounds = drawingBounds(d, candles);
    if (!bounds) return null;
    const vpStyle = resolveVpStyle(d);
    const dp = (appState() && Number.isFinite(appState().dp)) ? appState().dp : 4;
    const res = computeRangeProfile(candles, bounds[0], bounds[1], {
      rowsLayout: vpStyle.rowsLayout || 'rows',
      rows: vpStyle.rows || 24,
      tick: Math.pow(10, -dp),
      vaShare: (num(vpStyle.vaVolume, 70)) / 100,
    });
    if (!res) return null;
    return Object.assign({}, res, {
      id: d.id,
      kind: d.kind,
      name: d.name || (d.kind === 'anchored-volume-profile' ? 'Anchored Volume Profile' : 'Fixed Range Volume Profile'),
      style: vpStyle,
      anchorTime: bounds[0],
      endTime: bounds[1],
    });
  }

  function rebuildProfiles() {
    const s = appState();
    const dt = appDt();
    const candles = (s && Array.isArray(s.candles)) ? s.candles : [];
    const drawings = (dt && typeof dt.drawings === 'function') ? dt.drawings() : [];
    const vpDrawings = drawings.filter(d => d && VP_KINDS.has(d.kind) && !d.hidden);
    if (!vpDrawings.length || !candles.length) {
      _cacheKey = '';
      _profiles = [];
      _axisItems = [];
      return _profiles;
    }

    const lastC = candles[candles.length - 1];
    const key = [
      s.sym || '',
      s.tf || '',
      candles.length,
      barTime(lastC) || 0,
      lastC.close,
      lastC.high,
      lastC.low,
      JSON.stringify(vpDrawings.map(d => [d.id, d.kind, d.points, d.hidden, d.style && d.style.vp])),
    ].join('|');

    if (key === _cacheKey) return _profiles;
    _cacheKey = key;

    const list = [];
    const axis = [];
    for (let i = 0; i < vpDrawings.length; i++) {
      const p = computeSingle(vpDrawings[i], candles);
      if (!p) continue;
      list.push(p);
      if (p.style.poc && p.style.poc.visible !== false) {
        axis.push({
          price: p.poc,
          text: fmtPrice(p.poc),
          backColor: p.style.poc.color || '#F23645',
          textColor: contrastText(p.style.poc.color || '#F23645'),
        });
      }
    }
    _profiles = list;
    _axisItems = axis;
    return _profiles;
  }

  function profileForDrawing(d) {
    if (!d || !VP_KINDS.has(d.kind)) return null;
    const s = appState();
    const candles = (s && Array.isArray(s.candles)) ? s.candles : [];
    if (!candles.length) return null;
    return computeSingle(d, candles);
  }

  function getProfiles() {
    rebuildProfiles();
    return _profiles.slice();
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function makePrimitive() {
    const drawImpl = target => {
      if (!_chart || !_series) return;
      rebuildProfiles();
      if (!_profiles.length) return;
      const ts = _chart.timeScale();
      const theme = appTheme();
      const muteColor = (theme && theme.textMuted) || '#94A3B8';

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

        const fontPx = Math.max(10, Math.round(10.5 * vpr));
        const smFontPx = Math.max(9, Math.round(9.5 * vpr));
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.clip();

        for (let i = 0; i < _profiles.length; i++) {
          const p = _profiles[i];
          const xLraw = xOf(p.fromTime);
          const xRraw = xOf(p.toTime);
          const yTop = yOf(p.hi);
          const yBot = yOf(p.lo);
          if (yTop == null || yBot == null) continue;
          const xL = xLraw != null ? xLraw : 0;
          const xR = xRraw != null ? xRraw : W - px(4);
          const boxL = Math.min(xL, xR);
          const boxR = Math.max(xL, xR);
          const pocStyle = p.style.poc || {};
          const pocCol = pocStyle.color || '#F23645';
          const vahStyle = p.style.vah || {};
          const valStyle = p.style.val || {};

          // 1. Subtle TPO marker when using range-overlap density (zero exchange volume)
          if (p.isProxy && boxR > px(20) && boxL < W - px(20)) {
            const topY = Math.min(yTop, yBot) + py(10);
            ctx.font = `700 ${smFontPx}px Geist, system-ui, sans-serif`;
            ctx.textBaseline = 'middle';
            ctx.fillStyle = hexToRgba(muteColor, 0.72);
            ctx.fillText('TPO', Math.max(px(6), boxL + px(5)), topY);
          }

          // 2. VAH & VAL labels
          const drawVaTag = (price, label, st, placeAbove) => {
            if (!st || !st.visible) return;
            const y = yOf(price);
            if (y == null || y < py(6) || y > H - py(6)) return;
            const rawCol = st.color || '#2962FF';
            const isLightMode = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
            const col = (isLightMode && /^#fbb/i.test(rawCol)) ? '#B45309' : rawCol;
            const txt = `${label} ${fmtPrice(price)}`;
            ctx.font = `700 ${smFontPx}px "JetBrains Mono", ui-monospace, monospace`;
            ctx.textBaseline = 'middle';
            const tw = ctx.measureText(txt).width;
            const pw = tw + px(8);
            const ph = smFontPx + py(4);
            const tx = Math.max(px(4), Math.min(boxR - pw - px(4), W - pw - px(6)));
            const ty = placeAbove
              ? Math.max(py(4), Math.round(y - ph - py(3)))
              : Math.min(H - ph - py(4), Math.round(y + py(3)));
            const pillBg = (theme && theme.bg) || (isLightMode ? '#FFFFFF' : '#0B0F17');
            drawRoundedRect(ctx, tx, ty, pw, ph, px(3));
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.fillStyle = hexToRgba(col, isLightMode ? 0.14 : 0.20);
            ctx.fill();
            ctx.strokeStyle = hexToRgba(col, isLightMode ? 0.65 : 0.7);
            ctx.lineWidth = Math.max(1, Math.round(hpr));
            ctx.stroke();
            ctx.fillStyle = col;
            ctx.fillText(txt, tx + px(4), ty + ph / 2);
          };
          drawVaTag(p.vah, 'VAH', vahStyle, true);
          drawVaTag(p.val, 'VAL', valStyle, false);

          // 3. POC Line Extension (Naked / Tested Ray) + High-Contrast Pill Badge
          if (pocStyle.visible !== false) {
            const yPoc = yOf(p.poc);
            if (yPoc != null && yPoc >= -py(10) && yPoc <= H + py(10)) {
              let pillAnchorX = boxR;

              if (p.style.extendPocRight !== false) {
                const rayEndX = p.isNaked
                  ? W - px(4)
                  : (xOf(p.testedTime) != null ? Math.min(W - px(4), xOf(p.testedTime)) : boxR);
                if (rayEndX > boxR + px(4)) {
                  ctx.save();
                  ctx.strokeStyle = p.isNaked ? pocCol : hexToRgba(pocCol, 0.45);
                  ctx.lineWidth = Math.max(1, Math.round((num(pocStyle.width, 2) >= 2 ? 1.5 : 1) * hpr));
                  ctx.setLineDash([px(5), px(4)]);
                  ctx.beginPath();
                  ctx.moveTo(boxR, yPoc);
                  ctx.lineTo(rayEndX, yPoc);
                  ctx.stroke();
                  ctx.restore();
                  pillAnchorX = rayEndX;
                }
              }

              // Crisp anchor dot at right edge of POC line
              if (boxR >= 0 && boxR <= W) {
                ctx.beginPath();
                ctx.fillStyle = pocCol;
                ctx.arc(boxR, yPoc, px(3.5), 0, Math.PI * 2);
                ctx.fill();
              }

              // Crisp 4K "POC <price>" pill badge (with nPOC suffix when still untouched)
              const txt = `${p.isNaked ? 'POC' : 'POC'} ${fmtPrice(p.poc)}`;
              ctx.font = `700 ${fontPx}px "JetBrains Mono", ui-monospace, monospace`;
              ctx.textBaseline = 'middle';
              const tw = ctx.measureText(txt).width;
              const pw = tw + px(12);
              const ph = fontPx + py(7);
              const rx = Math.max(px(4), Math.min(pillAnchorX - pw - px(4), W - pw - px(6)));
              const ry = Math.max(py(4), Math.min(H - ph - py(4), Math.round(yPoc - ph / 2)));

              ctx.fillStyle = pocCol;
              drawRoundedRect(ctx, rx, ry, pw, ph, px(4));
              ctx.fill();
              ctx.fillStyle = contrastText(pocCol);
              ctx.fillText(txt, rx + px(6), ry + ph / 2);
            }
          }
        }
        ctx.restore();
      });
    };

    const view = { zOrder: () => 'top', renderer: () => ({ draw: drawImpl }) };
    return {
      attached(p) { _reqUpdate = p.requestUpdate; },
      detached() { _reqUpdate = null; },
      updateAllViews() { rebuildProfiles(); },
      paneViews() { return [view]; },
      priceAxisViews() {
        return _axisItems.map(item => ({
          coordinate: () => (_series ? _series.priceToCoordinate(item.price) : null),
          text: () => item.text,
          backColor: () => item.backColor,
          textColor: () => item.textColor,
          visible: () => true,
          tickVisible: () => true,
        }));
      },
    };
  }

  function attach(chart, series) {
    if (_attached && _chart === chart && _series === series) return;
    _chart = chart;
    _series = series;
    _attached = true;
    try { _series.attachPrimitive(makePrimitive()); } catch (_) {}
    refresh(true);
  }

  function ensureAttached() {
    if (_attached && _chart && _series) return true;
    try {
      const ch = (typeof CH !== 'undefined' && CH) ? CH : (root && root.CH ? root.CH : null);
      if (ch && ch.ready && ch.chart && ch.candle) {
        attach(ch.chart, ch.candle);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function refresh(immediate) {
    if (immediate) {
      if (_refreshTimer) { clearTimeout(_refreshTimer); _refreshTimer = 0; }
      ensureAttached();
      _cacheKey = '';
      rebuildProfiles();
      if (_reqUpdate) _reqUpdate();
      return;
    }
    if (_refreshTimer) return;
    _refreshTimer = setTimeout(() => {
      _refreshTimer = 0;
      ensureAttached();
      _cacheKey = '';
      rebuildProfiles();
      if (_reqUpdate) _reqUpdate();
    }, 60);
  }

  if (typeof document !== 'undefined') {
    const autoAttach = () => { if (ensureAttached()) refresh(true); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(autoAttach, 150), { once: true });
    else setTimeout(autoAttach, 150);
  }

  return {
    VP_KINDS,
    hasRealVolume,
    normalizeBarsForVolumeProfile,
    computeRangeProfile,
    profileForDrawing,
    getProfiles,
    resolveVpStyle,
    defaultBoxColor: (color) => hexToRgba(color || '#2962FF', 0.05),
    attach,
    refresh,
  };
});
