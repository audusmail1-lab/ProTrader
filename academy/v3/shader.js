/* Futuristic Obsidian / Emerald / Electric-Cyan WebGL2 Volumetric Backdrop
   Zero dependencies · Capped DPR <= 1.5 · Respects Pause Motion & visibility */

(() => {
  'use strict';

  const canvas = document.getElementById('glBackdrop');
  if (!canvas) return;

  let gl;
  try {
    gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'low-power' })
      || canvas.getContext('webgl', { alpha: true, antialias: false, powerPreference: 'low-power' });
  } catch (_) {
    gl = null;
  }
  if (!gl) return;

  const vsSrc = `
    attribute vec2 aPos;
    void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
  `;

  const fsSrc = `
    precision mediump float;
    uniform vec2 uRes;
    uniform float uTime;
    uniform vec2 uMouse;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
        f.y
      );
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / uRes.xy;
      vec2 p = uv * 2.0 - 1.0;
      p.x *= uRes.x / max(uRes.y, 1.0);

      float t = uTime * 0.16;
      vec2 m = (uMouse - 0.5) * 0.38;

      float n1 = noise(p * 1.45 + vec2(t, -t * 0.65) + m);
      float n2 = noise(p * 2.4 - vec2(t * 0.7, t * 0.4) - m * 0.55);
      float fbm = n1 * 0.6 + n2 * 0.4;

      // Crisp cyber-institutional coordinate grid
      vec2 grid = abs(fract((p + m * 0.16) * 3.6 - 0.5) - 0.5) / 0.014;
      float line = 1.0 - min(min(grid.x, grid.y), 1.0);
      float gridMask = smoothstep(2.2, 0.15, length(p)) * line * 0.055;

      vec3 obsidian = vec3(0.015, 0.026, 0.047);
      vec3 deepNavy = vec3(0.035, 0.068, 0.125);
      vec3 emerald  = vec3(0.063, 0.851, 0.596);
      vec3 cyan     = vec3(0.220, 0.741, 0.973);
      vec3 electric = vec3(0.231, 0.510, 0.965);

      float plumeA = smoothstep(1.35, 0.08, length(p - vec2(0.82 + m.x, 0.38 - m.y)));
      float plumeB = smoothstep(1.45, 0.12, length(p - vec2(-0.88 - m.x * 0.45, -0.40 + m.y * 0.35)));
      float plumeC = smoothstep(1.15, 0.08, length(p - vec2(0.05 - m.x * 0.25, 0.95)));

      vec3 col = mix(obsidian, deepNavy, fbm * 0.58);
      col += emerald * plumeA * (0.09 + fbm * 0.075);
      col += cyan * plumeB * (0.07 + n2 * 0.06);
      col += electric * plumeC * 0.055;
      col += mix(cyan, emerald, uv.x) * gridMask;

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return null;
    return sh;
  }

  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const locPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(locPos);
  gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, 'uRes');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uMouse = gl.getUniformLocation(prog, 'uMouse');

  let mx = 0.5, my = 0.5, tmx = 0.5, tmy = 0.5;
  window.addEventListener('pointermove', (e) => {
    tmx = e.clientX / Math.max(window.innerWidth, 1);
    tmy = 1.0 - e.clientY / Math.max(window.innerHeight, 1);
  }, { passive: true });

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const start = performance.now();
  function frame(now) {
    mx += (tmx - mx) * 0.045;
    my += (tmy - my) * 0.045;
    if (!document.body.classList.contains('motion-paused') && !document.hidden) {
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) * 0.001);
      gl.uniform2f(uMouse, mx, my);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    requestAnimationFrame(frame);
  }
  gl.uniform2f(uRes, canvas.width, canvas.height);
  gl.uniform1f(uTime, 1.6);
  gl.uniform2f(uMouse, 0.5, 0.5);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  requestAnimationFrame(frame);
})();
