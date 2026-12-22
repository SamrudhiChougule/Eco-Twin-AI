"""Module 4: machine-aware, energy-forecast-aware, carbon-aware production scheduling.

Model: parallel machines with optional availability/blocked intervals and optional
model-derived machine risk indicators, non-preemptive jobs, hourly time slots.
Backfilling is permitted so deferring a job to a cleaner/cheaper/lower-demand hour
does not block later jobs from using earlier gaps.

Time origin:
* Slot t = 0 represents the start of the planning window (for Twin-snapshot
  scenarios, t = 0 corresponds to the Twin's current simulation step, and wall-clock
  hour-of-day is `(start_hour + t) % 24`).

Risk separation & interpretation:
* Job risk `r_j in [0, 1]` and machine risk `r_m in [0, 1]` (or `None` when unknown)
  are stored and reported separately (`job_risk_exposure` vs `machine_risk_exposure`).
* Classifier risk scores are uncalibrated indicators, NOT calibrated hourly
  failure probabilities. Unknown machine risk (`None`) is treated as unknown,
  never coerced to 0.0.

Forecast background demand:
* Optional `background_load_kw` accepts Module 2's 24-hour aggregated forecast
  (kWh per hour == mean kW). If a schedule extends beyond the 24h forecast horizon,
  hours >= 24 fall back cyclically (`t % 24`) and are explicitly reported via
  `fallback_hours_used` and `fallback_note` rather than presented as new predictions.
"""
from __future__ import annotations

import copy
import numpy as np

from . import carbon, energy
from .profiles import BASE_PRICE_PER_KWH, CARBON_PROFILE, PRICE_PROFILE

POLICIES = ["FIFO", "COST_AWARE", "CARBON_AWARE", "RISK_AWARE", "COMBINED"]
POLICY_RULES = {
    "FIFO": "Jobs in given order; each starts at the earliest available slot on an open machine (preferring demand-limit satisfaction if set).",
    "COST_AWARE": "Jobs in earliest-deadline order; each starts at the on-time slot with the lowest energy cost (tie-breaking by lower combined load when forecast-aware).",
    "CARBON_AWARE": "Jobs in earliest-deadline order; each starts at the on-time slot with the lowest estimated emissions (tie-breaking by lower combined load when forecast-aware).",
    "RISK_AWARE": "Jobs ordered by risk/duration (descending, WSPT); prefers earlier completion and lower machine risk when machine risks are provided.",
    "COMBINED": "Jobs in earliest-deadline order; each slot minimises a weighted sum of min-max normalised finish time, cost, emissions, risk exposure, and optional peak demand.",
}
HORIZON = 600  # hourly slots tracked per machine
DEFAULT_WEIGHTS = {"time": 0.25, "cost": 0.25, "carbon": 0.25, "risk": 0.25}


def _validate_machines(raw_machines: list[dict] | None, n_machines_raw: int | None) -> list[dict]:
    if raw_machines is None:
        n_m = int(1 if n_machines_raw is None else n_machines_raw)
        if n_m < 1 or n_m > 50:
            raise ValueError("n_machines must be between 1 and 50")
        return [{"id": f"M{i}", "status": "IDLE", "available_from_h": 0, "blocked_intervals": [],
                 "risk_score": None, "risk_provenance": "not_provided", "active_job": None,
                 "wear_min": None, "machine_type": None} for i in range(n_m)]
    if not raw_machines or len(raw_machines) > 50:
        raise ValueError("machines must contain between 1 and 50 entries")
    if n_machines_raw is not None and int(n_machines_raw) != len(raw_machines):
        raise ValueError("n_machines must match len(machines)")
    ids, clean = set(), []
    for i, m in enumerate(raw_machines):
        mid = str(m.get("id", f"M{i}"))
        if mid in ids:
            raise ValueError(f"duplicate machine id: {mid}")
        ids.add(mid)
        status = str(m.get("status", "IDLE")).upper()
        avail = int(m.get("available_from_h", HORIZON if status == "UNAVAILABLE" else 0))
        if avail < 0:
            raise ValueError(f"machine {mid}: available_from_h must be >= 0")
        raw_blk = m.get("blocked_intervals") or []
        blk = []
        for iv in raw_blk:
            if len(iv) != 2:
                raise ValueError(f"machine {mid}: blocked interval must be [start, end]")
            s0, s1 = int(iv[0]), int(iv[1])
            if s0 < 0 or s1 < s0:
                raise ValueError(f"machine {mid}: invalid blocked interval {iv}")
            blk.append([s0, s1])
        rs = m.get("risk_score")
        if rs is not None:
            rs = float(rs)
            if not np.isfinite(rs) or not 0.0 <= rs <= 1.0:
                raise ValueError(f"machine {mid}: risk_score must be within [0, 1]")
        prov = str(m.get("risk_provenance") or ("unknown" if rs is None else "provided"))
        clean.append({
            "id": mid, "status": status, "available_from_h": avail, "blocked_intervals": blk,
            "risk_score": rs, "risk_provenance": prov,
            "active_job": m.get("active_job"), "wear_min": m.get("wear_min"), "machine_type": m.get("machine_type"),
        })
    return clean


