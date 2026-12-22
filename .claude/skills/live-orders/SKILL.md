---
name: live-orders
description: Rules for any change that can place, modify or close a real or demo broker order - the LIVE client, Broker adapter, mt5_bridge.py, the MT5 EA, sentinel_live.py, drift.py, or a new broker such as cTrader. Read before editing any of them.
---

# Changing anything that can reach a broker

## How the real-order route works today (verified in code)

`protrader_mobile.html` (LIVE) → `/api/bridge/cmd` → relay queue (`mt5_bridge.py`)
→ the PROTraderBridge EA in the owner's MT5, which polls about once a second.

## Rules that must survive every change

1. **The EA is the risk authority.** It refuses real accounts unless
   `AllowRealAccount` is true. It requires a stop and caps risk at 1% per trade,
   2% open, 3% daily loss, 3 losing trades a day, plus position and margin caps.
   A route with no EA (a broker API) must re-implement every one of these on the
   server, with tests, *before* it can send an order.
2. **Never retry an order.** A command is handed over once; a lost answer is
   reported as unconfirmed. Retrying can open a duplicate position with real money.
3. **Nothing queues for later.** Commands die after `CMD_TTL_S`; nothing is queued
   unless the EA checked in within `EA_ONLINE_S`.
4. **Routing starts off on every reload.** The owner switches it on by hand. Never
   persist it.
5. **Owner only.** `mt5Allowed()` is a client-side check; any new order endpoint
   needs a server-side owner check.
6. **A position is never open without a stop at the broker.** Prefer sending the
   stop with the order over setting it after the fill.
7. **Send only what changed.** When a user edits one level, write that field only
   and sync it at once: a stale copy of the other level once closed a trade at an
   old target (see `.claude/lessons/`).
8. **Demo first, always.** Sentinel Live and Drift run on demo only and refuse
   real accounts. A new route is proven on a demo account before real money.
9. Never place an order yourself, on any account, while working on this code.

## Tests to keep green

`tests/test_mt5_tracking.py`, `tests/test_sentinel_live.py`, `tests/test_drift.py`,
`tests/test_position_updates_browser.py`, `tests/test_order_levels_browser.py`,
`tests/test_cancel_order_race_browser.py`. Add a test for each new failure mode:
a lost answer, a reconnect, a deploy restart in the middle of a trade.

## cTrader: each user's own account (`ctrader_trade.py`, `CTRADER_USER_TRADING.md`)

No EA here, so the server is the risk authority (rule 1): it sizes every order
from its stop (1% per trade, 2% open, 3% daily, three losses), refuses positions
without stops, and re-checks trading permission and the demo flag before every
send, close, amend or cancel. A check is single-use for 60 s; a lost answer is
looked up by the order's `pt…` label, never resent. Live accounts are refused for
everyone except the owner named in `CTRADER_TRADE_LIVE_OWNER` with the instructor
role (checked server-side on every call). For that account: never auto-chosen or
remembered across reloads, a warning on choosing, REAL MONEY on the review, and
`confirmReal: true` required by the server; live orders go only to the live host.
Other users' live accounts stay locked until Spotware's on-behalf-of-others app is approved.
Tests to keep green: `tests/test_ctrader_trade.py`, `tests/test_ctrader_trade_browser.py`.
The one exception to rule 6 is Quick Direct (`/quick`): the owner chose no stop, no risk cap and nothing
that can hold an order. Never add a check in front of it; add protection after the fill, as `safetyPct` does.
The trader's own limits (`TRADING_DAY.md`) apply to `/review` and `/send` only.
Also keep green: `tests/test_trading_day.py`, `tests/test_trading_day_browser.py`.
