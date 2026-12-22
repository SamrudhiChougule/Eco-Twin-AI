"""Module 6: digital-twin simulation + cloud resource management.

THIS IS A SOFTWARE SIMULATION. No live telemetry, no real cloud provisioning.
* Factory side: supports both stochastic Poisson job arrivals AND deterministic
  scheduled execution of dispatched Twin-derived schedules (respecting machine
  availability, planned start times, and deterministic failure recovery).
  Sensor values are SIMULATED draws; failure risk each step is the Module 1
  model score on those simulated values.
* Cloud side: workloads arrive via Poisson draws, factory-driven events, or
  hybrid mode, and are placed on servers by an allocation policy (which can be
  switched non-destructively at runtime).
* Energy -> emissions uses carbon.emissions_kg (Module 3) with ASSUMED hourly
  and regional intensity multipliers.
* Common random numbers: factory and cloud use separate seeded streams and
  draw a fixed amount per step, so policy comparisons see identical arrivals.
"""
from __future__ import annotations

import copy
import math
import uuid

import numpy as np
import pandas as pd

from . import carbon, maintenance
from .profiles import CARBON_PROFILE

CLOUD_POLICIES = ["FIRST_FIT", "BEST_FIT", "CONSOLIDATE", "SPREAD", "CARBON_AWARE"]
CLOUD_WORKLOAD_MODES = ["poisson", "factory_driven", "hybrid"]
EXECUTION_MODES = ["stochastic", "scheduled"]
MAINT_POLICIES = ["reactive", "predictive"]
CLOUD_RULES = {
    "FIRST_FIT": "Lowest-numbered server with enough free CPU and memory.",
    "BEST_FIT": "Server that leaves the least free CPU after placement.",
    "CONSOLIDATE": "Prefer servers already powered on (least free CPU after placement); power on a new one only if needed.",
    "SPREAD": "Server with the lowest current CPU utilisation.",
    "CARBON_AWARE": "Server in the region with the lowest current carbon intensity; ties prefer powered-on, then lowest id.",
}
DEFAULTS = dict(seed=42, n_machines=5, n_servers=6, cloud_policy="FIRST_FIT", maintenance_policy="reactive",
                cloud_workload_mode="poisson", job_rate=0.6, workload_rate=2.0, hazard_scale=0.5,
                wear_per_step=12.0, repair_steps=4, maintenance_steps=2, start_hour=0)
MACHINE_TYPES = ["L", "M", "L", "M", "H"]
SERVER_CPU = [16, 16, 32, 32, 64, 64]
REGION_MULT = [0.6, 1.0, 1.4]  # ASSUMED regional carbon multipliers
MAX_EVENTS = 3000
MAX_FACTORY_WORKLOADS_PER_STEP = 12


def validate_config(cfg: dict) -> dict:
    c = {**DEFAULTS, **{k: v for k, v in cfg.items() if v is not None}}
    unknown = set(c) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"unknown config keys: {sorted(unknown)}")
    if c["cloud_policy"] not in CLOUD_POLICIES:
        raise ValueError(f"cloud_policy must be one of {CLOUD_POLICIES}")
    if c["cloud_workload_mode"] not in CLOUD_WORKLOAD_MODES:
        raise ValueError(f"cloud_workload_mode must be one of {CLOUD_WORKLOAD_MODES}")
    if c["maintenance_policy"] not in MAINT_POLICIES:
        raise ValueError(f"maintenance_policy must be one of {MAINT_POLICIES}")
    if not 1 <= int(c["n_machines"]) <= 20:
        raise ValueError("n_machines must be 1..20")
    if not 1 <= int(c["n_servers"]) <= 12:
        raise ValueError("n_servers must be 1..12")
    for k in ("job_rate", "workload_rate", "hazard_scale", "wear_per_step"):
        if not (math.isfinite(c[k]) and c[k] >= 0):
            raise ValueError(f"{k} must be >= 0")
    if c["hazard_scale"] > 5 or c["job_rate"] > 10 or c["workload_rate"] > 20:
        raise ValueError("rate/hazard parameter out of supported range")
    if not 0 <= int(c["start_hour"]) <= 23:
        raise ValueError("start_hour must be 0..23")
    return c


