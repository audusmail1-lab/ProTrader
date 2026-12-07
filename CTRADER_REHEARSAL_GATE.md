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
