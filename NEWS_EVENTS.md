# News and events (stage 1: US and euro area)

What the trader sees: a news status for the market on the chart (workspace bar on a computer, the
sheet's tab row on a phone), a News and events screen (Simple and Pro), a news note above ORACLE, and
a box on the order ticket when big news is near. Read-only with respect to trading: it never places,
changes or closes an order.

## Switching it on

Off unless `ECON_EVENTS=1` in Render. Optional: `BLS_API_KEY` (free key from the BLS public data API)
fills US CPI, PPI and jobs results automatically; without it the instructor enters them in
Pro → Forecasts. Only an account with the instructor role can enter forecasts and results.

## Where the data comes from (rights are enforced in `econ_events.SOURCES`)

- Calendar: `econ_calendar.json`, built by `scripts/econ_calendar_build.py` from each publisher's own
  schedule (Fed FOMC calendar and its revised 2027 schedule, the 2027 Principal Federal Economic
  Indicators schedule, BLS/BEA pages, the ECB meeting calendar, the ECB statistical calendar for euro
  flash inflation). Runs to 22 Dec 2027: rebuild it each year when the next schedules are out.
  Times marked "usual release time" are the publisher's usual time, not printed on the schedule.
- News: Federal Reserve RSS (monetary policy, speeches, testimony) and the ECB press RSS. ECB items are
  shown as published with the ECB named as the source (its reuse terms), never reworded.
- Reactions: Deriv 1-minute candles at +1, +5, +15 and +60 minutes after each release, for a short list
  of markets (`REACT_MARKETS`); the normal 15-minute move per market and hour from Deriv 15-minute
  candles. A cause is named only when the move is at least twice the normal size.
- Publisher headlines and other countries' data are not in stage 1.

## Coverage

`econ_events.needs()` maps each of the 89 terminal markets to the news it needs. 41 synthetics are left
out (no pause, no warnings). Of the other 48: 5 have their main scheduled news covered, 27 partly, 16
not yet. Nothing shows "all clear" for news it does not cover.

## The trader's rule

Pause before/after big news (default 30/15 min, high impact), and what the ticket does inside it:
warn (default), tick to confirm, or block new orders. Quick Execution cannot ask for a tick, so tick
and block both hold it. Every new order is recorded with the news around it (kept or broken):
server-side for signed-in users (`/api/events/log`), on the device for guests.

## Tests

`tests/test_econ_events.py` (server), `tests/test_events_v1_browser.py` (the app).