def _build_occupancy(machines: list[dict]) -> np.ndarray:
    occ = np.zeros((len(machines), HORIZON), dtype=bool)
    for idx, m in enumerate(machines):
        if m["available_from_h"] > 0:
            occ[idx, :min(m["available_from_h"], HORIZON)] = True
        for b0, b1 in m["blocked_intervals"]:
            if b0 < HORIZON and b1 > 0:
                occ[idx, max(0, b0):min(HORIZON, b1)] = True
    return occ


def validate_scenario(sc: dict) -> dict:
    jobs = sc.get("jobs") or []
    if not jobs:
        raise ValueError("scenario needs at least one job")
    machines = _validate_machines(sc.get("machines"), sc.get("n_machines"))
    ids, clean = set(), []
    for j in jobs:
        jid = j.get("id")
        if jid in ids or jid is None:
            raise ValueError(f"job id missing or duplicated: {jid}")
        ids.add(jid)
        dur, pw, dl = int(j["duration_h"]), float(j["power_kw"]), int(j["deadline_h"])
        risk, pr = float(j.get("risk", 0.0)), int(j.get("priority", 1))
        if dur < 1 or dur > 48:
            raise ValueError(f"job {jid}: duration_h must be 1..48")
        if not np.isfinite(pw) or pw <= 0:
            raise ValueError(f"job {jid}: power_kw must be > 0")
        if dl < 1:
            raise ValueError(f"job {jid}: deadline_h must be >= 1")
        if not np.isfinite(risk) or not 0 <= risk <= 1:
            raise ValueError(f"job {jid}: risk must be within [0,1]")
        clean.append({"id": jid, "duration_h": dur, "power_kw": pw, "deadline_h": dl,
                      "risk": risk, "priority": pr, "origin": j.get("origin", "scenario")})
    occ = _build_occupancy(machines)
    if occ.all():
        raise ValueError("all machines are unavailable across the scheduling horizon")
    max_dur = max(j["duration_h"] for j in clean)
    if not any(not occ[m, s0:s0 + max_dur].any()
               for m in range(len(machines)) for s0 in range(0, HORIZON - max_dur + 1)):
        raise ValueError("no machine has enough contiguous open capacity for all jobs")
    pp = sc.get("price_profile") or PRICE_PROFILE
    cp = sc.get("carbon_profile") or CARBON_PROFILE
    if len(pp) != 24 or len(cp) != 24 or min(pp) < 0 or min(cp) < 0:
        raise ValueError("profiles need 24 non-negative values")
    start_hour = int(sc.get("start_hour", 0) or 0)
    if not 0 <= start_hour <= 23:
        raise ValueError("start_hour must be 0..23")
    bg = sc.get("background_load_kw")
    if bg is not None:
        bg = [float(v) for v in bg]
        if not bg or any((not np.isfinite(v) or v < 0) for v in bg):
            raise ValueError("background_load_kw values must be finite and >= 0")
    dl_kw = sc.get("demand_limit_kw")
    if dl_kw is not None:
        dl_kw = float(dl_kw)
        if not np.isfinite(dl_kw) or dl_kw <= 0:
            raise ValueError("demand_limit_kw must be > 0")
    pen = float(sc.get("peak_penalty_weight", 0.0) or 0.0)
    if not np.isfinite(pen) or pen < 0:
        raise ValueError("peak_penalty_weight must be >= 0")
    bp = float(sc.get("base_price", BASE_PRICE_PER_KWH))
    fk = float(sc.get("factor_kg_per_kwh", carbon.active_factor()))
    if not np.isfinite(bp) or bp < 0 or not np.isfinite(fk) or fk < 0:
        raise ValueError("base_price and factor_kg_per_kwh must be finite and >= 0")
    return {
        "jobs": clean, "n_machines": len(machines), "machines": machines, "start_hour": start_hour,
        "price_profile": list(pp), "carbon_profile": list(cp),
        "base_price": bp, "factor_kg_per_kwh": fk, "factor_meta": sc.get("factor_meta"),
        "background_load_kw": bg, "background_load_source": sc.get("background_load_source"),
        "demand_limit_kw": dl_kw, "peak_penalty_weight": pen,
        "seed": sc.get("seed"), "source": sc.get("source", "benchmark"), "twin_step": sc.get("twin_step"),
        "twin_session_id": sc.get("twin_session_id"), "twin_revision": sc.get("twin_revision"),
    }


