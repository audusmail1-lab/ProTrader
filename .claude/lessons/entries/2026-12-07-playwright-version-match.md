# Browser tests: match Python Playwright to the preinstalled browser

- **cue:** a Playwright script fails with "Executable doesn't exist at
  /opt/pw-browsers/...-NNNN".
- **lesson:** install the Python Playwright version equal to the preinstalled Node
  Playwright (`scripts/agent_check.sh` does it). Do not symlink browser builds or
  run `playwright install`.
- **evidence:** pip installed 1.65.3, which wanted build 1255; the container had
  1243. `pip install playwright==1.63.0` fixed it and
  `tests/test_position_updates_browser.py` passed. The October workaround
  (symlinking one build's files under another build's path) also ran, but
  depended on the two builds being compatible.
- **confidence:** high for the fix; the symlink verdict is `confounded`.
