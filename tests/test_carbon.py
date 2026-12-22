import tempfile
import unittest
from pathlib import Path

import numpy as np

from backend.services import carbon


class CarbonTests(unittest.TestCase):
    def setUp(self):
        self._orig = carbon.CONFIG_PATH
        carbon.CONFIG_PATH = Path(tempfile.mkdtemp()) / "carbon.json"

    def tearDown(self):
        carbon.CONFIG_PATH = self._orig

    def test_hand_arithmetic(self):
        self.assertEqual(carbon.emissions_kg(100, 0.5), 50.0)
        r = carbon.calculate(100, "scenario_medium")
        self.assertEqual(r["emissions_kg"], 50.0)

    def test_series_aligned(self):
        s = carbon.series(["a", "b", "c"], [10, 20, 30], "scenario_low")
        self.assertEqual(s["emissions_kg"], [2.0, 4.0, 6.0])
        self.assertAlmostEqual(s["total_emissions_kg"], 12.0)

    def test_rejects_bad_input(self):
        for e, f in [(-1, 0.5), (10, -0.1), (float("nan"), 0.5), (10, float("inf"))]:
            with self.assertRaises(ValueError):
                carbon.emissions_kg(e, f)
        with self.assertRaises(ValueError):
            carbon.series(["a"], [1, 2])

    def test_default_and_persistence(self):
        self.assertEqual(carbon.get_config()["active_id"], "dataset_implied")
        carbon.set_config("custom", custom_factor=0.33, source="test", geography="X", year="2024")
        self.assertAlmostEqual(carbon.active_factor(), 0.33)
        self.assertEqual(carbon.get_config()["active"]["source"], "test")  # read back from disk
        with self.assertRaises(ValueError):
            carbon.set_config("nope")

    def test_dataset_implied_factor_is_documented_fit(self):
        m = carbon.get_config()["active"]
        self.assertGreater(m["fit_r2"], 0.9)
        self.assertIn("empirical", m["type"])

    def test_compare_uses_same_formula(self):
        c = carbon.compare(10, ["scenario_low", "scenario_high"])
        self.assertEqual([r["emissions_kg"] for r in c["scenarios"]], [2.0, 8.0])