class Simulation:
    def __init__(self, cfg: dict | None = None):
        self.cfg = validate_config(cfg or {})
        self.factor = carbon.active_factor()
        self.reset()

    # ---------------------------------------------------------- lifecycle
    def reset(self):
        c = self.cfg
        ss = np.random.SeedSequence(c["seed"])
        s_f, s_c = ss.spawn(2)
        self.rng_f, self.rng_c = np.random.default_rng(s_f), np.random.default_rng(s_c)
        self.session_id = uuid.uuid4().hex[:8]
        self.factory_revision = 0
        self.step_no, self.events, self.dropped_events = 0, [], 0
        self.machines = [{"id": i, "type": MACHINE_TYPES[i % 5], "status": "IDLE", "wear": 0.0, "job": None,
                          "timer": 0, "risk": None, "sensors": None, "sensors_step": None, "jobs_done": 0, "failures": 0}
                         for i in range(c["n_machines"])]
        self.job_queue, self.job_seq = [], 0
        self.execution_mode = "stochastic"
        self.allow_random_arrivals = True
        self.dispatched_schedule = None
        self.dispatched_jobs = []
        self.dispatched_signatures = set()
        self.schedule_deviations = []
        self.servers = [{"id": i, "region": i % 3, "cpu_cap": SERVER_CPU[i % 6], "mem_cap": SERVER_CPU[i % 6] * 4,
                         "cpu_used": 0, "mem_used": 0, "workloads": []} for i in range(c["n_servers"])]
        self.wl_queue, self.wl_seq = [], 0
        self.wl_by_source = {"poisson": 0, "factory_telemetry": 0, "factory_job_event": 0, "factory_alert": 0}
        self.tot = {k: 0.0 for k in ("factory_energy_kwh", "factory_emissions_kg", "cloud_energy_kwh",
                                     "cloud_emissions_kg", "dispatched_energy_kwh", "dispatched_emissions_kg",
                                     "standby_energy_kwh", "failures", "preventive_maintenance", "jobs_completed",
                                     "workloads_started", "workloads_completed", "workloads_generated_poisson",
                                     "workloads_generated_factory", "wait_steps_total",
                                     "server_on_steps", "util_sum", "queue_sum")}
        self._log(0, "reset", "simulation", "Simulation initialised", {"config": copy.deepcopy(c)})

    def _log(self, step, typ, entity, msg, details=None):
        if len(self.events) >= MAX_EVENTS:
            self.events.pop(0)
            self.dropped_events += 1
        self.events.append({"step": step, "type": typ, "entity": entity, "message": msg, "details": details or {}})

    def hour(self, step=None):
        return (self.cfg["start_hour"] + (self.step_no if step is None else step)) % 24

    def set_cloud_policy(self, cloud_policy: str, cloud_workload_mode: str | None = None) -> dict:
        """Non-destructively update cloud policy (and optional workload mode) for future allocations."""
        if cloud_policy not in CLOUD_POLICIES:
            raise ValueError(f"cloud_policy must be one of {CLOUD_POLICIES}")
        if cloud_workload_mode is not None and cloud_workload_mode not in CLOUD_WORKLOAD_MODES:
            raise ValueError(f"cloud_workload_mode must be one of {CLOUD_WORKLOAD_MODES}")
        old_pol = self.cfg["cloud_policy"]
        old_mode = self.cfg["cloud_workload_mode"]
        self.cfg["cloud_policy"] = cloud_policy
        if cloud_workload_mode is not None:
            self.cfg["cloud_workload_mode"] = cloud_workload_mode
        self._log(
            self.step_no, "cloud_policy_change", "cloud",
            f"Cloud policy changed {old_pol} -> {cloud_policy} (mode: {self.cfg['cloud_workload_mode']}); existing workloads preserved",
            {"old_policy": old_pol, "new_policy": cloud_policy,
             "old_workload_mode": old_mode, "new_workload_mode": self.cfg["cloud_workload_mode"]},
        )
        return self.state()

    def dispatch_schedule(self, payload: dict) -> dict:
        """Validate and dispatch a Twin-derived schedule into the active simulation."""
        scenario = payload.get("scenario") or {}
        assignments = payload.get("assignments") or []
        allow_random = bool(payload.get("allow_random_arrivals", False))
        policy = payload.get("policy") or "OPTIMIZED"
        candidate_id = payload.get("candidate_id") or policy

        if scenario.get("source") != "twin":
            raise ValueError("Only Twin-derived scenarios can be dispatched; independent benchmark scenarios are incompatible.")
        if scenario.get("twin_session_id") != self.session_id or scenario.get("twin_revision") != self.factory_revision or scenario.get("twin_step") != self.step_no:
            raise ValueError("Stale Twin snapshot: simulation has advanced, reset, or changed since this scenario was generated.")
        if any(dj["status"] in ("PENDING", "RUNNING", "INTERRUPTED") for dj in self.dispatched_jobs):
            raise ValueError("An active dispatched schedule is already in progress; reset or complete it before dispatching another.")
        if not assignments:
            raise ValueError("Schedule contains no job assignments.")
        if scenario.get("n_machines") is not None and int(scenario["n_machines"]) != len(self.machines):
            raise ValueError(f"Scenario n_machines ({scenario['n_machines']}) does not match simulation machines ({len(self.machines)}).")

        snap = self.scheduling_snapshot()
        active_running_ids = {m["job"]["id"] for m in self.machines if m["job"]}
        completed_disp_ids = {dj["job_id"] for dj in self.dispatched_jobs}
        queued_by_id = {j["id"]: j for j in self.job_queue}

        seen_ids, by_machine, clean_jobs = set(), {}, []
        for a in assignments:
            jid = a.get("job_id")
            if not jid or jid in seen_ids:
                raise ValueError(f"Missing or duplicate job_id in schedule: {jid}")
            if jid in active_running_ids or jid in completed_disp_ids:
                raise ValueError(f"Job {jid} is already running or completed in the simulation.")
            seen_ids.add(jid)

            m_idx = a.get("machine")
            if m_idx is None or not isinstance(m_idx, int) or not 0 <= m_idx < len(self.machines):
                raise ValueError(f"Invalid machine index for {jid}: {m_idx}")
            if a.get("machine_id") is not None and str(a["machine_id"]) != f"M{m_idx}":
                raise ValueError(f"Machine ID mismatch for {jid}: {a['machine_id']} != M{m_idx}")

            start = int(a["start"])
            end = int(a["end"]) if a.get("end") is not None else start + int(a.get("duration_h", 0))
            dur = int(a["duration_h"]) if a.get("duration_h") is not None else end - start
            if start < 0 or dur < 1 or end - start != dur:
                raise ValueError(f"Invalid start/duration/end for {jid}: start={start}, dur={dur}, end={end}")
            pw = float(a.get("power_kw") or (a["energy_kwh"] / dur if a.get("energy_kwh") else 0.0))
            if not math.isfinite(pw) or pw <= 0:
                raise ValueError(f"Invalid power_kw for {jid}: {pw}")
            dl = int(a.get("deadline_h", end))
            if dl < 1:
                raise ValueError(f"Invalid deadline_h for {jid}: {dl}")

            avail_from = snap["machines"][m_idx]["available_from_h"]
            if start < avail_from:
                raise ValueError(f"Assignment for {jid} starts at {start}h before M{m_idx} is available ({avail_from}h).")
            by_machine.setdefault(m_idx, []).append((start, end, jid))
            clean_jobs.append({
                "job_id": str(jid),
                "planned_machine": m_idx,
                "planned_machine_id": f"M{m_idx}",
                "actual_machine": None,
                "planned_start": start,
                "planned_end": end,
                "planned_start_step": self.step_no + start,
                "planned_end_step": self.step_no + end,
                "duration_h": dur,
                "remaining": dur,
                "power_kw": pw,
                "deadline_h": dl,
                "deadline_step": self.step_no + dl,
                "origin": ("twin_queue" if jid in queued_by_id else str(a.get("origin") or "dispatched_plan")),
                "status": "PENDING",
                "delayed": False,
                "actual_start_step": None,
                "actual_end_step": None,
                "tardiness_h": 0,
                "interrupted_count": 0,
                "deviation_reasons": [],
            })

        for m_idx, ivs in by_machine.items():
            ivs.sort()
            for (s1, e1, j1), (s2, e2, j2) in zip(ivs, ivs[1:]):
                if e1 > s2:
                    raise ValueError(f"Overlapping assignments on M{m_idx}: {j1} [{s1},{e1}) and {j2} [{s2},{e2}).")

        sig = tuple(sorted((j["job_id"], j["planned_machine"], j["planned_start"], j["planned_end"]) for j in clean_jobs))
        if sig in self.dispatched_signatures:
            raise ValueError("Duplicate dispatch rejected: identical schedule already dispatched in this session.")

        # Commit atomically
        bound_ids = {j["job_id"] for j in clean_jobs if j["job_id"] in queued_by_id}
        if bound_ids:
            self.job_queue = [q for q in self.job_queue if q["id"] not in bound_ids]
        self.dispatched_signatures.add(sig)
        self.dispatched_jobs = sorted(clean_jobs, key=lambda j: (j["planned_start_step"], j["planned_machine"], j["job_id"]))
        self.schedule_deviations = []
        self.execution_mode = "scheduled"
        self.allow_random_arrivals = allow_random
        planned_metrics = payload.get("planned_metrics") or {}
        planned_energy = sum(j["power_kw"] * j["duration_h"] for j in clean_jobs)
        planned_mk = max(j["planned_end"] for j in clean_jobs)
        self.dispatched_schedule = {
            "dispatch_id": uuid.uuid4().hex[:8],
            "policy": policy,
            "candidate_id": candidate_id,
            "dispatch_step": self.step_no,
            "source_twin_step": int(scenario["twin_step"]),
            "allow_random_arrivals": allow_random,
            "bound_queued_jobs": sorted(bound_ids),
            "preserved_unscheduled_queue": len(self.job_queue),
            "planned": {
                "makespan_h": int(planned_metrics.get("makespan_h", planned_mk)),
                "total_energy_kwh": float(planned_metrics.get("total_energy_kwh", planned_energy)),
                "total_emissions_kg": planned_metrics.get("total_emissions_kg"),
                "total_cost": planned_metrics.get("total_cost"),
                "peak_combined_kw": planned_metrics.get("peak_combined_kw"),
                "factor_kg_per_kwh": float(scenario.get("factor_kg_per_kwh", self.factor)),
                "forecast_aware": scenario.get("background_load_kw") is not None,
            },
        }
        self.factory_revision += 1
        self._log(
            self.step_no, "schedule_dispatched", "schedule",
            f"Dispatched {len(clean_jobs)} jobs ({candidate_id}) at step {self.step_no}; mode=scheduled",
            {"dispatch_id": self.dispatched_schedule["dispatch_id"], "bound_queued_jobs": sorted(bound_ids)},
        )
        return self.state()

    def _record_deviation(self, dj: dict, step: int, kind: str, reason: str):
        if reason not in dj["deviation_reasons"]:
            dj["deviation_reasons"].append(reason)
        self.schedule_deviations.append({"step": step, "job_id": dj["job_id"], "type": kind, "reason": reason})
        if len(self.schedule_deviations) > 500:
            self.schedule_deviations.pop(0)

    def _has_planned_conflict(self, machine_id: int, start_step: int, duration: int, exclude_job_id: str) -> bool:
        end_step = start_step + duration
        return any(
            dj["job_id"] != exclude_job_id
            and dj["status"] in ("PENDING", "INTERRUPTED")
            and dj["planned_machine"] == machine_id
            and dj["planned_start_step"] < end_step
            for dj in self.dispatched_jobs
        )

    def _step_scheduled_placements(self, t: int) -> list[tuple[str, str]]:
        events = []
        # 1. Place jobs whose planned machine is IDLE and planned start time has arrived.
        for m in self.machines:
            if m["status"] != "IDLE":
                continue
            ready = [dj for dj in self.dispatched_jobs
                     if dj["status"] in ("PENDING", "INTERRUPTED")
                     and dj["planned_machine"] == m["id"]
                     and dj["planned_start_step"] <= t]
            if not ready:
                continue
            dj = ready[0]
            dj["status"] = "RUNNING"
            dj["actual_machine"] = m["id"]
            if dj["actual_start_step"] is None:
                dj["actual_start_step"] = t
            if t > dj["planned_start_step"]:
                dj["delayed"] = True
                self._record_deviation(dj, t, "delayed_start", f"Started at step {t} (planned {dj['planned_start_step']}) on M{m['id']}")
            m["job"] = {"id": dj["job_id"], "remaining": dj["remaining"], "power_kw": dj["power_kw"],
                        "arrived": dj["planned_start_step"], "dispatched": True}
            m["status"] = "RUNNING"
            self._log(t, "job_start", dj["job_id"], f"{dj['job_id']} started on M{m['id']} (planned M{dj['planned_machine']}@{dj['planned_start_step']})")
            events.append(("job_start", dj["job_id"]))

        # 2. Deterministic recovery: if a due job's planned machine is unavailable, reroute to an idle
        #    conflict-free machine (lowest machine index), otherwise wait deterministically.
        for dj in self.dispatched_jobs:
            if dj["status"] not in ("PENDING", "INTERRUPTED") or dj["planned_start_step"] > t:
                continue
            pm = self.machines[dj["planned_machine"]]
            if pm["status"] == "IDLE":
                continue
            alt = next(
                (m for m in self.machines
                 if m["status"] == "IDLE" and not self._has_planned_conflict(m["id"], t, dj["remaining"], dj["job_id"])),
                None,
            )
            if alt is not None:
                dj["status"] = "RUNNING"
                dj["actual_machine"] = alt["id"]
                dj["delayed"] = True
                if dj["actual_start_step"] is None:
                    dj["actual_start_step"] = t
                msg = f"Rerouted from M{pm['id']} ({pm['status']}) to idle M{alt['id']} at step {t}"
                self._record_deviation(dj, t, "rerouted", msg)
                self._log(t, "schedule_reroute", dj["job_id"], f"{dj['job_id']} {msg}")
                alt["job"] = {"id": dj["job_id"], "remaining": dj["remaining"], "power_kw": dj["power_kw"],
                              "arrived": dj["planned_start_step"], "dispatched": True}
                alt["status"] = "RUNNING"
                events.append(("job_start", dj["job_id"]))
            else:
                dj["delayed"] = True
                msg = f"Delayed at step {t}: planned M{pm['id']} is {pm['status']}"
                if msg not in dj["deviation_reasons"]:
                    self._record_deviation(dj, t, "delayed", msg)
                    self._log(t, "schedule_delay", dj["job_id"], f"{dj['job_id']} {msg}")
        return events

    # ---------------------------------------------------------- one step
    def step(self):
        c, t = self.cfg, self.step_no
        hr = self.hour()
        mult = CARBON_PROFILE[hr]
        n = len(self.machines)
        # fixed-size draws -> common random numbers
        z = self.rng_f.standard_normal((4, n))
        u = self.rng_f.random(n)
        arrivals = int(self.rng_f.poisson(c["job_rate"]))
        step_events = []

        if self.execution_mode == "stochastic" or self.allow_random_arrivals:
            for _ in range(arrivals):
                self.job_seq += 1
                job = {"id": f"JOB{self.job_seq:04d}", "remaining": int(self.rng_f.integers(2, 6)),
                       "power_kw": float(self.rng_f.uniform(20, 120)), "arrived": t}
                self.job_queue.append(job)
                self._log(t, "job_arrival", job["id"], f"{job['id']} queued ({job['remaining']} steps, {job['power_kw']:.0f} kW)")

        # repairs / maintenance completion
        for m in self.machines:
            if m["status"] in ("FAILED", "MAINTENANCE"):
                m["timer"] -= 1
                if m["timer"] <= 0:
                    self._log(t, "machine_ready", f"M{m['id']}", f"M{m['id']} back in service (tool replaced, wear reset)")
                    m["status"], m["wear"], m["risk"] = "IDLE", 0.0, None

        if self.execution_mode == "scheduled":
            step_events.extend(self._step_scheduled_placements(t))
            # Preserve pre-existing unscheduled queued jobs without delaying planned dispatched jobs.
            for m in self.machines:
                if m["status"] == "IDLE" and self.job_queue:
                    q0 = self.job_queue[0]
                    if not self._has_planned_conflict(m["id"], t, q0["remaining"], q0["id"]):
                        m["job"] = self.job_queue.pop(0)
                        m["status"] = "RUNNING"
                        self._log(t, "job_start", m["job"]["id"], f"{m['job']['id']} started on M{m['id']}")
                        step_events.append(("job_start", m["job"]["id"]))
        else:
            for m in self.machines:
                if m["status"] == "IDLE" and self.job_queue:
                    m["job"] = self.job_queue.pop(0)
                    m["status"] = "RUNNING"
                    self._log(t, "job_start", m["job"]["id"], f"{m['job']['id']} started on M{m['id']}")
                    step_events.append(("job_start", m["job"]["id"]))

        # simulated sensors + Module 1 risk for running machines
        air = 300 + 2 * math.sin(2 * math.pi * hr / 24)
        run = [m for m in self.machines if m["status"] == "RUNNING"]
        if run:
            rows = []
            for m in run:
                i = m["id"]
                a = air + 0.5 * z[0, i]
                rows.append({"Type": m["type"], "Air temperature [K]": a, "Process temperature [K]": a + 10 + 0.6 * z[1, i],
                             "Rotational speed [rpm]": float(np.clip(1500 + 150 * z[2, i], 1100, 2800)),
                             "Torque [Nm]": float(np.clip(40 + 10 * z[3, i], 3, 70)), "Tool wear [min]": m["wear"]})
            risks = maintenance.predict_proba_rows(pd.DataFrame(rows))
            thr = maintenance.get_bundle()["threshold"]
            for m, r, row in zip(run, risks, rows):
                m["risk"] = float(r)
                m["sensors"] = {k: round(float(v), 2) for k, v in row.items() if k != "Type"}
                m["sensors_step"] = int(t)
                i = m["id"]
                if c["maintenance_policy"] == "predictive" and r >= thr:
                    self._interrupt_machine_job(m, t, "MAINTENANCE", c["maintenance_steps"],
                                                f"M{i} preventive maintenance (risk {r:.2f} >= threshold {thr:.2f})")
                    self._log(t, "preventive_maintenance", f"M{i}",
                              f"M{i} preventive maintenance (risk {r:.2f} >= threshold {thr:.2f}); job paused",
                              {"risk": float(r), "threshold": thr})
                    self.tot["preventive_maintenance"] += 1
                    step_events.append(("preventive_maintenance", f"M{i}"))
                elif u[i] < min(1.0, r * c["hazard_scale"]):
                    self._interrupt_machine_job(m, t, "FAILED", c["repair_steps"],
                                                f"M{i} FAILED (risk {r:.2f}, hazard {min(1.0, r * c['hazard_scale']):.2f})")
                    self._log(t, "machine_failure", f"M{i}",
                              f"M{i} FAILED (risk {r:.2f}, hazard {min(1.0, r * c['hazard_scale']):.2f}); job paused",
                              {"risk": float(r), "draw": float(u[i])})
                    m["failures"] += 1
                    self.tot["failures"] += 1
                    step_events.append(("machine_failure", f"M{i}"))
                else:
                    m["wear"] += c["wear_per_step"]
                    m["job"]["remaining"] -= 1
                    if m["job"].get("dispatched"):
                        dj = self._find_dispatched_job(m["job"]["id"])
                        if dj is not None:
                            dj["remaining"] = m["job"]["remaining"]

        # factory energy this step (running = job power, otherwise 2 kW standby)
        disp_kw = sum(m["job"]["power_kw"] for m in self.machines if m["status"] == "RUNNING" and m["job"] and m["job"].get("dispatched"))
        standby_kw = sum(2.0 for m in self.machines if not (m["status"] == "RUNNING" and m["job"]))
        kw = sum(m["job"]["power_kw"] if m["status"] == "RUNNING" and m["job"] else 2.0 for m in self.machines)
        em = carbon.emissions_kg(kw, self.factor * mult)
        disp_em = carbon.emissions_kg(disp_kw, self.factor * mult)
        self.tot["factory_energy_kwh"] += kw
        self.tot["factory_emissions_kg"] += em
        self.tot["dispatched_energy_kwh"] += disp_kw
        self.tot["dispatched_emissions_kg"] += disp_em
        self.tot["standby_energy_kwh"] += standby_kw

        for m in self.machines:
            if m["status"] == "RUNNING" and m["job"] and m["job"]["remaining"] <= 0:
                self._log(t, "job_done", m["job"]["id"], f"{m['job']['id']} completed on M{m['id']}")
                step_events.append(("job_done", m["job"]["id"]))
                if m["job"].get("dispatched"):
                    dj = self._find_dispatched_job(m["job"]["id"])
                    if dj is not None:
                        dj["status"] = "COMPLETED"
                        dj["remaining"] = 0
                        dj["actual_end_step"] = t + 1
                        dj["tardiness_h"] = max(0, (t + 1) - dj["deadline_step"])
                        if dj["tardiness_h"] > 0:
                            dj["delayed"] = True
                m["jobs_done"] += 1
                self.tot["jobs_completed"] += 1
                m.update(status="IDLE", job=None)

        n_running = sum(1 for m in self.machines if m["status"] == "RUNNING")
        self._cloud_step(t, hr, n_running, step_events)
        self.step_no += 1
        self.factory_revision += 1

    def _find_dispatched_job(self, job_id: str) -> dict | None:
        return next((dj for dj in self.dispatched_jobs if dj["job_id"] == job_id), None)

    def _interrupt_machine_job(self, m: dict, t: int, new_status: str, timer: int, reason: str):
        job = m["job"]
        if job and job.get("dispatched"):
            dj = self._find_dispatched_job(job["id"])
            if dj is not None:
                dj["status"] = "INTERRUPTED"
                dj["remaining"] = max(1, int(job["remaining"]))
                dj["delayed"] = True
                dj["interrupted_count"] += 1
                self._record_deviation(dj, t, "interrupted", f"{reason}; remaining {dj['remaining']}h")
        elif job:
            self.job_queue.insert(0, job)
        m.update(status=new_status, timer=timer, job=None)

    # ---------------------------------------------------------- cloud
    def _intensity(self, srv, hr):
        return self.factor * REGION_MULT[srv["region"]] * CARBON_PROFILE[hr]

    def _place(self, wl, hr):
        pol = self.cfg["cloud_policy"]
        ok = [s for s in self.servers if s["cpu_cap"] - s["cpu_used"] >= wl["cpu"] and s["mem_cap"] - s["mem_used"] >= wl["mem"]]
        if not ok:
            return None, None
        def free_after(s): return s["cpu_cap"] - s["cpu_used"] - wl["cpu"]
        def util(s): return s["cpu_used"] / s["cpu_cap"]
        def on(s): return 0 if s["workloads"] else 1
        keys = {"FIRST_FIT": lambda s: (s["id"],), "BEST_FIT": lambda s: (free_after(s), s["id"]),
                "CONSOLIDATE": lambda s: (on(s), free_after(s), s["id"]), "SPREAD": lambda s: (util(s), s["id"]),
                "CARBON_AWARE": lambda s: (self._intensity(s, hr), on(s), s["id"])}[pol]
        best = min(ok, key=keys)
        expl = {"policy": pol, "rule": CLOUD_RULES[pol], "chosen": best["id"],
                "candidates": [{"server": s["id"], "free_cpu_after": free_after(s), "utilisation": round(util(s), 3),
                                "powered_on": bool(s["workloads"]), "intensity_kg_per_kwh": round(self._intensity(s, hr), 4)} for s in ok]}
        return best, expl

    def _enqueue_factory_workloads(self, t: int, n_running: int, step_events: list[tuple[str, str]]):
        added = 0
        def add_wl(cpu: int, mem: int, rem: int, source: str, factory_event: str):
            nonlocal added
            if added >= MAX_FACTORY_WORKLOADS_PER_STEP:
                return
            self.wl_seq += 1
            self.wl_queue.append({"id": f"WL{self.wl_seq:04d}", "cpu": cpu, "mem": mem, "remaining": rem,
                                  "arrived": t, "source": source, "factory_event": factory_event})
            self.tot["workloads_generated_factory"] += 1
            self.wl_by_source[source] += 1
            added += 1

        if n_running > 0:
            cpu = 2 if n_running <= 2 else 4
            add_wl(cpu, cpu * 2, 2, "factory_telemetry", f"telemetry:{n_running}_running_machines")
        # Prioritize alerts first, then job lifecycle events, within the per-step cap
        ordered = sorted(step_events, key=lambda ev: (0 if ev[0] in ("machine_failure", "preventive_maintenance") else 1, ev[0], ev[1]))
        for typ, entity in ordered:
            if typ in ("machine_failure", "preventive_maintenance"):
                add_wl(4, 16, 3, "factory_alert", f"{typ}:{entity}")
            elif typ in ("job_start", "job_done"):
                add_wl(2, 4, 2, "factory_job_event", f"{typ}:{entity}")

    def _cloud_step(self, t, hr, n_running: int = 0, step_events: list[tuple[str, str]] | None = None):
        c = self.cfg
        mode = c["cloud_workload_mode"]
        if mode in ("poisson", "hybrid"):
            for _ in range(int(self.rng_c.poisson(c["workload_rate"]))):
                self.wl_seq += 1
                cpu = int(self.rng_c.choice([2, 4, 8]))
                self.wl_queue.append({"id": f"WL{self.wl_seq:04d}", "cpu": cpu, "mem": cpu * int(self.rng_c.choice([2, 4])),
                                      "remaining": int(self.rng_c.integers(2, 7)), "arrived": t,
                                      "source": "poisson", "factory_event": None})
                self.tot["workloads_generated_poisson"] += 1
                self.wl_by_source["poisson"] += 1
        if mode in ("factory_driven", "hybrid"):
            self._enqueue_factory_workloads(t, n_running, step_events or [])

        waiting = []
        for wl in self.wl_queue:
            srv, expl = self._place(wl, hr)
            if srv is None:
                waiting.append(wl)
                continue
            srv["cpu_used"] += wl["cpu"]; srv["mem_used"] += wl["mem"]; srv["workloads"].append(wl)
            self.tot["workloads_started"] += 1
            self.tot["wait_steps_total"] += t - wl["arrived"]
            src_tag = wl.get("source", "poisson")
            ev_note = f" [{src_tag}: {wl['factory_event']}]" if wl.get("factory_event") else f" [{src_tag}]"
            self._log(t, "allocation", wl["id"], f"{wl['id']} ({wl['cpu']} cpu) -> server {srv['id']} [{c['cloud_policy']}]{ev_note}", expl)
        self.wl_queue = waiting
        kw_total, em_total, utils = 0.0, 0.0, []
        for s in self.servers:
            if s["workloads"]:
                u_ = s["cpu_used"] / s["cpu_cap"]
                kw = 0.05 * s["cpu_cap"] + (0.15 - 0.05) * s["cpu_cap"] * u_  # ASSUMED linear power model
                kw_total += kw
                em_total += carbon.emissions_kg(kw, self._intensity(s, hr))
                utils.append(u_)
                self.tot["server_on_steps"] += 1
        self.tot["cloud_energy_kwh"] += kw_total
        self.tot["cloud_emissions_kg"] += em_total
        self.tot["util_sum"] += float(np.mean(utils)) if utils else 0.0
        self.tot["queue_sum"] += len(self.wl_queue)
        for s in self.servers:
            for wl in list(s["workloads"]):
                wl["remaining"] -= 1
                if wl["remaining"] <= 0:
                    s["workloads"].remove(wl); s["cpu_used"] -= wl["cpu"]; s["mem_used"] -= wl["mem"]
                    self.tot["workloads_completed"] += 1
                    self._log(t, "workload_done", wl["id"], f"{wl['id']} finished on server {s['id']}")

    def run(self, n: int):
        if not 1 <= int(n) <= 2000:
            raise ValueError("steps must be 1..2000")
        for _ in range(int(n)):
            self.step()

    # ---------------------------------------------------------- views
    def schedule_status(self) -> dict:
        if not self.dispatched_schedule:
            return {"active": False, "execution_mode": self.execution_mode, "jobs": [], "deviations": []}
        ds = self.dispatched_schedule
        d0 = ds["dispatch_step"]
        completed = [j for j in self.dispatched_jobs if j["status"] == "COMPLETED"]
        pending = [j for j in self.dispatched_jobs if j["status"] == "PENDING"]
        running = [j for j in self.dispatched_jobs if j["status"] == "RUNNING"]
        interrupted = [j for j in self.dispatched_jobs if j["status"] == "INTERRUPTED"]
        delayed = [j for j in self.dispatched_jobs if j["delayed"]]
        all_done = len(completed) == len(self.dispatched_jobs) and len(self.dispatched_jobs) > 0
        actual_mk = (max(j["actual_end_step"] - d0 for j in completed) if all_done else max(0, self.step_no - d0))
        return {
            "active": True,
            "execution_mode": self.execution_mode,
            "dispatch_id": ds["dispatch_id"],
            "policy": ds["policy"],
            "candidate_id": ds["candidate_id"],
            "dispatch_step": d0,
            "source_twin_step": ds["source_twin_step"],
            "allow_random_arrivals": ds["allow_random_arrivals"],
            "bound_queued_jobs": ds["bound_queued_jobs"],
            "preserved_unscheduled_queue": ds["preserved_unscheduled_queue"],
            "planned": ds["planned"],
            "actual": {
                "elapsed_steps": max(0, self.step_no - d0),
                "actual_makespan_h": actual_mk,
                "all_completed": all_done,
                "completed_jobs": len(completed),
                "running_jobs": len(running),
                "pending_jobs": len(pending),
                "interrupted_jobs": len(interrupted),
                "delayed_jobs": len(delayed),
                "total_tardiness_h": sum(j["tardiness_h"] for j in self.dispatched_jobs),
                "dispatched_energy_kwh": round(self.tot["dispatched_energy_kwh"], 4),
                "dispatched_emissions_kg": round(self.tot["dispatched_emissions_kg"], 4),
                "factory_energy_kwh": round(self.tot["factory_energy_kwh"], 4),
                "factory_emissions_kg": round(self.tot["factory_emissions_kg"], 4),
                "standby_energy_kwh": round(self.tot["standby_energy_kwh"], 4),
            },
            "jobs": [
                {
                    "job_id": j["job_id"],
                    "planned_machine_id": j["planned_machine_id"],
                    "actual_machine_id": (f"M{j['actual_machine']}" if j["actual_machine"] is not None else None),
                    "planned_start": j["planned_start"],
                    "planned_end": j["planned_end"],
                    "actual_start": (j["actual_start_step"] - d0 if j["actual_start_step"] is not None else None),
                    "actual_end": (j["actual_end_step"] - d0 if j["actual_end_step"] is not None else None),
                    "duration_h": j["duration_h"],
                    "remaining": j["remaining"],
                    "deadline_h": j["deadline_h"],
                    "tardiness_h": j["tardiness_h"],
                    "status": j["status"],
                    "delayed": j["delayed"],
                    "origin": j["origin"],
                    "deviation_reasons": j["deviation_reasons"],
                }
                for j in self.dispatched_jobs
            ],
            "deviations": list(self.schedule_deviations),
            "boundary_note": ("Dispatched-job energy/CO2 covers only scheduled jobs during active run steps; "
                              "total factory energy also includes pre-existing jobs and 2 kW machine standby; "
                              "cloud energy and Module 2 historical steel reference demand are separate boundaries."),
        }

    def metrics(self) -> dict:
        t, n = self.tot, max(self.step_no, 1)
        started = max(t["workloads_started"], 1)
        return {**{k: round(v, 4) for k, v in t.items()},
                "steps": self.step_no,
                "total_emissions_kg": round(t["factory_emissions_kg"] + t["cloud_emissions_kg"], 4),
                "total_energy_kwh": round(t["factory_energy_kwh"] + t["cloud_energy_kwh"], 4),
                "mean_cloud_utilisation_active": round(t["util_sum"] / n, 4),
                "mean_workload_wait_steps": round(t["wait_steps_total"] / started, 4),
                "mean_workload_queue": round(t["queue_sum"] / n, 4)}

    def cloud_state(self) -> dict:
        hr = self.hour()
        return {"policy": self.cfg["cloud_policy"], "rule": CLOUD_RULES[self.cfg["cloud_policy"]],
                "workload_mode": self.cfg["cloud_workload_mode"],
                "workloads_by_source": dict(self.wl_by_source),
                "servers": [{"id": s["id"], "region": s["region"], "cpu_cap": s["cpu_cap"], "cpu_used": s["cpu_used"],
                             "mem_cap": s["mem_cap"], "mem_used": s["mem_used"],
                             "utilisation": round(s["cpu_used"] / s["cpu_cap"], 3), "powered_on": bool(s["workloads"]),
                             "intensity_kg_per_kwh": round(self._intensity(s, hr), 4),
                             "workloads": [{"id": w["id"], "cpu": w["cpu"], "remaining": w["remaining"],
                                            "source": w.get("source", "poisson"), "factory_event": w.get("factory_event")}
                                           for w in s["workloads"]]}
                            for s in self.servers],
                "queue": [{"id": w["id"], "cpu": w["cpu"], "mem": w["mem"],
                           "source": w.get("source", "poisson"), "factory_event": w.get("factory_event")}
                          for w in self.wl_queue],
                "kind": "Simulated (not real cloud infrastructure)",
                "assumptions": "Region multipliers, hourly profile, server power model and factory workload sizing are simulated assumptions."}

    def state(self) -> dict:
        return {"step": self.step_no, "hour_of_day": self.hour(), "config": self.cfg,
                "session_id": self.session_id, "revision": self.factory_revision,
                "execution_mode": self.execution_mode,
                "machines": [{k: m[k] for k in ("id", "type", "status", "wear", "risk", "sensors", "sensors_step", "jobs_done", "failures", "timer")}
                             | {"job": m["job"]["id"] if m["job"] else None,
                                "job_remaining": int(m["job"]["remaining"]) if m["job"] else None,
                                "sensors_stale": bool(m["risk"] is None and m["sensors"] is not None)}
                             for m in self.machines],
                "job_queue": [j["id"] for j in self.job_queue],
                "schedule": self.schedule_status(),
                "cloud": self.cloud_state(),
                "metrics": self.metrics(), "events_total": len(self.events) + self.dropped_events,
                "kind": "Simulated (not live telemetry)"}

    def scheduling_snapshot(self) -> dict:
        """Read-only machine availability, risk and queued-job snapshot for Module 4."""
        machines = []
        for m in self.machines:
            if m["status"] == "RUNNING" and m["job"]:
                avail = max(0, int(m["job"]["remaining"]))
            elif m["status"] in ("FAILED", "MAINTENANCE"):
                avail = max(0, int(m["timer"]))
            else:
                avail = 0
            risk = None if m["risk"] is None else round(float(m["risk"]), 4)
            prov = ("Module 1 benchmark score on simulated Twin sensors (not an hourly failure probability)"
                    if risk is not None else "Unknown (no active sensor risk score)")
            machines.append({
                "id": f"M{m['id']}",
                "machine_index": int(m["id"]),
                "machine_type": m["type"],
                "status": m["status"],
                "wear_min": round(float(m["wear"]), 2),
                "active_job": m["job"]["id"] if m["job"] else None,
                "available_from_h": avail,
                "blocked_intervals": [[0, avail]] if avail > 0 else [],
                "risk_score": risk,
                "risk_provenance": prov,
            })
        queued = [{"id": j["id"], "duration_h": int(j["remaining"]), "power_kw": round(float(j["power_kw"]), 1),
                   "arrived_step": int(j["arrived"])} for j in self.job_queue]
        return {"twin_session_id": self.session_id, "twin_revision": int(self.factory_revision),
                "twin_step": int(self.step_no), "hour_of_day": int(self.hour()),
                "machines": machines, "queued_jobs": queued}


