# Stand Aside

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

## Patterns over time

Journal, **Habits**, then **Stood aside**. The Decision DNA panel and each locked entry link to it. It
counts the verdicts already given and never judges an entry again. There is no score, and it says that
more entries is not better.

| Part | What it shows |
|---|---|
| Reasons the app could check | How many were supported. Unknown and personal reasons are counted apart |
| What keeps coming back | A reason the checks often contradict or cannot test, going back in while ARIA is below 7, or one check that is usually missing. From 5 it is an early sign, from 10 it "keeps happening" |
| Waited or traded, by ARIA's score | The same line (7 of 10) asked of both, so skipping good setups shows as clearly as trading weak ones |
| Went back in within an hour | The same market and side opened after standing aside, with ARIA's score both times |
| Month by month | Decisions, checked, supported, and trades opened |

How it is counted:

- The same reason, market, side and timeframe within an hour is one decision, with its first verdict.
- Trades count only from the first Stand Aside, by the time they opened. Open positions are included.
- APEX trades are left out: they are not the trader's own decisions. A waiting order that filled later
  is never "went back in", and its score counts as not known.
- A trade is compared on ARIA's plain score, because a trade does not record which way ARIA pointed.
- Trades are passed in as market, side, time and score. A result cannot reach the counts.
- Filters: dates and pair. The others (wins, setups) would choose trades by result or do not apply.

The rules are in `static/stand-aside-patterns.js`. They run in the browser for everyone, signed in or not,
so there is one copy and no new server route.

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
- The patterns read the latest 500 entries.

## The ten-minute exercise

Learn, then **Trade or stand aside?** Five made-up charts, a try in the real workspace, five different
charts, then the answers. It tests whether someone can name a valid reason to stand aside, or see that
there is none, before and after using the workspace. Paper only. No order is placed.

What keeps it honest:

- Answers are marked by the same rules as a real Stand Aside (`judge`). There is no separate answer key.
- Two charts in each five have no valid reason to wait, so always standing aside scores 1 of 5 and
  never standing aside scores 2 of 5.
- The rules are on every chart, both times. Otherwise scores would rise just because the rules appeared.
- The two sets share no chart but match in kind, checks met, risk and news. Every other person gets
  them the other way round.
- No marks or answers appear until the end. There is one try, and each part is saved once.
- The workspace step uses the real sheet and real checks, marked "Practice". It saves nothing to the
  Journal and ends after one verdict. On a real or demo account it asks the trader to switch to Paper.

What the instructor sees (account menu, **See totals**):

- People with an account here, those approved to sign in, and how many started, finished the first five,
  tried the workspace and completed it. Each is its own count.
- Averages before and after, for the same people, only those who said the checks were new to them, and
  only from 5 completions. How many finished in under two minutes is shown too.
- No names and no single person's answers.

Limits:

- A higher second score means someone matched more reasons to the rules on made-up charts. There is no
  comparison group, so it cannot show the workspace caused it, or that anyone trades better.
- Signed out, it stays on the device and is never counted.
- "Tried the workspace" is the browser's word that a verdict was shown.
- Academy sign-ups who have never opened PROTrader are not visible here.

The charts and rules are in `static/stand-aside-exercise.json`, read by the browser
(`static/stand-aside-exercise.js`) and the server (`stand_aside_exercise.py`). Change a chart and its
`version` must change too, so old and new results are never averaged together.

Tests: `tests/test_stand_aside.py`, `tests/test_stand_aside_exercise.py`, `tests/stand-aside-core.test.cjs`,
`tests/stand-aside-patterns.test.cjs`, `tests/stand-aside-exercise.test.cjs`,
`python3 tests/test_stand_aside_browser.py`, `python3 tests/test_stand_aside_exercise_browser.py`.
