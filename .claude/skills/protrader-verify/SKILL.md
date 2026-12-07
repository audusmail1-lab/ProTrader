---
name: protrader-verify
description: Set up a fresh cloud container and run ProTrader's checks. Use before any commit or push, after changing protrader_mobile.html or a server module, or when a test fails to start.
---

# Verify ProTrader

Run `scripts/agent_check.sh` (unit + node, about 1 minute). Add `--browser` when the
change touches `protrader_mobile.html`, the chart, the ticket, positions or anything
a browser test drives: those suites take about 10 minutes.

## In this workspace (verified 7 Dec 2026)

- pytest collects unit suites only; `tests/conftest.py` excludes `*_browser.py` and
  isolates env vars and stores per test. Run browser suites one at a time:
  `python3 tests/test_x_browser.py`.
- Python Playwright must be the same version as the preinstalled Node Playwright
  (it was 1.63.0); the script installs it. The full `--browser` run takes about 25 minutes. Do not run `playwright install`.
- `requirements.txt` pins need Python 3.12. The container's Python may be newer:
  the script falls back to unpinned installs. `pywebpush` may not build; that only
  disables phone push locally.
- The container cannot reach the live site, Deriv or Yahoo. Test failure paths
  and use the replay server (`tests/deriv_replay_server.py`); never claim a live
  check you could not make.
- Suites that need **live Deriv candles** fail in the container with "no candles
  have loaded" / "Not enough closed candles": `test_aria_ai_browser`,
  `test_aria_claude_voice_browser`, `test_aria_live_browser`, `test_copilot_browser`
  and `test_voice_browser` (Deriv's host gets a 403 from the proxy). Record them as
  "not run: needs Deriv", not as passes or regressions.
- Unexplained on `main` at 6071dcd (7 Dec 2026), failing alone and together, cause
  not yet known: `test_account_paper_choice_browser` (waits for balance 9782.69),
  `test_aria_float_browser` (phone check: card has a zero-size box),
  `test_mobile_forest_browser` (Insights header row check) and
  `test_order_levels_browser` (an order's label has no position next to its pill).
- `test_feed_budget_browser` failed once in the full run (EPIPE from its replay
  server) and passed alone: suspect a port or process left over from the previous
  suite.
- Passing here: cancel-order race, drawing, Drift, feed, paper rules, position
  updates.

## On a failure

1. Rerun that one suite alone. A pass alone and a fail together means shared state
   between suites: fix the isolation, never the assertion.
2. Reproduce on `origin/main` before calling it pre-existing.
3. Report the exact failing check and output. Never skip, disable or loosen a test.

If `protrader_mobile.html` changed, check `CACHE_VERSION` in `static/sw.js` was bumped.
