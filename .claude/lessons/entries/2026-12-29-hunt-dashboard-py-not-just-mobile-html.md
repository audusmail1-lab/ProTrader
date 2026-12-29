# When protrader_mobile.html's easy bugs are already claimed, check dashboard.py's embedded /dashboard page

- **cue:** the daily-improvement task, when `gh api .../pulls?state=open` already shows
  many open `daily/*` PRs concentrated on `protrader_mobile.html` (accessibility,
  order-ticket money math, indicator math, feed/WebSocket edge cases).
- **lesson:** don't keep re-scanning `protrader_mobile.html` for the same bug classes
  (unguarded `JSON.parse`/`localStorage`, indicator maths, order-ticket money
  functions) — a wide grep there this run found nothing left, because 16 open PRs
  already cover exactly those areas. Instead check the legacy `/dashboard` page's
  embedded JS in `dashboard.py`: it gets far less daily-improvement attention, is
  a separate, smaller surface, and sometimes has an established error-handling
  pattern (e.g. `showToast()` on fetch failure) that only some of its own functions
  follow — the gap is easy to spot by comparing sibling functions on the same page.
- **evidence:** PR #73 (`loadChart()`/`loadSR()` silently swallowing fetch failures
  while the sibling `loadBacktest()` on the same page already showed a toast) was
  found only after an extensive, zero-yield sweep of `protrader_mobile.html`
  (`otConv`/`otPnl`/`otMarginFor`, `calcRSI`/`calcStoch`/`calcMACD`/`calcBB`,
  ~30 `JSON.parse(localStorage...)` call sites — all already guarded or already the
  subject of open PRs #45, #66, #67, #70, #72).
- **confidence:** medium — one task's observation, but the mechanism (effort
  concentrates on the file named in the task prompt) is likely to recur as long as
  the open-PR backlog stays large and `protrader_mobile.html`-focused.
