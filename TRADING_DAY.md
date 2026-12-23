# The trading day

What the trader sees: a Today card at the top of the desktop panel (a "Day" chip above the phone's
bottom bar), a page with five tabs (Today, My limits, Playbook, Reviews, Connections), a playbook
checklist that ticks itself on the order ticket, a Plan tab beside the chart (the active playbook with
one score for the market on screen), and a card that speaks when a ticket trade closes and opens into
the full review (`TRADE_REVIEW.md`).

| File | What it holds |
|---|---|
| `static/day-core.js` | The rules and sums, no screen code. Runs in node for tests |
| `static/day-v1.js`, `static/day-v1.css` | The card, page, Plan tab, close card, workspace messages, ticket lines (`window.TDAY`) |
| `trading_day.py` | The server copy of the limits, day records, `/api/day/*`, `/var/data/day.db` (`DAY_DB`) |
| `tests/fixtures/day_limits.json` | Limit cases run by **both** sides: change a rule in both files or the tests fail |

## What it may do to an order

- It can only hold a **new** order from the ticket or Quick's Protected mode, only when a limit the
  trader set is reached and they chose to be held. It never holds a close or a protective change.
- On cTrader the server asks too (`register_day_hooks` in `ctrader_trade.py`, at `/review` and `/send`).
  If the limits store fails, the trade goes through: the house limits (1%, 2%, 3%, three losses) still apply.
- **Quick Direct is never asked, held or slowed.** `/quick` does not call the gate and a test says so.
  A Direct trade past a limit is written down after it is sent. The owner asked for this (22 Dec 2026).
- Optional safety stop for Direct (Quick settings, off until switched on): after a cTrader fill with no
  stop, the server adds one wide stop at the chosen % of equity. One attempt, never touches a stop
  already there, and a failure is only audited. On paper it rides with the order. Not offered on MT5.

## Rules worth knowing

- A tighter limit counts now, a looser one tomorrow. A change can be undone for ten minutes, not once
  a limit is reached. A loss or profit limit touched once stays reached for that day.
- Trades a day follow the trader's own midnight. On cTrader the money limits follow cTrader's UTC day,
  the same day the house limits use.
- A day is kept when the trader prepared, broke no rule and reviewed every closed trade. A prepared day
  with no setup counts. Profit never does. Seven kept days earn one freeze.
- "Prepared" ticks itself only from what the app saw (news opened, playbook read, five seconds on 1H or
  higher). A step the trader ticks by hand says so.
- What is not known is shown as unknown: commission comes only from the trader's own closed trades.
- Scores (`DAYCORE.scores`): Process and Results replaced the single Edge Score, which gave one lucky
  win 99. Nothing before 30 trades, provisional until 100.
- MT5 trades count toward limits but are not in reviews (the journal does not hold them).

## The workspace speaks up

- `tell()` shows one short message at a time: the start of the day, a filled ticket order (risk and the
  playbook's own next line), 1R reached (only when the playbook says something about 1R), big news within
  15 minutes on a market that is open, 70% of the loss limit used, and "Done for today?".
- Never in Quick mode, never over a page the trader opened, never beside the close card, each at most
  once a day. "Speak up at the right moments" in Today turns them off.
- They state what is known and repeat the trader's own words. They never suggest a trade.

## The Plan tab

- Steps are ticked by hand per market and used up by the order they led to; they stay on the device.
  Rules share their ticks with the order ticket. While a trade is open on that market the score is the
  one the trade was entered with, and the plan opens at "Once you are in".
- "I have read my plan" stamps the time and ticks the morning step.
