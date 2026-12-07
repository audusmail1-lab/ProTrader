# Owner-only BTCUSD demo rollout

This candidate mounts only the regular Academy-session demo path from the
standard app. Real-money and view-only live routes are not installed by this
entry point, even if their draft environment flags are present. Paper stays
default. No hosted preview owner key, database, or strategy waiver transfers.

## Launch order

1. Present the release candidate with a simulated broker and keep production
   untouched. Review the owner acquisition and the non-owner, paused, quote
   movement, duplicate, ambiguous fill, open and confirmed-close cases.
2. Configure a production demo-only OAuth app/redirect and isolated token
   encryption on a preview with the normal account sign-in. Use the exact
   cTrader internal demo ID and one-account grant. Keep both send and live off.
   Prove synthetic canary parameters are absent from app, edge and streamed
   logs. The container disables Uvicorn access logging; ingress and telemetry
   must be verified independently, not inferred from that setting.
3. Rehearse on the broker demo with News Week and ARIA intact. Require linked
   broker fill and both native protections on the workspace chart, then linked
   full closure after a page reload with no resend. An empty open-position
   list alone never verifies closure. Do not transfer the one-off hosted grant.
4. Show the production-shaped preview to Joel and wait for merge approval.
   Record the current production deploy for rollback. Merge the reviewed PR
   only; do not push to main. Verify health, signed-out/Paper and signed-in
   owner checks before opening any short-lived demo send window. Removing
   that window stops new sends. Do not change Academy or real-money trading.

The optional `CTRADER_PRODUCTION_DEMO_CHART_MARKET=1` mounts only BTCUSD
market Buy/Sell ticket reviews for the demo bridge. Displayed stop and
target distances are applied from the broker fill. The broker price range
is anchored to the reviewed bid or ask; the allowed adverse movement is
rounded down to at most USD 10 and one tenth of stop distance. If the
quote invalidates the review, no send occurs and a new review is required.
Pending-limit rehearsal, other symbols and real execution are separate.
