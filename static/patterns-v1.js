/* PROTrader Interactive Pattern Tracker — v1 (TradingView-grade benchmark)
   Auto-detects candlestick & chart patterns, pinpoints exact candles, draws
   pattern geometry (necklines, trendlines, zones, labels) + projected target,
   stop/invalidation, and live R:R directly on Lightweight Charts in 4K bitmap
   space using CHART_THEME tokens only. Every drawing is selectable, draggable,
   adjustable, editable, lockable, hideable/showable, and deletable. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PATTERNS_V1 = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'protrader.patterns.v1';

  // ── Pure Math & Swing Pivot Helpers ────────────────────────────────────────

  function calcAtrArray(candles, period) {
    const p = period || 14;
    const out = new Array(candles.length).fill(0);
    if (!candles.length) return out;
    let sum = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const prevClose = i > 0 ? candles[i - 1].close : c.open;
      const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
      if (i < p) {
        sum += tr;
        out[i] = sum / (i + 1);
      } else {
        out[i] = (out[i - 1] * (p - 1) + tr) / p;
      }
    }
    return out;
  }

  function findSwings(candles, left, right) {
    const l = left || 3, r = right || 3;
    const highs = [], lows = [];
    for (let i = l; i < candles.length - r; i++) {
      let isH = true, isL = true;
      const h = candles[i].high, lo = candles[i].low;
      for (let k = i - l; k <= i + r; k++) {
        if (k === i) continue;
        // Standard pivot tie-break (matches TradingView ta.pivothigh / ta.pivotlow):
        // allow equal plateau on the left so 2-bar flat tops/bottoms still register once.
        if (k < i ? candles[k].high > h : candles[k].high >= h) isH = false;
        if (k < i ? candles[k].low < lo : candles[k].low <= lo) isL = false;
        if (!isH && !isL) break;
      }
      if (isH) highs.push({ idx: i, time: candles[i].time, price: h });
      if (isL) lows.push({ idx: i, time: candles[i].time, price: lo });
    }
    return { highs, lows };
  }

  function lineY(x1, y1, x2, y2, x) {
    if (x2 === x1) return y2;
    return y1 + ((y2 - y1) * (x - x1)) / (x2 - x1);
  }

  function computeRR(dir, entry, target, stop) {
    if (![entry, target, stop].every(Number.isFinite)) return null;
    const risk = Math.abs(entry - stop);
    const reward = dir === 'bull' ? (target - entry) : (dir === 'bear' ? (entry - target) : Math.abs(target - entry));
    if (risk <= 1e-9 || reward <= 0) return null;
    return Math.round((reward / risk) * 100) / 100;
  }

  function barStepSec(candles) {
    if (candles.length < 2) return 900;
    const d = candles[candles.length - 1].time - candles[candles.length - 2].time;
    return d > 0 ? d : 900;
  }

  // ── Lifecycle Evaluator (Forming -> Awaiting -> Reached | Invalidated) ────

  function evaluateLifecycle(pat, candles) {
    if (!candles || !candles.length) return pat;
    const n = candles.length;
    const endIdx = Math.max(0, Math.min(n - 1, pat.endIdx != null ? pat.endIdx : n - 1));
    const dir = pat.dir;
    const entry = pat.entry;
    const target = pat.target;
    const stop = pat.stop;

    // Neutral patterns (e.g. Doji) stay awaiting until broken either side
    if (dir !== 'bull' && dir !== 'bear') {
      pat.status = 'awaiting';
      pat.confirmedIdx = endIdx;
      pat.confirmedTime = candles[endIdx].time;
      pat.resolvedIdx = null;
      pat.resolvedTime = null;
      pat.rr = computeRR(dir, entry, target, stop);
      return pat;
    }

    let confirmedIdx = pat.category === 'candlestick' ? endIdx : null;
    if (confirmedIdx == null) {
      // Structural chart patterns confirm when a bar closes beyond breakout/neckline level
      const brk = Number.isFinite(pat.breakoutPrice) ? pat.breakoutPrice : entry;
      for (let i = endIdx; i < n; i++) {
        const c = candles[i];
        if ((dir === 'bull' && c.close >= brk) || (dir === 'bear' && c.close <= brk)) {
          confirmedIdx = i;
          break;
        }
      }
    }

    if (confirmedIdx == null) {
      // Still forming — check if invalidated before breakout
      for (let i = endIdx + 1; i < n; i++) {
        const c = candles[i];
        if ((dir === 'bull' && Number.isFinite(stop) && c.low <= stop) ||
            (dir === 'bear' && Number.isFinite(stop) && c.high >= stop)) {
          pat.status = 'invalidated';
          pat.resolvedIdx = i;
          pat.resolvedTime = c.time;
          pat.rr = computeRR(dir, entry, target, stop);
          return pat;
        }
      }
      pat.status = 'forming';
      pat.confirmedIdx = null;
      pat.confirmedTime = null;
      pat.resolvedIdx = null;
      pat.resolvedTime = null;
      pat.rr = computeRR(dir, entry, target, stop);
      return pat;
    }

    pat.confirmedIdx = confirmedIdx;
    pat.confirmedTime = candles[confirmedIdx].time;
    pat.status = 'awaiting';
    pat.resolvedIdx = null;
    pat.resolvedTime = null;

    for (let i = confirmedIdx + 1; i < n; i++) {
      const c = candles[i];
      const hitTarget = Number.isFinite(target) && ((dir === 'bull' && c.high >= target) || (dir === 'bear' && c.low <= target));
      const hitStop = Number.isFinite(stop) && ((dir === 'bull' && c.low <= stop) || (dir === 'bear' && c.high >= stop));
      if (hitStop && !hitTarget) {
        pat.status = 'invalidated';
        pat.resolvedIdx = i;
        pat.resolvedTime = c.time;
        break;
      }
      if (hitTarget) {
        pat.status = 'reached';
        pat.resolvedIdx = i;
        pat.resolvedTime = c.time;
        break;
      }
    }

    pat.rr = computeRR(dir, entry, target, stop);
    return pat;
  }

  // ── Structural Chart Pattern Detectors ─────────────────────────────────────

  function detectDoubleTopBottom(candles, swings, atr, minStartIdx) {
    const found = [];
    const n = candles.length;

    // Double Top
    const hs = swings.highs.filter(s => s.idx >= minStartIdx);
    for (let a = 0; a < hs.length - 1; a++) {
      const p1 = hs[a];
      for (let b = a + 1; b < hs.length; b++) {
        const p2 = hs[b];
        const sep = p2.idx - p1.idx;
        if (sep < 4 || sep > 48) continue;
        const localAtr = atr[p2.idx] || (p2.price * 0.002);
        if (Math.abs(p1.price - p2.price) > Math.max(localAtr * 0.65, p1.price * 0.0045)) continue;
        // Find lowest valley between p1 and p2 (the neckline)
        let valleyIdx = p1.idx + 1, valleyLow = Infinity;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          if (candles[k].low < valleyLow) { valleyLow = candles[k].low; valleyIdx = k; }
        }
        const topPrice = Math.max(p1.price, p2.price);
        const height = topPrice - valleyLow;
        if (height < localAtr * 1.1) continue;
        // Ensure no candle between p1 and p2 spiked far above topPrice
        let pierced = false;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          if (candles[k].high > topPrice + localAtr * 0.35) { pierced = true; break; }
        }
        if (pierced) continue;
        const neck = valleyLow;
        const stop = topPrice + localAtr * 0.35;
        const target = neck - height;
        const symScore = 1 - Math.abs(p1.price - p2.price) / Math.max(height, 1e-6);
        const conf = Math.min(93, Math.max(66, Math.round(68 + symScore * 22)));
        const endIdx = Math.min(n - 1, p2.idx + 2);
        const pts = [
          { role: 'P1', idx: p1.idx, time: p1.time, price: p1.price },
          { role: 'Neck', idx: valleyIdx, time: candles[valleyIdx].time, price: neck },
          { role: 'P2', idx: p2.idx, time: p2.time, price: p2.price },
          { role: 'Brk', idx: endIdx, time: candles[endIdx].time, price: neck },
        ];
        found.push({
          id: `dtop:${p1.time}:${p2.time}`,
          type: 'dtop',
          category: 'chart',
          name: 'Double Top',
          shortTag: 'DT',
          dir: 'bear',
          conf,
          startIdx: p1.idx,
          endIdx,
          tStart: p1.time,
          tEnd: candles[endIdx].time,
          candleIndices: [p1.idx, valleyIdx, p2.idx],
          points: pts,
          polyline: [0, 1, 2, 3],
          neckline: [{ time: p1.time, price: neck }, { time: candles[endIdx].time, price: neck }],
          fillPoly: [0, 1, 2, 3],
          entry: neck,
          breakoutPrice: neck,
          target,
          stop,
          desc: 'Two matched swing highs separated by a valley neckline; close below neckline projects pattern height downward.',
        });
      }
    }

    // Double Bottom
    const ls = swings.lows.filter(s => s.idx >= minStartIdx);
    for (let a = 0; a < ls.length - 1; a++) {
      const p1 = ls[a];
      for (let b = a + 1; b < ls.length; b++) {
        const p2 = ls[b];
        const sep = p2.idx - p1.idx;
        if (sep < 4 || sep > 48) continue;
        const localAtr = atr[p2.idx] || (p2.price * 0.002);
        if (Math.abs(p1.price - p2.price) > Math.max(localAtr * 0.65, p1.price * 0.0045)) continue;
        let peakIdx = p1.idx + 1, peakHigh = -Infinity;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          if (candles[k].high > peakHigh) { peakHigh = candles[k].high; peakIdx = k; }
        }
        const botPrice = Math.min(p1.price, p2.price);
        const height = peakHigh - botPrice;
        if (height < localAtr * 1.1) continue;
        let pierced = false;
        for (let k = p1.idx + 1; k < p2.idx; k++) {
          if (candles[k].low < botPrice - localAtr * 0.35) { pierced = true; break; }
        }
        if (pierced) continue;
        const neck = peakHigh;
        const stop = botPrice - localAtr * 0.35;
        const target = neck + height;
        const symScore = 1 - Math.abs(p1.price - p2.price) / Math.max(height, 1e-6);
        const conf = Math.min(93, Math.max(66, Math.round(68 + symScore * 22)));
        const endIdx = Math.min(n - 1, p2.idx + 2);
        const pts = [
          { role: 'B1', idx: p1.idx, time: p1.time, price: p1.price },
          { role: 'Neck', idx: peakIdx, time: candles[peakIdx].time, price: neck },
          { role: 'B2', idx: p2.idx, time: p2.time, price: p2.price },
          { role: 'Brk', idx: endIdx, time: candles[endIdx].time, price: neck },
        ];
        found.push({
          id: `dbot:${p1.time}:${p2.time}`,
          type: 'dbot',
          category: 'chart',
          name: 'Double Bottom',
          shortTag: 'DB',
          dir: 'bull',
          conf,
          startIdx: p1.idx,
          endIdx,
          tStart: p1.time,
          tEnd: candles[endIdx].time,
          candleIndices: [p1.idx, peakIdx, p2.idx],
          points: pts,
          polyline: [0, 1, 2, 3],
          neckline: [{ time: p1.time, price: neck }, { time: candles[endIdx].time, price: neck }],
          fillPoly: [0, 1, 2, 3],
          entry: neck,
          breakoutPrice: neck,
          target,
          stop,
          desc: 'Two matched swing lows separated by a peak neckline; close above neckline projects pattern height upward.',
        });
      }
    }
    return found;
  }

  function detectHeadAndShoulders(candles, swings, atr, minStartIdx) {
    const found = [];
    const n = candles.length;

    // Bearish Head & Shoulders
    const hs = swings.highs.filter(s => s.idx >= minStartIdx);
    for (let i = 0; i < hs.length - 2; i++) {
      const ls = hs[i], hd = hs[i + 1], rs = hs[i + 2];
      if (rs.idx - ls.idx > 75 || hd.idx - ls.idx < 3 || rs.idx - hd.idx < 3) continue;
      const localAtr = atr[rs.idx] || (hd.price * 0.002);
      if (hd.price <= ls.price + localAtr * 0.35 || hd.price <= rs.price + localAtr * 0.35) continue;
      // Neckline troughs
      let n1Idx = ls.idx + 1, n1Low = Infinity;
      for (let k = ls.idx + 1; k < hd.idx; k++) if (candles[k].low < n1Low) { n1Low = candles[k].low; n1Idx = k; }
      let n2Idx = hd.idx + 1, n2Low = Infinity;
      for (let k = hd.idx + 1; k < rs.idx; k++) if (candles[k].low < n2Low) { n2Low = candles[k].low; n2Idx = k; }
      const neckAtHead = lineY(n1Idx, n1Low, n2Idx, n2Low, hd.idx);
      const height = hd.price - neckAtHead;
      if (height < localAtr * 1.4) continue;
      if (Math.abs(ls.price - rs.price) > height * 0.48) continue;
      const endIdx = Math.min(n - 1, rs.idx + 2);
      const neckAtEnd = lineY(n1Idx, n1Low, n2Idx, n2Low, endIdx);
      const stop = rs.price + localAtr * 0.35;
      const target = neckAtEnd - height;
      const sym = 1 - Math.abs(ls.price - rs.price) / Math.max(height, 1e-6);
      const conf = Math.min(92, Math.max(66, Math.round(66 + sym * 24)));
      const pts = [
        { role: 'LS', idx: ls.idx, time: ls.time, price: ls.price },
        { role: 'N1', idx: n1Idx, time: candles[n1Idx].time, price: n1Low },
        { role: 'Head', idx: hd.idx, time: hd.time, price: hd.price },
        { role: 'N2', idx: n2Idx, time: candles[n2Idx].time, price: n2Low },
        { role: 'RS', idx: rs.idx, time: rs.time, price: rs.price },
        { role: 'Brk', idx: endIdx, time: candles[endIdx].time, price: neckAtEnd },
      ];
      found.push({
        id: `hs:${ls.time}:${rs.time}`,
        type: 'hs',
        category: 'chart',
        name: 'Head & Shoulders',
        shortTag: 'H&S',
        dir: 'bear',
        conf,
        startIdx: ls.idx,
        endIdx,
        tStart: ls.time,
        tEnd: candles[endIdx].time,
        candleIndices: [ls.idx, n1Idx, hd.idx, n2Idx, rs.idx],
        points: pts,
        polyline: [0, 1, 2, 3, 4, 5],
        neckline: [{ time: candles[n1Idx].time, price: n1Low }, { time: candles[endIdx].time, price: neckAtEnd }],
        fillPoly: [0, 1, 2, 3, 4, 5],
        entry: neckAtEnd,
        breakoutPrice: neckAtEnd,
        target,
        stop,
        desc: 'Left shoulder, higher head, and right shoulder above a neckline; measured move equals head-to-neckline height.',
      });
    }

    // Bullish Inverse Head & Shoulders
    const lsArr = swings.lows.filter(s => s.idx >= minStartIdx);
    for (let i = 0; i < lsArr.length - 2; i++) {
      const ls = lsArr[i], hd = lsArr[i + 1], rs = lsArr[i + 2];
      if (rs.idx - ls.idx > 75 || hd.idx - ls.idx < 3 || rs.idx - hd.idx < 3) continue;
      const localAtr = atr[rs.idx] || (hd.price * 0.002);
      if (hd.price >= ls.price - localAtr * 0.35 || hd.price >= rs.price - localAtr * 0.35) continue;
      let n1Idx = ls.idx + 1, n1High = -Infinity;
      for (let k = ls.idx + 1; k < hd.idx; k++) if (candles[k].high > n1High) { n1High = candles[k].high; n1Idx = k; }
      let n2Idx = hd.idx + 1, n2High = -Infinity;
      for (let k = hd.idx + 1; k < rs.idx; k++) if (candles[k].high > n2High) { n2High = candles[k].high; n2Idx = k; }
      const neckAtHead = lineY(n1Idx, n1High, n2Idx, n2High, hd.idx);
      const height = neckAtHead - hd.price;
      if (height < localAtr * 1.4) continue;
      if (Math.abs(ls.price - rs.price) > height * 0.48) continue;
      const endIdx = Math.min(n - 1, rs.idx + 2);
      const neckAtEnd = lineY(n1Idx, n1High, n2Idx, n2High, endIdx);
      const stop = rs.price - localAtr * 0.35;
      const target = neckAtEnd + height;
      const sym = 1 - Math.abs(ls.price - rs.price) / Math.max(height, 1e-6);
      const conf = Math.min(92, Math.max(66, Math.round(66 + sym * 24)));
      const pts = [
        { role: 'LS', idx: ls.idx, time: ls.time, price: ls.price },
        { role: 'N1', idx: n1Idx, time: candles[n1Idx].time, price: n1High },
        { role: 'Head', idx: hd.idx, time: hd.time, price: hd.price },
        { role: 'N2', idx: n2Idx, time: candles[n2Idx].time, price: n2High },
        { role: 'RS', idx: rs.idx, time: rs.time, price: rs.price },
        { role: 'Brk', idx: endIdx, time: candles[endIdx].time, price: neckAtEnd },
      ];
      found.push({
        id: `ihs:${ls.time}:${rs.time}`,
        type: 'ihs',
        category: 'chart',
        name: 'Inv. Head & Shoulders',
        shortTag: 'IH&S',
        dir: 'bull',
        conf,
        startIdx: ls.idx,
        endIdx,
        tStart: ls.time,
        tEnd: candles[endIdx].time,
        candleIndices: [ls.idx, n1Idx, hd.idx, n2Idx, rs.idx],
        points: pts,
        polyline: [0, 1, 2, 3, 4, 5],
        neckline: [{ time: candles[n1Idx].time, price: n1High }, { time: candles[endIdx].time, price: neckAtEnd }],
        fillPoly: [0, 1, 2, 3, 4, 5],
        entry: neckAtEnd,
        breakoutPrice: neckAtEnd,
        target,
        stop,
        desc: 'Bullish reversal with a lower head between two shoulders; close above neckline projects height upward.',
      });
    }
    return found;
  }

  function detectTrianglesAndWedges(candles, swings, atr, minStartIdx) {
    const found = [];
    const hs = swings.highs.filter(s => s.idx >= minStartIdx);
    const ls = swings.lows.filter(s => s.idx >= minStartIdx);
    if (hs.length < 2 || ls.length < 2) return found;

    // Evaluate latest coherent swing pair window
    const pairs = [];
    for (let i = Math.max(0, hs.length - 4); i < hs.length - 1; i++) {
      for (let j = Math.max(0, ls.length - 4); j < ls.length - 1; j++) {
        pairs.push([hs[i], hs[hs.length - 1], ls[j], ls[ls.length - 1]]);
      }
    }

    for (const [h1, h2, l1, l2] of pairs) {
      if (h2.idx - h1.idx < 4 || l2.idx - l1.idx < 4) continue;
      const startIdx = Math.min(h1.idx, l1.idx);
      const endIdx = Math.max(h2.idx, l2.idx);
      const span = endIdx - startIdx;
      if (span < 8 || span > 55) continue;

      const uStart = lineY(h1.idx, h1.price, h2.idx, h2.price, startIdx);
      const uEnd = lineY(h1.idx, h1.price, h2.idx, h2.price, endIdx);
      const bStart = lineY(l1.idx, l1.price, l2.idx, l2.price, startIdx);
      const bEnd = lineY(l1.idx, l1.price, l2.idx, l2.price, endIdx);
      const wStart = uStart - bStart;
      const wEnd = uEnd - bEnd;
      const localAtr = atr[endIdx] || (uEnd * 0.002);
      if (wStart < localAtr * 1.4 || wEnd <= 0 || wEnd >= wStart * 0.80) continue;

      const uDelta = uEnd - uStart;
      const bDelta = bEnd - bStart;
      const flatTol = Math.max(wStart * 0.14, localAtr * 0.35);

      let type = null, name = null, shortTag = null, dir = null, desc = '';
      if (Math.abs(uDelta) <= flatTol && bDelta > flatTol) {
        type = 'atri'; name = 'Ascending Triangle'; shortTag = 'ATRI'; dir = 'bull';
        desc = 'Flat horizontal resistance with rising swing lows squeezing into a bullish breakout zone.';
      } else if (Math.abs(bDelta) <= flatTol && uDelta < -flatTol) {
        type = 'dtri'; name = 'Descending Triangle'; shortTag = 'DTRI'; dir = 'bear';
        desc = 'Flat horizontal support with lower swing highs compressing into a bearish breakdown zone.';
      } else if (uDelta > flatTol * 0.5 && bDelta > uDelta * 1.15) {
        type = 'rwedge'; name = 'Rising Wedge'; shortTag = 'RW'; dir = 'bear';
        desc = 'Converging upward trendlines losing upside momentum; typically resolves downward toward wedge base.';
      } else if (bDelta < -flatTol * 0.5 && uDelta < bDelta * 1.15) {
        type = 'fwedge'; name = 'Falling Wedge'; shortTag = 'FW'; dir = 'bull';
        desc = 'Converging downward trendlines losing selling momentum; typically breaks upward toward wedge base.';
      } else if (uDelta < -flatTol * 0.5 && bDelta > flatTol * 0.5) {
        // Symmetrical triangle — bias follows latest close relative to midpoint
        const lastC = candles[candles.length - 1].close;
        const mid = (uEnd + bEnd) / 2;
        type = 'stri'; name = 'Symmetrical Triangle'; shortTag = 'TRI'; dir = lastC >= mid ? 'bull' : 'bear';
        desc = 'Converging lower highs and higher lows building breakout energy equal to the triangle base height.';
      }
      if (!type) continue;

      const entry = dir === 'bull' ? uEnd : bEnd;
      const stop = dir === 'bull' ? (bEnd - localAtr * 0.25) : (uEnd + localAtr * 0.25);
      const target = dir === 'bull' ? (entry + wStart * 0.85) : (entry - wStart * 0.85);
      const compression = 1 - wEnd / wStart;
      const conf = Math.min(89, Math.max(64, Math.round(64 + compression * 35)));

      const pts = [
        { role: 'U1', idx: startIdx, time: candles[startIdx].time, price: uStart },
        { role: 'U2', idx: endIdx, time: candles[endIdx].time, price: uEnd },
        { role: 'L2', idx: endIdx, time: candles[endIdx].time, price: bEnd },
        { role: 'L1', idx: startIdx, time: candles[startIdx].time, price: bStart },
      ];
      found.push({
        id: `${type}:${candles[startIdx].time}:${candles[endIdx].time}`,
        type,
        category: 'chart',
        name,
        shortTag,
        dir,
        conf,
        startIdx,
        endIdx,
        tStart: candles[startIdx].time,
        tEnd: candles[endIdx].time,
        candleIndices: [h1.idx, h2.idx, l1.idx, l2.idx],
        points: pts,
        segments: [[0, 1], [3, 2]],
        fillPoly: [0, 1, 2, 3],
        entry,
        breakoutPrice: entry,
        target,
        stop,
        desc,
      });
    }
    return found;
  }

  function detectFlags(candles, atr, minStartIdx) {
    const found = [];
    const n = candles.length;
    const startScan = Math.max(12, minStartIdx);
    for (let endIdx = startScan + 9; endIdx < n; endIdx++) {
      const flagLen = 5;
      const poleLen = 6;
      const flagStart = endIdx - flagLen;
      const poleStart = flagStart - poleLen;
      if (poleStart < 0) continue;
      const localAtr = atr[endIdx] || (candles[endIdx].close * 0.002);
      const poleMove = candles[flagStart].close - candles[poleStart].open;
      if (Math.abs(poleMove) < localAtr * 2.4) continue;

      const flagSlice = candles.slice(flagStart, endIdx + 1);
      const fHigh = Math.max(...flagSlice.map(x => x.high));
      const fLow = Math.min(...flagSlice.map(x => x.low));
      const fRange = fHigh - fLow;
      if (fRange > Math.abs(poleMove) * 0.58 || fRange < localAtr * 0.4) continue;

      if (poleMove > 0 && candles[endIdx].close <= candles[flagStart].high) {
        const entry = fHigh;
        const stop = fLow - localAtr * 0.25;
        const target = entry + Math.abs(poleMove);
        const conf = Math.min(88, Math.round(66 + Math.min(20, (Math.abs(poleMove) / localAtr) * 4)));
        const pts = [
          { role: 'Pole0', idx: poleStart, time: candles[poleStart].time, price: candles[poleStart].low },
          { role: 'Pole1', idx: flagStart, time: candles[flagStart].time, price: fHigh },
          { role: 'FHi', idx: endIdx, time: candles[endIdx].time, price: fHigh },
          { role: 'FLo', idx: endIdx, time: candles[endIdx].time, price: fLow },
          { role: 'F0', idx: flagStart, time: candles[flagStart].time, price: fLow },
        ];
        found.push({
          id: `bflag:${candles[poleStart].time}:${candles[endIdx].time}`,
          type: 'bflag',
          category: 'chart',
          name: 'Bull Flag',
          shortTag: 'BF',
          dir: 'bull',
          conf,
          startIdx: poleStart,
          endIdx,
          tStart: candles[poleStart].time,
          tEnd: candles[endIdx].time,
          candleIndices: Array.from({ length: flagLen + 1 }, (_, k) => flagStart + k),
          points: pts,
          segments: [[0, 1], [1, 2], [4, 3]],
          fillPoly: [1, 2, 3, 4],
          entry,
          breakoutPrice: entry,
          target,
          stop,
          desc: 'Strong bullish impulse flagpole followed by tight consolidation; breakout projects flagpole height upward.',
        });
      } else if (poleMove < 0 && candles[endIdx].close >= candles[flagStart].low) {
        const entry = fLow;
        const stop = fHigh + localAtr * 0.25;
        const target = entry - Math.abs(poleMove);
        const conf = Math.min(88, Math.round(66 + Math.min(20, (Math.abs(poleMove) / localAtr) * 4)));
        const pts = [
          { role: 'Pole0', idx: poleStart, time: candles[poleStart].time, price: candles[poleStart].high },
          { role: 'Pole1', idx: flagStart, time: candles[flagStart].time, price: fLow },
          { role: 'FLo', idx: endIdx, time: candles[endIdx].time, price: fLow },
          { role: 'FHi', idx: endIdx, time: candles[endIdx].time, price: fHigh },
          { role: 'F0', idx: flagStart, time: candles[flagStart].time, price: fHigh },
        ];
        found.push({
          id: `bearflag:${candles[poleStart].time}:${candles[endIdx].time}`,
          type: 'bearflag',
          category: 'chart',
          name: 'Bear Flag',
          shortTag: 'SF',
          dir: 'bear',
          conf,
          startIdx: poleStart,
          endIdx,
          tStart: candles[poleStart].time,
          tEnd: candles[endIdx].time,
          candleIndices: Array.from({ length: flagLen + 1 }, (_, k) => flagStart + k),
          points: pts,
          segments: [[0, 1], [1, 2], [4, 3]],
          fillPoly: [1, 2, 3, 4],
          entry,
          breakoutPrice: entry,
          target,
          stop,
          desc: 'Sharp bearish impulse flagpole followed by compact pause; breakdown projects flagpole height downward.',
        });
      }
    }
    return found;
  }

  // ── Candlestick Pattern Detectors (Pinpointing Exact 1-3 Candles!) ─────────

  function detectCandlestickPatterns(candles, atr, minStartIdx) {
    const found = [];
    const n = candles.length;
    const start = Math.max(2, minStartIdx);

    const makeBox = (id, type, name, shortTag, dir, conf, idxList, desc) => {
      const i0 = idxList[0], i1 = idxList[idxList.length - 1];
      let hi = -Infinity, lo = Infinity;
      for (const idx of idxList) {
        if (candles[idx].high > hi) hi = candles[idx].high;
        if (candles[idx].low < lo) lo = candles[idx].low;
      }
      const localAtr = atr[i1] || ((hi - lo) || candles[i1].close * 0.002);
      const entry = candles[i1].close;
      const stop = dir === 'bull' ? (lo - localAtr * 0.25) : (dir === 'bear' ? (hi + localAtr * 0.25) : lo);
      const risk = Math.max(Math.abs(entry - stop), localAtr * 0.5);
      const target = dir === 'bull' ? (entry + risk * 2.0) : (dir === 'bear' ? (entry - risk * 2.0) : hi);
      return {
        id: `${type}:${candles[i0].time}:${candles[i1].time}`,
        type,
        category: 'candlestick',
        name,
        shortTag,
        dir,
        conf,
        startIdx: i0,
        endIdx: i1,
        tStart: candles[i0].time,
        tEnd: candles[i1].time,
        candleIndices: idxList.slice(),
        points: [
          { role: 'BoxTL', idx: i0, time: candles[i0].time, price: hi },
          { role: 'BoxBR', idx: i1, time: candles[i1].time, price: lo },
        ],
        candleBox: { startTime: candles[i0].time, endTime: candles[i1].time, high: hi, low: lo },
        entry,
        breakoutPrice: entry,
        target,
        stop,
        desc,
      };
    };

    for (let i = start; i < n; i++) {
      const c = candles[i], p = candles[i - 1], pp = candles[i - 2];
      const body = Math.abs(c.close - c.open);
      const range = c.high - c.low;
      const pBody = Math.abs(p.close - p.open);
      const localAtr = atr[i] || range || 1e-6;

      // Bullish Engulfing (2 exact candles)
      if (c.close > c.open && p.close < p.open && c.close > p.open && c.open <= p.close && body >= localAtr * 0.45) {
        const ratio = pBody > 0 ? body / pBody : 1.2;
        const conf = Math.min(94, 62 + Math.round(Math.min(1.6, ratio) * 18));
        found.push(makeBox('be', 'bull_engulf', 'Bullish Engulfing', 'BE', 'bull', conf, [i - 1, i],
          '2-candle reversal: bullish bar fully engulfs the prior bearish body, signaling buyer takeover.'));
      }
      // Bearish Engulfing (2 exact candles)
      else if (c.close < c.open && p.close > p.open && c.close < p.open && c.open >= p.close && body >= localAtr * 0.45) {
        const ratio = pBody > 0 ? body / pBody : 1.2;
        const conf = Math.min(94, 62 + Math.round(Math.min(1.6, ratio) * 18));
        found.push(makeBox('se', 'bear_engulf', 'Bearish Engulfing', 'SE', 'bear', conf, [i - 1, i],
          '2-candle reversal: bearish bar completely engulfs the prior bullish body, signaling seller control.'));
      }

      // Morning Star (3 exact candles)
      const ppBody = Math.abs(pp.close - pp.open);
      if (pp.close < pp.open && ppBody >= localAtr * 0.45 && pBody <= ppBody * 0.4 &&
          c.close > c.open && c.close >= (pp.open + pp.close) / 2) {
        found.push(makeBox('ms', 'morning_star', 'Morning Star', 'MS', 'bull', 86, [i - 2, i - 1, i],
          '3-candle bullish reversal: strong selloff, small indecision star, and strong bullish recovery bar.'));
      }
      // Evening Star (3 exact candles)
      else if (pp.close > pp.open && ppBody >= localAtr * 0.45 && pBody <= ppBody * 0.4 &&
          c.close < c.open && c.close <= (pp.open + pp.close) / 2) {
        found.push(makeBox('es', 'evening_star', 'Evening Star', 'ES', 'bear', 86, [i - 2, i - 1, i],
          '3-candle bearish reversal: strong rally, small hesitation star, and decisive bearish follow-through.'));
      }

      // Hammer (1 exact candle, lower wick > 2.2x body, tiny upper wick)
      const loWick = Math.min(c.open, c.close) - c.low;
      const hiWick = c.high - Math.max(c.open, c.close);
      if (range >= localAtr * 0.6 && body > 0 && loWick >= body * 2.2 && hiWick <= body * 0.5) {
        const conf = Math.min(90, 62 + Math.round(Math.min(3, loWick / body - 2) * 12));
        found.push(makeBox('hm', 'hammer', 'Hammer', 'HM', 'bull', conf, [i],
          '1-candle bullish rejection: long lower shadow shows sellers rejected and buyers reclaiming the close.'));
      }
      // Shooting Star (1 exact candle, upper wick > 2.2x body, tiny lower wick)
      else if (range >= localAtr * 0.6 && body > 0 && hiWick >= body * 2.2 && loWick <= body * 0.5) {
        const conf = Math.min(90, 62 + Math.round(Math.min(3, hiWick / body - 2) * 12));
        found.push(makeBox('ss', 'shooting_star', 'Shooting Star', 'SS', 'bear', conf, [i],
          '1-candle bearish rejection: long upper wick shows upside exhaustion and sellers driving the close low.'));
      }
      // Doji (1 exact candle)
      else if (range >= localAtr * 0.55 && body / range < 0.09) {
        const conf = Math.round(64 + (1 - body / range) * 20);
        found.push(makeBox('dj', 'doji', 'Doji', 'DJ', 'neut', conf, [i],
          '1-candle equilibrium where open and close nearly match; watch the next close for directional break.'));
      }
    }
    return found;
  }

  // ── Master Detector + Overlap Pruning (TradingView Precedence Rules) ───────

  function detectAllPatterns(candles, opts) {
    if (!Array.isArray(candles) || candles.length < 20) return [];
    const n = candles.length;
    const lookback = Math.min(n - 1, (opts && opts.lookback) || 90);
    const minStartIdx = Math.max(0, n - lookback);
    const atr = calcAtrArray(candles, 14);
    const swings = findSwings(candles, 3, 3);
    const swingsFine = swings.highs.length >= 3 && swings.lows.length >= 3 ? swings : findSwings(candles, 2, 2);

    const raw = [
      ...detectDoubleTopBottom(candles, swingsFine, atr, minStartIdx),
      ...detectHeadAndShoulders(candles, swingsFine, atr, minStartIdx),
      ...detectTrianglesAndWedges(candles, swingsFine, atr, minStartIdx),
      ...detectFlags(candles, atr, Math.max(minStartIdx, n - 45)),
      ...detectCandlestickPatterns(candles, atr, Math.max(minStartIdx, n - 25)),
    ];

    raw.forEach(p => evaluateLifecycle(p, candles));

    // Precedence score: Awaiting > Forming > Reached > Invalidated; chart structures slightly prioritized over 1-bar Dojis
    const stRank = { awaiting: 4, forming: 3, reached: 2, invalidated: 1 };
    raw.sort((a, b) => {
      const sr = (stRank[b.status] || 0) - (stRank[a.status] || 0);
      if (sr !== 0) return sr;
      const cat = (b.category === 'chart' ? 1 : 0) - (a.category === 'chart' ? 1 : 0);
      if (cat !== 0 && Math.abs(b.conf - a.conf) < 10) return cat;
      if (b.endIdx !== a.endIdx) return b.endIdx - a.endIdx;
      return b.conf - a.conf;
    });

    // Overlap pruning: keep non-cluttered distinct patterns (max 1 per name, avoid stacking 2 candlestick boxes on same bar)
    const kept = [];
    const seenNames = new Set();
    for (const pat of raw) {
      if (seenNames.has(pat.name)) continue;
      const overlapsSameCat = kept.some(k => {
        if (k.category !== pat.category) return false;
        const inter = Math.min(k.endIdx, pat.endIdx) - Math.max(k.startIdx, pat.startIdx);
        const span = Math.max(1, Math.min(k.endIdx - k.startIdx, pat.endIdx - pat.startIdx));
        return inter >= 0 && (inter / span) >= 0.55;
      });
      if (overlapsSameCat) continue;
      seenNames.add(pat.name);
      kept.push(pat);
      if (kept.length >= ((opts && opts.maxPatterns) || 6)) break;
    }

    return kept;
  }

  // ── Theme-Aware Color Helper (100% CHART_THEME tokens, zero hardcoded hex) ─

  function parseHexOrRgba(str) {
    if (!str) return [79, 140, 255];
    const h = /^#([0-9a-f]{6})$/i.exec(str.trim());
    if (h) {
      const v = parseInt(h[1], 16);
      return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    }
    const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(str);
    if (m) return [+m[1], +m[2], +m[3]];
    return [79, 140, 255];
  }

  function withAlpha(colorStr, alpha) {
    const [r, g, b] = parseHexOrRgba(colorStr);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function themePal() {
    if (typeof window !== 'undefined' && window.CHART_THEME && window.CHART_THEME.get) {
      return window.CHART_THEME.get();
    }
    return {
      bg: '#0D1320', text: '#EEF2F7', border: '#28344A',
      patternBull: '#2FBF9B', patternBear: '#F0564F', patternNeut: '#94A3B8',
      positionTarget: '#2FBF9B', positionStop: '#F0564F',
      drawingDefault: '#4F8CFF', drawingText: '#EEF2F7',
      crosshairLabelBg: '#1E293B', crosshairLabelText: '#FFFFFF',
      analysis: { bos: '#F2B33D', choch: '#A78BFA', mute: '#94A3B8' },
      swatches: ['#4F8CFF', '#2FBF9B', '#F0564F', '#F2B33D', '#A78BFA'],
    };
  }

  function patternColor(pat, pal) {
    if (pat.customColor) return pat.customColor;
    if (pat.dir === 'bull') return pal.patternBull;
    if (pat.dir === 'bear') return pal.patternBear;
    return pal.patternNeut;
  }

  // ── Runtime State, Persistence & Interactive Primitive ─────────────────────

  const state = {
    chart: null,
    series: null,
    wrapEl: null,
    reqUpdate: null,
    patterns: [],        // merged auto + user overrides for active symbol/TF
    selectedId: null,
    hoverId: null,
    filter: 'active_hit', // 'active' | 'active_hit' | 'all'
    showZones: true,
    prefs: { byKey: {}, filter: 'active_hit', showZones: true }, // persisted overrides
    drag: null,          // { patId, kind:'vertex'|'target'|'stop'|'body', vIdx, startX, startY, origSnap }
    attached: false,
    _boundEl: null,
  };

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.prefs = Object.assign({ byKey: {}, filter: 'active_hit', showZones: true }, parsed);
          state.filter = state.prefs.filter || 'active_hit';
          state.showZones = state.prefs.showZones !== false;
        }
      }
    } catch (_) {}
  }

  function savePrefs() {
    try {
      state.prefs.filter = state.filter;
      state.prefs.showZones = state.showZones;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.prefs));
    } catch (_) {}
  }

  function ctxKey() {
    const sym = (typeof S !== 'undefined' && S.sym) ? S.sym : 'DEFAULT';
    const tf = (typeof S !== 'undefined' && S.tf) ? S.tf : '15m';
    return `${sym}|${tf}`;
  }

  function getBucket(create) {
    const k = ctxKey();
    if (!state.prefs.byKey[k] && create) {
      state.prefs.byKey[k] = { hidden: {}, locked: {}, dismissed: {}, edits: {} };
    }
    return state.prefs.byKey[k] || { hidden: {}, locked: {}, dismissed: {}, edits: {} };
  }

  function isVisibleByFilter(pat) {
    if (pat.hidden || pat.dismissed) return false;
    if (state.filter === 'active') return pat.status === 'awaiting' || pat.status === 'forming';
    if (state.filter === 'active_hit') return pat.status !== 'invalidated';
    return true;
  }

  function requestRedraw() {
    if (state.reqUpdate) state.reqUpdate();
    positionFloatBar();
  }

  function fmtPx(v) {
    if (!Number.isFinite(v)) return '—';
    const dp = (typeof S !== 'undefined' && Number.isFinite(S.dp)) ? S.dp : 2;
    return Number(v).toFixed(dp);
  }

  function statusLabel(st) {
    return ({ forming: 'Forming', awaiting: 'Confirmed', reached: 'Target Hit', invalidated: 'Invalidated' })[st] || st;
  }

  function syncFromCandles(candles) {
    const cdles = candles || (typeof S !== 'undefined' ? S.candles : []);
    const detected = detectAllPatterns(cdles, { maxPatterns: 6 });
    const b = getBucket(false);

    const merged = detected.map(pat => {
      const p = Object.assign({}, pat);
      p.hidden = !!b.hidden[p.id];
      p.locked = !!b.locked[p.id];
      p.dismissed = !!b.dismissed[p.id];
      p.showZones = state.showZones;
      const ed = b.edits && b.edits[p.id];
      if (ed) {
        p.userEdited = true;
        if (ed.name) p.name = ed.name;
        if (Number.isFinite(ed.entry)) p.entry = ed.entry;
        if (Number.isFinite(ed.target)) p.target = ed.target;
        if (Number.isFinite(ed.stop)) p.stop = ed.stop;
        if (ed.customColor) p.customColor = ed.customColor;
        if (typeof ed.showZones === 'boolean') p.showZones = ed.showZones;
        if (Array.isArray(ed.points) && ed.points.length === p.points.length) {
          p.points = ed.points.map((ep, idx) => Object.assign({}, p.points[idx], { time: ep.time, price: ep.price }));
          if (p.candleBox && p.points.length >= 2) {
            p.candleBox = {
              startTime: Math.min(p.points[0].time, p.points[1].time),
              endTime: Math.max(p.points[0].time, p.points[1].time),
              high: Math.max(p.points[0].price, p.points[1].price),
              low: Math.min(p.points[0].price, p.points[1].price),
            };
          }
          if (p.neckline && p.points.length >= 4) {
            p.neckline = p.type === 'hs' || p.type === 'ihs'
              ? [{ time: p.points[1].time, price: p.points[1].price }, { time: p.points[5].time, price: p.points[5].price }]
              : [{ time: p.points[0].time, price: p.points[1].price }, { time: p.points[3].time, price: p.points[3].price }];
          }
        }
        evaluateLifecycle(p, cdles);
      }
      return p;
    });

    state.patterns = merged;
    if (state.selectedId && !merged.some(x => x.id === state.selectedId && !x.dismissed)) {
      state.selectedId = null;
      hideFloatBar();
    }
    requestRedraw();
    return merged;
  }

  function onLiveTick(bar) {
    if (!bar || !state.patterns.length) return;
    let changed = false;
    for (const pat of state.patterns) {
      if (pat.status === 'reached' || pat.status === 'invalidated') continue;
      if (pat.dir === 'bull') {
        if (pat.status === 'forming' && Number.isFinite(pat.breakoutPrice) && bar.close >= pat.breakoutPrice) {
          pat.status = 'awaiting'; pat.confirmedTime = bar.time; changed = true;
        }
        if (Number.isFinite(pat.stop) && bar.low <= pat.stop) {
          pat.status = 'invalidated'; pat.resolvedTime = bar.time; changed = true;
        } else if (pat.status === 'awaiting' && Number.isFinite(pat.target) && bar.high >= pat.target) {
          pat.status = 'reached'; pat.resolvedTime = bar.time; changed = true;
        }
      } else if (pat.dir === 'bear') {
        if (pat.status === 'forming' && Number.isFinite(pat.breakoutPrice) && bar.close <= pat.breakoutPrice) {
          pat.status = 'awaiting'; pat.confirmedTime = bar.time; changed = true;
        }
        if (Number.isFinite(pat.stop) && bar.high >= pat.stop) {
          pat.status = 'invalidated'; pat.resolvedTime = bar.time; changed = true;
        } else if (pat.status === 'awaiting' && Number.isFinite(pat.target) && bar.low <= pat.target) {
          pat.status = 'reached'; pat.resolvedTime = bar.time; changed = true;
        }
      }
    }
    if (changed) {
      requestRedraw();
      if (typeof runPatternScanner === 'function') {
        const pane = document.getElementById('scannerPane');
        if (pane) renderScanner(pane);
      }
    }
  }

  // ── Coordinate Projection & Geometry Cache for Hit-Testing ─────────────────

  function timeToX(ts, time, candles) {
    let x = ts.timeToCoordinate(time);
    if (x != null) return x;
    if (!candles || candles.length < 2) return null;
    // Extrapolate smoothly past right edge using logical bar spacing
    const last = candles[candles.length - 1];
    const step = barStepSec(candles);
    const xLast = ts.timeToCoordinate(last.time);
    const xPrev = ts.timeToCoordinate(candles[candles.length - 2].time);
    if (xLast == null || xPrev == null) return null;
    const barPx = Math.max(2, xLast - xPrev);
    return xLast + ((time - last.time) / step) * barPx;
  }

  function xToTime(ts, x, candles) {
    const direct = ts.coordinateToTime(x);
    if (direct != null) return typeof direct === 'number' ? direct : Math.floor(Date.UTC(direct.year, direct.month - 1, direct.day) / 1000);
    if (!candles || candles.length < 2) return Math.floor(Date.now() / 1000);
    const last = candles[candles.length - 1];
    const step = barStepSec(candles);
    const xLast = ts.timeToCoordinate(last.time);
    const xPrev = ts.timeToCoordinate(candles[candles.length - 2].time);
    if (xLast == null || xPrev == null) return last.time;
    const barPx = Math.max(2, xLast - xPrev);
    return Math.round(last.time + ((x - xLast) / barPx) * step);
  }

  function projectPattern(pat, ts, series, candles, mediaW) {
    const pts = (pat.points || []).map(p => ({
      role: p.role,
      x: timeToX(ts, p.time, candles),
      y: series.priceToCoordinate(p.price),
      time: p.time,
      price: p.price,
    }));
    const validPts = pts.filter(p => p.x != null && p.y != null);
    if (!validPts.length) return null;

    const lastBar = candles && candles.length ? candles[candles.length - 1] : null;
    const barPx = (candles && candles.length >= 2)
      ? Math.max(4, Math.abs((timeToX(ts, candles[candles.length - 1].time, candles) || 0) - (timeToX(ts, candles[candles.length - 2].time, candles) || 0)))
      : 8;

    const startX = Math.min(...validPts.map(p => p.x));
    const endX = Math.max(...validPts.map(p => p.x));
    const minY = Math.min(...validPts.map(p => p.y));
    const maxY = Math.max(...validPts.map(p => p.y));

    const entryY = series.priceToCoordinate(pat.entry);
    const targetY = series.priceToCoordinate(pat.target);
    const stopY = series.priceToCoordinate(pat.stop);

    // Target / Stop projection horizontal span:
    // Frozen at resolvedTime when Reached/Invalidated; extends smoothly to latest bar + 5 bars when Active!
    let projEndX;
    if (pat.resolvedTime) {
      projEndX = timeToX(ts, pat.resolvedTime, candles);
    } else if (lastBar) {
      projEndX = (timeToX(ts, lastBar.time, candles) || endX) + Math.max(36, barPx * 5);
    }
    if (projEndX == null || projEndX < endX + 42) projEndX = endX + Math.max(54, barPx * 6);
    projEndX = Math.min(mediaW - 8, projEndX);
    const projStartX = Math.min(endX, projEndX - 18);

    // Candle highlight box (exact involved candles)
    let box = null;
    if (pat.candleBox) {
      const bx1 = timeToX(ts, pat.candleBox.startTime, candles);
      const bx2 = timeToX(ts, pat.candleBox.endTime, candles);
      const by1 = series.priceToCoordinate(pat.candleBox.high);
      const by2 = series.priceToCoordinate(pat.candleBox.low);
      if (bx1 != null && bx2 != null && by1 != null && by2 != null) {
        const halfBar = Math.max(4, barPx * 0.48);
        box = {
          x: Math.min(bx1, bx2) - halfBar,
          y: Math.min(by1, by2) - 5,
          w: Math.abs(bx2 - bx1) + halfBar * 2,
          h: Math.abs(by2 - by1) + 10,
        };
      }
    }

    const labelX = Math.max(60, Math.min(mediaW - 80, (startX + endX) / 2));
    const labelY = pat.dir === 'bear' ? Math.max(18, minY - 22) : Math.min(2000, maxY + 22);

    return {
      pts, startX, endX, minY, maxY, barPx,
      entryY, targetY, stopY, projStartX, projEndX,
      box, labelX, labelY,
    };
  }

  // ── 4K Whole-Pixel Canvas Primitive ────────────────────────────────────────

  const primitive = {
    attached(param) { state.reqUpdate = param.requestUpdate; },
    detached() { state.reqUpdate = null; },
    updateAllViews() {},
    paneViews() { return [this._view]; },
    _view: { zOrder: () => 'top', renderer: () => ({ draw: target => drawAll(target) }) },
  };

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawPill(ctx, cx, cy, text, bgColor, textColor, hpr, vpr, opts) {
    const dpr = Math.min(hpr, vpr);
    const fontPx = Math.max(10, Math.round(((opts && opts.size) || 11) * dpr));
    ctx.font = `700 ${fontPx}px Geist, system-ui, -apple-system, sans-serif`;
    const tw = ctx.measureText(text).width;
    const padX = Math.round(7 * dpr);
    const ph = Math.round(20 * dpr);
    const pw = Math.round(tw + padX * 2);
    const align = (opts && opts.align) || 'center';
    const rx = align === 'right' ? Math.round(cx * hpr) - pw : (align === 'left' ? Math.round(cx * hpr) : Math.round(cx * hpr - pw / 2));
    let ry = Math.round(cy * vpr - ph / 2);
    // opts.taken: the pills already on the chart. A pill that would cover one steps up or down to the next free line.
    const taken = opts && opts.taken;
    if (taken) {
      const step = ph + Math.round(2 * dpr), maxY = ctx.canvas ? ctx.canvas.height - ph : Infinity;
      const hits = y => taken.some(r => rx < r.x + r.w && rx + pw > r.x && y < r.y + r.h && y + ph > r.y);
      const free = [0, 1, -1, 2, -2, 3, -3, 4, -4].map(k => ry + k * step).find(y => y >= 0 && y <= maxY && !hits(y));
      if (free != null) ry = free;
      taken.push({ x: rx, y: ry, w: pw, h: ph });
    }
    drawRoundedRect(ctx, rx, ry, pw, ph, Math.round(5 * dpr));
    ctx.fillStyle = bgColor;
    ctx.fill();
    if (opts && opts.border) {
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      ctx.strokeStyle = opts.border;
      ctx.stroke();
    }
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, rx + pw / 2, ry + ph / 2 + Math.round(0.5 * vpr));
    return { x: rx / hpr, y: ry / vpr, w: pw / hpr, h: ph / vpr };
  }

  function drawAll(target) {
    if (typeof S !== 'undefined' && !S.showPatterns) return;
    if (!state.chart || !state.series || !state.patterns.length) return;
    // On mobile phone forest theme, keep compact BADGES unless user explicitly taps a pattern
    const candles = typeof S !== 'undefined' ? S.candles : [];
    const ts = state.chart.timeScale();
    const pal = themePal();
    const isLight = typeof CHART_THEME !== 'undefined' && (CHART_THEME.name() === 'light' || CHART_THEME.name() === 'forest');

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr, bitmapSize }) => {
      const dpr = Math.min(hpr, vpr);
      const mediaW = bitmapSize.width / hpr;
      const mediaH = bitmapSize.height / vpr;
      const crisp = v => Math.round(v) + 0.5;

      // Draw unselected patterns first, selected pattern last (on top)
      const ordered = state.patterns
        .filter(isVisibleByFilter)
        .sort((a, b) => (a.id === state.selectedId ? 1 : 0) - (b.id === state.selectedId ? 1 : 0));

      const taken = []; state.badgeAt = {};
      for (const pat of ordered) {
        const g = projectPattern(pat, ts, state.series, candles, mediaW);
        if (!g) continue;
        if (g.projEndX < -20 || g.startX > mediaW + 20) continue;

        const isSel = pat.id === state.selectedId;
        const isHov = pat.id === state.hoverId;
        const isRetired = pat.status === 'invalidated';
        const baseCol = patternColor(pat, pal);
        const alphaMul = isRetired ? 0.42 : 1.0;

        ctx.save();
        ctx.globalAlpha = alphaMul;

        // 1. Highlight exact candles involved (subtle vertical column glow + rounded frame)
        if (pat.candleIndices && pat.candleIndices.length && candles.length) {
          const halfW = Math.max(3.5, g.barPx * 0.44);
          ctx.fillStyle = withAlpha(baseCol, isLight ? 0.14 : 0.12);
          for (const ci of pat.candleIndices) {
            const bar = candles[ci];
            if (!bar) continue;
            const cx = timeToX(ts, bar.time, candles);
            const yHi = state.series.priceToCoordinate(bar.high);
            const yLo = state.series.priceToCoordinate(bar.low);
            if (cx == null || yHi == null || yLo == null) continue;
            const bx = Math.round((cx - halfW) * hpr);
            const by = Math.round((Math.min(yHi, yLo) - 3) * vpr);
            const bw = Math.max(4, Math.round(halfW * 2 * hpr));
            const bh = Math.max(6, Math.round((Math.abs(yLo - yHi) + 6) * vpr));
            drawRoundedRect(ctx, bx, by, bw, bh, Math.round(3 * dpr));
            ctx.fill();
          }
        }

        // 2. Candlestick pattern exact bounding box
        if (g.box) {
          const bx = Math.round(g.box.x * hpr), by = Math.round(g.box.y * vpr);
          const bw = Math.round(g.box.w * hpr), bh = Math.round(g.box.h * vpr);
          drawRoundedRect(ctx, bx, by, bw, bh, Math.round(5 * dpr));
          ctx.fillStyle = withAlpha(baseCol, isSel || isHov ? (isLight ? 0.22 : 0.20) : (isLight ? 0.12 : 0.10));
          ctx.fill();
          ctx.lineWidth = Math.max(1.5, Math.round((isSel ? 2.2 : 1.5) * dpr));
          ctx.strokeStyle = baseCol;
          ctx.setLineDash([]);
          ctx.stroke();
        }

        // 3. Chart pattern translucent fill polygon
        if (pat.fillPoly && pat.fillPoly.length >= 3) {
          ctx.beginPath();
          let started = false;
          for (const idx of pat.fillPoly) {
            const p = g.pts[idx];
            if (!p || p.x == null || p.y == null) continue;
            if (!started) { ctx.moveTo(p.x * hpr, p.y * vpr); started = true; }
            else ctx.lineTo(p.x * hpr, p.y * vpr);
          }
          if (started) {
            ctx.closePath();
            ctx.fillStyle = withAlpha(baseCol, isSel || isHov ? (isLight ? 0.20 : 0.18) : (isLight ? 0.13 : 0.12));
            ctx.fill();
          }
        }

        // 4. Chart pattern zigzag / trendline segments (trailing leg dotted when 'forming')
        ctx.lineWidth = Math.max(1.5, Math.round((isSel ? 2.5 : 1.8) * dpr));
        ctx.strokeStyle = baseCol;
        if (pat.polyline && pat.polyline.length >= 2) {
          for (let i = 0; i < pat.polyline.length - 1; i++) {
            const a = g.pts[pat.polyline[i]], b = g.pts[pat.polyline[i + 1]];
            if (!a || !b || a.x == null || b.x == null || a.y == null || b.y == null) continue;
            const isTrailingForming = pat.status === 'forming' && i === pat.polyline.length - 2;
            ctx.setLineDash(isTrailingForming ? [Math.round(5 * dpr), Math.round(4 * dpr)] : []);
            ctx.beginPath();
            ctx.moveTo(a.x * hpr, a.y * vpr);
            ctx.lineTo(b.x * hpr, b.y * vpr);
            ctx.stroke();
          }
        }
        if (pat.segments) {
          ctx.setLineDash([]);
          for (const [ia, ib] of pat.segments) {
            const a = g.pts[ia], b = g.pts[ib];
            if (!a || !b || a.x == null || b.x == null || a.y == null || b.y == null) continue;
            ctx.beginPath();
            ctx.moveTo(a.x * hpr, a.y * vpr);
            ctx.lineTo(b.x * hpr, b.y * vpr);
            ctx.stroke();
          }
        }

        // 5. Neckline (distinct dashed line)
        if (pat.neckline && pat.neckline.length === 2) {
          const x1 = timeToX(ts, pat.neckline[0].time, candles), y1 = state.series.priceToCoordinate(pat.neckline[0].price);
          const x2 = timeToX(ts, pat.neckline[1].time, candles), y2 = state.series.priceToCoordinate(pat.neckline[1].price);
          if (x1 != null && x2 != null && y1 != null && y2 != null) {
            ctx.save();
            ctx.strokeStyle = pal.analysis ? pal.analysis.bos : baseCol;
            ctx.lineWidth = Math.max(1.5, Math.round(1.6 * dpr));
            ctx.setLineDash([Math.round(6 * dpr), Math.round(4 * dpr)]);
            ctx.beginPath();
            ctx.moveTo(x1 * hpr, y1 * vpr);
            ctx.lineTo(Math.max(x2, g.projStartX) * hpr, y2 * vpr);
            ctx.stroke();
            ctx.restore();
          }
        }

        // 6. TradingView Long/Short R:R Profit & Stop Projection Zones + Dotted Target & Stop Lines
        const showZones = pat.showZones !== false && pat.dir !== 'neut';
        const sx = g.projStartX, ex = g.projEndX;
        if (pat.dir !== 'neut' && g.entryY != null && g.targetY != null && g.stopY != null && ex > sx + 8) {
          const rx = Math.round(sx * hpr);
          const rw = Math.max(4, Math.round((ex - sx) * hpr));
          if (showZones) {
            // Target profit zone (green)
            const tyTop = Math.round(Math.min(g.entryY, g.targetY) * vpr);
            const tyH = Math.max(2, Math.round(Math.abs(g.targetY - g.entryY) * vpr));
            ctx.fillStyle = withAlpha(pal.positionTarget, isSel ? 0.18 : 0.12);
            ctx.fillRect(rx, tyTop, rw, tyH);
            // Invalidation/Stop zone (red)
            const syTop = Math.round(Math.min(g.entryY, g.stopY) * vpr);
            const syH = Math.max(2, Math.round(Math.abs(g.stopY - g.entryY) * vpr));
            ctx.fillStyle = withAlpha(pal.positionStop, isSel ? 0.18 : 0.11);
            ctx.fillRect(rx, syTop, rw, syH);
          }

          // Vertical measured-move guide arrow on breakout edge
          ctx.save();
          ctx.strokeStyle = withAlpha(pal.positionTarget, 0.72);
          ctx.lineWidth = Math.max(1, Math.round(1.2 * dpr));
          ctx.setLineDash([Math.round(3 * dpr), Math.round(3 * dpr)]);
          ctx.beginPath();
          ctx.moveTo(crisp(sx * hpr), g.entryY * vpr);
          ctx.lineTo(crisp(sx * hpr), g.targetY * vpr);
          ctx.stroke();
          ctx.restore();

          // Horizontal Target Line (dotted, freezes on reached/invalidated)
          const tCol = pat.status === 'invalidated' ? (pal.analysis ? pal.analysis.mute : pal.patternNeut) : pal.positionTarget;
          ctx.save();
          ctx.strokeStyle = tCol;
          ctx.lineWidth = Math.max(1.5, Math.round((isSel ? 2 : 1.5) * dpr));
          ctx.setLineDash(pat.status === 'reached' ? [] : [Math.round(4 * dpr), Math.round(4 * dpr)]);
          ctx.beginPath();
          ctx.moveTo(sx * hpr, crisp(g.targetY * vpr));
          ctx.lineTo(ex * hpr, crisp(g.targetY * vpr));
          ctx.stroke();
          ctx.restore();

          // Horizontal Stop / Invalidation Line
          const sCol = pal.positionStop;
          ctx.save();
          ctx.strokeStyle = sCol;
          ctx.lineWidth = Math.max(1.5, Math.round((isSel ? 2 : 1.4) * dpr));
          ctx.setLineDash([Math.round(6 * dpr), Math.round(4 * dpr)]);
          ctx.beginPath();
          ctx.moveTo(sx * hpr, crisp(g.stopY * vpr));
          ctx.lineTo(ex * hpr, crisp(g.stopY * vpr));
          ctx.stroke();
          ctx.restore();

          // Target & Stop Price + R:R Badges
          const rrTxt = pat.rr ? ` · ${pat.rr}R` : '';
          const tLabel = pat.status === 'reached'
            ? `✓ Target Hit ${fmtPx(pat.target)}`
            : `Target ${fmtPx(pat.target)}${rrTxt}`;
          const sLabel = pat.status === 'invalidated'
            ? `✕ Invalidated ${fmtPx(pat.stop)}`
            : `Stop ${fmtPx(pat.stop)}`;
          drawPill(ctx, ex, g.targetY, tLabel, tCol, '#FFFFFF', hpr, vpr, { align: 'right', size: 10.5, taken });
          drawPill(ctx, ex, g.stopY, sLabel, sCol, '#FFFFFF', hpr, vpr, { align: 'right', size: 10.5, taken });
        }

        // 7. Vertex labels on structural chart patterns (LS, Head, RS, P1, P2)
        if (pat.category === 'chart' && (isSel || isHov || pat.type === 'hs' || pat.type === 'ihs' || pat.type === 'dtop' || pat.type === 'dbot')) {
          ctx.font = `700 ${Math.max(9, Math.round(10 * dpr))}px Geist, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (const p of g.pts) {
            if (!p.role || p.role === 'Brk' || p.role === 'U1' || p.role === 'U2' || p.role === 'L1' || p.role === 'L2' || p.role === 'F0') continue;
            if (p.x == null || p.y == null) continue;
            const dy = pat.dir === 'bear' ? -13 : 13;
            ctx.fillStyle = baseCol;
            ctx.fillText(p.role, Math.round(p.x * hpr), Math.round((p.y + dy) * vpr));
          }
        }

        // 8. Primary Pattern Badge (name + status + R:R)
        const dirArrow = pat.dir === 'bull' ? '▲ ' : (pat.dir === 'bear' ? '▼ ' : '◆ ');
        const stShort = pat.status === 'forming' ? ' · Forming' : (pat.status === 'reached' ? ' · Hit' : (pat.status === 'invalidated' ? ' · Failed' : ''));
        const badgeText = `${dirArrow}${pat.name}${stShort}${pat.locked ? ' 🔒' : ''}`;
        const safeLabelY = Math.max(16, Math.min(mediaH - 16, g.labelY));
        const at = drawPill(ctx, g.labelX, safeLabelY, badgeText, baseCol, '#FFFFFF', hpr, vpr, {
          align: 'center', size: 11, border: isSel ? '#FFFFFF' : null, taken,
        });
        state.badgeAt[pat.id] = at;                                        // where it can be tapped

        // 9. Interactive Circular Anchor Handles when Selected (or Hovered)
        if (isSel || isHov) {
          const hr = Math.max(4.5, Math.round((isSel ? 5.5 : 4) * dpr));
          const drawHandle = (hx, hy, stroke) => {
            if (hx == null || hy == null) return;
            ctx.beginPath();
            ctx.arc(Math.round(hx * hpr), Math.round(hy * vpr), hr, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.lineWidth = Math.max(1.5, Math.round(2 * dpr));
            ctx.strokeStyle = stroke;
            ctx.stroke();
          };
          for (const p of g.pts) drawHandle(p.x, p.y, baseCol);
          if (pat.dir !== 'neut' && isSel) {
            drawHandle(sx, g.targetY, pal.positionTarget);
            drawHandle(sx, g.stopY, pal.positionStop);
          }
        }

        ctx.restore();
      }
    });
  }

  // ── Hit-Testing & Interactive Pointer Dragging ─────────────────────────────

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitTest(mx, my) {
    if (typeof S !== 'undefined' && !S.showPatterns) return null;
    if (!state.chart || !state.series) return null;
    const candles = typeof S !== 'undefined' ? S.candles : [];
    const ts = state.chart.timeScale();
    const el = state.chart.chartElement();
    const mediaW = el ? el.clientWidth : 1200;

    // Test selected pattern first (priority for handles!)
    const ordered = state.patterns
      .filter(isVisibleByFilter)
      .sort((a, b) => (b.id === state.selectedId ? 1 : 0) - (a.id === state.selectedId ? 1 : 0));

    for (const pat of ordered) {
      const g = projectPattern(pat, ts, state.series, candles, mediaW);
      if (!g) continue;
      const isSel = pat.id === state.selectedId;

      // 1. Target / Stop drag handles & lines
      if (pat.dir !== 'neut' && g.targetY != null && g.stopY != null) {
        if (isSel && Math.hypot(mx - g.projStartX, my - g.targetY) <= 13) return { pat, kind: 'target' };
        if (isSel && Math.hypot(mx - g.projStartX, my - g.stopY) <= 13) return { pat, kind: 'stop' };
        if (mx >= g.projStartX - 6 && mx <= g.projEndX + 12) {
          if (Math.abs(my - g.targetY) <= 9) return { pat, kind: 'target' };
          if (Math.abs(my - g.stopY) <= 9) return { pat, kind: 'stop' };
        }
      }

      // 2. Geometry vertex handles
      for (let i = 0; i < g.pts.length; i++) {
        const p = g.pts[i];
        if (p.x != null && p.y != null && Math.hypot(mx - p.x, my - p.y) <= (isSel ? 12 : 9)) {
          return { pat, kind: 'vertex', vIdx: i };
        }
      }

      // 3. Primary label badge
      const at = state.badgeAt && state.badgeAt[pat.id];
      if (at ? mx >= at.x - 6 && mx <= at.x + at.w + 6 && my >= at.y - 5 && my <= at.y + at.h + 5 : Math.abs(mx - g.labelX) <= 78 && Math.abs(my - g.labelY) <= 14) {
        return { pat, kind: 'body' };
      }

      // 4. Candle highlight box
      if (g.box && mx >= g.box.x - 4 && mx <= g.box.x + g.box.w + 4 && my >= g.box.y - 4 && my <= g.box.y + g.box.h + 4) {
        return { pat, kind: 'body' };
      }

      // 5. Polyline / trendline segments
      if (pat.polyline) {
        for (let i = 0; i < pat.polyline.length - 1; i++) {
          const a = g.pts[pat.polyline[i]], b = g.pts[pat.polyline[i + 1]];
          if (a && b && a.x != null && b.x != null && distToSegment(mx, my, a.x, a.y, b.x, b.y) <= 9) {
            return { pat, kind: 'body' };
          }
        }
      }
      if (pat.segments) {
        for (const [ia, ib] of pat.segments) {
          const a = g.pts[ia], b = g.pts[ib];
          if (a && b && a.x != null && b.x != null && distToSegment(mx, my, a.x, a.y, b.x, b.y) <= 9) {
            return { pat, kind: 'body' };
          }
        }
      }
    }
    return null;
  }

  function dtIsArmed() {
    return typeof DT !== 'undefined' && DT.state && !!DT.state.armed;
  }

  function persistPatternEdit(pat) {
    const b = getBucket(true);
    b.edits[pat.id] = {
      name: pat.name,
      entry: pat.entry,
      target: pat.target,
      stop: pat.stop,
      customColor: pat.customColor || null,
      showZones: pat.showZones,
      points: (pat.points || []).map(p => ({ time: p.time, price: p.price })),
    };
    pat.userEdited = true;
    savePrefs();
  }

  function bindPointerEvents(chartEl) {
    if (!chartEl || state._boundEl === chartEl) return;
    state._boundEl = chartEl;

    const localXY = e => {
      const r = chartEl.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    chartEl.addEventListener('pointerdown', e => {
      if (e.button !== 0 || dtIsArmed()) return;
      if (e.target.closest('.pat-float-bar, .lvl-pill, .qx-bar')) return;
      const { x, y } = localXY(e);
      const hit = hitTest(x, y);
      if (!hit) {
        if (state.selectedId) {
          state.selectedId = null;
          hideFloatBar();
          requestRedraw();
          refreshScannerSelection();
        }
        return;
      }

      e.stopPropagation();
      state.selectedId = hit.pat.id;
      hideTooltip();
      renderFloatBar(hit.pat);
      refreshScannerSelection();

      if (!hit.pat.locked) {
        const candles = typeof S !== 'undefined' ? S.candles : [];
        const startPrice = state.series.coordinateToPrice(y);
        const startTime = xToTime(state.chart.timeScale(), x, candles);
        state.drag = {
          pat: hit.pat,
          kind: hit.kind,
          vIdx: hit.vIdx,
          startX: x,
          startY: y,
          startPrice,
          startTime,
          origPts: (hit.pat.points || []).map(p => ({ time: p.time, price: p.price })),
          origEntry: hit.pat.entry,
          origTarget: hit.pat.target,
          origStop: hit.pat.stop,
          moved: false,
        };
        try { state.chart.applyOptions({ handleScroll: false }); } catch (_) {}
      }
      requestRedraw();
    }, true);

    window.addEventListener('pointermove', e => {
      if (!state.chart || !state.series || !state._boundEl) return;
      const { x, y } = localXY(e);

      if (state.drag) {
        const d = state.drag;
        if (Math.hypot(x - d.startX, y - d.startY) >= 2) d.moved = true;
        if (!d.moved) return;
        const candles = typeof S !== 'undefined' ? S.candles : [];
        const curPrice = state.series.coordinateToPrice(y);
        const curTime = xToTime(state.chart.timeScale(), x, candles);
        if (!Number.isFinite(curPrice)) return;

        const pat = d.pat;
        if (d.kind === 'target') {
          pat.target = curPrice;
        } else if (d.kind === 'stop') {
          pat.stop = curPrice;
        } else if (d.kind === 'vertex' && d.vIdx != null && pat.points[d.vIdx]) {
          pat.points[d.vIdx].price = curPrice;
          pat.points[d.vIdx].time = curTime;
          if (pat.candleBox && pat.points.length >= 2) {
            pat.candleBox.startTime = Math.min(pat.points[0].time, pat.points[1].time);
            pat.candleBox.endTime = Math.max(pat.points[0].time, pat.points[1].time);
            pat.candleBox.high = Math.max(pat.points[0].price, pat.points[1].price);
            pat.candleBox.low = Math.min(pat.points[0].price, pat.points[1].price);
          }
          if (pat.neckline && pat.points.length >= 4) {
            pat.neckline = (pat.type === 'hs' || pat.type === 'ihs')
              ? [{ time: pat.points[1].time, price: pat.points[1].price }, { time: pat.points[5].time, price: pat.points[5].price }]
              : [{ time: pat.points[0].time, price: pat.points[1].price }, { time: pat.points[3].time, price: pat.points[3].price }];
            pat.entry = pat.neckline[1].price;
            pat.breakoutPrice = pat.entry;
          }
        } else if (d.kind === 'body' && Number.isFinite(d.startPrice)) {
          const dp = curPrice - d.startPrice;
          const dt = curTime - d.startTime;
          for (let i = 0; i < pat.points.length; i++) {
            pat.points[i].price = d.origPts[i].price + dp;
            pat.points[i].time = d.origPts[i].time + dt;
          }
          if (Number.isFinite(d.origEntry)) { pat.entry = d.origEntry + dp; pat.breakoutPrice = pat.entry; }
          if (Number.isFinite(d.origTarget)) pat.target = d.origTarget + dp;
          if (Number.isFinite(d.origStop)) pat.stop = d.origStop + dp;
          if (pat.candleBox && pat.points.length >= 2) {
            pat.candleBox = {
              startTime: Math.min(pat.points[0].time, pat.points[1].time),
              endTime: Math.max(pat.points[0].time, pat.points[1].time),
              high: Math.max(pat.points[0].price, pat.points[1].price),
              low: Math.min(pat.points[0].price, pat.points[1].price),
            };
          }
          if (pat.neckline && pat.points.length >= 4) {
            pat.neckline = (pat.type === 'hs' || pat.type === 'ihs')
              ? [{ time: pat.points[1].time, price: pat.points[1].price }, { time: pat.points[5].time, price: pat.points[5].price }]
              : [{ time: pat.points[0].time, price: pat.points[1].price }, { time: pat.points[3].time, price: pat.points[3].price }];
          }
        }

        pat.rr = computeRR(pat.dir, pat.entry, pat.target, pat.stop);
        renderFloatBar(pat);
        requestRedraw();
        return;
      }

      // Hover hit-test when pointer is inside chart
      if (dtIsArmed()) return;
      const r = chartEl.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        if (state.hoverId) { state.hoverId = null; hideTooltip(); requestRedraw(); }
        return;
      }
      const hit = hitTest(x, y);
      const nextHover = hit ? hit.pat.id : null;
      chartEl.style.cursor = !hit ? '' : (hit.kind === 'target' || hit.kind === 'stop' ? 'ns-resize' : (hit.kind === 'vertex' ? 'grab' : 'pointer'));
      if (hit) showTooltip(hit.pat, x, y);
      else hideTooltip();
      if (nextHover !== state.hoverId) {
        state.hoverId = nextHover;
        requestRedraw();
      }
    });

    window.addEventListener('pointerup', () => {
      if (!state.drag) return;
      const d = state.drag;
      state.drag = null;
      try { state.chart.applyOptions({ handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true } }); } catch (_) {}
      if (d.moved) {
        const candles = typeof S !== 'undefined' ? S.candles : [];
        evaluateLifecycle(d.pat, candles);
        persistPatternEdit(d.pat);
        renderFloatBar(d.pat);
        const pane = document.getElementById('scannerPane');
        if (pane) renderScanner(pane);
        requestRedraw();
      }
    });

    document.addEventListener('keydown', e => {
      if (!state.selectedId) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removePattern(state.selectedId);
      } else if (e.key === 'Escape') {
        state.selectedId = null;
        hideFloatBar();
        requestRedraw();
        refreshScannerSelection();
      }
    });
  }

  // ── Floating Selection Toolbar, Hover Tooltip & Edit Dialog ────────────────

  function ensureOverlayDom() {
    const wrap = document.getElementById('chartWrap');
    if (!wrap) return;
    state.wrapEl = wrap;
    if (!document.getElementById('patFloatBar')) {
      const fb = document.createElement('div');
      fb.id = 'patFloatBar';
      fb.className = 'pat-float-bar';
      fb.hidden = true;
      wrap.appendChild(fb);
    }
    if (!document.getElementById('patTooltip')) {
      const tt = document.createElement('div');
      tt.id = 'patTooltip';
      tt.className = 'pat-tooltip';
      tt.hidden = true;
      wrap.appendChild(tt);
    }
  }

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function showTooltip(pat, x, y) {
    ensureOverlayDom();
    const tt = document.getElementById('patTooltip');
    if (!tt || !state.wrapEl) return;
    const rrStr = pat.rr ? `1 : ${pat.rr}R` : '—';
    const cCount = (pat.candleIndices && pat.candleIndices.length) || 1;
    tt.innerHTML = `
      <div class="pat-tt-hdr">
        <span>${esc(pat.name)}</span>
        <span class="pat-st pat-st-${esc(pat.status)}">${esc(statusLabel(pat.status))}</span>
      </div>
      <div class="pat-tt-grid">
        <span>Candles</span><strong>${cCount} ${cCount === 1 ? 'bar' : 'bars'} · Fit ${pat.conf}%</strong>
        <span>Entry / Neck</span><strong>${fmtPx(pat.entry)}</strong>
        <span>Target</span><strong style="color:var(--green)">${fmtPx(pat.target)}</strong>
        <span>Stop / Inval.</span><strong style="color:var(--red)">${fmtPx(pat.stop)}</strong>
        <span>Risk : Reward</span><strong>${rrStr}</strong>
      </div>
      <div class="pat-tt-hint">${esc(pat.desc || '')}<br/>Click to select &amp; drag vertices, target, or stop.</div>
    `;
    tt.hidden = false;
    const wr = state.wrapEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(x + 16, wr.width - 276));
    const top = Math.max(8, Math.min(y - 12, wr.height - tt.offsetHeight - 10));
    tt.style.left = `${Math.round(left)}px`;
    tt.style.top = `${Math.round(top)}px`;
  }

  function hideTooltip() {
    const tt = document.getElementById('patTooltip');
    if (tt) tt.hidden = true;
  }

  function renderFloatBar(pat) {
    ensureOverlayDom();
    const fb = document.getElementById('patFloatBar');
    if (!fb || !pat) return;
    const rrStr = pat.rr ? `1:${pat.rr}R` : '—';
    fb.innerHTML = `
      <span class="pat-fb-title">${esc(pat.name)} <span class="pat-st pat-st-${esc(pat.status)}">${esc(statusLabel(pat.status))}</span></span>
      ${pat.dir !== 'neut' ? `<span class="pat-fb-rr">${rrStr}</span>` : ''}
      <span class="pat-fb-sep"></span>
      <button type="button" class="pat-fb-btn ${pat.showZones !== false ? 'is-on' : ''}" data-pa="zones" title="Toggle target/stop R:R zones">🎯 Zones</button>
      <button type="button" class="pat-fb-btn ${pat.locked ? 'is-on' : ''}" data-pa="lock" title="${pat.locked ? 'Unlock dragging' : 'Lock pattern'}">${pat.locked ? '🔒 Locked' : '🔓 Lock'}</button>
      <button type="button" class="pat-fb-btn" data-pa="hide" title="Hide this pattern">👁 Hide</button>
      <button type="button" class="pat-fb-btn" data-pa="edit" title="Edit levels, label &amp; color">✎ Edit</button>
      ${pat.userEdited ? '<button type="button" class="pat-fb-btn" data-pa="reset" title="Reset to auto-detected coordinates">↺ Reset</button>' : ''}
      <button type="button" class="pat-fb-btn is-danger" data-pa="del" title="Remove pattern (Delete)">🗑</button>
    `;
    fb.hidden = false;
    fb.querySelectorAll('[data-pa]').forEach(btn => {
      btn.onclick = ev => {
        ev.stopPropagation();
        const act = btn.getAttribute('data-pa');
        if (act === 'zones') { pat.showZones = pat.showZones === false; persistPatternEdit(pat); renderFloatBar(pat); requestRedraw(); }
        else if (act === 'lock') toggleLock(pat.id);
        else if (act === 'hide') toggleHidden(pat.id);
        else if (act === 'edit') openEditDialog(pat.id);
        else if (act === 'reset') resetPatternEdit(pat.id);
        else if (act === 'del') removePattern(pat.id);
      };
    });
    positionFloatBar();
  }

  function positionFloatBar() {
    const fb = document.getElementById('patFloatBar');
    if (!fb || fb.hidden || !state.selectedId || !state.chart || !state.series || !state.wrapEl) return;
    const pat = state.patterns.find(x => x.id === state.selectedId);
    if (!pat || !isVisibleByFilter(pat)) { fb.hidden = true; return; }
    const candles = typeof S !== 'undefined' ? S.candles : [];
    const wr = state.wrapEl.getBoundingClientRect();
    const g = projectPattern(pat, state.chart.timeScale(), state.series, candles, wr.width);
    if (!g) return;
    const w = fb.offsetWidth || 340;
    const left = Math.max(8, Math.min(g.labelX - w / 2, wr.width - w - 8));
    const top = Math.max(32, Math.min(g.minY - 52, wr.height - 48));
    fb.style.left = `${Math.round(left)}px`;
    fb.style.top = `${Math.round(top)}px`;
  }

  function hideFloatBar() {
    const fb = document.getElementById('patFloatBar');
    if (fb) fb.hidden = true;
  }

  // ── User Actions (Select, Hide, Lock, Remove, Reset, Edit, Filter) ─────────

  function selectPattern(id) {
    const pat = state.patterns.find(x => x.id === id);
    if (!pat) return;
    if (pat.hidden) toggleHidden(id, false);
    if (typeof S !== 'undefined' && !S.showPatterns) {
      S.showPatterns = true;
      const b = document.getElementById('ind-pat');
      if (b) b.classList.add('active');
      if (typeof window !== 'undefined' && window.IND_PREFS && typeof window.IND_PREFS.save === 'function') window.IND_PREFS.save();
    }
    state.selectedId = id;
    renderFloatBar(pat);
    requestRedraw();
    refreshScannerSelection();
  }

  function toggleHidden(id, forceVal) {
    const pat = state.patterns.find(x => x.id === id);
    if (!pat) return;
    const b = getBucket(true);
    const next = forceVal !== undefined ? !!forceVal : !pat.hidden;
    pat.hidden = next;
    if (next) b.hidden[id] = true; else delete b.hidden[id];
    savePrefs();
    if (next && state.selectedId === id) { state.selectedId = null; hideFloatBar(); }
    requestRedraw();
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function toggleLock(id) {
    const pat = state.patterns.find(x => x.id === id);
    if (!pat) return;
    const b = getBucket(true);
    pat.locked = !pat.locked;
    if (pat.locked) b.locked[id] = true; else delete b.locked[id];
    savePrefs();
    if (state.selectedId === id) renderFloatBar(pat);
    requestRedraw();
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function removePattern(id) {
    const pat = state.patterns.find(x => x.id === id);
    if (!pat) return;
    const b = getBucket(true);
    pat.dismissed = true;
    b.dismissed[id] = true;
    savePrefs();
    if (state.selectedId === id) { state.selectedId = null; hideFloatBar(); }
    requestRedraw();
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function restoreDismissed() {
    const b = getBucket(true);
    b.dismissed = {};
    b.hidden = {};
    savePrefs();
    syncFromCandles();
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function resetPatternEdit(id) {
    const b = getBucket(true);
    delete b.edits[id];
    savePrefs();
    syncFromCandles();
    const pat = state.patterns.find(x => x.id === id);
    if (pat && state.selectedId === id) renderFloatBar(pat);
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function setFilter(nextFilter) {
    if (!['active', 'active_hit', 'all'].includes(nextFilter)) return;
    state.filter = nextFilter;
    savePrefs();
    requestRedraw();
    const pane = document.getElementById('scannerPane');
    if (pane) renderScanner(pane);
  }

  function openEditDialog(id) {
    const pat = state.patterns.find(x => x.id === id);
    if (!pat) return;
    const dlg = (typeof WS !== 'undefined' && WS.dialog) ? WS.dialog.bind(WS) : null;
    if (!dlg) return;
    const pal = themePal();
    const swatches = pal.swatches || [pal.drawingDefault, pal.patternBull, pal.patternBear];
    let pickedColor = pat.customColor || patternColor(pat, pal);

    const wrapEl = document.createElement('div');
    wrapEl.className = 'pat-edit-form';
    wrapEl.innerHTML = `
      <div class="pat-edit-field"><label>Label</label><input id="peName" value="${esc(pat.name)}" maxlength="48"/></div>
      <div class="pat-edit-row">
        <div class="pat-edit-field"><label>Entry / Neckline</label><input id="peEntry" type="number" step="any" value="${Number.isFinite(pat.entry) ? pat.entry : ''}"/></div>
        <div class="pat-edit-field"><label>Target Price</label><input id="peTarget" type="number" step="any" value="${Number.isFinite(pat.target) ? pat.target : ''}"/></div>
      </div>
      <div class="pat-edit-row">
        <div class="pat-edit-field"><label>Stop / Invalidation</label><input id="peStop" type="number" step="any" value="${Number.isFinite(pat.stop) ? pat.stop : ''}"/></div>
        <div class="pat-edit-field"><label>Status</label><input readonly value="${esc(statusLabel(pat.status))}${pat.rr ? ' · 1:' + pat.rr + 'R' : ''}"/></div>
      </div>
      <div class="pat-edit-field">
        <label>Accent Color</label>
        <div class="pat-swatches">${swatches.map(c => `<button type="button" class="pat-swatch ${c.toLowerCase() === pickedColor.toLowerCase() ? 'is-on' : ''}" data-col="${esc(c)}" style="background:${esc(c)}"></button>`).join('')}</div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:12.5px"><input type="checkbox" id="peZones" ${pat.showZones !== false ? 'checked' : ''}/> Show green Target &amp; red Stop R:R zones</label>
      <div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px">
        <button type="button" class="ws-button" id="peReset">Reset to Auto</button>
        <div style="display:flex;gap:8px">
          <button type="button" class="ws-button" id="peCancel">Cancel</button>
          <button type="button" class="ws-button" id="peSave" style="background:var(--blue);color:#fff;border-color:var(--blue)">Apply</button>
        </div>
      </div>
    `;
    const d = dlg(`Edit Pattern · ${pat.name}`, wrapEl);
    wrapEl.querySelectorAll('[data-col]').forEach(b => {
      b.onclick = () => {
        pickedColor = b.getAttribute('data-col');
        wrapEl.querySelectorAll('[data-col]').forEach(x => x.classList.toggle('is-on', x === b));
      };
    });
    wrapEl.querySelector('#peCancel').onclick = () => d.close();
    wrapEl.querySelector('#peReset').onclick = () => { d.close(); resetPatternEdit(id); };
    wrapEl.querySelector('#peSave').onclick = () => {
      const nm = wrapEl.querySelector('#peName').value.trim();
      const en = parseFloat(wrapEl.querySelector('#peEntry').value);
      const tg = parseFloat(wrapEl.querySelector('#peTarget').value);
      const stp = parseFloat(wrapEl.querySelector('#peStop').value);
      if (nm) pat.name = nm;
      if (Number.isFinite(en)) { pat.entry = en; pat.breakoutPrice = en; }
      if (Number.isFinite(tg)) pat.target = tg;
      if (Number.isFinite(stp)) pat.stop = stp;
      pat.customColor = pickedColor;
      pat.showZones = wrapEl.querySelector('#peZones').checked;
      evaluateLifecycle(pat, typeof S !== 'undefined' ? S.candles : []);
      persistPatternEdit(pat);
      renderFloatBar(pat);
      requestRedraw();
      const pane = document.getElementById('scannerPane');
      if (pane) renderScanner(pane);
      d.close();
    };
  }

  // ── Scanner Panel & Objects Tree Integration ───────────────────────────────

  function refreshScannerSelection() {
    document.querySelectorAll('#scannerPane [data-pat-id]').forEach(el => {
      el.classList.toggle('is-selected', el.getAttribute('data-pat-id') === state.selectedId);
    });
  }

  function renderScanner(pane) {
    if (!pane) return;
    const all = state.patterns.filter(p => !p.dismissed);
    const dismissedCnt = state.patterns.filter(p => p.dismissed).length;
    const shown = all.filter(p => state.filter === 'all' || (state.filter === 'active_hit' ? p.status !== 'invalidated' : (p.status === 'awaiting' || p.status === 'forming')));

    const header = `
      <div class="pat-scan-bar">
        <div class="pat-scan-chips">
          <button type="button" class="pat-scan-chip ${state.filter === 'active' ? 'is-on' : ''}" data-pf="active">Active</button>
          <button type="button" class="pat-scan-chip ${state.filter === 'active_hit' ? 'is-on' : ''}" data-pf="active_hit">Active + Hit</button>
          <button type="button" class="pat-scan-chip ${state.filter === 'all' ? 'is-on' : ''}" data-pf="all">All (${all.length})</button>
        </div>
        <div style="display:flex;gap:4px;align-items:center">
          <button type="button" class="pat-scan-chip ${typeof S !== 'undefined' && S.showPatterns ? 'is-on' : ''}" data-ptog="global">${typeof S !== 'undefined' && S.showPatterns ? '👁 On Chart' : '🙈 Hidden'}</button>
          ${dismissedCnt > 0 ? `<button type="button" class="pat-scan-chip" data-prestore="1">↺ Restore (${dismissedCnt})</button>` : ''}
        </div>
      </div>`;

    if (!shown.length) {
      pane.innerHTML = header + '<div class="pos-empty">No matching patterns on this view. Try switching filter to "All" or another timeframe.</div>';
    } else {
      const candidate = typeof checkModel === 'function' ? checkModel() : null;
      const ariaDir = candidate?.gates?.dir || 'neutral';
      const cdlesLen = typeof S !== 'undefined' ? S.candles.length : 0;

      pane.innerHTML = header + shown.map(r => {
        const aligned = typeof ariaPatternQualifies === 'function' ? ariaPatternQualifies(r, ariaDir, r.dir, cdlesLen) : false;
        const rrTxt = r.rr ? `1:${r.rr}R` : '—';
        return `
          <div class="pattern-card pat-card-wrap ${r.id === state.selectedId ? 'is-selected' : ''} ${r.hidden ? 'is-hidden-pat' : ''}" data-pat-id="${esc(r.id)}">
            <div style="flex:1;min-width:0">
              <div class="pat-name" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span>${esc(r.name)}</span>
                <span class="pat-st pat-st-${esc(r.status)}">${esc(statusLabel(r.status))}</span>
                ${r.userEdited ? '<span style="font-size:10px;color:var(--blue)">Edited</span>' : ''}
              </div>
              <div class="pat-card-meta">
                <span>Tgt <strong style="color:var(--green)">${fmtPx(r.target)}</strong></span>
                <span>Stop <strong style="color:var(--red)">${fmtPx(r.stop)}</strong></span>
                <span>R:R <strong>${rrTxt}</strong></span>
                <span>Fit ${r.conf}%</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
              ${aligned ? '<span class="pat-aria" title="Qualifies for ARIA Pattern Gate">✓ ARIA</span>' : ''}
              <span class="pat-dir ${esc(r.dir)}">${r.dir === 'bull' ? '▲ Buy' : r.dir === 'bear' ? '▼ Sell' : 'Neutral'}</span>
              <div class="pat-card-acts">
                <button type="button" class="pat-mini-btn" data-pact="eye" data-pid="${esc(r.id)}" title="${r.hidden ? 'Show on chart' : 'Hide from chart'}">${r.hidden ? '🙈' : '👁'}</button>
                <button type="button" class="pat-mini-btn" data-pact="edit" data-pid="${esc(r.id)}" title="Edit pattern">✎</button>
                <button type="button" class="pat-mini-btn" data-pact="del" data-pid="${esc(r.id)}" title="Remove pattern">🗑</button>
              </div>
            </div>
          </div>`;
      }).join('');
    }

    pane.querySelectorAll('[data-pf]').forEach(b => { b.onclick = () => setFilter(b.getAttribute('data-pf')); });
    const gBtn = pane.querySelector('[data-ptog]');
    if (gBtn) gBtn.onclick = () => { const ind = document.getElementById('ind-pat'); if (typeof togPatterns === 'function' && ind) togPatterns(ind); };
    const rBtn = pane.querySelector('[data-prestore]');
    if (rBtn) rBtn.onclick = restoreDismissed;
    pane.querySelectorAll('[data-pat-id]').forEach(card => {
      card.onclick = e => {
        if (e.target.closest('[data-pact]')) return;
        selectPattern(card.getAttribute('data-pat-id'));
      };
    });
    pane.querySelectorAll('[data-pact]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const act = btn.getAttribute('data-pact'), pid = btn.getAttribute('data-pid');
        if (act === 'eye') toggleHidden(pid);
        else if (act === 'edit') openEditDialog(pid);
        else if (act === 'del') removePattern(pid);
      };
    });
  }

  function appendToObjectsDialog(wrapEl, closeDlg) {
    const active = state.patterns.filter(p => !p.dismissed);
    if (!active.length) return;
    const hdr = document.createElement('div');
    hdr.className = 'ws-object-group';
    hdr.textContent = `Auto-detected patterns (${active.length})`;
    wrapEl.appendChild(hdr);

    active.forEach(p => {
      const row = document.createElement('div');
      row.className = 'ws-object' + (p.id === state.selectedId ? ' is-selected' : '');
      row.innerHTML = `
        <button type="button" class="ws-object-name">${esc(p.name)}</button>
        <span class="ws-object-meta"><span class="pat-st pat-st-${esc(p.status)}">${esc(statusLabel(p.status))}</span>Tgt ${fmtPx(p.target)}${p.rr ? ' · ' + p.rr + 'R' : ''}</span>
        <button type="button" class="ws-button dt-ib" data-peye title="${p.hidden ? 'Show' : 'Hide'}">${p.hidden ? '🙈' : '👁'}</button>
        <button type="button" class="ws-button dt-ib" data-plock title="${p.locked ? 'Unlock' : 'Lock'}">${p.locked ? '🔒' : '🔓'}</button>
        <button type="button" class="ws-button dt-ib" data-pedit title="Edit">✎</button>
        <button type="button" class="ws-button dt-ib" data-pdel title="Remove">🗑</button>
      `;
      row.querySelector('.ws-object-name').onclick = () => { selectPattern(p.id); if (closeDlg) closeDlg(); };
      row.querySelector('[data-peye]').onclick = e => { toggleHidden(p.id); e.currentTarget.textContent = p.hidden ? '🙈' : '👁'; };
      row.querySelector('[data-plock]').onclick = e => { toggleLock(p.id); e.currentTarget.textContent = p.locked ? '🔒' : '🔓'; };
      row.querySelector('[data-pedit]').onclick = () => { if (closeDlg) closeDlg(); openEditDialog(p.id); };
      row.querySelector('[data-pdel]').onclick = () => { removePattern(p.id); row.remove(); };
      wrapEl.appendChild(row);
    });
  }

  // ── Attachment & Public API ────────────────────────────────────────────────

  function attach(chart, series) {
    loadPrefs();
    state.chart = chart;
    state.series = series;
    try { series.attachPrimitive(primitive); } catch (_) {}
    ensureOverlayDom();
    const el = chart && chart.chartElement ? chart.chartElement() : null;
    if (el) bindPointerEvents(el);
    if (chart && chart.timeScale) {
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => positionFloatBar());
    }
    state.attached = true;
    requestRedraw();
  }

  function applyTheme() {
    requestRedraw();
  }

  function clear() {
    state.patterns = [];
    state.selectedId = null;
    state.hoverId = null;
    hideFloatBar();
    hideTooltip();
    requestRedraw();
  }

  // Late-deferred auto-attach if CH initialized before patterns-v1.js executed
  if (typeof document !== 'undefined') {
    const tryAutoAttach = () => {
      if (!state.attached && typeof CH !== 'undefined' && CH.ready && CH.chart && CH.candle) {
        attach(CH.chart, CH.candle);
        if (typeof S !== 'undefined' && Array.isArray(S.candles) && S.candles.length >= 20) {
          syncFromCandles(S.candles);
          const sp = document.getElementById('scannerPane');
          if (sp) renderScanner(sp);
        }
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(tryAutoAttach, 150), { once: true });
    else setTimeout(tryAutoAttach, 150);
  }

  return {
    attach,
    syncFromCandles,
    onLiveTick,
    applyTheme,
    clear,
    renderScanner,
    appendToObjectsDialog,
    selectPattern,
    toggleHidden,
    toggleLock,
    removePattern,
    restoreDismissed,
    setFilter,
    openEditDialog,
    getPatterns: () => state.patterns.slice(),
    getSelected: () => state.patterns.find(x => x.id === state.selectedId) || null,
    // Pure exports for unit testing
    _test: {
      calcAtrArray,
      findSwings,
      detectAllPatterns,
      evaluateLifecycle,
      computeRR,
    },
  };
});