def _sample_job_risks(n_jobs: int, seed: int, risk_source: str, rng: np.random.Generator) -> np.ndarray:
    if risk_source == "m1_benchmark":
        from . import maintenance
        df = maintenance.load_ai4i().sample(n_jobs, random_state=seed)
        return maintenance.predict_proba_rows(df)
    if risk_source == "random_assumed":
        return rng.uniform(0, 0.6, n_jobs)
    raise ValueError("risk_source must be m1_benchmark or random_assumed")


def generate_scenario(seed: int = 42, n_jobs: int = 12, n_machines: int = 2, risk_source: str = "m1_benchmark",
                      source: str = "benchmark", use_forecast: bool = False,
                      demand_limit_kw: float | None = None, peak_penalty_weight: float = 0.0) -> dict:
    if not 1 <= n_jobs <= 60:
        raise ValueError("n_jobs must be 1..60")
    if source not in ("benchmark", "twin"):
        raise ValueError("source must be benchmark or twin")
    rng = np.random.default_rng(seed)

    machines_out = None
    start_hour = 0
    twin_step = None
    queued_jobs = []
    eff_machines = n_machines
    if source == "twin":
        from . import twin
        snap = twin.get_sim().scheduling_snapshot()
        machines_out = snap["machines"]
        eff_machines = len(machines_out)
        start_hour = snap["hour_of_day"]
        twin_step = snap["twin_step"]
        queued_jobs = snap["queued_jobs"][:n_jobs]

    n_gen = max(0, n_jobs - len(queued_jobs))
    dur = rng.integers(1, 7, max(n_jobs, 1))
    pw = rng.uniform(20, 150, max(n_jobs, 1)).round(1)
    total = (dur[:n_gen].sum() + sum(q["duration_h"] for q in queued_jobs)) / max(eff_machines, 1)
    slack = rng.integers(2, 26, max(n_jobs, 1))
    dl = (dur + np.maximum(slack, (total * rng.uniform(0.5, 1.6, max(n_jobs, 1))).astype(int))).astype(int)
    prio = rng.integers(1, 4, max(n_jobs, 1))
    risks = _sample_job_risks(n_jobs, seed, risk_source, rng)

    jobs = []
    for idx, q in enumerate(queued_jobs):
        q_dur = max(1, min(48, int(q["duration_h"])))
        q_dl = max(q_dur + 2, int(q_dur + max(int(slack[idx]), int(total))))
        jobs.append({"id": q["id"], "duration_h": q_dur, "power_kw": float(q["power_kw"]),
                     "deadline_h": q_dl, "priority": 2, "risk": round(float(risks[idx]), 4), "origin": "twin_queue"})
    for i in range(n_gen):
        k = len(queued_jobs) + i
        jobs.append({"id": f"J{i + 1:02d}", "duration_h": int(dur[i]), "power_kw": float(pw[i]),
                     "deadline_h": int(dl[i]), "priority": int(prio[i]),
                     "risk": round(float(risks[k]), 4), "origin": "seeded_planning"})

    cfg = carbon.get_config()
    out = {
        "seed": seed, "source": source, "n_machines": eff_machines, "start_hour": start_hour,
        "jobs": jobs, "risk_source": risk_source,
        "price_profile": PRICE_PROFILE, "carbon_profile": CARBON_PROFILE,
        "base_price": BASE_PRICE_PER_KWH,
        "factor_kg_per_kwh": float(cfg["active"]["factor_kg_per_kwh"]),
        "factor_meta": cfg["active"],
        "demand_limit_kw": demand_limit_kw, "peak_penalty_weight": float(peak_penalty_weight or 0.0),
        "labels": {
            "jobs": ("Twin queued jobs + seeded planning jobs" if queued_jobs else "Assumed/generated (seeded)"),
            "risk": ("Predicted by Module 1 on sampled AI4I rows (job-level)" if risk_source == "m1_benchmark"
                     else "Assumed (random, job-level)"),
            "machines": ("Digital Twin snapshot (Module 6 -> Module 4)" if source == "twin" else "Identical benchmark machines"),
            "profiles": "Assumed 24h price & carbon multipliers",
            "factor": f"Configured carbon factor ({cfg['active_id']})",
        },
    }
    if machines_out is not None:
        out["machines"] = machines_out
        out["twin_step"] = twin_step
        out["twin_session_id"] = snap["twin_session_id"]
        out["twin_revision"] = snap["twin_revision"]
        out["time_origin_note"] = f"Slot 0 = Digital Twin step {twin_step} (hour {start_hour:02d}:00)."
    if use_forecast:
        hf = energy.hourly_forecast(24)
        out["background_load_kw"] = [round(float(v), 3) for v in hf["hourly_kwh"]]
        out["background_load_source"] = hf["provenance"]
        out["forecast_origin"] = hf["origin"]
        out["forecast_horizon_h"] = hf["horizon_hours"]
        out["background_load_fallback"] = "Hours >= 24 repeat the 24h reference profile cyclically as a planning assumption (not new predictions)."
    return validate_scenario_preserving_meta(out)


