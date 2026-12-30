# Unit tests: splitting the run into groups makes two innocent tests fail

- **cue:** you split `pytest tests` across processes to save time, and `test_prop_mode.py` (notify outbox
  empty) or `test_joel_twin.py` (`assert 6 == 3`) fails, though each passes alone.
- **lesson:** run `scripts/agent_check.sh` whole and by itself. Those tests share module state, so they
  depend on which files ran before them. On a busy machine `test_apex_follow.py` can also miss its deadline.
- **evidence:** the same split failed both tests on untouched `origin/main` (d482d31). Unsplit, 701 passed.
  With 44 browser suites running beside it, one `test_apex_follow.py` test failed; alone it passed 3 of 3.
- **confidence:** high.
