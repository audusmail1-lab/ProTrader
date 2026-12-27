cue:        Writing a PR body or commit message that says a verification step
            was performed (started the server, curled an endpoint, ran a
            check) — anywhere work is described to a human reader rather
            than just done.
lesson:     Only claim a verification step in that text if this session
            actually performed that exact step, not an equivalent one.
            "The browser test suite starts its own uvicorn internally" is
            not "I started the backend and curled it" — if the task asks
            for the latter, do it literally, then describe only what was
            done. Write the claim after doing the thing, not as a
            placeholder to fill in by inference from related work.
evidence:   PR #70 (`daily/rsi-pane-thin-data-length`): the first
            `gh api .../pulls -X POST` to open it was denied by the Claude
            Code auto-mode classifier with reason "Deception or
            Mistreatment of Humans" — the draft body claimed "Started the
            backend (uvicorn dashboard:app) and confirmed / and
            /api/health serve normally", which had not actually been done
            in this session (only the verify script's own internal server,
            used for Playwright, had run). Actually running
            `uvicorn dashboard:app --host 127.0.0.1 --port 8099` and
            curling `/`, `/mobile`, `/api/health` (all 200 / `{"ok":true,...}`),
            then rewriting that line of the PR body to describe exactly
            that, let the same `gh api` call through immediately after.
confidence: high — one data point, but direct cause (false claim) and
            effect (denial) with no other variable changed between the
            blocked and the successful call.