def validate_scenario_preserving_meta(raw: dict) -> dict:
    validate_scenario(raw)
    return raw


def refresh_carbon(scenario: dict) -> dict:
    """Return a copy of scenario updated with the latest active carbon configuration."""
    validate_scenario(scenario)
    out = copy.deepcopy(scenario)
    cfg = carbon.get_config()
    out["factor_kg_per_kwh"] = float(cfg["active"]["factor_kg_per_kwh"])
    out["factor_meta"] = cfg["active"]
    if isinstance(out.get("labels"), dict):
        out["labels"]["factor"] = f"Refreshed carbon factor ({cfg['active_id']})"
    return out


def _cost(sc, power, s, dur):
    sh = sc["start_hour"]
    return sum(power * sc["base_price"] * sc["price_profile"][(sh + t) % 24] for t in range(s, s + dur))


def _emis(sc, power, s, dur):
    sh = sc["start_hour"]
    return sum(carbon.emissions_kg(power, sc["factor_kg_per_kwh"] * sc["carbon_profile"][(sh + t) % 24])
               for t in range(s, s + dur))


def _bg_at(bg: list[float] | None, t: int, start_hour: int = 0) -> float:
    return 0.0 if bg is None else float(bg[(start_hour + t) % len(bg)])


def _order(policy, jobs):
    idx = list(range(len(jobs)))
    if policy == "FIFO":
        return idx
    if policy == "RISK_AWARE":
        return sorted(idx, key=lambda i: (-jobs[i]["risk"] / jobs[i]["duration_h"], i))
    return sorted(idx, key=lambda i: (jobs[i]["deadline_h"], -jobs[i]["priority"], i))