# ------------------------------------------------------------------ what-if
def _run(cfg, steps):
    s = Simulation(cfg)
    s.run(steps)
    return s.metrics()


def compare_cloud_policies(cfg: dict, steps: int) -> dict:
    rows = [{"policy": p, "metrics": _run({**cfg, "cloud_policy": p}, steps)} for p in CLOUD_POLICIES]
    return {"steps": steps, "base_config": validate_config(cfg), "rows": rows,
            "note": "Same seed and identical workload arrivals for every policy. Simulated; no winner implied.",
            "kind": "Simulated"}


def compare_maintenance(cfg: dict, steps: int) -> dict:
    rows = [{"policy": p, "metrics": _run({**cfg, "maintenance_policy": p}, steps)} for p in MAINT_POLICIES]
    return {"steps": steps, "base_config": validate_config(cfg), "rows": rows,
            "note": "Failures are drawn from the Module 1 benchmark model on simulated sensors; not real-world evidence.",
            "kind": "Simulated"}


SWEEPABLE = {"hazard_scale", "job_rate", "workload_rate", "wear_per_step", "n_servers", "n_machines"}


def sweep(cfg: dict, param: str, values: list, steps: int) -> dict:
    if param not in SWEEPABLE:
        raise ValueError(f"param must be one of {sorted(SWEEPABLE)}")
    if not 1 <= len(values) <= 12:
        raise ValueError("provide 1..12 values")
    rows = [{"value": v, "metrics": _run({**cfg, param: v}, steps)} for v in values]
    return {"param": param, "steps": steps, "rows": rows, "kind": "Simulated"}


_SIM: Simulation | None = None


def get_sim() -> Simulation:
    global _SIM
    if _SIM is None:
        _SIM = Simulation()
    return _SIM


def initialize(cfg: dict) -> Simulation:
    global _SIM
    _SIM = Simulation(cfg)
    return _SIM
