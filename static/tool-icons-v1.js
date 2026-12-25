/* PROTrader's own symbols, one set for the whole app.

   How they stay sharp: every one is drawn on a 28-pixel grid and shown at exactly 28 pixels, with 1-pixel lines whose centres
   sit on half pixels, so each line fills whole pixels and none is smeared over two. Never scale them, and place them on whole
   pixels (.pti in the page's CSS does both).

   How they read: every open ring, or dot in a pattern, is a point you click to place that drawing. */
(function (root) {
  'use strict';
  const n = v => Math.round(v * 100) / 100;
  /** An open ring: a point you click. */
  const ring = (x, y, r = 2) => `M${n(x - r)} ${n(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  const toward = ([x, y], [X, Y], d) => { const l = Math.hypot(X - x, Y - y); return [n(x + (X - x) * d / l), n(y + (Y - y) * d / l)]; };
  /** Straight lines through points; the points named in `at` are rings, and a line stops at the edge of a ring. */
  const way = (p, at = '', shut = false) => {
    const on = i => at.includes(String(i)), c = p.length; let d = '', pen = false;
    for (let i = 0; i < (shut ? c : c - 1); i++) {
      const j = (i + 1) % c, a = on(i) ? toward(p[i], p[j], 2) : p[i], b = on(j) ? toward(p[j], p[i], 2) : p[j];
      if (!pen) d += `M${a[0]} ${a[1]}`; d += `L${b[0]} ${b[1]}`; pen = !on(j);
    }
    return d + (shut && !at ? 'z' : '') + p.map((q, i) => on(i) ? ring(...q) : '').join('');
  };
  /** Part of an ellipse from one angle to another (0 is right, 90 is up), open where a ring sits on it. */
  const oval = (cx, cy, rx, ry, from = 0, to = 360, rings = []) => {
    const pt = a => [cx + rx * Math.cos(a * Math.PI / 180), cy - ry * Math.sin(a * Math.PI / 180)], cuts = [];
    for (const g of rings) { const q = pt(g); let w = 0; while (w < 90 && Math.hypot(pt(g + w)[0] - q[0], pt(g + w)[1] - q[1]) < 2) w += 0.25; cuts.push([g - w, g + w]); }
    let runs = [[from, to]];
    for (const [a, b] of cuts) for (const k of [-360, 0, 360]) runs = runs.flatMap(([s, e]) => b + k <= s || a + k >= e ? [[s, e]] : [[s, a + k], [b + k, e]].filter(([u, v]) => v - u > 0.01));
    return runs.map(([s, e]) => { const parts = Math.ceil((e - s) / 120), a = pt(s); let d = `M${n(a[0])} ${n(a[1])}`; for (let i = 1; i <= parts; i++) { const b = pt(s + (e - s) * i / parts); d += `A${rx} ${ry} 0 0 0 ${n(b[0])} ${n(b[1])}`; } return d; }).join('') + rings.map(g => ring(...pt(g))).join('');
  };
  const plot = (f, a, b, step = 1) => { let d = ''; for (let x = a; x <= b + 1e-6; x += step) d += `${d ? 'L' : 'M'}${n(x)} ${n(f(x))}`; return d; };
  const star = (cx, cy, R, r) => { let d = ''; for (let i = 0; i < 10; i++) { const a = (i * 36 - 90) * Math.PI / 180, q = i % 2 ? r : R; d += `${d ? 'L' : 'M'}${n(cx + q * Math.cos(a))} ${n(cy + q * Math.sin(a))}`; } return d + 'z'; };
  const gear = (cx, cy, R, r, teeth = 8) => { let d = ''; const w = 360 / teeth; for (let i = 0; i < teeth; i++) for (const [o, q] of [[-0.3, r], [-0.19, R], [0.19, R], [0.3, r]]) { const a = ((i + o) * w - 90) * Math.PI / 180, k = q === R ? q / Math.cos(o * w * Math.PI / 180) : q; d += `${d ? 'L' : 'M'}${n(cx + k * Math.cos(a))} ${n(cy + k * Math.sin(a))}`; } return d + 'z'; };   // flat tips, so the four straight ones fill whole pixels
  /** line: the drawing. x: d dashed, t tinted area, f filled, g green area, r red area, p pattern points. */
  const once = d => { const seen = new Set(); return d.replace(/M[\d.]+ [\d.]+a2 2 0 1 0 4 0a2 2 0 1 0 -4 0/g, m => seen.has(m) ? '' : (seen.add(m), m)); };   // lines that share a point draw its ring once
  const svg = (line, x = {}) => `<svg class="pti" viewBox="0 0 28 28" aria-hidden="true">${x.g ? `<path class="g" d="${x.g}"/>` : ''}${x.r ? `<path class="r" d="${x.r}"/>` : ''}${x.t ? `<path class="t" d="${x.t}"/>` : ''}<path d="${once(line)}"/>${x.d ? `<path class="d" d="${x.d}"/>` : ''}${x.f || x.p ? `<path class="f" d="${(x.f || '') + (x.p || []).map(([a, b]) => ring(a, b, 1.5)).join('')}"/>` : ''}</svg>`;
  const pattern = (p, d = '') => svg(way(p), {p, d});
  const c = 14.5;      // the middle

  const tool = {
    // lines
    'trend-line': svg(way([[6.5, 21.5], [21.5, 6.5]], '01')),
    'ray': svg(way([[5.5, 22.5], [14.5, 13.5], [24.5, 3.5]], '01')),
    'info-line': svg(way([[5.5, 20.5], [20.5, 5.5]], '01') + 'M14.5 15.5H24.5V23.5H14.5zM17.5 18.5H21.5M17.5 20.5H21.5'),
    'extended-line': svg(way([[3.5, 24.5], [9.5, 18.5], [18.5, 9.5], [24.5, 3.5]], '12')),
    'trend-angle': svg(way([[5.5, 21.5], [17.5, 6.5]], '01') + 'M7.5 21.5H24.5' + oval(5.5, 21.5, 11, 11, 0, 51.3)),
    'horizontal-line': svg(way([[3.5, c], [c, c], [25.5, c]], '1')),
    'horizontal-ray': svg(way([[5.5, c], [25.5, c]], '0')),
    'vertical-line': svg(way([[c, 3.5], [c, c], [c, 25.5]], '1')),
    'cross-line': svg(way([[3.5, c], [c, c], [25.5, c]], '1') + 'M14.5 3.5V12.5M14.5 16.5V25.5'),
    'parallel-channel': svg(way([[5.5, 15.5], [15.5, 5.5]], '01') + way([[10.5, 24.5], [17.5, 17.5], [24.5, 10.5]], '1'), {d: 'M8.5 19.5L19.5 8.5'}),
    'regression-trend': svg(way([[4.5, 18.5], [23.5, 9.5]], '01'), {d: 'M4.5 12.5L23.5 3.5M4.5 24.5L23.5 15.5'}),
    'flat-top-bottom': svg(way([[3.5, 6.5], [c, 6.5], [25.5, 6.5]], '1') + way([[5.5, 22.5], [22.5, 14.5]], '01')),
    'disjoint-channel': svg(way([[5.5, 11.5], [22.5, 5.5]], '01') + way([[3.5, 16.5], [22.5, 22.5]], '1')),
    // Fibonacci and Gann
    'fib-retracement': svg('M3.5 5.5H20.5M3.5 10.5H24.5M3.5 14.5H24.5M3.5 18.5H24.5M7.5 23.5H24.5' + ring(22.5, 5.5) + ring(5.5, 23.5), {t: 'M3.5 14.5H24.5V18.5H3.5z'}),
    'trend-based-fib-extension': svg(way([[4.5, 23.5], [9.5, 12.5], [14.5, 19.5]], '012') + 'M15.5 4.5H25.5M15.5 8.5H25.5M15.5 12.5H25.5'),
    'fib-channel': svg(way([[4.5, 14.5], [14.5, 4.5]], '01') + way([[11.5, 24.5], [18.5, 17.5], [24.5, 11.5]], '1') + 'M6.5 18.5L18.5 6.5M8.5 22.5L22.5 8.5'),
    'fib-time-zone': svg(way([[5.5, 4.5], [5.5, 22.5]], '1') + way([[11.5, 4.5], [11.5, 22.5]], '1') + 'M16.5 4.5V24.5M24.5 4.5V24.5'),
    'fib-speed-resistance-fan': svg(way([[5.5, 22.5], [21.5, 6.5]], '01') + way([[5.5, 22.5], [25.5, 14.5]], '0') + way([[5.5, 22.5], [13.5, 2.5]], '0')),
    'trend-based-fib-time': svg(way([[4.5, 21.5], [8.5, 9.5], [13.5, 18.5]], '012') + 'M17.5 4.5V24.5M20.5 4.5V24.5M25.5 4.5V24.5'),
    'fib-circles': svg(oval(c, c, 10, 10, 0, 360, [45]) + oval(c, c, 6, 6) + ring(c, c)),
    'fib-spiral': svg('M11.5 11.5a1.5 1.5 0 0 1 1.5 1.5a2.5 2.5 0 0 1-2.5 2.5a4 4 0 0 1-4-4a6.5 6.5 0 0 1 6.5-6.5a10.5 10.5 0 0 1 10.5 10.5a16 16 0 0 1-2.1 6.2' + ring(20.4, 23.5), {p: [[10.8, 12.4]]}),
    'fib-speed-resistance-arcs': svg(way([[5.5, 22.5], [18.94, 9.06]], '01') + oval(5.5, 22.5, 7, 7, 0, 90) + oval(5.5, 22.5, 13, 13, 0, 90) + oval(5.5, 22.5, 19, 19, 0, 90, [45]).replace(ring(18.94, 9.06), '')),
    'fib-wedge': svg(way([[21.5, 5.5], [5.5, 21.5], [23.5, 21.5]], '012') + oval(5.5, 21.5, 8, 8, 0, 45) + oval(5.5, 21.5, 13, 13, 0, 45)),
    'pitchfan': svg(way([[20.5, 5.5], [5.5, c], [20.5, 23.5]], '012') + 'M7.5 14.5H25.5', {d: 'M20.5 8.5V20.5'}),
    'gann-box': svg(way([[5.5, 22.5], [5.5, 5.5], [22.5, 5.5], [22.5, 22.5]], '02', true), {d: 'M11.5 6.5V22.5M16.5 6.5V22.5M6.5 11.5H22.5M6.5 16.5H22.5'}),
    'gann-square-fixed': svg(way([[5.5, 22.5], [5.5, 5.5], [22.5, 5.5], [22.5, 22.5]], '02', true) + way([[5.5, 22.5], [22.5, 5.5]], '01').replace(ring(5.5, 22.5), '').replace(ring(22.5, 5.5), '')),
    'gann-square': svg(way([[5.5, 22.5], [5.5, 5.5], [22.5, 5.5], [22.5, 22.5]], '02', true) + oval(5.5, 22.5, 17, 17, 0, 90) + oval(5.5, 22.5, 9, 9, 0, 90)),
    'gann-fan': svg(way([[5.5, 22.5], [17.5, 10.5], [24.5, 3.5]], '01') + way([[5.5, 22.5], [25.5, 12.5]], '0') + way([[5.5, 22.5], [15.5, 2.5]], '0') + 'M7.5 22.5H25.5M5.5 20.5V2.5'),
    'pitchfork': svg(way([[4.5, c], [25.5, c]], '0') + way([[11.5, 6.5], [25.5, 6.5]], '0') + way([[11.5, 22.5], [25.5, 22.5]], '0') + 'M11.5 8.5V20.5'),
    'schiff-pitchfork': svg(way([[4.5, 6.5], [11.5, 6.5]], '0').replace(/M[\d.]+ [\d.]+L[\d.]+ [\d.]+/, '') + way([[14.5, 6.5], [25.5, 6.5]], '0') + way([[14.5, 22.5], [25.5, 22.5]], '0') + 'M14.5 8.5V20.5M4.5 14.5H25.5', {d: 'M4.5 9.5V14.5'}),
    'modified-schiff-pitchfork': svg(ring(4.5, 20.5) + way([[14.5, 6.5], [25.5, 6.5]], '0') + way([[14.5, 22.5], [25.5, 22.5]], '0') + 'M14.5 8.5V20.5M9.5 14.5H25.5', {d: 'M6.5 18.5L9.5 14.5'}),
    'inside-pitchfork': svg(way([[4.5, c], [25.5, c]], '0') + ring(11.5, 6.5) + ring(11.5, 22.5) + 'M11.5 8.5V20.5M11.5 10.5H25.5M11.5 18.5H25.5'),
    // shapes
    'rectangle': svg(way([[5.5, 21.5], [5.5, 7.5], [22.5, 7.5], [22.5, 21.5]], '02', true)),
    'rotated-rectangle': svg(way([[4.5, 14.5], [13.5, 5.5], [23.5, 15.5], [14.5, 24.5]], '012', true)),
    'circle': svg(oval(c, c, 9, 9, 0, 360, [0]) + ring(c, c)),
    'ellipse': svg(oval(c, c, 10, 6, 0, 360, [0, 90, 180])),
    'triangle': svg(way([[5.5, 21.5], [c, 5.5], [23.5, 21.5]], '012', true)),
    'arc': svg(oval(c, 17.5, 9, 9, 0, 180, [0, 90, 180])),
    'curve': svg('M5.8 19.5C7 11.5 12.5 7.5 20.5 7.4' + ring(5.5, 21.5) + ring(22.5, 7.5)),
    'double-curve': svg('M6 18.6C8 9 12 7 14.5 14.5S21 20 23 10.4' + ring(5.5, 20.5) + ring(23.5, 8.5)),
    'polyline': svg(way([[5.5, 18.5], [10.5, 6.5], [22.5, 9.5], [18.5, 22.5]], '0123', true)),
    'path': svg(way([[4.5, 21.5], [10.5, 11.5], [16.5, 17.5], [24.5, 5.5]], '012') + 'M18.5 5.5H24.5V11.5'),
    'brush': svg('M4.5 22.5c4.5.5 5.5-3 5-6.5s1.5-7 4.5-5-1 8 2.5 8.5 3.5-9.5 8-12.5'),
    'highlighter': svg('M11.5 12.5L18.5 4.5L24.5 9.5L17.5 17.5zM11.5 12.5L9.5 18.5L11.5 19.5L17.5 17.5M4.5 23.5H24.5', {t: 'M4.5 20.5H24.5V23.5H4.5z'}),
    'arrow': svg(way([[6.5, 21.5], [22.5, 5.5]], '0') + 'M14.5 5.5H22.5V13.5'),
    'arrow-marker': svg('M5.5 18.5L13.5 10.5L10.5 7.5H21.5V18.5L18.5 15.5L10.5 23.5z'),
    'arrow-mark-up': svg('M14.5 4.5L22.5 13.5H17.5V23.5H11.5V13.5H6.5z'),
    'arrow-mark-down': svg('M14.5 24.5L22.5 15.5H17.5V5.5H11.5V15.5H6.5z'),
    'sector': svg(way([[5.5, 5.5], [5.5, 22.5], [22.5, 22.5]], '012') + oval(5.5, 22.5, 17, 17, 6.75, 83.25)),
    // text
    'text': svg('M6.5 9.5V5.5H22.5V9.5M14.5 5.5V23.5M11.5 23.5H17.5'),
    'note': svg('M6.5 4.5H17.5L22.5 9.5V24.5H6.5zM17.5 4.5V9.5H22.5M10.5 13.5H18.5M10.5 16.5H18.5M10.5 19.5H15.5'),
    'pin': svg('M14.5 25C10 19 7.5 15.5 7.5 11.5a7 7 0 0 1 14 0C21.5 15.5 19 19 14.5 25z' + ring(c, 11.5)),
    'comment': svg('M4.5 5.5H24.5V19.5H13.5L8.5 24.5V19.5H4.5zM9.5 10.5H19.5M9.5 14.5H16.5'),
    'callout': svg('M9.5 4.5H24.5V14.5H9.5zM13.5 9.5H20.5' + way([[5.5, 22.5], [11.5, 14.5]], '0')),
    'price-label': svg('M4.5 9.5H18.5L23.5 14.5L18.5 19.5H4.5zM8.5 14.5H15.5'),
    'price-note': svg(way([[5.5, 21.5], [13.5, 13.5]], '01') + 'M15.5 13.5V5.5H25.5V13.5zM18.5 9.5H22.5', {d: 'M9.5 21.5H25.5'}),
    'signpost': svg('M14.5 4.5V6.5M14.5 14.5V24.5M10.5 24.5H18.5M5.5 6.5H20.5L24.5 10.5L20.5 14.5H5.5z'),
    'flag-mark': svg('M7.5 25.5V4.5H22.5L18.5 9.5L22.5 14.5H7.5'),
    'table': svg('M4.5 6.5H24.5V22.5H4.5zM4.5 11.5H24.5M4.5 16.5H24.5M11.5 6.5V22.5M17.5 6.5V22.5', {t: 'M4.5 6.5H24.5V11.5H4.5z'}),
    // patterns
    'xabcd-pattern': pattern([[4.5, 21.5], [8.5, 6.5], [c, 16.5], [19.5, 8.5], [24.5, 22.5]], 'M4.5 21.5L14.5 16.5L24.5 22.5'),
    'cypher-pattern': pattern([[4.5, 20.5], [8.5, 9.5], [13.5, 16.5], [20.5, 4.5], [24.5, 21.5]], 'M8.5 9.5L20.5 4.5M4.5 20.5L24.5 21.5'),
    'abcd-pattern': pattern([[4.5, 21.5], [10.5, 8.5], [17.5, 18.5], [24.5, 5.5]], 'M4.5 21.5L17.5 18.5M10.5 8.5L24.5 5.5'),
    'triangle-pattern': pattern([[4.5, 5.5], [9.5, 22.5], [15.5, 9.5], [20.5, 18.5]], 'M4.5 5.5L25.5 13.5M9.5 22.5L25.5 16.5'),
    'three-drives-pattern': pattern([[3.5, 23.5], [7.5, 15.5], [10.5, 19.5], [14.5, 10.5], [17.5, 14.5], [21.5, 5.5], [25.5, 10.5]]),
    'head-and-shoulders': pattern([[3.5, 23.5], [7.5, 12.5], [10.5, 18.5], [c, 5.5], [18.5, 18.5], [21.5, 12.5], [25.5, 23.5]], 'M3.5 18.5H25.5'),
    'elliott-impulse': pattern([[3.5, 23.5], [7.5, 14.5], [11.5, 19.5], [16.5, 7.5], [20.5, 13.5], [24.5, 4.5]]),
    'elliott-correction': pattern([[4.5, 5.5], [11.5, 19.5], [17.5, 11.5], [24.5, 23.5]]),
    'elliott-triangle': pattern([[3.5, 4.5], [7.5, 23.5], [12.5, 8.5], [17.5, 20.5], [21.5, 11.5], [25.5, 16.5]]),
    'elliott-double-combo': pattern([[4.5, 6.5], [11.5, 14.5], [16.5, 9.5], [24.5, 22.5]], 'M11.5 14.5L24.5 22.5'),
    'elliott-triple-combo': pattern([[3.5, 4.5], [8.5, 13.5], [11.5, 8.5], [16.5, 18.5], [19.5, 13.5], [24.5, 23.5]]),
    'cyclic-lines': svg(way([[5.5, 4.5], [5.5, 22.5]], '1') + way([[11.5, 4.5], [11.5, 22.5]], '1') + 'M17.5 4.5V24.5M23.5 4.5V24.5'),
    'time-cycles': svg(oval(9.5, 19.5, 5, 5, 0, 180, [180, 0]) + oval(19.5, 19.5, 5, 5, 0, 157), {d: 'M4.5 24.5H24.5'}),
    'sine-line': svg(plot(x => c - 7 * Math.sin((x - 3.5) * Math.PI / 11), 3.5, 25.5, 0.5), {p: [[9, 7.5], [20, 21.5]]}),
    // prediction and measuring
    'long-position': svg(way([[24.5, 16.5], [5.5, 16.5]], '1') + 'M5.5 14.5V4.5H24.5V23.5H5.5V18.5M15.5 13.5V7.5M12.5 10.5L15.5 7.5L18.5 10.5', {g: 'M5.5 4.5H24.5V16.5H5.5z', r: 'M5.5 16.5H24.5V23.5H5.5z'}),
    'short-position': svg(way([[24.5, 11.5], [5.5, 11.5]], '1') + 'M5.5 9.5V4.5H24.5V23.5H5.5V13.5M15.5 14.5V20.5M12.5 17.5L15.5 20.5L18.5 17.5', {r: 'M5.5 4.5H24.5V11.5H5.5z', g: 'M5.5 11.5H24.5V23.5H5.5z'}),
    'position-forecast': svg(way([[5.5, 22.5], [16.5, 11.5]], '01') + 'M20.5 3.5H24.5V7.5', {d: 'M18.5 9.5L24.5 3.5M16.5 15.5V24.5M4.5 11.5H13.5'}),
    'bar-pattern': svg('M7.5 8.5V22.5M4.5 19.5H7.5M7.5 11.5H10.5M14.5 4.5V18.5M11.5 14.5H14.5M14.5 7.5H17.5M21.5 9.5V24.5M18.5 12.5H21.5M21.5 20.5H24.5'),
    'ghost-feed': svg('M4.5 10.5H9.5V19.5H4.5zM7.5 6.5V10.5M7.5 19.5V23.5', {d: 'M12.5 6.5H17.5V15.5H12.5zM15.5 3.5V6.5M15.5 15.5V19.5M20.5 9.5H25.5V17.5H20.5zM23.5 5.5V9.5M23.5 17.5V21.5'}),
    'price-range': svg(way([[24.5, 5.5], [5.5, 5.5]], '1') + way([[4.5, 23.5], [23.5, 23.5]], '1') + 'M14.5 20.5V8.5M11.5 11.5L14.5 8.5L17.5 11.5'),
    'date-range': svg(way([[5.5, 4.5], [5.5, 23.5]], '1') + way([[23.5, 24.5], [23.5, 5.5]], '1') + 'M8.5 14.5H20.5M17.5 11.5L20.5 14.5L17.5 17.5'),
    'date-and-price-range': svg(way([[5.5, 23.5], [5.5, 5.5], [23.5, 5.5], [23.5, 23.5]], '02', true) + 'M9.5 14.5H19.5M17.5 12.5L19.5 14.5L17.5 16.5M14.5 19.5V9.5M12.5 11.5L14.5 9.5L16.5 11.5'),
    'anchored-vwap': svg('M7.3 19.6C11.5 17.5 11.5 11.5 16.5 10.5S22 10.5 25.5 7.5' + ring(5.5, 20.5), {d: 'M9.5 13.5C11.5 8 15.5 6 24.5 3.5M10.5 23C15 21 15.5 16.5 25.5 14.5'}),
    'fixed-range-volume-profile': svg(way([[5.5, 4.5], [5.5, 23.5]], '1') + way([[23.5, 24.5], [23.5, 5.5]], '1'), {f: 'M6 6h6v2H6zM6 9h9v2H6zM6 12h13v2H6zM6 15h8v2H6zM6 18h5v2H6z'}),
    'anchored-volume-profile': svg(way([[5.5, 3.5], [5.5, 23.5]], '1') + 'M7.5 23.5H25.5', {f: 'M6 5h7v2H6zM6 8h12v2H6zM6 11h17v2H6zM6 14h11v2H6zM6 17h6v2H6z'}),
    'font-icon': svg(oval(c, c, 10, 10) + 'M10.5 17.5C12.5 20 16.5 20 18.5 17.5', {f: ring(11, 12, 1) + ring(18, 12, 1)}),
  };

  const ui = {
    cursor: svg('M14.5 3.5V10.5M14.5 18.5V25.5M3.5 14.5H10.5M18.5 14.5H25.5', {f: ring(c, c, 1.5)}),
    lines: tool['trend-line'], fib: tool['fib-retracement'], shapes: tool.rectangle, text: tool.text, patterns: tool['xabcd-pattern'], measure: tool['long-position'], smile: tool['font-icon'],
    ruler: svg('M3.5 10.5H25.5V19.5H3.5zM7.5 10.5V13.5M11.5 10.5V15.5M15.5 10.5V13.5M19.5 10.5V15.5M22.5 10.5V13.5'),
    magnet: svg('M6.5 5.5H11.5V14.5a3 3 0 0 0 6 0V5.5H22.5V14.5a8 8 0 0 1-16 0zM6.5 9.5H11.5M17.5 9.5H22.5', {t: 'M6.5 5.5H11.5V9.5H6.5zM17.5 5.5H22.5V9.5H17.5z'}),
    stay: svg('M5.5 23.5L6.5 18.5L19.5 5.5L23.5 9.5L10.5 22.5zM16.5 8.5L20.5 12.5M6.5 18.5L10.5 22.5'),
    lock: svg('M7.5 12.5H21.5V23.5H7.5zM10.5 12.5V9.5a4 4 0 0 1 8 0V12.5M14.5 16.5V19.5'),
    unlock: svg('M7.5 12.5H21.5V23.5H7.5zM10.5 12.5V8.5a4 4 0 0 1 7.8-1.2M14.5 16.5V19.5'),
    eye: svg('M3.5 14.5C7 9.5 10.5 7.5 14.5 7.5S22 9.5 25.5 14.5C22 19.5 18.5 21.5 14.5 21.5S7 19.5 3.5 14.5z' + ring(c, c, 3)),
    eyeOff: svg('M3.5 14.5C7 9.5 10.5 7.5 14.5 7.5S22 9.5 25.5 14.5C22 19.5 18.5 21.5 14.5 21.5S7 19.5 3.5 14.5zM6.5 23.5L22.5 5.5'),
    trash: svg('M6.5 8.5H22.5M11.5 8.5V5.5H17.5V8.5M8.5 8.5V23.5H20.5V8.5M12.5 12.5V19.5M16.5 12.5V19.5'),
    undo: svg('M10.5 6.5L5.5 11.5L10.5 16.5M5.5 11.5H17.5a5.5 5.5 0 0 1 0 11H11.5'),
    redo: svg('M18.5 6.5L23.5 11.5L18.5 16.5M23.5 11.5H11.5a5.5 5.5 0 0 0 0 11H17.5'),
    tree: svg('M14.5 4.5L24.5 9.5L14.5 14.5L4.5 9.5zM4.5 14.5L14.5 19.5L24.5 14.5M4.5 19.5L14.5 24.5L24.5 19.5'),
    gear: svg(gear(c, c, 10, 7.5) + ring(c, c, 3)),
    clone: svg('M10.5 10.5H23.5V23.5H10.5zM10.5 18.5H5.5V5.5H18.5V10.5'),
    star: svg(star(c, 15.2, 10, 4.2)), starOn: svg(star(c, 15.2, 10, 4.2), {f: star(c, 15.2, 10, 4.2)}),
    ticket: svg('M4.5 7.5H24.5V21.5H4.5zM4.5 12.5H24.5M8.5 17.5H13.5'),
    close: svg('M8.5 8.5L20.5 20.5M20.5 8.5L8.5 20.5'),
    bell: svg('M7.5 20.5V13.5a7 7 0 0 1 14 0V20.5L23.5 22.5H5.5zM12.5 25.5H16.5M14.5 6.5V4.5'),
    front: svg('M10.5 10.5H23.5V23.5H10.5zM10.5 17.5H5.5V5.5H17.5V10.5', {t: 'M10.5 10.5H23.5V23.5H10.5z'}),
    back: svg('M18.5 10.5V5.5H5.5V18.5H10.5M10.5 10.5H23.5V23.5H10.5z', {t: 'M5.5 5.5H18.5V10.5H10.5V18.5H5.5z'}),
    more: svg('', {f: ring(7.5, c, 1.5) + ring(c, c, 1.5) + ring(21.5, c, 1.5)}),
    search: svg(oval(12.5, 12.5, 7, 7) + 'M17.5 17.5L23.5 23.5'),
    alert: svg(oval(c, 15.5, 8, 8) + 'M14.5 11.5V15.5H18M4.5 9.5L9 5.5M24.5 9.5L20 5.5'),
  };

  // the bar on the far left and the top bar
  const nav = {
    markets: svg(oval(c, c, 10, 10) + oval(c, c, 4.5, 10) + 'M4.5 14.5H24.5'),
    analysis: svg('M4.5 4.5V23.5H24.5M8.5 18.5L12.5 12.5L16.5 15.5L23.5 6.5'),
    positions: svg('M4.5 9.5H24.5V22.5H4.5zM10.5 9.5V5.5H18.5V9.5M4.5 14.5H12.5M16.5 14.5H24.5M12.5 12.5H16.5V16.5H12.5z'),
    tools: ui.stay,
    day: svg('M5.5 7.5H23.5V23.5H5.5zM5.5 11.5H23.5M10.5 4.5V9.5M18.5 4.5V9.5M10.5 17.5L13.5 20.5L18.5 14.5'),
    portfolio: svg(oval(13.5, 15.5, 9, 9, 90, 360) + 'M13.5 6.5V15.5H22.5M17.5 3.5a8 8 0 0 1 8 8H17.5z'),
    timeframes: svg('M4.5 5.5H24.5V23.5H4.5zM4.5 11.5H24.5M4.5 17.5H24.5M11.5 5.5V23.5'),
    learn: svg('M14.5 6.5L26 11.5L14.5 16.5L3 11.5zM7.5 13.5V19.5C9.5 23 19.5 23 21.5 19.5V13.5M25.5 11.5V19.5'),
    apex: svg('M15.5 3.5L6.5 15.5H13.5L12.5 25.5L21.5 12.5H14.5z'),
    community: svg('M4.5 5.5H19.5V15.5H11.5L7.5 19.5V15.5H4.5zM22.5 10.5H24.5V20.5H21.5V24.5L17.5 20.5H12.5V18.5'),
    prop: svg('M14.5 3.5L23.5 6.5V14.5C23.5 19.5 19.5 23.5 14.5 25.5C9.5 23.5 5.5 19.5 5.5 14.5V6.5zM10.5 14.5L13.5 17.5L18.5 11.5'),
    news: svg('M4.5 5.5H20.5V23.5H4.5zM20.5 10.5H24.5V21.5a2 2 0 0 1-4 0M8.5 9.5H16.5M8.5 13.5H16.5M8.5 16.5H16.5M8.5 19.5H13.5'),
    theme: svg(oval(c, c, 4, 4) + 'M14.5 3.5V6.5M14.5 22.5V25.5M3.5 14.5H6.5M22.5 14.5H25.5M6.7 6.7L8.8 8.8M20.2 20.2L22.3 22.3M6.7 22.3L8.8 20.2M20.2 8.8L22.3 6.7'),
    moon: svg('M23.5 17.5A10 10 0 1 1 11.5 5.5A8.5 8.5 0 0 0 23.5 17.5z'),
    help: svg(oval(c, c, 10, 10) + 'M11.5 11.5a3 3 0 1 1 4.3 2.7c-.9.4-1.3 1-1.3 1.8V17', {f: ring(c, 19.5, 1)}),
    focus: svg('M4.5 10.5V4.5H10.5M18.5 4.5H24.5V10.5M24.5 18.5V24.5H18.5M10.5 24.5H4.5V18.5'),
    settings: ui.gear,
    voice: svg('M11.5 6.5a3 3 0 0 1 6 0V13.5a3 3 0 0 1-6 0zM7.5 13.5a7 7 0 0 0 14 0M14.5 20.5V24.5M10.5 24.5H18.5'),
    bell: ui.bell,
    account: svg(oval(c, 9.5, 5, 5) + 'M4.5 24.5C5.5 19.5 9.5 17.5 14.5 17.5S23.5 19.5 24.5 24.5'),
    layout: svg('M4.5 6.5H24.5V22.5H4.5z'),
    chart: svg('M5.5 9.5H9.5V19.5H5.5zM7.5 5.5V9.5M7.5 19.5V23.5M12.5 12.5H16.5V20.5H12.5zM14.5 8.5V12.5M14.5 20.5V24.5M19.5 7.5H23.5V15.5H19.5zM21.5 3.5V7.5M21.5 15.5V19.5'),
    stats: svg('M5.5 24.5V15.5M11.5 24.5V6.5M17.5 24.5V10.5M23.5 24.5V18.5'),
    hub: svg('M5.5 5.5H12.5V12.5H5.5zM16.5 5.5H23.5V12.5H16.5zM5.5 16.5H12.5V23.5H5.5zM16.5 16.5H23.5V23.5H16.5z'),
    quick: null, indicators: svg('M4.5 18.5C8 18.5 8 9.5 11.5 9.5S15 19.5 18.5 19.5 21.5 11.5 24.5 11.5', {d: 'M4.5 14.5H24.5'}),
    replay: svg('M12.5 8.5L5.5 14.5L12.5 20.5zM21.5 8.5L14.5 14.5L21.5 20.5zM24.5 8.5V20.5'),
    snapshot: svg('M4.5 9.5H9.5L11.5 6.5H17.5L19.5 9.5H24.5V22.5H4.5z' + oval(c, 15.5, 4, 4)),
  };
  nav.quick = nav.apex;

  // for small places (beside a name, in a corner): drawn on an 18-pixel grid and shown at 18 pixels
  const small = (line, x = {}) => svg(line, x).replace('class="pti" viewBox="0 0 28 28"', 'class="pti s" viewBox="0 0 18 18"');
  const mini = {
    star: small(star(9, 9.6, 7, 2.9)), close: small('M5.5 5.5L12.5 12.5M12.5 5.5L5.5 12.5'), search: small(oval(7.5, 7.5, 4, 4) + 'M10.5 10.5L14.5 14.5'),
    stay: small('M3.5 14.5L4.5 11.5L12.5 3.5L14.5 5.5L6.5 13.5zM10.5 5.5L12.5 7.5'), expand: small('M3.5 7.5V3.5H7.5M3.5 3.5L7.5 7.5M10.5 3.5H14.5V7.5M14.5 3.5L10.5 7.5M14.5 10.5V14.5H10.5M14.5 14.5L10.5 10.5M7.5 14.5H3.5V10.5M3.5 14.5L7.5 10.5'),
    shrink: small('M7.5 3.5V7.5H3.5M7.5 7.5L3.5 3.5M14.5 7.5H10.5V3.5M10.5 7.5L14.5 3.5M10.5 14.5V10.5H14.5M10.5 10.5L14.5 14.5M3.5 10.5H7.5V14.5M7.5 10.5L3.5 14.5'), trash: small('M4.5 5.5H13.5M7.5 5.5V3.5H10.5V5.5M5.5 5.5V14.5H12.5V5.5M8.5 8.5V11.5M10.5 8.5V11.5'),
  };
  /** A symbol for the bar on the far left. */
  const rail = k => nav[k].replace('class="pti"', 'class="ws-ico pti"');
  root.PTI = {tool, ui, nav, mini, rail};
})(typeof window !== 'undefined' ? window : globalThis);
