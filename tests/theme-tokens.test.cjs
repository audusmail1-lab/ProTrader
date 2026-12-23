'use strict';

/**
 * Guard test for the central chart & analysis theme token system (Part 1)
 * and 4K/high-DPI rendering contracts (Part 2).
 *
 * Fails CI if:
 *  1. Any new raw hex/rgb/rgba literal is hardcoded inside chart, indicator,
 *     level, pattern, ARIA drawing, replay, or trade-snapshot JS code.
 *  2. Dark, light, and forest palettes drift out of key parity.
 *  3. Any light-theme text/label/analysis/indicator color falls below WCAG AA
 *     contrast against #FFFFFF (4.5:1 for text & labels, 3.0:1 for strokes).
 *  4. Pre-paint FOUC prevention, theme persistence, instant live redraw,
 *     whole-pixel bitmap rendering, or DPR monitor-change handling regresses.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'protrader_mobile.html'), 'utf8');
const ctraderSrc = fs.readFileSync(path.join(ROOT, 'static/ctrader-trade.js'), 'utf8');
const sessionsSrc = fs.readFileSync(path.join(ROOT, 'static/sessions-v1.js'), 'utf8');

function section(src, startAnchor, endAnchor) {
  const i = src.indexOf(startAnchor);
  assert.ok(i >= 0, `missing start anchor: ${startAnchor}`);
  const j = src.indexOf(endAnchor, i);
  assert.ok(j > i, `missing end anchor: ${endAnchor}`);
  return src.slice(i, j);
}

function parseRgb(colorStr, bgHex) {
  const hexM = /^#([0-9a-f]{6})$/i.exec(colorStr);
  if (hexM) {
    const n = parseInt(hexM[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgbaM = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(colorStr);
  if (rgbaM) {
    const a = rgbaM[4] == null ? 1 : Number(rgbaM[4]);
    const bg = parseRgb(bgHex, '#FFFFFF');
    return [0, 1, 2].map(idx => Math.round(Number(rgbaM[idx + 1]) * a + bg[idx] * (1 - a)));
  }
  throw new Error(`Unsupported color format: ${colorStr}`);
}

function relLuminance(rgb) {
  const lin = rgb.map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(fg, bg) {
  const l1 = relLuminance(parseRgb(fg, bg));
  const l2 = relLuminance(parseRgb(bg, '#FFFFFF'));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function loadThemeRegistry() {
  const src = section(
    html,
    'const CHART_THEMES = Object.freeze({',
    '/* ── chart badges (number markers drawn directly on the canvas)'
  );
  const ctx = vm.createContext({
    Object, Array, Math, window: {},
    document: { documentElement: { getAttribute: () => 'dark' } },
  });
  vm.runInContext(src + ';globalThis.CHART_THEMES=CHART_THEMES;globalThis.CHART_THEME=CHART_THEME;', ctx);
  return { CHART_THEMES: ctx.CHART_THEMES, CHART_THEME: ctx.CHART_THEME };
}

test('CHART_THEMES: dark, light, and forest share exact token parity and meet WCAG contrast', () => {
  const { CHART_THEMES, CHART_THEME } = loadThemeRegistry();
  const darkKeys = Object.keys(CHART_THEMES.dark).sort();
  assert.deepEqual(Object.keys(CHART_THEMES.light).sort(), darkKeys, 'light theme keys must match dark');
  assert.deepEqual(Object.keys(CHART_THEMES.forest).sort(), darkKeys, 'forest theme keys must match dark');

  for (const group of ['analysis', 'fib', 'sessions', 'sources']) {
    const dk = Object.keys(CHART_THEMES.dark[group]).sort();
    assert.deepEqual(Object.keys(CHART_THEMES.light[group]).sort(), dk, `light.${group} keys must match dark`);
    assert.deepEqual(Object.keys(CHART_THEMES.forest[group]).sort(), dk, `forest.${group} keys must match dark`);
  }

  // Light theme WCAG contrast checks against #FFFFFF
  const L = CHART_THEMES.light;
  const lightTextTokens = [
    ['text', L.text],
    ['priceLine', L.priceLine],
    ['ema20', L.ema20],
    ['ema50', L.ema50],
    ['ema200', L.ema200],
    ['bbUpper', L.bbUpper],
    ['bbLower', L.bbLower],
    ['vwap', L.vwap],
    ['rsi', L.rsi],
    ['buy', L.buy],
    ['sell', L.sell],
    ['pending', L.pending],
    ['entry', L.entry],
    ['ticket', L.ticket],
    ['exit', L.exit],
    ['patternBull', L.patternBull],
    ['patternBear', L.patternBear],
    ['patternNeut', L.patternNeut],
    ['drawingDefault', L.drawingDefault],
    ['drawingText', L.drawingText],
    ...Object.entries(L.analysis).map(([k, v]) => [`analysis.${k}`, v]),
    ...Object.entries(L.fib).filter(([k]) => k !== 'transparency').map(([k, v]) => [`fib.${k}`, v]),
    ...Object.entries(L.sessions).map(([k, v]) => [`sessions.${k}`, v]),
    ...Object.entries(L.sources).map(([k, v]) => [`sources.${k}`, v]),
  ];

  for (const [name, color] of lightTextTokens) {
    const cr = contrastRatio(color, '#FFFFFF');
    assert.ok(cr >= 4.5, `Light token ${name} (${color}) contrast vs #FFFFFF is ${cr.toFixed(2)}:1 (< 4.5:1)`);
  }

  // Candles are shapes, not text: 3:1 against the white chart (the stroke rule above)
  for (const k of ['up', 'down', 'wickUp', 'wickDown', 'borderUp', 'borderDown']) {
    const cr = contrastRatio(L[k], '#FFFFFF');
    assert.ok(cr >= 3, `Light candle ${k} (${L[k]}) contrast vs #FFFFFF is ${cr.toFixed(2)}:1 (< 3:1)`);
  }
  assert.equal(L.borderVisible, false, 'light candles have no outline');

  // Crosshair label text vs background in both themes
  assert.ok(contrastRatio(L.crosshairLabelText, L.crosshairLabelBg) >= 4.5, 'Light crosshair label contrast >= 4.5:1');
  assert.ok(contrastRatio(CHART_THEMES.dark.crosshairLabelText, CHART_THEMES.dark.crosshairLabelBg) >= 4.5, 'Dark crosshair label contrast >= 4.5:1');

  // Dark theme primary analysis & indicator tokens vs #0C1018
  const D = CHART_THEMES.dark;
  for (const [k, color] of [
    ['text', D.text], ['ema20', D.ema20], ['ema50', D.ema50], ['ema200', D.ema200],
    ['vwap', D.vwap], ['rsi', D.rsi], ['buy', D.buy], ['sell', D.sell], ['pending', D.pending],
    ...Object.entries(D.analysis).map(([ak, av]) => [`analysis.${ak}`, av]),
  ]) {
    const cr = contrastRatio(color, D.canvasBg);
    assert.ok(cr >= 4.5, `Dark token ${k} (${color}) contrast vs ${D.canvasBg} is ${cr.toFixed(2)}:1 (< 4.5:1)`);
  }

  // Theme-aware zone fills stay visible without obscuring candles
  assert.ok(L.zoneTransparency >= 74 && L.zoneTransparency <= 86, 'light zoneTransparency in balanced range');
  assert.ok(D.zoneTransparency >= 78 && D.zoneTransparency <= 88, 'dark zoneTransparency in balanced range');
  assert.ok(CHART_THEME.fibLevels('light').length >= 11, 'fibLevels builds full level list');
});

test('No hardcoded hex/rgb/rgba colors inside chart, indicator, analysis, replay, or snapshot JS code', () => {
  const colorLiteral = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/g;
  const guardedSections = [
    ['marketSession', section(html, 'function marketSession(', 'function updateTopbar()')],
    ['BADGES', section(html, 'const BADGES = {', 'const CH = {')],
    ['CH', section(html, 'const CH = {', '/* ── public API kept stable for the rest of the app')],
    ['CP_COL', section(html, 'const CP_COL =', 'const CP_LESSONS =')],
    ['COPILOT.place+retheme+specs', section(html, '  place(specs) {', '  candleWhy(k) {')],
    ['REPLAY', section(html, 'const REPLAY = (() => {', 'const AITOOLS = {')],
    ['AITOOLS.draw_and_alert', section(html, '    draw_horizontal_level(', '    remove_ai_drawing(') + '\n' + section(html, '    set_price_alert(', '    list_price_alerts(')],
    ['tradeSnapshotOnChart', section(html, 'function paintTradeSnapshotLines(', 'window.showTradeSnapshotOnChart =')],
  ];

  for (const [label, body] of guardedSections) {
    const stripped = body.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const hits = stripped.match(colorLiteral) || [];
    assert.deepEqual(hits, [], `Found hardcoded color literal(s) in ${label}: ${hits.join(', ')}. Use CHART_THEME tokens instead.`);
  }

  // External modules must read from window.CHART_THEME
  assert.match(ctraderSrc, /window\.CHART_THEME/, 'ctrader-trade.js must read chart colors from window.CHART_THEME');
  assert.match(sessionsSrc, /window\.CHART_THEME/, 'sessions-v1.js must read session colors from window.CHART_THEME');
  assert.match(sessionsSrc, /\[data-theme="light"\]/, 'sessions-v1.js must include light-theme styles');
  assert.match(sessionsSrc, /protrader:theme/, 'sessions-v1.js must react to live theme changes');
});

test('Pre-paint FOUC prevention, theme persistence, instant live redraw, and 4K DPR rendering contracts', () => {
  // 1. Pre-paint script sits in <head> before <style> and reads protrader.theme.v1
  const headPreStyle = section(html, '<head>', '<style>');
  assert.match(headPreStyle, /protrader\.theme\.v1/, 'pre-paint theme restore script must run in <head> before <style>');
  assert.match(headPreStyle, /setAttribute\('data-theme',t\)/, 'pre-paint script must set data-theme synchronously');

  // 2. toggleTheme persists preference and triggers complete live redraw
  const themeBlock = section(html, 'function syncThemeButtons()', '/* ════════════════════════════════════════════════════════════\n   MOBILE PANEL');
  assert.match(themeBlock, /localStorage\.setItem\(CHART_THEME\.STORAGE_KEY/, 'toggleTheme must persist chosen theme');
  assert.match(themeBlock, /CH\.applyTheme\(\)/, 'theme change must redraw CH');
  assert.match(themeBlock, /COPILOT\.rethemeDrawings\(\)/, 'theme change must re-theme ARIA drawings');
  assert.match(themeBlock, /DT\.applyTheme\(\)/, 'theme change must redraw drawing tools');
  assert.match(themeBlock, /REPLAY\.applyTheme\(\)/, 'theme change must re-theme replay chart');
  assert.match(themeBlock, /rethemeTradeSnapshot\(\)/, 'theme change must re-theme trade snapshot lines');
  assert.match(themeBlock, /protrader:theme/, 'theme change must notify external modules');

  // 3. CH.applyTheme updates ALL indicator series, RSI guides, volume, and levels (no stale colors)
  const applyThemeBody = section(html, '  applyTheme() {', '  /* ── drawing overlay');
  for (const token of ['this.ema20', 'this.ema50', 'this.ema200', 'this.bbU', 'this.bbL', 'this.vwap', 'this.rsi', '_rsiLines', 'recolorVolume()', 'this.refreshLevels()', 'labelBackgroundColor']) {
    assert.ok(applyThemeBody.includes(token), `CH.applyTheme must update ${token}`);
  }

  // 4. Part 2: whole-pixel bitmap rendering in BADGES + DPR monitor-change watcher in CH and REPLAY
  const badgesBody = section(html, 'const BADGES = {', 'const CH = {');
  assert.match(badgesBody, /useBitmapCoordinateSpace/, 'BADGES must render in bitmap coordinate space for 1x/2x/4K sharpness');
  assert.match(badgesBody, /Math\.round\(x \* hpr\)/, 'BADGES must snap x coordinates to whole device pixels');
  assert.match(badgesBody, /Math\.round\(cy \* vpr\)/, 'BADGES must snap y coordinates to whole device pixels');

  const chInitBody = section(html, '  init() {', '  ensureRsiPane()');
  assert.match(chInitBody, /CHART_THEME\.watchDpr\(/, 'CH.init must watch devicePixelRatio monitor/zoom changes');
  assert.match(section(html, 'const REPLAY = (() => {', 'function drawTrade()'), /CHART_THEME\.watchDpr\(/, 'REPLAY must watch devicePixelRatio changes');
});
