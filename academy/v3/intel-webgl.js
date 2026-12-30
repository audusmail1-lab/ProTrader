/* ═══════════════════════════════════════════════════════
   Pro Trader Academy — GPU-Accelerated WebGL2 Intelligence Engine
   3 Completely Distinct Sculptures:
     0 · ARIA     — 3D Magnetic Torus-Field & 10-Gate Neural Singularity
     1 · ORACLE   — Basira-Caliber 4-TF Billowing Silk-Ribbon Manifold
     2 · SENTINEL — 3D Orbital Celestial Telemetry Globe + Scan Wave
   Zero external dependencies · Additive Gaussian optical silk
   ═══════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CAM_Z = 4.45;
  const FOV_SCALE = 1.24;

  // Exact shared JS projection matching the GLSL vertex shader (0.0px drift)
  function projectPoint(x, y, z, w, h, yaw, pitch, modeIdx) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = x * cy - z * sy;
    const z1 = x * sy + z * cy;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const d = CAM_Z + z2;
    const baseFov = Math.min(w, h) * (modeIdx === 1 ? 1.18 : FOV_SCALE);
    const sc = baseFov / Math.max(1.2, d);
    return {
      x: w * 0.5 + x1 * sc,
      y: h * (modeIdx === 1 ? 0.525 : 0.505) + y2 * sc,
      z: z2,
      s: sc / (baseFov / CAM_Z),
    };
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('Intel WebGL2 shader error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Intel WebGL2 link error:', gl.getProgramInfoLog(prog));
      return null;
    }
    return prog;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Soft circular Gaussian glow particle shaders
  const PT_VS = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aCol;
  layout(location = 2) in float aSize;
  layout(location = 3) in float aAlpha;
  layout(location = 4) in vec2 aMeta; // extra parametric coords (u,v or lon,lat or angle,sheet)

  uniform float uYaw;
  uniform float uPitch;
  uniform float uTime;
  uniform float uDpr;
  uniform vec2 uRes;
  uniform int uMode;       // 0=aria, 1=oracle, 2=sentinel
  uniform float uAligned;  // 1.0 aligned, 0.0 waiting

  out vec3 vCol;
  out float vAlpha;

  void main() {
    vec3 p = aPos;
    vec3 col = aCol;
    float alpha = aAlpha;
    float size = aSize;

    if (uMode == 0) {
      // ARIA: swirling tokamak helical magnetic torus-field
      float spin = aMeta.y > 0.5 ? uTime * 0.24 : -uTime * 0.16;
      float cs = cos(spin), sn = sin(spin);
      vec3 rot = vec3(p.x * cs - p.z * sn, p.y, p.x * sn + p.z * cs);
      float breathe = 1.0 + 0.032 * sin(uTime * 1.4 + aMeta.x * 3.0);
      p = rot * breathe;
      float pulse = 0.78 + 0.22 * sin(uTime * 2.2 + aMeta.x * 6.0);
      alpha *= pulse;
      if (uAligned < 0.5 && aMeta.y < 0.5) {
        col = mix(col, vec3(0.96, 0.72, 0.26), 0.42);
      }
    } else if (uMode == 1) {
      // ORACLE: billowing 3-wing Basira-caliber silk-ribbon manifold
      float u = aMeta.x;
      float v = aMeta.y;
      float pinch = 0.26 + 0.74 * abs(u);
      float wave1 = sin(u * 3.2 + uTime * 0.58 + p.z * 1.15) * 0.20;
      float wave2 = cos(v * 2.8 - uTime * 0.42 + u * 1.6) * 0.11;
      p.y += (wave1 + wave2) * pinch;
      p.z += sin(u * 2.4 + uTime * 0.35 + v * 1.4) * 0.09;
      alpha *= 0.86 + 0.14 * sin(u * 6.0 + uTime * 1.3 + v * 3.0);
      if (uAligned < 0.5) {
        col = mix(col, vec3(0.96, 0.72, 0.26), 0.30);
      }
    } else {
      // SENTINEL: tilted 3D dotted globe + sweeping meridian volumetric scan wave
      float lon = aMeta.x;
      float lat = aMeta.y;
      float isBelt = size > 2.6 ? 1.0 : 0.0;
      float scanLon = mod(uTime * 0.82, 6.2831853) - 3.1415926;
      float dLon = abs(atan(sin(lon - scanLon), cos(lon - scanLon)));
      float sweep = exp(-dLon * dLon * 12.0);
      // Excluded 15m FX longitude wedge (crimson tint)
      float isExcluded = smoothstep(0.45, 0.18, abs(atan(sin(lon - 1.95), cos(lon - 1.95)))) * step(abs(lat), 1.05);
      col = mix(col, vec3(0.95, 0.25, 0.37), isExcluded * 0.72);
      col = mix(col, vec3(0.45, 1.0, 0.84), sweep * (1.0 - isExcluded * 0.7) * 0.88);
      alpha *= (1.0 + sweep * 1.35 + isBelt * 0.15) * (1.0 - isExcluded * 0.25);
      size *= (1.0 + sweep * 0.52);
    }

    float cy = cos(uYaw), sy = sin(uYaw);
    float cp = cos(uPitch), sp = Math.sin(0.0); // overridden below
    cp = cos(uPitch); sp = sin(uPitch);

    float x1 = p.x * cy - p.z * sy;
    float z1 = p.x * sy + p.z * cy;
    float y2 = p.y * cp - z1 * sp;
    float z2 = p.y * sp + z1 * cp;

    float d = max(1.2, ${CAM_Z.toFixed(2)} + z2);
    float baseFov = min(uRes.x, uRes.y) * (uMode == 1 ? 1.18 : ${FOV_SCALE.toFixed(2)});
    float sc = baseFov / d;
    float cx = uRes.x * 0.5 + x1 * sc;
    float cyScreen = uRes.y * (uMode == 1 ? 0.525 : 0.505) + y2 * sc;

    vec2 clip = vec2(
      (cx / uRes.x) * 2.0 - 1.0,
      1.0 - (cyScreen / uRes.y) * 2.0
    );
    gl_Position = vec4(clip, z2 * 0.15, 1.0);

    float depthScale = (${CAM_Z.toFixed(2)}) / d;
    gl_PointSize = clamp(size * depthScale * uDpr, 1.1, 18.0 * uDpr);

    float depthFade = clamp(1.08 - (z2 + 1.25) * 0.26, 0.24, 1.0);
    vCol = col;
    vAlpha = clamp(alpha * depthFade, 0.0, 1.0);
  }`;

  const PT_FS = `#version 300 es
  precision highp float;
  in vec3 vCol;
  in float vAlpha;
  out vec4 outColor;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;
    float core = exp(-d2 * 44.0);
    float halo = exp(-d2 * 10.5) * 0.55;
    float intensity = core + halo;
    outColor = vec4(vCol * (0.95 + core * 0.45), vAlpha * intensity);
  }`;

  const LN_VS = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec4 aCol;

  uniform float uYaw;
  uniform float uPitch;
  uniform vec2 uRes;
  uniform int uMode;

  out vec4 vCol;

  void main() {
    float cy = cos(uYaw), sy = sin(uYaw);
    float cp = cos(uPitch), sp = sin(uPitch);
    float x1 = aPos.x * cy - aPos.z * sy;
    float z1 = aPos.x * sy + aPos.z * cy;
    float y2 = aPos.y * cp - z1 * sp;
    float z2 = aPos.y * sp + z1 * cp;

    float d = max(1.2, ${CAM_Z.toFixed(2)} + z2);
    float baseFov = min(uRes.x, uRes.y) * (uMode == 1 ? 1.18 : ${FOV_SCALE.toFixed(2)});
    float sc = baseFov / d;
    float cx = uRes.x * 0.5 + x1 * sc;
    float cyScreen = uRes.y * (uMode == 1 ? 0.525 : 0.505) + y2 * sc;

    vec2 clip = vec2(
      (cx / uRes.x) * 2.0 - 1.0,
      1.0 - (cyScreen / uRes.y) * 2.0
    );
    gl_Position = vec4(clip, z2 * 0.15, 1.0);
    vCol = aCol;
  }`;

  const LN_FS = `#version 300 es
  precision highp float;
  in vec4 vCol;
  out vec4 outColor;
  void main() {
    outColor = vCol;
  }`;

  // Fix stray JS token inside GLSL template literal before compiling
  const PT_VS_CLEAN = PT_VS.replace('float cp = cos(uPitch), sp = Math.sin(0.0); // overridden below\n    cp = cos(uPitch); sp = sin(uPitch);', 'float cp = cos(uPitch), sp = sin(uPitch);');

  function makeBuffer(gl, data) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buf;
  }

  function makeParticleVAO(gl, arr) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = makeBuffer(gl, arr);
    const stride = 10 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 7 * 4);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 8 * 4);
    gl.bindVertexArray(null);
    return { vao, buf, count: arr.length / 10 };
  }

  function makeLineVAO(gl, arr) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = makeBuffer(gl, arr);
    const stride = 7 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 3 * 4);
    gl.bindVertexArray(null);
    return { vao, buf, count: arr.length / 7 };
  }

  function pushPt(out, x, y, z, r, g, b, size, alpha, m0, m1) {
    out.push(x, y, z, r, g, b, size, alpha, m0, m1);
  }
  function pushSeg(out, x0, y0, z0, x1, y1, z1, r, g, b, a0, a1) {
    out.push(x0, y0, z0, r, g, b, a0);
    out.push(x1, y1, z1, r, g, b, a1 === undefined ? a0 : a1);
  }

  /* ── 1. ARIA: 3D Magnetic Tokamak Torus-Field & 10-Gate Singularity ── */
  function buildAriaGeometry() {
    const pts = [];
    const lines = [];
    const rnd = mulberry32(4211);

    // 14,500 toroidal helical magnetic flux lines (p=3, q=10)
    const R = 1.24, rMinor = 0.48;
    const strands = 96;
    const perStrand = 152;
    for (let s = 0; s < strands; s++) {
      const phiOffset = (s / strands) * Math.PI * 2;
      const radialMod = 0.72 + (s % 4) * 0.14;
      const isOuter = s % 2 === 0;
      for (let i = 0; i < perStrand; i++) {
        const t = (i / perStrand) * Math.PI * 2;
        const u = t * 1.0;
        const v = t * 3.0 + phiOffset; // helical twist
        const rr = rMinor * radialMod * (0.86 + 0.14 * Math.sin(u * 2.0 + s));
        const x = (R + rr * Math.cos(v)) * Math.cos(u);
        const z = (R + rr * Math.cos(v)) * Math.sin(u);
        const y = rr * Math.sin(v) * 0.88;

        const mixC = 0.5 + 0.5 * Math.sin(v * 0.5 + u);
        // Emerald (#10D998) <-> Electric Cyan (#38BDF8) <-> subtle Violet (#8B5CF6)
        const cr = isOuter ? 0.06 + mixC * 0.20 : 0.45 + mixC * 0.22;
        const cg = isOuter ? 0.84 - mixC * 0.10 : 0.62 + mixC * 0.26;
        const cb = isOuter ? 0.60 + mixC * 0.36 : 0.98;
        const size = isOuter ? 1.55 + (i % 7 === 0 ? 1.25 : 0) : 1.25;
        const alpha = isOuter ? 0.34 + 0.20 * (i % 5 === 0 ? 1 : 0.4) : 0.20;
        pushPt(pts, x, y, z, cr, cg, cb, size, alpha, u, isOuter ? 1.0 : 0.0);
      }
    }

    // 2,200 dense glowing plasma core particles
    for (let i = 0; i < 2200; i++) {
      const th = rnd() * Math.PI * 2;
      const ph = Math.acos(2 * rnd() - 1);
      const rad = Math.pow(rnd(), 0.72) * 0.42;
      const x = rad * Math.sin(ph) * Math.cos(th);
      const y = rad * Math.cos(ph);
      const z = rad * Math.sin(ph) * Math.sin(th);
      const hot = 1.0 - rad / 0.42;
      pushPt(pts, x, y, z, 0.25 + hot * 0.75, 0.86 + hot * 0.14, 0.76 + hot * 0.24, 1.8 + hot * 2.2, 0.18 + hot * 0.34, th, 1.0);
    }

    // 3 counter-tilted precision gyroscope containment rings
    const gyros = [
      { rx: 1.58, rz: 1.58, tx: 0.42, tz: 0.22, col: [0.06, 0.85, 0.60], a: 0.26 },
      { rx: 1.46, rz: 1.46, tx: -0.58, tz: 0.35, col: [0.22, 0.74, 0.97], a: 0.22 },
      { rx: 0.74, rz: 0.74, tx: 0.82, tz: -0.45, col: [0.65, 0.55, 0.98], a: 0.30 },
    ];
    const segs = 128;
    gyros.forEach((gr) => {
      const cx = Math.cos(gr.tx), sx = Math.sin(gr.tx);
      const cz = Math.cos(gr.tz), sz = Math.sin(gr.tz);
      let prev = null;
      for (let i = 0; i <= segs; i++) {
        const th = (i / segs) * Math.PI * 2;
        const x0 = Math.cos(th) * gr.rx;
        const z0 = Math.sin(th) * gr.rz;
        const y0 = 0;
        const y1 = y0 * cx - z0 * sx;
        const z1 = y0 * sx + z0 * cx;
        const x2 = x0 * cz - y1 * sz;
        const y2 = x0 * sz + y1 * cz;
        if (prev) pushSeg(lines, prev[0], prev[1], prev[2], x2, y2, z1, gr.col[0], gr.col[1], gr.col[2], gr.a);
        prev = [x2, y2, z1];
      }
    });

    return { pts: new Float32Array(pts), lines: new Float32Array(lines) };
  }

  /* ── 2. ORACLE: Basira-Caliber Billowing 4-TF Silk-Ribbon Manifold ── */
  const ORACLE_ORBS = [
    { pos: [-0.88, -0.34, 0.24], col: [0.65, 0.55, 0.98] }, // 4H Violet
    { pos: [0.86, -0.26, -0.24], col: [0.22, 0.74, 0.97] }, // 1H Cyan
    { pos: [-0.66, 0.42, -0.26], col: [0.96, 0.72, 0.26] }, // 5M Amber
    { pos: [0.68, 0.36, 0.30],   col: [0.06, 0.85, 0.60] }, // 15M Emerald
  ];

  function buildOracleGeometry() {
    const pts = [];
    const lines = [];

    // 24,000+ high-density billowing dotted silk-ribbon particles across 3 sweeping moiré wings
    const NU = 112, NV = 72; // 8,064 × 3 = 24,192 silky luminous dots!
    for (let wing = 0; wing < 3; wing++) {
      for (let iu = 0; iu < NU; iu++) {
        const u = (iu / (NU - 1)) * 2 - 1; // -1..1
        for (let iv = 0; iv < NV; iv++) {
          const v = (iv / (NV - 1)) * 2 - 1; // -1..1
          const pinch = 0.22 + 0.78 * Math.pow(Math.abs(u), 0.78);
          let x, y, z;
          if (wing === 0) {
            // Primary horizontal billowing butterfly wing
            x = u * 1.72;
            y = v * pinch * 0.52 + (u * u * 0.16 - 0.10) + Math.sin(u * 2.6 + v * 1.4) * 0.14;
            z = v * (0.86 - 0.22 * u * u) + Math.cos(u * 3.0) * 0.16;
          } else if (wing === 1) {
            // Sweeping diagonal parabolic veil crossing from 4H -> 15M
            x = u * 1.66;
            y = -u * 0.30 + v * pinch * 0.44 + Math.cos(v * 2.2) * 0.18;
            z = v * 0.72 + Math.sin(u * 2.2) * 0.34;
          } else {
            // Ascending translucent counter-drape from 5M -> 1H
            x = u * 1.54;
            y = u * 0.28 - v * pinch * 0.38 - 0.06;
            z = -v * 0.78 + Math.cos(u * 2.5) * 0.26;
          }

          // Smooth proximity tinting to the 4 widely-spaced planetary orbs
          let bestD2 = 99, nearCol = [0.76, 0.84, 0.96];
          for (let k = 0; k < ORACLE_ORBS.length; k++) {
            const op = ORACLE_ORBS[k].pos;
            const dx = x - op[0], dy = y - op[1], dz = z - op[2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < bestD2) { bestD2 = d2; nearCol = ORACLE_ORBS[k].col; }
          }
          const near = Math.max(0, 1.0 - Math.sqrt(bestD2) / 1.05);
          const edgeFade = Math.max(0.06, (1 - Math.pow(Math.abs(u), 3.6)) * (1 - Math.pow(Math.abs(v), 3.0)));
          // Crisp moiré filament contrast along contour rows
          const moire = (iv % 3 === 0 || iu % 4 === 0) ? 1.38 : 0.72;
          const r = 0.68 * (1 - near * 0.7) + nearCol[0] * (near * 0.7);
          const g = 0.76 * (1 - near * 0.7) + nearCol[1] * (near * 0.7);
          const b = 0.88 * (1 - near * 0.7) + nearCol[2] * (near * 0.7);
          const size = (1.15 + near * 1.15) * (iv % 3 === 0 ? 1.18 : 0.85);
          const alpha = (0.14 + near * 0.42) * edgeFade * moire * (wing === 0 ? 1.0 : 0.72);
          pushPt(pts, x, y, z, r, g, b, size, Math.min(0.85, alpha), u, v);
        }
      }
    }

    // Precision 3D wireframe measurement chamber + 20 caliper ruler ticks
    const X = 1.76, Y = 0.78, Z = 1.05;
    const V = [
      [-X, -Y, -Z], [X, -Y, -Z], [X, Y, -Z], [-X, Y, -Z],
      [-X, -Y,  Z], [X, -Y,  Z], [X, Y,  Z], [-X, Y,  Z],
    ];
    const edges = [
      [0, 1, 0.08], [1, 2, 0.08], [2, 3, 0.08], [3, 0, 0.08],
      [4, 5, 0.16], [5, 6, 0.16], [6, 7, 0.16], [7, 4, 0.16],
      [0, 4, 0.12], [1, 5, 0.12], [2, 6, 0.15], [3, 7, 0.15],
    ];
    edges.forEach(([a, b, al]) => {
      pushSeg(lines, V[a][0], V[a][1], V[a][2], V[b][0], V[b][1], V[b][2], 0.84, 0.89, 0.96, al);
    });
    for (let i = 1; i < 20; i++) {
      const f = i / 20;
      const len = i % 4 === 0 ? 0.095 : 0.048;
      pushSeg(lines, -X, Y, -Z + f * 2 * Z, -X + len, Y, -Z + f * 2 * Z, 0.82, 0.88, 0.95, 0.22);
    }

    // Cathedral-scale 12-strand sweeping braided orbital Bezier loops (60+ arcs!)
    const arcPairs = [
      [0, 1, -0.58, [0.65, 0.55, 0.98], 12],
      [0, 3,  0.46, [0.50, 0.72, 0.98], 12],
      [1, 3,  0.42, [0.22, 0.74, 0.97], 12],
      [0, 2, -0.34, [0.96, 0.72, 0.26], 10],
      [3, 2,  0.54, [0.06, 0.85, 0.60], 12],
      [1, 2, -0.44, [0.56, 0.82, 0.96], 8],
    ];
    const arcDefs = [];
    arcPairs.forEach(([ia, ib, lift, col, strands], pi) => {
      const a = ORACLE_ORBS[ia].pos, b = ORACLE_ORBS[ib].pos;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5 + lift;
      const mz = (a[2] + b[2]) * 0.5 - lift * 0.35;
      const steps = 44;
      for (let s = 0; s < strands; s++) {
        const sp = (s - (strands - 1) * 0.5) * 0.11;
        const c1x = mx + sp * 0.75;
        const c1y = my + (s % 2 === 0 ? 1 : -1) * Math.abs(sp) * 0.62 + Math.sin(s * 0.9 + pi) * 0.14;
        const c1z = mz + sp * 1.15;
        const alpha = (s === Math.floor(strands / 2) ? 0.38 : 0.17) * (1 - Math.abs(sp) * 0.5);
        let prev = null;
        for (let k = 0; k <= steps; k++) {
          const tt = k / steps;
          const it = 1 - tt;
          const px = it * it * a[0] + 2 * it * tt * c1x + tt * tt * b[0];
          const py = it * it * a[1] + 2 * it * tt * c1y + tt * tt * b[1];
          const pz = it * it * a[2] + 2 * it * tt * c1z + tt * tt * b[2];
          if (prev) pushSeg(lines, prev[0], prev[1], prev[2], px, py, pz, col[0], col[1], col[2], alpha * (0.4 + 0.6 * Math.sin(tt * Math.PI)));
          prev = [px, py, pz];
        }
        if (s % 3 === 0) arcDefs.push({ a, c: [c1x, c1y, c1z], b, col, speed: 0.14 + (s % 5) * 0.032, phase: (pi * 0.23 + s * 0.17) % 1 });
      }
    });

    return { pts: new Float32Array(pts), lines: new Float32Array(lines), arcDefs };
  }

  /* ── 3. SENTINEL: 3D Orbital Celestial Telemetry Globe ── */
  function buildSentinelGeometry() {
    const pts = [];
    const lines = [];
    const R = 1.08;

    // 18,000 crisp meridian + latitude + atmospheric sphere points
    const nLatRings = 30;
    const ptsPerLat = 280;
    for (let il = 1; il < nLatRings; il++) {
      const lat = ((il / nLatRings) - 0.5) * Math.PI;
      const rLat = Math.cos(lat) * R;
      const y = Math.sin(lat) * R;
      const isEq = Math.abs(lat) < 0.08;
      const count = Math.max(48, Math.round(ptsPerLat * Math.cos(lat) * (isEq ? 1.5 : 1.0)));
      for (let ip = 0; ip < count; ip++) {
        const lon = (ip / count) * Math.PI * 2 - Math.PI;
        const x = Math.cos(lon) * rLat;
        const z = Math.sin(lon) * rLat;
        const isMajor = il % 5 === 0 || isEq;
        const size = isEq ? 3.0 : (isMajor ? 1.85 : 1.35);
        const alpha = isEq ? 0.58 : (isMajor ? 0.42 : 0.24);
        pushPt(pts, x, y, z, isEq ? 0.06 : 0.26, isEq ? 0.88 : 0.72, isEq ? 0.65 : 0.94, size, alpha, lon, lat);
      }
    }

    // Crisp longitude meridian arcs
    const nLon = 18;
    for (let im = 0; im < nLon; im++) {
      const lon = (im / nLon) * Math.PI * 2 - Math.PI;
      const steps = 160;
      for (let k = 0; k < steps; k++) {
        const lat = ((k / steps) - 0.5) * Math.PI;
        const rLat = Math.cos(lat) * R;
        const x = Math.cos(lon) * rLat;
        const y = Math.sin(lat) * R;
        const z = Math.sin(lon) * rLat;
        pushPt(pts, x, y, z, 0.34, 0.78, 0.95, 1.3, 0.26, lon, lat);
      }
    }

    // Outer orbital telemetry shells (7.2c incumbent & 7.3 challenger)
    const orbits = [
      { rad: 1.52, tx: 0.34, tz: 0.16, col: [0.06, 0.85, 0.60], a: 0.26 },
      { rad: 1.36, tx: -0.46, tz: -0.26, col: [0.22, 0.74, 0.97], a: 0.22 },
      { rad: 1.24, tx: 0.12, tz: 0.52, col: [0.65, 0.55, 0.98], a: 0.18 },
    ];
    orbits.forEach((ob) => {
      const cx = Math.cos(ob.tx), sx = Math.sin(ob.tx);
      const cz = Math.cos(ob.tz), sz = Math.sin(ob.tz);
      let prev = null;
      for (let i = 0; i <= 128; i++) {
        const th = (i / 128) * Math.PI * 2;
        const x0 = Math.cos(th) * ob.rad;
        const z0 = Math.sin(th) * ob.rad;
        const y1 = -z0 * sx;
        const z1 = z0 * cx;
        const x2 = x0 * cz - y1 * sz;
        const y2 = x0 * sz + y1 * cz;
        if (prev) pushSeg(lines, prev[0], prev[1], prev[2], x2, y2, z1, ob.col[0], ob.col[1], ob.col[2], ob.a);
        prev = [x2, y2, z1];
      }
    });

    // Subtle atmospheric horizon rim dots
    const rnd = mulberry32(9901);
    for (let i = 0; i < 1600; i++) {
      const th = rnd() * Math.PI * 2;
      const ph = Math.acos(2 * rnd() - 1);
      const rr = R * (1.03 + rnd() * 0.22);
      pushPt(pts, rr * Math.sin(ph) * Math.cos(th), rr * Math.cos(ph), rr * Math.sin(ph) * Math.sin(th), 0.18, 0.76, 0.88, 1.15, 0.13, th - Math.PI, ph - Math.PI * 0.5);
    }

    return { pts: new Float32Array(pts), lines: new Float32Array(lines) };
  }

  window.createIntelWebGLEngine = function (canvas) {
    if (!canvas) return null;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: false });
    if (!gl) return null;

    const ptProg = createProgram(gl, PT_VS_CLEAN, PT_FS);
    const lnProg = createProgram(gl, LN_VS, LN_FS);
    if (!ptProg || !lnProg) return null;

    const ptU = {
      yaw: gl.getUniformLocation(ptProg, 'uYaw'),
      pitch: gl.getUniformLocation(ptProg, 'uPitch'),
      time: gl.getUniformLocation(ptProg, 'uTime'),
      dpr: gl.getUniformLocation(ptProg, 'uDpr'),
      res: gl.getUniformLocation(ptProg, 'uRes'),
      mode: gl.getUniformLocation(ptProg, 'uMode'),
      aligned: gl.getUniformLocation(ptProg, 'uAligned'),
    };
    const lnU = {
      yaw: gl.getUniformLocation(lnProg, 'uYaw'),
      pitch: gl.getUniformLocation(lnProg, 'uPitch'),
      res: gl.getUniformLocation(lnProg, 'uRes'),
      mode: gl.getUniformLocation(lnProg, 'uMode'),
    };

    const ariaRaw = buildAriaGeometry();
    const oracleRaw = buildOracleGeometry();
    const sentRaw = buildSentinelGeometry();

    const engines = [
      { pts: makeParticleVAO(gl, ariaRaw.pts), lines: makeLineVAO(gl, ariaRaw.lines) },
      { pts: makeParticleVAO(gl, oracleRaw.pts), lines: makeLineVAO(gl, oracleRaw.lines), arcDefs: oracleRaw.arcDefs },
      { pts: makeParticleVAO(gl, sentRaw.pts), lines: makeLineVAO(gl, sentRaw.lines) },
    ];

    let curW = 840, curH = 540, curDpr = 1;

    return {
      oracleOrbs: ORACLE_ORBS,
      oracleArcDefs: oracleRaw.arcDefs,
      project: projectPoint,
      resize(w, h, dpr) {
        curW = Math.max(1, w);
        curH = Math.max(1, h);
        curDpr = Math.min(2, dpr || 1);
        const pw = Math.round(curW * curDpr);
        const ph = Math.round(curH * curDpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        gl.viewport(0, 0, pw, ph);
      },
      render({ modeIdx, aligned, time, yaw, pitch }) {
        gl.clearColor(0.011, 0.016, 0.027, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

        const eng = engines[modeIdx] || engines[0];

        // 1. Luminous 3D lines (gyroscopes / chamber + braided arcs / orbital rings)
        gl.useProgram(lnProg);
        gl.uniform1f(lnU.yaw, yaw);
        gl.uniform1f(lnU.pitch, pitch);
        gl.uniform2f(lnU.res, curW, curH);
        gl.uniform1i(lnU.mode, modeIdx);
        gl.bindVertexArray(eng.lines.vao);
        gl.drawArrays(gl.LINES, 0, eng.lines.count);

        // 2. Silky Gaussian optical particle cloud
        gl.useProgram(ptProg);
        gl.uniform1f(ptU.yaw, yaw);
        gl.uniform1f(ptU.pitch, pitch);
        gl.uniform1f(ptU.time, time);
        gl.uniform1f(ptU.dpr, curDpr);
        gl.uniform2f(ptU.res, curW, curH);
        gl.uniform1i(ptU.mode, modeIdx);
        gl.uniform1f(ptU.aligned, aligned ? 1.0 : 0.0);
        gl.bindVertexArray(eng.pts.vao);
        gl.drawArrays(gl.POINTS, 0, eng.pts.count);

        gl.bindVertexArray(null);
      },
    };
  };
})();
