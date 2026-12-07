# Editing one level must not resend a stale copy of the other

- **cue:** a UI edits one field of a record that a background path (a debounced sync,
  a server watcher, a broker) also holds and can act on.
- **lesson:** write only the fields the user changed, sync them immediately, and have
  the acting side record which value it acted on so a superseded action can be
  rejected (`protrader_mobile.html` LEVELS/NOTIFY, `notify.py` `_paper_sync`).
- **evidence:** reported bug "closed at a different level from the TP I dragged it
  to"; root cause was a draft snapshot rewriting the old target plus a server close
  on stale levels. Fixed in 4159c04; `tests/test_position_updates_browser.py`
  (7 checks) fails before and passes after.
- **confidence:** high: reproduced, fixed, regression-tested.
