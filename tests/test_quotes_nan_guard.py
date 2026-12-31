"""/api/quotes must never claim ok:true for a price yfinance couldn't actually give.

fast_info.last_price/previous_close can come back NaN (or inf) for a thinly
traded or newly listed ticker. Before this guard, `if price is None` let a NaN
price through `float()` and `round()` unharmed, and the response quietly
turned it into {"price": null, "ok": true} — contradicting its own "ok" flag
for every caller of this batch quote endpoint.
"""
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import dashboard


class _FakeFastInfo:
    def __init__(self, last_price, previous_close):
        self.last_price = last_price
        self.previous_close = previous_close
        self.day_high = None
        self.day_low = None
        self.last_volume = None


class _FakeTicker:
    _PRICES = {
        "NANPX": (float("nan"), 1.2345),    # yfinance glitch: no real last price
        "INFPX": (float("inf"), 1.0),       # same failure mode, different flavor
        "NANPREV": (1.5, float("nan")),     # previous_close missing, price fine
        "GOODPX": (1.1, 1.0),
    }

    def __init__(self, symbol):
        self._symbol = symbol

    @property
    def fast_info(self):
        last_price, previous_close = self._PRICES[self._symbol]
        return _FakeFastInfo(last_price, previous_close)


class QuotesNanGuardTests(unittest.TestCase):
    def setUp(self):
        dashboard._quote_cache.clear()
        self.client = TestClient(dashboard.app, base_url="http://testserver")

    def _get(self, ticker):
        with patch.object(dashboard, "yf") as fake_yf:
            fake_yf.Ticker.side_effect = _FakeTicker
            response = self.client.get(f"/api/quotes?tickers={ticker}")
        self.assertEqual(response.status_code, 200)
        rows = response.json()
        self.assertEqual(len(rows), 1)
        return rows[0]

    def test_nan_price_reports_ok_false_instead_of_a_contradictory_null_price(self):
        row = self._get("NANPX")
        self.assertEqual(row, {"ticker": "NANPX", "price": None,
                                "change_pct": None, "ok": False, "error": "no price"})

    def test_infinite_price_is_treated_the_same_as_a_missing_one(self):
        row = self._get("INFPX")
        self.assertEqual(row, {"ticker": "INFPX", "price": None,
                                "change_pct": None, "ok": False, "error": "no price"})

    def test_nan_previous_close_still_reports_the_good_price(self):
        row = self._get("NANPREV")
        self.assertEqual(row, {"ticker": "NANPREV", "price": 1.5,
                                "change_pct": 0.0, "ok": True})

    def test_healthy_quote_is_unaffected(self):
        row = self._get("GOODPX")
        self.assertEqual(row, {"ticker": "GOODPX", "price": 1.1,
                                "change_pct": 10.0, "ok": True})


if __name__ == "__main__":
    unittest.main()
