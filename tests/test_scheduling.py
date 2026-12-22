import copy
import unittest

from backend.services import carbon, scheduling as s


def tiny():
    return {"n_machines": 1, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "jobs": [{"id": "A", "duration_h": 2, "power_kw": 100, "deadline_h": 10, "risk": 0.1},
                     {"id": "B", "duration_h": 3, "power_kw": 50, "deadline_h": 10, "risk": 0.9}]}


class SchedulingTests(unittest.TestCase):
    def test_metric_arithmetic_hand_check(self):
        r = s.schedule(tiny(), "FIFO")
        m = r["metrics"]
        self.assertEqual(m["makespan_h"], 5)
        self.assertAlmostEqual(m["total_energy_kwh"], 100 * 2 + 50 * 3)
        self.assertAlmostEqual(m["total_cost"], 350 * 0.1)
        self.assertAlmostEqual(m["total_emissions_kg"], 350 * 0.5)
        self.assertAlmostEqual(m["risk_exposure"], 0.1 * 2 + 0.9 * 5)
        self.assertAlmostEqual(m["utilization"], 1.0)

    def test_risk_policy_reorders_and_reduces_exposure(self):
        a, b = s.schedule(tiny(), "FIFO")["metrics"], s.schedule(tiny(), "RISK_AWARE")["metrics"]
        self.assertLess(b["risk_exposure"], a["risk_exposure"])

    def test_policies_use_identical_scenario_and_do_not_mutate(self):
        sc = s.generate_scenario(5, 10, 2, "random_assumed")
        before = copy.deepcopy(sc)
        c = s.compare(sc)
        self.assertEqual(sc, before)
        self.assertEqual([r["policy"] for r in c["runs"]], s.POLICIES)
        energies = {round(r["metrics"]["total_energy_kwh"], 6) for r in c["runs"]}
        self.assertEqual(len(energies), 1)  # same work done by every policy

    def test_no_overlap_and_all_jobs_scheduled(self):
        sc = s.generate_scenario(3, 15, 3, "random_assumed")
        for p in s.POLICIES:
            r = s.schedule(sc, p)
            self.assertEqual(len(r["assignments"]), 15)
            by_m = {}
            for a in r["assignments"]:
                by_m.setdefault(a["machine"], []).append((a["start"], a["end"]))
            for iv in by_m.values():
                iv.sort()
                for (s1, e1), (s2, e2) in zip(iv, iv[1:]):
                    self.assertLessEqual(e1, s2)

    def test_deterministic(self):
        sc = s.generate_scenario(9, 12, 2, "random_assumed")
        self.assertEqual(s.schedule(sc, "COMBINED"), s.schedule(sc, "COMBINED"))
        self.assertEqual(s.generate_scenario(9, 12, 2, "random_assumed"), s.generate_scenario(9, 12, 2, "random_assumed"))

    def test_infeasible_deadline_reported_not_hidden(self):
        sc = tiny()
        sc["jobs"][0]["deadline_h"] = 1  # shorter than its 2h duration
        r = s.schedule(sc, "FIFO")
        self.assertTrue(any(i["job_id"] == "A" for i in r["infeasible"]))
        self.assertGreater(r["metrics"]["total_tardiness_h"], 0)
        self.assertEqual(r["metrics"]["late_jobs"], 1)

    def test_carbon_policy_not_worse_than_fifo_when_slack(self):
        sc = tiny()
        sc["carbon_profile"] = [2.0] * 8 + [0.5] * 8 + [2.0] * 8
        sc["jobs"][0]["deadline_h"] = sc["jobs"][1]["deadline_h"] = 20
        self.assertLess(s.schedule(sc, "CARBON_AWARE")["metrics"]["total_emissions_kg"],
                        s.schedule(sc, "FIFO")["metrics"]["total_emissions_kg"])

    def test_emissions_use_canonical_carbon_function(self):
        r = s.schedule(tiny(), "FIFO")
        a = r["assignments"][0]
        self.assertAlmostEqual(a["emissions_kg"], carbon.emissions_kg(a["energy_kwh"], 0.5))

    def test_invalid_scenarios(self):
        bad = []
        x = tiny(); x["jobs"] = []; bad.append(x)
        x = tiny(); x["n_machines"] = 0; bad.append(x)
        x = tiny(); x["jobs"][0]["duration_h"] = 0; bad.append(x)
        x = tiny(); x["jobs"][1]["id"] = "A"; bad.append(x)
        x = tiny(); x["jobs"][0]["risk"] = 1.5; bad.append(x)
        x = tiny(); x["price_profile"] = [1.0] * 5; bad.append(x)
        for sc in bad:
            with self.assertRaises(ValueError):
                s.schedule(sc, "FIFO")
        with self.assertRaises(ValueError):
            s.schedule(tiny(), "NOPE")

    def test_m1_risk_source_connects_to_module_1(self):
        sc = s.generate_scenario(1, 6, 2, "m1_benchmark")
        self.assertTrue(all(0 <= j["risk"] <= 1 for j in sc["jobs"]))
        self.assertIn("Module 1", sc["labels"]["risk"])

    def test_machine_availability_and_blocked_intervals_respected(self):
        sc = tiny()
        sc["n_machines"] = 2
        sc["machines"] = [
            {"id": "M0", "status": "MAINTENANCE", "available_from_h": 6, "blocked_intervals": [[0, 6]], "risk_score": 0.1},
            {"id": "M1", "status": "IDLE", "available_from_h": 0, "blocked_intervals": [[2, 4]], "risk_score": 0.1},
        ]
        for pol in s.POLICIES:
            r = s.schedule(sc, pol)
            for a in r["assignments"]:
                if a["machine"] == 0:
                    self.assertGreaterEqual(a["start"], 6)
                else:
                    self.assertTrue(a["end"] <= 2 or a["start"] >= 4)

    def test_machine_risk_aware_prefers_lower_risk_machine(self):
        sc = {
            "n_machines": 2, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "machines": [
                {"id": "M0", "status": "RUNNING", "available_from_h": 0, "risk_score": 0.9},
                {"id": "M1", "status": "RUNNING", "available_from_h": 0, "risk_score": 0.05},
            ],
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 50, "deadline_h": 8, "risk": 0.4}],
        }
        r = s.schedule(sc, "RISK_AWARE")
        self.assertEqual(r["assignments"][0]["machine_id"], "M1")
        self.assertAlmostEqual(r["metrics"]["job_risk_exposure"], 0.4 * 2)
        self.assertAlmostEqual(r["metrics"]["machine_risk_exposure"], 0.05 * 2)

    def test_unknown_machine_risk_not_coerced_to_zero(self):
        sc = {
            "n_machines": 2, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "machines": [
                {"id": "M0", "status": "IDLE", "available_from_h": 0, "risk_score": None},
                {"id": "M1", "status": "RUNNING", "available_from_h": 0, "risk_score": 0.05},
            ],
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 50, "deadline_h": 8, "risk": 0.3}],
        }
        r = s.schedule(sc, "RISK_AWARE")
        # Known low-risk M1 (0.05) should be preferred over unknown M0 (not coerced to 0.0)
        self.assertEqual(r["assignments"][0]["machine_id"], "M1")
        # If forced onto unknown-risk M0, risk_score remains None and machine_risk_exposure is None
        sc["machines"][1]["available_from_h"] = 10
        r2 = s.schedule(sc, "FIFO")
        self.assertIsNone(r2["assignments"][0]["machine_risk_score"])
        self.assertIsNone(r2["metrics"]["machine_risk_exposure"])
        self.assertEqual(r2["metrics"]["unknown_machine_risk_jobs"], 1)

    def test_forecast_aware_peak_demand_and_violation_reporting(self):
        bg = [60.0] * 4 + [10.0] * 20
        sc = {
            "n_machines": 1, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "background_load_kw": bg, "demand_limit_kw": 80.0, "peak_penalty_weight": 1.0,
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 50.0, "deadline_h": 8, "risk": 0.2}],
        }
        r_comb = s.schedule(sc, "COMBINED")
        self.assertGreaterEqual(r_comb["assignments"][0]["start"], 4)
        self.assertAlmostEqual(r_comb["metrics"]["peak_combined_kw"], 60.0)
        self.assertFalse(r_comb["metrics"]["demand_limit_exceeded"])

        # Force infeasible demand limit -> explicit violation reported
        sc["demand_limit_kw"] = 40.0
        r_viol = s.schedule(sc, "FIFO")
        self.assertTrue(r_viol["metrics"]["demand_limit_exceeded"])
        self.assertGreater(len(r_viol["demand_violations"]), 0)

    def test_twin_snapshot_scenario_and_carbon_refresh(self):
        from backend.services import twin
        twin.initialize({"seed": 7})
        twin.get_sim().run(5)
        sc = s.generate_scenario(seed=3, n_jobs=6, source="twin", use_forecast=True)
        self.assertEqual(sc["source"], "twin")
        self.assertEqual(sc["n_machines"], 5)
        self.assertEqual(len(sc["background_load_kw"]), 24)
        orig_cfg = carbon.get_config()
        try:
            carbon.set_config("scenario_high")
            # Existing scenario keeps its snapshotted factor until explicitly refreshed
            r_old = s.schedule(sc, "FIFO")
            sc_ref = s.refresh_carbon(sc)
            r_new = s.schedule(sc_ref, "FIFO")
            self.assertNotAlmostEqual(r_old["metrics"]["total_emissions_kg"], r_new["metrics"]["total_emissions_kg"])
        finally:
            if orig_cfg["active_id"] == "custom":
                carbon.set_config("custom", custom_factor=orig_cfg["active"]["factor_kg_per_kwh"],
                                  source=orig_cfg["active"]["source"], geography=orig_cfg["active"]["geography"],
                                  year=orig_cfg["active"]["year"])
            else:
                carbon.set_config(orig_cfg["active_id"])

    def test_invalid_machine_and_demand_inputs(self):
        sc = tiny()
        sc["machines"] = [{"id": "M0", "status": "UNAVAILABLE"}]
        with self.assertRaises(ValueError):
            s.schedule(sc, "FIFO")
        sc2 = tiny()
        sc2["machines"] = [{"id": "M0", "risk_score": 1.5}]
        with self.assertRaises(ValueError):
            s.schedule(sc2, "FIFO")
        sc3 = tiny()
        sc3["demand_limit_kw"] = 0
        with self.assertRaises(ValueError):
            s.schedule(sc3, "FIFO")

    def test_unknown_risk_objective_penalty_consistent_with_assignment(self):
        sc_base = {
            "n_machines": 2, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "machines": [
                {"id": "M0", "status": "IDLE", "available_from_h": 0, "risk_score": None},
                {"id": "M1", "status": "RUNNING", "available_from_h": 0, "risk_score": 0.05},
            ],
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 50, "deadline_h": 8, "risk": 0.3}],
        }
        r_known = s.schedule(sc_base, "RISK_AWARE")
        self.assertEqual(r_known["assignments"][0]["machine_id"], "M1")
        # Force onto unknown M0: machine_risk_exposure remains None, but risk_exposure includes assumed penalty
        sc_unk = {**sc_base, "machines": [sc_base["machines"][0], {**sc_base["machines"][1], "available_from_h": 10}]}
        r_unk = s.schedule(sc_unk, "FIFO")
        self.assertIsNone(r_unk["metrics"]["machine_risk_exposure"])
        self.assertGreater(r_unk["metrics"]["unknown_machine_risk_penalty"], 0.0)
        self.assertGreater(r_unk["metrics"]["risk_exposure"], r_known["metrics"]["risk_exposure"])

    def test_forecast_alignment_respects_non_midnight_start_hour(self):
        bg = [float(h * 10) for h in range(24)]  # hour h has background h * 10 kW
        sc = {
            "n_machines": 1, "start_hour": 8, "factor_kg_per_kwh": 0.5, "base_price": 0.1,
            "price_profile": [1.0] * 24, "carbon_profile": [1.0] * 24,
            "background_load_kw": bg,
            "jobs": [{"id": "J1", "duration_h": 2, "power_kw": 25.0, "deadline_h": 4, "risk": 0.1}],
        }
        r = s.schedule(sc, "FIFO")
        # Slot 0 is 08:00 (bg=80), slot 1 is 09:00 (bg=90) -> peak combined = 90 + 25 = 115 kW
        self.assertAlmostEqual(r["metrics"]["peak_combined_kw"], 115.0)
