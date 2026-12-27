---
name: protrader-verify
description: Set up a fresh cloud container and run ProTrader's checks. Use before any commit or push, after changing protrader_mobile.html or a server module, or when a test fails to start.
---

# Verify ProTrader

Run `scripts/agent_check.sh` (unit + node, about 1 minute). Add `--browser` when the
change touches `protrader_mobile.html`, the chart, the ticket, positions or anything
a browser test drives: those suites take about 25 minutes.

## In this workspace (verified 7 Dec 2026)

- pytest collects unit suites only; `tests/conftest.py` excludes `*_browser.py` and
  isolates env vars and stores per test. Run browser suites one at a time:
  `python3 tests/test_x_browser.py`.
- Python Playwright must be the same version as the preinstalled Node Playwright
  (it was 1.63.0); the script installs it. Do not run `playwright install`.
- `requirements.txt` pins need Python 3.12. The container's Python may be newer:
  the script falls back to unpinned installs. `pywebpush` may not build; that only
  disables phone push locally.
- The container cannot reach the live site or Yahoo. Since mid-Dec 2026 it **can** reach
  Deriv (`api.derivws.com`), so the browser's live feed arrives about a second after load.
  A suite that draws its own practice candles must block it with
  `tests/no_live_feed.py` (`no_live_feed(context)`), or live bars replace the test's
  chart and pixel/price checks fail at random. Suites that need live candles
  (`test_aria_ai_browser`, `test_aria_live_browser`, `test_copilot_browser`,
  `test_voice_browser`) now run, but can still fail with "no candles have loaded"
  when Deriv is slow: rerun alone before calling it a regression.
- The ARIA quota and "Pacific midnight" checks depend on the clock: never assert a
  fixed number of seconds to midnight.

## On a failure

1. Rerun that one suite alone. A pass alone and a fail together means shared state
   between suites: fix the isolation, never the assertion.
2. Reproduce on `origin/main` before calling it pre-existing. Run it several times:
   a failure that comes and goes is a race to find, not a flake to rerun.
3. Find the commit that broke it: put a worktree in the scratchpad and
   `git bisect run` a script that runs today's test file against older code.
4. When a test "passed" before, check it really tested something: after fixing it,
   break the behaviour on purpose (a mutation) and confirm the test fails.
5. Report the exact failing check and output. Never skip, disable or loosen a test.

If `protrader_mobile.html` changed, bump both `CACHE_VERSION` (`static/sw.js`) and
`SHELL_BUILD` (`protrader_mobile.html`) to the same new tag — not just one.
`tests/batch2-chart-sec.test.cjs` and `tests/v21-shell-integration.test.cjs` each
hard-code that literal tag twice (once per constant) and fail until you update
their regex too; that failure is the check working, not a flake (confirmed 25 Dec
2026, PR #68).
