import unittest

import numpy as np

from backend.services import optimization as o, scheduling as s


class OptimizationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sc = s.generate_scenario(11, 10, 2, "random_assumed")
        cls.eq = {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1}

    def test_normalisation_math_and_zero_range(self):
        np.testing.assert_allclose(o.normalize([2, 4, 6], "minmax"), [0, 0.5, 1])
        np.testing.assert_allclose(o.normalize([5, 5, 5], "minmax"), [0, 0, 0])
        np.testing.assert_allclose(o.normalize([5, 5, 5], "zscore"), [0, 0, 0])
        z = o.normalize([1, 2, 3], "zscore")
        self.assertAlmostEqual(float(z.mean()), 0, places=9)
        self.assertAlmostEqual(float(z.std()), 1, places=9)
        with self.assertRaises(ValueError):
            o.normalize([1, 2], "bogus")

    def test_weight_validation(self):
        self.assertAlmostEqual(sum(o.validate_weights({"cost": 3, "risk": 1}).values()), 1.0)
        for bad in ({"cost": -1}, {"cost": 0}, {"speed": 1}, {"cost": float("nan")}):
            with self.assertRaises(ValueError):
                o.validate_weights(bad)

    def test_pareto_correctness(self):
        pts = np.array([[1, 5], [2, 2], [5, 1], [3, 3], [2, 2]], dtype=float)
        # [3,3] is dominated by [2,2]; duplicates [2,2] do not dominate each other
        self.assertEqual(o.pareto_front(pts), [0, 1, 2, 4])

    def test_grid_has_35_simplex_points_summing_to_one(self):
        g = list(o.weight_grid())
        self.assertEqual(len(g), 35)
        self.assertTrue(all(abs(sum(w.values()) - 1) < 1e-9 for w in g))

    def test_selected_is_on_pareto_front_and_minimises_score(self):
        r = o.optimize(self.sc, self.eq)
        self.assertIn(r["selected"]["id"], r["pareto_ids"])
        self.assertEqual(r["selected"]["score"], min(
            o.select(o.build_candidates(self.sc), r["weights"], "minmax")[1].values()))

    def test_objective_direction_single_objective_picks_minimum(self):
        cands = o.build_candidates(self.sc)
        for obj in o.OBJECTIVES:
            r = o.optimize(self.sc, {obj: 1})
            self.assertAlmostEqual(r["selected"]["objectives"][obj], min(c["objectives"][obj] for c in cands))

    def test_deterministic(self):
        a, b = o.optimize(self.sc, self.eq), o.optimize(self.sc, self.eq)
        self.assertEqual(a["selected"]["id"], b["selected"]["id"])
        self.assertEqual(a["pareto_ids"], b["pareto_ids"])

    def test_baseline_is_fifo_on_same_scenario(self):
        r = o.optimize(self.sc, self.eq)
        self.assertEqual(r["baseline_fifo"]["metrics"], s.schedule(self.sc, "FIFO")["metrics"])

    def test_weights_change_the_outcome(self):
        a = o.optimize(self.sc, {"emissions": 1})["selected"]["objectives"]
        b = o.optimize(self.sc, {"risk": 1})["selected"]["objectives"]
        self.assertNotEqual(a, b)

    def test_infeasible_constraint_reported(self):
        sc = s.generate_scenario(2, 8, 1, "random_assumed")
        sc["jobs"][0]["deadline_h"] = 1
        sc["jobs"][0]["duration_h"] = 3
        r = o.optimize(sc, self.eq, max_tardiness=0)
        self.assertIsNone(r["selected"])
        self.assertIn("infeasible", r["message"].lower())

    def test_sensitivity_has_all_objectives(self):
        r = o.optimize(self.sc, self.eq)
        self.assertEqual({x["objective"] for x in r["sensitivity"]}, set(o.OBJECTIVES))

    def test_extended_scenario_and_max_peak_constraint(self):
        sc = s.generate_scenario(seed=4, n_jobs=8, n_machines=2, risk_source="m1_benchmark", use_forecast=True)
        sc["machines"] = [
            {"id": "M0", "status": "MAINTENANCE", "available_from_h": 3, "risk_score": 0.1},
            {"id": "M1", "status": "IDLE", "available_from_h": 0, "risk_score": 0.7},
        ]
        r = o.optimize(sc, self.eq)
        self.assertIsNotNone(r["selected"])
        self.assertEqual(r["n_generated_candidates"], 39)
        self.assertTrue(r["scenario_assumptions"]["forecast_aware"])
        self.assertTrue(r["scenario_assumptions"]["has_machine_risk"])
        self.assertIn("peak_combined_kw", r["selected"]["metrics"])
        for a in r["selected"]["assignments"]:
            if a["machine"] == 0:
                self.assertGreaterEqual(a["start"], 3)
        r_inf = o.optimize(sc, self.eq, max_peak_kw=1.0)
        self.assertIsNone(r_inf["selected"])
        self.assertIn("infeasible", r_inf["message"].lower())

        # Unknown-risk machine must not beat known low-risk machine in optimization
        sc_unk = {
            "n_machines": 2, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "machines": [
                {"id": "M0", "status": "IDLE", "available_from_h": 0, "risk_score": None},
                {"id": "M1", "status": "RUNNING", "available_from_h": 0, "risk_score": 0.05},
            ],
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 50, "deadline_h": 8, "risk": 0.3}],
        }
        r_unk = o.optimize(sc_unk, {"risk": 1})
        self.assertEqual(r_unk["selected"]["assignments"][0]["machine_id"], "M1")
