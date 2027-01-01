# Delegate the "find one fresh bug" search, with an explicit exclusion list

- **cue:** a daily-improvement task ("pick one unrelated improvement") on a repo
  that already has many open, unmerged PRs from earlier runs of the same routine —
  so most cheap, obvious fixes (a11y labels, NaN guards, missing tests on the
  well-known order-math functions) are already claimed.
- **lesson:** before manually grepping the codebase, list the open PRs' titles
  and have a subagent investigate for a fresh bug, with those exact topics spelled
  out as an exclusion list and instructions to rule candidates out with evidence
  (read enough context to confirm a guard/edge-case isn't already handled
  elsewhere) rather than report speculative findings. Verify its top pick yourself
  before committing to it.
- **evidence:** 2027-01-01 run: 22 open PRs already covered nearly every a11y gap,
  NaN guard and order-math test candidate in `protrader_mobile.html` and the
  obvious parts of `dashboard.py`. A background `general-purpose` agent given that
  exclusion list found a genuine, previously-untested bug in `journal_store.py`
  (`_compute_cohort_summary` concatenating two separately-sorted lists instead of
  merging them by time) in ~45 tool calls, and also correctly ruled out three other
  candidates it checked (aggregateCandles, SPEC_OVERRIDE, decision_dna.py) as
  already-correct. Manual exploration up to that point (otConv/otPnl, alert
  validation, _load_history, backtest endpoint, stochastic %D) had turned up
  nothing fresh and cost real context.
- **confidence:** medium — one run, and the win here is partly just "use a
  subagent for wide exploration" (a general pattern), not unique to this repo.
  But the specific move of handing it the open-PR titles as a hard exclusion list,
  on a repo whose daily-improvement backlog is this large, is worth repeating and
  re-checking.
