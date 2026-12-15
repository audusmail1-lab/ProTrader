'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const mcSrc = fs.readFileSync(path.join(ROOT, 'static/multichart-v1.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'protrader_mobile.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'static/sw.js'), 'utf8');

function loadMC() {
  const ctx = vm.createContext({
    window: { addEventListener() {}, innerWidth: 1440 },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    Object, Array, Math, Number, String, Date, Set, Map, JSON,
  });
  vm.runInContext(mcSrc, ctx);
  return ctx.window.MULTICHART;
}

test('multichart-v1.js defines all flexible grid layouts (1, 2, 3, 4, 6, 8 charts)', () => {
  const MC = loadMC();
  const ids = Array.from(MC.LAYOUTS, l => l.id);
  assert.deepEqual(ids, ['1', '2h', '2v', '3v', '3l', '3t', '4', '6', '8']);
  assert.deepEqual(Array.from(MC.LAYOUTS, l => l.count), [1, 2, 2, 3, 3, 3, 4, 6, 8]);
  assert.equal(MC.STORAGE_KEY, 'protrader.multichart.v1');
});

test('findBarAtOrBefore aligns lower-TF cursor timestamps accurately onto higher-TF bars', () => {
  const MC = loadMC();
  const { findBarAtOrBefore } = MC._test;
  // Hourly bars at 08:00, 09:00, 10:00, 11:00
  const bars = [
    { time: 1700000000, close: 100 },
    { time: 1700003600, close: 102 },
    { time: 1700007200, close: 105 },
    { time: 1700010800, close: 103 },
  ];
  assert.equal(findBarAtOrBefore(bars, 1699999000), null);
  assert.equal(findBarAtOrBefore(bars, 1700000000).close, 100);
  // 09:45 on a 15m chart aligns to the enclosing 09:00 1H bar
  assert.equal(findBarAtOrBefore(bars, 1700003600 + 2700).close, 102);
  // 10:15 aligns to 10:00
  assert.equal(findBarAtOrBefore(bars, 1700007200 + 900).close, 105);
  // Future timestamp clamps to latest bar
  assert.equal(findBarAtOrBefore(bars, 1700099999).close, 103);
});

test('multichart-v1.js uses CHART_THEME tokens and integrates all shell & sw.js hooks', () => {
  assert.match(mcSrc, /window\.CHART_THEME/, 'multichart-v1.js must read chart colors from window.CHART_THEME');
  assert.match(mcSrc, /protrader:theme/, 'multichart-v1.js must react immediately to theme changes');
  assert.match(mcSrc, /watchDpr/, 'multichart-v1.js must subscribe to DPR monitor changes');
  assert.match(mcSrc, /setCrosshairPosition/, 'multichart-v1.js must sync crosshairs via LWC setCrosshairPosition');
  assert.match(mcSrc, /clearCrosshairPosition/, 'multichart-v1.js must clear synced crosshairs on mouse leave');

  // Verify host hooks in protrader_mobile.html and static/sw.js
  for (const token of [
    'id="mcLayoutBtn"',
    'id="mcGrid"',
    'id="mcHdr0"',
    '/static/multichart-v1.js?v=v111-20261215',
    'MULTICHART.onPrimaryCrosshair',
    'MULTICHART.onPrimaryDrawingsChanged',
    'MULTICHART.armTool',
    'MULTICHART.interceptSetTF',
    'MULTICHART.onPrimaryTF',
    'MULTICHART.interceptSelectPair',
    'MULTICHART.onPrimarySymbol',
    'MULTICHART.syncIndicators',
    'MULTICHART.onTick',
    'MULTICHART.onWsOpen',
    'MULTICHART.refreshTimeFormat',
  ]) {
    assert.ok(html.includes(token), `protrader_mobile.html missing multi-chart hook: ${token}`);
  }
  assert.ok(sw.includes('/static/multichart-v1.js?v=v111-20261215'), 'static/sw.js must cache multichart-v1.js');
  assert.match(mcSrc, /screenshotPanes\s*\(/, 'multichart-v1.js must expose screenshotPanes() for full-workspace snapshots');
});
