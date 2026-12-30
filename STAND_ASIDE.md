# Stand Aside (phase 1)

What the trader sees: a **Stand aside** button under ARIA's checks and on the order ticket, a short
sheet (one reason, one press), a verdict, and an entry in the Journal beside the trades. Paper only.
It never places, changes, blocks or closes an order, and it is not offered on any other account or in
Replay.

## What is saved

One locked record: market, timeframe, direction considered, reason, optional note, "what would change
your mind", and what the app knew at that moment (price, session, ARIA's ten checks, the chosen
playbook, daily limits, news status and, from the ticket, the risk). The server sets the time, so it
cannot be backdated. A double click or a retry gives one record. Nothing can edit it, attach a profit
or loss to it, or score it. Later notes are kept under their own heading.

Signed in, it is stored with the account (`decision_records`, status `wait`) and is part of the
account's export and deletion. Signed out, it stays on that device only: signing in does not copy it to the account, and signing out clears it.

## The verdict

It compares the reason given with what was known then. What price does next is never used.

| Verdict | Meaning |
|---|---|
| Supported by your rules | The checks behind that reason agree |
| Not supported by the checks | They were read, and they disagree |
| Not enough information | They could not be read, or the app cannot check that reason |
| Your own call | A personal reason or state of mind: never judged |

| Reason | Checked against |
|---|---|
| The setup isn't valid | ARIA below 7 of 10, no direction, planning paused, or a playbook rule measured as not met |
| Not enough confirmation | ARIA below 8 of 10, or trend, structure or volatility not passed |
| News or session | Inside the news pause, market closed, or outside the trader's own hours |
| Too much risk | A daily limit reached, over 1% on the trade, over 2% open, or a spread over 10% of the stop |

A check that could not be read, and a playbook rule nobody has ticked, count as unknown and never as a
reason to wait. The rules are in `stand_aside.py` (server) and `static/stand-aside-core.js` (browser);
`tests/fixtures/stand_aside_cases.json` holds both to the same answers.

## Kept apart on purpose

- Leaving the sheet, a rejected order, a lost connection or a closed app records nothing.
- It adds nothing to the process score, trade counts, win rate or streaks.
- A feeling is stored only if the trader allowed it in Privacy Controls. Otherwise the reason is saved
  as "Personal reason", with no note.
- A mentor viewing a student's journal does not see these entries.
- The old way to store a "wait" (`POST /api/decisions` with status or side `wait`) is refused. It took
  no reason, any date and any result, and scored an empty one 96 out of 100.

## Good to know

- The news reason needs `ECON_EVENTS=1` (see `NEWS_EVENTS.md`). Without it the verdict is "Not enough
  information", unless the market was closed or it was outside the trader's hours.
- Not in phase 1: patterns over time in Decision DNA, and the ten-minute exercise.

Tests: `tests/test_stand_aside.py`, `tests/stand-aside-core.test.cjs`,
`python3 tests/test_stand_aside_browser.py`.
