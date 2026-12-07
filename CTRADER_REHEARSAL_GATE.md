# cTrader rehearsal: evidence before retry

Apply the same-case comparison and evidence-backed lessons from
[Google Research Harness²](https://github.com/google-research/harness2)
to this project. No framework dependency or permission changes are needed.

1. Record deployment, account type and mask, route, exact error, and whether
   the request crossed the broker dispatch fence. Never record credentials,
   OAuth query values, or payment data. Check the last known failure before
   proposing a code change. Do not ask Joel to repeat an unchanged failed flow.
2. Probe competing explanations against the same inputs. On 2026-12-07 the
   hosted recovery link opened the generic demo form (/review), which correctly
   rejected the chart-only approval. Using the chart form (/review-preset) then
   exposed a different real failure: the broker quote moved outside the
   reviewed range before dispatch. Neither failure is evidence of a broker fill.
3. Reject shortcuts that widen the guard, reuse an approval, or conceal the
   new quote. Keep the safest working changes: route recovery to the matching
   approved preset, display the new broker quote, and require fresh explicit
   confirmation. Once dispatch may have occurred, reconcile without resending.
4. Re-run the same two failure cases and success control in fixtures; confirm
   one socket write only, no write on stale confirmation, no permission consumed
   before dispatch. Check the actual deployed click path and broker order
   history before claiming a trade works. Successful deployment or passing
   fixture tests alone are not execution evidence.

5. A third outcome was confirmed on 2026-12-07: a BTCUSD market-range IOC
   crossed dispatch and cTrader cancelled it with an internally rejected
   deal and zero filled. A cancelled order is not necessarily a zero-fill
   order. Verify the exact order and deal, check current exposure, leave
   ambiguous/partial results blocked, and preserve the consumed approval.
   Do not blame slippage without a broker reason or loosen the price guard
   to turn a single demo attempt into a fill.

6. Order 50990567 exposed a different gap: cTrader filled the demo market
   Buy and the protected position was visible on the chart after manual
   reconciliation. The immediate event was not sufficient proof. Keep the
   strict fill check and recover from broker history automatically. Test
   late fills, closed results, zero-fill cancellation, missing evidence and
   duplicate clicks through the same order route. A background check must
   never call send, must stop after a bounded number of reads, and must
   leave uncertain orders blocked with read-only verification available.
7. Order 50991455 verified the automatic zero-fill result. The broker's
   match snapshot showed ask 47885.782 versus the displayed 47877.291;
   the deal said “Rejected internally” without a price or detailed cause.
   Do not retry the two-tick behavior blindly. The separately approved
   demo cap is anchored to the displayed quote (maximum +10), never
   recentered on a worse quote. Budget the whole cap and verify the actual
   deal price and both broker-side protections before reporting a fill.
