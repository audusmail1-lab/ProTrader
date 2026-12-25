/* PROTrader Video Studio — Layer 1 (UMD)
   Simultaneous active-workspace + Center-Stage webcam + broadcast mic recorder.
   Layouts: Floating Corner Cam (default), Side-by-Side Split, Vertical 9:16.
   Privacy Shield starts ON by default. Exposes getLiveStream() for future Layer 2 Live Streaming.
   Zero inline onclick handlers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.VIDEO_STUDIO = factory(root);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const MAX_DURATION_SEC = 300; // 5:00 cap for Layer 1
  const WARN_DURATION_SEC = 270; // 04:30 gentle warning
  const PREF_KEY = 'pt_video_studio_prefs_v1';

  // ── Pure Testable Helpers ──────────────────────────────────────────────────

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function clampTrim(startSec, endSec, durationSec) {
    const dur = Math.max(1, Math.min(MAX_DURATION_SEC, Number(durationSec) || 1));
    let s = clamp(Number(startSec) || 0, 0, Math.max(0, dur - 1));
    let e = Number(endSec);
    if (!Number.isFinite(e) || e <= s) e = dur;
    e = clamp(e, Math.min(dur, s + 1), dur);
    return {
      start: Math.round(s * 10) / 10,
      end: Math.round(e * 10) / 10,
      duration: Math.round((e - s) * 10) / 10,
    };
  }

  function patchMp4MvhdDuration(uint8Array, durationSec) {
    if (!uint8Array || uint8Array.byteLength < 64) return uint8Array;
    const dur = Number(durationSec);
    if (!Number.isFinite(dur) || dur <= 0) return uint8Array;
    const view = new DataView(uint8Array.buffer, uint8Array.byteOffset, uint8Array.byteLength);
    const limit = Math.min(uint8Array.byteLength, 16384);
    const tagAt = (o) => String.fromCharCode(uint8Array[o + 4], uint8Array[o + 5], uint8Array[o + 6], uint8Array[o + 7]);

    let off = 0;
    while (off + 8 <= limit) {
      let sz = view.getUint32(off, false);
      if (sz === 0) sz = uint8Array.byteLength - off;
      if (sz < 8 || off + sz > uint8Array.byteLength) break;
      if (tagAt(off) === 'moov') {
        let mo = off + 8;
        const mend = Math.min(off + sz, limit);
        while (mo + 8 <= mend) {
          const msz = view.getUint32(mo, false);
          if (msz < 8 || mo + msz > mend) break;
          if (tagAt(mo) === 'mvhd') {
            const ver = uint8Array[mo + 8];
            if (ver === 0 && mo + 28 <= mend) {
              const ts = view.getUint32(mo + 20, false);
              if (ts > 0) view.setUint32(mo + 24, Math.min(0xFFFFFFFF, Math.round(dur * ts)), false);
            } else if (ver === 1 && mo + 40 <= mend) {
              const ts = view.getUint32(mo + 28, false);
              if (ts > 0) {
                const scaled = Math.round(dur * ts);
                const hi = Math.floor(scaled / 0x100000000);
                const lo = scaled >>> 0;
                view.setUint32(mo + 32, hi, false);
                view.setUint32(mo + 36, lo, false);
              }
            }
            return uint8Array;
          }
          mo += msz;
        }
        return uint8Array;
      }
      off += sz;
    }
    return uint8Array;
  }

  function pickSupportedMimeType(isSupportedFn) {
    const check = typeof isSupportedFn === 'function'
      ? isSupportedFn
      : (t) => (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t));
    const candidates = [
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    for (let i = 0; i < candidates.length; i++) {
      try { if (check(candidates[i])) return candidates[i]; } catch (_) {}
    }
    return 'video/webm';
  }

  function computeLayoutRects(layout, outW, outH, cornerOpts) {
    const o = cornerOpts || {};
    if (layout === 'side') {
      const railW = Math.round(outW * 0.242);
      const chartW = outW - railW;
      const pad = Math.round(railW * 0.055);
      const camH = Math.round(outH * 0.62);
      return {
        layout: 'side',
        chart: { x: 0, y: 0, w: chartW, h: outH },
        rail: { x: chartW, y: 0, w: railW, h: outH },
        cam: { x: chartW + pad, y: pad, w: railW - pad * 2, h: camH, shape: 'card' },
      };
    }
    if (layout === 'vertical') {
      const chartH = Math.round(outH * 0.56);
      return {
        layout: 'vertical',
        chart: { x: 0, y: 0, w: outW, h: chartH },
        rail: null,
        cam: { x: 0, y: chartH, w: outW, h: outH - chartH, shape: 'full' },
      };
    }
    // Floating Corner Cam (default)
    const sizeKey = o.size || 'md';
    const shape = o.shape === 'circle' ? 'circle' : 'card';
    const scaleMap = { sm: 0.16, md: 0.21, lg: 0.26 };
    const ratio = scaleMap[sizeKey] || 0.21;
    const camW = Math.round(outW * (shape === 'circle' ? ratio * 0.85 : ratio));
    const camH = shape === 'circle' ? camW : Math.round(camW * 0.75);
    const margin = Math.round(outW * 0.018);
    let x = outW - camW - margin;
    let y = outH - camH - margin;
    if (Number.isFinite(o.nx) && Number.isFinite(o.ny)) {
      x = Math.round(clamp(o.nx, 0, 1) * (outW - camW));
      y = Math.round(clamp(o.ny, 0, 1) * (outH - camH));
    } else {
      const pos = o.pos || 'br';
      if (pos === 'tl') { x = margin; y = margin; }
      else if (pos === 'tr') { x = outW - camW - margin; y = margin; }
      else if (pos === 'bl') { x = margin; y = outH - camH - margin; }
    }
    return {
      layout: 'corner',
      chart: { x: 0, y: 0, w: outW, h: outH },
      rail: null,
      cam: { x, y, w: camW, h: camH, shape },
    };
  }

  /**
   * Smooth Center-Stage Virtual Camera Framer (critically damped spring + deadzone hysteresis).
   * Keeps the speaker framed cleanly as they lean toward the chart without jitter.
   */
  class AutoFramer {
    constructor() {
      this.reset();
    }

    reset() {
      this.cx = 0.5;
      this.cy = 0.50;
      this.zoom = 1.24;
      this.targetCx = 0.5;
      this.targetCy = 0.50;
      this.targetZoom = 1.24;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
      this.lastBox = null;
    }

    setTarget(nx, ny, faceFracH) {
      const tcx = clamp(Number(nx) || 0.5, 0.18, 0.82);
      const tcy = clamp(Number(ny) || 0.50, 0.18, 0.78);
      const desiredZoom = clamp(faceFracH ? (0.48 / Math.max(0.18, faceFracH)) : 1.26, 1.18, 1.50);
      // Deadzone hysteresis prevents micro-jitter while speaking
      if (Math.abs(tcx - this.targetCx) > 0.028) this.targetCx = tcx;
      if (Math.abs(tcy - this.targetCy) > 0.028) this.targetCy = tcy;
      if (Math.abs(desiredZoom - this.targetZoom) > 0.045) this.targetZoom = desiredZoom;
      this.lastBox = { cx: tcx, cy: tcy, size: faceFracH || 0.34 };
    }

    step(dtSec, enabled) {
      const dt = clamp(Number(dtSec) || 0.033, 0.004, 0.1);
      const tx = enabled ? this.targetCx : 0.5;
      const ty = enabled ? this.targetCy : 0.5;
      const tz = enabled ? this.targetZoom : 1.0;
      const stiffness = 18;
      const damping = 8.4;

      const ax = (tx - this.cx) * stiffness - this.vx * damping;
      const ay = (ty - this.cy) * stiffness - this.vy * damping;
      const az = (tz - this.zoom) * stiffness - this.vz * damping;
      this.vx += ax * dt;
      this.vy += ay * dt;
      this.vz += az * dt;
      this.cx = clamp(this.cx + this.vx * dt, 0.15, 0.85);
      this.cy = clamp(this.cy + this.vy * dt, 0.15, 0.82);
      this.zoom = clamp(this.zoom + this.vz * dt, 1.0, 1.5);
      return { cx: this.cx, cy: this.cy, zoom: this.zoom };
    }

    cropRect(srcW, srcH, dstW, dstH) {
      const sw0 = Math.max(1, Number(srcW) || 1280);
      const sh0 = Math.max(1, Number(srcH) || 720);
      const dstAspect = Math.max(0.2, (Number(dstW) || 16) / Math.max(1, Number(dstH) || 9));
      const srcAspect = sw0 / sh0;
      let baseW = sw0;
      let baseH = sh0;
      if (srcAspect > dstAspect) baseW = sh0 * dstAspect;
      else baseH = sw0 / dstAspect;

      const sw = baseW / this.zoom;
      const sh = baseH / this.zoom;
      const sx = clamp(this.cx * sw0 - sw / 2, 0, Math.max(0, sw0 - sw));
      // Eye-line rule (0.42): places speaker cleanly in upper-middle third with less empty ceiling
      const sy = clamp(this.cy * sh0 - sh * 0.42, 0, Math.max(0, sh0 - sh));
      return { sx, sy, sw, sh };
    }
  }

  // ── Preferences & Runtime State ────────────────────────────────────────────

  function loadPrefs() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(PREF_KEY);
      if (raw) return JSON.parse(raw) || {};
    } catch (_) {}
    return {};
  }

  function savePrefs() {
    try {
      if (!root.localStorage) return;
      root.localStorage.setItem(PREF_KEY, JSON.stringify({
        layout: st.layout,
        shape: st.shape,
        size: st.size,
        pos: st.pos,
        autoFrame: st.autoFrame,
      }));
    } catch (_) {}
  }

  const saved = loadPrefs();
  const st = {
    layout: (saved.layout === 'side' || saved.layout === 'vertical') ? saved.layout : 'corner',
    shape: saved.shape === 'circle' ? 'circle' : 'card',
    size: (saved.size === 'sm' || saved.size === 'lg') ? saved.size : 'md',
    pos: (saved.pos === 'tl' || saved.pos === 'tr' || saved.pos === 'bl') ? saved.pos : 'br',
    nx: null,
    ny: null,
    privacyOn: true,          // ON by default per user request
    autoFrame: saved.autoFrame !== false,
    showGuide: false,
    captureMode: 'workspace', // 'workspace' | 'chart'
    micDeviceId: '',
    // Active media
    camStream: null,
    micStream: null,
    dispStream: null,
    compStream: null,
    camVideo: null,
    dispVideo: null,
    audioCtx: null,
    analyser: null,
    micLevel: 0,
    // Compositor & Recorder
    compCanvas: null,
    compCtx: null,
    trackCanvas: null,
    trackCtx: null,
    faceDetector: null,
    framer: new AutoFramer(),
    recorder: null,
    chunks: [],
    recording: false,
    paused: false,
    elapsedSec: 0,
    warned430: false,
    rafId: 0,
    timerId: 0,
    trackTimerId: 0,
    lastFrameTs: 0,
    prevPrivacyAttr: null,
    // Review output
    blob: null,
    blobUrl: '',
    mimeType: 'video/webm',
    recordedDuration: 0,
    trimStart: 0,
    trimEnd: 0,
    covers: [],
    selectedCoverIdx: 0,
    serverConfig: { max_duration_sec: MAX_DURATION_SEC, storage_backend: 'local', r2_configured: false },
    publishing: false,
    // DOM refs
    launchEl: null,
    hudEl: null,
    liveCamEl: null,
    reviewEl: null,
    previewRafId: 0,
  };

  function toast(msg, ms) {
    if (typeof root.showToast === 'function') {
      try { root.showToast(msg, ms || 4200); return; } catch (_) {}
    }
    if (typeof console !== 'undefined') console.info('[VideoStudio]', msg);
  }

  function themePalette() {
    const isLight = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
    return {
      isLight,
      bg: isLight ? '#f1f5f9' : '#090e1a',
      panel: isLight ? '#ffffff' : '#111827',
      panel2: isLight ? '#e2e8f0' : '#182235',
      text: isLight ? '#0f172a' : '#f1f5f9',
      muted: isLight ? '#475569' : '#94a3b8',
      border: isLight ? 'rgba(15,23,42,0.14)' : 'rgba(148,163,184,0.22)',
      green: isLight ? '#059669' : '#10b981',
      red: isLight ? '#dc2626' : '#f23645',
      blue: isLight ? '#1d4ed8' : '#3b82f6',
    };
  }

  function getActiveChartInfo() {
    let Sref = {};
    try { if (typeof S !== 'undefined' && S) Sref = S; } catch (_) {}
    if (!Sref.sym && root && root.S) Sref = root.S;
    const sym = Sref.symLabel || Sref.sym || 'EUR/USD';
    const tf = String(Sref.tf || '15m').toUpperCase();
    let poc = null;
    try {
      const fp = (typeof FRVP_POC !== 'undefined' && FRVP_POC) ? FRVP_POC : (root && root.FRVP_POC ? root.FRVP_POC : null);
      if (fp && typeof fp.getProfiles === 'function') {
        const list = fp.getProfiles();
        if (list && list.length) poc = list[list.length - 1].poc;
      }
    } catch (_) {}
    return { sym, tf, poc };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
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

  // ── Face / Center-Stage Tracking (Native FaceDetector + YCbCr Fallback) ────

  function initFaceDetector() {
    if (st.faceDetector !== null) return;
    try {
      if (typeof root.FaceDetector === 'function') {
        st.faceDetector = new root.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
      } else {
        st.faceDetector = false;
      }
    } catch (_) {
      st.faceDetector = false;
    }
  }

  function detectSkinCentroid() {
    const vid = st.camVideo;
    if (!vid || vid.readyState < 2 || !vid.videoWidth) return;
    if (!st.trackCanvas) {
      st.trackCanvas = document.createElement('canvas');
      st.trackCanvas.width = 96;
      st.trackCanvas.height = 72;
      st.trackCtx = st.trackCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = st.trackCtx;
    const W = 96, H = 72;
    ctx.drawImage(vid, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    let sumX = 0, sumY = 0, sumW = 0;
    for (let y = 4; y < H - 8; y += 2) {
      for (let x = 6; x < W - 6; x += 2) {
        const idx = (y * W + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const yv = 0.299 * r + 0.587 * g + 0.114 * b;
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        if (yv > 45 && cb >= 77 && cb <= 129 && cr >= 132 && cr <= 178) {
          // Gentle upper-center prior favors the speaker's face over hands on desk
          const prior = (1 - Math.abs(x / W - 0.5) * 0.65) * (1 - Math.abs(y / H - 0.42) * 0.55);
          const wt = Math.max(0.15, prior);
          sumX += (x / W) * wt;
          sumY += (y / H) * wt;
          sumW += wt;
        }
      }
    }
    if (sumW > 18) {
      const cx = sumX / sumW;
      const cy = sumY / sumW;
      st.framer.setTarget(cx, cy, 0.34);
    }
  }

  async function runTrackingTick() {
    if (!st.camVideo || st.camVideo.readyState < 2) return;
    if (!st.autoFrame) return;
    initFaceDetector();
    if (st.faceDetector && typeof st.faceDetector.detect === 'function') {
      try {
        const faces = await st.faceDetector.detect(st.camVideo);
        if (faces && faces.length && st.camVideo.videoWidth) {
          const bb = faces[0].boundingBox;
          const nx = (bb.x + bb.width / 2) / st.camVideo.videoWidth;
          const ny = (bb.y + bb.height / 2) / st.camVideo.videoHeight;
          const fh = bb.height / st.camVideo.videoHeight;
          st.framer.setTarget(nx, ny, fh);
          return;
        }
      } catch (_) {
        st.faceDetector = false;
      }
    }
    detectSkinCentroid();
  }

  // ── Media Acquisition & Teardown ───────────────────────────────────────────

  async function openCamAndMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Camera & microphone APIs are unavailable in this browser.');
    }
    const camConstraints = {
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    };
    const micConstraints = {
      audio: Object.assign(
        { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        st.micDeviceId ? { deviceId: { exact: st.micDeviceId } } : {}
      ),
      video: false,
    };
    st.camStream = await navigator.mediaDevices.getUserMedia(camConstraints);
    st.camVideo = document.createElement('video');
    st.camVideo.muted = true;
    st.camVideo.playsInline = true;
    st.camVideo.srcObject = st.camStream;
    await st.camVideo.play().catch(() => {});

    try {
      st.micStream = await navigator.mediaDevices.getUserMedia(micConstraints);
      setupAudioPipeline(st.micStream);
    } catch (_) {
      st.micStream = null;
      toast('Mic unavailable — recording video without audio.', 3600);
    }
  }

  function setupAudioPipeline(stream) {
    try {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return;
      if (st.audioCtx) { try { st.audioCtx.close(); } catch (_) {} }
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(stream);
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.15;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const dest = ctx.createMediaStreamDestination();
      src.connect(comp);
      comp.connect(analyser);
      comp.connect(dest);
      st.audioCtx = ctx;
      st.analyser = analyser;
      st.processedAudioTrack = dest.stream.getAudioTracks()[0] || null;
    } catch (_) {
      st.processedAudioTrack = stream.getAudioTracks()[0] || null;
    }
  }

  function readMicLevel() {
    if (!st.analyser) return 0;
    const buf = new Uint8Array(st.analyser.frequencyBinCount);
    st.analyser.getByteFrequencyData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i];
    st.micLevel = Math.min(1, (sum / buf.length) / 96);
    return st.micLevel;
  }

  function stopTracks(stream) {
    if (!stream) return;
    try { stream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }); } catch (_) {}
  }

  function releaseCaptureStreams() {
    if (st.rafId) { cancelAnimationFrame(st.rafId); st.rafId = 0; }
    if (st.previewRafId) { cancelAnimationFrame(st.previewRafId); st.previewRafId = 0; }
    if (st.timerId) { clearInterval(st.timerId); st.timerId = 0; }
    if (st.trackTimerId) { clearInterval(st.trackTimerId); st.trackTimerId = 0; }
    stopTracks(st.dispStream); st.dispStream = null;
    stopTracks(st.camStream); st.camStream = null;
    stopTracks(st.micStream); st.micStream = null;
    if (st.audioCtx) { try { st.audioCtx.close(); } catch (_) {} st.audioCtx = null; }
    st.analyser = null;
    st.processedAudioTrack = null;
    st.camVideo = null;
    st.dispVideo = null;
    st.compStream = null;
  }

  function applyPrivacyShield(on) {
    st.privacyOn = !!on;
    if (typeof document === 'undefined') return;
    if (st.privacyOn) document.documentElement.setAttribute('data-studio-privacy', '1');
    else document.documentElement.removeAttribute('data-studio-privacy');
    if (st.hudEl) {
      const b = st.hudEl.querySelector('[data-vs-hud="privacy"]');
      if (b) {
        b.textContent = st.privacyOn ? '🛡 P&L Hidden' : '👁 Live P&L';
        b.classList.toggle('is-on', st.privacyOn);
      }
    }
  }

  function restorePrivacyShield() {
    if (typeof document === 'undefined') return;
    if (st.prevPrivacyAttr != null) document.documentElement.setAttribute('data-studio-privacy', st.prevPrivacyAttr);
    else document.documentElement.removeAttribute('data-studio-privacy');
    st.prevPrivacyAttr = null;
  }

  // ── Canvas Compositor (1080p 16:9 or 9:16) ─────────────────────────────────

  function drawChartFallback(ctx, x, y, w, h, pal) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(x, y, w, h);
    const chartEl = document.getElementById('chartContainer') || document.querySelector('.chart-wrap') || document.querySelector('.center');
    const canvases = chartEl ? chartEl.querySelectorAll('canvas') : document.querySelectorAll('canvas');
    let drew = false;
    canvases.forEach(c => {
      if (c === st.compCanvas || c.width < 40 || c.height < 40) return;
      if (c.closest && c.closest('.vs-overlay, .vs-live-cam')) return;
      try {
        const cr = c.getBoundingClientRect();
        const pr = chartEl ? chartEl.getBoundingClientRect() : { left: 0, top: 0, width: w, height: h };
        if (cr.width < 10 || cr.height < 10 || pr.width < 10 || pr.height < 10) return;
        const scale = Math.min(w / pr.width, h / pr.height);
        const offX = x + (w - pr.width * scale) / 2;
        const offY = y + (h - pr.height * scale) / 2;
        ctx.drawImage(c, offX + (cr.left - pr.left) * scale, offY + (cr.top - pr.top) * scale, cr.width * scale, cr.height * scale);
        drew = true;
      } catch (_) {}
    });
    if (!drew) {
      ctx.fillStyle = pal.muted;
      ctx.font = '600 22px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Active ProTrader Chart', x + w / 2, y + h / 2);
      ctx.textAlign = 'left';
    }
  }

  function drawWebcamInto(ctx, rect, pal, mirror, showGuide) {
    const vid = st.camVideo;
    ctx.save();
    if (rect.shape === 'circle') {
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(rect.w, rect.h) / 2, 0, Math.PI * 2);
      ctx.clip();
    } else if (rect.shape === 'card') {
      roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, Math.round(rect.w * 0.065));
      ctx.clip();
    } else {
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.w, rect.h);
      ctx.clip();
    }

    if (vid && vid.readyState >= 2 && vid.videoWidth) {
      const crop = st.framer.cropRect(vid.videoWidth, vid.videoHeight, rect.w, rect.h);
      if (mirror) {
        ctx.translate(rect.x + rect.w, rect.y);
        ctx.scale(-1, 1);
        ctx.drawImage(vid, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, rect.w, rect.h);
      } else {
        ctx.drawImage(vid, crop.sx, crop.sy, crop.sw, crop.sh, rect.x, rect.y, rect.w, rect.h);
      }
    } else {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Camera Ready', rect.x + rect.w / 2, rect.y + rect.h / 2);
      ctx.textAlign = 'left';
    }

    // Optional Center Stage face lock guide (launcher preview only; never exported)
    if (showGuide && st.autoFrame && st.framer.lastBox) {
      const bx = rect.x + rect.w * 0.24;
      const by = rect.y + rect.h * 0.14;
      const bw = rect.w * 0.52;
      const bh = rect.h * 0.62;
      ctx.strokeStyle = pal.green;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Crisp glowing speaking ring
    if (rect.shape === 'circle' || rect.shape === 'card') {
      const glow = 0.5 + st.micLevel * 0.5;
      ctx.save();
      ctx.strokeStyle = `rgba(16, 185, 129, ${glow.toFixed(2)})`;
      ctx.lineWidth = Math.max(3, Math.round(rect.w * 0.015));
      if (rect.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(rect.x + rect.w / 2, rect.y + rect.h / 2, Math.min(rect.w, rect.h) / 2, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, Math.round(rect.w * 0.065));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function renderCompositeFrame(now) {
    const dt = st.lastFrameTs ? (now - st.lastFrameTs) / 1000 : 0.033;
    st.lastFrameTs = now;
    st.framer.step(dt, st.autoFrame);
    readMicLevel();

    const canvas = st.compCanvas;
    const ctx = st.compCtx;
    if (!canvas || !ctx) return;

    const outW = st.layout === 'vertical' ? 1080 : 1920;
    const outH = st.layout === 'vertical' ? 1920 : 1080;
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }

    const pal = themePalette();
    const rects = computeLayoutRects(st.layout, outW, outH, {
      shape: st.shape, size: st.size, pos: st.pos, nx: st.nx, ny: st.ny,
    });
    const info = getActiveChartInfo();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, outW, outH);

    // 1. Workspace / Chart layer
    if (st.dispVideo && st.dispVideo.readyState >= 2 && st.dispVideo.videoWidth) {
      const vw = st.dispVideo.videoWidth;
      const vh = st.dispVideo.videoHeight;
      const scale = Math.min(rects.chart.w / vw, rects.chart.h / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const dx = rects.chart.x + (rects.chart.w - dw) / 2;
      const dy = rects.chart.y + (rects.chart.h - dh) / 2;
      ctx.drawImage(st.dispVideo, dx, dy, dw, dh);
    } else {
      drawChartFallback(ctx, rects.chart.x, rects.chart.y, rects.chart.w, rects.chart.h, pal);
    }

    // 2. Side-by-Side Creator Rail chrome
    if (rects.rail) {
      const r = rects.rail;
      ctx.fillStyle = pal.panel;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(r.x + 1, 0); ctx.lineTo(r.x + 1, r.h); ctx.stroke();

      drawWebcamInto(ctx, rects.cam, pal, true, false);

      // Creator meta box below portrait cam
      const pad = Math.round(r.w * 0.055);
      const my = rects.cam.y + rects.cam.h + Math.round(pad * 0.8);
      const mw = r.w - pad * 2;
      const mh = Math.round(r.h * 0.16);
      roundRectPath(ctx, r.x + pad, my, mw, mh, 16);
      ctx.fillStyle = pal.panel2;
      ctx.fill();

      ctx.fillStyle = pal.text;
      ctx.font = '700 24px system-ui, sans-serif';
      ctx.fillText(info.sym + ' · ' + info.tf, r.x + pad + 20, my + 44);
      ctx.fillStyle = pal.muted;
      ctx.font = '600 18px ui-monospace, Menlo, monospace';
      if (info.poc != null) {
        ctx.fillText('POC ' + Number(info.poc).toFixed(2), r.x + pad + 20, my + 78);
      } else {
        ctx.fillText(st.privacyOn ? 'P&L Hidden' : 'Live Analysis', r.x + pad + 20, my + 78);
      }

      // Animated audio bars
      const barsN = 16;
      const bw = (mw - 40 - (barsN - 1) * 6) / barsN;
      for (let i = 0; i < barsN; i++) {
        const hNorm = 0.2 + Math.min(0.8, st.micLevel * (0.65 + 0.55 * Math.abs(Math.sin(now * 0.01 + i * 0.8))));
        const bh = Math.round(36 * hNorm);
        ctx.fillStyle = pal.green;
        roundRectPath(ctx, r.x + pad + 20 + i * (bw + 6), my + mh - 20 - bh, bw, bh, 3);
        ctx.fill();
      }

      // Footer brand mark
      ctx.fillStyle = pal.muted;
      ctx.font = '700 18px system-ui, sans-serif';
      ctx.fillText('PROTrader Studio', r.x + pad, r.h - pad);
    } else if (rects.layout === 'vertical') {
      drawWebcamInto(ctx, rects.cam, pal, true, false);
      // Clean lower-third badge for Reels/Shorts
      const capH = 128;
      const capY = outH - capH - 36;
      roundRectPath(ctx, 36, capY, outW - 72, capH, 20);
      ctx.fillStyle = 'rgba(5,10,20,0.78)';
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.fillText(`${info.sym} · ${info.tf}`, 64, capY + 52);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 22px system-ui, sans-serif';
      ctx.fillText(st.privacyOn ? 'PROTrader Studio · Privacy Shield ON' : 'PROTrader Studio · Live Breakdown', 64, capY + 94);
    } else {
      // Floating Corner Cam: skip drawing if #vsLiveCam is already captured live inside dispVideo (avoids double-cam overlap)
      const camAlreadyInDisplay = !!(st.dispVideo && st.layout === 'corner' && st.liveCamEl && !st.liveCamEl.hidden);
      if (!camAlreadyInDisplay) {
        drawWebcamInto(ctx, rects.cam, pal, true, false);
      }
    }

    // Subtle exported watermark ONLY in Chart Canvas Only mode (never covers toolbar buttons in Full Workspace mode)
    if (!st.dispVideo) {
      const wmTxt = `PROTrader · ${info.sym} ${info.tf}`;
      ctx.font = '700 20px system-ui, sans-serif';
      const wmW = ctx.measureText(wmTxt).width + 26;
      roundRectPath(ctx, 20, 18, wmW, 38, 8);
      ctx.fillStyle = 'rgba(5,10,20,0.62)';
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(wmTxt, 33, 44);
    }

    // Update live draggable corner cam mirror during recording
    if (st.liveCamEl && !st.liveCamEl.hidden) {
      const lc = st.liveCamEl.querySelector('canvas');
      if (lc && lc.width > 0) {
        const lctx = lc.getContext('2d');
        drawWebcamInto(lctx, { x: 0, y: 0, w: lc.width, h: lc.height, shape: 'full' }, pal, true, false);
      }
    }

    // Update HUD mic meter
    if (st.hudEl) {
      st.hudEl.querySelectorAll('.vs-hud-mic i').forEach((el, i) => {
        const pct = st.paused ? 16 : clamp(18 + st.micLevel * 82 * (0.6 + 0.5 * Math.abs(Math.sin(now * 0.012 + i))), 14, 100);
        el.style.height = pct.toFixed(0) + '%';
      });
    }

    if (st.recording) st.rafId = requestAnimationFrame(renderCompositeFrame);
  }

  // ── Pre-Record Launcher Preview ────────────────────────────────────────────

  function drawLauncherPreview(now) {
    if (!st.launchEl || st.launchEl.hidden) return;
    try {
      const c = st.launchEl.querySelector('#vsLaunchCanvas');
      if (!c) return;
      const dt = st.lastFrameTs ? (now - st.lastFrameTs) / 1000 : 0.033;
      st.lastFrameTs = now;
      st.framer.step(dt, st.autoFrame);
      readMicLevel();

      const w = 640, h = 360;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const ctx = c.getContext('2d');
      const pal = themePalette();
      const rects = computeLayoutRects(st.layout, w, h, {
        shape: st.shape, size: st.size, pos: st.pos, nx: st.nx, ny: st.ny,
      });
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, w, h);
      drawChartFallback(ctx, rects.chart.x, rects.chart.y, rects.chart.w, rects.chart.h, pal);
      if (rects.rail) {
        ctx.fillStyle = pal.panel;
        ctx.fillRect(rects.rail.x, rects.rail.y, rects.rail.w, rects.rail.h);
        drawWebcamInto(ctx, rects.cam, pal, true, st.showGuide);
      } else {
        drawWebcamInto(ctx, rects.cam, pal, true, st.showGuide);
      }

      const vu = st.launchEl.querySelector('#vsVuFill');
      if (vu) vu.style.width = Math.round(st.micLevel * 100) + '%';
    } catch (err) {
      if (typeof console !== 'undefined') console.error('[VideoStudio preview]', err);
    }
    st.previewRafId = requestAnimationFrame(drawLauncherPreview);
  }

  // ── DOM Builders (Zero inline handlers) ────────────────────────────────────

  function buildLauncherDOM() {
    if (st.launchEl) return st.launchEl;
    const wrap = document.createElement('div');
    wrap.className = 'vs-overlay';
    wrap.id = 'vsLaunchOverlay';
    wrap.hidden = true;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'PROTrader Video Studio Setup');
    wrap.innerHTML = `
      <div class="vs-modal">
        <div class="vs-modal-hdr">
          <div class="vs-modal-title">
            <h2>🎬 Record Video Idea</h2>
            <span class="vs-chip">Max 5:00 · 1080p</span>
            <span class="vs-chip vs-chip-ok" id="vsStorageBadge">Checking storage…</span>
          </div>
          <button type="button" class="vs-close" data-vs-close aria-label="Close Video Studio">×</button>
        </div>
        <div class="vs-launch-body">
          <div>
            <div class="vs-preview-stage">
              <canvas id="vsLaunchCanvas" width="640" height="360"></canvas>
              <span class="vs-preview-badge" id="vsPreviewBadge">CENTER STAGE</span>
              <span class="vs-preview-cap" id="vsPreviewCap">Live Workspace + Auto-Framed Cam</span>
            </div>
            <div class="vs-vu-wrap">
              <span>Mic level</span>
              <div class="vs-vu-bar"><div class="vs-vu-fill" id="vsVuFill"></div></div>
              <span id="vsMicStatus">Active</span>
            </div>
          </div>
          <div class="vs-controls">
            <div>
              <div class="vs-sec-lbl">Layout</div>
              <div class="vs-layout-grid" id="vsLayoutGrid">
                <button type="button" class="vs-layout-card" data-vs-layout="corner">
                  <span>◱ Corner Cam</span><small>Default · Draggable</small>
                </button>
                <button type="button" class="vs-layout-card" data-vs-layout="side">
                  <span>◫ Side-by-Side</span><small>Zero overlap</small>
                </button>
                <button type="button" class="vs-layout-card" data-vs-layout="vertical">
                  <span>▯ Vertical 9:16</span><small>Reels / Shorts</small>
                </button>
              </div>
            </div>
            <div id="vsCornerOpts">
              <div class="vs-sec-lbl">Corner Cam Shape, Size &amp; Corner</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <div class="vs-seg" data-vs-seg="shape">
                  <button type="button" data-val="card">Card</button>
                  <button type="button" data-val="circle">Circle</button>
                </div>
                <div class="vs-seg" data-vs-seg="size">
                  <button type="button" data-val="sm">S</button>
                  <button type="button" data-val="md">M</button>
                  <button type="button" data-val="lg">L</button>
                </div>
                <div class="vs-seg" data-vs-seg="pos">
                  <button type="button" data-val="tl">↖</button>
                  <button type="button" data-val="tr">↗</button>
                  <button type="button" data-val="bl">↙</button>
                  <button type="button" data-val="br">↘</button>
                </div>
              </div>
            </div>
            <label class="vs-toggle-row">
              <span><b>Privacy Shield (Hide Balance &amp; Live P&amp;L)</b><small>ON by default — toggle anytime even while recording</small></span>
              <input type="checkbox" id="vsOptPrivacy" checked />
            </label>
            <label class="vs-toggle-row">
              <span><b>Center Stage Auto-Framing</b><small>Smoothly tracks your movement for your best angle</small></span>
              <input type="checkbox" id="vsOptAutoFrame" checked />
            </label>
            <label class="vs-toggle-row">
              <span><b>Show tracking guide in preview</b><small>Hidden from the recorded video file</small></span>
              <input type="checkbox" id="vsOptGuide" />
            </label>
            <div>
              <div class="vs-sec-lbl">Capture Source</div>
              <div class="vs-seg" data-vs-seg="captureMode">
                <button type="button" data-val="workspace">Full Workspace Tab (Recommended)</button>
                <button type="button" data-val="chart">Chart Canvas Only</button>
              </div>
            </div>
            <div class="vs-err" id="vsLaunchErr"></div>
          </div>
        </div>
        <div class="vs-launch-foot">
          <span class="vs-foot-note">Publish to Community or download HD after Stop · Same engine powers future Live Streaming.</span>
          <div style="display:flex;gap:8px">
            <button type="button" class="vs-btn" data-vs-close>Cancel</button>
            <button type="button" class="vs-btn vs-btn-rec" id="vsStartBtn">● Start Recording</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    st.launchEl = wrap;

    wrap.addEventListener('click', e => {
      if (e.target === wrap || e.target.closest('[data-vs-close]')) { close(); return; }
      const lb = e.target.closest('[data-vs-layout]');
      if (lb) { setLayout(lb.dataset.vsLayout); return; }
      const sb = e.target.closest('.vs-seg button');
      if (sb) {
        const grp = sb.parentElement.dataset.vsSeg;
        const val = sb.dataset.val;
        if (grp === 'shape') st.shape = val;
        if (grp === 'size') st.size = val;
        if (grp === 'pos') { st.pos = val; st.nx = null; st.ny = null; }
        if (grp === 'captureMode') st.captureMode = val;
        savePrefs();
        syncLauncherUI();
      }
    });
    wrap.querySelector('#vsOptPrivacy').addEventListener('change', e => applyPrivacyShield(e.target.checked));
    wrap.querySelector('#vsOptAutoFrame').addEventListener('change', e => { st.autoFrame = e.target.checked; savePrefs(); syncLauncherUI(); });
    wrap.querySelector('#vsOptGuide').addEventListener('change', e => { st.showGuide = e.target.checked; });
    wrap.querySelector('#vsStartBtn').addEventListener('click', () => startRecording());
    return wrap;
  }

  function syncLauncherUI() {
    if (!st.launchEl) return;
    st.launchEl.querySelectorAll('[data-vs-layout]').forEach(b => b.classList.toggle('is-active', b.dataset.vsLayout === st.layout));
    st.launchEl.querySelector('#vsCornerOpts').style.display = st.layout === 'corner' ? '' : 'none';
    ['shape', 'size', 'pos', 'captureMode'].forEach(grp => {
      st.launchEl.querySelectorAll(`.vs-seg[data-vs-seg="${grp}"] button`).forEach(b => b.classList.toggle('is-active', b.dataset.val === st[grp]));
    });
    st.launchEl.querySelector('#vsOptPrivacy').checked = st.privacyOn;
    st.launchEl.querySelector('#vsOptAutoFrame').checked = st.autoFrame;
    st.launchEl.querySelector('#vsPreviewBadge').textContent = st.autoFrame ? 'CENTER STAGE ON' : 'FIXED CAM';
    const b = st.launchEl.querySelector('#vsStorageBadge');
    if (b) {
      b.textContent = st.serverConfig.r2_configured ? 'Cloudflare R2 Ready' : 'HD Download + Local Storage';
    }
  }

  function buildHudAndLiveCam() {
    if (!st.liveCamEl) {
      const cam = document.createElement('div');
      cam.className = 'vs-live-cam';
      cam.id = 'vsLiveCam';
      cam.hidden = true;
      cam.innerHTML = '<canvas width="480" height="360"></canvas><span class="vs-live-cam-tag">Drag to move</span>';
      document.body.appendChild(cam);
      st.liveCamEl = cam;

      let drag = null;
      cam.addEventListener('pointerdown', e => {
        const r = cam.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
        cam.setPointerCapture(e.pointerId);
      });
      cam.addEventListener('pointermove', e => {
        if (!drag) return;
        const maxX = Math.max(1, window.innerWidth - drag.w);
        const maxY = Math.max(1, window.innerHeight - drag.h);
        const x = clamp(e.clientX - drag.dx, 8, maxX - 8);
        const y = clamp(e.clientY - drag.dy, 8, maxY - 8);
        cam.style.left = Math.round(x) + 'px';
        cam.style.top = Math.round(y) + 'px';
        cam.style.right = 'auto';
        cam.style.bottom = 'auto';
        st.nx = x / maxX;
        st.ny = y / maxY;
      });
      cam.addEventListener('pointerup', () => { drag = null; });
    }

    if (!st.hudEl) {
      const hud = document.createElement('div');
      hud.className = 'vs-hud';
      hud.id = 'vsRecHud';
      hud.hidden = true;
      hud.setAttribute('role', 'toolbar');
      hud.setAttribute('aria-label', 'Video Recording Controls');
      hud.innerHTML = `
        <span class="vs-hud-rec"><span class="vs-hud-dot"></span><span id="vsHudTimer">00:00 / 05:00</span></span>
        <span class="vs-hud-sep"></span>
        <span class="vs-hud-mic"><i></i><i></i><i></i><i></i><i></i></span>
        <button type="button" class="vs-hud-btn" data-vs-hud="pause">❚❚ Pause</button>
        <button type="button" class="vs-hud-btn" data-vs-hud="layout">⇄ Side-by-Side</button>
        <button type="button" class="vs-hud-btn is-on" data-vs-hud="privacy">🛡 P&amp;L Hidden</button>
        <button type="button" class="vs-hud-btn is-stop" data-vs-hud="stop">■ Stop</button>
      `;
      document.body.appendChild(hud);
      st.hudEl = hud;

      hud.addEventListener('click', e => {
        const b = e.target.closest('[data-vs-hud]');
        if (!b) return;
        const act = b.dataset.vsHud;
        if (act === 'pause') togglePause();
        if (act === 'layout') setLayout(st.layout === 'corner' ? 'side' : 'corner');
        if (act === 'privacy') applyPrivacyShield(!st.privacyOn);
        if (act === 'stop') stopRecording();
      });

      // Allow dragging the HUD pill anywhere inside viewport
      let hdrag = null;
      hud.addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        const r = hud.getBoundingClientRect();
        hdrag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
        hud.setPointerCapture(e.pointerId);
      });
      hud.addEventListener('pointermove', e => {
        if (!hdrag) return;
        hud.style.left = Math.round(clamp(e.clientX - hdrag.dx, 8, window.innerWidth - hdrag.w - 8)) + 'px';
        hud.style.top = Math.round(clamp(e.clientY - hdrag.dy, 8, window.innerHeight - hdrag.h - 8)) + 'px';
        hud.style.bottom = 'auto';
        hud.style.transform = 'none';
      });
      hud.addEventListener('pointerup', () => { hdrag = null; });
    }
  }

  function syncLiveCamUI() {
    if (!st.liveCamEl) return;
    const show = st.recording && st.layout === 'corner';
    st.liveCamEl.hidden = !show;
    st.liveCamEl.classList.toggle('is-circle', st.shape === 'circle');
    st.liveCamEl.classList.remove('size-sm', 'size-md', 'size-lg');
    st.liveCamEl.classList.add('size-' + st.size);
    const lc = st.liveCamEl.querySelector('canvas');
    if (lc) {
      const tw = st.shape === 'circle' ? 400 : 480;
      const th = st.shape === 'circle' ? 400 : 360;
      if (lc.width !== tw || lc.height !== th) { lc.width = tw; lc.height = th; }
    }
    if (st.hudEl) {
      const lb = st.hudEl.querySelector('[data-vs-hud="layout"]');
      if (lb) lb.textContent = st.layout === 'corner' ? '⇄ Side-by-Side' : '⇄ Corner Cam';
    }
  }

  // ── Recording Lifecycle ────────────────────────────────────────────────────

  async function refreshConfig() {
    try {
      const r = await fetch('/api/community/videos/config', { credentials: 'same-origin' });
      if (r.ok) st.serverConfig = await r.json();
    } catch (_) {}
    syncLauncherUI();
  }

  async function open() {
    if (st.recording) { toast('Recording already in progress.', 2500); return; }
    buildLauncherDOM();
    buildHudAndLiveCam();
    if (st.prevPrivacyAttr === null) {
      st.prevPrivacyAttr = document.documentElement.getAttribute('data-studio-privacy');
    }
    applyPrivacyShield(true); // ON by default every studio session
    st.launchEl.hidden = false;
    st.launchEl.querySelector('#vsLaunchErr').textContent = '';
    syncLauncherUI();
    refreshConfig();
    try {
      await openCamAndMic();
      st.launchEl.querySelector('#vsMicStatus').textContent = st.micStream ? 'Active' : 'No mic';
    } catch (err) {
      st.launchEl.querySelector('#vsLaunchErr').textContent = err.message || 'Camera permission denied.';
    }
    st.lastFrameTs = 0;
    if (st.previewRafId) cancelAnimationFrame(st.previewRafId);
    if (st.trackTimerId) clearInterval(st.trackTimerId);
    st.trackTimerId = setInterval(runTrackingTick, 120);
    drawLauncherPreview(performance.now());
  }

  function close() {
    if (st.recording) return;
    if (st.launchEl) st.launchEl.hidden = true;
    releaseCaptureStreams();
    restorePrivacyShield();
  }

  function setLayout(layout) {
    if (layout !== 'corner' && layout !== 'side' && layout !== 'vertical') return;
    st.layout = layout;
    savePrefs();
    syncLauncherUI();
    syncLiveCamUI();
  }

  function setAutoFrame(on) {
    st.autoFrame = !!on;
    savePrefs();
    syncLauncherUI();
  }

  function togglePause() {
    if (!st.recorder || !st.recording) return;
    try {
      if (st.paused) {
        st.recorder.resume();
        st.paused = false;
      } else {
        st.recorder.pause();
        st.paused = true;
      }
      if (st.hudEl) {
        st.hudEl.classList.toggle('is-paused', st.paused);
        const pb = st.hudEl.querySelector('[data-vs-hud="pause"]');
        if (pb) pb.textContent = st.paused ? '▶ Resume' : '❚❚ Pause';
      }
    } catch (_) {}
  }

  async function startRecording() {
    if (st.recording) return;
    const errEl = st.launchEl && st.launchEl.querySelector('#vsLaunchErr');
    if (errEl) errEl.textContent = '';
    if (!st.camStream) {
      try { await openCamAndMic(); } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Please allow camera access first.';
        return;
      }
    }
    // Capture workspace tab when selected and supported
    if (st.captureMode === 'workspace' && navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
      try {
        st.dispStream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser', frameRate: { ideal: 30, max: 30 } },
          audio: false,
          preferCurrentTab: true,
          selfBrowserSurface: 'include',
        });
        const vTrack = st.dispStream.getVideoTracks()[0];
        if (vTrack) {
          vTrack.addEventListener('ended', () => { if (st.recording) stopRecording(); });
          // Optional Region Capture to crop cleanly to the workspace
          if (root.CropTarget && typeof root.CropTarget.fromElement === 'function' && typeof vTrack.cropTo === 'function') {
            try {
              const targetEl = document.querySelector('.workspace') || document.body;
              const ct = await root.CropTarget.fromElement(targetEl);
              await vTrack.cropTo(ct);
            } catch (_) {}
          }
        }
        st.dispVideo = document.createElement('video');
        st.dispVideo.muted = true;
        st.dispVideo.playsInline = true;
        st.dispVideo.srcObject = st.dispStream;
        await st.dispVideo.play().catch(() => {});
      } catch (_) {
        toast('Workspace share skipped — capturing chart canvas + webcam.', 3400);
        st.dispStream = null;
        st.dispVideo = null;
      }
    }

    if (st.previewRafId) { cancelAnimationFrame(st.previewRafId); st.previewRafId = 0; }
    if (st.trackTimerId) { clearInterval(st.trackTimerId); st.trackTimerId = 0; }
    if (st.launchEl) st.launchEl.hidden = true;

    st.compCanvas = document.createElement('canvas');
    st.compCanvas.width = st.layout === 'vertical' ? 1080 : 1920;
    st.compCanvas.height = st.layout === 'vertical' ? 1920 : 1080;
    st.compCtx = st.compCanvas.getContext('2d');
    st.lastFrameTs = 0;
    renderCompositeFrame(performance.now());

    const canvasStream = st.compCanvas.captureStream(24);
    const tracks = [...canvasStream.getVideoTracks()];
    if (st.processedAudioTrack) tracks.push(st.processedAudioTrack);
    st.compStream = new MediaStream(tracks);

    st.mimeType = pickSupportedMimeType();
    st.chunks = [];
    const recOpts = { mimeType: st.mimeType, videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 };
    try {
      st.recorder = new MediaRecorder(st.compStream, recOpts);
    } catch (_) {
      st.mimeType = 'video/webm';
      st.recorder = new MediaRecorder(st.compStream);
    }
    st.recorder.ondataavailable = e => { if (e.data && e.data.size > 0) st.chunks.push(e.data); };
    st.recorder.onstop = handleRecorderStopped;

    st.recording = true;
    st.paused = false;
    st.elapsedSec = 0;
    st.warned430 = false;
    st.recorder.start(1000);

    buildHudAndLiveCam();
    st.hudEl.hidden = false;
    st.hudEl.classList.remove('is-paused', 'is-warn');
    st.hudEl.querySelector('#vsHudTimer').textContent = '00:00 / 05:00';
    st.hudEl.querySelector('[data-vs-hud="pause"]').textContent = '❚❚ Pause';
    syncLiveCamUI();

    st.trackTimerId = setInterval(runTrackingTick, 85);
    st.timerId = setInterval(() => {
      if (!st.recording || st.paused) return;
      st.elapsedSec += 1;
      const timerEl = st.hudEl && st.hudEl.querySelector('#vsHudTimer');
      if (timerEl) timerEl.textContent = `${fmtTime(st.elapsedSec)} / 05:00`;
      if (st.elapsedSec >= WARN_DURATION_SEC && !st.warned430) {
        st.warned430 = true;
        if (st.hudEl) st.hudEl.classList.add('is-warn');
        toast('30 seconds left on the 5:00 Video Idea limit.', 3500);
      }
      if (st.elapsedSec >= MAX_DURATION_SEC) stopRecording();
    }, 1000);
    st.rafId = requestAnimationFrame(renderCompositeFrame);
  }

  function stopRecording() {
    if (!st.recording) return;
    st.recording = false;
    st.recordedDuration = Math.max(1, st.elapsedSec);
    if (st.hudEl) st.hudEl.hidden = true;
    if (st.liveCamEl) st.liveCamEl.hidden = true;
    try {
      if (st.recorder && st.recorder.state !== 'inactive') st.recorder.stop();
      else handleRecorderStopped();
    } catch (_) {
      handleRecorderStopped();
    }
  }

  async function handleRecorderStopped() {
    releaseCaptureStreams();
    restorePrivacyShield();
    const baseMime = String(st.mimeType || 'video/webm').split(';')[0];
    if (baseMime === 'video/mp4' && st.chunks.length && st.recordedDuration > 0) {
      try {
        const firstBuf = new Uint8Array(await st.chunks[0].arrayBuffer());
        patchMp4MvhdDuration(firstBuf, st.recordedDuration);
        st.chunks[0] = new Blob([firstBuf], { type: baseMime });
      } catch (_) {}
    }
    st.blob = new Blob(st.chunks, { type: baseMime });
    st.chunks = [];
    if (st.blobUrl) { try { URL.revokeObjectURL(st.blobUrl); } catch (_) {} }
    st.blobUrl = URL.createObjectURL(st.blob);
    const trimmed = clampTrim(0, st.recordedDuration, st.recordedDuration);
    st.trimStart = trimmed.start;
    st.trimEnd = trimmed.end;
    st.covers = [];
    st.selectedCoverIdx = 0;
    openReviewModal();
  }

  // ── Post-Record Review, Cover Frames, Download & Publish ───────────────────

  async function extractCoverFrames(videoUrl, durationSec) {
    const out = [];
    const probe = document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.src = videoUrl;
    await new Promise(res => {
      probe.onloadedmetadata = res;
      probe.onerror = res;
      setTimeout(res, 1500);
    });
    const w = 640;
    const h = probe.videoHeight && probe.videoWidth ? Math.round(w * (probe.videoHeight / probe.videoWidth)) : 360;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const fracs = [0.08, 0.35, 0.65, 0.90];
    for (let i = 0; i < fracs.length; i++) {
      const ts = clamp(durationSec * fracs[i], 0, Math.max(0.1, durationSec - 0.1));
      await new Promise(res => {
        const done = () => res();
        probe.onseeked = done;
        setTimeout(done, 400);
        try { probe.currentTime = ts; } catch (_) { done(); }
      });
      try {
        ctx.drawImage(probe, 0, 0, w, h);
        out.push({ ts, dataUrl: c.toDataURL('image/jpeg', 0.84) });
      } catch (_) {}
    }
    return out;
  }

  function buildReviewDOM() {
    if (st.reviewEl) return st.reviewEl;
    const wrap = document.createElement('div');
    wrap.className = 'vs-overlay';
    wrap.id = 'vsReviewOverlay';
    wrap.hidden = true;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Review and Publish Video Idea');
    wrap.innerHTML = `
      <div class="vs-modal">
        <div class="vs-modal-hdr">
          <div class="vs-modal-title">
            <h2>Review &amp; Publish Video Idea</h2>
            <span class="vs-chip" id="vsRevMeta">00:00 · 1080p</span>
            <span class="vs-chip vs-chip-warn" id="vsRevStorage">Direct Stream</span>
          </div>
          <button type="button" class="vs-close" data-vs-rev="discard" aria-label="Discard and close">×</button>
        </div>
        <div class="vs-review-body">
          <div>
            <div class="vs-review-video-wrap" id="vsRevVidWrap">
              <video id="vsRevVideo" controls playsinline></video>
            </div>
            <div class="vs-trim-box">
              <div class="vs-trim-head">
                <span>Trim Clip (Start / End)</span>
                <span id="vsTrimReadout">00:00 → 00:00</span>
              </div>
              <div class="vs-trim-rail"><div class="vs-trim-win" id="vsTrimWin"></div></div>
              <div class="vs-trim-sliders">
                <label>Start <input type="range" id="vsTrimStart" min="0" max="10" step="0.5" value="0" /></label>
                <label>End <input type="range" id="vsTrimEnd" min="1" max="10" step="0.5" value="10" /></label>
              </div>
            </div>
            <div class="vs-covers" id="vsCoversRow">
              <span class="vs-covers-lbl">Cover frame:</span>
            </div>
          </div>
          <div>
            <div class="vs-field">
              <label for="vsPubTitle">Title</label>
              <input class="vs-input" id="vsPubTitle" maxlength="120" placeholder="e.g. XAU/USD 1H — Why POC 3623.75 Held" />
            </div>
            <div class="vs-field-row">
              <div class="vs-field">
                <label for="vsPubSym">Symbol</label>
                <input class="vs-input" id="vsPubSym" maxlength="32" />
              </div>
              <div class="vs-field">
                <label for="vsPubTf">Timeframe</label>
                <input class="vs-input" id="vsPubTf" maxlength="12" />
              </div>
            </div>
            <div class="vs-field">
              <label>Direction / Bias</label>
              <div class="vs-bias-row" id="vsBiasRow">
                <button type="button" class="vs-bias-btn is-active" data-dir="long">▲ Bullish</button>
                <button type="button" class="vs-bias-btn" data-dir="short">▼ Bearish</button>
                <button type="button" class="vs-bias-btn" data-dir="neutral">● Neutral</button>
              </div>
            </div>
            <div class="vs-field">
              <label for="vsPubBody">Analysis Notes</label>
              <textarea class="vs-textarea" id="vsPubBody" rows="3" placeholder="Explain your structure, key level, trigger, and invalidation…"></textarea>
            </div>
            <label class="vs-toggle-row" style="margin-bottom:8px">
              <span><b>Educational analysis only</b><small>Not financial advice or a signal service (required)</small></span>
              <input type="checkbox" id="vsPubDisc" checked />
            </label>
            <div class="vs-err" id="vsRevErr"></div>
            <div class="vs-prog" id="vsProgWrap" hidden><div class="vs-prog-fill" id="vsProgFill"></div></div>
            <div class="vs-review-actions">
              <button type="button" class="vs-btn vs-btn-primary" id="vsPubBtn">Publish to Community</button>
              <div class="vs-review-sub-actions">
                <button type="button" class="vs-btn" id="vsDlBtn">↓ Download HD Video</button>
                <button type="button" class="vs-btn vs-btn-danger" data-vs-rev="discard">Discard</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    st.reviewEl = wrap;

    wrap.querySelectorAll('[data-vs-rev="discard"]').forEach(b => b.addEventListener('click', discardRecording));
    wrap.querySelector('#vsDlBtn').addEventListener('click', downloadRecording);
    wrap.querySelector('#vsPubBtn').addEventListener('click', publishRecording);
    wrap.querySelector('#vsBiasRow').addEventListener('click', e => {
      const b = e.target.closest('.vs-bias-btn');
      if (!b) return;
      wrap.querySelectorAll('.vs-bias-btn').forEach(x => x.classList.remove('is-active'));
      b.classList.add('is-active');
    });
    const onTrim = () => {
      const s = Number(wrap.querySelector('#vsTrimStart').value);
      const e = Number(wrap.querySelector('#vsTrimEnd').value);
      const t = clampTrim(s, e, st.recordedDuration);
      st.trimStart = t.start;
      st.trimEnd = t.end;
      const pctL = (t.start / Math.max(1, st.recordedDuration)) * 100;
      const pctR = 100 - (t.end / Math.max(1, st.recordedDuration)) * 100;
      const win = wrap.querySelector('#vsTrimWin');
      win.style.left = pctL.toFixed(1) + '%';
      win.style.right = pctR.toFixed(1) + '%';
      wrap.querySelector('#vsTrimReadout').textContent = `${fmtTime(t.start)} → ${fmtTime(t.end)} (${fmtTime(t.duration)} kept)`;
    };
    wrap.querySelector('#vsTrimStart').addEventListener('input', onTrim);
    wrap.querySelector('#vsTrimEnd').addEventListener('input', onTrim);
    return wrap;
  }

  async function openReviewModal() {
    const el = buildReviewDOM();
    const info = getActiveChartInfo();
    el.hidden = false;
    el.querySelector('#vsRevVidWrap').classList.toggle('is-vertical', st.layout === 'vertical');
    const vid = el.querySelector('#vsRevVideo');
    vid.src = st.blobUrl;
    const mb = st.blob ? (st.blob.size / (1024 * 1024)).toFixed(1) : '0.0';
    el.querySelector('#vsRevMeta').textContent = `${fmtTime(st.recordedDuration)} · ${mb} MB`;
    el.querySelector('#vsRevStorage').textContent = st.serverConfig.r2_configured ? 'Cloudflare R2' : 'Local / HD Ready';
    el.querySelector('#vsPubTitle').value = `${info.sym} ${info.tf} — Live Chart Breakdown`;
    el.querySelector('#vsPubSym').value = info.sym;
    el.querySelector('#vsPubTf').value = info.tf.toLowerCase();
    el.querySelector('#vsPubBody').value = `Walkthrough of ${info.sym} (${info.tf})${info.poc != null ? ' around POC ' + Number(info.poc).toFixed(2) : ''}. Explaining structure, trigger, and invalidation level.`;
    el.querySelector('#vsRevErr').textContent = '';
    el.querySelector('#vsProgWrap').hidden = true;
    el.querySelector('#vsPubBtn').disabled = false;

    const sIn = el.querySelector('#vsTrimStart');
    const eIn = el.querySelector('#vsTrimEnd');
    sIn.max = String(Math.max(1, st.recordedDuration));
    eIn.max = String(Math.max(1, st.recordedDuration));
    sIn.value = '0';
    eIn.value = String(Math.max(1, st.recordedDuration));
    sIn.dispatchEvent(new Event('input'));

    const covRow = el.querySelector('#vsCoversRow');
    covRow.innerHTML = '<span class="vs-covers-lbl">Cover frame:</span>';
    st.covers = await extractCoverFrames(st.blobUrl, st.recordedDuration);
    st.covers.forEach((cv, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vs-cover-btn' + (i === 0 ? ' is-active' : '');
      btn.innerHTML = `<img src="${cv.dataUrl}" alt="Cover frame ${i + 1}" />`;
      btn.addEventListener('click', () => {
        st.selectedCoverIdx = i;
        covRow.querySelectorAll('.vs-cover-btn').forEach(x => x.classList.remove('is-active'));
        btn.classList.add('is-active');
      });
      covRow.appendChild(btn);
    });
  }

  function downloadRecording() {
    if (!st.blobUrl) return;
    const info = getActiveChartInfo();
    const ext = String(st.mimeType || '').includes('mp4') ? 'mp4' : 'webm';
    const safeSym = String(info.sym).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const a = document.createElement('a');
    a.href = st.blobUrl;
    a.download = `protrader-${safeSym}-${info.tf.toLowerCase()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Downloading HD video…', 2800);
  }

  function discardRecording() {
    if (st.publishing) return;
    if (st.reviewEl) st.reviewEl.hidden = true;
    if (st.blobUrl) { try { URL.revokeObjectURL(st.blobUrl); } catch (_) {} st.blobUrl = ''; }
    st.blob = null;
    st.covers = [];
  }

  function xhrPut(url, blob, headers, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      xhr.withCredentials = !/^https?:\/\//i.test(url) || url.startsWith(window.location.origin);
      if (headers) {
        Object.keys(headers).forEach(k => xhr.setRequestHeader(k, headers[k]));
      }
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && typeof onProgress === 'function') onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          let json = null;
          try { json = JSON.parse(xhr.responseText); } catch (_) {}
          resolve(json);
        } else {
          reject(new Error(`Upload failed (${xhr.status}).`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during video upload.'));
      xhr.send(blob);
    });
  }

  async function publishRecording() {
    if (!st.blob || st.publishing || !st.reviewEl) return;
    const errEl = st.reviewEl.querySelector('#vsRevErr');
    const progWrap = st.reviewEl.querySelector('#vsProgWrap');
    const progFill = st.reviewEl.querySelector('#vsProgFill');
    const pubBtn = st.reviewEl.querySelector('#vsPubBtn');
    errEl.textContent = '';

    const title = st.reviewEl.querySelector('#vsPubTitle').value.trim();
    const body = st.reviewEl.querySelector('#vsPubBody').value.trim();
    const sym = st.reviewEl.querySelector('#vsPubSym').value.trim();
    const tf = st.reviewEl.querySelector('#vsPubTf').value.trim();
    const activeBias = st.reviewEl.querySelector('.vs-bias-btn.is-active');
    const direction = activeBias ? activeBias.dataset.dir : 'neutral';
    const disc = st.reviewEl.querySelector('#vsPubDisc').checked;

    if (title.length < 4) { errEl.textContent = 'Add a short title (at least 4 characters).'; return; }
    if (body.length < 10) { errEl.textContent = 'Add brief analysis notes (at least 10 characters).'; return; }
    if (!disc) { errEl.textContent = 'Please accept the educational disclaimer before publishing.'; return; }

    st.publishing = true;
    pubBtn.disabled = true;
    progWrap.hidden = false;
    progFill.style.width = '5%';

    try {
      // 1. Optional cover frame snapshot
      let snapshotId = null;
      const cover = st.covers[st.selectedCoverIdx];
      if (cover && cover.dataUrl) {
        const sr = await fetch('/api/community/snapshots', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_base64: cover.dataUrl,
            symbol: sym || 'XAU/USD',
            timeframe: tf || '1h',
            theme: document.documentElement.getAttribute('data-theme') || 'dark',
            stripped_account_info: st.privacyOn,
            stripped_order_labels: st.privacyOn,
            drawings_count: 1,
          }),
        });
        if (sr.status === 401) throw new Error('Sign in first to publish (your recording is safe — or Download HD).');
        if (sr.ok) {
          const sdata = await sr.json();
          snapshotId = sdata.id || null;
        }
      }
      progFill.style.width = '18%';

      // 2. Init video upload (R2 presigned OR local disk)
      const cleanMime = String(st.blob.type || st.mimeType || 'video/webm').split(';')[0];
      const ir = await fetch('/api/community/videos/upload-init', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mime_type: cleanMime,
          duration_sec: st.recordedDuration,
          trim_start_sec: st.trimStart,
          trim_end_sec: st.trimEnd,
          width: st.layout === 'vertical' ? 1080 : 1920,
          height: st.layout === 'vertical' ? 1920 : 1080,
          byte_size: st.blob.size,
          layout_mode: st.layout,
          privacy_shield: st.privacyOn,
          symbol: sym,
          timeframe: tf,
          poster_snapshot_id: snapshotId,
        }),
      });
      if (ir.status === 401) throw new Error('Sign in first to publish (or use Download HD Video).');
      if (!ir.ok) {
        const d = await ir.json().catch(() => null);
        throw new Error((d && d.detail) || 'Could not initialize video upload.');
      }
      const initData = await ir.json();
      const videoId = initData.video && initData.video.id;

      // 3. Stream PUT upload with live progress
      await xhrPut(initData.upload_url, st.blob, initData.upload_headers, frac => {
        progFill.style.width = Math.round(20 + frac * 65) + '%';
      });

      // 4. Finalize if direct R2 upload
      if (initData.upload_mode === 'r2_presigned') {
        const cr = await fetch(`/api/community/videos/${encodeURIComponent(videoId)}/complete`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            byte_size: st.blob.size,
            duration_sec: st.recordedDuration,
            trim_start_sec: st.trimStart,
            trim_end_sec: st.trimEnd,
            poster_snapshot_id: snapshotId,
          }),
        });
        if (!cr.ok) throw new Error('Upload succeeded, but finalizing metadata failed.');
      }
      progFill.style.width = '92%';

      // 5. Publish Community Post with attached video_id
      const pr = await fetch('/api/community/posts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          post_type: 'idea',
          title,
          body,
          symbol: sym,
          timeframe: tf,
          direction,
          category: 'general',
          snapshot_id: snapshotId,
          video_id: videoId,
          visibility: 'public',
          disclaimer_accepted: true,
          drawings_count: 1,
        }),
      });
      if (!pr.ok) {
        const d = await pr.json().catch(() => null);
        throw new Error((d && (d.detail?.message || d.detail)) || 'Could not publish video idea.');
      }
      progFill.style.width = '100%';
      toast('Video Idea published to Community!', 4200);
      st.publishing = false;
      discardRecording();
      if (root.COMMUNITY && typeof root.COMMUNITY.openHub === 'function') {
        root.COMMUNITY.openHub('popular');
      }
    } catch (err) {
      st.publishing = false;
      pubBtn.disabled = false;
      errEl.textContent = err.message || 'Publish failed.';
    }
  }

  return {
    MAX_DURATION_SEC,
    AutoFramer,
    computeLayoutRects,
    clampTrim,
    patchMp4MvhdDuration,
    pickSupportedMimeType,
    open,
    close,
    startRecording,
    stopRecording,
    togglePause,
    setLayout,
    setPrivacy: applyPrivacyShield,
    setAutoFrame,
    isRecording: () => st.recording,
    getLiveStream: () => st.compStream,
    state: () => ({
      recording: st.recording,
      paused: st.paused,
      layout: st.layout,
      privacyOn: st.privacyOn,
      autoFrame: st.autoFrame,
      shape: st.shape,
      size: st.size,
      pos: st.pos,
      elapsedSec: st.elapsedSec,
    }),
  };
});
