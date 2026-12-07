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

### Owner-only live pilot candidate (not deployed)

The implementation is now staged separately. It uses the normal server session,
one independently approved BTCUSD live account, and exact broker environment
confirmation. The main app will not install the routes unless
`CTRADER_PRODUCTION_LIVE_PILOT=1` with a separate
`CTRADER_PRODUCTION_TRADE_{CLIENT_ID,CLIENT_SECRET,TOKEN_KEY,ACCOUNT_ID,FEE_USD,RISK_PCT}`
and verified production callback logging. Trade and view-only consent must use
different application IDs and key storage. The callback is
`https://app.protraderacademy.company/api/brokers/ctrader/live-trading/oauth/callback`.
Never reuse the temporary preview's approval or database.

Even with the route installed, real sending is off unless the independent
`/var/data/ctrader/live-send-until` file contains a UTC epoch deadline no more
than two hours away, News Week is clear, the confirmed owner session recently
acknowledged real-money risk, and the account is eligible. Removing the file
or using Pause blocks new live pilot sends at the final write boundary. Neither
control cancels existing broker orders. One attempt is reserved across process
restarts and unknown outcomes. Do not reset the audit to obtain another attempt.
A user must confirm Send on the reviewed ticket; the team must not send on their
behalf.

Before activation: verify this path through a production-shaped demo rehearsal,
secure callback logging and normal Academy authentication. Confirm owner,
broker contract and minimum order metadata, applicable protections, fresh
flat-account live equity baseline, and actual ARIA eligibility. The product
must reject unverified fees and open/pending exposure, not coerce settings.
Missing or expired trading consent requires reconnecting; automatic refresh
still needs separate verification for daily use. Run a minimum-size live pilot
only after Joel reviews the preview. Never automate the real-money Send click.

### Chart ticket parity candidate (disabled by default)

The account chooser can opt into cTrader chart routing without reusing the
Paper or MT5 order book. Current candidate supports BTCUSD **limit** entries
only. It preserves the user's absolute entry, stop, and target, rejects the
wrong side of the live broker quote, sizes on the server, and sends a protected
broker-native limit with a five-minute expiration. Market and stop-entry
tickets are not rerouted or silently converted. The existing Buy/Sell button
opens the correctly scoped broker confirmation; only the owner can click Send.
ARIA-generated ticket actions do not submit cTrader orders.

The authenticated chart queries only matching cTrader records linked to this
broker/account and audited request. An accepted working order is not a fill.
The chart renders a working entry or a broker-confirmed fill and its verified
protections, never a local Paper position. An unavailable or mismatched broker
snapshot clears cTrader lines. The initial slice does not add chart amendments,
cancellation controls, closed-trade history, or market/stop-entry parity.

`CTRADER_PRODUCTION_DEMO_CHART_LIMIT` and `CTRADER_PRODUCTION_LIVE_CHART_LIMIT`
are independent opt-in gates, both off by default. Do not enable on production
until the exact chart path is rehearsed on a broker demo, including acceptance,
actual entry and protection verification, expiry without a fill, working-to-fill
transition, and pause behavior. Existing real-order approvals are unchanged.
