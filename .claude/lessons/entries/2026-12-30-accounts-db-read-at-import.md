# Unit tests: setting ACCOUNTS_DB inside a test is too late

- **cue:** a test calls `monkeypatch.setenv("ACCOUNTS_DB", ...)`, passes alone, and fails in the full run
  because it finds other tests' users.
- **lesson:** `accounts.DB_PATH` is worked out once, when `accounts` is first imported. In a test use
  `monkeypatch.setattr(accounts, "DB_PATH", ...)` and then `accounts.init()`. Otherwise the rows go into the
  checkout's own `accounts.db`.
- **evidence:** `test_real_accounts_count_members_not_the_instructor` wrote four made-up users there. With
  `setattr` the file's checksum did not change and the full run passed (723).
- **confidence:** high.
