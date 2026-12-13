cue: editing or adding a file under `static/` that `static/sw.js` precaches as
     part of the app shell (anything in `SHELL`/`REVIEW_ASSETS`)

lesson: bumping that file's content means bumping its cache-busting `?v=` query
     string in *both* `static/sw.js` and the matching `<script src=...>` /
     `<link href=...>` tag in `protrader_mobile.html`, **and** bumping
     `CACHE_VERSION` in `static/sw.js` together with the matching `SHELL_BUILD`
     constant in `protrader_mobile.html` — these two pairs are kept in sync by
     name, not by any shared constant, and the service worker's own comment says
     to bump `CACHE_VERSION` "whenever the shell changes". Before committing,
     grep both test files for the old version string
     (`grep -rn "v88-quick\|protrader-shell-v88" tests/`) and update them to the
     new one: `tests/batch2-chart-sec.test.cjs` and
     `tests/v21-shell-integration.test.cjs` each assert the literal old value and
     will fail otherwise — not because the fix is wrong, but because they pin
     the exact string on purpose to catch drift between `sw.js` and the HTML.

evidence: static/journal-v3.js changed (PR daily/journal-load-failure-trap,
     2026-12-13); forgetting the `SHELL_BUILD`/`CACHE_VERSION` bump initially
     left `node tests/batch2-chart-sec.test.cjs` and
     `node tests/v21-shell-integration.test.cjs` failing with
     "input did not match /const CACHE_VERSION = 'protrader-shell-v88-quick';/"
     even though the actual journal fix was correct; bumping all four spots
     (`static/sw.js` ×2, `protrader_mobile.html` ×2) and updating both tests'
     pinned strings to v89 made every `tests/*.cjs` file pass again.

confidence: high — directly reproduced the failure, found the exact cause, and
     confirmed the fix by rerunning both tests to green.
