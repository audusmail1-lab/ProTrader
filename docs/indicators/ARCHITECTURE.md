# ProTrader Professional Indicator Suite — Architecture (`v126-pro-indicators`)

## 1. Design Principles
- **Strict Non-Repainting**: Every confirmed pivot, BOS/CHoCH/MSB break, Order Block, Breaker Block, Mitigation Block, FVG/iFVG, and Liquidity Sweep is stamped with its `confirmedIdx` and `confirmedTime`. No confirmed object may render or trigger an alert before its confirmation bar has closed.
- **Pure Calculation Separation**: All math lives in [`static/pro-indicators-engine.js`](../../static/pro-indicators-engine.js) with zero DOM, canvas, or network dependencies. The same module runs identically inside the browser and Node.js golden-file unit tests.
- **Schema-Driven UX**: Every module's `Inputs`, `Style`, `Visibility`, `Alerts`, conditional `dependsOn` dimming, and template defaults are generated declaratively from [`static/pro-indicators-schema.js`](../../static/pro-indicators-schema.js).
- **4K Sharp Rendering & Theme Parity**: On-chart zones, lines, labels, liquidity pools, sessions, volume profile, and signals render via a Lightweight Charts v5 custom series primitive using `useBitmapCoordinateSpace` and whole-pixel snapping (`Math.round(x * hpr)`). Default colors resolve dynamically from `window.CHART_THEME.get()` across **Dark**, **Light**, and **Forest** themes with live redraw on `protrader:theme`.
- **Object-Limit Discipline**: TradingView defaults to displaying the latest 50 boxes/lines/labels. Every zone-producing module honors a global `maxZones` budget (default `50`, configurable `10–150`), pruning oldest filled/invalidated objects first.
- **Order Flow Data Transparency**: When true tick or L2 order-book volume is unavailable (e.g., Deriv synthetic indices or zero-volume FX bars), Order Flow, Footprint, CVD, and Volume Climax automatically compute an OHLCV range/body-direction proxy and flag `isProxy: true` with a visible amber **OHLCV Proxy** caveat in the UI.

## 2. Pipeline & Module Map

```text
OHLCV candles (S.candles + cached HTF FEEDX candles or causal resampler)
       │
       ▼
PRO_IND_SCHEMA (static/pro-indicators-schema.js)
  - 13 modular schemas + groups + dependsOn + templates + masterVisible
       │
       ▼
PRO_IND_ENGINE (static/pro-indicators-engine.js)
  - Pure, deterministic, non-repainting calculations
  - Returns structured geometry, oscillator series, screener rows, alerts & meta
       │
       ▼
PRO_INDICATORS (static/pro-indicators-ui.js + static/pro-indicators-v1.css)
  - 4K Bitmap Primitive attached to CH.candle (main pane overlays)
  - Synchronized Sub-Pane canvas (#proIndSubPane) for CRSI / DPO / Multi-Osc / CVD
  - Compact MTF Confluence HUD (#proMtfHud)
  - Pro Indicators Studio modal (#proIndModal) — Inputs / Style / Visibility / Docs
  - Multi-Timeframe FVG Screener modal (#proScreenerModal)
  - Alert dispatch → window.ALERT_ENGINE.fire(...) (deduplicated per bar)
```

## 3. Multi-Timeframe Alignment (No Look-Ahead)
- Higher-timeframe candles fetched via `FEEDX.request` are cached per `symbol:tf` with a 60s TTL.
- When offline or on synthetic fixtures, `PRO_IND_ENGINE.resampleCandles(candles, targetTfSec)` builds HTF bars directly from the chart series.
- Every HTF bar carries `confirmedTime = bar.time + targetTfSec`. An HTF FVG or liquidity pool formed at bar `t` is only visible on lower-TF bars whose timestamp `>= confirmedTime` (preventing HTF repainting/look-ahead).

## 4. Clean-Room Legal & Sourcing Statement
All 13 modules are original clean-room implementations built strictly from public conceptual descriptions and standard quantitative formulas. No invite-only, protected, or proprietary TradingView Pine Script code (including Nephew_Sam_'s protected scripts) was copied or decompiled.
