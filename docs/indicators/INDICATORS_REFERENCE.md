# ProTrader Indicator Reference & Accuracy Rules (`INDICATORS_REFERENCE.md`)

All definitions below match `static/pro-indicators-engine.js` line-for-line. Small variations vs. third-party TradingView scripts are expected because SMC authors differ on pivot lengths and fill rules.

---

## A. Nephew_Sam_ Module Family (Clean-Room Implementation)

### 1. FVG / iFVG (`nsFvg`)
- **3-Candle Bullish FVG**: `candle[i].low > candle[i-2].high` with gap height `>= minGapAtr * ATR(14)` (confirmed only after bar `i` closes; `confirmedIdx = i`).
- **3-Candle Bearish FVG**: `candle[i].high < candle[i-2].low` with gap height `>= minGapAtr * ATR(14)`.
- **Fill / Mitigation Rule**:
  - `close`: mitigated when a subsequent bar closes through the far edge (`close <= bottom` for bull, `close >= top` for bear).
  - `wick`: mitigated when `low <= bottom` (bull) or `high >= top` (bear).
- **iFVG Polarity Inversion**: When `enableIfvg` is enabled and price *closes* completely through a filled FVG, the zone flips polarity:
  - Broken bullish FVG → **Bearish iFVG** (resistance).
  - Broken bearish FVG → **Bullish iFVG** (support).
- **MTF & Object Budget**: Pulls configured higher timeframes (strictly gated by `confirmedTime <= currentBar.time`) and caps active zones at `maxZones`.

### 2. FVG Screener (`nsScreener`)
- Evaluates every symbol × timeframe in the watchlist for current price inside an active FVG/iFVG (`IN ZONE`) or within `nearAtr * ATR` (`APPROACHING`).
- Fires `screener_mtf_entry` alert when price freshly enters a zone.

### 3. Market Structure BOS / CHoCH / MSB + Retroactive FVG / OB / BB (`nsStructure`)
- **Pivots**: Standard TradingView tie-break (`k < i ? high > h : high >= h` for pivot highs; mirror for pivot lows). A pivot at index `i` is only confirmed at `confirmedIdx = i + len` (never repaints!).
- **Swing & Internal Structure**: Uses `swingLen` (default `5`) for swing structure and `internalLen` (default `3`) for internal structure.
- **Break Confirmation**: `close` (default: candle close beyond prior pivot) or `wick` (high/low piercing prior pivot). Optional `tentative` label marks an unclosed forming-bar break distinctly with a dashed stroke.
  - **BOS**: Break in the direction of the prevailing trend.
  - **CHoCH**: First break against the prevailing trend (potential reversal).
  - **MSB**: Confirmed structural break exceeding the opposing pivot after a CHoCH / liquidity grab.
- **Retroactive Leg Extraction**: Immediately upon confirming a BOS/CHoCH, the engine scans `[prevPivotIdx .. breakIdx]` to extract:
  - **Order Block (OB)**: Last opposite-colored candle before the displacement leg.
  - **Breaker Block (BB)**: Previously broken OB that flipped polarity when closed through.
  - **Mitigation Block (MB)**: Failed swing OB without taking prior liquidity.
  - **Leg FVGs**: All qualifying FVGs created within the impulse leg.
- Each element has independent `show`, `bullColor`, `bearColor`, `extendRight`, `deleteFilled`, and `fillRule` (`close | wick`) settings.

### 4. Liquidity Pools (`nsLiquidity`)
- Plots MTF swing highs (Buy-Side Liquidity, **BSL**) and swing lows (Sell-Side Liquidity, **SSL**).
- **Equal Highs / Lows (EQH / EQL)**: Clusters adjacent swings within `eqTolAtr * ATR`.
- **Sweeps / Grabs**: Flagged when a closed bar wicks past a pool and closes back inside (`high > level && close < level` for BSL sweep; mirror for SSL).
- **Reference Levels**: Computes **PDH/PDL** (previous day), **PWH/PWL** (previous week), and **PMH/PML** (previous month) causally from prior completed calendar periods.

