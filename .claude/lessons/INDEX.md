# Lessons library

One entry per lesson, each with the situation it fires on (cue), the operation,
the evidence and a confidence. Written by the `reflect` skill. Read the cues and
open the entries that match the task. An old entry is a hypothesis: re-check it
before relying on it, and delete it when it turns out wrong.

| Cue | Entry |
|---|---|
| A UI edits one field that a background sync, watcher or broker also holds | `entries/2026-10-03-edit-one-field-sync-now.md` |
| A server path in the one-worker app does network or SQLite work | `entries/2026-10-03-no-io-under-locks.md` |
| A test passes alone but fails in the full run | `entries/2026-10-04-pass-alone-fail-together.md` |
| A new or resumed cloud session on a busy repo | `entries/2026-12-07-build-on-current-main.md` |
| Playwright: "Executable doesn't exist at /opt/pw-browsers/..." | `entries/2026-12-07-playwright-version-match.md` |
| A module saves to an account-synced localStorage key | `entries/2026-12-07-no-blank-saves-in-synced-keys.md` |
| A browser suite fails at random: a button or script is missing, `CH.ready` times out | `entries/2026-12-30-test-server-drops-scripts.md` |
| `test_prop_mode` or `test_joel_twin` fails after splitting the unit tests into groups | `entries/2026-12-30-pytest-order-matters.md` |
| A test that sets `ACCOUNTS_DB` passes alone but finds other users in the full run | `entries/2026-12-30-accounts-db-read-at-import.md` |
| A daily-improvement task on a repo with many open PRs already claiming the obvious fixes | `entries/2027-01-01-delegate-bug-hunt-with-exclusion-list.md` |
