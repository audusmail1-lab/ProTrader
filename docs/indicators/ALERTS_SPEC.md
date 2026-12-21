# ProTrader Indicator Alerts Specification (`ALERTS_SPEC.md`)

All indicator alerts flow through ProTrader's shared `window.ALERT_ENGINE` (foreground Web Audio custom tone + banner + OS/Service Worker notification + DND / Quiet Hours respect).

## Deduplication Key
Every alert is deduplicated by:
```text
pro:<moduleId>:<eventType>:<symbol>:<tf>:<confirmedBarTime>
```
This prevents repeat rings on forming-bar ticks, chart redraws, or theme switches.

## Supported Alert Event Types
| Event Type | Module | Trigger Condition (Confirmed Bar Only) | Default Category |
| :--- | :--- | :--- | :--- |
| `fvg_enter` | `nsFvg` | Current price enters an active unmitigated Bull/Bear FVG | `price` |
| `ifvg_flip` | `nsFvg` | Bar closes through an FVG and flips it into an iFVG | `price` |
| `bos_confirmed` | `nsStructure` | Confirmed Break of Structure | `price` |
| `choch_confirmed` | `nsStructure` | Confirmed Change of Character | `price` |
| `ob_mitigated` | `nsStructure` | Price mitigates an active Order Block | `price` |
| `liquidity_sweep` | `nsLiquidity` | Wick sweeps BSL/SSL/EQH/EQL pool and closes back inside | `price` |
| `climax_exhaustion` | `proVolClimax` | Buying or Selling Climax bar closes | `price` |
| `supertrend_flip` | `proTrendSuite` | Supertrend direction flips Bull↔Bear on close | `price` |
| `screener_mtf_entry` | `nsScreener` | Watchlist symbol enters an active MTF FVG/iFVG zone | `price` |

## Payload Contract
```json
{
  "category": "price",
  "tag": "pro:nsFvg:ifvg_flip:frxEURUSD:15m:1797886800",
  "title": "EUR/USD (15M) · Bearish iFVG Flip",
  "body": "Closed below 1.08420 — flipped to resistance.",
  "sym": "frxEURUSD",
  "url": "/app?sym=frxEURUSD"
}
```