---

## B. Smart Money Concepts Core Suite

### 5. Premium / Discount / Equilibrium / OTE (`smcPremDisc`)
- Dealing range `[swingLow, swingHigh]` from latest confirmed swing pivots.
- `equilibrium = (swingHigh + swingLow) / 2` (50%).
- **OTE**: `62%–79%` retracement zone with `70.5%` optimal sweet spot.

### 6. Sessions & Killzones (`smcSessions`)
- UTC windows: **Asia** (`00:00–07:00`), **London KZ** (`07:00–10:00`), **NY AM KZ** (`12:00–15:00`), **NY PM KZ** (`18:00–20:00`), tracking each session's High and Low.

### 7. Volume Imbalance & Opening Gaps (`smcImbGaps`)
- **Volume Imbalance (VI)**: Non-overlapping consecutive candle bodies with overlapping wicks.
- **NDOG / NWOG**: New Day Opening Gap (`gap >= minGap` across UTC midnight rollover) and New Week Opening Gap (across weekend reopen).

### 8. Displacement Candles (`smcDisplacement`)
- Flagged when `body >= bodyMult * avgBody(14)`, `body / range >= minBodyRatio`, and (optionally) a 3-candle FVG forms.

---

## C. Premium Oscillators, Volume, Order Flow & Trend

### 9. Oscillators (`proOscillators`)
- **Connors RSI (CRSI)**: `(RSI(close, rsiLen) + RSI(streak, streakLen) + PercentRank(ROC(1), rankLen)) / 3`.
- **Detrended Price Oscillator (DPO, causal non-repainting)**: `close[i] - SMA(close, len)[i]` shifted causally by `floor(len/2) + 1` bars back (zero future peek).
- **Normalized Multi-Oscillator**: Composite 0–100 average of `RSI(14)`, `Stoch%K(14,3)`, normalized `CCI(20)`, and normalized `Williams%R(14)`.

### 10. Volume Climax & Exhaustion (`proVolClimax`)
- Default triggers: `vol >= 2.5 * SMA(vol, 20)` AND `range >= 2.0 * ATR(14)` while pressing into a 20-bar high (**Buying Climax**) or 20-bar low (**Selling Climax**).
- Automatically falls back to range-based activity proxy (`isProxy: true`) when feed volume is zero.

### 11. Order Flow (`proOrderFlow`) — Proxy Caveat
- **CVD**: Cumulative buy-volume minus sell-volume delta.
- **Footprint Proxy**: Per-bar estimated buy/sell split (`close-location` weighted ratio), flagging **Imbalance** (`ratio >= 3.0x`) and **Absorption** (high volume/activity with narrow net body).
- **Volume Profile**: Horizontal distribution across `vpRows` bins spanning visible history; extracts **POC** (Point of Control), **VAH**, and **VAL** (`valueAreaPct`, default `70%`).
- **Important Caveat**: Without a native tick/L2 order-book feed, all order-flow values are clearly labeled **`OHLCV Proxy`** in the Studio and sub-pane.

### 12. Trend & Signal Suite (`proTrendSuite`)
- **Supertrend**: ATR trailing stop band (`atrLen: 10`, `mult: 3.0`) with discrete Buy/Sell flip markers.
- **KAMA**: Kaufman Adaptive Moving Average (`erLen: 10`, `fast: 2`, `slow: 30`).
- **HMA**: Hull Moving Average (`WMA(2*WMA(n/2) - WMA(n), sqrt(n))`).

### 13. MTF Confluence Dashboard (`proMtfDash`)
- Compact table aggregating Trend (EMA/Supertrend), Structure (latest BOS/CHoCH), Active FVG/OB proximity, Oscillator state, and composite Bias Score across `5m, 15m, 1h, 4h, 1d`.

---

## Legal & Clean-Room Sourcing Notice
Nephew_Sam_'s FVG and Structure scripts on TradingView are protected/invite-only. ProTrader's implementations were written from scratch using public market-structure terminology and standard published formulas. No external Pine Script code was copied or adapted.
