# Multi-user cTrader demo rollout

> Superseded for users by `CTRADER_USER_TRADING.md`: users now link **and trade**
> their own demo accounts through `ctrader_trade.py`. This link-only preview stays off.

This branch adds a demo **account-linking preview**, not public execution.
Paper remains the default. The new connection is disabled unless explicitly
configured and cannot mount order routes. The older owner-only execution
candidate remains distinct.

## Preview

- Account chooser: **Connect cTrader Demo**.
- OAuth scope: `accounts`. Discover accounts on the cTrader demo endpoint.
- Store encrypted, per-user grants on persistent disk. Users can disconnect.
- Callback: `https://app.protraderacademy.company/api/brokers/ctrader/demo-connect/oauth/callback`.
- Off by default. Do not turn on without Spotware authorization for multiple
  cTrader IDs and the exact redirect URI. Independently verify that the app,
  ingress, and telemetry do not log callback query strings. Use dedicated
  `CTRADER_MULTI_USER_DEMO_CLIENT_ID`, `CTRADER_MULTI_USER_DEMO_CLIENT_SECRET`
  and `CTRADER_MULTI_USER_DEMO_TOKEN_KEY`. The feature flag is
  `CTRADER_MULTI_USER_DEMO_CONNECT_PREVIEW`.

## Before expanding to execution

Bind each reviewed order and its audit history to the authenticated user,
broker demo account, environment, and grant. Require demo account metadata
again at submission. Add refresh, revocation and disconnect tests around
dispatch. Keep risk, approval, price-bound and reconciliation checks in the
server. Prove two independent cTrader IDs can each fill and close a demo
trade on their own account before rollout. Never substitute fixture results
for a real demo fill. Preview the full change before merging.

Run `python -m unittest discover -s tests -p 'test_ctrader_multi_user_demo.py'` for the
simulated OAuth/account-isolation checks. It does not contact cTrader or
submit any orders.