def _machine_risk_map(machines: list[dict]) -> tuple[bool, list[float], float]:
    known = [m["risk_score"] for m in machines if m["risk_score"] is not None]
    if not known:
        return False, [0.0] * len(machines), 0.0
    # Unknown machine risk is never treated as 0.0; apply an explicit conservative fallback penalty.
    unknown_eff = max(0.5, float(np.mean(known)))
    return True, [unknown_eff if m["risk_score"] is None else float(m["risk_score"]) for m in machines], unknown_eff


def schedule(scenario: dict, policy: str, weights: dict | None = None) -> dict:
    if policy not in POLICIES:
        raise ValueError(f"unknown policy {policy}")
    sc = validate_scenario(scenario)
    w = dict(DEFAULT_WEIGHTS)
    if weights:
        w.update(weights)
        if any(v < 0 for v in w.values()) or sum(w.values()) <= 0:
            raise ValueError("weights must be >= 0 with a positive sum")
        tot = sum(w.values())
        w = {k: v / tot for k, v in w.items()}

    jobs = sc["jobs"]
    machines = sc["machines"]
    occ = _build_occupancy(machines)
    bg = sc["background_load_kw"]
    sh = sc["start_hour"]
    dl_kw = sc["demand_limit_kw"]
    peak_pen = sc["peak_penalty_weight"]
    has_bg = bg is not None
    has_m_risk, eff_m_risk, unknown_eff = _machine_risk_map(machines)
    sched_load = np.zeros(HORIZON, dtype=float)
    out, infeasible = {}, []

    def fits(m, s0, d):
        return s0 + d <= HORIZON and not occ[m, s0:s0 + d].any()

    def slot_load_stats(s0: int, d: int, pw: float) -> tuple[float, float]:
        if not has_bg and dl_kw is None and peak_pen <= 0:
            return 0.0, 0.0
        peak, excess = 0.0, 0.0
        for t in range(s0, s0 + d):
            tot_t = _bg_at(bg, t, sh) + float(sched_load[t]) + pw
            if tot_t > peak:
                peak = tot_t
            if dl_kw is not None and tot_t > dl_kw:
                excess += tot_t - dl_kw
        return excess, peak

    for i in _order(policy, jobs):
        j = jobs[i]
        d, latest = j["duration_h"], j["deadline_h"] - j["duration_h"]
        if latest < 0:
            infeasible.append({"job_id": j["id"], "reason": f"deadline {j['deadline_h']}h is shorter than duration {d}h"})
        cands = [(s0, m) for m in range(len(occ)) for s0 in range(0, min(latest, HORIZON - d) + 1) if fits(m, s0, d)]
        if not cands:
            if latest >= 0:
                infeasible.append({"job_id": j["id"], "reason": "no free window before the deadline on any available machine; scheduled late"})
            late_cands = []
            for m in range(len(occ)):
                s0 = max(latest + 1, 0)
                while s0 + d <= HORIZON and not fits(m, s0, d):
                    s0 += 1
                if s0 + d <= HORIZON:
                    late_cands.append((s0, m))
            if not late_cands:
                raise ValueError(f"job {j['id']} cannot fit within {HORIZON}h horizon on any available machine")
            cands = [min(late_cands)]

        if policy == "FIFO":
            if dl_kw is not None:
                key = lambda c: (1 if slot_load_stats(c[0], d, j["power_kw"])[0] > 0 else 0, c[0], c[1])
            else:
                key = lambda c: (c[0], c[1])
        elif policy == "RISK_AWARE":
            if not has_m_risk and dl_kw is None and not has_bg:
                key = lambda c: (c[0], c[1])
            else:
                def key(c):
                    s0, m = c
                    ex, pk = slot_load_stats(s0, d, j["power_kw"])
                    r_score = j["risk"] * (s0 + d) + (eff_m_risk[m] * d if has_m_risk else 0.0)
                    return (1 if ex > 0 else 0, round(r_score, 9), s0 + d, eff_m_risk[m], pk if has_bg else 0.0, s0, m)
        elif policy == "COST_AWARE":
            def key(c):
                s0, m = c
                ex, pk = slot_load_stats(s0, d, j["power_kw"])
                return (1 if ex > 0 else 0, round(_cost(sc, j["power_kw"], s0, d), 9), pk if has_bg else 0.0, s0, m)
        elif policy == "CARBON_AWARE":
            def key(c):
                s0, m = c
                ex, pk = slot_load_stats(s0, d, j["power_kw"])
                return (1 if ex > 0 else 0, round(_emis(sc, j["power_kw"], s0, d), 9), pk if has_bg else 0.0, s0, m)
        else:
            raw_rows, load_rows = [], []
            for s0, m in cands:
                ex, pk = slot_load_stats(s0, d, j["power_kw"])
                r_term = j["risk"] * (s0 + d) + (eff_m_risk[m] * d if has_m_risk else 0.0)
                raw_rows.append([s0 + d, _cost(sc, j["power_kw"], s0, d), _emis(sc, j["power_kw"], s0, d), r_term])
                load_rows.append((ex, pk))
            vals = np.array(raw_rows, dtype=float)
            rng_ = vals.max(0) - vals.min(0)
            norm = np.where(rng_ > 0, (vals - vals.min(0)) / np.where(rng_ > 0, rng_, 1), 0.0)
            score = norm @ np.array([w["time"], w["cost"], w["carbon"], w["risk"]])
            if peak_pen > 0:
                pks = np.array([x[1] for x in load_rows], dtype=float)
                pk_rng = pks.max() - pks.min()
                pk_norm = np.zeros_like(pks) if pk_rng == 0 else (pks - pks.min()) / pk_rng
                score = score + peak_pen * pk_norm
            sc_map = {c: (1 if load_rows[idx][0] > 0 else 0, float(score[idx]), load_rows[idx][1] if has_bg else 0.0, c[0], c[1])
                      for idx, c in enumerate(cands)}
            key = lambda c: sc_map[c]

        s, m = min(cands, key=key)
        occ[m, s:s + d] = True
        sched_load[s:s + d] += j["power_kw"]
        e = s + d
        m_info = machines[m]
        out[i] = {
            "job_id": j["id"], "machine": m, "machine_id": m_info["id"], "start": s, "end": e,
            "duration_h": d, "power_kw": j["power_kw"],
            "energy_kwh": j["power_kw"] * d, "cost": _cost(sc, j["power_kw"], s, d),
            "emissions_kg": _emis(sc, j["power_kw"], s, d), "deadline_h": j["deadline_h"],
            "tardiness": max(0, e - j["deadline_h"]), "on_time": e <= j["deadline_h"],
            "risk": j["risk"], "priority": j["priority"], "origin": j.get("origin", "scenario"),
            "machine_risk_score": m_info["risk_score"], "machine_risk_provenance": m_info["risk_provenance"],
        }

    asg = [out[i] for i in sorted(out)]
    mk = max(a["end"] for a in asg)
    busy = sum(a["end"] - a["start"] for a in asg)
    comb = [_bg_at(bg, t, sh) + float(sched_load[t]) for t in range(mk)]
    violations = []
    if dl_kw is not None:
        for t in range(mk):
            if comb[t] > dl_kw + 1e-9:
                violations.append({"hour": t, "hour_of_day": (sh + t) % 24,
                                   "combined_kw": round(comb[t], 3),
                                   "background_kw": round(_bg_at(bg, t, sh), 3),
                                   "scheduled_kw": round(float(sched_load[t]), 3),
                                   "excess_kw": round(comb[t] - dl_kw, 3)})
    job_risk_exp = sum(a["risk"] * a["end"] for a in asg)
    known_m_asg = [a for a in asg if a["machine_risk_score"] is not None]
    unknown_m_asg = [a for a in asg if a["machine_risk_score"] is None]
    mach_risk_exp = (sum(a["machine_risk_score"] * (a["end"] - a["start"]) for a in known_m_asg)
                     if known_m_asg else None)
    unknown_m_penalty = (sum(unknown_eff * (a["end"] - a["start"]) for a in unknown_m_asg)
                         if (has_m_risk and unknown_m_asg) else 0.0)
    unknown_m_jobs = len(unknown_m_asg)
    fallback_hours = max(0, mk - len(bg)) if bg is not None else 0

    metrics = {
        "makespan_h": mk, "total_tardiness_h": sum(a["tardiness"] for a in asg),
        "late_jobs": sum(not a["on_time"] for a in asg), "jobs_completed": len(asg),
        "total_energy_kwh": sum(a["energy_kwh"] for a in asg), "total_cost": sum(a["cost"] for a in asg),
        "total_emissions_kg": sum(a["emissions_kg"] for a in asg),
        "job_risk_exposure": job_risk_exp,
        "machine_risk_exposure": mach_risk_exp,
        "unknown_machine_risk_penalty": unknown_m_penalty,
        "unknown_machine_risk_fallback": (unknown_eff if has_m_risk and unknown_m_asg else None),
        "unknown_machine_risk_jobs": unknown_m_jobs,
        "risk_exposure": job_risk_exp + (mach_risk_exp or 0.0) + unknown_m_penalty,
        "utilization": busy / (sc["n_machines"] * mk),
        "peak_scheduled_kw": float(sched_load[:mk].max()),
        "peak_combined_kw": float(max(comb)),
        "mean_combined_kw": float(sum(comb) / mk),
        "demand_limit_kw": dl_kw,
        "demand_limit_mode": ("soft_preference_with_violation_reporting" if dl_kw is not None else None),
        "demand_limit_exceeded": bool(violations),
        "demand_violation_hours": len(violations),
        "forecast_horizon_h": (len(bg) if bg is not None else 0),
        "fallback_hours_used": fallback_hours,
    }
    return {
        "policy": policy, "rule": POLICY_RULES[policy], "weights": w if policy == "COMBINED" else None,
        "assignments": asg, "metrics": metrics, "infeasible": infeasible,
        "demand_violations": violations,
        "fallback_note": ("Hours >= 24 reuse the 24h steel benchmark forecast cyclically as a planning assumption, not new predictions."
                          if fallback_hours > 0 else None),
        "risk_note": ("Job risk (r_j * completion), known machine risk (r_m * duration), and assumed unknown-risk penalty "
                      "(max(0.5, mean known r_m) * duration when mixed known/unknown) are kept separate; classifier scores are not hourly failure probabilities."),
        "kind": "Simulated schedule; metrics Calculated from it",
    }


def compare(scenario: dict, weights: dict | None = None) -> dict:
    sc = validate_scenario(scenario)
    runs = [schedule(sc, p, weights if p == "COMBINED" else None) for p in POLICIES]
    base = runs[0]["metrics"]
    for r in runs:
        r["vs_fifo_pct"] = {k: (None if base[k] == 0 else 100 * (r["metrics"][k] - base[k]) / base[k])
                            for k in ("makespan_h", "total_cost", "total_emissions_kg", "risk_exposure", "total_tardiness_h", "peak_combined_kw")}
    return {
        "scenario": {k: sc[k] for k in ("n_machines", "seed", "base_price", "factor_kg_per_kwh", "start_hour",
                                        "source", "demand_limit_kw", "peak_penalty_weight")}
        | {"n_jobs": len(sc["jobs"]), "forecast_aware": sc["background_load_kw"] is not None,
           "has_machine_risk": any(m["risk_score"] is not None for m in sc["machines"])},
        "runs": runs, "rules": POLICY_RULES,
        "note": "All policies ran on identical jobs, machines, profiles, demand background and carbon factor. No winner is implied; compare trade-offs.",
    }
