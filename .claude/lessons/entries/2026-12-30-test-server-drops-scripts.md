# Browser tests: a missing button may be a script the test server dropped

- **cue:** a browser suite that passed fails at random on a busy machine: `CH.ready` times out, or a
  button or `window.X` from a `/static/*.js` file is simply not there.
- **lesson:** log Playwright's `requestfailed` before touching the app. `T.serve()` in
  `tests/test_mobile_forest_browser.py` is a `socketserver.TCPServer` with a queue of 5, and the page asks
  for some 60 files at once. Set `socketserver.TCPServer.request_queue_size = 128` before serving, as
  `tests/test_stand_aside_browser.py` does.
- **evidence:** at load 22 on 11 cores, all 6 page loads lost scripts (`net::ERR_CONNECTION_RESET`). With
  the longer queue, `tests/test_stand_aside_browser.py` passed 3 of 3 and 42 of 44 suites passed; the
  other two fail the same way on `origin/main` (`ffmpeg` not installed; the order button grows 1px when
  the web font arrives during `tests/test_ticket_button_browser.py`).
- **confidence:** high for the cause; seen on one Mac only.
