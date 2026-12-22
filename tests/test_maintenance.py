import unittest

import numpy as np

from backend.services import maintenance as m


class MaintenanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.b = m.get_bundle()
        cls.df = m.load_ai4i()

    def test_no_leakage_columns_in_features(self):
        for c in m.LEAKY + m.IDS + [m.TARGET]:
            self.assertNotIn(c, m.FEATURES)
        self.assertEqual(list(m.engineer(self.df).columns), m.FEATURES)

    def test_splits_disjoint_stratified(self):
        tr, va, te = m.split(self.df)
        self.assertEqual(len(set(tr) & set(va)) + len(set(tr) & set(te)) + len(set(va) & set(te)), 0)
        self.assertEqual(len(tr) + len(va) + len(te), len(self.df))
        rates = [self.df.loc[i, m.TARGET].mean() for i in (tr, va, te)]
        self.assertLess(max(rates) - min(rates), 0.01)

    def test_metrics_present_and_sane(self):
        for name, r in self.b["comparison"].items():
            t = r["test"]
            for k in ("precision", "recall", "f1", "roc_auc", "pr_auc", "confusion_matrix"):
                self.assertIn(k, t)
            cm = t["confusion_matrix"]
            self.assertEqual(sum(cm.values()), t["n"])
            self.assertEqual(cm["tp"] + cm["fn"], t["positives"])
        self.assertGreater(self.b["comparison"][self.b["model_name"]]["test"]["roc_auc"], 0.9)

    def test_selection_uses_validation_not_test(self):
        best = max(self.b["comparison"], key=lambda n: self.b["comparison"][n]["validation"]["pr_auc"])
        self.assertEqual(best, self.b["model_name"])

    def test_reproducible(self):
        b2 = m.train(save=False)
        self.assertEqual(b2["model_name"], self.b["model_name"])
        self.assertEqual(b2["comparison"][b2["model_name"]]["test"], self.b["comparison"][self.b["model_name"]]["test"])

    def test_predict_schema_and_ranges(self):
        ok = {"Type": "M", "Air temperature [K]": 300, "Process temperature [K]": 310,
              "Rotational speed [rpm]": 1500, "Torque [Nm]": 40, "Tool wear [min]": 100}
        r = m.predict(ok)
        self.assertTrue(0 <= r["probability"] <= 1)
        self.assertEqual(len(r["explanation"]), 6)
        self.assertLess(r["probability"], 0.2)
        for bad in ({**ok, "Type": "X"}, {**ok, "Torque [Nm]": -5}, {**ok, "Tool wear [min]": None},
                    {k: v for k, v in ok.items() if k != "Torque [Nm]"}):
            with self.assertRaises(ValueError):
                m.predict(bad)

    def test_worn_overloaded_machine_is_high_risk(self):
        r = m.predict({"Type": "L", "Air temperature [K]": 300, "Process temperature [K]": 309.5,
                       "Rotational speed [rpm]": 1300, "Torque [Nm]": 65, "Tool wear [min]": 230})
        self.assertEqual(r["risk_class"], "HIGH")
