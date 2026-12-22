# Users trade their own cTrader accounts from PROTrader

PROTrader is the workspace. Users read the chart, build the trade, check it and
send it, then watch and manage it. The user's own broker, through cTrader, keeps
the money, fills the orders and owns the positions. PROTrader holds no client
money and processes no payments. Deposits and withdrawals happen at the broker.

The app still needs its server (the Render service). cTrader requires the app's
secret key on every Open API connection, and that key must never reach a browser.

Code: `ctrader_trade.py` (server), `static/ctrader-trade.js` (workspace), hooks
in `protrader_mobile.html` marked `CTR`. Tests: `tests/test_ctrader_trade.py`
(18 cases) and `tests/test_ctrader_trade_browser.py` (phone flow, including the
owner's real-money flow). Both run
against `tests/ctrader_fake_broker.py`, a simulated Open API server that uses
the real protobuf framing.

## What a user does

1. **Trading account → Connect cTrader.** The user signs in to cTrader and allows
   **trading** permission. View-only permission is refused. Only demo accounts
   are listed: live accounts are filtered out (the owner exception is below).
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
  and cTrader still reports it as demo (or, for the owner's live account,
  as live). A demo order can only go to the demo host and a live order only
  to the live host.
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

## The owner's own real-money account

Joel can trade his own live cTrader account. Nobody else can, and there is no
all-users live mode (`CTRADER_TRADE_ENV=live` is refused in code).

- **Switch:** `CTRADER_TRADE_LIVE_OWNER` in Render, set to Joel's Pro Trader
  Academy sign-in email (or his PROTrader user number). Live accounts are
  offered only to the signed-in user who matches it **and** whose Academy role
  is instructor (`teacher`). Remove the setting and live is closed at once,
  even for an account already chosen.
- **Why it's allowed:** the Active Spotware app is "Trading for own purpose",
  which covers the developer's own accounts. Other people's live accounts
  need the "on behalf of others" app (still under review) and a code change.
- **Checks on top of the demo rules:** live accounts are never chosen
  automatically, choosing one always shows a real-money warning, and the
  choice is not remembered after a reload. The chip, ticket tag and order
  button say REAL in red. The review sheet is marked REAL MONEY, and Send stays
  off until Joel ticks "I've checked the size and the stop". The server refuses
  a live send without that confirmation and refuses a review made for the
  other account type. Risk limits are the same: a stop on every order, at most
  1% per trade and 2% open, and the daily stop after three losses or 3%.
- **Steps for Joel:** add `CTRADER_TRADE_LIVE_OWNER`, wait for the redeploy,
  then in PROTrader disconnect cTrader and connect again, allowing trading on
  the live account too. It then appears as "REAL MONEY" in Trading account.
  Start with the smallest position the broker allows.

## The trader's own limits and Quick Direct

- Each user can set tighter limits of their own (trades a day, daily loss, daily target, hours). The
  server checks them before a ticket order is reviewed and again before it is sent. See `TRADING_DAY.md`.
- Quick Direct skips them, and the 1%/2%/3% limits above, by the owner's choice. It keeps the lot cap,
  the broker's own rules, the one-time real-money approval and Prop Mode's checks.
- Direct can add one wide safety stop after the fill (`safetyPct`, off unless switched on in Quick
  settings). It is a second request on an open position: if cTrader refuses it, the trade stays open
  without a stop and the app says so.

## Not yet (deliberately)

- **Other users' real-money accounts.** Unlocking them is a reviewed code
  change, and it needs Spotware's approval of the live application, the
  two-person demo proof above, and Joel's decision.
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
