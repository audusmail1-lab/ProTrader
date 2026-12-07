# Production cTrader candidate

Hosted preview acceptance: on 2026-12-07 the owner submitted 0.01 BTCUSD from
the hosted PROTrader workspace. Broker Order History and the application
matched order 50987633, filled at 47133.850, with native SL 47033.850 and TP
47283.850. The one-use strategy exception was consumed. It is not part of
production.

This branch introduces two owner-only entries under the regular signed-in
workspace. Paper stays default. Demo is one allowlisted Deriv account,
BTCUSD only; live account connection requests **accounts** scope and cannot
send an order. There are no real-money order endpoints in this candidate.
Do not activate cTrader using the hosted preview's data, owner key, or
strategy exception. No direct push to main.

## Acceptance before turning on either entry

- Preview the normal Academy sign-in and ensure a non-owner cannot see the
  controls or hit their APIs. Check negative scope/account tests, normal
  Paper and existing MT5 behavior, and offline service-worker behavior.
- Verify the production HTTPS boundary and prove OAuth query data is absent
  from request logs, proxy logs, and telemetry using synthetic canaries.
  Uvicorn's production command must not log real callback query parameters.
- Use independent broker application IDs and separate Fernet keys and grants
  for demo and live read-only. Register production demo callback
  `https://app.protraderacademy.company/api/brokers/ctrader/oauth/callback`;
  live read-only callback
  `https://app.protraderacademy.company/api/brokers/ctrader/live/oauth/callback`.
  Enabling live viewing does not upgrade or replace demo consent.
- Use the exact Academy owner ID and broker-verified demo account ID, not
  a displayed account number. Keep tokens and broker results on the production
  persistent disk in the dedicated private directory. Configure all settings
  via secrets, then preview/review and approved PR only.
- Release flags: `CTRADER_PRODUCTION_DEMO`, `CTRADER_PRODUCTION_LIVE_VIEW`,
  `CTRADER_PRODUCTION_OWNER_ID`, `CTRADER_PRODUCTION_CALLBACK_LOGS_VERIFIED`;
  separate `CTRADER_PRODUCTION_{DEMO,LIVE}_{CLIENT_ID,CLIENT_SECRET,TOKEN_KEY}`;
  and `CTRADER_PRODUCTION_DEMO_{ACCOUNT_ID,FEE_USD,RISK_PCT}`.
  Flags default off. Demo send permission uses an expiring server-side flag
  under the production disk, off by default; removing it stops new sends.
  `CTRADER_PRODUCTION_NEWS_WEEK` defaults blocked.
- Show the exact preview and restrictions before merging. No real-account
  trade scope or endpoints should be enabled in this release.

## Real-money execution, subsequent candidate

Build a separate user-confirmed route. Show broker/account badge, order
side, server-sized volume, stop, target, estimated max risk and review expiry
before the actual Send click; the user submits the order. No automatic live
routing or reuse of preview override code. Before an owner's minimum-size
test: per-user live enablement and acknowledgement, instant global and user
pause, final fresh risk and account checks, protection in the order, reliable
idempotency, audit and recovery, and passing production-like tests on demo.
