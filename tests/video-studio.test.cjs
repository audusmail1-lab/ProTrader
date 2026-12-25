'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const VS = require(path.join(ROOT, 'static/video-studio-v1.js'));

test('MAX_DURATION_SEC is 300 seconds (5:00 cap)', () => {
  assert.equal(VS.MAX_DURATION_SEC, 300);
});

test('AutoFramer tracks target smoothly with damped spring and respects deadzone', () => {
  const f = new VS.AutoFramer();
  f.setTarget(0.75, 0.35, 0.32);
  let state = null;
  for (let i = 0; i < 60; i++) state = f.step(0.033, true);
  assert.ok(state.cx > 0.68 && state.cx < 0.78, `expected cx near 0.75, got ${state.cx}`);
  assert.ok(state.cy > 0.30 && state.cy < 0.40, `expected cy near 0.35, got ${state.cy}`);
  assert.ok(state.zoom >= 1.08 && state.zoom <= 1.42, `unexpected zoom ${state.zoom}`);

  const crop = f.cropRect(1280, 720, 400, 300);
  assert.ok(crop.sx >= 0 && crop.sy >= 0);
  assert.ok(crop.sx + crop.sw <= 1280.1 && crop.sy + crop.sh <= 720.1);

  // Disabled auto-frame smoothly returns to center 1.0x
  for (let i = 0; i < 80; i++) state = f.step(0.033, false);
  assert.ok(Math.abs(state.cx - 0.5) < 0.02);
  assert.ok(Math.abs(state.zoom - 1.0) < 0.02);
});

test('computeLayoutRects handles Floating Corner Cam, Side-by-Side Split, and Vertical 9:16', () => {
  const corner = VS.computeLayoutRects('corner', 1920, 1080, { shape: 'circle', size: 'md', pos: 'br' });
  assert.equal(corner.chart.w, 1920);
  assert.equal(corner.chart.h, 1080);
  assert.equal(corner.cam.shape, 'circle');
  assert.equal(corner.cam.w, corner.cam.h);
  assert.ok(corner.cam.x > 1400 && corner.cam.y > 600);

  const side = VS.computeLayoutRects('side', 1920, 1080);
  assert.equal(side.chart.w + side.rail.w, 1920);
  assert.ok(side.rail.x === side.chart.w, 'zero overlap between chart and creator rail');
  assert.ok(side.cam.x >= side.rail.x);

  const vert = VS.computeLayoutRects('vertical', 1080, 1920);
  assert.equal(vert.chart.h + vert.cam.h, 1920);
  assert.equal(vert.cam.y, vert.chart.h);
});

test('clampTrim enforces valid non-empty ranges inside 5:00 cap', () => {
  const t1 = VS.clampTrim(10, 95, 120);
  assert.deepEqual(t1, { start: 10, end: 95, duration: 85 });

  const t2 = VS.clampTrim(90, 20, 120);
  assert.equal(t2.start, 90);
  assert.equal(t2.end, 120);

  const t3 = VS.clampTrim(-5, 999, 600);
  assert.equal(t3.start, 0);
  assert.equal(t3.end, 300);
});

test('pickSupportedMimeType prefers MP4/VP9 in order', () => {
  assert.equal(VS.pickSupportedMimeType(t => t.includes('avc1')), 'video/mp4;codecs=avc1,mp4a.40.2');
  assert.equal(VS.pickSupportedMimeType(t => t.includes('vp9')), 'video/webm;codecs=vp9,opus');
  assert.equal(VS.pickSupportedMimeType(() => false), 'video/webm');
});

test('Hygiene: zero inline onclick HTML attributes in video-studio-v1.js and community-v1.js', () => {
  for (const rel of ['static/video-studio-v1.js', 'static/community-v1.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/(?<!\.)\bonclick\s*=/i.test(src), false, `Found inline onclick attribute in ${rel}`);
  }
});
