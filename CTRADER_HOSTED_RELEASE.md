# cTrader Demo on the hosted PROTrader workspace

Scope: signed-in owner pilot, one verified Deriv demo account, BTCUSD only.
No real-money consent, order routing, or changes to Paper/MT5. Expanding broker
accounts or symbols is a separate release. The current branch is not a hosted release.

## Evidence and current gates

- Verified: workspace account chooser opens the local BTCUSD broker ticket;
  cTrader Order History contains the prior protected demo fill (50985022).
  That prior order originated in the private order panel, not the hosted workspace.
- Offline suite: 47 tests, including a simulated workspace-originated dispatch.
- Blocked: configuration rejects the production OAuth origin, order routes enforce
  loopback, and the workspace controls only render on the local launcher. A plain
  main merge plus environment flag will not work. Do not remove these guards as
  a shortcut; keep the local launcher, consent, and test-only overrides separate.
- Hosted OAuth needs an exact, separately registered HTTPS callback. It also
  needs log redaction verified at ingress, application and telemetry layers.
  The local pilot disables Uvicorn access logs; the production Docker command
  currently does not. Validate with fake callback canaries, not real credentials.
- Do not copy the Mac's pilot database, tokens, unlock code, or audit file to
  hosted environments. Obtain a clean consent grant after verification.

## Hosted acceptance candidate (separate branch; defaults OFF)

1. Add an explicit hosted-owner mode, exact origin and host check, authenticated
   stable account ID allowlist, and independent cTrader demo account allowlist.
   Verify broker account type at consent and before dispatch; use only the fixed
   demo broker endpoint. Scope the workspace entry to the owner, and enforce the
   same gate server-side on all broker requests. Reject unauthenticated,
   non-owner, wrong-origin, wrong-host, and live-account requests. Never trust a
   client-supplied account ID, size, quote, strategy decision, or environment.
2. Authenticate with the normal server session rather than the local unlock.
   Use separate secret storage and persistent state for the preview. Keep
   OAuth state single-use. If a hosted grant expires or is revoked, fail closed;
   validate refresh/reconnect and disconnect behavior. Never show or log tokens.
3. Verify durable idempotency, order audit and reconciliation across restart,
   one-worker/disk configuration, protections and risk limits, ARIA/News Week,
   rejects and broker unavailability. Provide an operator pause that blocks new
   sends even for previously reviewed tickets. Leave historical reconciliation
   available when paused. No local smoke-test override on the hosted path.
4. Start the candidate on a private HTTPS preview with no production auth keys,
   datastore, or controls. Verify with broker stubs before registering the
   preview callback and completing a dedicated demo-only consent. Once the
   account is flat, risk gates pass, and a test is authorized, send exactly one
   workspace-originated demo order. Compare Broker Order History against the
   application audit (demo account, broker order ID, volume, fill, SL and TP).
   Uncertain outcomes stay locked rather than retrying.

## Production promotion

Show the hosted preview and smoke-test evidence before changing main or the
production service. Do not push directly to main. Use an approved reviewed PR
and confirm the deployment commit. Configure production with a fresh grant,
isolated state, the exact registered production OAuth callback, and sending
disabled until production checks pass. Verify Paper/MT5 have not changed, a
non-owner cannot see or call the demo flow, and no callback query is logged.
If any gate fails, keep sends off. If a release must be rolled back, preserve
order audit and reconcile outstanding requests before allowing new sends.
