# Which playbook setups are worth taking?

29 Dec 2026. Rules were written before results: `PROTOCOL.md` (its log lists every look at the data). Programs as run: `as_run/`.
R = the amount risked on one trade. "±" and ranges are 95%, by week blocks. All results are after Deriv's spread and swap.

## Answer
| | All setups | What the score picks |
|---|---|---|
| **BTC/USD 1m, Jan 2024 to Nov 2026, never seen before (exchange prices)** | −0.009R (25,295) | **+0.047R ±0.044** (5,595, 29.3% won at 2.6R) |
| same rule on Deriv's own candles, 2026 | −0.047R (8,676) | +0.042R ±0.075 (1,714) |
| Difference | | +0.056R [0.019, 0.094] and +0.090R [0.022, 0.156] |

By year: 2024 +0.100, 2025 −0.023, 2026 +0.055. One trade at a time: 4,654 trades, +203R, worst fall 102R, longest losing run 24, 69% of months up.
At a 1R target there is nothing (+0.003R). The edge is small and lives on the wide target.

- **Spread decides.** 0.3 bp (Deriv, about $1.50) works. 0.6 bp: +0.019R. 1 bp: −0.016R. 2 bp: −0.10R. On cTrader check the spread first.
- Entering up to 12 minutes late is fine, if the stop was not touched and price moved less than a third of the stop.

## What does not work
- The bare playbooks (BOS + Order Block, Liquidity Sweep, FVG) on 19 markets, 1m to 4h, 2013 to 2023: about zero before costs. What is lost is the spread.
- The A+/B/C grade that was live on 28 Dec: 35,000 setups, A+ won 29.1%, B 28.8 to 29.1%, C 28.7 to 28.8%. Removed.
- The same learning method on gold, silver, indices and ten currency pairs: skill too small to pay the spread. Bitcoin on 5m and slower, Ether: nothing usable.
- Volatility indices are random by design. The spread is the only thing to choose there.

## What the app does
- Any market: a setup whose spread is over 10% of its stop is held back. Gold on 1m goes from −0.53R to −0.04R a trade by this alone.
- BTC/USD 1m, plans built like the two templates: `static/plan-score.js` weighs the setup once, at the close that finished it. 42 clues, 240 small trees (`static/plan-score-btc.json`). Taken when score minus spread share is above 0.054.
- "Best only" off shows everything. "Put it on my ticket anyway" is always there. Nothing is ever sent or blocked.

## Keep it honest
- The grade is saved with each trade (`plan.grade`). Compare strong with passed-on after 300 closed trades.
- Relearn every half year (`as_run/export.py`), next in July 2027. Do not reopen 2024 to 2026 with new settings: that was the only clean test.
- Stop using the score if strong setups are below zero over 1,000 trades.
