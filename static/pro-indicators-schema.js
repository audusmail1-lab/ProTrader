/* PROTrader Professional Indicator Suite — Declarative Schema & Templates (v133)
   Single source of truth for module inputs, styles, conditional dependsOn gating,
   organized sections, visibility, alerts, built-in templates, and embedded docs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PRO_IND_SCHEMA = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'protrader.proIndicators.v1';
  const DEFAULTS_KEY = 'protrader.proIndicators.defaults.v1';
  const GROUPS = ['Moving Averages', 'Structure', 'Zones', 'Liquidity', 'Sessions', 'Oscillators & Trend', 'Order Flow', 'Dashboard'];
  const ALL_TFS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];
  const HTF_CHOICES = ['cur', '5m', '15m', '1h', '4h', '1d'];
  const SOURCE_OPTIONS = [
    { v: 'close', l: 'Close' },
    { v: 'open', l: 'Open' },
    { v: 'high', l: 'High' },
    { v: 'low', l: 'Low' },
    { v: 'hl2', l: 'HL2 (H+L)/2' },
    { v: 'hlc3', l: 'HLC3 (H+L+C)/3' },
    { v: 'ohlc4', l: 'OHLC4 (O+H+L+C)/4' },
  ];
  const LINE_STYLE_OPTIONS = ['solid', 'dashed', 'dotted'];
  const COLOR_PALETTE = [
    '#FFFFFF', '#D1D5DB', '#9CA3AF', '#6B7280', '#374151', '#111827', '#8D4E2A', '#5D3A1A',
    '#EF4444', '#F97316', '#FF9800', '#F59E0B', '#FACC15', '#84CC16', '#22C55E', '#10B981',
    '#14B8A6', '#06B6D4', '#0EA5E9', '#3B82F6', '#2962FF', '#6366F1', '#8B5CF6', '#A855F7',
    '#D946EF', '#EC4899', '#F43F5E', '#FB7185', '#FDBA74', '#67E8F9', '#93C5FD', '#86EFAC',
  ];

  const MODULES = [
    {
      id: 'emaCross',
      name: 'EMA Cross (20 / 50)',
      family: 'Moving Averages',
      group: 'Moving Averages',
      proxyCaveat: false,
      summary: 'Configurable Fast & Slow EMAs (default 20 & 50 close) with dynamic ribbon cloud, confirmed crossover signals, offsets, MTF support & alerts.',
      modulePresets: [
        {
          id: 'ema_20_50',
          label: '20 / 50 Close Cross',
          inputs: { fastEnabled: true, fastLen: 20, fastSource: 'close', fastOffset: 0, slowEnabled: true, slowLen: 50, slowSource: 'close', slowOffset: 0, trendEnabled: false, showVwap: false, showCrossMarkers: true, showCrossLabels: true, showCloud: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true },
          style: { fastColor: '#FF9800', fastWidth: 2, fastLineStyle: 'solid', slowColor: '#8D4E2A', slowWidth: 2, slowLineStyle: 'solid', cloudOpacity: 14 },
        },
        {
          id: 'ema_20_50_offset5',
          label: '20 / 50 Offset +5',
          inputs: { fastEnabled: true, fastLen: 20, fastSource: 'close', fastOffset: 5, slowEnabled: true, slowLen: 50, slowSource: 'close', slowOffset: 5, trendEnabled: false, showVwap: false, showCrossMarkers: true, showCrossLabels: true, showCloud: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true },
          style: { fastColor: '#FF9800', fastWidth: 2, fastLineStyle: 'solid', slowColor: '#8D4E2A', slowWidth: 2, slowLineStyle: 'solid', cloudOpacity: 12 },
        },
        {
          id: 'ema_9_21_scalp',
          label: '9 / 21 Scalper',
          inputs: { fastEnabled: true, fastLen: 9, fastSource: 'close', fastOffset: 0, slowEnabled: true, slowLen: 21, slowSource: 'close', slowOffset: 0, trendEnabled: false, showVwap: false, showCrossMarkers: true, showCrossLabels: true, showCloud: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true },
          style: { fastColor: '#06B6D4', fastWidth: 2, fastLineStyle: 'solid', slowColor: '#F59E0B', slowWidth: 2, slowLineStyle: 'solid', cloudOpacity: 14 },
        },
        {
          id: 'ema_50_200_golden',
          label: '50 / 200 Golden',
          inputs: { fastEnabled: true, fastLen: 50, fastSource: 'close', fastOffset: 0, slowEnabled: true, slowLen: 200, slowSource: 'close', slowOffset: 0, trendEnabled: false, showVwap: false, showCrossMarkers: true, showCrossLabels: true, showCloud: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true },
          style: { fastColor: '#2962FF', fastWidth: 2, fastLineStyle: 'solid', slowColor: '#F59E0B', slowWidth: 2, slowLineStyle: 'solid', cloudOpacity: 12 },
        },
        {
          id: 'ema_20_50_200_stack',
          label: '20 / 50 / 200 Stack',
          inputs: { fastEnabled: true, fastLen: 20, fastSource: 'close', fastOffset: 0, slowEnabled: true, slowLen: 50, slowSource: 'close', slowOffset: 0, trendEnabled: true, trendLen: 200, trendSource: 'close', trendOffset: 0, showVwap: false, showCrossMarkers: true, showCrossLabels: true, showCloud: true, confirmOnClose: true, timeframe: 'cur', waitForClose: true },
          style: { fastColor: '#FF9800', fastWidth: 2, fastLineStyle: 'solid', slowColor: '#8D4E2A', slowWidth: 2, slowLineStyle: 'solid', trendColor: '#6366F1', trendWidth: 2, trendLineStyle: 'dashed', cloudOpacity: 14 },
        },
      ],
      inputs: [
        { key: 'fastEnabled', section: 'FAST EMA', label: 'Enable Fast EMA', type: 'checkbox', default: true },
        { key: 'fastLen', section: 'FAST EMA', label: 'Fast length', type: 'number', min: 1, max: 500, step: 1, default: 20, dependsOn: { section: 'inputs', key: 'fastEnabled', equals: true } },
        { key: 'fastSource', section: 'FAST EMA', label: 'Fast source', type: 'select', options: SOURCE_OPTIONS, default: 'close', dependsOn: { section: 'inputs', key: 'fastEnabled', equals: true } },
        { key: 'fastOffset', section: 'FAST EMA', label: 'Fast offset (bars)', type: 'number', min: -50, max: 50, step: 1, default: 0, dependsOn: { section: 'inputs', key: 'fastEnabled', equals: true } },
        { key: 'slowEnabled', section: 'SLOW EMA', label: 'Enable Slow EMA', type: 'checkbox', default: true },
        { key: 'slowLen', section: 'SLOW EMA', label: 'Slow length', type: 'number', min: 1, max: 500, step: 1, default: 50, dependsOn: { section: 'inputs', key: 'slowEnabled', equals: true } },
        { key: 'slowSource', section: 'SLOW EMA', label: 'Slow source', type: 'select', options: SOURCE_OPTIONS, default: 'close', dependsOn: { section: 'inputs', key: 'slowEnabled', equals: true } },
        { key: 'slowOffset', section: 'SLOW EMA', label: 'Slow offset (bars)', type: 'number', min: -50, max: 50, step: 1, default: 0, dependsOn: { section: 'inputs', key: 'slowEnabled', equals: true } },
        { key: 'trendEnabled', section: 'EXTRA AVERAGES (OPTIONAL)', label: 'Show Trend EMA (200)', type: 'checkbox', default: false },
        { key: 'trendLen', section: 'EXTRA AVERAGES (OPTIONAL)', label: 'Trend length', type: 'number', min: 1, max: 500, step: 1, default: 200, dependsOn: { section: 'inputs', key: 'trendEnabled', equals: true } },
        { key: 'trendSource', section: 'EXTRA AVERAGES (OPTIONAL)', label: 'Trend source', type: 'select', options: SOURCE_OPTIONS, default: 'close', dependsOn: { section: 'inputs', key: 'trendEnabled', equals: true } },
        { key: 'trendOffset', section: 'EXTRA AVERAGES (OPTIONAL)', label: 'Trend offset (bars)', type: 'number', min: -50, max: 50, step: 1, default: 0, dependsOn: { section: 'inputs', key: 'trendEnabled', equals: true } },
        { key: 'showVwap', section: 'EXTRA AVERAGES (OPTIONAL)', label: 'Show Session VWAP', type: 'checkbox', default: false },
        { key: 'showCrossMarkers', section: 'CROSSOVER & CLOUD', label: 'Plot crossover signals', type: 'checkbox', default: true },
        { key: 'showCrossLabels', section: 'CROSSOVER & CLOUD', label: 'Show cross labels (20×50 ↑/↓)', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showCrossMarkers', equals: true } },
        { key: 'showCloud', section: 'CROSSOVER & CLOUD', label: 'Fill ribbon cloud between Fast & Slow', type: 'checkbox', default: true },
        { key: 'confirmOnClose', section: 'CROSSOVER & CLOUD', label: 'Confirm crosses on bar close (non-repainting)', type: 'checkbox', default: true },
        { key: 'timeframe', section: 'CALCULATION', label: 'Timeframe', type: 'select', options: [
          { v: 'cur', l: 'Chart' }, { v: '5m', l: '5 minutes' }, { v: '15m', l: '15 minutes' },
          { v: '1h', l: '1 hour' }, { v: '4h', l: '4 hours' }, { v: '1d', l: '1 day' },
        ], default: 'cur' },
        { key: 'waitForClose', section: 'CALCULATION', label: 'Wait for timeframe closes', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'fastColor', section: 'LINES', label: 'Fast EMA line', type: 'color', token: 'sweep', default: '#FF9800', widthKey: 'fastWidth', styleKey: 'fastLineStyle', toggleKey: 'fastEnabled' },
        { key: 'fastWidth', section: 'LINES', label: 'Fast EMA width', type: 'linewidth', min: 1, max: 4, default: 2, hiddenInFlat: true },
        { key: 'fastLineStyle', section: 'LINES', label: 'Fast EMA style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'solid', hiddenInFlat: true },
        { key: 'slowColor', section: 'LINES', label: 'Slow EMA line', type: 'color', token: 'bos', default: '#8D4E2A', widthKey: 'slowWidth', styleKey: 'slowLineStyle', toggleKey: 'slowEnabled' },
        { key: 'slowWidth', section: 'LINES', label: 'Slow EMA width', type: 'linewidth', min: 1, max: 4, default: 2, hiddenInFlat: true },
        { key: 'slowLineStyle', section: 'LINES', label: 'Slow EMA style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'solid', hiddenInFlat: true },
        { key: 'trendColor', section: 'LINES', label: 'Trend EMA line', type: 'color', token: 'choch', default: '', widthKey: 'trendWidth', styleKey: 'trendLineStyle', toggleKey: 'trendEnabled', dependsOn: { section: 'inputs', key: 'trendEnabled', equals: true } },
        { key: 'trendWidth', section: 'LINES', label: 'Trend EMA width', type: 'linewidth', min: 1, max: 4, default: 2, hiddenInFlat: true },
        { key: 'trendLineStyle', section: 'LINES', label: 'Trend EMA style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'dashed', hiddenInFlat: true },
        { key: 'vwapColor', section: 'LINES', label: 'VWAP line', type: 'color', token: 'fvg', default: '', widthKey: 'vwapWidth', styleKey: 'vwapLineStyle', toggleKey: 'showVwap', dependsOn: { section: 'inputs', key: 'showVwap', equals: true } },
        { key: 'vwapWidth', section: 'LINES', label: 'VWAP width', type: 'linewidth', min: 1, max: 4, default: 1, hiddenInFlat: true },
        { key: 'vwapLineStyle', section: 'LINES', label: 'VWAP style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'dashed', hiddenInFlat: true },
        { key: 'cloudBullColor', section: 'RIBBON & CROSS SIGNALS', label: 'Bullish cloud fill', type: 'color', token: 'support', default: '', dependsOn: { section: 'inputs', key: 'showCloud', equals: true } },
        { key: 'cloudBearColor', section: 'RIBBON & CROSS SIGNALS', label: 'Bearish cloud fill', type: 'color', token: 'resistance', default: '', dependsOn: { section: 'inputs', key: 'showCloud', equals: true } },
        { key: 'cloudOpacity', section: 'RIBBON & CROSS SIGNALS', label: 'Cloud opacity', type: 'slider', min: 0, max: 40, step: 1, unit: '%', default: 14, dependsOn: { section: 'inputs', key: 'showCloud', equals: true } },
        { key: 'crossBullColor', section: 'RIBBON & CROSS SIGNALS', label: 'Bull cross marker', type: 'color', token: 'support', default: '', dependsOn: { section: 'inputs', key: 'showCrossMarkers', equals: true } },
        { key: 'crossBearColor', section: 'RIBBON & CROSS SIGNALS', label: 'Bear cross marker', type: 'color', token: 'resistance', default: '', dependsOn: { section: 'inputs', key: 'showCrossMarkers', equals: true } },
        { key: 'showPriceLabels', section: 'OUTPUT VALUES', label: 'Labels on price scale', type: 'checkbox', default: true },
        { key: 'showLegendValues', section: 'OUTPUT VALUES', label: 'Values in chart legend', type: 'checkbox', default: true },
      ],
      alerts: [
        { key: 'bullCross', label: 'Alert on Bullish Cross (Fast crosses above Slow)', default: true },
        { key: 'bearCross', label: 'Alert on Bearish Cross (Fast crosses below Slow)', default: true },
      ],
      docs: {
        formula: 'EMA[t] = α × src[t] + (1 - α) × EMA[t-1], where α = 2 / (Length + 1). Supports close, open, high, low, HL2, HLC3, and OHLC4 sources.',
        confirmation: 'When confirmOnClose is enabled, crossovers and alerts emit strictly after bar close (zero repainting). MTF values align causally to completed HTF bars when waitForClose is enabled.',
        mitigation: 'Positive Offset shifts lines forward N bars (matching TradingView plot offset); negative Offset shifts backward. Cloud polarity flips cleanly at exact linear cross interpolation.',
        notes: 'Pairs directly with the toolbar EMA quick toggle and ProTrader Alert Engine for real-time sound/push notifications on 20/50 crosses.',
      },
    },
    {
      id: 'proOrderBlocks',
      name: 'Institutional Order Blocks',
      family: 'SMC / Volumetric',
      group: 'Zones',
      proxyCaveat: false,
      summary: 'Best-in-class MTF Order Blocks combining LuxAlgo ATR-filtered extreme candles, volumetric Buy/Sell pressure meters, ICT body/50% mean bounds, FVG confluence badges & Breaker flips.',
      modulePresets: [
        {
          id: 'ob_institutional',
          label: 'Institutional (MTF)',
          inputs: { mtfTimeframes: ['cur', '1h', '4h'], swingLen: 10, showInternal: true, internalLen: 5, boundsMode: 'wick', atrFilterMult: 2.0, requireFvg: false, mitigationRule: 'close', deleteMitigated: true, showBreakers: true, maxPerSide: 5, extendRight: true, showVolMeter: true, showMidline: true, showFvgBadge: true },
          style: { bullColor: '#089981', bearColor: '#F23645', breakerColor: '#F59E0B', opacity: 15, showBull: true, showBear: true, showLabels: true },
        },
        {
          id: 'ob_luxalgo_smc',
          label: 'LuxAlgo SMC Style',
          inputs: { mtfTimeframes: ['cur'], swingLen: 20, showInternal: true, internalLen: 5, boundsMode: 'wick', atrFilterMult: 2.0, requireFvg: false, mitigationRule: 'close', deleteMitigated: true, showBreakers: true, maxPerSide: 5, extendRight: true, showVolMeter: true, showMidline: false, showFvgBadge: true },
          style: { bullColor: '#089981', bearColor: '#F23645', breakerColor: '#F59E0B', opacity: 14, showBull: true, showBear: true, showLabels: true },
        },
        {
          id: 'ob_ict_body',
          label: 'ICT A+ Body + FVG',
          inputs: { mtfTimeframes: ['cur', '1h', '4h'], swingLen: 10, showInternal: false, internalLen: 5, boundsMode: 'body', atrFilterMult: 2.5, requireFvg: true, mitigationRule: 'mean', deleteMitigated: true, showBreakers: true, maxPerSide: 4, extendRight: true, showVolMeter: true, showMidline: true, showFvgBadge: true },
          style: { bullColor: '#089981', bearColor: '#F23645', breakerColor: '#F59E0B', opacity: 16, showBull: true, showBear: true, showLabels: true },
        },
      ],
      inputs: [
        { key: 'mtfTimeframes', section: 'TIMEFRAMES & DETECTION', label: 'Timeframes', type: 'multicheck', options: ['cur', '15m', '1h', '4h', '1d'], default: ['cur', '1h', '4h'] },
        { key: 'swingLen', section: 'TIMEFRAMES & DETECTION', label: 'Swing pivot length', type: 'number', min: 3, max: 60, step: 1, default: 10 },
        { key: 'showInternal', section: 'TIMEFRAMES & DETECTION', label: 'Include internal structure OBs', type: 'checkbox', default: true },
        { key: 'internalLen', section: 'TIMEFRAMES & DETECTION', label: 'Internal pivot length', type: 'number', min: 2, max: 15, step: 1, default: 5, dependsOn: { section: 'inputs', key: 'showInternal', equals: true } },
        { key: 'boundsMode', section: 'TIMEFRAMES & DETECTION', label: 'Zone bounds', type: 'select', options: [{ v: 'wick', l: 'Full Candle (High/Low)' }, { v: 'body', l: 'Candle Body (Open/Close)' }], default: 'wick' },
        { key: 'atrFilterMult', section: 'TIMEFRAMES & DETECTION', label: 'ATR spike clamp (× ATR)', type: 'number', min: 0, max: 5, step: 0.25, default: 2.0 },
        { key: 'requireFvg', section: 'TIMEFRAMES & DETECTION', label: 'Require FVG confluence (A+ only)', type: 'checkbox', default: false },
        { key: 'mitigationRule', section: 'MITIGATION & BREAKERS', label: 'Mitigation rule', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'mean', l: '50% Mean Threshold' }, { v: 'wick', l: 'Wick touch' }], default: 'close' },
        { key: 'deleteMitigated', section: 'MITIGATION & BREAKERS', label: 'Delete mitigated OBs', type: 'checkbox', default: true },
        { key: 'showBreakers', section: 'MITIGATION & BREAKERS', label: 'Flip broken OBs to Breakers (BB)', type: 'checkbox', default: true },
        { key: 'maxPerSide', section: 'MITIGATION & BREAKERS', label: 'Max OBs per side', type: 'number', min: 1, max: 20, step: 1, default: 5 },
        { key: 'extendRight', section: 'MITIGATION & BREAKERS', label: 'Extend boxes right', type: 'checkbox', default: true },
        { key: 'showVolMeter', section: 'VOLUMETRIC & CONFLUENCE', label: 'Show volumetric Buy/Sell meter', type: 'checkbox', default: true },
        { key: 'showMidline', section: 'VOLUMETRIC & CONFLUENCE', label: 'Show 50% Mean Threshold line', type: 'checkbox', default: true },
        { key: 'showFvgBadge', section: 'VOLUMETRIC & CONFLUENCE', label: 'Show ⚡FVG confluence badge', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'bullColor', section: 'ZONE COLORS', label: 'Bullish OB color', type: 'color', token: 'support', default: '#089981' },
        { key: 'bearColor', section: 'ZONE COLORS', label: 'Bearish OB color', type: 'color', token: 'resistance', default: '#F23645' },
        { key: 'breakerColor', section: 'ZONE COLORS', label: 'Breaker Block (BB) color', type: 'color', token: 'sweep', default: '#F59E0B', dependsOn: { section: 'inputs', key: 'showBreakers', equals: true } },
        { key: 'opacity', section: 'ZONE COLORS', label: 'Zone opacity', type: 'slider', min: 5, max: 40, step: 1, unit: '%', default: 15 },
        { key: 'showBull', section: 'DISPLAY', label: 'Show Bullish OBs', type: 'checkbox', default: true },
        { key: 'showBear', section: 'DISPLAY', label: 'Show Bearish OBs', type: 'checkbox', default: true },
        { key: 'showLabels', section: 'DISPLAY', label: 'Show TF / % labels', type: 'checkbox', default: true },
      ],
      alerts: [
        { key: 'obTouch', label: 'Alert when price enters an active OB', default: true },
        { key: 'obBreakerFlip', label: 'Alert when OB flips into a Breaker Block', default: true },
      ],
      docs: {
        formula: 'On confirmed BOS/CHoCH, picks the extreme origin candle (lowest low for bull / highest high for bear) in [prevPivot .. break-1]. Applies ATR spike clamp (clamps to body when range >= atrFilterMult × ATR(14)) and detects 3-bar FVG confluence.',
        confirmation: 'Confirmed strictly on the close of the structure-break bar (zero repainting). HTF OBs appear only once HTF bar close time <= chart bar time.',
        mitigation: 'Tracked by Candle Close, 50% Mean Threshold, or Wick Touch. Broken OBs flip polarity into dashed Breaker Blocks (+BB / -BB) when enabled.',
        notes: 'Volumetric Buy/Sell % uses real exchange volume when available and transparently falls back to range-weighted OHLCV activity proxy on Deriv forex/synthetics.',
      },
    },
    {
      id: 'nsFvg',
      name: 'FVG / iFVG',
      family: 'Nephew_Sam_',
      group: 'Zones',
      proxyCaveat: false,
      summary: 'Multi-timeframe 3-candle Fair Value Gaps with optional Inversion FVG polarity flipping.',
      inputs: [
        { key: 'mtfTimeframes', label: 'Timeframes', type: 'multicheck', options: HTF_CHOICES, default: ['cur', '15m', '1h', '4h'] },
        { key: 'minGapAtr', label: 'Min gap size (× ATR)', type: 'number', min: 0, max: 3, step: 0.05, default: 0.25 },
        { key: 'fillRule', label: 'Fill / mitigation rule', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'wick', l: 'High / Low wick' }], default: 'close' },
        { key: 'deleteFilled', label: 'Delete when filled', type: 'checkbox', default: true },
        { key: 'extendRight', label: 'Extend boxes right', type: 'checkbox', default: true },
        { key: 'showMidline', label: 'Show 50% CE midline', type: 'checkbox', default: true },
        { key: 'mergeOverlaps', label: 'Merge overlapping zones', type: 'checkbox', default: false },
        { key: 'enableIfvg', label: 'Enable iFVG (inversion)', type: 'checkbox', default: true },
        { key: 'ifvgDeleteFilled', label: 'Delete filled iFVG', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'enableIfvg', equals: true } },
      ],
      style: [
        { key: 'showBull', label: 'Bullish FVG', type: 'checkbox', default: true },
        { key: 'showBear', label: 'Bearish FVG', type: 'checkbox', default: true },
        { key: 'showLabels', label: 'Timeframe / iFVG tags', type: 'checkbox', default: true },
        { key: 'bullColor', label: 'Bullish FVG color', type: 'color', token: 'support', default: '' },
        { key: 'bearColor', label: 'Bearish FVG color', type: 'color', token: 'resistance', default: '' },
        { key: 'ifvgBullColor', label: 'Bullish iFVG color', type: 'color', token: 'fvg', default: '', dependsOn: { section: 'inputs', key: 'enableIfvg', equals: true } },
        { key: 'ifvgBearColor', label: 'Bearish iFVG color', type: 'color', token: 'choch', default: '', dependsOn: { section: 'inputs', key: 'enableIfvg', equals: true } },
        { key: 'opacity', label: 'Box opacity (%)', type: 'number', min: 5, max: 45, step: 1, default: 16 },
      ],
      alerts: [
        { key: 'fvgEnter', label: 'Alert when price enters FVG', default: false },
        { key: 'ifvgFlip', label: 'Alert when FVG flips into iFVG', default: true },
      ],
      docs: {
        formula: 'Bull FVG: low[i] > high[i-2]. Bear FVG: high[i] < low[i-2]. Filtered by gap >= minGapAtr × ATR(14).',
        confirmation: 'Confirmed on bar close i (non-repainting). HTF gaps appear only once HTF bar close time <= chart bar time.',
        mitigation: 'Tracked by candle close or high/low wick through the far boundary. When closed through and enableIfvg=true, polarity flips into Support/Resistance iFVG.',
        notes: 'Clean-room implementation built from public FVG/iFVG specifications.',
      },
    },
    {
      id: 'nsScreener',
      name: 'FVG Screener',
      family: 'Nephew_Sam_',
      group: 'Dashboard',
      proxyCaveat: false,
      summary: 'Multi-symbol, multi-timeframe dashboard highlighting active FVG & iFVG zone entries.',
      inputs: [
        { key: 'timeframes', label: 'Screener timeframes', type: 'multicheck', options: ['5m', '15m', '1h', '4h', '1d'], default: ['5m', '15m', '1h', '4h', '1d'] },
        { key: 'nearAtr', label: 'Approaching threshold (× ATR)', type: 'number', min: 0.1, max: 3, step: 0.1, default: 0.5 },
        { key: 'includeIfvg', label: 'Include iFVG zones', type: 'checkbox', default: true },
        { key: 'alertOnEnter', label: 'Fire alert on zone entry', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'compact', label: 'Compact rows', type: 'checkbox', default: false },
      ],
      alerts: [
        { key: 'screenerEntry', label: 'Alert on screener MTF entry', default: true },
      ],
      docs: {
        formula: 'Scans each watchlist symbol × timeframe for price inside an active FVG/iFVG (IN) or within nearAtr × ATR (NEAR).',
        confirmation: 'Only evaluates confirmed closed-bar gaps.',
        mitigation: 'Honors global FVG mitigation & iFVG settings.',
        notes: 'Open via Indicators → FVG Screener or directly from the Studio.',
      },
    },
    {
      id: 'nsStructure',
      name: 'Market Structure + OB/BB/MB',
      family: 'Nephew_Sam_',
      group: 'Structure',
      proxyCaveat: false,
      summary: 'Swing & internal BOS/CHoCH/MSB with retroactive Order Blocks, Breaker Blocks, Mitigation Blocks, and Leg FVGs.',
      inputs: [
        { key: 'swingLen', label: 'Swing pivot length', type: 'number', min: 2, max: 20, step: 1, default: 5 },
        { key: 'internalLen', label: 'Internal pivot length', type: 'number', min: 2, max: 12, step: 1, default: 3 },
        { key: 'breakRule', label: 'Break confirmation', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'wick', l: 'Wick piercing' }], default: 'close' },
        { key: 'showTentative', label: 'Show tentative forming break', type: 'checkbox', default: true },
        { key: 'showBos', label: 'Show BOS', type: 'checkbox', default: true },
        { key: 'showChoch', label: 'Show CHoCH', type: 'checkbox', default: true },
        { key: 'showMsb', label: 'Show MSB', type: 'checkbox', default: true },
        { key: 'showOb', label: 'Show Order Blocks (OB)', type: 'checkbox', default: true },
        { key: 'obFillRule', label: 'OB mitigation rule', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'wick', l: 'Wick touch' }], default: 'close', dependsOn: { section: 'inputs', key: 'showOb', equals: true } },
        { key: 'obDeleteFilled', label: 'Delete mitigated OB', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showOb', equals: true } },
        { key: 'obExtendRight', label: 'Extend OB right', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showOb', equals: true } },
        { key: 'showBb', label: 'Show Breaker Blocks (BB)', type: 'checkbox', default: true },
        { key: 'bbFillRule', label: 'BB mitigation rule', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'wick', l: 'Wick touch' }], default: 'close', dependsOn: { section: 'inputs', key: 'showBb', equals: true } },
        { key: 'bbDeleteFilled', label: 'Delete mitigated BB', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showBb', equals: true } },
        { key: 'showMb', label: 'Show Mitigation Blocks (MB)', type: 'checkbox', default: false },
        { key: 'showLegFvg', label: 'Show Leg FVGs', type: 'checkbox', default: true },
        { key: 'legFvgFillRule', label: 'Leg FVG fill rule', type: 'select', options: [{ v: 'close', l: 'Candle close' }, { v: 'wick', l: 'Wick fill' }], default: 'close', dependsOn: { section: 'inputs', key: 'showLegFvg', equals: true } },
      ],
      style: [
        { key: 'bosBullColor', label: 'BOS bull color', type: 'color', token: 'bos', default: '', dependsOn: { section: 'inputs', key: 'showBos', equals: true } },
        { key: 'bosBearColor', label: 'BOS bear color', type: 'color', token: 'resistance', default: '', dependsOn: { section: 'inputs', key: 'showBos', equals: true } },
        { key: 'chochColor', label: 'CHoCH / MSB color', type: 'color', token: 'choch', default: '' },
        { key: 'obBullColor', label: 'OB bull color', type: 'color', token: 'ob', default: '', dependsOn: { section: 'inputs', key: 'showOb', equals: true } },
        { key: 'obBearColor', label: 'OB bear color', type: 'color', token: 'resistance', default: '', dependsOn: { section: 'inputs', key: 'showOb', equals: true } },
        { key: 'bbColor', label: 'Breaker Block color', type: 'color', token: 'sweep', default: '', dependsOn: { section: 'inputs', key: 'showBb', equals: true } },
        { key: 'showInternalLines', label: 'Show internal structure lines', type: 'checkbox', default: true },
      ],
      alerts: [
        { key: 'bosConfirmed', label: 'Alert on confirmed BOS', default: true },
        { key: 'chochConfirmed', label: 'Alert on confirmed CHoCH / MSB', default: true },
        { key: 'obMitigated', label: 'Alert on OB mitigation', default: false },
      ],
      docs: {
        formula: 'TradingView pivot tie-break (left/right bars). On every BOS/CHoCH, retroactively scans [prevPivot .. breakIdx] for OB, BB, MB, and Leg FVGs.',
        confirmation: 'Pivot confirmed at i + len. Break confirmed strictly on bar close (unless breakRule=wick). Forming breaks render dashed as Tentative.',
        mitigation: 'Independent close vs wick rule and delete-on-fill toggles for OB, BB, MB, and Leg FVGs.',
        notes: 'Non-repainting: confirmed labels never shift or disappear on subsequent bars.',
      },
    },
    {
      id: 'nsLiquidity',
      name: 'Liquidity Pools & Sweeps',
      family: 'Nephew_Sam_',
      group: 'Liquidity',
      proxyCaveat: false,
      summary: 'MTF resting BSL/SSL swing pools, Equal Highs/Lows, Sweeps/Grabs, and PDH/PDL/PWH/PWL/PMH/PML.',
      inputs: [
        { key: 'mtfTimeframes', label: 'Pool timeframes', type: 'multicheck', options: ['cur', '15m', '1h', '4h', '1d'], default: ['cur', '1h', '4h'] },
        { key: 'swingLen', label: 'Swing length', type: 'number', min: 2, max: 20, step: 1, default: 5 },
        { key: 'showEqhl', label: 'Show EQH / EQL', type: 'checkbox', default: true },
        { key: 'eqTolAtr', label: 'EQH/EQL tolerance (× ATR)', type: 'number', min: 0.05, max: 0.8, step: 0.05, default: 0.15, dependsOn: { section: 'inputs', key: 'showEqhl', equals: true } },
        { key: 'showSweeps', label: 'Show Sweeps / Grabs', type: 'checkbox', default: true },
        { key: 'showPdhPdl', label: 'Show PDH / PDL', type: 'checkbox', default: true },
        { key: 'showPwhPwl', label: 'Show PWH / PWL', type: 'checkbox', default: true },
        { key: 'showPmhPml', label: 'Show PMH / PML', type: 'checkbox', default: false },
        { key: 'deleteSwept', label: 'Delete swept pools', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'bslColor', label: 'BSL / Highs color', type: 'color', token: 'resistance', default: '' },
        { key: 'sslColor', label: 'SSL / Lows color', type: 'color', token: 'support', default: '' },
        { key: 'sweepColor', label: 'Sweep marker color', type: 'color', token: 'sweep', default: '', dependsOn: { section: 'inputs', key: 'showSweeps', equals: true } },
        { key: 'showLabels', label: 'Show pool labels', type: 'checkbox', default: true },
      ],
      alerts: [
        { key: 'liquiditySweep', label: 'Alert on Liquidity Sweep / Grab', default: true },
      ],
      docs: {
        formula: 'BSL/SSL derived from confirmed swing highs/lows. EQH/EQL cluster swings within eqTolAtr × ATR. Sweep: wick pierces level, close returns inside.',
        confirmation: 'Confirmed on closed bar only.',
        mitigation: 'Swept pools are optionally pruned once taken.',
        notes: 'PDH/PDL, PWH/PWL, and PMH/PML use strictly completed prior calendar periods.',
      },
    },
    {
      id: 'smcPremDisc',
      name: 'Premium / Discount & OTE',
      family: 'SMC',
      group: 'Zones',
      proxyCaveat: false,
      summary: 'Active dealing range Equilibrium (50%), Premium/Discount zones, and OTE (62–79% / 70.5%).',
      inputs: [
        { key: 'swingLen', label: 'Range pivot length', type: 'number', min: 3, max: 30, step: 1, default: 7 },
        { key: 'showZones', label: 'Show Premium / Discount shading', type: 'checkbox', default: true },
        { key: 'showEq', label: 'Show 50% Equilibrium', type: 'checkbox', default: true },
        { key: 'showOte', label: 'Show OTE zone', type: 'checkbox', default: true },
        { key: 'oteLow', label: 'OTE start ratio', type: 'number', min: 0.5, max: 0.75, step: 0.01, default: 0.62, dependsOn: { section: 'inputs', key: 'showOte', equals: true } },
        { key: 'oteHigh', label: 'OTE end ratio', type: 'number', min: 0.65, max: 0.9, step: 0.01, default: 0.79, dependsOn: { section: 'inputs', key: 'showOte', equals: true } },
        { key: 'showSweetSpot', label: 'Show 70.5% sweet spot', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showOte', equals: true } },
      ],
      style: [
        { key: 'premiumColor', label: 'Premium color', type: 'color', token: 'resistance', default: '' },
        { key: 'discountColor', label: 'Discount color', type: 'color', token: 'support', default: '' },
        { key: 'oteColor', label: 'OTE color', type: 'color', token: 'fvg', default: '', dependsOn: { section: 'inputs', key: 'showOte', equals: true } },
      ],
      alerts: [],
      docs: {
        formula: 'Range = [latest confirmed swingLow, latest confirmed swingHigh]. EQ = 50%. OTE = 62%–79% retracement into Discount (bull) or Premium (bear).',
        confirmation: 'Uses confirmed pivots only.',
        mitigation: 'Automatically recalculates when a new swing pivot confirms.',
        notes: 'Standard ICT dealing-range model.',
      },
    },
    {
      id: 'smcSessions',
      name: 'Sessions & Killzones',
      family: 'SMC',
      group: 'Sessions',
      proxyCaveat: false,
      summary: 'Asia, London KZ, NY AM KZ, and NY PM KZ vertical ranges with session High/Low levels.',
      inputs: [
        { key: 'showAsia', label: 'Asia (00:00–07:00 UTC)', type: 'checkbox', default: true },
        { key: 'showLondon', label: 'London KZ (07:00–10:00 UTC)', type: 'checkbox', default: true },
        { key: 'showNyAm', label: 'NY AM KZ (12:00–15:00 UTC)', type: 'checkbox', default: true },
        { key: 'showNyPm', label: 'NY PM KZ (18:00–20:00 UTC)', type: 'checkbox', default: false },
        { key: 'showSessionHL', label: 'Plot session High / Low lines', type: 'checkbox', default: true },
        { key: 'extendHL', label: 'Extend High / Low right', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showSessionHL', equals: true } },
      ],
      style: [
        { key: 'opacity', label: 'Session shading (%)', type: 'number', min: 3, max: 25, step: 1, default: 9 },
        { key: 'showLabels', label: 'Show killzone labels', type: 'checkbox', default: true },
      ],
      alerts: [],
      docs: {
        formula: 'Groups bars into UTC session windows and tracks rolling High/Low per completed/active session.',
        confirmation: 'Deterministic UTC time-based windows.',
        mitigation: 'Shows the latest sessions within maxZones budget.',
        notes: 'Pairs naturally with Liquidity Sweeps around Asia/London Highs & Lows.',
      },
    },
    {
      id: 'smcImbGaps',
      name: 'Volume Imbalance & Gaps',
      family: 'SMC',
      group: 'Zones',
      proxyCaveat: false,
      summary: 'Volume Imbalances (body gaps with wick overlap), NDOG (daily), and NWOG (weekly) opening gaps.',
      inputs: [
        { key: 'showVi', label: 'Show Volume Imbalances (VI)', type: 'checkbox', default: true },
        { key: 'showNdog', label: 'Show NDOG (daily gap)', type: 'checkbox', default: true },
        { key: 'showNwog', label: 'Show NWOG (weekly gap)', type: 'checkbox', default: true },
        { key: 'deleteFilled', label: 'Delete filled gaps', type: 'checkbox', default: false },
        { key: 'extendRight', label: 'Extend gaps right', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'viColor', label: 'VI color', type: 'color', token: 'fvg', default: '' },
        { key: 'gapColor', label: 'NDOG/NWOG color', type: 'color', token: 'sweep', default: '' },
      ],
      alerts: [],
      docs: {
        formula: 'VI: body gap between bar[i-1] and bar[i] where wicks overlap. NDOG/NWOG: open[i] != close[i-1] across UTC day/week boundary.',
        confirmation: 'Confirmed on bar i open/close.',
        mitigation: 'Marked filled when price closes across the gap midpoint/far edge.',
        notes: 'FX/crypto/synthetic weekend & rollover gaps supported.',
      },
    },
    {
      id: 'smcDisplacement',
      name: 'Displacement Candles',
      family: 'SMC',
      group: 'Structure',
      proxyCaveat: false,
      summary: 'Highlights institutional impulse candles with outsized body relative to average body & range.',
      inputs: [
        { key: 'bodyMult', label: 'Body vs avg body (×)', type: 'number', min: 1.0, max: 4.0, step: 0.1, default: 1.5 },
        { key: 'minBodyRatio', label: 'Min body / range ratio', type: 'number', min: 0.4, max: 0.95, step: 0.05, default: 0.65 },
        { key: 'requireFvg', label: 'Require accompanying FVG', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'showMarkers', label: 'Show ⚡ markers', type: 'checkbox', default: true },
      ],
      alerts: [],
      docs: {
        formula: 'body >= bodyMult × SMA(body, 14) AND body/(high-low) >= minBodyRatio (plus optional 3-candle FVG confirmation).',
        confirmation: 'Confirmed on bar close only.',
        mitigation: 'Historical marker; never repaints.',
        notes: 'Filters low-momentum noise breaks from true institutional expansion.',
      },
    },
    {
      id: 'proOscillators',
      name: 'Connors RSI, DPO & Multi-Osc',
      family: 'Oscillators',
      group: 'Oscillators & Trend',
      proxyCaveat: false,
      summary: 'Synchronized sub-pane with Connors RSI, causal DPO, and Normalized Multi-Oscillator (0–100).',
      inputs: [
        { key: 'showCrsi', label: 'Show Connors RSI (CRSI)', type: 'checkbox', default: true },
        { key: 'rsiLen', label: 'CRSI price RSI len', type: 'number', min: 2, max: 14, step: 1, default: 3, dependsOn: { section: 'inputs', key: 'showCrsi', equals: true } },
        { key: 'streakLen', label: 'CRSI streak RSI len', type: 'number', min: 2, max: 10, step: 1, default: 2, dependsOn: { section: 'inputs', key: 'showCrsi', equals: true } },
        { key: 'rankLen', label: 'CRSI percent rank len', type: 'number', min: 10, max: 200, step: 5, default: 100, dependsOn: { section: 'inputs', key: 'showCrsi', equals: true } },
        { key: 'showDpo', label: 'Show DPO (causal)', type: 'checkbox', default: false },
        { key: 'dpoLen', label: 'DPO length', type: 'number', min: 5, max: 60, step: 1, default: 20, dependsOn: { section: 'inputs', key: 'showDpo', equals: true } },
        { key: 'showMultiNorm', label: 'Show Normalized Multi-Osc', type: 'checkbox', default: true },
        { key: 'obLevel', label: 'Overbought level', type: 'number', min: 60, max: 95, step: 1, default: 80 },
        { key: 'osLevel', label: 'Oversold level', type: 'number', min: 5, max: 40, step: 1, default: 20 },
      ],
      style: [
        { key: 'crsiColor', label: 'CRSI line color', type: 'color', token: 'bos', default: '', dependsOn: { section: 'inputs', key: 'showCrsi', equals: true } },
        { key: 'multiColor', label: 'Multi-Osc color', type: 'color', token: 'sweep', default: '', dependsOn: { section: 'inputs', key: 'showMultiNorm', equals: true } },
        { key: 'dpoColor', label: 'DPO line color', type: 'color', token: 'choch', default: '', dependsOn: { section: 'inputs', key: 'showDpo', equals: true } },
      ],
      alerts: [],
      docs: {
        formula: 'CRSI = (RSI(price,3) + RSI(streak,2) + PercentRank(ROC1,100)) / 3. Multi-Osc = avg(RSI14, StochK14, CCI_norm20, WillR_norm14).',
        confirmation: 'Causal DPO shifts SMA backward only — zero future look-ahead.',
        mitigation: 'Renders inside the synchronized sub-pane below the chart.',
        notes: 'Normalized to 0–100 for side-by-side comparison.',
      },
    },
    {
      id: 'proVolClimax',
      name: 'Volume Climax & Exhaustion',
      family: 'Volume',
      group: 'Order Flow',
      proxyCaveat: true,
      summary: 'Flags buying/selling climaxes when volume (2.5×) and range (2× ATR) spike into new extremes.',
      inputs: [
        { key: 'volMult', label: 'Volume spike mult (×)', type: 'number', min: 1.2, max: 6.0, step: 0.1, default: 2.5 },
        { key: 'rangeMult', label: 'Range spike mult (× ATR)', type: 'number', min: 1.0, max: 5.0, step: 0.1, default: 2.0 },
        { key: 'lookback', label: 'Lookback period', type: 'number', min: 10, max: 60, step: 1, default: 20 },
      ],
      style: [
        { key: 'showLabels', label: 'Show climax labels', type: 'checkbox', default: true },
      ],
      alerts: [
        { key: 'climaxExhaustion', label: 'Alert on Buying / Selling Climax', default: true },
      ],
      docs: {
        formula: 'Climax: activity >= volMult × SMA(activity, N) AND range >= rangeMult × ATR(14) at N-bar high (BC) or low (SC).',
        confirmation: 'Confirmed on bar close.',
        mitigation: 'Discrete exhaustion markers.',
        notes: 'Proxy Caveat: When exchange volume is unavailable/zero, uses candle true-range activity as a labeled proxy.',
      },
    },
    {
      id: 'proOrderFlow',
      name: 'Order Flow (CVD, Footprint & VP)',
      family: 'Order Flow',
      group: 'Order Flow',
      proxyCaveat: true,
      summary: 'CVD sub-pane, Footprint proxy imbalances & absorption markers, and Volume Profile (POC/VAH/VAL).',
      inputs: [
        { key: 'showCvd', label: 'Show Cumulative Volume Delta (CVD)', type: 'checkbox', default: true },
        { key: 'showFootprint', label: 'Show Footprint imbalances', type: 'checkbox', default: true },
        { key: 'imbalanceRatio', label: 'Imbalance ratio (×)', type: 'number', min: 1.5, max: 6.0, step: 0.25, default: 3.0, dependsOn: { section: 'inputs', key: 'showFootprint', equals: true } },
        { key: 'showAbsorption', label: 'Show Absorption markers', type: 'checkbox', default: true },
        { key: 'showVp', label: 'Show Volume Profile histogram', type: 'checkbox', default: true },
        { key: 'vpRows', label: 'Profile rows (bins)', type: 'number', min: 12, max: 60, step: 2, default: 28, dependsOn: { section: 'inputs', key: 'showVp', equals: true } },
        { key: 'valueAreaPct', label: 'Value Area (%)', type: 'number', min: 50, max: 90, step: 5, default: 70, dependsOn: { section: 'inputs', key: 'showVp', equals: true } },
        { key: 'showPocVahVal', label: 'Show POC / VAH / VAL lines', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showVp', equals: true } },
      ],
      style: [
        { key: 'pocColor', label: 'POC line color', type: 'color', token: 'sweep', default: '', dependsOn: { section: 'inputs', key: 'showVp', equals: true } },
        { key: 'vaColor', label: 'VAH / VAL color', type: 'color', token: 'bos', default: '', dependsOn: { section: 'inputs', key: 'showVp', equals: true } },
        { key: 'cvdColor', label: 'CVD line color', type: 'color', token: 'fvg', default: '', dependsOn: { section: 'inputs', key: 'showCvd', equals: true } },
      ],
      alerts: [],
      docs: {
        formula: 'Buy fraction estimated from close location ((close-low)/(high-low)). CVD = Σ(buyVol - sellVol). VP accumulates bar volume across price bins to extract POC, VAH, VAL.',
        confirmation: 'Updated on closed bars; live bar flagged provisional.',
        mitigation: 'Profile tracks visible loaded window.',
        notes: 'DATA CAVEAT: Without a true tick or L2 order-book feed, CVD, Footprint, and Volume Profile are OHLCV approximations and are always labeled "OHLCV Proxy" in the UI.',
      },
    },
    {
      id: 'proTrendSuite',
      name: 'Trend Suite (Supertrend, KAMA, HMA)',
      family: 'Trend',
      group: 'Oscillators & Trend',
      proxyCaveat: false,
      summary: 'Supertrend with Buy/Sell flips, Kaufman Adaptive MA (KAMA), Hull MA (HMA), and EMA Ribbon.',
      inputs: [
        { key: 'showSupertrend', label: 'Show Supertrend', type: 'checkbox', default: true },
        { key: 'stAtrLen', label: 'Supertrend ATR length', type: 'number', min: 5, max: 30, step: 1, default: 10, dependsOn: { section: 'inputs', key: 'showSupertrend', equals: true } },
        { key: 'stMult', label: 'Supertrend multiplier', type: 'number', min: 1.0, max: 6.0, step: 0.1, default: 3.0, dependsOn: { section: 'inputs', key: 'showSupertrend', equals: true } },
        { key: 'showSignals', label: 'Show Buy / Sell flip tags', type: 'checkbox', default: true, dependsOn: { section: 'inputs', key: 'showSupertrend', equals: true } },
        { key: 'showKama', label: 'Show KAMA', type: 'checkbox', default: false },
        { key: 'kamaLen', label: 'KAMA ER length', type: 'number', min: 5, max: 40, step: 1, default: 10, dependsOn: { section: 'inputs', key: 'showKama', equals: true } },
        { key: 'showHma', label: 'Show HMA', type: 'checkbox', default: false },
        { key: 'hmaLen', label: 'HMA length', type: 'number', min: 5, max: 100, step: 1, default: 21, dependsOn: { section: 'inputs', key: 'showHma', equals: true } },
        { key: 'showEmaRibbon', label: 'Show EMA Ribbon (8/13/21/34/55)', type: 'checkbox', default: false },
      ],
      style: [
        { key: 'bullColor', label: 'Bull trend color', type: 'color', token: 'support', default: '' },
        { key: 'bearColor', label: 'Bear trend color', type: 'color', token: 'resistance', default: '' },
        { key: 'kamaColor', label: 'KAMA color', type: 'color', token: 'sweep', default: '', dependsOn: { section: 'inputs', key: 'showKama', equals: true } },
        { key: 'hmaColor', label: 'HMA color', type: 'color', token: 'bos', default: '', dependsOn: { section: 'inputs', key: 'showHma', equals: true } },
      ],
      alerts: [
        { key: 'supertrendFlip', label: 'Alert on Supertrend flip', default: true },
      ],
      docs: {
        formula: 'Supertrend: hl2 ± mult × ATR with ratcheting trailing bands. KAMA adapts smoothing via Efficiency Ratio. HMA = WMA(2×WMA(n/2) - WMA(n), √n).',
        confirmation: 'Flip signals confirmed on bar close.',
        mitigation: 'Overlay lines follow live chart history.',
        notes: 'Supertrend is a clean baseline trend filter alongside SMC bias.',
      },
    },
    {
      id: 'proMtfDash',
      name: 'MTF Confluence Dashboard',
      family: 'Dashboard',
      group: 'Dashboard',
      proxyCaveat: false,
      summary: 'Compact multi-timeframe confluence HUD combining Trend, Structure, FVG/OB, Oscillator, and Bias score.',
      inputs: [
        { key: 'timeframes', label: 'Dashboard timeframes', type: 'multicheck', options: ['5m', '15m', '1h', '4h', '1d'], default: ['5m', '15m', '1h', '4h', '1d'] },
        { key: 'position', label: 'Corner position', type: 'select', options: [{ v: 'top-right', l: 'Top right' }, { v: 'bottom-right', l: 'Bottom right' }], default: 'top-right' },
        { key: 'compact', label: 'Compact mode', type: 'checkbox', default: false },
      ],
      style: [],
      alerts: [],
      docs: {
        formula: 'Aggregates EMA/Supertrend direction, latest BOS/CHoCH trend, active FVG bias, and oscillator regime across timeframes.',
        confirmation: 'Uses HTF confirmed bars only.',
        mitigation: 'Auto-collapses cleanly on narrow phone screens.',
        notes: 'Gives top-down bias alignment at a glance.',
      },
    },
    {
      id: 'proStoch',
      name: 'Stochastic (14, 1, 3)',
      family: 'Oscillators',
      group: 'Oscillators & Trend',
      proxyCaveat: false,
      summary: 'Classic momentum Stochastic oscillator (%K / %D) with shaded 20–80 zone, customizable smoothing & OB/OS cross signals.',
      inputs: [
        { key: 'kLen', section: 'STOCHASTIC', label: '%K length', type: 'number', min: 1, max: 100, step: 1, default: 14 },
        { key: 'kSmooth', section: 'STOCHASTIC', label: '%K smoothing', type: 'number', min: 1, max: 20, step: 1, default: 1 },
        { key: 'dLen', section: 'STOCHASTIC', label: '%D smoothing', type: 'number', min: 1, max: 20, step: 1, default: 3 },
        { key: 'obLevel', section: 'LEVELS & SIGNALS', label: 'Overbought level', type: 'number', min: 55, max: 95, step: 1, default: 80 },
        { key: 'osLevel', section: 'LEVELS & SIGNALS', label: 'Oversold level', type: 'number', min: 5, max: 45, step: 1, default: 20 },
        { key: 'showCrossSignals', section: 'LEVELS & SIGNALS', label: 'Highlight OB/OS crosses', type: 'checkbox', default: true },
      ],
      style: [
        { key: 'kColor', section: 'LINES', label: '%K line', type: 'color', token: 'bos', default: '#2962FF', widthKey: 'kWidth', styleKey: 'kLineStyle' },
        { key: 'kWidth', section: 'LINES', label: '%K width', type: 'linewidth', min: 1, max: 4, default: 2, hiddenInFlat: true },
        { key: 'kLineStyle', section: 'LINES', label: '%K style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'solid', hiddenInFlat: true },
        { key: 'dColor', section: 'LINES', label: '%D line', type: 'color', token: 'sweep', default: '#FF6D00', widthKey: 'dWidth', styleKey: 'dLineStyle' },
        { key: 'dWidth', section: 'LINES', label: '%D width', type: 'linewidth', min: 1, max: 4, default: 1.5, hiddenInFlat: true },
        { key: 'dLineStyle', section: 'LINES', label: '%D style', type: 'linestyle', options: LINE_STYLE_OPTIONS, default: 'solid', hiddenInFlat: true },
        { key: 'bandOpacity', section: 'BANDS', label: '20–80 band shading', type: 'slider', min: 0, max: 35, step: 1, unit: '%', default: 10 },
      ],
      alerts: [
        { key: 'stochBullCross', label: 'Alert on Oversold %K/%D Bull Cross', default: false },
        { key: 'stochBearCross', label: 'Alert on Overbought %K/%D Bear Cross', default: false },
      ],
      docs: {
        formula: 'Raw %K = 100 × (Close - LowestLow(kLen)) / (HighestHigh(kLen) - LowestLow(kLen)). %K = SMA(Raw %K, kSmooth). %D = SMA(%K, dLen).',
        confirmation: 'OB/OS crossover alerts fire strictly on closed bars to prevent intrabar flicker.',
        mitigation: 'Renders inside the synchronized sub-pane with shaded 20–80 background band.',
        notes: 'Default 14, 1, 3 matches classic fast-reacting TradingView Stochastic setup.',
      },
    },
  ];

  // Ensure every module input/style field carries a crisp TradingView-style section header.
  const SECTION_LABELS = {
    nsFvg: {
      inputs: { mtfTimeframes: 'TIMEFRAMES & FILTER', minGapAtr: 'TIMEFRAMES & FILTER', fillRule: 'MITIGATION', deleteFilled: 'MITIGATION', extendRight: 'MITIGATION', showMidline: 'DISPLAY', mergeOverlaps: 'DISPLAY', enableIfvg: 'INVERSION (iFVG)', ifvgDeleteFilled: 'INVERSION (iFVG)' },
      style: { showBull: 'VISIBILITY', showBear: 'VISIBILITY', showLabels: 'VISIBILITY', bullColor: 'COLORS & FILL', bearColor: 'COLORS & FILL', ifvgBullColor: 'INVERSION COLORS', ifvgBearColor: 'INVERSION COLORS', opacity: 'COLORS & FILL' },
    },
    nsScreener: {
      inputs: { timeframes: 'SCANNER', nearAtr: 'SCANNER', includeIfvg: 'SCANNER', alertOnEnter: 'ALERTS' },
      style: { compact: 'LAYOUT' },
    },
    nsStructure: {
      inputs: { swingLen: 'PIVOTS & CONFIRMATION', internalLen: 'PIVOTS & CONFIRMATION', breakRule: 'PIVOTS & CONFIRMATION', showTentative: 'PIVOTS & CONFIRMATION', showBos: 'STRUCTURE LABELS', showChoch: 'STRUCTURE LABELS', showMsb: 'STRUCTURE LABELS', showOb: 'ORDER BLOCKS (OB)', obFillRule: 'ORDER BLOCKS (OB)', obDeleteFilled: 'ORDER BLOCKS (OB)', obExtendRight: 'ORDER BLOCKS (OB)', showBb: 'BREAKER & MITIGATION BLOCKS', bbFillRule: 'BREAKER & MITIGATION BLOCKS', bbDeleteFilled: 'BREAKER & MITIGATION BLOCKS', showMb: 'BREAKER & MITIGATION BLOCKS', showLegFvg: 'LEG FVGs', legFvgFillRule: 'LEG FVGs' },
      style: { bosBullColor: 'STRUCTURE COLORS', bosBearColor: 'STRUCTURE COLORS', chochColor: 'STRUCTURE COLORS', obBullColor: 'BLOCK COLORS', obBearColor: 'BLOCK COLORS', bbColor: 'BLOCK COLORS', showInternalLines: 'DISPLAY' },
    },
    nsLiquidity: {
      inputs: { mtfTimeframes: 'POOLS', swingLen: 'POOLS', deleteSwept: 'POOLS', showEqhl: 'EQUAL HIGHS / LOWS', eqTolAtr: 'EQUAL HIGHS / LOWS', showSweeps: 'SWEEPS & KEY LEVELS', showPdhPdl: 'SWEEPS & KEY LEVELS', showPwhPwl: 'SWEEPS & KEY LEVELS', showPmhPml: 'SWEEPS & KEY LEVELS' },
      style: { bslColor: 'POOL COLORS', sslColor: 'POOL COLORS', sweepColor: 'POOL COLORS', showLabels: 'DISPLAY' },
    },
    smcPremDisc: {
      inputs: { swingLen: 'RANGE', showZones: 'ZONES', showEq: 'ZONES', showOte: 'OPTIMAL TRADE ENTRY (OTE)', oteLow: 'OPTIMAL TRADE ENTRY (OTE)', oteHigh: 'OPTIMAL TRADE ENTRY (OTE)', showSweetSpot: 'OPTIMAL TRADE ENTRY (OTE)' },
      style: { premiumColor: 'ZONE COLORS', discountColor: 'ZONE COLORS', oteColor: 'ZONE COLORS' },
    },
    smcSessions: {
      inputs: { showAsia: 'KILLZONES (UTC)', showLondon: 'KILLZONES (UTC)', showNyAm: 'KILLZONES (UTC)', showNyPm: 'KILLZONES (UTC)', showSessionHL: 'SESSION LEVELS', extendHL: 'SESSION LEVELS' },
      style: { opacity: 'DISPLAY', showLabels: 'DISPLAY' },
    },
    smcImbGaps: {
      inputs: { showVi: 'GAP TYPES', showNdog: 'GAP TYPES', showNwog: 'GAP TYPES', deleteFilled: 'LIFECYCLE', extendRight: 'LIFECYCLE' },
      style: { viColor: 'GAP COLORS', gapColor: 'GAP COLORS' },
    },
    smcDisplacement: {
      inputs: { bodyMult: 'DETECTION', minBodyRatio: 'DETECTION', requireFvg: 'CONFIRMATION' },
      style: { showMarkers: 'DISPLAY' },
    },
    proOscillators: {
      inputs: { showCrsi: 'CONNORS RSI (CRSI)', rsiLen: 'CONNORS RSI (CRSI)', streakLen: 'CONNORS RSI (CRSI)', rankLen: 'CONNORS RSI (CRSI)', showDpo: 'DPO (CAUSAL)', dpoLen: 'DPO (CAUSAL)', showMultiNorm: 'MULTI-OSCILLATOR', obLevel: 'LEVELS', osLevel: 'LEVELS' },
      style: { crsiColor: 'LINE COLORS', multiColor: 'LINE COLORS', dpoColor: 'LINE COLORS' },
    },
    proVolClimax: {
      inputs: { volMult: 'SPIKE THRESHOLDS', rangeMult: 'SPIKE THRESHOLDS', lookback: 'SPIKE THRESHOLDS' },
      style: { showLabels: 'DISPLAY' },
    },
    proOrderFlow: {
      inputs: { showCvd: 'DELTA (CVD)', showFootprint: 'FOOTPRINT PROXY', imbalanceRatio: 'FOOTPRINT PROXY', showAbsorption: 'FOOTPRINT PROXY', showVp: 'VOLUME PROFILE', vpRows: 'VOLUME PROFILE', valueAreaPct: 'VOLUME PROFILE', showPocVahVal: 'VOLUME PROFILE' },
      style: { pocColor: 'COLORS', vaColor: 'COLORS', cvdColor: 'COLORS' },
    },
    proTrendSuite: {
      inputs: { showSupertrend: 'SUPERTREND', stAtrLen: 'SUPERTREND', stMult: 'SUPERTREND', showSignals: 'SUPERTREND', showKama: 'ADAPTIVE MOVING AVERAGES', kamaLen: 'ADAPTIVE MOVING AVERAGES', showHma: 'ADAPTIVE MOVING AVERAGES', hmaLen: 'ADAPTIVE MOVING AVERAGES', showEmaRibbon: 'ADAPTIVE MOVING AVERAGES' },
      style: { bullColor: 'TREND COLORS', bearColor: 'TREND COLORS', kamaColor: 'MA COLORS', hmaColor: 'MA COLORS' },
    },
    proMtfDash: {
      inputs: { timeframes: 'TIMEFRAMES', position: 'LAYOUT', compact: 'LAYOUT' },
      style: {},
    },
  };
  MODULES.forEach(m => {
    const map = SECTION_LABELS[m.id];
    if (!map) return;
    (m.inputs || []).forEach(f => { if (!f.section && map.inputs[f.key]) f.section = map.inputs[f.key]; });
    (m.style || []).forEach(f => { if (!f.section && map.style[f.key]) f.section = map.style[f.key]; });
  });

  const MODULE_MAP = Object.fromEntries(MODULES.map(m => [m.id, m]));

  function buildModuleDefault(mod) {
    const inputs = {};
    (mod.inputs || []).forEach(inp => {
      inputs[inp.key] = Array.isArray(inp.default) ? inp.default.slice() : inp.default;
    });
    const style = {};
    (mod.style || []).forEach(st => {
      style[st.key] = st.default;
    });
    const alerts = {};
    (mod.alerts || []).forEach(al => {
      alerts[al.key] = !!al.default;
    });
    const visibility = {};
    ALL_TFS.forEach(tf => { visibility[tf] = true; });
    return { enabled: false, hidden: false, inputs, style, visibility, alerts };
  }

  function defaultState() {
    const modules = {};
    MODULES.forEach(m => { modules[m.id] = buildModuleDefault(m); });
    return { version: 1, masterVisible: false, activePreset: 'clean', maxZones: 50, modules };
  }

  const PRESETS = {
    ema_cross_20_50: {
      id: 'ema_cross_20_50',
      name: 'EMA 20/50 Cross',
      desc: 'Clean EMA 20 & 50 close crossover with dynamic ribbon cloud & confirmed cross signals.',
      masterVisible: true,
      maxZones: 50,
      enable: ['emaCross'],
      overrides: {
        emaCross: {
          inputs: { fastLen: 20, slowLen: 50, fastSource: 'close', slowSource: 'close', fastOffset: 0, slowOffset: 0, showCloud: true, showCrossMarkers: true },
        },
      },
    },
    order_blocks_pro: {
      id: 'order_blocks_pro',
      name: 'Order Blocks Pro',
      desc: 'Institutional MTF Order Blocks + Volumetric meters + Breaker Blocks paired with EMA 20/50 Close Cross.',
      masterVisible: true,
      maxZones: 40,
      enable: ['emaCross', 'proOrderBlocks'],
      overrides: {
        emaCross: { inputs: { fastLen: 20, slowLen: 50, fastSource: 'close', slowSource: 'close', showCloud: true, showCrossMarkers: true } },
        proOrderBlocks: { inputs: { mtfTimeframes: ['cur', '1h', '4h'], showVolMeter: true, showMidline: true, showBreakers: true } },
      },
    },
    gold_rush_pro: {
      id: 'gold_rush_pro',
      name: 'Gold Rush Pro',
      desc: 'EMA 20/50 Close Cross, Institutional Order Blocks, Nephew_Sam_ FVG/iFVG & Structure, Liquidity Pools & Stoch (14,1,3).',
      masterVisible: true,
      maxZones: 35,
      enable: ['emaCross', 'proOrderBlocks', 'nsFvg', 'nsStructure', 'nsLiquidity', 'proStoch'],
      overrides: {
        emaCross: { inputs: { fastLen: 20, slowLen: 50, fastSource: 'close', slowSource: 'close', showCloud: true, showCrossMarkers: true } },
        proOrderBlocks: { inputs: { mtfTimeframes: ['cur', '1h', '4h'], showVolMeter: true, showMidline: true, showBreakers: true } },
        nsFvg: { inputs: { mtfTimeframes: ['cur', '15m', '1h', '4h', '1d'], enableIfvg: true, minGapAtr: 0.25 }, style: { opacity: 12 } },
        nsStructure: { inputs: { swingLen: 5, internalLen: 3, showOb: true, showBb: true, showLegFvg: true } },
        nsLiquidity: { inputs: { showPdhPdl: true, showPwhPwl: true, showSweeps: true } },
        proStoch: { inputs: { kLen: 14, kSmooth: 1, dLen: 3, obLevel: 80, osLevel: 20 } },
      },
    },
    ict_scalper: {
      id: 'ict_scalper',
      name: 'ICT Scalper',
      desc: 'FVG/iFVG, BOS/CHoCH/OB/BB, Liquidity Sweeps, OTE, Killzones, Displacement & MTF HUD.',
      masterVisible: true,
      maxZones: 22,
      enable: ['nsFvg', 'nsStructure', 'nsLiquidity', 'smcPremDisc', 'smcSessions', 'smcDisplacement', 'proMtfDash'],
      overrides: {
        nsFvg: {
          inputs: { mtfTimeframes: ['cur', '1h', '4h'], enableIfvg: true, minGapAtr: 0.35 },
          style: { opacity: 10 },
        },
        nsStructure: { inputs: { swingLen: 5, internalLen: 3, showOb: true, showBb: true, showLegFvg: true } },
        nsLiquidity: { inputs: { showEqhl: true, showSweeps: true, showPdhPdl: true, showPwhPwl: false } },
        smcPremDisc: { inputs: { showZones: false, showEq: true, showOte: true, showSweetSpot: true } },
      },
    },
    swing_smc: {
      id: 'swing_smc',
      name: 'Swing SMC',
      desc: 'Higher-TF structure, 1H/4H/1D FVGs, PDH/PWH/PMH pools, OTE, Supertrend & MTF HUD.',
      masterVisible: true,
      maxZones: 40,
      enable: ['nsFvg', 'nsStructure', 'nsLiquidity', 'smcPremDisc', 'proTrendSuite', 'proMtfDash'],
      overrides: {
        nsFvg: { inputs: { mtfTimeframes: ['1h', '4h', '1d'], enableIfvg: true, minGapAtr: 0.3 } },
        nsStructure: { inputs: { swingLen: 7, internalLen: 4, showInternalLines: false } },
        nsLiquidity: { inputs: { showPdhPdl: true, showPwhPwl: true, showPmhPml: true } },
      },
    },
    order_flow_pro: {
      id: 'order_flow_pro',
      name: 'Order Flow Pro',
      desc: 'CVD sub-pane, Footprint proxy imbalances, Volume Profile (POC/VAH/VAL), Climax & Oscillators.',
      masterVisible: true,
      maxZones: 45,
      enable: ['proOrderFlow', 'proVolClimax', 'proOscillators', 'proTrendSuite'],
      overrides: {
        proOrderFlow: { inputs: { showCvd: true, showFootprint: true, showAbsorption: true, showVp: true } },
        proOscillators: { inputs: { showCrsi: true, showMultiNorm: true, showDpo: false } },
      },
    },
    clean: {
      id: 'clean',
      name: 'Clean',
      desc: 'Hides all Pro Indicator overlays for a minimal chart.',
      masterVisible: false,
      maxZones: 50,
      enable: [],
      overrides: {},
    },
  };

  function mergeState(saved) {
    const base = defaultState();
    if (!saved || typeof saved !== 'object') return base;
    if (typeof saved.masterVisible === 'boolean') base.masterVisible = saved.masterVisible;
    if (typeof saved.activePreset === 'string') base.activePreset = saved.activePreset;
    if (Number.isFinite(Number(saved.maxZones))) {
      base.maxZones = Math.max(10, Math.min(150, Math.round(Number(saved.maxZones))));
    }
    if (saved.modules && typeof saved.modules === 'object') {
      MODULES.forEach(m => {
        const sm = saved.modules[m.id];
        if (!sm || typeof sm !== 'object') return;
        const bm = base.modules[m.id];
        if (typeof sm.enabled === 'boolean') bm.enabled = sm.enabled;
        if (typeof sm.hidden === 'boolean') bm.hidden = sm.hidden;
        if (sm.inputs && typeof sm.inputs === 'object') {
          Object.keys(bm.inputs).forEach(k => {
            if (k in sm.inputs) bm.inputs[k] = Array.isArray(sm.inputs[k]) ? sm.inputs[k].slice() : sm.inputs[k];
          });
        }
        if (sm.style && typeof sm.style === 'object') {
          Object.keys(bm.style).forEach(k => {
            if (k in sm.style) bm.style[k] = sm.style[k];
          });
        }
        if (sm.visibility && typeof sm.visibility === 'object') {
          ALL_TFS.forEach(tf => {
            if (typeof sm.visibility[tf] === 'boolean') bm.visibility[tf] = sm.visibility[tf];
          });
        }
        if (sm.alerts && typeof sm.alerts === 'object') {
          Object.keys(bm.alerts).forEach(k => {
            if (typeof sm.alerts[k] === 'boolean') bm.alerts[k] = sm.alerts[k];
          });
        }
      });
    }
    return base;
  }

  function applyPreset(presetId, currentState) {
    const preset = PRESETS[presetId] || PRESETS.clean;
    const next = currentState ? mergeState(currentState) : defaultState();
    next.activePreset = preset.id;
    next.masterVisible = !!preset.masterVisible;
    next.maxZones = preset.maxZones || 50;
    const onSet = new Set(preset.enable || []);
    MODULES.forEach(m => {
      next.modules[m.id].enabled = onSet.has(m.id);
      if (onSet.has(m.id)) next.modules[m.id].hidden = false;
      const ov = preset.overrides && preset.overrides[m.id];
      if (ov && ov.inputs) Object.assign(next.modules[m.id].inputs, ov.inputs);
      if (ov && ov.style) Object.assign(next.modules[m.id].style, ov.style);
    });
    return next;
  }

  function isInputEnabled(modId, def, modState) {
    if (!def || !def.dependsOn) return true;
    const st = modState || (MODULE_MAP[modId] ? buildModuleDefault(MODULE_MAP[modId]) : null);
    if (!st) return true;
    const dep = def.dependsOn;
    const section = st[dep.section || 'inputs'] || {};
    return section[dep.key] === dep.equals;
  }

  return {
    STORAGE_KEY,
    DEFAULTS_KEY,
    GROUPS,
    ALL_TFS,
    COLOR_PALETTE,
    SOURCE_OPTIONS,
    LINE_STYLE_OPTIONS,
    MODULES,
    MODULE_MAP,
    PRESETS,
    buildModuleDefault,
    defaultState,
    mergeState,
    applyPreset,
    isInputEnabled,
  };
});
