# Single worker: no network or disk waits under a lock or on the event loop

- **cue:** a server handler or hook in this one-worker app sends a push or Telegram
  message, calls a broker, or touches SQLite.
- **lesson:** decide under the lock, queue the work, send it from a thread; run
  SQLite and `requests` through `run_in_threadpool` (`notify.py` `_outbox`,
  `accounts.py`).
- **evidence:** bec9f52; `tests/test_notify_watcher.py` checks that delivery leaves
  the lock before any network call.
- **confidence:** medium: the stall was found by reading the code and the fix is
  tested, but no stall was ever observed in production logs.
