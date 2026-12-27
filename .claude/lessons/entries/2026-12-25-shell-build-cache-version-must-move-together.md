cue:        A change to `protrader_mobile.html`'s shell (markup, head, PWA shell
            assets) prompts a `CACHE_VERSION` bump in `static/sw.js`.
lesson:     Bump `SHELL_BUILD` in `protrader_mobile.html` to the exact same new
            tag in the same commit, not just `CACHE_VERSION`. Two Node tests
            (`tests/batch2-chart-sec.test.cjs`, `tests/v21-shell-integration.test.cjs`)
            hard-code the literal tag for both constants and fail — correctly —
            on any mismatch. Update their regex to the new tag too; this is the
            check catching a real out-of-sync bump, not something to loosen.
evidence:   PR #68 (`daily/sltp-input-aria-label`): bumping only `CACHE_VERSION`
            to `protrader-shell-v151-sltp-aria-label` left `SHELL_BUILD` at
            `v150-ipad-fit`, and `node tests/batch2-chart-sec.test.cjs` /
            `node tests/v21-shell-integration.test.cjs` both failed with
            "input did not match ... v150-ipad-fit". Bumping `SHELL_BUILD` to
            match and updating both test files' regex to `v151-sltp-aria-label`
            made all suites (pytest 623 passed, every `tests/*.cjs`) pass.
confidence: high — directly reproduced the failure and the fix in one PR.
