# Phase 3: cTrader demo order pilot

**Review branch only.** Nothing is deployed. No cTrader order has been sent.
Phase 2 real demo account linking was verified on a Mac; the branch now includes the
same browser-form and certificate changes needed there. The Phase 3 order path is
new and currently has fixture coverage only.

## Isolation and operating contract

- One authorized PROTrader user and one allowlisted cTrader demo account: the
  internal `ctidTraderAccountId` (not the displayed account number). Both are
  server configuration. Bind to loopback, one process, no proxy or public tunnel,
  private HTTPS, no request or APM logging of callback queries.
- Phase 2 remains view-only by default. This opt-in pilot asks for the separate
  trading grant and rejects the grant unless Spotware returns exactly one
  explicitly DEMO, allowlisted account. At the provider consent screen,
  deselect **every live account** before proceeding. Do not approve a broader
  provider grant even though this app refuses to use it.
- Only the fixed demo host is used, with certificate validation. The preview
  supports one exact broker symbol per run, EURUSD or XAUUSD, with USD quote and
  deposit assets, a flat unencumbered hedged account, and no existing orders.
  The 0.10-lot ceiling is an additional pilot limit. No retry after an uncertain
  send. Verify in the broker terminal if the pilot reports an unknown outcome;
  leave the pilot stopped until an operator reconciles it (Phase 4).
- Configure a vetted round-trip commission reserve for the chosen pilot symbol.
  This is an operator-provided upper estimate, not verified production fee
  support. Spread and a small slippage buffer are included separately. A normal
  stop does not guarantee an exact exit price in a gap. Limit orders, guaranteed
  stops, cross-currency conversion, existing exposure, and multiprocess or
  production use are not supported.
- While flat, current equity is broker balance. An initial UTC baseline is
  accepted only on a flat account with no execution deals or cash activity that
  day. Later loss checks use that stored baseline plus broker deal history;
  incomplete history or a cash entry blocks new orders. Planned risk cannot
  exceed remaining daily headroom. Three losing closed positions on the UTC day
  block new orders. One position at a time is stricter than a 2% aggregate cap.
- Review and confirmation both fetch fresh broker inputs. The same ARIA engine
  must return EXEC_READY for the requested direction on completed 15-minute
  cTrader candles; missing history, news status, stale quote, or a closed
  session blocks. An operator must affirm that the News Week gate is clear.
- Every outgoing order has broker-native relative SL and TP in the same order
  message, a verified quote, a bounded market range, estimated margin,
  and a stable client order ID. No post-fill fallback to attach protection.
  An acknowledgement is not a fill. The test requires a matching broker event,
  an eligible position/deal and confirmed attached protections.

## Preview configuration (names, not credentials)

Keep Phase 2 settings, with `CTRADER_LINK_MODE=spotware-demo` and
`PROTRADER_LOCAL_PREVIEW=1`. Add `CTRADER_DEMO_ORDERS=1` only for this private
test, `CTRADER_DEMO_USER_ID`, `CTRADER_DEMO_ACCOUNT_ID`, `CTRADER_DEMO_SYMBOL`,
`CTRADER_DEMO_RISK_PCT` (default 0.5, no higher than 1), and
`CTRADER_DEMO_FEE_RESERVE_USD` (vetted positive fixed reserve for this pilot).
`CTRADER_DEMO_NEWS_WEEK=clear` is required before the pilot will send.
Use an isolated SQLite file on a private filesystem with a persistent path.
Do not delete the audit database to clear an uncertain order.

## Acceptance still required

1. Start on an eligible market day with a dedicated flat Deriv cTrader demo
   account, obtain a verified account mapping from view-only consent, then
   separately grant trade scope to the one demo account.
2. Confirm one eligible setup in the private order-review UI. Compare size,
   quote, protection and risk with the independent broker view before sending.
   Treat any broker constraint, unknown outcome, or unsupported metadata as a
   stop, not permission to bypass safeguards.
3. Submit once on the dedicated demo account. Cross-check the broker fill and
   attached SL/TP in cTrader, and keep only redacted evidence. No live order,
   live consent, release, or production merge.

Run: `python -m unittest discover -s tests -p 'test_ctrader*.py' -v`.

Spotware specs: [messages](https://help.ctrader.com/open-api/messages/) and
[model messages](https://help.ctrader.com/open-api/model-messages/).

### Dedicated local launcher

`ctrader_demo_local.py` can run the account connection plus order panel without
starting the main terminal or MT5. Use the approved localhost callback and
a verified localhost certificate. Open the exact local URL shown, and keep the
one-time browser unlock code, Client ID, and Client secret out of chat.

1. Run `python ctrader_demo_local.py link --state ./private-pilot --cert <cert> --key <key>`.
   In the private Chrome flow, grant view-only access only to the known demo
   account, then click it to verify selection. Stop the local process without
   using Disconnect yet so the launcher can read the verified demo account ID.
2. Run `python ctrader_demo_local.py pilot --state ./private-pilot --cert <cert> --key <key> --symbol EURUSD --fee-reserve-usd <verified-amount> --news-week-clear`
   only after the chosen instrument and fee reserve have been verified and the
   operator has cleared the News Week gate. The pilot uses a different encrypted
   database and the exact verified demo account ID from the first step. In
   Spotware, select only the demo account when granting trade access.
3. After the test, use Disconnect and revoke the test consent in cTrader ID.
   Disconnect only deletes the local grant, and cannot cancel a dispatched order.
   The view-only store may retain its earlier encrypted grant; on cleanup, run
   the link preview again and Disconnect there as well without touching the
   pilot order audit. The branch is not for sharing, deployment, or live use.
