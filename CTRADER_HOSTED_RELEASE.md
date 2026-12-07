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

### Hosted candidate, pass one (send disabled)

The separate Docker command is `python -m ctrader_hosted_preview`. Do not
change the production start command or Blueprint. Use the feature branch,
one manually deployed Render service named `protrader-ctrader-demo`, check its
actual HTTPS domain, and attach a fresh 1 GB disk at `/var/data`. Health check:
`/api/health`. Generate an independent random access key of at least 32 bytes
(`secrets.token_urlsafe(32)`) and a fresh Fernet key. Do not copy the local or
production credentials, session database, grant, or audit rows. The preview
access key is separate from the application secret. Enter both only in secure
settings; do not place them in the repo, shell history, or chat.

Set `CTRADER_LINK_MODE=hosted-demo-preview`, the exact HTTPS
`CTRADER_REDIRECT_URI` ending in `/api/brokers/ctrader/oauth/callback`,
`CTRADER_LINK_DB_PATH=/var/data/ctrader-preview.sqlite`, and preview-only
`CTRADER_PREVIEW_OWNER_KEY`, `CTRADER_TOKEN_KEY`, `CTRADER_CLIENT_ID`,
`CTRADER_CLIENT_SECRET`, `CTRADER_DEMO_USER_ID`, and the already verified
demo's internal `CTRADER_DEMO_ACCOUNT_ID`. Set `CTRADER_DEMO_ORDERS=1` to
install the ticket, `CTRADER_DEMO_SYMBOL=BTCUSD`,
`CTRADER_DEMO_RISK_PCT=0.5`, and the vetted `CTRADER_DEMO_FEE_RESERVE_USD`.
Leave `CTRADER_DEMO_NEWS_WEEK` blocked. Set
`CTRADER_CALLBACK_LOGS_REDACTED=1` only after verifying the infrastructure's
logging setup with a synthetic callback canary. For that initial deployment set only
`CTRADER_LINK_MODE=hosted-preflight`. It requires no disk or credentials and
serves only health and the inert callback path. Do not register the callback or
grant consent until a synthetic query canary is verified absent from request
logs and telemetry. The owner-locked preview has a separate sign-in, not Academy SSO.
The send fence intentionally stays off regardless of environment variables.

### Hosted candidate, pass two (normal risk gates still enforced)

`CTRADER_HOSTED_ONE_SEND_UNTIL` unset means send is disabled. Set an absolute
UTC epoch-seconds deadline no more than two hours ahead only after an expressly
approved owner demo smoke window, and never past hosting teardown. The allowance
is consumed at the first audited dispatch boundary even if the broker result
is uncertain. It cannot be renewed on that account by restarting, reviewing a
new order, or changing the deadline. Do not purge the audit to enable another
order. Do not use local smoke exceptions in hosted preview. The broker still
checks exposure, USD equity, loss limits, position size, stop/target, quote,
margin, and executed result. Only set `CTRADER_DEMO_NEWS_WEEK=clear` if independently
confirmed clear under PROTrader's strategy rules. An active News Week is not
permission to trade, even if the independent send gate is armed.
