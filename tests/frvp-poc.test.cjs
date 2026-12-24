'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FRVP = require(path.join(ROOT, 'static/frvp-poc-v1.js'));

function makeRangeCandles() {
  const t0 = 1700000000;
  const bars = [];
  // Sharp low spike down to 3500 (thin acceptance)
  bars.push({ time: t0 + 0 * 3600, open: 3560, high: 3570, low: 3500, close: 3555, vol: 0 });
  bars.push({ time: t0 + 1 * 3600, open: 3555, high: 3580, low: 3550, close: 3578, vol: 0 });
  // Heavy consolidation cluster right around 3620 (24 bars spanning 3612..3628)
  for (let i = 2; i < 26; i++) {
    const mid = 3620 + ((i % 3) - 1) * 2;
    bars.push({ time: t0 + i * 3600, open: mid - 3, high: mid + 7, low: mid - 7, close: mid + 3, vol: 0 });
  }
  // Sharp high spike up to 3720 (thin acceptance)
  bars.push({ time: t0 + 26 * 3600, open: 3630, high: 3720, low: 3625, close: 3680, vol: 0 });
  bars.push({ time: t0 + 27 * 3600, open: 3680, high: 3700, low: 3675, close: 3695, vol: 0 });
  return bars;
}

test('Zero-volume Deriv-style candles: POC lands inside consolidation cluster, NOT row 0', () => {
  const bars = makeRangeCandles();
  assert.equal(FRVP.hasRealVolume(bars), false);

  const norm = FRVP.normalizeBarsForVolumeProfile(bars);
  assert.equal(norm.length, bars.length);
  assert.ok(norm.every(b => b.volume > 0), 'Every zero-volume bar must receive positive TPO weight');

  const vp = FRVP.computeRangeProfile(bars, bars[0].time, bars[27].time, { rows: 24, vaShare: 0.7 });
  assert.ok(vp, 'Expected valid profile');
  assert.equal(vp.isProxy, true);
  assert.equal(vp.barsCount, 28);
  assert.ok(vp.pocIdx > 0, `POC must not collapse to row 0 (got row ${vp.pocIdx})`);
  assert.ok(vp.poc >= 3610 && vp.poc <= 3630, `Expected POC near 3620 consolidation, got ${vp.poc}`);
  assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah, 'Must satisfy VAL <= POC <= VAH');
  assert.ok(vp.maxTotal > 0);
  assert.equal(vp.isNaked, true);
  assert.equal(vp.testedTime, null);
});

test('Real-volume candles: high-volume price cluster dictates POC and isProxy=false', () => {
  const t0 = 1700000000;
  const bars = [];
  for (let i = 0; i < 12; i++) {
    const px = 100 + i * 2;
    const vol = (i === 8) ? 50000 : 100; // massive spike at 116
    bars.push({ time: t0 + i * 900, open: px - 0.5, high: px + 1, low: px - 1, close: px + 0.5, vol });
  }
  assert.equal(FRVP.hasRealVolume(bars), true);
  const norm = FRVP.normalizeBarsForVolumeProfile(bars);
  assert.equal(norm[8].volume, 50000);
  const vp = FRVP.computeRangeProfile(bars, bars[0].time, bars[11].time, { rows: 24, vaShare: 0.7 });
  assert.ok(vp);
  assert.equal(vp.isProxy, false);
  assert.ok(vp.poc >= 114.5 && vp.poc <= 117.5, `Expected POC near 116 high-volume bar, got ${vp.poc}`);
  assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah);
});

test('Naked vs Tested POC detection tracks first post-range bar touching POC', () => {
  const base = makeRangeCandles();
  const rangeEnd = base[27].time;
  const vpNaked = FRVP.computeRangeProfile(base, base[0].time, rangeEnd, { rows: 24, vaShare: 0.7 });
  assert.equal(vpNaked.isNaked, true);

  // Append bars strictly above POC (still naked) then one bar dipping through POC (tested)
  const extended = base.concat([
    { time: rangeEnd + 3600, open: 3695, high: 3705, low: 3685, close: 3700, vol: 0 },
    { time: rangeEnd + 7200, open: 3700, high: 3702, low: vpNaked.poc - 2, close: 3670, vol: 0 },
    { time: rangeEnd + 10800, open: 3670, high: 3690, low: 3665, close: 3685, vol: 0 },
  ]);
  const vpTested = FRVP.computeRangeProfile(extended, base[0].time, rangeEnd, { rows: 24, vaShare: 0.7 });
  assert.equal(vpTested.isNaked, false);
  assert.equal(vpTested.testedTime, rangeEnd + 7200);
});

test('Hygiene: zero inline onclick handlers in static/frvp-poc-v1.js', () => {
  const src = fs.readFileSync(path.join(ROOT, 'static/frvp-poc-v1.js'), 'utf8');
  assert.doesNotMatch(src, /\bonclick\s*=/i, 'External JS must not contain inline onclick handlers');
});
