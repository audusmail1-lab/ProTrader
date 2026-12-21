# ProTrader Indicator Schema Specification (`SCHEMA_SPEC.md`)

Every module in `static/pro-indicators-schema.js` is defined by a declarative object consumed by both the calculation engine and the auto-generated Studio UI.

## Top-Level State Shape (`localStorage['protrader.proIndicators.v1']`)
```json
{
  "version": 1,
  "masterVisible": false,
  "activePreset": "clean",
  "maxZones": 50,
  "modules": {
    "<moduleId>": {
      "enabled": false,
      "inputs": { "<key>": "<value>" },
      "style": { "<key>": "<tokenOrBoolOrHex>" },
      "visibility": { "1m": true, "5m": true, "15m": true, "1h": true, "4h": true, "1d": true, "1w": true },
      "alerts": { "<alertKey>": true }
    }
  }
}
```

## Module Schema Descriptor
| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Stable module identifier (e.g. `nsFvg`, `nsStructure`, `proOrderFlow`). |
| `name` | `string` | Display title in the Studio rail and docs header. |
| `family` | `string` | Logical suite (`Nephew_Sam_`, `SMC`, `Oscillators`, `Volume`, `Order Flow`, `Trend`, `Dashboard`). |
| `group` | `string` | Sidebar group (`Structure`, `Zones`, `Liquidity`, `Sessions`, `Oscillators & Trend`, `Order Flow`, `Dashboard`). |
| `summary` | `string` | One-line explanation rendered in the Studio header and Docs tab. |
| `proxyCaveat` | `boolean` | When `true`, Studio and sub-pane display an amber OHLCV proxy disclaimer when tick/L2 volume is unavailable. |
| `inputs` | `InputDef[]` | Drives the **Inputs** tab. |
| `style` | `StyleDef[]` | Drives the **Style** tab (per-plot checkboxes & theme-token color overrides). |
| `alerts` | `AlertDef[]` | Drives alert toggles wired into `window.ALERT_ENGINE`. |
| `docs` | `object` | `{ formula, confirmation, mitigation, notes }` rendered directly inside the **Docs** tab. |

## Conditional Field Gating (`dependsOn`)
Any `InputDef` or `StyleDef` may include:
```json
{ "dependsOn": { "section": "inputs", "key": "enableIfvg", "equals": true } }
```
When `PRO_IND_SCHEMA.isInputEnabled(modId, def, modState)` returns `false`, the Studio dims the control (`.pro-field.is-disabled`) and disables the underlying HTML input so inactive sub-options cannot confuse the user.

## Built-In Templates (`PRESETS`)
- **`ict_scalper`** ("ICT Scalper"): Enables `nsFvg` (with iFVG), `nsStructure`, `nsLiquidity` (sweeps + EQH/EQL + PDH/PDL), `smcPremDisc`, `smcSessions`, `smcDisplacement`, and `proMtfDash`.
- **`swing_smc`** ("Swing SMC"): Higher-TF bias focus with `nsFvg` (`1h/4h/1d`), `nsStructure` (`swingLen: 7`), `nsLiquidity` (PDH/PWH/PMH), `smcPremDisc`, `proTrendSuite`, and `proMtfDash`.
- **`order_flow_pro`** ("Order Flow Pro"): Enables `proOrderFlow` (CVD + Footprint Proxy + Volume Profile), `proVolClimax`, `proOscillators`, and `proTrendSuite`.
- **`clean`** ("Clean"): Disables all overlays (`masterVisible: false`) for a distraction-free chart.
