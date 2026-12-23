"""Offline regression for /api/chart's Stochastic %D: it must be the %K
line's own 3-period SMA (the standard definition), not an independent
oscillator computed from Close's rolling range. No network requests."""
import os
import sys
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dashboard


def wicked_candles(n=200, seed=1):
    """OHLC with wicks much wider than the close-to-close range, so a
    High/Low-based oscillator and a Close-only one would visibly diverge
    if %D were (wrongly) computed from Close alone instead of from %K."""
    rng = np.random.default_rng(seed)
    close = 100 + np.cumsum(rng.standard_normal(n) * 0.2)
    open_ = close - rng.standard_normal(n) * 0.05
    high = np.maximum(open_, close) + 2.0 + rng.random(n) * 1.0
    low = np.minimum(open_, close) - 2.0 - rng.random(n) * 1.0
    index = pd.date_range("2026-01-01", periods=n, freq="1h", tz="UTC")
    df = pd.DataFrame(
        {"Open": open_, "High": high, "Low": low, "Close": close,
         "Volume": np.full(n, 1000.0)},
        index=index,
    )
    df["Returns"] = df["Close"].pct_change()
    return df


class StochDMatchesStochKTests(unittest.TestCase):
    def fetch_chart(self, raw, candles=80):
        with patch.object(dashboard.bot, "fetch_data", return_value=raw):
            return dashboard.chart_data("TESTX", candles=candles, interval="1h", before=0)

    def test_stoch_d_is_the_three_period_sma_of_stoch_k(self):
        result = self.fetch_chart(wicked_candles())
        k = pd.Series(result["stoch_k"], dtype=float)
        d = pd.Series(result["stoch_d"], dtype=float)
        expected_d = k.rolling(3).mean()

        mask = expected_d.notna() & d.notna()
        self.assertGreater(mask.sum(), 50, "most of the window should have a defined %D")
        # Loose enough to absorb %K's own 2dp rounding before the SMA.
        np.testing.assert_allclose(d[mask].to_numpy(), expected_d[mask].to_numpy(), atol=0.02)

    def test_stoch_d_is_not_the_old_close_only_oscillator(self):
        # Regression guard: the previous formula (rolling min/max of Close,
        # not %K's own SMA) diverged from the correct value by double-digit
        # points on data with real High/Low wicks. Make sure that gap is gone.
        raw = wicked_candles()
        result = self.fetch_chart(raw)
        k = pd.Series(result["stoch_k"], dtype=float)
        d = pd.Series(result["stoch_d"], dtype=float)
        expected_d = k.rolling(3).mean()
        mask = expected_d.notna() & d.notna()
        max_diff = (d[mask] - expected_d[mask]).abs().max()
        self.assertLess(max_diff, 0.1)

    def test_stoch_k_and_stoch_d_lengths_match_requested_candles(self):
        for candles in (10, 35, 80):
            with self.subTest(candles=candles):
                result = self.fetch_chart(wicked_candles(), candles=candles)
                self.assertEqual(len(result["stoch_k"]), candles)
                self.assertEqual(len(result["stoch_d"]), candles)

    def test_flat_market_reports_none_instead_of_nan(self):
        # High == Low for every bar: %K's denominator is zero everywhere,
        # so both series must come back as null, never NaN (which is not
        # valid JSON and would fail res.json() on the client).
        n = 70  # enough bars to clear calculate_indicators()'s 50-bar warmup
        index = pd.date_range("2026-01-01", periods=n, freq="1h", tz="UTC")
        flat = pd.DataFrame(
            {"Open": [100.0] * n, "High": [100.0] * n, "Low": [100.0] * n,
             "Close": [100.0] * n, "Volume": [1000.0] * n},
            index=index,
        )
        flat["Returns"] = flat["Close"].pct_change()
        result = self.fetch_chart(flat, candles=n)
        self.assertTrue(all(v is None for v in result["stoch_k"]))
        self.assertTrue(all(v is None for v in result["stoch_d"]))


if __name__ == "__main__":
    unittest.main()
