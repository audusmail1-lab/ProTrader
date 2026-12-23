# The trade review and its replay

One screen for a closed trade: what happened (left), the replay on a real chart, and a short numbered
review that saves as you tap. Opened from the close card, Today, the journal and the trade history.

| File | What it holds |
|---|---|
| `static/replay-core.js` | The sums, no screen code: candles, fills, best and worst, what came after. Runs in node |
| `static/trade-review-v1.js`, `.css` | Prices, the player (`TREV.Player`, also in the journal's panel), the review (`window.TREV`) |
| `ctrader_trade.py` `/bars` | The broker's own candles, read-only, own account only, 20 a minute |
| `journal_store.py` `clean_note` | The answers: `follow, grade, exec, why, tags, note, playbookId, checkedRules, noBook, feelIn, feelOut, done` |

## Why the replay can be trusted

- It is built from the finest prices that fit: every tick for short trades, one-minute candles for longer
  ones. A candle still forming shows only what had happened by then.
- A fill sits at its own minute **inside** its candle, not on the next one.
- Best and worst count only rows that lie wholly between the entry and the exit. When the app watched a
  paper trade while it was open, those tracked prices are used instead (`tracked`).
- What came after is looked at for as long as the trade lasted, between one and eight hours. When one
  candle holds both the stop and the target, the order is unknown and nothing is said.
- Deriv answers 2,000 rows at a time and nothing for a closed Sunday, so `deriv()` reads in parts.
- cTrader trades use the broker's candles. Under a minute there are none, so Deriv's ticks are used only
  if the fill lies on Deriv's price; otherwise the broker's one-minute candles are shown.
- The line under "Trade replay" always says where the prices came from.

## Rules worth knowing

- Sentences state facts, never a verdict on the trader and never advice.
- Feelings are asked about only after the trader switches them on. They are stripped from what an
  instructor sees (`mentor_student_detail`) and are not sent to any model.
- The day's process (Prepared, Protected, Traded your plan, Journaled, Reviewed) is ticked only where it
  is true: `TDAY.process()`.
- The practice Replay in the toolbar (`REPLAY` in the page) is a different thing and no longer opens
  closed trades.

Tests: `tests/replay-core.test.cjs`, `tests/test_trade_review_browser.py`, `BarsTests` in
`tests/test_ctrader_trade.py`. Built 23 Dec 2026.
