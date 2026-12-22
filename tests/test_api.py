"""HTTP-level tests. Skipped automatically if fastapi/httpx are not installed."""
import unittest

try:
    from fastapi.testclient import TestClient
    from backend.main import app
    HAVE = True
except Exception:  # pragma: no cover
    HAVE = False


@unittest.skipUnless(HAVE, "fastapi/httpx not installed")
class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.c = TestClient(app)

    def test_health_and_overview(self):
        self.assertEqual(self.c.get("/api/health").json()["status"], "ok")
        o = self.c.get("/api/overview").json()
        self.assertIn("dataset_notice", o)

    def test_maintenance_predict_and_422(self):
        body = {"type": "M", "air_temperature_k": 300, "process_temperature_k": 310,
                "rotational_speed_rpm": 1500, "torque_nm": 40, "tool_wear_min": 100}
        self.assertEqual(self.c.post("/api/maintenance/predict", json=body).status_code, 200)
        self.assertEqual(self.c.post("/api/maintenance/predict", json={**body, "torque_nm": -1}).status_code, 422)

    def test_energy_to_carbon_interface(self):
        r = self.c.get("/api/carbon/forecast?horizon_steps=8").json()
        self.assertEqual(len(r["emissions_kg"]), 8)
        self.assertEqual(len(r["lower_emissions_kg"]), 8)
        self.assertEqual(len(r["upper_emissions_kg"]), 8)
        self.assertIn("uncertainty_note", r)
        f = r["factor"]["factor_kg_per_kwh"]
        for e, k in zip(r["energy_kwh"], r["emissions_kg"]):
            self.assertAlmostEqual(k, e * f)
        hf = self.c.get("/api/energy/forecast/hourly?horizon_hours=24").json()
        self.assertEqual(len(hf["hourly_kwh"]), 24)

    def test_scheduling_and_optimization(self):
        sc = self.c.post("/api/scheduling/generate", json={"seed": 1, "n_jobs": 6, "n_machines": 2, "risk_source": "random_assumed"}).json()
        jobs = [{k: j[k] for k in ("id", "duration_h", "power_kw", "deadline_h", "priority", "risk")} for j in sc["jobs"]]
        scen = {"n_machines": 2, "jobs": jobs}
        r = self.c.post("/api/scheduling/compare", json={"scenario": scen}).json()
        self.assertEqual(len(r["runs"]), 5)
        o = self.c.post("/api/optimization/run", json={"scenario": scen}).json()
        self.assertIsNotNone(o["selected"])
        self.assertEqual(self.c.post("/api/optimization/run", json={"scenario": scen, "weights": {"cost": -1}}).status_code, 422)

    def test_twin_forecast_scheduling_and_refresh_carbon(self):
        self.c.post("/api/twin/initialize", json={"seed": 3})
        self.c.post("/api/twin/step", json={"steps": 4})
        sc = self.c.post("/api/scheduling/generate", json={"seed": 4, "n_jobs": 6, "source": "twin", "use_forecast": True, "demand_limit_kw": 200}).json()
        self.assertEqual(sc["source"], "twin")
        self.assertEqual(len(sc["machines"]), 5)
        self.assertEqual(len(sc["background_load_kw"]), 24)
        ref = self.c.post("/api/scheduling/refresh-carbon", json=sc).json()
        self.assertIn("factor_kg_per_kwh", ref)
        cmp = self.c.post("/api/scheduling/compare", json={"scenario": sc}).json()
        self.assertEqual(len(cmp["runs"]), 5)
        opt = self.c.post("/api/optimization/run", json={"scenario": sc}).json()
        self.assertIsNotNone(opt["selected"])

    def test_closed_loop_dispatch_execute_and_cloud_policy_switch(self):
        self.c.post("/api/twin/initialize", json={"seed": 9, "cloud_workload_mode": "factory_driven", "hazard_scale": 0.0})
        self.c.post("/api/twin/step", json={"steps": 3})
        sc = self.c.post("/api/scheduling/generate", json={"seed": 4, "n_jobs": 5, "source": "twin", "use_forecast": True}).json()
        opt = self.c.post("/api/optimization/run", json={"scenario": sc}).json()
        sel = opt["selected"]
        disp = self.c.post("/api/twin/dispatch-schedule", json={
            "scenario": sc, "assignments": sel["assignments"], "policy": sel["policy"],
            "candidate_id": sel["id"], "planned_metrics": sel["metrics"], "allow_random_arrivals": False,
        })
        self.assertEqual(disp.status_code, 200)
        self.assertEqual(disp.json()["execution_mode"], "scheduled")
        # Duplicate dispatch rejected
        self.assertEqual(self.c.post("/api/twin/dispatch-schedule", json={
            "scenario": sc, "assignments": sel["assignments"],
        }).status_code, 422)
        # Step Twin and switch cloud policy non-destructively
        st1 = self.c.post("/api/twin/step", json={"steps": 4}).json()
        self.assertEqual(st1["step"], 7)
        sw = self.c.post("/api/twin/cloud-policy", json={"cloud_policy": "CARBON_AWARE"}).json()
        self.assertEqual(sw["step"], 7)
        self.assertEqual(sw["cloud"]["policy"], "CARBON_AWARE")
        self.assertTrue(sw["schedule"]["active"])
        sched_view = self.c.get("/api/twin/schedule").json()
        self.assertEqual(sched_view["actual"]["elapsed_steps"], 4)

    def test_twin_flow(self):
        self.assertEqual(self.c.post("/api/twin/initialize", json={"seed": 2}).json()["step"], 0)
        self.assertEqual(self.c.post("/api/twin/step", json={"steps": 5}).json()["step"], 5)
        self.assertEqual(self.c.post("/api/twin/reset").json()["step"], 0)
        self.assertEqual(self.c.post("/api/twin/initialize", json={"cloud_policy": "NOPE"}).status_code, 422)
