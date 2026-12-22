import unittest

import pandas as pd

from backend.services import energy as e


class EnergyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.df = e.load_steel()
        cls.f = e.fit_all()

    def test_validation_report(self):
        v = e.validate()
        self.assertTrue(v["sorted"])
        self.assertEqual((v["duplicate_timestamps"], v["irregular_intervals"], v["missing_values"]), (0, 0, 0))
        self.assertEqual(v["interval"], "15 min")

    def test_no_target_or_leaky_columns_in_features(self):
        for bad in ("Usage_kWh", "Load_Type", "CO2", "NSM", "Lagging", "Leading"):
            self.assertFalse(any(bad in f for f in e.FEATURES))

    def test_all_lags_at_least_one_day(self):
        import re
        lags = [int(re.search(r"lag_(\d+)", f).group(1)) for f in e.FEATURES if "lag_" in f]
        self.assertTrue(all(l >= e.MIN_LAG for l in lags))

    def test_future_row_features_use_only_observed_data(self):
        """Changing a *future* target value must not change any forecast feature."""
        last = self.df["date"].iloc[-1]
        fut = pd.DataFrame({"date": [last + e.STEP * (i + 1) for i in range(96)], e.TARGET: float("nan")})
        a = pd.concat([self.df[["date", e.TARGET]], fut], ignore_index=True)
        b = a.copy()
        b.loc[b.index[-96:], e.TARGET] = 99999.0
        pd.testing.assert_frame_equal(e.make_features(a).iloc[-96:], e.make_features(b).iloc[-96:])

    def test_chronological_splits(self):
        d, sl = self.f["dates"], self.f["slices"]
        self.assertLess(d.iloc[sl["train"].stop - 1], d.iloc[sl["validation"].start])
        self.assertLess(d.iloc[sl["validation"].stop - 1], d.iloc[sl["test"].start])

    def test_forecast_is_after_data_and_regular(self):
        fc = e.forecast(96)
        ts = pd.to_datetime(fc["timestamps"])
        self.assertEqual(ts[0], self.df["date"].iloc[-1] + e.STEP)
        self.assertTrue((ts[1:] - ts[:-1] == e.STEP).all())
        self.assertEqual(len(fc["predicted"]), 96)
        self.assertTrue(all(l <= p <= u for l, p, u in zip(fc["lower"], fc["predicted"], fc["upper"])))
        self.assertNotIn("actual", fc)
        self.assertIn("future", fc["label"])

    def test_evaluation_series_is_labelled_heldout_and_in_past(self):
        ev = e.evaluation_series(2)
        self.assertIn("NOT a future", ev["label"])
        self.assertLessEqual(pd.Timestamp(ev["timestamps"][-1]), self.df["date"].iloc[-1])
        self.assertEqual(len(ev["actual"]), len(ev["predicted"]))

    def test_beats_or_reports_baseline_honestly(self):
        res = self.f["results"]
        self.assertIn("naive_same_time_yesterday", res)
        best = self.f["best"]
        self.assertEqual(best, min(res, key=lambda k: res[k]["validation"]["mae_kwh"]))

    def test_interval_coverage_is_calculated(self):
        self.assertTrue(0.6 < self.f["test_coverage_80"] <= 1.0)

    def test_horizon_limits(self):
        for h in (0, 97):
            with self.assertRaises(ValueError):
                e.forecast(h)

    def test_heatmap_shape(self):
        h = e.heatmap()
        self.assertEqual((len(h["values"]), len(h["values"][0])), (7, 24))

    def test_hourly_forecast_aggregates_four_15min_steps(self):
        fc = e.forecast(96)
        hf = e.hourly_forecast(24)
        self.assertEqual(len(hf["hourly_kwh"]), 24)
        for h in range(24):
            self.assertAlmostEqual(hf["hourly_kwh"][h], sum(fc["predicted"][4 * h:4 * h + 4]), places=6)
            self.assertAlmostEqual(hf["lower_kwh"][h], sum(fc["lower"][4 * h:4 * h + 4]), places=6)
            self.assertAlmostEqual(hf["upper_kwh"][h], sum(fc["upper"][4 * h:4 * h + 4]), places=6)
        with self.assertRaises(ValueError):
            e.hourly_forecast(25)
