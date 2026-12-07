# A test that passes alone but fails in the full run is an isolation bug

- **cue:** one test fails only when run with other modules.
- **lesson:** find the shared state (env var, module global, store) and isolate it
  per test; never change the assertion. `tests/conftest.py` now restores the
  environment around every test.
- **evidence:** 63c704a: another module's import set `SENTINEL_ADMIN_KEY` and broke
  `test_logout_and_instructor_is_sentinel_owner`.
- **confidence:** high.
