# Users trade their own cTrader accounts from PROTrader

PROTrader is the workspace. Users read the chart, build the trade, check it and
send it, then watch and manage it. The user's own broker, through cTrader, keeps
the money, fills the orders and owns the positions. PROTrader holds no client
money and processes no payments. Deposits and withdrawals happen at the broker.

The app still needs its server (the Render service). cTrader requires the app's
secret key on every Open API connection, and that key must never reach a browser.

Code: `ctrader_trade.py` (server), `static/ctrader-trade.js` (workspace), hooks
in `protrader_mobile.html` marked `CTR`. Tests: `tests/test_ctrader_trade.py`
(15 cases) and `tests/test_ctrader_trade_browser.py` (phone flow). Both run
against `tests/ctrader_fake_broker.py`, a simulated Open API server that uses
the real protobuf framing.

## What a user does

1. **Trading account → Connect cTrader.** The user signs in to cTrader and allows
   **trading** permission. View-only permission is refused. Only demo accounts
   are listed: live accounts are filtered out.
2. **Choose the account** if there is more than one. The header chip shows
   "cTrader demo".
3. **Build the trade on the ticket.** Market, Limit or Stop. A stop loss is
   required; a take profit is optional. The risk % defaults to the ticket's
   own, at most 1%.
4. **Tap the order button.** The server reads the account from cTrader:
   balance, equity, open positions and orders, today's closed trades, the
   market's rules and the live price. It then sizes the order. The check
   shows the size, cTrader's price, the stop and target, the loss at the stop
   (amount and % of equity) and open risk after the trade.
5. **Tap Send to cTrader** within a minute. cTrader fills the order on the
   user's account, and the result comes straight back.
6. **Manage it.** Positions and orders lists, chart lines and the journal all
   show cTrader's own data. From there the user can close a position, move
   its stop or target, or cancel an order. Each action is confirmed with a
   tap and runs on cTrader.

## Rules the server enforces (every user, every order)

- **A stop on every order.** Size = (1% of equity × 0.95) ÷ (stop distance ×
  value per unit, converted to the account currency). The 5% margin covers
  fees and stop slippage.
- **Open risk at most 2% of equity.** This covers every open stop and every
  working order's stop.
- **Positions without a stop.** If any position has no stop, new orders are
  refused until it gets one. Adding a stop to such a position is always
  allowed.
- **Daily stops (UTC).** New orders stop for the day after a 3% loss from
  start-of-day equity, or after three losing trades.
- **Widening a stop** must keep that trade at most 1% of equity and open risk
  at most 2%.
- **Market orders.** They are sent as MARKET_RANGE, immediate-or-cancel. The
  stop and target are relative distances, applied from cTrader's fill. The
  fill may slip by at most a tenth of the stop distance.
- **A check is used once and expires after 60 s.** A send is never repeated.
  If cTrader's answer is lost, the order shows "checking". It is then found
  in cTrader's records by its label (`pt` + 24 hex characters, also used as
  `clientOrderId`) and never sent again.
- **Before every send, close, amend or cancel,** the server checks three
  things again: the permission still allows trading, the account is in it,
  and that account is demo.
- **Isolation.** Each user sees and touches only their own linked account.
  Permission tokens are Fernet-encrypted in `/var/data/ctrader-trade/trade.sqlite`.
  The callback needs the same signed-in browser session that started the
  connection.

## Switching it on (Joel's steps; keys go only into Render, never into chat)

1. **Spotware portal** (openapi.ctrader.com → Applications):
   - Check the app shows as approved.
   - Add this redirect URI exactly:
     `https://app.protraderacademy.company/api/brokers/ctrader/trade/oauth/callback`
2. **Render → protrader → Environment.** Add:
   - `CTRADER_TRADE_CLIENT_ID` and `CTRADER_TRADE_CLIENT_SECRET`, from the app.
   - `CTRADER_TRADE_TOKEN_KEY`, a new key. Make one on the Mac with
     `openssl rand -base64 32 | tr '+/' '-_'` and paste it straight into
     Render.
   - `CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED=1`, once Render's logs are
     checked: they must not show the callback's query strings.
   - `CTRADER_TRADE=1`, added last. This switches the feature on.
3. **After Render redeploys,** connect your own demo account, then trade and
   close one small position. Have a second person do the same with their own
   cTrader ID. Each should see only their own account.

If a setting is missing or wrong, the server refuses to start with that
feature. Render then keeps the previous deploy running.

## Not yet (deliberately)

- **Real-money (live) accounts.** `CTRADER_TRADE_ENV=live` is refused in code.
  Unlocking it is a reviewed code change, and it needs three things first:
  - Spotware's approval of the live application.
  - The two-person demo proof above.
  - Joel's decision. Students' Academy rules may differ.
- **One cTrader connection per operation.** That is fine for tens of active
  users. Past about 50 people watching at once, move to one persistent
  connection with many authorised accounts.
- **Markets matched by name.** The chart's market is matched to the user's
  cTrader symbol by name: forex and crypto exactly, indices through an alias
  table, synthetics by label. A market with no single exact match is refused
  ("not available on your cTrader account").
- **Prices.** The chart keeps Deriv's prices. The check shows cTrader's price,
  and a market order is refused when the two differ by more than half the
  stop distance.
