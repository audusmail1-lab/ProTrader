cue: Picking today's ProTrader daily-improvement target, when the obvious areas
(order-ticket P&L/margin math, Yahoo/Deriv fetch error handling, indicator math)
turn out to already be well-guarded on manual inspection, and there are many
open `daily/*` PRs whose topics must not be duplicated.

lesson: Don't keep reading file-by-file hoping to spot something. Launch a
background fork (`Agent` with `subagent_type: "fork"`) and hand it the explicit
list of topics the open PRs already cover (from `gh api repos/{o}/{r}/pulls?state=open`),
plus the areas already manually ruled out, and ask it to report one candidate
with file:line evidence. This repo is ~25k lines and has had 60+ rounds of daily
fixes, so most "obvious" bug categories (NaN from unguarded parseFloat, div-by-zero,
missing `.catch()` on fetch) are already guarded — but ARIA on *inline per-field
form validation* (an input's `aria-invalid`/`aria-describedby`, its error
container's `role="alert"`) is a distinct code path from toast/result-message
accessibility (already fixed in PRs #31/#33/#44) and from keyboard accessibility
(#22/#29), so it was still there to find.

evidence: PR #64 (`daily/order-ticket-field-errors-aria`, commit 76c9f34) — the
fork found `OT.render()`'s `bindErr()` helper (protrader_mobile.html, then
~line 16300) lacked `aria-invalid`/`aria-describedby`/`role="alert"` after my own
~45 min of manual reading of otPnl/otMarginFor/riskLots/otAccount and the Yahoo
proxy found nothing (all already correctly guarded, confirmed by `validateCore()`
at line 15339 already rejecting NaN volume before submit).

confidence: medium — one data point. The specific "ARIA category" insight may not
transfer once this fix lands; the transferable part is the fork-with-exclusion-list
exploration tactic itself, which saved a context-expensive area-by-area read.
