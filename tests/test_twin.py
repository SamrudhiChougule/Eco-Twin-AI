import unittest

from backend.services import carbon, twin as t


class TwinTests(unittest.TestCase):
    def test_deterministic_same_seed(self):
        a, b = t.Simulation({"seed": 3}), t.Simulation({"seed": 3})
        a.run(60); b.run(60)
        self.assertEqual(a.metrics(), b.metrics())
        self.assertEqual(a.events, b.events)
        c = t.Simulation({"seed": 4}); c.run(60)
        self.assertNotEqual(a.metrics(), c.metrics())

    def test_step_run_reset(self):
        s = t.Simulation({"seed": 5})
        self.assertEqual(s.step_no, 0)
        s.step(); self.assertEqual(s.step_no, 1)
        s.run(9); self.assertEqual(s.step_no, 10)
        m10 = s.metrics()
        s.reset()
        self.assertEqual(s.step_no, 0)
        self.assertEqual(len(s.events), 1)
        self.assertEqual(s.metrics()["total_energy_kwh"], 0)
        s.run(10)
        self.assertEqual(s.metrics(), m10)  # reset reproduces the same trajectory

    def test_resource_constraints_never_violated(self):
        s = t.Simulation({"seed": 6, "workload_rate": 6.0})
        for _ in range(120):
            s.step()
            for sv in s.servers:
                self.assertLessEqual(sv["cpu_used"], sv["cpu_cap"])
                self.assertLessEqual(sv["mem_used"], sv["mem_cap"])
                self.assertEqual(sv["cpu_used"], sum(w["cpu"] for w in sv["workloads"]))
            self.assertLessEqual(len({m["job"]["id"] for m in s.machines if m["job"]}), len(s.machines))

    def test_each_workload_in_exactly_one_place(self):
        s = t.Simulation({"seed": 7, "workload_rate": 8.0})
        s.run(80)
        ids = [w["id"] for sv in s.servers for w in sv["workloads"]] + [w["id"] for w in s.wl_queue]
        self.assertEqual(len(ids), len(set(ids)))
        done = s.tot["workloads_completed"]
        self.assertEqual(len(ids) + done, s.wl_seq)

    def test_policies_see_identical_arrivals_but_differ_in_placement(self):
        r = t.compare_cloud_policies({"seed": 8}, 100)
        arrived = {row["metrics"]["workloads_started"] + 0 for row in r["rows"]}
        self.assertEqual(len(arrived), 1)  # same arrivals, none rejected at default load
        by = {row["policy"]: row["metrics"] for row in r["rows"]}
        self.assertEqual(set(by), set(t.CLOUD_POLICIES))
        # SPREAD keeps more servers on than CONSOLIDATE -> more energy (follows from rules)
        self.assertGreater(by["SPREAD"]["cloud_energy_kwh"], by["CONSOLIDATE"]["cloud_energy_kwh"])
        # carbon-aware prefers cleaner regions
        self.assertLess(by["CARBON_AWARE"]["cloud_emissions_kg"], by["FIRST_FIT"]["cloud_emissions_kg"])

    def test_event_consistency(self):
        s = t.Simulation({"seed": 9}); s.run(100)
        n = lambda ty: sum(e["type"] == ty for e in s.events)
        self.assertEqual(n("machine_failure"), s.tot["failures"])
        self.assertEqual(n("job_done"), s.tot["jobs_completed"])
        self.assertEqual(n("workload_done"), s.tot["workloads_completed"])
        alloc = [e for e in s.events if e["type"] == "allocation"]
        self.assertTrue(all("candidates" in e["details"] and e["details"]["chosen"] in
                            [c["server"] for c in e["details"]["candidates"]] for e in alloc))

    def test_predictive_maintenance_reduces_failures(self):
        r = t.compare_maintenance({"seed": 10}, 200)
        by = {x["policy"]: x["metrics"] for x in r["rows"]}
        self.assertLess(by["predictive"]["failures"], by["reactive"]["failures"])
        self.assertGreater(by["predictive"]["preventive_maintenance"], 0)

    def test_emissions_follow_carbon_module(self):
        s = t.Simulation({"seed": 11}); s.run(30)
        m = s.metrics()
        f = carbon.active_factor()
        # factory emissions bounded by factor * [min,max hourly multiplier] * energy
        lo, hi = 0.7 * f * m["factory_energy_kwh"], 1.2 * f * m["factory_energy_kwh"]
        self.assertTrue(lo <= m["factory_emissions_kg"] <= hi)

    def test_sweep_responds_to_inputs(self):
        r = t.sweep({"seed": 12}, "hazard_scale", [0.0, 1.0, 3.0], 150)
        f = [x["metrics"]["failures"] for x in r["rows"]]
        self.assertEqual(f[0], 0)
        self.assertLess(f[1], f[2])

    def test_invalid_inputs(self):
        for cfg in ({"cloud_policy": "X"}, {"n_machines": 0}, {"job_rate": -1}, {"bogus": 1}, {"start_hour": 30}):
            with self.assertRaises(ValueError):
                t.Simulation(cfg)
        with self.assertRaises(ValueError):
            t.Simulation().run(0)
        with self.assertRaises(ValueError):
            t.sweep({}, "seed", [1], 10)

    def test_state_is_labelled_simulated(self):
        self.assertIn("Simulated", t.Simulation().state()["kind"])

    def test_dispatch_rejects_benchmark_stale_duplicate_invalid_and_overlap(self):
        from backend.services import optimization as opt, scheduling as sched
        sim = t.Simulation({"seed": 20})
        sim.run(3)
        sc_twin = sched.generate_scenario(seed=2, n_jobs=6, source="twin", use_forecast=False)
        res = opt.optimize(sc_twin, {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1})
        sel = res["selected"]

        # Independent benchmark scenario rejected
        sc_bench = sched.generate_scenario(seed=2, n_jobs=4, n_machines=5, source="benchmark")
        with self.assertRaises(ValueError):
            sim.dispatch_schedule({"scenario": sc_bench, "assignments": sel["assignments"]})

        # Invalid machine index rejected
        bad_m = [dict(sel["assignments"][0], machine=99, machine_id="M99")]
        with self.assertRaises(ValueError):
            sim.dispatch_schedule({"scenario": sc_twin, "assignments": bad_m})

        # Overlapping jobs on same machine rejected
        ov = [
            {"job_id": "X1", "machine": 4, "start": 0, "end": 3, "duration_h": 3, "power_kw": 50, "deadline_h": 8},
            {"job_id": "X2", "machine": 4, "start": 2, "end": 4, "duration_h": 2, "power_kw": 50, "deadline_h": 8},
        ]
        with self.assertRaises(ValueError):
            sim.dispatch_schedule({"scenario": sc_twin, "assignments": ov})

        # Stale snapshot rejected after simulation advances
        sim.step()
        with self.assertRaises(ValueError):
            sim.dispatch_schedule({"scenario": sc_twin, "assignments": sel["assignments"]})

        # Fresh snapshot dispatches cleanly, then duplicate dispatch is rejected
        sc_fresh = sched.generate_scenario(seed=2, n_jobs=6, source="twin", use_forecast=False)
        sel_fresh = opt.optimize(sc_fresh, {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1})["selected"]
        # Snapshot taken directly on sim via monkeypatch/helper: verify with live twin
        t._SIM = sim
        sc_live = sched.generate_scenario(seed=2, n_jobs=6, source="twin", use_forecast=False)
        sel_live = opt.optimize(sc_live, {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1})["selected"]
        st = sim.dispatch_schedule({"scenario": sc_live, "assignments": sel_live["assignments"], "policy": sel_live["policy"]})
        self.assertEqual(st["execution_mode"], "scheduled")
        with self.assertRaises(ValueError):
            sim.dispatch_schedule({"scenario": sc_live, "assignments": sel_live["assignments"]})

    def test_scheduled_execution_respects_start_times_is_deterministic_and_preserves_queue(self):
        from backend.services import scheduling as sched
        sim1 = t.Simulation({"seed": 21, "hazard_scale": 0.0, "job_rate": 2.0})
        sim1.run(2)
        sim2 = t.Simulation({"seed": 21, "hazard_scale": 0.0, "job_rate": 2.0})
        sim2.run(2)
        t._SIM = sim1
        sc = sched.generate_scenario(seed=5, n_jobs=4, source="twin")
        # Force explicit future start >= 2 on machine 4 (idle) and check no early execution
        avail_m4 = max(2, sc["machines"][4]["available_from_h"])
        asg = [{"job_id": sc["jobs"][0]["id"], "machine": 4, "machine_id": "M4",
                "start": avail_m4, "end": avail_m4 + 2, "duration_h": 2, "power_kw": 60.0, "deadline_h": 12}]
        sim1.dispatch_schedule({"scenario": sc, "assignments": asg, "policy": "CUSTOM"})
        # Align sim2 with identical scenario/dispatch
        sc2 = {**sc, "twin_session_id": sim2.session_id, "twin_revision": sim2.factory_revision}
        sim2.dispatch_schedule({"scenario": sc2, "assignments": asg, "policy": "CUSTOM"})

        sim1.run(avail_m4 + 3)
        sim2.run(avail_m4 + 3)
        self.assertEqual(sim1.schedule_status()["jobs"], sim2.schedule_status()["jobs"])
        j0 = sim1.schedule_status()["jobs"][0]
        self.assertGreaterEqual(j0["actual_start"], avail_m4)
        self.assertEqual(j0["status"], "COMPLETED")
        self.assertGreater(sim1.metrics()["dispatched_energy_kwh"], 0)
        self.assertGreaterEqual(sim1.metrics()["factory_energy_kwh"], sim1.metrics()["dispatched_energy_kwh"])

    def test_failure_causes_delay_and_deterministic_recovery(self):
        from backend.services import scheduling as sched
        # High hazard_scale + wear so running machine fails and triggers delay/reroute recovery
        sim = t.Simulation({"seed": 30, "n_machines": 2, "hazard_scale": 5.0, "wear_per_step": 120.0, "job_rate": 0.0})
        t._SIM = sim
        sc = sched.generate_scenario(seed=6, n_jobs=2, source="twin")
        asg = [
            {"job_id": "J_A", "machine": 0, "machine_id": "M0", "start": 0, "end": 4, "duration_h": 4, "power_kw": 80.0, "deadline_h": 6},
            {"job_id": "J_B", "machine": 0, "machine_id": "M0", "start": 4, "end": 6, "duration_h": 2, "power_kw": 50.0, "deadline_h": 7},
        ]
        sim.dispatch_schedule({"scenario": sc, "assignments": asg, "policy": "FIFO"})
        sim.run(12)
        sch = sim.schedule_status()
        self.assertGreater(sim.metrics()["failures"], 0)
        self.assertTrue(sch["actual"]["all_completed"])
        self.assertGreater(sch["actual"]["delayed_jobs"], 0)
        self.assertGreater(len(sch["deviations"]), 0)

    def test_factory_driven_cloud_and_non_destructive_policy_switch(self):
        sim = t.Simulation({"seed": 40, "cloud_workload_mode": "factory_driven", "job_rate": 1.2, "workload_rate": 0.0})
        sim.run(10)
        cs = sim.cloud_state()
        self.assertEqual(cs["workload_mode"], "factory_driven")
        self.assertEqual(sim.metrics()["workloads_generated_poisson"], 0)
        self.assertGreater(sim.metrics()["workloads_generated_factory"], 0)
        self.assertGreater(cs["workloads_by_source"]["factory_telemetry"], 0)

        # Non-destructive switch preserves step, machine state, energy, and existing workloads
        step_before = sim.step_no
        energy_before = sim.metrics()["factory_energy_kwh"]
        wear_before = [m["wear"] for m in sim.machines]
        running_wl_before = sum(len(s["workloads"]) for s in sim.servers)
        st = sim.set_cloud_policy("CARBON_AWARE")
        self.assertEqual(st["step"], step_before)
        self.assertEqual(st["metrics"]["factory_energy_kwh"], energy_before)
        self.assertEqual([m["wear"] for m in sim.machines], wear_before)
        self.assertEqual(sum(len(s["workloads"]) for s in sim.servers), running_wl_before)
        self.assertEqual(st["cloud"]["policy"], "CARBON_AWARE")

    def test_sensor_provenance_marks_stale_after_repair(self):
        sim = t.Simulation({"seed": 30, "n_machines": 2, "hazard_scale": 5.0, "wear_per_step": 120.0, "repair_steps": 2, "job_rate": 1.5})
        sim.run(8)
        st = sim.state()
        repaired_idle = [m for m in st["machines"] if m["status"] == "IDLE" and m["sensors"] is not None]
        if repaired_idle:
            self.assertTrue(repaired_idle[0]["sensors_stale"])
            self.assertIsNotNone(repaired_idle[0]["sensors_step"])
            self.assertIsNone(repaired_idle[0]["risk"])
        for m in st["machines"]:
            if m["risk"] is not None:
                self.assertFalse(m["sensors_stale"])
                self.assertIsNotNone(m["sensors_step"])
