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
- The container cannot reach the live site, Deriv or Yahoo. Test failure paths
  and use the replay server (`tests/deriv_replay_server.py`); never claim a live
  check you could not make.
- Suites that need **live Deriv candles** fail in the container with "no candles
  have loaded" / "Not enough closed candles": `test_aria_ai_browser`,
  `test_aria_claude_voice_browser`, `test_aria_live_browser`, `test_copilot_browser`
  and `test_voice_browser` (Deriv's host gets a 403 from the proxy). Record them as
  "not run: needs Deriv", not as passes or regressions.
- The other 11 browser suites pass here (fixed 7 Dec 2026: order levels, phone
  shell, ARIA bubble, paper-account choice). `test_feed_budget_browser` once failed
  in a full run (EPIPE from its replay server) and passed alone: suspect a port or
  process left over from the previous suite.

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

If `protrader_mobile.html` changed, bump `CACHE_VERSION` in `static/sw.js` AND the matching
`SHELL_BUILD` constant in `protrader_mobile.html` to the same suffix, then update the two
hardcoded literal-string regexes in `tests/batch2-chart-sec.test.cjs` (test name contains
"matching SHELL_BUILD/CACHE_VERSION") to the new value — that test pins the exact strings,
so a bump anywhere but not everywhere fails it. Verified 9 Dec 2026, confirmed by: bumping
only `CACHE_VERSION` failed that test; bumping it and `SHELL_BUILD` still failed it; updating
all three (`sw.js`, `protrader_mobile.html`, the test) passed.
