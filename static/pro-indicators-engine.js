/* PROTrader Professional Indicator Calculation Engine (v126)
   Pure, deterministic, DOM-free, zero-color-literal quantitative engine.
   Strictly non-repainting: every pivot, structure break, block, FVG/iFVG,
   liquidity sweep, climax, and flip signal carries explicit confirmedIdx
   and confirmedTime and is never emitted before its confirmation bar closes. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PRO_IND_ENGINE = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const TF_SEC = {
    '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
    '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800,
  };

  function hasRealVolume(candles) {
    if (!Array.isArray(candles) || !candles.length) return false;
    let nonzero = 0;
    for (let i = 0; i < candles.length; i++) {
      const v = Number(candles[i].vol != null ? candles[i].vol : candles[i].volume);
      if (Number.isFinite(v) && v > 0) nonzero++;
    }
    return nonzero >= Math.max(3, Math.floor(candles.length * 0.1));
  }

  function barVol(c, realVol) {
    if (realVol) {
      const v = Number(c.vol != null ? c.vol : c.volume);
      return Number.isFinite(v) && v > 0 ? v : 0;
    }
    return Math.max(1e-9, Math.abs(c.high - c.low));
  }

  function inferTfSec(candles) {
    if (!Array.isArray(candles) || candles.length < 2) return 900;
    let best = Infinity;
    for (let i = Math.max(1, candles.length - 40); i < candles.length; i++) {
      const d = candles[i].time - candles[i - 1].time;
      if (d > 0 && d < best) best = d;
    }
    return Number.isFinite(best) ? best : 900;
  }

  // Strictly causal HTF resampler: every bar carries confirmedTime = bucketEnd.
  function resampleCandles(candles, targetTfSec) {
    if (!Array.isArray(candles) || !candles.length || !(targetTfSec > 0)) return [];
    const out = [];
    let cur = null;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const bucket = Math.floor(c.time / targetTfSec) * targetTfSec;
      const v = Number(c.vol != null ? c.vol : c.volume) || 0;
      if (!cur || cur.time !== bucket) {
        if (cur) out.push(cur);
        cur = {
          time: bucket,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          vol: v,
          confirmedTime: bucket + targetTfSec,
        };
      } else {
        if (c.high > cur.high) cur.high = c.high;
        if (c.low < cur.low) cur.low = c.low;
        cur.close = c.close;
        cur.vol += v;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  function calcSma(values, len) {
    const out = new Array(values.length).fill(null);
    if (!(len > 0) || values.length < len) return out;
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) { sum = NaN; continue; }
      if (!Number.isFinite(sum)) {
        // reset window cleanly after nulls
        if (i >= len - 1) {
          let s = 0, ok = true;
          for (let k = i - len + 1; k <= i; k++) {
            if (!Number.isFinite(values[k])) { ok = false; break; }
            s += values[k];
          }
          if (ok) { sum = s; out[i] = s / len; }
        }
        continue;
      }
      sum += v;
      if (i >= len && Number.isFinite(values[i - len])) sum -= values[i - len];
      if (i >= len - 1) out[i] = sum / len;
    }
    return out;
  }

  function calcWma(values, len) {
    const out = new Array(values.length).fill(null);
    const n = Math.max(1, Math.round(len));
    const denom = (n * (n + 1)) / 2;
    for (let i = n - 1; i < values.length; i++) {
      let acc = 0, ok = true;
      for (let k = 0; k < n; k++) {
        const v = values[i - n + 1 + k];
        if (!Number.isFinite(v)) { ok = false; break; }
        acc += v * (k + 1);
      }
      if (ok) out[i] = acc / denom;
    }
    return out;
  }

  function calcEma(values, len) {
    const out = new Array(values.length).fill(null);
    if (!(len > 0) || values.length < len) return out;
    const k = 2 / (len + 1);
    let seed = 0;
    for (let i = 0; i < len; i++) seed += values[i];
    out[len - 1] = seed / len;
    for (let i = len; i < values.length; i++) {
      out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
  }

  function calcRsi(values, len) {
    const out = new Array(values.length).fill(null);
    const p = Math.max(1, Math.round(len));
    if (values.length <= p) return out;
    let avgG = 0, avgL = 0;
    for (let i = 1; i <= p; i++) {
      const d = (values[i] != null && values[i - 1] != null) ? values[i] - values[i - 1] : 0;
      if (d >= 0) avgG += d; else avgL -= d;
    }
    avgG /= p; avgL /= p;
    out[p] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
    for (let i = p + 1; i < values.length; i++) {
      const d = (values[i] != null && values[i - 1] != null) ? values[i] - values[i - 1] : 0;
      const g = d > 0 ? d : 0;
      const l = d < 0 ? -d : 0;
      avgG = (avgG * (p - 1) + g) / p;
      avgL = (avgL * (p - 1) + l) / p;
      out[i] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }

  function calcAtr(candles, len) {
    const p = Math.max(1, Math.round(len || 14));
    const out = new Array(candles.length).fill(0);
    if (!candles.length) return out;
    let sum = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const prev = i > 0 ? candles[i - 1].close : c.open;
      const tr = Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
      if (i < p) {
        sum += tr;
        out[i] = sum / (i + 1);
      } else {
        out[i] = (out[i - 1] * (p - 1) + tr) / p;
      }
    }
    return out;
  }

  // Standard TradingView ta.pivothigh / ta.pivotlow tie-break with explicit confirmation bar.
  function detectPivots(candles, left, right) {
    const l = Math.max(1, Math.round(left || 5));
    const r = Math.max(1, Math.round(right == null ? l : right));
    const highs = [];
    const lows = [];
    for (let i = l; i < candles.length - r; i++) {
      const h = candles[i].high;
      const lo = candles[i].low;
      let isH = true, isL = true;
      for (let k = i - l; k <= i + r; k++) {
        if (k === i) continue;
        if (k < i ? candles[k].high > h : candles[k].high >= h) isH = false;
        if (k < i ? candles[k].low < lo : candles[k].low <= lo) isL = false;
        if (!isH && !isL) break;
      }
      const confIdx = i + r;
      if (isH) highs.push({ idx: i, time: candles[i].time, price: h, confirmedIdx: confIdx, confirmedTime: candles[confIdx].time, kind: 'high' });
      if (isL) lows.push({ idx: i, time: candles[i].time, price: lo, confirmedIdx: confIdx, confirmedTime: candles[confIdx].time, kind: 'low' });
    }
    return { highs, lows };
  }

  // ── A1. FVG & iFVG (Multi-Timeframe, Merge, Delete-Filled, Non-Repainting) ──
  function _scanSingleTfFvg(candles, tfLabel, cfg, maxConfirmTime) {
    const atr = calcAtr(candles, 14);
    const minGapAtr = Number(cfg.minGapAtr != null ? cfg.minGapAtr : 0.25);
    const fillRule = cfg.fillRule === 'wick' ? 'wick' : 'close';
    const deleteFilled = cfg.deleteFilled !== false;
    const enableIfvg = cfg.enableIfvg !== false;
    const ifvgDeleteFilled = cfg.ifvgDeleteFilled !== false;
    const zones = [];
    const alerts = [];

    for (let i = 2; i < candles.length; i++) {
      const c0 = candles[i - 2];
      const c2 = candles[i];
      if (maxConfirmTime != null && c2.time > maxConfirmTime) break;
      const minGap = atr[i] * minGapAtr;
      let dir = null, top = 0, bottom = 0;
      if (c2.low > c0.high && (c2.low - c0.high) >= minGap) {
        dir = 'bull'; top = c2.low; bottom = c0.high;
      } else if (c2.high < c0.low && (c0.low - c2.high) >= minGap) {
        dir = 'bear'; top = c0.low; bottom = c2.high;
      }
      if (!dir) continue;

      const z = {
        id: `${tfLabel}:${dir}:${c0.time}`,
        tf: tfLabel,
        type: 'fvg',
        dir,
        origDir: dir,
        startIdx: i - 2,
        startTime: c0.time,
        confirmedIdx: i,
        confirmedTime: c2.time,
        top,
        bottom,
        mid: (top + bottom) / 2,
        filled: false,
        filledIdx: null,
        filledTime: null,
        inverted: false,
        invertedIdx: null,
        invertedTime: null,
        ifvgFilled: false,
        ifvgFilledTime: null,
        enteredAt: null,
      };

      // Walk forward strictly causally from i+1 to evaluate fills, entries, and iFVG flip
      for (let j = i + 1; j < candles.length; j++) {
        const b = candles[j];
        if (!z.filled) {
          if (b.low <= z.top && b.high >= z.bottom) z.enteredAt = b.time;
          const broken = dir === 'bull'
            ? (fillRule === 'wick' ? b.low <= z.bottom : b.close < z.bottom)
            : (fillRule === 'wick' ? b.high >= z.top : b.close > z.top);
          if (broken) {
            z.filled = true;
            z.filledIdx = j;
            z.filledTime = b.time;
            const closedThrough = dir === 'bull' ? b.close < z.bottom : b.close > z.top;
            if (enableIfvg && closedThrough) {
              z.inverted = true;
              z.type = 'ifvg';
              z.dir = dir === 'bull' ? 'bear' : 'bull';
              z.invertedIdx = j;
              z.invertedTime = b.time;
              if (j === candles.length - 1 || j === candles.length - 2) {
                alerts.push({
                  eventType: 'ifvg_flip',
                  dir: z.dir,
                  tf: tfLabel,
                  barTime: b.time,
                  top: z.top,
                  bottom: z.bottom,
                });
              }
            } else {
              break;
            }
          }
        } else if (z.inverted && !z.ifvgFilled) {
          const iBroken = z.dir === 'bull'
            ? (fillRule === 'wick' ? b.low <= z.bottom : b.close < z.bottom)
            : (fillRule === 'wick' ? b.high >= z.top : b.close > z.top);
          if (iBroken) {
            z.ifvgFilled = true;
            z.ifvgFilledTime = b.time;
            break;
          }
        }
      }

      if (z.filled && !z.inverted && deleteFilled) continue;
      if (z.inverted && z.ifvgFilled && ifvgDeleteFilled) continue;
      zones.push(z);
    }

    // Check fresh price entry alert on latest closed/live bar
    if (candles.length) {
      const last = candles[candles.length - 1];
      for (const z of zones) {
        if (!z.filled || (z.inverted && !z.ifvgFilled)) {
          if (last.low <= z.top && last.high >= z.bottom && z.confirmedIdx < candles.length - 1) {
            alerts.push({
              eventType: 'fvg_enter',
              dir: z.dir,
              zoneType: z.type,
              tf: tfLabel,
              barTime: last.time,
              top: z.top,
              bottom: z.bottom,
            });
          }
        }
      }
    }
    return { zones, alerts };
  }

  function mergeOverlappingZones(zones) {
    if (zones.length < 2) return zones;
    const sorted = zones.slice().sort((a, b) => (a.tf === b.tf && a.dir === b.dir && a.type === b.type ? a.bottom - b.bottom : a.tf.localeCompare(b.tf)));
    const out = [];
    for (const z of sorted) {
      const prev = out[out.length - 1];
      if (prev && prev.tf === z.tf && prev.dir === z.dir && prev.type === z.type && z.bottom <= prev.top) {
        prev.top = Math.max(prev.top, z.top);
        prev.bottom = Math.min(prev.bottom, z.bottom);
        prev.mid = (prev.top + prev.bottom) / 2;
        prev.startTime = Math.min(prev.startTime, z.startTime);
        prev.confirmedTime = Math.max(prev.confirmedTime, z.confirmedTime);
      } else {
        out.push(Object.assign({}, z));
      }
    }
    return out;
  }

  function computeFvg(candles, cfg, htfMap, maxZones) {
    const c = cfg || {};
    const tfs = Array.isArray(c.mtfTimeframes) && c.mtfTimeframes.length ? c.mtfTimeframes : ['cur'];
    const baseSec = inferTfSec(candles);
    const lastTime = candles.length ? candles[candles.length - 1].time : 0;
    let zones = [];
    let alerts = [];
    const seen = new Set();
    const seenSec = new Set();
    const hasCur = tfs.includes('cur');
    if (hasCur && baseSec) seenSec.add(baseSec);

    tfs.forEach(tf => {
      if (seen.has(tf)) return;
      seen.add(tf);
      let src = null;
      let label = tf;
      if (tf === 'cur') {
        src = candles;
        label = 'CUR';
      } else {
        const sec = TF_SEC[tf];
        if (!sec || sec < baseSec) return;
        if (hasCur && seenSec.has(sec)) return;
        seenSec.add(sec);
        const provided = htfMap && Array.isArray(htfMap[tf]) && htfMap[tf].length ? htfMap[tf] : null;
        if (provided) {
          // Only include HTF bars fully confirmed at or before chart lastTime
          src = provided.filter(b => (b.confirmedTime != null ? b.confirmedTime : b.time + sec) <= lastTime + baseSec);
        } else {
          src = resampleCandles(candles, sec).filter(b => b.confirmedTime <= lastTime + baseSec);
        }
        label = tf.toUpperCase();
      }
      if (!src || src.length < 3) return;
      const res = _scanSingleTfFvg(src, label, c);
      zones = zones.concat(res.zones);
      alerts = alerts.concat(res.alerts);
    });

    if (c.mergeOverlaps) zones = mergeOverlappingZones(zones);
    const cap = Math.max(5, Number(maxZones) || 50);
    if (zones.length > cap) {
      // Keep active unmitigated zones first, then newest confirmed
      zones.sort((a, b) => a.confirmedTime - b.confirmedTime);
      zones = zones.slice(-cap);
    }
    return { zones, alerts };
  }

  // ── A3 & B1. Market Structure (BOS / CHoCH / MSB) + Retroactive OB / BB / MB / Leg FVG ──
  function _evalBlockMitigation(block, candles, startIdx, fillRule) {
    for (let j = startIdx; j < candles.length; j++) {
      const b = candles[j];
      const broken = block.dir === 'bull'
        ? (fillRule === 'wick' ? b.low <= block.bottom : b.close < block.bottom)
        : (fillRule === 'wick' ? b.high >= block.top : b.close > block.top);
      if (broken) {
        block.mitigated = true;
        block.mitigatedIdx = j;
        block.mitigatedTime = b.time;
        return j;
      }
    }
    return null;
  }

  function _runStructurePass(candles, len, scope, cfg, alerts) {
    const piv = detectPivots(candles, len, len);
    const breakRule = cfg.breakRule === 'wick' ? 'wick' : 'close';
    const allPivots = piv.highs.concat(piv.lows).sort((a, b) => a.confirmedIdx - b.confirmedIdx);
    const breaks = [];
    const orderBlocks = [];
    const breakerBlocks = [];
    const mitigationBlocks = [];
    const legFvgs = [];
    const atr = calcAtr(candles, 14);

    let pIdx = 0;
    let lastHigh = null, lastLow = null;
    let highBroken = false, lowBroken = false;
    let trend = 0; // +1 bull, -1 bear, 0 undetermined
    let hadChoch = false;

    for (let i = 0; i < candles.length; i++) {
      // Register strictly confirmed pivots only at i >= confirmedIdx
      while (pIdx < allPivots.length && allPivots[pIdx].confirmedIdx <= i) {
        const pv = allPivots[pIdx++];
        if (pv.kind === 'high') { lastHigh = pv; highBroken = false; }
        else { lastLow = pv; lowBroken = false; }
      }
      const b = candles[i];
      const upVal = breakRule === 'wick' ? b.high : b.close;
      const dnVal = breakRule === 'wick' ? b.low : b.close;

      const checkBreak = (dir, pivot) => {
        const kind = trend === 0
          ? 'BOS'
          : (trend === (dir === 'bull' ? 1 : -1))
            ? (hadChoch ? 'MSB' : 'BOS')
            : 'CHoCH';
        const isChoch = kind === 'CHoCH';
        hadChoch = isChoch;
        trend = dir === 'bull' ? 1 : -1;

        breaks.push({
          scope,
          kind,
          dir,
          tentative: false,
          pivotIdx: pivot.idx,
          pivotTime: pivot.time,
          price: pivot.price,
          confirmedIdx: i,
          confirmedTime: b.time,
        });

        if (i >= candles.length - 2) {
          alerts.push({
            eventType: isChoch ? 'choch_confirmed' : 'bos_confirmed',
            scope,
            kind,
            dir,
            price: pivot.price,
            barTime: b.time,
          });
        }

        // Retroactively extract OB, BB, MB, and Leg FVGs between pivot.idx and i
        const loScan = Math.max(0, pivot.idx);
        let obIdx = -1;
        for (let k = i - 1; k >= loScan; k--) {
          const ck = candles[k];
          const isOpp = dir === 'bull' ? ck.close < ck.open : ck.close > ck.open;
          if (isOpp) { obIdx = k; break; }
        }
        if (obIdx >= 0) {
          const obC = candles[obIdx];
          const ob = {
            id: `${scope}:ob:${dir}:${obC.time}`,
            scope,
            type: 'ob',
            dir,
            startIdx: obIdx,
            startTime: obC.time,
            confirmedIdx: i,
            confirmedTime: b.time,
            top: obC.high,
            bottom: obC.low,
            mid: (obC.high + obC.low) / 2,
            mitigated: false,
            mitigatedIdx: null,
            mitigatedTime: null,
          };
          const mitIdx = _evalBlockMitigation(ob, candles, i + 1, cfg.obFillRule === 'wick' ? 'wick' : 'close');
          if (mitIdx != null) {
            if (mitIdx >= candles.length - 2) {
              alerts.push({ eventType: 'ob_mitigated', scope, dir, top: ob.top, bottom: ob.bottom, barTime: candles[mitIdx].time });
            }
            // Broken OB flips into a Breaker Block (BB) or Mitigation Block (MB)
            const bb = {
              id: `${scope}:bb:${dir}:${obC.time}`,
              scope,
              type: isChoch ? 'bb' : 'mb',
              dir: dir === 'bull' ? 'bear' : 'bull',
              startIdx: obIdx,
              startTime: obC.time,
              confirmedIdx: mitIdx,
              confirmedTime: candles[mitIdx].time,
              top: ob.top,
              bottom: ob.bottom,
              mid: ob.mid,
              mitigated: false,
              mitigatedIdx: null,
              mitigatedTime: null,
            };
            _evalBlockMitigation(bb, candles, mitIdx + 1, cfg.bbFillRule === 'wick' ? 'wick' : 'close');
            if (isChoch) {
              if (!bb.mitigated || cfg.bbDeleteFilled === false) breakerBlocks.push(bb);
            } else if (!bb.mitigated || cfg.bbDeleteFilled === false) {
              mitigationBlocks.push(bb);
            }
          }
          if (!ob.mitigated || cfg.obDeleteFilled === false) orderBlocks.push(ob);
        }

        // Leg FVGs created inside [loScan .. i]
        for (let k = Math.max(loScan + 2, 2); k <= i; k++) {
          const c0 = candles[k - 2], c2 = candles[k];
          const minG = atr[k] * 0.15;
          if (dir === 'bull' && c2.low > c0.high && (c2.low - c0.high) >= minG) {
            const f = {
              id: `${scope}:lfvg:bull:${c0.time}`, scope, type: 'leg_fvg', dir: 'bull',
              startTime: c0.time, confirmedIdx: k, confirmedTime: c2.time,
              top: c2.low, bottom: c0.high, mid: (c2.low + c0.high) / 2, mitigated: false,
            };
            _evalBlockMitigation(f, candles, k + 1, cfg.legFvgFillRule === 'wick' ? 'wick' : 'close');
            if (!f.mitigated) legFvgs.push(f);
          } else if (dir === 'bear' && c2.high < c0.low && (c0.low - c2.high) >= minG) {
            const f = {
              id: `${scope}:lfvg:bear:${c0.time}`, scope, type: 'leg_fvg', dir: 'bear',
              startTime: c0.time, confirmedIdx: k, confirmedTime: c2.time,
              top: c0.low, bottom: c2.high, mid: (c0.low + c2.high) / 2, mitigated: false,
            };
            _evalBlockMitigation(f, candles, k + 1, cfg.legFvgFillRule === 'wick' ? 'wick' : 'close');
            if (!f.mitigated) legFvgs.push(f);
          }
        }
      };

      if (lastHigh && !highBroken && upVal > lastHigh.price) {
        highBroken = true;
        checkBreak('bull', lastHigh);
      }
      if (lastLow && !lowBroken && dnVal < lastLow.price) {
        lowBroken = true;
        checkBreak('bear', lastLow);
      }
    }

    // Optional tentative break on live forming bar (distinctly flagged)
    if (cfg.showTentative && candles.length) {
      const last = candles[candles.length - 1];
      if (lastHigh && !highBroken && last.high > lastHigh.price) {
        breaks.push({
          scope, kind: trend === -1 ? 'CHoCH?' : 'BOS?', dir: 'bull', tentative: true,
          pivotIdx: lastHigh.idx, pivotTime: lastHigh.time, price: lastHigh.price,
          confirmedIdx: candles.length - 1, confirmedTime: last.time,
        });
      }
      if (lastLow && !lowBroken && last.low < lastLow.price) {
        breaks.push({
          scope, kind: trend === 1 ? 'CHoCH?' : 'BOS?', dir: 'bear', tentative: true,
          pivotIdx: lastLow.idx, pivotTime: lastLow.time, price: lastLow.price,
          confirmedIdx: candles.length - 1, confirmedTime: last.time,
        });
      }
    }

    return { breaks, orderBlocks, breakerBlocks, mitigationBlocks, legFvgs, trend, lastHigh, lastLow };
  }

  function computeStructureAndBlocks(candles, cfg, maxZones) {
    const c = cfg || {};
    const cap = Math.max(5, Number(maxZones) || 50);
    const alerts = [];
    const swing = _runStructurePass(candles, Number(c.swingLen) || 5, 'swing', c, alerts);
    const internal = _runStructurePass(candles, Number(c.internalLen) || 3, 'internal', c, alerts);
    return {
      trend: swing.trend,
      lastSwingHigh: swing.lastHigh,
      lastSwingLow: swing.lastLow,
      breaks: swing.breaks.concat(internal.breaks).slice(-cap),
      orderBlocks: swing.orderBlocks.slice(-Math.ceil(cap / 2)),
      breakerBlocks: swing.breakerBlocks.slice(-Math.ceil(cap / 3)),
      mitigationBlocks: swing.mitigationBlocks.slice(-Math.ceil(cap / 4)),
      legFvgs: swing.legFvgs.slice(-Math.ceil(cap / 2)),
      alerts,
    };
  }

  // ── A4 & B4. Liquidity Pools, EQH/EQL, Sweeps, PDH/PDL/PWH/PWL/PMH/PML ──────
  function _periodLevels(candles, bucketFn, prefix) {
    if (!candles.length) return [];
    let curKey = null, curH = -Infinity, curL = Infinity;
    let prevH = null, prevL = null;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const k = bucketFn(c.time);
      if (k !== curKey) {
        if (curKey !== null) { prevH = curH; prevL = curL; }
        curKey = k; curH = c.high; curL = c.low;
      } else {
        if (c.high > curH) curH = c.high;
        if (c.low < curL) curL = c.low;
      }
    }
    if (prevH == null || prevL == null) return [];
    return [
      { kind: `${prefix}H`, side: 'bsl', price: prevH, label: `${prefix}H`, startTime: candles[Math.max(0, candles.length - 80)].time },
      { kind: `${prefix}L`, side: 'ssl', price: prevL, label: `${prefix}L`, startTime: candles[Math.max(0, candles.length - 80)].time },
    ];
  }

  function computeLiquidityPools(candles, cfg, htfMap, maxZones) {
    const c = cfg || {};
    const atr = calcAtr(candles, 14);
    const tolAtr = Number(c.eqTolAtr != null ? c.eqTolAtr : 0.15);
    const len = Number(c.swingLen) || 5;
    const cap = Math.max(5, Number(maxZones) || 50);
    const pools = [];
    const eqLevels = [];
    const sweeps = [];
    const refLevels = [];
    const alerts = [];

    const piv = detectPivots(candles, len, len);
    const lastIdx = candles.length - 1;
    const processList = (list, side) => {
      for (let i = 0; i < list.length; i++) {
        const pv = list[i];
        let swept = false, sweptIdx = null, sweptTime = null;
        for (let j = pv.confirmedIdx + 1; j < candles.length; j++) {
          const b = candles[j];
          const pierce = side === 'bsl' ? b.high > pv.price : b.low < pv.price;
          if (!pierce) continue;
          const grab = side === 'bsl' ? b.close < pv.price : b.close > pv.price;
          swept = true; sweptIdx = j; sweptTime = b.time;
          if (grab && c.showSweeps !== false) {
            sweeps.push({ side, price: pv.price, barIdx: j, barTime: b.time, confirmedIdx: j, confirmedTime: b.time, sweepPrice: side === 'bsl' ? b.high : b.low });
            if (j >= lastIdx - 1) {
              alerts.push({ eventType: 'liquidity_sweep', side, price: pv.price, barTime: b.time });
            }
          }
          break;
        }
        if (!swept || c.deleteSwept === false) {
          pools.push({ side, tf: 'CUR', price: pv.price, startTime: pv.time, confirmedIdx: pv.confirmedIdx, confirmedTime: pv.confirmedTime, swept, sweptTime });
        }
      }
      if (c.showEqhl !== false) {
        for (let i = 1; i < list.length; i++) {
          const a = list[i - 1], b = list[i];
          const tol = (atr[b.confirmedIdx] || 0) * tolAtr;
          if (Math.abs(a.price - b.price) <= tol && tol > 0) {
            eqLevels.push({
              kind: side === 'bsl' ? 'EQH' : 'EQL',
              side,
              price: (a.price + b.price) / 2,
              startTime: a.time,
              endTime: b.time,
              confirmedIdx: b.confirmedIdx,
              confirmedTime: b.confirmedTime,
            });
          }
        }
      }
    };
    processList(piv.highs, 'bsl');
    processList(piv.lows, 'ssl');

    // HTF liquidity pools (strictly confirmed)
    const baseSec = inferTfSec(candles);
    const lastTime = candles.length ? candles[candles.length - 1].time : 0;
    const mtfTfs = Array.isArray(c.mtfTimeframes) ? c.mtfTimeframes : [];
    for (const tf of mtfTfs) {
      if (tf === 'cur' || !TF_SEC[tf] || TF_SEC[tf] <= baseSec) continue;
      const src = (htfMap && htfMap[tf] && htfMap[tf].length)
        ? htfMap[tf].filter(b => (b.confirmedTime || b.time + TF_SEC[tf]) <= lastTime + baseSec)
        : resampleCandles(candles, TF_SEC[tf]).filter(b => b.confirmedTime <= lastTime + baseSec);
      const hp = detectPivots(src, 2, 2);
      hp.highs.slice(-3).forEach(pv => pools.push({ side: 'bsl', tf: tf.toUpperCase(), price: pv.price, startTime: pv.time, confirmedTime: pv.confirmedTime, swept: false }));
      hp.lows.slice(-3).forEach(pv => pools.push({ side: 'ssl', tf: tf.toUpperCase(), price: pv.price, startTime: pv.time, confirmedTime: pv.confirmedTime, swept: false }));
    }

    if (c.showPdhPdl !== false) refLevels.push(..._periodLevels(candles, t => Math.floor(t / 86400), 'PD'));
    if (c.showPwhPwl) refLevels.push(..._periodLevels(candles, t => Math.floor((t + 345600) / 604800), 'PW'));
    if (c.showPmhPml) refLevels.push(..._periodLevels(candles, t => { const d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }, 'PM'));

    return {
      pools: pools.slice(-cap),
      eqLevels: eqLevels.slice(-Math.ceil(cap / 2)),
      sweeps: sweeps.slice(-Math.ceil(cap / 2)),
      refLevels,
      alerts,
    };
  }

  // ── B5. Premium / Discount / Equilibrium / OTE (62–79%) ─────────────────────
  function computePremiumDiscount(candles, cfg) {
    const c = cfg || {};
    const len = Number(c.swingLen) || 7;
    const piv = detectPivots(candles, len, len);
    if (!piv.highs.length || !piv.lows.length) return null;
    const sh = piv.highs[piv.highs.length - 1];
    const sl = piv.lows[piv.lows.length - 1];
    const high = Math.max(sh.price, sl.price);
    const low = Math.min(sh.price, sl.price);
    const range = high - low;
    if (!(range > 0)) return null;
    const bias = sh.idx > sl.idx ? 'bull' : 'bear';
    const eq = (high + low) / 2;
    const oLo = Number(c.oteLow != null ? c.oteLow : 0.62);
    const oHi = Number(c.oteHigh != null ? c.oteHigh : 0.79);
    // Bull retraces down from high; bear retraces up from low
    const oteTop = bias === 'bull' ? high - range * oLo : low + range * oHi;
    const oteBottom = bias === 'bull' ? high - range * oHi : low + range * oLo;
    const sweetSpot = bias === 'bull' ? high - range * 0.705 : low + range * 0.705;
    return {
      high, low, eq, bias,
      oteTop, oteBottom, sweetSpot,
      startTime: Math.min(sh.time, sl.time),
      confirmedTime: Math.max(sh.confirmedTime, sl.confirmedTime),
    };
  }

  // ── B6. Sessions & ICT Killzones ────────────────────────────────────────────
  function computeSessionsKillzones(candles, cfg) {
    const c = cfg || {};
    const defs = [
      { id: 'asia', name: 'Asia', startH: 0, endH: 7, enabled: c.showAsia !== false },
      { id: 'london', name: 'London KZ', startH: 7, endH: 10, enabled: c.showLondon !== false },
      { id: 'ny_am', name: 'NY AM KZ', startH: 12, endH: 15, enabled: c.showNyAm !== false },
      { id: 'ny_pm', name: 'NY PM KZ', startH: 18, endH: 20, enabled: !!c.showNyPm },
    ].filter(d => d.enabled);
    const boxes = [];
    const activeMap = {};
    for (let i = 0; i < candles.length; i++) {
      const b = candles[i];
      const d = new Date(b.time * 1000);
      const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
      const hr = d.getUTCHours();
      for (const s of defs) {
        const key = `${dayKey}:${s.id}`;
        if (hr >= s.startH && hr < s.endH) {
          let bx = activeMap[key];
          if (!bx) {
            bx = activeMap[key] = { id: s.id, name: s.name, startTime: b.time, endTime: b.time, high: b.high, low: b.low };
            boxes.push(bx);
          } else {
            bx.endTime = b.time;
            if (b.high > bx.high) bx.high = b.high;
            if (b.low < bx.low) bx.low = b.low;
          }
        }
      }
    }
    return { boxes: boxes.slice(-24) };
  }

  // ── B7. Volume Imbalances & Opening Gaps (NDOG / NWOG) ──────────────────────
  function computeImbalancesAndGaps(candles, cfg) {
    const c = cfg || {};
    const zones = [];
    for (let i = 1; i < candles.length; i++) {
      const p = candles[i - 1], b = candles[i];
      const pTop = Math.max(p.open, p.close), pBot = Math.min(p.open, p.close);
      const bTop = Math.max(b.open, b.close), bBot = Math.min(b.open, b.close);
      // Volume imbalance: body gap with overlapping wicks
      if (c.showVi !== false) {
        if (bBot > pTop && b.low <= p.high) {
          zones.push({ type: 'vi', dir: 'bull', startTime: p.time, confirmedIdx: i, confirmedTime: b.time, top: bBot, bottom: pTop, filled: false });
        } else if (bTop < pBot && b.high >= p.low) {
          zones.push({ type: 'vi', dir: 'bear', startTime: p.time, confirmedIdx: i, confirmedTime: b.time, top: pBot, bottom: bTop, filled: false });
        }
      }
      const prevDay = Math.floor(p.time / 86400);
      const curDay = Math.floor(b.time / 86400);
      const prevWeek = Math.floor((p.time + 345600) / 604800);
      const curWeek = Math.floor((b.time + 345600) / 604800);
      if (curWeek !== prevWeek && c.showNwog !== false && Math.abs(b.open - p.close) > 0) {
        zones.push({ type: 'nwog', dir: b.open > p.close ? 'bull' : 'bear', startTime: p.time, confirmedIdx: i, confirmedTime: b.time, top: Math.max(b.open, p.close), bottom: Math.min(b.open, p.close), filled: false });
      } else if (curDay !== prevDay && c.showNdog !== false && Math.abs(b.open - p.close) > 0) {
        zones.push({ type: 'ndog', dir: b.open > p.close ? 'bull' : 'bear', startTime: p.time, confirmedIdx: i, confirmedTime: b.time, top: Math.max(b.open, p.close), bottom: Math.min(b.open, p.close), filled: false });
      }
    }
    const kept = [];
    for (const z of zones) {
      for (let j = z.confirmedIdx + 1; j < candles.length; j++) {
        const b = candles[j];
        if (b.low <= z.bottom && b.high >= z.top) { z.filled = true; break; }
      }
      if (!z.filled || !c.deleteFilled) kept.push(z);
    }
    return { zones: kept.slice(-30) };
  }

  // ── B8. Displacement Candles ────────────────────────────────────────────────
  function computeDisplacement(candles, cfg) {
    const c = cfg || {};
    const bodyMult = Number(c.bodyMult != null ? c.bodyMult : 1.5);
    const minRatio = Number(c.minBodyRatio != null ? c.minBodyRatio : 0.65);
    const bodies = candles.map(x => Math.abs(x.close - x.open));
    const avgBodies = calcSma(bodies, 14);
    const markers = [];
    for (let i = 14; i < candles.length; i++) {
      const b = candles[i];
      const rng = Math.max(1e-9, b.high - b.low);
      const body = bodies[i];
      const ratio = body / rng;
      const avg = avgBodies[i - 1] || body;
      if (body >= avg * bodyMult && ratio >= minRatio) {
        const hasFvg = i >= 2 && (b.close > b.open ? b.low > candles[i - 2].high : b.high < candles[i - 2].low);
        if (c.requireFvg && !hasFvg) continue;
        markers.push({ idx: i, time: b.time, dir: b.close >= b.open ? 'bull' : 'bear', confirmedIdx: i, confirmedTime: b.time });
      }
    }
    return { markers: markers.slice(-40) };
  }

  // ── C9. Oscillators: Connors RSI, Causal DPO, Normalized Multi-Oscillator ───
  function computeOscillators(candles, cfg) {
    const c = cfg || {};
    const closes = candles.map(x => x.close);
    const n = candles.length;
    const times = candles.map(x => x.time);

    // Streak array
    const streak = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      if (closes[i] > closes[i - 1]) streak[i] = streak[i - 1] > 0 ? streak[i - 1] + 1 : 1;
      else if (closes[i] < closes[i - 1]) streak[i] = streak[i - 1] < 0 ? streak[i - 1] - 1 : -1;
      else streak[i] = 0;
    }
    // 1-bar ROC percent rank
    const roc = closes.map((v, i) => i === 0 || !closes[i - 1] ? 0 : (v - closes[i - 1]) / closes[i - 1]);
    const rankLen = Math.max(10, Math.round(Number(c.rankLen) || 100));
    const pr = new Array(n).fill(null);
    for (let i = 1; i < n; i++) {
      const start = Math.max(1, i - rankLen + 1);
      let cnt = 0, less = 0;
      for (let k = start; k <= i; k++) { cnt++; if (roc[k] < roc[i]) less++; }
      pr[i] = cnt ? (less / cnt) * 100 : 50;
    }
    const rsiP = calcRsi(closes, Number(c.rsiLen) || 3);
    const rsiS = calcRsi(streak, Number(c.streakLen) || 2);
    const crsi = closes.map((_, i) => (rsiP[i] != null && rsiS[i] != null && pr[i] != null) ? +((rsiP[i] + rsiS[i] + pr[i]) / 3).toFixed(2) : null);

    // Causal DPO (shifted backward only, zero future look-ahead)
    const dpoLen = Math.max(5, Math.round(Number(c.dpoLen) || 20));
    const shift = Math.floor(dpoLen / 2) + 1;
    const smaDpo = calcSma(closes, dpoLen);
    const dpo = closes.map((v, i) => (i >= shift && smaDpo[i - shift] != null) ? +(v - smaDpo[i - shift]).toFixed(6) : null);

    // Normalized Multi-Oscillator (RSI14 + StochK14 + CCI_norm20 + WillR_norm14)
    const rsi14 = calcRsi(closes, 14);
    const multi = new Array(n).fill(null);
    const tpArr = candles.map(x => (x.high + x.low + x.close) / 3);
    const tpSma20 = calcSma(tpArr, 20);
    for (let i = 19; i < n; i++) {
      let hh = -Infinity, ll = Infinity;
      for (let k = i - 13; k <= i; k++) {
        if (candles[k].high > hh) hh = candles[k].high;
        if (candles[k].low < ll) ll = candles[k].low;
      }
      const rng = Math.max(1e-9, hh - ll);
      const stochK = ((closes[i] - ll) / rng) * 100;
      const willR = stochK; // Williams %R + 100 === Stoch %K raw
      let devSum = 0;
      for (let k = i - 19; k <= i; k++) devSum += Math.abs(tpArr[k] - tpSma20[i]);
      const md = devSum / 20 || 1e-9;
      const cci = (tpArr[i] - tpSma20[i]) / (0.015 * md);
      const cciNorm = Math.max(0, Math.min(100, 50 + (cci / 4)));
      if (rsi14[i] != null) {
        multi[i] = +((rsi14[i] + stochK + cciNorm + willR) / 4).toFixed(2);
      }
    }

    return { times, crsi, dpo, multi, obLevel: Number(c.obLevel) || 80, osLevel: Number(c.osLevel) || 20 };
  }

  // ── C10. Volume Climax & Exhaustion ─────────────────────────────────────────
  function computeVolumeClimax(candles, cfg) {
    const c = cfg || {};
    const volMult = Number(c.volMult != null ? c.volMult : 2.5);
    const rangeMult = Number(c.rangeMult != null ? c.rangeMult : 2.0);
    const lb = Math.max(5, Math.round(Number(c.lookback) || 20));
    const realVol = hasRealVolume(candles);
    const vols = candles.map(x => barVol(x, realVol));
    const avgVol = calcSma(vols, lb);
    const atr = calcAtr(candles, 14);
    const events = [];
    const alerts = [];

    for (let i = lb; i < candles.length; i++) {
      const b = candles[i];
      const rng = b.high - b.low;
      const vAvg = avgVol[i - 1] || vols[i];
      if (!(vols[i] >= vAvg * volMult && rng >= atr[i] * rangeMult)) continue;
      let hh = -Infinity, ll = Infinity;
      for (let k = i - lb; k < i; k++) {
        if (candles[k].high > hh) hh = candles[k].high;
        if (candles[k].low < ll) ll = candles[k].low;
      }
      if (b.high >= hh) {
        events.push({ kind: 'BC', label: 'BC', dir: 'bear', idx: i, time: b.time, price: b.high, ratio: +(vols[i] / vAvg).toFixed(2), confirmedIdx: i, confirmedTime: b.time });
        if (i >= candles.length - 2) alerts.push({ eventType: 'climax_exhaustion', kind: 'BC', barTime: b.time, price: b.high });
      } else if (b.low <= ll) {
        events.push({ kind: 'SC', label: 'SC', dir: 'bull', idx: i, time: b.time, price: b.low, ratio: +(vols[i] / vAvg).toFixed(2), confirmedIdx: i, confirmedTime: b.time });
        if (i >= candles.length - 2) alerts.push({ eventType: 'climax_exhaustion', kind: 'SC', barTime: b.time, price: b.low });
      }
    }
    return { events: events.slice(-30), alerts, isProxy: !realVol, proxyLabel: realVol ? null : 'Range-Activity Proxy (no exchange volume)' };
  }

  // ── C11. Order Flow (CVD, Footprint Proxy, Absorption & Volume Profile) ─────
  function computeOrderFlow(candles, cfg) {
    const c = cfg || {};
    const realVol = hasRealVolume(candles);
    const imbRatio = Number(c.imbalanceRatio != null ? c.imbalanceRatio : 3.0);
    const vpRows = Math.max(10, Math.min(60, Math.round(Number(c.vpRows) || 28)));
    const vaPct = Math.max(50, Math.min(90, Number(c.valueAreaPct) || 70)) / 100;

    const times = [];
    const cvd = [];
    const deltas = [];
    const imbalances = [];
    const absorptions = [];
    let cum = 0;

    const vols = candles.map(x => barVol(x, realVol));
    const avgVol = calcSma(vols, 20);
    let minP = Infinity, maxP = -Infinity;

    for (let i = 0; i < candles.length; i++) {
      const b = candles[i];
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
      const rng = Math.max(1e-9, b.high - b.low);
      const buyFrac = Math.max(0.02, Math.min(0.98, (b.close - b.low) / rng));
      const v = vols[i];
      const buyVol = v * buyFrac;
      const sellVol = v * (1 - buyFrac);
      const delta = buyVol - sellVol;
      cum += delta;
      times.push(b.time);
      deltas.push(delta);
      cvd.push(cum);

      if (c.showFootprint !== false) {
        const ratio = buyVol >= sellVol ? buyVol / Math.max(1e-9, sellVol) : sellVol / Math.max(1e-9, buyVol);
        if (ratio >= imbRatio && (avgVol[i] ? v >= avgVol[i] * 0.9 : true)) {
          imbalances.push({ idx: i, time: b.time, dir: buyVol >= sellVol ? 'bull' : 'bear', ratio: +ratio.toFixed(1), price: buyVol >= sellVol ? b.low : b.high });
        }
      }
      if (c.showAbsorption !== false && i >= 20 && avgVol[i]) {
        const bodyRatio = Math.abs(b.close - b.open) / rng;
        if (v >= avgVol[i] * 1.6 && bodyRatio <= 0.35) {
          absorptions.push({ idx: i, time: b.time, dir: (b.close - b.low) >= (b.high - b.close) ? 'bull' : 'bear', price: b.close });
        }
      }
    }

    // Volume Profile (POC / VAH / VAL)
    const bins = new Array(vpRows).fill(0);
    let poc = null, vah = null, val = null;
    if (candles.length && maxP > minP) {
      const step = (maxP - minP) / vpRows;
      for (let i = 0; i < candles.length; i++) {
        const b = candles[i];
        const v = vols[i];
        const bi0 = Math.max(0, Math.min(vpRows - 1, Math.floor((b.low - minP) / step)));
        const bi1 = Math.max(0, Math.min(vpRows - 1, Math.floor((b.high - minP) / step)));
        const span = Math.max(1, bi1 - bi0 + 1);
        for (let k = bi0; k <= bi1; k++) bins[k] += v / span;
      }
      let pocIdx = 0;
      for (let k = 1; k < vpRows; k++) if (bins[k] > bins[pocIdx]) pocIdx = k;
      const total = bins.reduce((a, x) => a + x, 0) || 1;
      let acc = bins[pocIdx], loI = pocIdx, hiI = pocIdx;
      while (acc < total * vaPct && (loI > 0 || hiI < vpRows - 1)) {
        const nextUp = hiI < vpRows - 1 ? bins[hiI + 1] : -1;
        const nextDn = loI > 0 ? bins[loI - 1] : -1;
        if (nextUp >= nextDn) { hiI++; acc += bins[hiI]; }
        else { loI--; acc += bins[loI]; }
      }
      poc = minP + (pocIdx + 0.5) * step;
      vah = minP + (hiI + 1) * step;
      val = minP + loI * step;
    }

    return {
      isProxy: true, // Always note OHLCV proxy because tick/L2 tape is not supplied by browser feeds
      hasRealVolume: realVol,
      proxyLabel: realVol ? 'Bar-Delta Proxy (OHLCV, no tick/L2 tape)' : 'OHLCV Range Proxy (no tick/L2 volume)',
      times,
      cvd,
      deltas,
      imbalances: imbalances.slice(-30),
      absorptions: absorptions.slice(-25),
      vp: { bins, minP, maxP, poc, vah, val },
    };
  }

  // ── C12. Trend & Signal Suite (Supertrend, KAMA, HMA, EMA Ribbon) ───────────
  function computeTrendSuite(candles, cfg) {
    const c = cfg || {};
    const n = candles.length;
    const closes = candles.map(x => x.close);
    const atrLen = Math.max(2, Math.round(Number(c.stAtrLen) || 10));
    const mult = Number(c.stMult != null ? c.stMult : 3.0);
    const atr = calcAtr(candles, atrLen);

    const supertrend = new Array(n).fill(null);
    const dir = new Array(n).fill(1);
    const upper = new Array(n).fill(0);
    const lower = new Array(n).fill(0);
    const flips = [];
    const alerts = [];

    for (let i = 0; i < n; i++) {
      const b = candles[i];
      const hl2 = (b.high + b.low) / 2;
      const bU = hl2 + mult * atr[i];
      const bL = hl2 - mult * atr[i];
      if (i === 0) {
        upper[i] = bU; lower[i] = bL; dir[i] = 1; supertrend[i] = bL;
        continue;
      }
      upper[i] = (bU < upper[i - 1] || closes[i - 1] > upper[i - 1]) ? bU : upper[i - 1];
      lower[i] = (bL > lower[i - 1] || closes[i - 1] < lower[i - 1]) ? bL : lower[i - 1];
      const prevDir = dir[i - 1];
      if (prevDir === -1 && closes[i] > upper[i - 1]) dir[i] = 1;
      else if (prevDir === 1 && closes[i] < lower[i - 1]) dir[i] = -1;
      else dir[i] = prevDir;
      supertrend[i] = dir[i] === 1 ? lower[i] : upper[i];
      if (i >= atrLen && dir[i] !== prevDir) {
        const fDir = dir[i] === 1 ? 'bull' : 'bear';
        flips.push({ idx: i, time: b.time, dir: fDir, price: supertrend[i], confirmedIdx: i, confirmedTime: b.time });
        if (i >= n - 2) alerts.push({ eventType: 'supertrend_flip', dir: fDir, price: b.close, barTime: b.time });
      }
    }

    // KAMA
    const erLen = Math.max(2, Math.round(Number(c.kamaLen) || 10));
    const fastSC = 2 / (2 + 1);
    const slowSC = 2 / (30 + 1);
    const kama = new Array(n).fill(null);
    if (n > erLen) {
      kama[erLen] = closes[erLen];
      for (let i = erLen + 1; i < n; i++) {
        const change = Math.abs(closes[i] - closes[i - erLen]);
        let vol = 0;
        for (let k = i - erLen + 1; k <= i; k++) vol += Math.abs(closes[k] - closes[k - 1]);
        const er = vol > 0 ? change / vol : 0;
        const sc = Math.pow(er * (fastSC - slowSC) + slowSC, 2);
        kama[i] = kama[i - 1] + sc * (closes[i] - kama[i - 1]);
      }
    }

    // HMA = WMA(2*WMA(n/2) - WMA(n), sqrt(n))
    const hmaLen = Math.max(4, Math.round(Number(c.hmaLen) || 21));
    const wHalf = calcWma(closes, Math.max(2, Math.floor(hmaLen / 2)));
    const wFull = calcWma(closes, hmaLen);
    const diff = closes.map((_, i) => (wHalf[i] != null && wFull[i] != null) ? 2 * wHalf[i] - wFull[i] : null);
    const hma = calcWma(diff, Math.max(2, Math.round(Math.sqrt(hmaLen))));

    const ribbon = c.showEmaRibbon ? [8, 13, 21, 34, 55].map(l => ({ len: l, values: calcEma(closes, l) })) : [];

    return { supertrend, dir, flips: flips.slice(-40), kama, hma, ribbon, alerts };
  }

  // ── A2. FVG Screener ────────────────────────────────────────────────────────
  function computeScreener(symbolCandlesMap, cfg) {
    const c = cfg || {};
    const tfs = Array.isArray(c.timeframes) && c.timeframes.length ? c.timeframes : ['5m', '15m', '1h', '4h', '1d'];
    const nearAtr = Number(c.nearAtr != null ? c.nearAtr : 0.5);
    const rows = [];
    const alerts = [];

    Object.entries(symbolCandlesMap || {}).forEach(([sym, entry]) => {
      const baseCandles = Array.isArray(entry) ? entry : (entry && entry.candles) || [];
      if (baseCandles.length < 15) return;
      const lastPx = baseCandles[baseCandles.length - 1].close;
      const atr = calcAtr(baseCandles, 14);
      const tol = (atr[atr.length - 1] || 0) * nearAtr;
      const cells = {};

      tfs.forEach(tf => {
        const tfSrc = (entry && entry.htf && entry.htf[tf] && entry.htf[tf].length >= 3)
          ? entry.htf[tf]
          : resampleCandles(baseCandles, TF_SEC[tf] || 900);
        if (!tfSrc || tfSrc.length < 3) { cells[tf] = { status: 'NONE' }; return; }
        const res = _scanSingleTfFvg(tfSrc, tf.toUpperCase(), {
          minGapAtr: 0.2, fillRule: 'close', deleteFilled: true, enableIfvg: c.includeIfvg !== false, ifvgDeleteFilled: true,
        });
        let hit = null;
        for (let i = res.zones.length - 1; i >= 0; i--) {
          const z = res.zones[i];
          if (lastPx <= z.top && lastPx >= z.bottom) {
            hit = { status: 'IN', dir: z.dir, type: z.type, top: z.top, bottom: z.bottom };
            alerts.push({ eventType: 'screener_mtf_entry', sym, tf, dir: z.dir, zoneType: z.type, barTime: baseCandles[baseCandles.length - 1].time });
            break;
          }
          const dist = Math.min(Math.abs(lastPx - z.top), Math.abs(lastPx - z.bottom));
          if (!hit && dist <= tol) {
            hit = { status: 'NEAR', dir: z.dir, type: z.type, top: z.top, bottom: z.bottom };
          }
        }
        cells[tf] = hit || { status: 'CLEAR' };
      });
      rows.push({ sym, price: lastPx, cells });
    });
    return { tfs, rows, alerts };
  }

  // ── C13. Multi-Timeframe Confluence Dashboard ───────────────────────────────
  function computeMtfDashboard(candles, htfMap, cfg) {
    const c = cfg || {};
    const tfs = Array.isArray(c.timeframes) && c.timeframes.length ? c.timeframes : ['5m', '15m', '1h', '4h', '1d'];
    const baseSec = inferTfSec(candles);
    const rows = [];
    let bullCount = 0, bearCount = 0;

    tfs.forEach(tf => {
      const sec = TF_SEC[tf] || 900;
      const src = (htfMap && htfMap[tf] && htfMap[tf].length >= 15)
        ? htfMap[tf]
        : (sec === baseSec ? candles : resampleCandles(candles, sec));
      if (!src || src.length < 15) {
        rows.push({ tf: tf.toUpperCase(), trend: '—', structure: '—', rsi: null, bias: 'neutral' });
        return;
      }
      const closes = src.map(x => x.close);
      const e20 = calcEma(closes, Math.min(20, src.length));
      const e50 = calcEma(closes, Math.min(50, src.length));
      const lastC = closes[closes.length - 1];
      const trend = (e20.at(-1) != null && e50.at(-1) != null)
        ? (lastC > e20.at(-1) && e20.at(-1) >= e50.at(-1) ? 'BULL' : lastC < e20.at(-1) && e20.at(-1) <= e50.at(-1) ? 'BEAR' : 'MIX')
        : '—';
      const st = _runStructurePass(src, Math.min(3, Math.floor(src.length / 6)), 'dash', { breakRule: 'close', showTentative: false }, []);
      const struct = st.trend === 1 ? 'BULL' : st.trend === -1 ? 'BEAR' : '—';
      const rsiArr = calcRsi(closes, 14);
      const rsiVal = rsiArr.at(-1) != null ? +rsiArr.at(-1).toFixed(1) : null;
      const bias = (trend === 'BULL' && struct !== 'BEAR') ? 'bull' : (trend === 'BEAR' && struct !== 'BULL') ? 'bear' : 'neutral';
      if (bias === 'bull') bullCount++;
      else if (bias === 'bear') bearCount++;
      rows.push({ tf: tf.toUpperCase(), trend, structure: struct, rsi: rsiVal, bias });
    });

    const total = bullCount + bearCount;
    const overall = bullCount > bearCount ? 'BULLISH' : bearCount > bullCount ? 'BEARISH' : 'NEUTRAL';
    const score = total ? Math.round((Math.max(bullCount, bearCount) / tfs.length) * 100) : 50;
    return { rows, overall, score, bullCount, bearCount };
  }

  // ── Unified Orchestrator ────────────────────────────────────────────────────
  function evaluateAll(candles, state, opts) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const o = opts || {};
    const htfMap = o.htfMap || {};
    const st = state || { masterVisible: true, maxZones: 50, modules: {} };
    const mods = st.modules || {};
    const maxZones = Number(st.maxZones) || 50;
    const isOn = id => !!(st.masterVisible && mods[id] && mods[id].enabled);
    const out = {
      fvg: null, structure: null, liquidity: null, premDisc: null, sessions: null,
      imbGaps: null, displacement: null, oscillators: null, climax: null,
      orderFlow: null, trend: null, mtfDash: null,
      alerts: [],
      meta: { barCount: candles ? candles.length : 0, hasRealVolume: hasRealVolume(candles), computedMs: 0 },
    };
    if (!Array.isArray(candles) || candles.length < 5) return out;

    if (isOn('nsFvg')) {
      out.fvg = computeFvg(candles, mods.nsFvg.inputs, htfMap, maxZones);
      out.alerts.push(...out.fvg.alerts);
    }
    if (isOn('nsStructure')) {
      out.structure = computeStructureAndBlocks(candles, mods.nsStructure.inputs, maxZones);
      out.alerts.push(...out.structure.alerts);
    }
    if (isOn('nsLiquidity')) {
      out.liquidity = computeLiquidityPools(candles, mods.nsLiquidity.inputs, htfMap, maxZones);
      out.alerts.push(...out.liquidity.alerts);
    }
    if (isOn('smcPremDisc')) out.premDisc = computePremiumDiscount(candles, mods.smcPremDisc.inputs);
    if (isOn('smcSessions')) out.sessions = computeSessionsKillzones(candles, mods.smcSessions.inputs);
    if (isOn('smcImbGaps')) out.imbGaps = computeImbalancesAndGaps(candles, mods.smcImbGaps.inputs);
    if (isOn('smcDisplacement')) out.displacement = computeDisplacement(candles, mods.smcDisplacement.inputs);
    if (isOn('proOscillators')) out.oscillators = computeOscillators(candles, mods.proOscillators.inputs);
    if (isOn('proVolClimax')) {
      out.climax = computeVolumeClimax(candles, mods.proVolClimax.inputs);
      out.alerts.push(...out.climax.alerts);
    }
    if (isOn('proOrderFlow')) out.orderFlow = computeOrderFlow(candles, mods.proOrderFlow.inputs);
    if (isOn('proTrendSuite')) {
      out.trend = computeTrendSuite(candles, mods.proTrendSuite.inputs);
      out.alerts.push(...out.trend.alerts);
    }
    if (isOn('proMtfDash')) out.mtfDash = computeMtfDashboard(candles, htfMap, mods.proMtfDash.inputs);

    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    out.meta.computedMs = Math.round((t1 - t0) * 100) / 100;
    return out;
  }

  return {
    TF_SEC,
    hasRealVolume,
    resampleCandles,
    calcSma,
    calcWma,
    calcEma,
    calcRsi,
    calcAtr,
    detectPivots,
    computeFvg,
    computeStructureAndBlocks,
    computeLiquidityPools,
    computePremiumDiscount,
    computeSessionsKillzones,
    computeImbalancesAndGaps,
    computeDisplacement,
    computeOscillators,
    computeVolumeClimax,
    computeOrderFlow,
    computeTrendSuite,
    computeScreener,
    computeMtfDashboard,
    evaluateAll,
  };
});
