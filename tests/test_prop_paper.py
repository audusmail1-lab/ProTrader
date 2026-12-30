"""A practice prop challenge is counted in the page by the server's own rules (static/prop-paper.js).

The page is checked against tests/fixtures_prop_paper.json by tests/prop-paper.test.cjs. Here the same file is checked against the engine,
so neither side can change on its own."""
from __future__ import annotations

import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import make_prop_paper_fixtures as fixtures  # noqa: E402
import prop_presets  # noqa: E402
from prop_store import PropStore  # noqa: E402


def test_the_engine_still_gives_the_answers_the_page_is_held_to():
    with open(fixtures.OUT) as fh:
        cases = json.load(fh)
    assert len(cases) >= 150
    for i, case in enumerate(cases):
        assert json.loads(json.dumps(fixtures.engine_answer(case))) == case["expect"], (
            f"history {i}: the engine's rules changed. If that is meant, run tests/make_prop_paper_fixtures.py and bring static/prop-paper.js along.")


def test_the_rules_the_page_starts_from_are_the_servers():
    with open(fixtures.RULES) as fh:
        assert json.load(fh) == fixtures.deciding_rules(), (
            "a firm's rules changed. If that is meant, run tests/make_prop_paper_fixtures.py and change DEFAULT_PRESETS in static/prop-mode-v1.js too.")


def test_an_attempt_is_kept_on_the_account_and_changes_no_rule():
    with tempfile.TemporaryDirectory() as tmp:
        store = PropStore(os.path.join(tmp, "p.db"))
        acct = store.create_account("u1", {"preset_id": "FTMO_2STEP_STANDARD", "initial_balance": 100_000.0, "broker_type": "paper_practice",
                                           "rules_config": prop_presets.get_preset("FTMO_2STEP_STANDARD")})
        before = store.enrich_account(acct)["resolved_rules"]
        ended = {"since": 1_798_560_000_000, "t": 1_798_563_600_000, "kind": "daily"}
        kept = store.update_account("u1", acct["id"], {"rules_config": {"paper_ended": ended}})
        assert kept["rules_config"]["paper_ended"] == ended and kept["rules_config"]["phases"]          # added to, not replaced
        again = store.update_account("u1", acct["id"], {"rules_config": {"paper_since": 1_798_570_000.5, "paper_ended": None}, "is_breached": False, "status": "safe"})
        assert (again["rules_config"]["paper_since"], again["rules_config"]["paper_ended"]) == (1_798_570_000.5, None)
        assert store.enrich_account(again)["resolved_rules"] == before
        assert store.update_account("u2", acct["id"], {"rules_config": {"paper_since": 1}}) is None        # nobody else's to change
