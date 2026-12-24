/* Multi-chart split view (TradingView-style flexible grids + sync).
   Supports 1, 2, 3, 4, 6, and 8 charts in one workspace, independent symbol &
   timeframe per pane, one-click top-down presets, maximize/restore, and
   optional syncing for Crosshair, Symbol, Timeframe, and Drawings.
   Secondary panes reuse cached/one-shot history + bounded live ticks so they
   consume zero extra Deriv candle subscriptions. */
(function () {
  'use strict';

  const STORAGE_KEY = 'protrader.multichart.v1';
  const DRAWINGS_KEY = 'protrader.drawings.v1';
  const TFS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];
  const TF_LABEL = { '1m': '1M', '5m': '5M', '15m': '15M', '1h': '1H', '4h': '4H', '1d': '1D', '1w': '1W' };
  const TV_INTERVAL = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': '1D', '1w': '1W' };
  const TF_LADDER = ['15m', '1h', '4h', '1d', '5m', '1w', '1m', '15m'];
  const DEFAULT_PAIRS = ['frxEURUSD', 'frxGBPUSD', 'frxXAUUSD', 'cryBTCUSD', 'frxUSDJPY', 'R_50', 'frxNAS100', 'frxAUDUSD'];

  const LAYOUTS = [
    { id: '1',  count: 1, label: 'Single chart',       group: '1',
      svg: '<rect x="2" y="2" width="16" height="12" rx="1.5"/>' },
    { id: '2h', count: 2, label: '2 side by side',     group: '2',
      svg: '<rect x="2" y="2" width="7" height="12" rx="1.2"/><rect x="11" y="2" width="7" height="12" rx="1.2"/>' },
    { id: '2v', count: 2, label: '2 stacked',          group: '2',
      svg: '<rect x="2" y="2" width="16" height="5.2" rx="1.2"/><rect x="2" y="8.8" width="16" height="5.2" rx="1.2"/>' },
    { id: '3v', count: 3, label: '3 columns',          group: '3',
      svg: '<rect x="1.5" y="2" width="4.6" height="12" rx="1"/><rect x="7.7" y="2" width="4.6" height="12" rx="1"/><rect x="13.9" y="2" width="4.6" height="12" rx="1"/>' },
    { id: '3l', count: 3, label: '1 large + 2 right',  group: '3',
      svg: '<rect x="2" y="2" width="8.5" height="12" rx="1.2"/><rect x="12" y="2" width="6" height="5.2" rx="1"/><rect x="12" y="8.8" width="6" height="5.2" rx="1"/>' },
    { id: '3t', count: 3, label: '1 top + 2 bottom',   group: '3',
      svg: '<rect x="2" y="2" width="16" height="5.2" rx="1.2"/><rect x="2" y="8.8" width="7.2" height="5.2" rx="1"/><rect x="10.8" y="8.8" width="7.2" height="5.2" rx="1"/>' },
    { id: '4',  count: 4, label: '4 grid (2×2)',       group: '4+',
      svg: '<rect x="2" y="2" width="7" height="5.2" rx="1"/><rect x="11" y="2" width="7" height="5.2" rx="1"/><rect x="2" y="8.8" width="7" height="5.2" rx="1"/><rect x="11" y="8.8" width="7" height="5.2" rx="1"/>' },
    { id: '6',  count: 6, label: '6 grid (3×2)',       group: '4+',
      svg: '<rect x="1.5" y="2" width="4.6" height="5.2" rx=".9"/><rect x="7.7" y="2" width="4.6" height="5.2" rx=".9"/><rect x="13.9" y="2" width="4.6" height="5.2" rx=".9"/><rect x="1.5" y="8.8" width="4.6" height="5.2" rx=".9"/><rect x="7.7" y="8.8" width="4.6" height="5.2" rx=".9"/><rect x="13.9" y="8.8" width="4.6" height="5.2" rx=".9"/>' },
    { id: '8',  count: 8, label: '8 grid (4×2)',       group: '4+',
      svg: '<rect x="1.2" y="2" width="3.5" height="5.2" rx=".8"/><rect x="5.9" y="2" width="3.5" height="5.2" rx=".8"/><rect x="10.6" y="2" width="3.5" height="5.2" rx=".8"/><rect x="15.3" y="2" width="3.5" height="5.2" rx=".8"/><rect x="1.2" y="8.8" width="3.5" height="5.2" rx=".8"/><rect x="5.9" y="8.8" width="3.5" height="5.2" rx=".8"/><rect x="10.6" y="8.8" width="3.5" height="5.2" rx=".8"/><rect x="15.3" y="8.8" width="3.5" height="5.2" rx=".8"/>' },
  ];
  const LAYOUT_MAP = Object.fromEntries(LAYOUTS.map(l => [l.id, l]));

  /* ── helpers reading host app globals safely ─────────────── */
  function g(name) { try { return typeof window !== 'undefined' ? window[name] : undefined; } catch (_) { return undefined; } }
  function hostS() { return typeof S !== 'undefined' ? S : (g('S') || { sym: 'frxEURUSD', symLabel: 'EUR/USD', dp: 5, tf: '15m', ind: { ema: false, bb: false, vol: false, rsi: false }, candles: [], wsConnected: false }); }
  function hostPairs() { return typeof PAIRS !== 'undefined' ? PAIRS : (g('PAIRS') || []); }
  function hostPairMap() { return typeof PAIR_MAP !== 'undefined' ? PAIR_MAP : (g('PAIR_MAP') || {}); }
  function hostTfSec(tf) {
    const map = typeof TF_SEC !== 'undefined' ? TF_SEC : { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 };
    return map[tf] || 900;
  }
  function hostTfBase(tf) { return typeof tfBase === 'function' ? tfBase(tf) : (tf === '1w' ? '1d' : tf); }
  function hostDerivSym(id) { return typeof derivSym === 'function' ? derivSym(id) : id; }
  function hostAgg(raw, tf) { return typeof aggregateCandles === 'function' ? aggregateCandles(raw, tf) : raw.slice(); }
  function hostPalette() {
    if (typeof window !== 'undefined' && window.CHART_THEME && window.CHART_THEME.get) return window.CHART_THEME.get();
    return {
      mode: 'dark', bg: 'transparent', text: '#94A3B8', grid: 'rgba(148,163,184,0.065)', border: 'rgba(148,163,184,0.16)',
      separator: 'rgba(148,163,184,0.16)', separatorHover: 'rgba(79,140,255,0.28)', crosshair: 'rgba(148,163,184,0.52)',
      crosshairLabelBg: '#2563EB', priceLine: 'rgba(96,165,250,0.82)', up: '#26A69A', down: '#EF5350',
      wickUp: '#26A69A', wickDown: '#EF5350', borderUp: '#26A69A', borderDown: '#EF5350', borderVisible: false,
      volUp: 'rgba(38,166,154,0.38)', volDown: 'rgba(239,83,80,0.38)', ema20: '#60A5FA', ema50: '#FBBF24',
      ema200: '#A78BFA', bbUpper: 'rgba(167,139,250,0.58)', bbLower: 'rgba(167,139,250,0.58)', vwap: '#22D3EE',
      rsi: '#FACC15', rsiGuide: 'rgba(148,163,184,0.32)',
    };
  }
  function pairMeta(id) {
    const pm = hostPairMap();
    if (pm[id]) return pm[id];
    return { id, label: id, sym: id, dp: 4, flag: '' };
  }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function isPhone() { return typeof isMobile === 'function' ? isMobile() : (typeof window !== 'undefined' && window.innerWidth <= 820); }
  function lwcLib() { return typeof LWC !== 'undefined' ? LWC : (typeof window !== 'undefined' ? window.LightweightCharts : null); }
  function drawLib() { return typeof window !== 'undefined' ? window.LightweightChartsDrawing : null; }

  /* ── pure math helpers (matching CH indicators) ──────────── */
  function cleanCandles(arr) {
    const out = [];
    let last = -1;
    for (const c of arr || []) {
      if (!c || !Number.isFinite(c.time) || !Number.isFinite(c.open) || !Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) continue;
      if (c.time > last) { out.push({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, vol: Number(c.vol) || 0 }); last = c.time; }
      else if (c.time === last && out.length) out[out.length - 1] = { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, vol: Number(c.vol) || 0 };
    }
    return out;
  }
  function calcEmaArr(closes, period) {
    if (typeof calcEMA === 'function') return calcEMA(closes, period);
    const out = new Array(closes.length).fill(NaN);
    if (!closes.length) return out;
    const k = 2 / (period + 1);
    let e = closes[0]; out[0] = e;
    for (let i = 1; i < closes.length; i++) { e = closes[i] * k + e * (1 - k); out[i] = e; }
    return out;
  }
  function calcBbArr(closes, period, mult) {
    if (typeof calcBB === 'function') return calcBB(closes, period, mult);
    const out = new Array(closes.length).fill(null);
    for (let i = period - 1; i < closes.length; i++) {
      let sum = 0; for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      const m = sum / period;
      let v = 0; for (let j = i - period + 1; j <= i; j++) { const d = closes[j] - m; v += d * d; }
      const sd = Math.sqrt(v / period);
      out[i] = { upper: m + mult * sd, mid: m, lower: m - mult * sd };
    }
    return out;
  }
  function calcRsiArr(closes, period = 14) {
    if (typeof calcRSI === 'function') return calcRSI(closes, period);
    const out = new Array(closes.length).fill(NaN);
    if (closes.length <= period) return out;
    let gs = 0, ls = 0;
    for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) gs += d; else ls -= d; }
    let ag = gs / period, al = ls / period;
    out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
      al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }
  function vwapSeries(cd) {
    const out = []; let pv = 0, vv = 0;
    for (const c of cd) {
      const tp = (c.high + c.low + c.close) / 3, v = c.vol || 0;
      pv += tp * v; vv += v;
      out.push(vv > 0 ? pv / vv : tp);
    }
    return out;
  }
  function findBarAtOrBefore(candles, targetTime) {
    if (!candles || !candles.length || !Number.isFinite(targetTime)) return null;
    if (targetTime < candles[0].time) return null;
    let lo = 0, hi = candles.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (candles[mid].time <= targetTime) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return candles[ans] || null;
  }

  /* ── state ────────────────────────────────────────────────── */
  const state = {
    layout: '1',
    active: 0,
    maximized: null,       // null or pane index 0..N-1
    sync: { crosshair: true, symbol: false, timeframe: false, drawings: true },
    configs: [],           // saved per-slot { sym, tf } for slots 1..7
    panes: [],             // live SecondaryPane objects for slots 1..N-1 (index 0 is CH)
    mounted: false,
    popOpen: false,
    symPickerPane: null,
    _syncingCrosshair: false,
    _syncingDrawings: false,
    _syncingNav: false,
    _crosshairRaf: 0,
    _pendingCrosshair: null,
  };

  /* ── CSS (injected once, strictly theme-tokenized) ─────────── */
  const CSS = `
  .mc-grid{flex:1;min-width:0;min-height:0;position:relative;display:grid;grid-template-columns:1fr;grid-template-rows:1fr;gap:0}
  .mc-grid[data-layout="1"]>.chart-wrap{width:100%;height:100%}
  .mc-grid:not([data-layout="1"]){gap:4px;padding:4px;background:var(--bg-1)}
  .mc-grid[data-layout="2h"]{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:minmax(0,1fr)}
  .mc-grid[data-layout="2v"]{grid-template-columns:minmax(0,1fr);grid-template-rows:repeat(2,minmax(0,1fr))}
  .mc-grid[data-layout="3v"]{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:minmax(0,1fr)}
  .mc-grid[data-layout="3l"]{grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);grid-template-rows:repeat(2,minmax(0,1fr))}
  .mc-grid[data-layout="3l"]>[data-mc-pane="0"]{grid-row:1 / 3}
  .mc-grid[data-layout="3t"]{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:minmax(0,1.25fr) minmax(0,1fr)}
  .mc-grid[data-layout="3t"]>[data-mc-pane="0"]{grid-column:1 / 3}
  .mc-grid[data-layout="4"]{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr))}
  .mc-grid[data-layout="6"]{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr))}
  .mc-grid[data-layout="8"]{grid-template-columns:repeat(4,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr))}
  .mc-grid.is-maximized{grid-template-columns:minmax(0,1fr)!important;grid-template-rows:minmax(0,1fr)!important;gap:0!important;padding:0!important}
  .mc-grid.is-maximized>[data-mc-pane]:not(.is-max-pane){display:none!important}
  .mc-grid.is-maximized>.is-max-pane{grid-column:1 / -1!important;grid-row:1 / -1!important;border-radius:0!important}

  .mc-grid:not([data-layout="1"])>[data-mc-pane]{position:relative;min-width:0;min-height:0;overflow:hidden;border-radius:10px;border:1.5px solid var(--bd-1);background:var(--bg-2);display:flex;flex-direction:column;transition:border-color 120ms ease}
  .mc-grid:not([data-layout="1"])>[data-mc-pane].is-active{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue-glow)}
  .mc-grid:not([data-layout="1"]) #lwChart{top:32px;height:calc(100% - 32px)}
  .mc-grid:not([data-layout="1"]) #ohlcBar{display:none!important}

  .mc-pane-hdr{position:relative;z-index:26;height:32px;flex:none;display:flex;align-items:center;gap:4px;padding:0 6px;border-bottom:1px solid var(--bd-1);background:var(--bg-2);font-size:12px;color:var(--tx-2);user-select:none;min-width:0}
  .mc-pane-hdr[hidden]{display:none!important}
  .mc-pane-idx{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:5px;background:var(--bg-3);color:var(--tx-3);font:600 10px/1 var(--font-mono);flex:none}
  [data-mc-pane].is-active .mc-pane-idx{background:var(--blue);color:#fff}
  .mc-sym-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 6px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--tx-1);font:600 12px/1 var(--font-display);cursor:pointer;white-space:nowrap;flex:none}
  .mc-sym-btn:hover{background:var(--bg-3);border-color:var(--bd-1)}
  .mc-sym-btn svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:2;opacity:.65}
  .mc-tf-sel{height:24px;padding:0 4px;border:1px solid var(--bd-1);border-radius:6px;background:var(--bg-3);color:var(--tx-1);font:600 11px var(--font-mono);cursor:pointer;flex:none}
  .mc-tf-sel:hover,.mc-tf-sel:focus{border-color:var(--blue);outline:none}
  .mc-ohlc{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 11.5px var(--font-mono);font-variant-numeric:tabular-nums;color:var(--tx-2);padding:0 4px}
  .mc-ohlc b{color:var(--tx-1);font-weight:600}
  .mc-ohlc .up{color:var(--green-lt)}.mc-ohlc .dn{color:var(--red-lt)}
  .mc-hdr-acts{display:flex;align-items:center;gap:2px;flex:none;margin-left:auto}
  .mc-hdr-btn{width:24px;height:24px;display:grid;place-items:center;border:0;border-radius:6px;background:transparent;color:var(--tx-3);cursor:pointer;padding:0}
  .mc-hdr-btn:hover{background:var(--bg-3);color:var(--tx-1)}
  .mc-hdr-btn.is-on{color:var(--blue);background:var(--blue-glow)}
  .mc-hdr-btn svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}

  .mc-pane-canvas{position:relative;flex:1;min-height:0;width:100%;touch-action:none}
  .mc-pane-status{position:absolute;inset:32px 0 0 0;z-index:5;display:grid;place-items:center;pointer-events:none;font:500 12px var(--font-display);color:var(--tx-3);background:transparent}
  .mc-pane-status[hidden]{display:none}
  .mc-pane-status span{padding:5px 10px;border-radius:8px;background:var(--bg-3);border:1px solid var(--bd-1)}

  /* toolbar button & popover */
  #mcLayoutBtn{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;min-height:30px;border-radius:7px;cursor:pointer;font-size:13px;font-weight:500;color:var(--tx-2);background:transparent;border:1px solid transparent}
  #mcLayoutBtn:hover,#mcLayoutBtn[aria-expanded="true"]{color:var(--tx-1);background:var(--bg-3)}
  #mcLayoutBtn.is-split{color:var(--blue-lt);background:var(--blue-glow);border-color:var(--bd-3)}
  #mcLayoutBtn svg{width:18px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4}
  .mc-pop{position:fixed;z-index:1350;width:316px;max-width:calc(100vw - 20px);max-height:calc(100dvh - 80px);overflow:auto;padding:12px 14px 14px;border-radius:14px;background:var(--bg-2);border:1px solid var(--bd-2);box-shadow:0 20px 56px rgba(0,0,0,.45);color:var(--tx-1);font-family:var(--font-display)}
  .mc-pop[hidden]{display:none}
  .mc-pop-h{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
  .mc-pop-h strong{font-size:13px;font-weight:600;color:var(--tx-1)}
  .mc-pop-h small{font-size:11px;color:var(--tx-3)}
  .mc-sec{font-size:10.5px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--tx-3);margin:10px 0 6px}
  .mc-sec:first-of-type{margin-top:2px}
  .mc-grid-btns{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
  .mc-lay-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:8px 4px;border-radius:9px;border:1px solid var(--bd-1);background:var(--bg-3);color:var(--tx-2);cursor:pointer;font:500 11px var(--font-display);transition:border-color 110ms,background 110ms,color 110ms}
  .mc-lay-btn:hover{border-color:var(--bd-3);color:var(--tx-1)}
  .mc-lay-btn.is-on{border-color:var(--blue);background:var(--blue-glow);color:var(--blue-lt);font-weight:600}
  .mc-lay-btn svg{width:24px;height:18px;fill:none;stroke:currentColor;stroke-width:1.4}
  .mc-presets{display:grid;gap:5px}
  .mc-preset-btn{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;border:1px solid var(--bd-1);background:var(--bg-3);color:var(--tx-1);font:500 12px var(--font-display);cursor:pointer;text-align:left}
  .mc-preset-btn:hover{border-color:var(--blue);background:var(--blue-glow)}
  .mc-preset-btn span{font:500 11px var(--font-mono);color:var(--tx-3)}
  .mc-sync-list{display:grid;gap:4px}
  .mc-sync-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 8px;border-radius:8px;cursor:pointer;font-size:12.5px;color:var(--tx-1)}
  .mc-sync-row:hover{background:var(--bg-3)}
  .mc-sync-row small{display:block;font-size:11px;color:var(--tx-3)}
  .mc-sync-row input[type=checkbox]{appearance:none;-webkit-appearance:none;width:32px;height:18px;flex:none;border-radius:999px;background:var(--bd-2);position:relative;cursor:pointer;margin:0;transition:background .15s}
  .mc-sync-row input[type=checkbox]::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:left .15s}
  .mc-sync-row input[type=checkbox]:checked{background:var(--blue)}
  .mc-sync-row input[type=checkbox]:checked::after{left:16px}

  /* per-pane symbol picker popover */
  .mc-sym-pop{position:fixed;z-index:1360;width:252px;max-height:340px;display:flex;flex-direction:column;border-radius:12px;background:var(--bg-2);border:1px solid var(--bd-2);box-shadow:0 18px 48px rgba(0,0,0,.45);overflow:hidden;color:var(--tx-1);font-family:var(--font-display)}
  .mc-sym-pop[hidden]{display:none}
  .mc-sym-pop input{margin:8px;padding:7px 10px;border-radius:8px;border:1px solid var(--bd-2);background:var(--bg-3);color:var(--tx-1);font:500 13px var(--font-display);outline:none}
  .mc-sym-pop input:focus{border-color:var(--blue)}
  .mc-sym-list{overflow:auto;padding:0 6px 6px;display:grid;gap:1px}
  .mc-sym-grp{font:600 10px var(--font-display);letter-spacing:.07em;text-transform:uppercase;color:var(--tx-3);padding:8px 6px 3px}
  .mc-sym-opt{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:var(--tx-1);font:500 12.5px var(--font-display);cursor:pointer;text-align:left}
  .mc-sym-opt:hover{background:var(--bg-3)}
  .mc-sym-opt.is-cur{background:var(--blue-glow);color:var(--blue-lt);font-weight:600}
  .mc-sym-opt small{font:500 11px var(--font-mono);color:var(--tx-3)}

  [data-theme="light"] .mc-pop,[data-theme="light"] .mc-sym-pop{box-shadow:0 16px 44px rgba(15,23,42,.16)}
  [data-theme="light"] .mc-grid:not([data-layout="1"])>[data-mc-pane]{background:#FFFFFF;border-color:rgba(15,23,42,.13)}
  [data-theme="light"] .mc-grid:not([data-layout="1"])>[data-mc-pane].is-active{border-color:var(--blue);box-shadow:0 0 0 1px rgba(29,78,216,.20)}
  [data-theme="light"] .mc-pane-hdr{background:#FFFFFF;border-bottom-color:rgba(15,23,42,.09)}
  [data-theme="light"] .mc-grid:not([data-layout="1"]){background:#E2E8F0}

  /* Phones keep a compact bar while allowing top-down 2-chart stacked split (2v) */
  @media (max-width:820px),(max-height:520px) and (pointer:coarse){
    #mcLayoutBtn,.mc-pop,.mc-sym-pop{display:none!important}
    .mc-grid[data-layout="1"]{grid-template-columns:1fr!important;grid-template-rows:1fr!important;gap:0!important;padding:0!important}
    .mc-grid[data-layout="1"] .mc-pane,.mc-grid[data-layout="1"] .mc-pane-hdr{display:none!important}
    .mc-grid[data-layout="1"] #lwChart{top:26px!important;height:auto!important}
    .mc-grid[data-layout="1"] #ohlcBar{display:flex!important}
    .mc-grid:not([data-layout="1"]){grid-template-columns:1fr!important;grid-template-rows:repeat(2,minmax(0,1fr))!important;gap:4px!important;padding:4px!important}
    .mc-grid:not([data-layout="1"]) .mc-pane-hdr{height:28px;padding:0 6px}
  }`;

  /* ── persistence ──────────────────────────────────────────── */
  function saveState() {
    try {
      const payload = {
        layout: state.layout,
        sync: state.sync,
        configs: state.configs.slice(0, 7),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
  }
  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return;
      if (raw.layout && LAYOUT_MAP[raw.layout]) state.layout = raw.layout;
      if (raw.sync && typeof raw.sync === 'object') {
        for (const k of ['crosshair', 'symbol', 'timeframe', 'drawings']) {
          if (typeof raw.sync[k] === 'boolean') state.sync[k] = raw.sync[k];
        }
      }
      if (Array.isArray(raw.configs)) {
        const pm = hostPairMap();
        state.configs = raw.configs.slice(0, 7).map(c => ({
          sym: (c && pm[c.sym]) ? c.sym : hostS().sym,
          tf: (c && TFS.includes(c.tf)) ? c.tf : '1h',
        }));
      }
    } catch (_) {}
  }

  /* ── drawings storage sync helpers ────────────────────────── */
  function readAllDrawings() {
    try { return JSON.parse(localStorage.getItem(DRAWINGS_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function writeSymbolDrawings(sym, list) {
    try {
      const all = readAllDrawings();
      if (Array.isArray(list) && list.length) all[sym] = list;
      else delete all[sym];
      localStorage.setItem(DRAWINGS_KEY, JSON.stringify(all));
    } catch (_) {}
  }
  function getSymbolDrawings(sym) {
    const all = readAllDrawings();
    return Array.isArray(all[sym]) ? all[sym] : [];
  }

  /* ── secondary pane class ─────────────────────────────────── */
  class SecondaryPane {
    constructor(idx, sym, tf) {
      this.idx = idx;
      this.sym = sym;
      this.tf = tf;
      this.candles = [];
      this.rawCandles = [];
      this.hasVolume = false;
      this.indState = null;
      this.hovering = false;
      this.loadGen = 0;
      this.chart = null;
      this.candle = null;
      this.volume = null;
      this.ema20 = null;
      this.ema50 = null;
      this.ema200 = null;
      this.bbU = null;
      this.bbL = null;
      this.vwap = null;
      this.rsi = null;
      this.rsiLines = [];
      this.dm = null;
      this.dmLoading = false;
      this.ro = null;
      this.dprUnwatch = null;
      this._dprRaf = 0;
      this._roRaf = 0;

      this.el = document.createElement('div');
      this.el.className = 'mc-pane';
      this.el.dataset.mcPane = String(idx);
      this.el.innerHTML = `
        <div class="mc-pane-hdr">
          <span class="mc-pane-idx">${idx + 1}</span>
          <button type="button" class="mc-sym-btn" data-mc-sym title="Change chart instrument"><span></span><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button>
          <select class="mc-tf-sel" data-mc-tf aria-label="Pane ${idx + 1} timeframe">${TFS.map(t => `<option value="${t}">${TF_LABEL[t]}</option>`).join('')}</select>
          <span class="mc-ohlc" data-mc-ohlc>—</span>
          <div class="mc-hdr-acts">
            <button type="button" class="mc-hdr-btn" data-mc-promote title="Load into main analysis &amp; trade workspace" aria-label="Focus in main workspace"><svg viewBox="0 0 24 24"><path d="M12 3l2.6 5.3 5.9.8-4.3 4.1 1 5.8L12 16.2 6.8 19l1-5.8-4.3-4.1 5.9-.8z"/></svg></button>
            <button type="button" class="mc-hdr-btn" data-mc-max title="Maximize pane (Alt+Enter)" aria-label="Maximize pane"><svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></button>
          </div>
        </div>
        <div class="mc-pane-canvas"></div>
        <div class="mc-pane-status" hidden><span>Loading…</span></div>`;

      this.hdrEl = this.el.querySelector('.mc-pane-hdr');
      this.symBtn = this.el.querySelector('[data-mc-sym]');
      this.tfSel = this.el.querySelector('[data-mc-tf]');
      this.ohlcEl = this.el.querySelector('[data-mc-ohlc]');
      this.canvasEl = this.el.querySelector('.mc-pane-canvas');
      this.statusEl = this.el.querySelector('.mc-pane-status');
      this.maxBtn = this.el.querySelector('[data-mc-max]');
      this.promoteBtn = this.el.querySelector('[data-mc-promote]');

      this.el.addEventListener('pointerdown', () => MC.setActive(this.idx));
      this.symBtn.addEventListener('click', e => { e.stopPropagation(); MC.setActive(this.idx); MC.openSymPicker(this.idx, this.symBtn); });
      this.tfSel.addEventListener('change', e => { e.stopPropagation(); MC.setActive(this.idx); MC.setPaneTF(this.idx, e.target.value, true); });
      this.maxBtn.addEventListener('click', e => { e.stopPropagation(); MC.toggleMaximize(this.idx); });
      this.promoteBtn.addEventListener('click', e => { e.stopPropagation(); MC.promoteToPrimary(this.idx); });
    }

    mount(gridEl) {
      gridEl.appendChild(this.el);
      this.updateHeader();
      this.initChart();
      this.loadHistory();
    }

    dp() { return Number.isFinite(pairMeta(this.sym).dp) ? pairMeta(this.sym).dp : 4; }
    priceFormat() { const d = this.dp(); return { type: 'price', precision: d, minMove: Math.pow(10, -d) }; }

    initChart() {
      const L = lwcLib();
      if (!L || !this.canvasEl) return;
      const p = hostPalette();
      const self = this;

      this.chart = L.createChart(this.canvasEl, {
        autoSize: true,
        layout: {
          background: { type: 'solid', color: p.bg },
          textColor: p.text,
          fontFamily: "'Geist',system-ui,sans-serif",
          fontSize: 11,
          panes: { separatorColor: p.separator, separatorHoverColor: p.separatorHover, enableResize: true },
        },
        grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
        rightPriceScale: { borderColor: p.border, scaleMargins: { top: 0.08, bottom: 0.08 }, alignLabels: false },
        timeScale: {
          borderColor: p.border, timeVisible: true, secondsVisible: false,
          rightOffset: 4, barSpacing: 6, minBarSpacing: 0.8,
          tickMarkFormatter: (t, type) => {
            if (t == null) return '';
            const sec = typeof t === 'number' ? t : Date.UTC(t.year, t.month - 1, t.day) / 1000;
            return typeof TZ !== 'undefined' ? TZ.tick(sec, type) : '';
          },
        },
        crosshair: {
          mode: L.CrosshairMode.Normal,
          vertLine: { color: p.crosshair, width: 1, style: L.LineStyle.Dashed, labelBackgroundColor: p.crosshairLabelBg },
          horzLine: { color: p.crosshair, width: 1, style: L.LineStyle.Dashed, labelBackgroundColor: p.crosshairLabelBg },
        },
        localization: {
          priceFormatter: v => Number(v).toFixed(self.dp()),
          timeFormatter: t => {
            if (t == null) return '';
            const sec = typeof t === 'number' ? t : Date.UTC(t.year, t.month - 1, t.day) / 1000;
            if (typeof TZ === 'undefined') return '';
            const parts = TZ.parts(sec);
            return hostTfSec(self.tf) >= 86400 ? `${parts.day} ${parts.mon} ${parts.year}` : parts.full;
          },
        },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
      });

      this.candle = this.chart.addSeries(L.CandlestickSeries, {
        upColor: p.up, downColor: p.down,
        wickUpColor: p.wickUp, wickDownColor: p.wickDown,
        borderVisible: !!p.borderVisible, borderUpColor: p.borderUp, borderDownColor: p.borderDown,
        priceFormat: this.priceFormat(),
        priceLineWidth: 1, priceLineColor: p.priceLine,
      });

      const mkLine = (color, width, style) => this.chart.addSeries(L.LineSeries, {
        color, lineWidth: width || 1,
        lineStyle: style === undefined ? L.LineStyle.Solid : style,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        priceFormat: this.priceFormat(),
      });
      this.ema20 = mkLine(p.ema20, 2);
      this.ema50 = mkLine(p.ema50, 1, L.LineStyle.Dashed);
      this.ema200 = mkLine(p.ema200, 2, L.LineStyle.Dashed);
      this.bbU = mkLine(p.bbUpper, 1, L.LineStyle.Dotted);
      this.bbL = mkLine(p.bbLower, 1, L.LineStyle.Dotted);
      this.vwap = mkLine(p.vwap, 1, L.LineStyle.Dashed);

      this.volume = this.chart.addSeries(L.HistogramSeries, {
        priceFormat: { type: 'volume' }, priceScaleId: 'vol',
        priceLineVisible: false, lastValueVisible: false,
      });
      this.chart.priceScale('vol').applyOptions({ visible: false, scaleMargins: { top: 0.88, bottom: 0 } });
      if (typeof this.applyIndicatorVisibility === 'function') this.applyIndicatorVisibility();

      this.chart.subscribeCrosshairMove(param => {
        const bar = param && param.seriesData ? param.seriesData.get(this.candle) : null;
        this.hovering = !!bar;
        if (bar) this.updateOhlc(bar);
        else if (this.candles.length) this.updateOhlc(this.candles[this.candles.length - 1]);
        if (!state._syncingCrosshair) {
          MC.broadcastCrosshair(this.idx, param && param.time != null ? param.time : null, bar ? bar.close : null);
        }
      });

      this.ro = new ResizeObserver(() => {
        if (this._roRaf) return;
        this._roRaf = requestAnimationFrame(() => {
          this._roRaf = 0;
          if (this.dm) { try { this.dm.redraw(); } catch (_) {} }
        });
      });
      this.ro.observe(this.canvasEl);

      if (window.CHART_THEME && window.CHART_THEME.watchDpr) {
        this.dprUnwatch = window.CHART_THEME.watchDpr(() => this.refreshResolution());
      }

      this.initDrawings();
      this.applyIndicatorVisibility();
    }

    initDrawings() {
      const DL = drawLib();
      if (!DL || !this.chart || !this.candle) return;
      try {
        this.dm = new DL.DrawingManager(this.chart, this.candle, {
          magnet: 'weak',
          stayInDrawingMode: false,
          interval: TV_INTERVAL[this.tf] || undefined,
          fontFamily: "'Geist',system-ui,sans-serif",
          bars: () => {
            if (window.FRVP_POC && window.FRVP_POC.normalizeBarsForVolumeProfile) {
              return window.FRVP_POC.normalizeBarsForVolumeProfile(this.candles);
            }
            const hasVol = this.candles.filter(b => Number(b.vol) > 0).length >= Math.max(3, Math.floor(this.candles.length * 0.1));
            return this.candles.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: hasVol ? (b.vol || 0) : Math.max(1e-6, Math.abs(b.high - b.low)) }));
          },
          timeInfo: () => ({
            timeZone: (typeof TZ !== 'undefined' && TZ.mode === 'utc') ? 'UTC' : (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
            intraday: this.tf !== '1d' && this.tf !== '1w',
          }),
        });
        const onEdit = () => {
          if (this.dmLoading || state._syncingDrawings) return;
          MC.onSecondaryDrawingsChanged(this);
        };
        this.dm.on('add', onEdit);
        this.dm.on('remove', onEdit);
        this.dm.on('gestureEnd', onEdit);
        this.loadDrawings();
      } catch (_) { this.dm = null; }
    }

    loadDrawings() {
      if (!this.dm) return;
      this.dmLoading = true;
      try {
        this.dm.clear();
        const list = getSymbolDrawings(this.sym);
        if (list.length) this.dm.importJSON(JSON.stringify(list));
        this.dm.setInterval(TV_INTERVAL[this.tf] || undefined);
        this.dm.redraw();
      } catch (_) {} finally { this.dmLoading = false; }
    }

    exportDrawings() {
      if (!this.dm) return [];
      try { return JSON.parse(this.dm.exportJSON()) || []; } catch (_) { return []; }
    }

    importDrawings(list) {
      if (!this.dm) return;
      this.dmLoading = true;
      try {
        this.dm.clear();
        if (Array.isArray(list) && list.length) this.dm.importJSON(JSON.stringify(list));
        this.dm.redraw();
      } catch (_) {} finally { this.dmLoading = false; }
    }

    refreshResolution() {
      if (!this.chart || !this.canvasEl || this._dprRaf) return;
      this._dprRaf = requestAnimationFrame(() => {
        this._dprRaf = 0;
        if (!this.chart || !this.canvasEl) return;
        const w = Math.floor(this.canvasEl.clientWidth), h = Math.floor(this.canvasEl.clientHeight);
        if (w > 0 && h > 0) { try { this.chart.resize(w, h, true); } catch (_) {} }
        if (this.dm) { try { this.dm.redraw(); } catch (_) {} }
      });
    }

    ensureRsi() {
      const L = lwcLib();
      if (this.rsi || !this.chart || !L) return;
      const p = hostPalette();
      this.rsi = this.chart.addSeries(L.LineSeries, {
        color: p.rsi, lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
        priceScaleId: 'rsi', priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
        autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
      });
      this.chart.priceScale('rsi').applyOptions({ visible: false, scaleMargins: { top: 0.74, bottom: 0.14 } });
      this.rsiLines = [30, 70].map(lvl => this.rsi.createPriceLine({
        price: lvl, color: p.rsiGuide, lineWidth: 1, lineStyle: L.LineStyle.Dotted, axisLabelVisible: false,
      }));
      requestAnimationFrame(() => this.layoutScales());
    }

    layoutScales() {
      if (!this.chart) return;
      const on = hostS().ind || {};
      const volOn = !!on.vol && this.hasVolume;
      const rsiOn = !!on.rsi;
      const bottom = (rsiOn ? 0.30 : 0) + (volOn ? 0.12 : 0.06);
      this.chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: Math.min(0.5, bottom) } });
      if (rsiOn && this.rsi) {
        this.chart.priceScale('rsi').applyOptions({ scaleMargins: { top: 1 - (volOn ? 0.40 : 0.30), bottom: volOn ? 0.14 : 0.02 } });
      }
      if (volOn) {
        this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.90, bottom: 0 } });
      }
    }

    applyIndicatorVisibility() {
      if (!this.chart) return;
      const on = hostS().ind || {};
      const showEma = !!on.ema, showBb = !!on.bb, showVol = !!on.vol && this.hasVolume;
      [this.ema20, this.ema50, this.ema200, this.vwap].forEach(s => s && s.applyOptions({ visible: showEma }));
      [this.bbU, this.bbL].forEach(s => s && s.applyOptions({ visible: showBb }));
      if (this.volume) this.volume.applyOptions({ visible: showVol });
      if (on.rsi) {
        this.ensureRsi();
        if (this.rsi) {
          this.rsi.applyOptions({ visible: true });
          if (this.candles.length) {
            const arr = calcRsiArr(this.candles.map(c => c.close));
            this.rsi.setData(this.candles.map((c, i) => (Number.isFinite(arr[i]) ? { time: c.time, value: arr[i] } : null)).filter(Boolean));
          }
        }
      } else if (this.rsi) {
        this.rsi.applyOptions({ visible: false });
      }
      this.layoutScales();
    }

    applyTheme() {
      if (!this.chart) return;
      const p = hostPalette();
      this.chart.applyOptions({
        layout: {
          background: { type: 'solid', color: p.bg },
          textColor: p.text,
          fontFamily: "'Geist',system-ui,sans-serif",
          fontSize: 11,
          panes: { separatorColor: p.separator, separatorHoverColor: p.separatorHover },
        },
        grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
        rightPriceScale: { borderColor: p.border },
        timeScale: { borderColor: p.border },
        crosshair: {
          vertLine: { color: p.crosshair, labelBackgroundColor: p.crosshairLabelBg },
          horzLine: { color: p.crosshair, labelBackgroundColor: p.crosshairLabelBg },
        },
      });
      if (this.candle) {
        this.candle.applyOptions({
          upColor: p.up, downColor: p.down, wickUpColor: p.wickUp, wickDownColor: p.wickDown,
          borderVisible: !!p.borderVisible, borderUpColor: p.borderUp, borderDownColor: p.borderDown,
          priceLineColor: p.priceLine,
        });
      }
      if (this.ema20) this.ema20.applyOptions({ color: p.ema20, lineWidth: 2 });
      if (this.ema50) this.ema50.applyOptions({ color: p.ema50, lineWidth: 1 });
      if (this.ema200) this.ema200.applyOptions({ color: p.ema200, lineWidth: 2 });
      if (this.bbU) this.bbU.applyOptions({ color: p.bbUpper, lineWidth: 1 });
      if (this.bbL) this.bbL.applyOptions({ color: p.bbLower, lineWidth: 1 });
      if (this.vwap) this.vwap.applyOptions({ color: p.vwap, lineWidth: 1 });
      if (this.rsi) {
        this.rsi.applyOptions({ color: p.rsi, lineWidth: 2 });
        (this.rsiLines || []).forEach(l => { try { l.applyOptions({ color: p.rsiGuide }); } catch (_) {} });
      }
      if (this.hasVolume && this.volume && this.candles.length) {
        this.volume.setData(this.candles.map(c => ({ time: c.time, value: c.vol || 0, color: c.close >= c.open ? p.volUp : p.volDown })));
      }
      if (this.dm) { try { this.dm.redraw(); } catch (_) {} }
    }

    setStatus(msg) {
      if (!this.statusEl) return;
      if (!msg) { this.statusEl.hidden = true; return; }
      this.statusEl.hidden = false;
      const sp = this.statusEl.querySelector('span');
      if (sp) sp.textContent = msg;
    }

    updateHeader() {
      const meta = pairMeta(this.sym);
      const sp = this.symBtn && this.symBtn.querySelector('span');
      if (sp) sp.textContent = meta.label || this.sym;
      if (this.tfSel && this.tfSel.value !== this.tf) this.tfSel.value = this.tf;
      if (this.maxBtn) {
        const isMax = state.maximized === this.idx;
        this.maxBtn.classList.toggle('is-on', isMax);
        this.maxBtn.title = isMax ? 'Restore split layout (Alt+Enter)' : 'Maximize pane (Alt+Enter)';
      }
      if (!this.hovering && this.candles.length) this.updateOhlc(this.candles[this.candles.length - 1]);
    }

    updateOhlc(bar) {
      if (!this.ohlcEl || !bar) return;
      const d = this.dp();
      const up = bar.close >= bar.open;
      this.ohlcEl.innerHTML = `<b class="${up ? 'up' : 'dn'}">${Number(bar.close).toFixed(d)}</b> · O ${Number(bar.open).toFixed(d)} H ${Number(bar.high).toFixed(d)} L ${Number(bar.low).toFixed(d)}`;
    }

    buildIndState(cd, endIdx) {
      const st = { idx: -1, time: -1, ema20: NaN, ema50: NaN, ema200: NaN, pv: 0, vv: 0, rsiAg: NaN, rsiAl: NaN, rsiPrevClose: NaN };
      if (!cd.length || endIdx < 0) return st;
      const lim = Math.min(endIdx, cd.length - 1);
      const k20 = 2 / 21, k50 = 2 / 51, k200 = 2 / 201;
      let e20 = cd[0].close, e50 = e20, e200 = e20, pv = 0, vv = 0;
      let ag = NaN, al = NaN, gs = 0, ls = 0;
      for (let j = 0; j <= lim; j++) {
        const c = cd[j], cl = c.close;
        e20 = cl * k20 + e20 * (1 - k20);
        e50 = cl * k50 + e50 * (1 - k50);
        e200 = cl * k200 + e200 * (1 - k200);
        const tp = (c.high + c.low + cl) / 3, v = c.vol || 0;
        pv += tp * v; vv += v;
        if (j > 0) {
          const d = cl - cd[j - 1].close;
          const gVal = d > 0 ? d : 0, lVal = d < 0 ? -d : 0;
          if (j <= 14) { gs += gVal; ls += lVal; if (j === 14) { ag = gs / 14; al = ls / 14; } }
          else { ag = (ag * 13 + gVal) / 14; al = (al * 13 + lVal) / 14; }
        }
      }
      return { idx: lim, time: cd[lim].time, ema20: e20, ema50: e50, ema200: e200, pv, vv, rsiAg: ag, rsiAl: al, rsiPrevClose: cd[lim].close };
    }

    paint(rawBars, scrollRight = true) {
      if (!this.chart || !this.candle) return;
      const cd = cleanCandles(rawBars);
      this.candles = cd;
      if (!cd.length) return;
      try { this.chart.clearCrosshairPosition(); } catch (_) {}
      this.setStatus('');
      const p = hostPalette();
      const pf = this.priceFormat();
      this.candle.applyOptions({ priceFormat: pf });
      [this.ema20, this.ema50, this.ema200, this.bbU, this.bbL, this.vwap].forEach(s => s && s.applyOptions({ priceFormat: pf }));
      this.candle.setData(cd.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
      this.hasVolume = cd.some(c => c.vol > 0);
      if (this.hasVolume) {
        this.volume.setData(cd.map(c => ({ time: c.time, value: c.vol || 0, color: c.close >= c.open ? p.volUp : p.volDown })));
      } else {
        this.volume.setData([]);
      }
      const closes = cd.map(c => c.close);
      const toPts = arr => cd.map((c, i) => (Number.isFinite(arr[i]) ? { time: c.time, value: arr[i] } : null)).filter(Boolean);
      this.ema20.setData(toPts(calcEmaArr(closes, 20)));
      this.ema50.setData(toPts(calcEmaArr(closes, 50)));
      this.ema200.setData(toPts(calcEmaArr(closes, 200)));
      this.vwap.setData(toPts(vwapSeries(cd)));
      const bb = calcBbArr(closes, 20, 2);
      this.bbU.setData(toPts(bb.map(b => (b ? b.upper : NaN))));
      this.bbL.setData(toPts(bb.map(b => (b ? b.lower : NaN))));
      if (hostS().ind && hostS().ind.rsi) {
        this.ensureRsi();
        if (this.rsi) this.rsi.setData(toPts(calcRsiArr(closes)));
      }
      this.indState = this.buildIndState(cd, cd.length - 2);
      this.applyIndicatorVisibility();
      if (scrollRight) { try { this.chart.timeScale().scrollToRealTime(); } catch (_) {} }
      if (!this.hovering) this.updateOhlc(cd[cd.length - 1]);
      if (this.dm) { try { this.dm.redraw(); } catch (_) {} }
    }

    onTick(price) {
      if (!this.chart || !this.candle || !this.candles.length || !Number.isFinite(price)) return;
      const tfSec = hostTfSec(this.tf);
      const nowSec = Math.floor(Date.now() / 1000);
      const bucket = this.tf === '1w'
        ? (() => {
          const dt = new Date(nowSec * 1000);
          const day = (dt.getUTCDay() + 6) % 7;
          return Math.floor(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() - day) / 1000);
        })()
        : Math.floor(nowSec / tfSec) * tfSec;
      const last = this.candles[this.candles.length - 1];
      let bar;
      if (bucket > last.time) {
        // Close previous candle into O(1) indicator state and open new forming candle
        this.indState = this.buildIndState(this.candles, this.candles.length - 1);
        bar = { time: bucket, open: price, high: price, low: price, close: price, vol: 0 };
        this.candles.push(bar);
        if (this.candles.length > 1000) this.candles.shift();
      } else {
        bar = last;
        bar.close = price;
        if (price > bar.high) bar.high = price;
        if (price < bar.low) bar.low = price;
      }
      this.candle.update({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
      const st = this.indState;
      const on = hostS().ind || {};
      if (st && Number.isFinite(st.ema20)) {
        const cl = bar.close;
        if (on.ema) {
          this.ema20.update({ time: bar.time, value: cl * (2 / 21) + st.ema20 * (19 / 21) });
          this.ema50.update({ time: bar.time, value: cl * (2 / 51) + st.ema50 * (49 / 51) });
          this.ema200.update({ time: bar.time, value: cl * (2 / 201) + st.ema200 * (199 / 201) });
        }
        if (on.bb && this.candles.length >= 20) {
          let sum = 0; const n = this.candles.length;
          for (let j = n - 20; j < n; j++) sum += this.candles[j].close;
          const m = sum / 20;
          let v = 0; for (let j = n - 20; j < n; j++) { const d = this.candles[j].close - m; v += d * d; }
          const sd = Math.sqrt(v / 20);
          this.bbU.update({ time: bar.time, value: m + 2 * sd });
          this.bbL.update({ time: bar.time, value: m - 2 * sd });
        }
        if (on.rsi && this.rsi && Number.isFinite(st.rsiAg)) {
          const diff = cl - st.rsiPrevClose;
          const ag = (st.rsiAg * 13 + (diff > 0 ? diff : 0)) / 14;
          const al = (st.rsiAl * 13 + (diff < 0 ? -diff : 0)) / 14;
          const rsiVal = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
          if (Number.isFinite(rsiVal)) this.rsi.update({ time: bar.time, value: rsiVal });
        }
      }
      if (!this.hovering) this.updateOhlc(bar);
    }

    async loadHistory() {
      const gen = ++this.loadGen;
      const sym = this.sym, tf = this.tf;
      const d = hostDerivSym(sym);
      const baseTf = hostTfBase(tf);
      const gran = hostTfSec(baseTf);
      const s = hostS();

      // 1. Instant mirror if primary already holds this exact symbol & TF
      if (sym === s.sym && tf === s.tf && Array.isArray(s.candles) && s.candles.length >= 10) {
        this.paint(s.candles, true);
        if (typeof subscribeTick === 'function') subscribeTick(sym);
        return;
      }

      // 2. Instant paint from in-memory LRU cache if available
      let paintedCached = false;
      if (typeof _cacheGetCandles === 'function') {
        const hit = _cacheGetCandles(d, gran);
        if (hit && Array.isArray(hit.raw) && hit.raw.length >= 10) {
          this.rawCandles = hit.raw.slice();
          this.paint(hostAgg(this.rawCandles, tf), true);
          paintedCached = true;
          // If cache is fresh (< 45s), subscribe live ticks and skip network round-trip
          if (Date.now() - (hit.at || 0) < 45000) {
            if (typeof subscribeTick === 'function') subscribeTick(sym);
            return;
          }
        }
      }

      // 3. Try IndexedDB CandleStore for instant paint before network
      if (!paintedCached && window.ProTraderCandleStore && typeof window.ProTraderCandleStore.get === 'function') {
        try {
          const rec = await window.ProTraderCandleStore.get(d, gran);
          if (gen !== this.loadGen) return;
          if (rec && Array.isArray(rec.candles) && rec.candles.length >= 10) {
            this.rawCandles = rec.candles.slice();
            this.paint(hostAgg(this.rawCandles, tf), true);
            paintedCached = true;
          }
        } catch (_) {}
      }

      if (!paintedCached) this.setStatus(`Loading ${pairMeta(sym).label} · ${TF_LABEL[tf]}…`);

      // 4. One-shot history via FEEDX (zero extra Deriv candle subscriptions!)
      if (typeof subscribeTick === 'function' && s.wsConnected) subscribeTick(sym);
      if (typeof FEEDX !== 'undefined' && typeof FEEDX.request === 'function' && s.wsConnected && d) {
        try {
          const res = await FEEDX.request(
            { ticks_history: d, adjust_start_time: 1, count: 400, end: 'latest', granularity: gran, style: 'candles' },
            15000, 1, { key: `mc:${this.idx}:${d}:${gran}`, replace: true }
          );
          if (gen !== this.loadGen || this.sym !== sym || this.tf !== tf) return;
          const raw = (res && res.candles ? res.candles : []).map(c => ({
            time: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close, vol: 0,
          }));
          if (gran && raw.length > 1 && raw[0].time % gran !== 0) raw.shift();
          if (raw.length) {
            this.rawCandles = raw;
            if (typeof _cachePutCandles === 'function') _cachePutCandles(d, gran, raw, { symbol: sym });
            this.paint(hostAgg(raw, tf), !paintedCached);
          } else if (!paintedCached) {
            this.setStatus('No candle history');
          }
        } catch (err) {
          if (gen !== this.loadGen) return;
          if (!paintedCached) this.setStatus(String((err && err.message) || 'Waiting for feed…').slice(0, 48));
        }
      } else if (!paintedCached) {
        this.setStatus('Connecting to feed…');
      }
    }

    setSymbol(sym) {
      if (!sym || sym === this.sym) return;
      if (this.chart) { try { this.chart.clearCrosshairPosition(); } catch (_) {} }
      this.sym = sym;
      this.candles = [];
      this.rawCandles = [];
      this.indState = null;
      this.updateHeader();
      this.loadDrawings();
      this.loadHistory();
    }

    setTF(tf) {
      if (!TFS.includes(tf) || tf === this.tf) return;
      if (this.chart) { try { this.chart.clearCrosshairPosition(); } catch (_) {} }
      const sameBase = hostTfBase(this.tf) === hostTfBase(tf) && this.rawCandles.length > 0;
      this.tf = tf;
      this.updateHeader();
      if (this.dm) { try { this.dm.setInterval(TV_INTERVAL[tf] || undefined); } catch (_) {} }
      if (sameBase) this.paint(hostAgg(this.rawCandles, tf), true);
      else { this.candles = []; this.indState = null; this.loadHistory(); }
    }

    destroy() {
      this.loadGen++;
      if (this._dprRaf) { cancelAnimationFrame(this._dprRaf); this._dprRaf = 0; }
      if (this._roRaf) { cancelAnimationFrame(this._roRaf); this._roRaf = 0; }
      if (this.dprUnwatch) { try { this.dprUnwatch(); } catch (_) {} this.dprUnwatch = null; }
      if (this.ro) { try { this.ro.disconnect(); } catch (_) {} this.ro = null; }
      if (this.dm) { try { if (this.dm.destroy) this.dm.destroy(); else this.dm.clear(); } catch (_) {} this.dm = null; }
      if (this.chart) { try { this.chart.remove(); } catch (_) {} this.chart = null; }
      this.candle = this.volume = this.ema20 = this.ema50 = this.ema200 = this.bbU = this.bbL = this.vwap = this.rsi = null;
      this.rsiLines = [];
      this.el.remove();
    }
  }

  /* ── primary pane (slot 0) header & wiring ────────────────── */
  let gridEl, wrapEl, hdr0El, layoutBtn, popEl, symPopEl;

  function renderPrimaryHeader() {
    if (!hdr0El) return;
    const split = state.layout !== '1' && (!isPhone() || state.layout === '2v');
    hdr0El.hidden = !split;
    if (!split) return;
    const s = hostS();
    const meta = pairMeta(s.sym);
    const isMax = state.maximized === 0;
    const last = s.candles && s.candles.length ? s.candles[s.candles.length - 1] : null;
    const dp = Number.isFinite(s.dp) ? s.dp : 4;
    const ohlcHtml = last
      ? `<b class="${last.close >= last.open ? 'up' : 'dn'}">${Number(last.close).toFixed(dp)}</b> · O ${Number(last.open).toFixed(dp)} H ${Number(last.high).toFixed(dp)} L ${Number(last.low).toFixed(dp)}`
      : '—';
    let symSp = hdr0El.querySelector('[data-mc-sym] span');
    if (!symSp) {
      hdr0El.innerHTML = `
        <span class="mc-pane-idx">1</span>
        <button type="button" class="mc-sym-btn" data-mc-sym title="Change primary chart instrument"><span></span><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button>
        <select class="mc-tf-sel" data-mc-tf aria-label="Pane 1 timeframe">${TFS.map(t => `<option value="${t}">${TF_LABEL[t]}</option>`).join('')}</select>
        <span class="mc-ohlc" data-mc-ohlc>—</span>
        <div class="mc-hdr-acts">
          <button type="button" class="mc-hdr-btn" data-mc-max title="Maximize pane (Alt+Enter)" aria-label="Maximize pane"><svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></button>
        </div>`;
      hdr0El.querySelector('[data-mc-sym]').addEventListener('click', e => { e.stopPropagation(); MC.setActive(0); MC.openSymPicker(0, e.currentTarget); });
      hdr0El.querySelector('[data-mc-tf]').addEventListener('change', e => { e.stopPropagation(); MC.setActive(0); MC.setPaneTF(0, e.target.value, true); });
      hdr0El.querySelector('[data-mc-max]').addEventListener('click', e => { e.stopPropagation(); MC.toggleMaximize(0); });
      symSp = hdr0El.querySelector('[data-mc-sym] span');
    }
    symSp.textContent = meta.label || s.sym;
    const tfSel = hdr0El.querySelector('[data-mc-tf]');
    if (tfSel && tfSel.value !== s.tf) tfSel.value = s.tf;
    const oEl = hdr0El.querySelector('[data-mc-ohlc]');
    if (oEl) oEl.innerHTML = ohlcHtml;
    const mb = hdr0El.querySelector('[data-mc-max]');
    if (mb) {
      mb.classList.toggle('is-on', isMax);
      mb.title = isMax ? 'Restore split layout (Alt+Enter)' : 'Maximize pane (Alt+Enter)';
    }
  }

  /* ── toolbar button & popover ─────────────────────────────── */
  function updateToolbarBtn() {
    if (!layoutBtn) return;
    const lay = LAYOUT_MAP[state.layout] || LAYOUTS[0];
    layoutBtn.classList.toggle('is-split', state.layout !== '1');
    layoutBtn.setAttribute('aria-expanded', state.popOpen ? 'true' : 'false');
    layoutBtn.innerHTML = `<svg viewBox="0 0 20 16" aria-hidden="true">${lay.svg}</svg><span>${state.layout === '1' ? 'Layout' : lay.count + ' charts'}</span>`;
  }

  function renderPopover() {
    if (!popEl) return;
    const layBtns = LAYOUTS.map(l =>
      `<button type="button" class="mc-lay-btn${state.layout === l.id ? ' is-on' : ''}" data-mc-lay="${l.id}" title="${esc(l.label)}">
        <svg viewBox="0 0 20 16" aria-hidden="true">${l.svg}</svg><span>${esc(l.label)}</span>
      </button>`
    ).join('');
    const syncRow = (key, title, desc) =>
      `<label class="mc-sync-row"><span><b>${title}</b><small>${desc}</small></span><input type="checkbox" data-mc-sync="${key}"${state.sync[key] ? ' checked' : ''}></label>`;
    popEl.innerHTML = `
      <div class="mc-pop-h"><strong>Chart layout</strong><small>Alt+Enter maximizes active</small></div>
      <div class="mc-sec">Grid</div>
      <div class="mc-grid-btns">${layBtns}</div>
      <div class="mc-sec">Quick presets</div>
      <div class="mc-presets">
        <button type="button" class="mc-preset-btn" data-mc-preset="topdown4">Top-down 4TF (same pair)<span>1D · 4H · 1H · 15M</span></button>
        <button type="button" class="mc-preset-btn" data-mc-preset="topdown3">Top-down 3TF (entry focus)<span>15M + 4H · 1H</span></button>
        <button type="button" class="mc-preset-btn" data-mc-preset="multipair4">4-Market desk (same TF)<span>EUR · GBP · XAU · BTC</span></button>
      </div>
      <div class="mc-sec">Sync in layout</div>
      <div class="mc-sync-list">
        ${syncRow('crosshair', 'Crosshair', 'Align cursor time across all charts')}
        ${syncRow('symbol', 'Symbol', 'Switch all panes to the same instrument')}
        ${syncRow('timeframe', 'Timeframe', 'Keep every pane on the same interval')}
        ${syncRow('drawings', 'Drawings', 'Mirror markups across same-symbol charts')}
      </div>`;
  }

  function placePopover() {
    if (!popEl || !layoutBtn) return;
    const r = layoutBtn.getBoundingClientRect();
    const w = popEl.offsetWidth || 316;
    popEl.style.top = (r.bottom + 6) + 'px';
    popEl.style.left = Math.max(10, Math.min(window.innerWidth - w - 10, r.left)) + 'px';
  }

  function togglePopover(force) {
    if (!popEl) return;
    const next = force == null ? popEl.hidden : !!force;
    state.popOpen = next;
    if (next) { renderPopover(); popEl.hidden = false; placePopover(); }
    else { popEl.hidden = true; }
    updateToolbarBtn();
  }

  /* ── per-pane symbol picker ───────────────────────────────── */
  function openSymPicker(paneIdx, anchor) {
    if (!symPopEl) return;
    state.symPickerPane = paneIdx;
    const curSym = paneIdx === 0 ? hostS().sym : (state.panes[paneIdx - 1] ? state.panes[paneIdx - 1].sym : hostS().sym);
    symPopEl.innerHTML = `<input type="search" placeholder="Search symbol…" aria-label="Search instrument"/><div class="mc-sym-list"></div>`;
    const inp = symPopEl.querySelector('input');
    const listEl = symPopEl.querySelector('.mc-sym-list');
    const fill = q => {
      const f = String(q || '').trim().toLowerCase();
      let html = '';
      for (const grp of hostPairs()) {
        const items = grp.items.filter(p => !f || p.label.toLowerCase().includes(f) || p.id.toLowerCase().includes(f) || grp.g.toLowerCase().includes(f));
        if (!items.length) continue;
        html += `<div class="mc-sym-grp">${esc(grp.g)}</div>`;
        for (const p of items) {
          html += `<button type="button" class="mc-sym-opt${p.id === curSym ? ' is-cur' : ''}" data-pick-sym="${esc(p.id)}"><span>${esc(p.label)}</span><small>${esc(p.id)}</small></button>`;
        }
      }
      listEl.innerHTML = html || '<div class="mc-sym-grp">No matching instruments</div>';
    };
    fill('');
    inp.addEventListener('input', () => fill(inp.value));
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { closeSymPicker(); e.stopPropagation(); }
      else if (e.key === 'Enter') {
        const first = listEl.querySelector('[data-pick-sym]');
        if (first) { MC.setPaneSymbol(paneIdx, first.dataset.pickSym, true); closeSymPicker(); }
      }
    });
    listEl.addEventListener('click', e => {
      const b = e.target.closest('[data-pick-sym]');
      if (!b) return;
      MC.setPaneSymbol(paneIdx, b.dataset.pickSym, true);
      closeSymPicker();
    });
    symPopEl.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = 252;
    symPopEl.style.top = Math.min(window.innerHeight - 350, r.bottom + 4) + 'px';
    symPopEl.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    setTimeout(() => inp.focus(), 0);
  }
  function closeSymPicker() {
    if (symPopEl) symPopEl.hidden = true;
    state.symPickerPane = null;
  }

  /* ── layout construction & pane management ────────────────── */
  function defaultSlotConfig(slotIdx) {
    const saved = state.configs[slotIdx - 1];
    if (saved && saved.sym && saved.tf) return { sym: saved.sym, tf: saved.tf };
    const s = hostS();
    const sym = state.sync.symbol ? s.sym : (s.sym || DEFAULT_PAIRS[slotIdx % DEFAULT_PAIRS.length]);
    // Complementary timeframe ladder so splitting immediately provides multi-TF insight
    const used = new Set([s.tf, ...state.panes.map(p => p.tf)]);
    const nextTf = state.sync.timeframe
      ? s.tf
      : (TF_LADDER.find(t => !used.has(t)) || TF_LADDER[slotIdx % TF_LADDER.length]);
    return { sym, tf: nextTf };
  }

  function syncToolbarTFForActive() {
    const tf = state.active === 0 ? hostS().tf : (state.panes[state.active - 1]?.tf || hostS().tf);
    document.querySelectorAll('.chart-toolbar .tf-btn').forEach(b => {
      const oc = b.getAttribute('onclick') || '';
      b.classList.toggle('active', oc.includes(`'${tf}'`));
    });
  }

  function refreshActiveRing() {
    if (!gridEl) return;
    gridEl.querySelectorAll('[data-mc-pane]').forEach(el => {
      const idx = Number(el.dataset.mcPane);
      el.classList.toggle('is-active', idx === state.active);
      el.classList.toggle('is-max-pane', state.maximized === idx);
    });
    gridEl.classList.toggle('is-maximized', state.maximized != null);
    syncToolbarTFForActive();
  }

  function resizeAllCharts() {
    requestAnimationFrame(() => {
      if (typeof CH !== 'undefined' && CH.ready && CH.refreshResolution) CH.refreshResolution();
      else if (typeof CH !== 'undefined' && CH.syncOverlay) CH.syncOverlay();
      for (const p of state.panes) p.refreshResolution();
    });
  }

  function snapshotConfigs() {
    state.panes.forEach((p, i) => { state.configs[i] = { sym: p.sym, tf: p.tf }; });
  }

  /* ── public API ───────────────────────────────────────────── */
  const MC = {
    LAYOUTS,
    STORAGE_KEY,

    isSplit() { return state.layout !== '1' && (!isPhone() || state.layout === '2v'); },
    layout() { return state.layout; },
    activeIndex() { return state.active; },
    sync() { return Object.assign({}, state.sync); },
    panes() {
      const s = hostS();
      return [{ idx: 0, sym: s.sym, tf: s.tf, primary: true }].concat(
        state.panes.map(p => ({ idx: p.idx, sym: p.sym, tf: p.tf, primary: false, candles: p.candles.length }))
      );
    },
    pane(idx) { return idx > 0 ? state.panes[idx - 1] || null : null; },
    screenshotPanes() {
      const gridRect = gridEl ? gridEl.getBoundingClientRect() : null;
      const out = [];
      for (const p of state.panes) {
        if (!p || !p.el || p.el.hidden) continue;
        const r = p.el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        let canvas = null;
        try { if (p.chart && typeof p.chart.takeScreenshot === 'function') canvas = p.chart.takeScreenshot(); } catch (_) {}
        const dCount = (p.dm && typeof p.dm.drawings === 'function') ? (p.dm.drawings() || []).length : 0;
        const lastBar = p.candles && p.candles.length ? p.candles[p.candles.length - 1] : null;
        out.push({
          idx: p.idx,
          sym: p.sym,
          symLabel: (typeof PAIR_MAP !== 'undefined' && PAIR_MAP[p.sym]?.label) || p.sym,
          tf: p.tf,
          rect: gridRect ? { x: r.left - gridRect.left, y: r.top - gridRect.top, w: r.width, h: r.height } : { x: 0, y: 0, w: r.width, h: r.height },
          canvas,
          drawingsCount: dCount,
          lastBar,
        });
      }
      return {
        layout: state.layout,
        sync: Object.assign({}, state.sync),
        gridRect: gridRect ? { w: gridRect.width, h: gridRect.height } : null,
        panes: out,
      };
    },

    clearAllCrosshairs() {
      if (typeof CH !== 'undefined' && CH.chart && CH.chart.clearCrosshairPosition) {
        try { CH.chart.clearCrosshairPosition(); } catch (_) {}
      }
      for (const p of state.panes) {
        if (p.chart && p.chart.clearCrosshairPosition) {
          try { p.chart.clearCrosshairPosition(); } catch (_) {}
        }
      }
    },

    setLayout(id, customSlots) {
      if (!LAYOUT_MAP[id]) return false;
      this.clearAllCrosshairs();
      const spec = LAYOUT_MAP[id];
      const needSecondary = spec.count - 1;
      state.layout = id;
      state.maximized = null;
      if (gridEl) gridEl.dataset.layout = id;

      // Tear down excess secondary panes cleanly (zero leaks)
      while (state.panes.length > needSecondary) {
        const gone = state.panes.pop();
        gone.destroy();
      }
      // Update existing secondary panes if customSlots supplied
      for (let i = 0; i < state.panes.length; i++) {
        if (customSlots && customSlots[i + 1]) {
          const cs = customSlots[i + 1];
          if (cs.sym && cs.sym !== state.panes[i].sym) state.panes[i].setSymbol(cs.sym);
          if (cs.tf && cs.tf !== state.panes[i].tf) state.panes[i].setTF(cs.tf);
        }
      }
      // Create newly required secondary panes
      while (state.panes.length < needSecondary) {
        const slotIdx = state.panes.length + 1;
        const cfg = (customSlots && customSlots[slotIdx]) || defaultSlotConfig(slotIdx);
        const sym = state.sync.symbol ? hostS().sym : cfg.sym;
        const tf = state.sync.timeframe ? hostS().tf : cfg.tf;
        const pane = new SecondaryPane(slotIdx, sym, tf);
        state.panes.push(pane);
        if (gridEl) pane.mount(gridEl);
      }

      if (state.active >= spec.count) state.active = 0;
      snapshotConfigs();
      renderPrimaryHeader();
      refreshActiveRing();
      updateToolbarBtn();
      if (state.popOpen) renderPopover();
      saveState();
      resizeAllCharts();
      return true;
    },

    applyPreset(name) {
      const s = hostS();
      const cur = s.sym || 'frxEURUSD';
      const curTf = s.tf || '15m';
      if (name === 'topdown4') {
        state.sync.symbol = true;
        state.sync.timeframe = false;
        state.sync.crosshair = true;
        state.sync.drawings = true;
        this.setPaneTF(0, '1d', false);
        this.setLayout('4', [
          { sym: cur, tf: '1d' },
          { sym: cur, tf: '4h' },
          { sym: cur, tf: '1h' },
          { sym: cur, tf: '15m' },
        ]);
      } else if (name === 'topdown3') {
        state.sync.symbol = true;
        state.sync.timeframe = false;
        state.sync.crosshair = true;
        state.sync.drawings = true;
        this.setPaneTF(0, '15m', false);
        this.setLayout('3l', [
          { sym: cur, tf: '15m' },
          { sym: cur, tf: '4h' },
          { sym: cur, tf: '1h' },
        ]);
      } else if (name === 'multipair4') {
        state.sync.symbol = false;
        state.sync.timeframe = true;
        state.sync.crosshair = true;
        const pm = hostPairMap();
        const picks = [cur].concat(DEFAULT_PAIRS.filter(x => x !== cur && pm[x])).slice(0, 4);
        this.setLayout('4', picks.map(sym => ({ sym, tf: curTf })));
      }
      togglePopover(false);
    },

    toggleMobileSplit() {
      if (this.isSplit()) {
        this.setLayout('1');
        return false;
      }
      const s = hostS();
      const cur = s.sym || 'frxEURUSD';
      const curTf = s.tf || '15m';
      const higherMap = { '1m': '15m', '5m': '1h', '15m': '4h', '1h': '4h', '4h': '1d', '1d': '1w', '1w': '1d' };
      const higherTf = higherMap[curTf] || '4h';
      state.sync.symbol = true;
      state.sync.timeframe = false;
      state.sync.crosshair = true;
      this.setLayout('2v', [
        { sym: cur, tf: curTf },
        { sym: cur, tf: higherTf },
      ]);
      return true;
    },

    setSync(key, val) {
      if (!(key in state.sync)) return;
      state.sync[key] = !!val;
      if (state.sync[key]) {
        const activeSym = state.active === 0 ? hostS().sym : (state.panes[state.active - 1]?.sym || hostS().sym);
        const activeTf = state.active === 0 ? hostS().tf : (state.panes[state.active - 1]?.tf || hostS().tf);
        if (key === 'symbol') this.setPaneSymbol(state.active, activeSym, true);
        else if (key === 'timeframe') this.setPaneTF(state.active, activeTf, true);
        else if (key === 'drawings') {
          for (const p of state.panes) p.loadDrawings();
        }
      }
      saveState();
      if (state.popOpen) renderPopover();
    },

    setActive(idx) {
      const count = (LAYOUT_MAP[state.layout] || LAYOUTS[0]).count;
      const next = Math.max(0, Math.min(count - 1, Number(idx) || 0));
      if (state.active === next) return;
      state.active = next;
      refreshActiveRing();
    },

    toggleMaximize(idx) {
      if (state.layout === '1') return;
      const target = idx == null ? state.active : idx;
      state.maximized = state.maximized === target ? null : target;
      if (state.maximized != null) state.active = state.maximized;
      renderPrimaryHeader();
      for (const p of state.panes) p.updateHeader();
      refreshActiveRing();
      resizeAllCharts();
    },

    promoteToPrimary(idx) {
      const p = state.panes[idx - 1];
      if (!p) return;
      const prevSym = hostS().sym, prevTf = hostS().tf;
      const nextSym = p.sym, nextTf = p.tf;
      state._syncingNav = true;
      try {
        if (typeof selectPair === 'function' && nextSym !== prevSym) selectPair(nextSym);
        if (typeof setTF === 'function' && nextTf !== prevTf) {
          const btn = document.querySelector(`.tf-btn[onclick*="setTF('${nextTf}'"]`);
          setTF(nextTf, btn || null);
        }
        if (!state.sync.symbol) p.setSymbol(prevSym);
        if (!state.sync.timeframe) p.setTF(prevTf);
      } finally { state._syncingNav = false; }
      this.setActive(0);
      snapshotConfigs();
      renderPrimaryHeader();
      saveState();
    },

    setPaneSymbol(idx, sym, fromUser) {
      if (!sym || !hostPairMap()[sym]) return;
      if (state._syncingNav) return;
      state._syncingNav = true;
      try {
        if (state.sync.symbol && fromUser) {
          if (typeof selectPair === 'function' && hostS().sym !== sym) selectPair(sym);
          for (const p of state.panes) p.setSymbol(sym);
        } else if (idx === 0) {
          if (typeof selectPair === 'function' && hostS().sym !== sym) selectPair(sym);
        } else {
          const p = state.panes[idx - 1];
          if (p) p.setSymbol(sym);
        }
      } finally { state._syncingNav = false; }
      snapshotConfigs();
      renderPrimaryHeader();
      saveState();
    },

    setPaneTF(idx, tf, fromUser) {
      if (!TFS.includes(tf)) return;
      if (state._syncingNav) return;
      state._syncingNav = true;
      try {
        if (state.sync.timeframe && fromUser) {
          if (typeof setTF === 'function' && hostS().tf !== tf) {
            const btn = document.querySelector(`.tf-btn[onclick*="setTF('${tf}'"]`);
            setTF(tf, btn || null);
          }
          for (const p of state.panes) p.setTF(tf);
        } else if (idx === 0) {
          if (typeof setTF === 'function' && hostS().tf !== tf) {
            const btn = document.querySelector(`.tf-btn[onclick*="setTF('${tf}'"]`);
            setTF(tf, btn || null);
          }
        } else {
          const p = state.panes[idx - 1];
          if (p) p.setTF(tf);
        }
      } finally { state._syncingNav = false; }
      snapshotConfigs();
      renderPrimaryHeader();
      syncToolbarTFForActive();
      saveState();
    },

    /* ── hooks called by host app ───────────────────────────── */
    interceptSelectPair(id) {
      if (!this.isSplit() || state._syncingNav) return false;
      if (state.active > 0 && !state.sync.symbol) {
        this.setPaneSymbol(state.active, id, true);
        return true;
      }
      return false;
    },
    onPrimarySymbol(id) {
      renderPrimaryHeader();
      if (!this.isSplit() || state._syncingNav) return;
      if (state.sync.symbol) {
        state._syncingNav = true;
        try { for (const p of state.panes) p.setSymbol(id); } finally { state._syncingNav = false; }
        snapshotConfigs();
        saveState();
      }
    },
    interceptSetTF(tf) {
      if (!this.isSplit() || state._syncingNav) return false;
      if (state.active > 0 && !state.sync.timeframe) {
        this.setPaneTF(state.active, tf, true);
        return true;
      }
      return false;
    },
    onPrimaryTF(tf) {
      renderPrimaryHeader();
      if (!this.isSplit() || state._syncingNav) return;
      if (state.sync.timeframe) {
        state._syncingNav = true;
        try { for (const p of state.panes) p.setTF(tf); } finally { state._syncingNav = false; }
        snapshotConfigs();
        saveState();
      }
    },
    onPrimaryCandles() {
      if (!this.isSplit()) return;
      renderPrimaryHeader();
      const s = hostS();
      for (const p of state.panes) {
        if (p.sym === s.sym && p.tf === s.tf && s.candles.length && !p.candles.length) {
          p.paint(s.candles, true);
        }
      }
    },
    onTick(sym, price) {
      if (!this.isSplit()) return;
      if (sym === hostS().sym) renderPrimaryHeader();
      for (const p of state.panes) {
        if (p.sym === sym) p.onTick(price);
      }
    },
    onWsOpen() {
      if (!this.isSplit()) return;
      for (const p of state.panes) {
        if (!p.candles.length) p.loadHistory();
        else if (typeof subscribeTick === 'function') subscribeTick(p.sym);
      }
    },
    syncIndicators() {
      for (const p of state.panes) p.applyIndicatorVisibility();
    },
    applyTheme() {
      for (const p of state.panes) p.applyTheme();
      renderPrimaryHeader();
    },
    refreshTimeFormat() {
      for (const p of state.panes) {
        if (p.candles.length) p.paint(p.candles, false);
      }
    },

    /* ── crosshair sync ─────────────────────────────────────── */
    onPrimaryCrosshair(param) {
      if (!this.isSplit() || state._syncingCrosshair) return;
      const bar = param && param.seriesData && typeof CH !== 'undefined' && CH.candle ? param.seriesData.get(CH.candle) : null;
      if (hdr0El && !hdr0El.hidden) {
        const s = hostS();
        const show = bar || (s.candles && s.candles.length ? s.candles[s.candles.length - 1] : null);
        const oEl = hdr0El.querySelector('[data-mc-ohlc]');
        if (oEl && show) {
          const dp = Number.isFinite(s.dp) ? s.dp : 4;
          oEl.innerHTML = `<b class="${show.close >= show.open ? 'up' : 'dn'}">${Number(show.close).toFixed(dp)}</b> · O ${Number(show.open).toFixed(dp)} H ${Number(show.high).toFixed(dp)} L ${Number(show.low).toFixed(dp)}`;
        }
      }
      this.broadcastCrosshair(0, param && param.time != null ? param.time : null, bar ? bar.close : null);
    },
    broadcastCrosshair(srcIdx, timeVal, priceVal) {
      if (!state.sync.crosshair || !this.isSplit()) return;
      state._pendingCrosshair = { srcIdx, timeVal, priceVal };
      if (state._crosshairRaf) return;
      state._crosshairRaf = requestAnimationFrame(() => {
        state._crosshairRaf = 0;
        const job = state._pendingCrosshair;
        state._pendingCrosshair = null;
        if (!job) return;
        const tSec = typeof job.timeVal === 'number'
          ? job.timeVal
          : (job.timeVal && typeof job.timeVal === 'object' ? Date.UTC(job.timeVal.year, job.timeVal.month - 1, job.timeVal.day) / 1000 : null);
        state._syncingCrosshair = true;
        try {
          // Sync to primary pane (slot 0)
          if (job.srcIdx !== 0 && typeof CH !== 'undefined' && CH.chart && CH.candle) {
            if (tSec == null) {
              try { CH.chart.clearCrosshairPosition(); } catch (_) {}
            } else {
              const bar = findBarAtOrBefore(hostS().candles, tSec);
              if (bar) { try { CH.chart.setCrosshairPosition(bar.close, bar.time, CH.candle); } catch (_) {} }
            }
          }
          // Sync to secondary panes
          for (const p of state.panes) {
            if (p.idx === job.srcIdx || !p.chart || !p.candle) continue;
            if (tSec == null) {
              try { p.chart.clearCrosshairPosition(); } catch (_) {}
            } else {
              const bar = findBarAtOrBefore(p.candles, tSec);
              if (bar) { try { p.chart.setCrosshairPosition(bar.close, bar.time, p.candle); } catch (_) {} }
            }
          }
        } finally { state._syncingCrosshair = false; }
      });
    },

    /* ── drawings sync & cross-pane tool arming ─────────────── */
    armTool(kind, o) {
      if (!this.isSplit() || state.active === 0) return false;
      const p = state.panes[state.active - 1];
      if (!p || !p.dm) return false;
      for (const other of state.panes) { if (other !== p && other.dm && other.dm.tool()) other.dm.setTool(null); }
      if (typeof DT !== 'undefined' && DT.manager && DT.manager() && DT.manager().tool()) DT.manager().setTool(null);
      try {
        if (kind === 'font-icon' && o && o.glyph) p.dm.setTool(kind, { glyph: o.glyph });
        else p.dm.setTool(kind || null);
      } catch (_) {}
      return true;
    },
    onPrimaryDrawingsChanged(sym) {
      if (!state.sync.drawings || !this.isSplit() || state._syncingDrawings) return;
      const list = (typeof DT !== 'undefined' && DT.manager && DT.manager())
        ? (() => { try { return JSON.parse(DT.manager().exportJSON()) || []; } catch (_) { return getSymbolDrawings(sym); } })()
        : getSymbolDrawings(sym);
      state._syncingDrawings = true;
      try {
        for (const p of state.panes) {
          if (p.sym === sym) p.importDrawings(list);
        }
      } finally { state._syncingDrawings = false; }
    },
    onSecondaryDrawingsChanged(srcPane) {
      if (!state.sync.drawings || state._syncingDrawings || !srcPane) return;
      const list = srcPane.exportDrawings();
      const sym = srcPane.sym;
      writeSymbolDrawings(sym, list);
      state._syncingDrawings = true;
      try {
        // Mirror to primary DT if primary shows same symbol
        if (hostS().sym === sym && typeof DT !== 'undefined' && DT.manager && DT.manager()) {
          const dtSt = DT.state;
          const prevLoad = dtSt ? dtSt.loading : false;
          if (dtSt) dtSt.loading = true;
          try {
            const dm = DT.manager();
            dm.clear();
            if (list.length) dm.importJSON(JSON.stringify(list));
            if (dtSt && dtSt.bySym) { if (list.length) dtSt.bySym[sym] = list; else delete dtSt.bySym[sym]; }
            dm.redraw();
          } finally { if (dtSt) dtSt.loading = prevLoad; }
        }
        // Mirror to sibling secondary panes showing same symbol
        for (const p of state.panes) {
          if (p !== srcPane && p.sym === sym) p.importDrawings(list);
        }
      } finally { state._syncingDrawings = false; }
    },

    openSymPicker,
    closeSymPicker,
    togglePopover,

    /* ── mount & lifecycle ──────────────────────────────────── */
    mount() {
      if (state.mounted) return;
      gridEl = document.getElementById('mcGrid');
      wrapEl = document.getElementById('chartWrap');
      hdr0El = document.getElementById('mcHdr0');
      layoutBtn = document.getElementById('mcLayoutBtn');
      if (!gridEl || !wrapEl) return;
      state.mounted = true;

      const stEl = document.createElement('style');
      stEl.id = 'multichart-v1-css';
      stEl.textContent = CSS;
      document.head.appendChild(stEl);

      wrapEl.addEventListener('pointerdown', () => { if (this.isSplit()) this.setActive(0); });

      popEl = document.createElement('div');
      popEl.className = 'mc-pop';
      popEl.id = 'mcPopover';
      popEl.hidden = true;
      popEl.setAttribute('role', 'dialog');
      popEl.setAttribute('aria-label', 'Chart layout and sync');
      document.body.appendChild(popEl);

      symPopEl = document.createElement('div');
      symPopEl.className = 'mc-sym-pop';
      symPopEl.id = 'mcSymPopover';
      symPopEl.hidden = true;
      symPopEl.setAttribute('role', 'dialog');
      symPopEl.setAttribute('aria-label', 'Choose chart instrument');
      document.body.appendChild(symPopEl);

      if (layoutBtn) {
        layoutBtn.addEventListener('click', e => { e.stopPropagation(); closeSymPicker(); togglePopover(); });
      }
      popEl.addEventListener('click', e => {
        e.stopPropagation();
        const lb = e.target.closest('[data-mc-lay]');
        if (lb) { this.setLayout(lb.dataset.mcLay); togglePopover(false); return; }
        const pb = e.target.closest('[data-mc-preset]');
        if (pb) { this.applyPreset(pb.dataset.mcPreset); return; }
      });
      popEl.addEventListener('change', e => {
        const cb = e.target.closest('[data-mc-sync]');
        if (cb) this.setSync(cb.dataset.mcSync, cb.checked);
      });
      symPopEl.addEventListener('click', e => e.stopPropagation());

      document.addEventListener('click', () => {
        if (state.popOpen) togglePopover(false);
        if (state.symPickerPane != null) closeSymPicker();
      });
      document.addEventListener('keydown', e => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
        if (e.altKey && e.key === 'Enter' && this.isSplit()) {
          e.preventDefault();
          this.toggleMaximize(state.active);
        } else if (e.key === 'Escape') {
          if (state.symPickerPane != null) { closeSymPicker(); e.preventDefault(); }
          else if (state.popOpen) { togglePopover(false); e.preventDefault(); }
          else if (state.maximized != null) { this.toggleMaximize(state.maximized); e.preventDefault(); }
        }
      });
      window.addEventListener('resize', () => {
        if (state.popOpen) placePopover();
        if (state.symPickerPane != null) closeSymPicker();
      });
      window.addEventListener('protrader:theme', () => this.applyTheme());

      loadState();
      updateToolbarBtn();
      if ((!isPhone() || state.layout === '2v') && state.layout !== '1') {
        this.setLayout(state.layout);
      }
    },

    _test: { LAYOUTS, LAYOUT_MAP, findBarAtOrBefore, cleanCandles, calcEmaArr, calcBbArr, calcRsiArr },
  };

  window.MULTICHART = MC;
  window.MC = MC;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => MC.mount());
  else MC.mount();
})();
