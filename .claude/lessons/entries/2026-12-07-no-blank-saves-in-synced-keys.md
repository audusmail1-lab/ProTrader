# Synced storage: write only when the user changes something

- **cue:** a module saves to a localStorage key that the ACCOUNT module syncs (any key
  in `DOCS` in `protrader_mobile.html`), or adds a new synced key.
- **lesson:** never write a default or blank state on load. ACCOUNT treats any
  non-empty synced key as "this browser has its own work" and asks a fresh browser
  "Which workspace should this account use?". Answering "this device" could push
  blank data over the account's. Check: load the app in a fresh browser, sign in,
  and confirm no dialog appears and no synced key was written.
- **evidence:** `static/lesson-practice.js` `mount()` ended with `save()`, writing a
  blank lesson. `tests/test_account_paper_choice_browser.py` failed from 7f8149e
  (bisected) and passes with `save(false)`; `tests/lesson-practice.test.cjs`
  "opening the app stores nothing…" fails without the fix and passes with it.
- **confidence:** high: bisected, reproduced, fixed, regression-tested.
