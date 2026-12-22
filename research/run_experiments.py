"""Standalone reproducible research evaluation runner for Eco-Twin AI (Phase 08).

Reuses existing backend services and trained artifacts without modifying
models, datasets, or core algorithms. Saves per-run raw CSVs, aggregated JSON
summaries, and publication-quality PNG figures under research/results/.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import platform
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import config as cfg_mod
from backend.services import carbon, energy, maintenance, optimization, scheduling, twin

RES_DIR = Path(__file__).resolve().parent / "results"
FIG_DIR = RES_DIR / "figures"
CFG_PATH = Path(__file__).resolve().parent / "experiment_config.json"


def load_cfg() -> dict:
    with open(CFG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def save_json(name: str, obj: dict | list):
    RES_DIR.mkdir(parents=True, exist_ok=True)
    with open(RES_DIR / name, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2)


def save_csv(name: str, rows: list[dict]):
    if not rows:
        return
    RES_DIR.mkdir(parents=True, exist_ok=True)
    keys = list(rows[0].keys())
    with open(RES_DIR / name, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(rows)


def stats_summary(vals: list[float]) -> dict:
    arr = [float(v) for v in vals if v is not None and np.isfinite(v)]
    if not arr:
        return {"n": 0, "mean": None, "median": None, "std": None, "min": None, "max": None}
    return {
        "n": len(arr),
        "mean": round(float(statistics.mean(arr)), 4),
        "median": round(float(statistics.median(arr)), 4),
        "std": round(float(statistics.stdev(arr)) if len(arr) > 1 else 0.0, 4),
        "min": round(float(min(arr)), 4),
        "max": round(float(max(arr)), 4),
    }


def safe_pct(val: float, base: float) -> float | None:
    if base is None or base == 0:
        return None
    return round(100.0 * (val - base) / base, 4)


# ------------------------------------------------------------------ 1. Models
def run_maintenance_model_eval():
    t0 = time.perf_counter()
    with open(ROOT / "backend" / "artifacts" / "training_report.json", "r", encoding="utf-8") as f:
        report = json.load(f)
    df = maintenance.load_ai4i()
    _, _, te_idx = maintenance.split(df)
    te = df.loc[te_idx]
    probs = maintenance.predict_proba_rows(te)
    bundle = maintenance.get_bundle()
    thr = float(bundle["threshold"])
    y_true = te[maintenance.TARGET].to_numpy()
    y_pred = (probs >= thr).astype(int)

    # Recompute exact confusion & accuracy from saved test split + saved model
    tn = int(((y_true == 0) & (y_pred == 0)).sum())
    fp = int(((y_true == 0) & (y_pred == 1)).sum())
    fn = int(((y_true == 1) & (y_pred == 0)).sum())
    tp = int(((y_true == 1) & (y_pred == 1)).sum())
    acc = (tp + tn) / len(y_true)
    maj_acc = float((y_true == 0).mean())
    no_skill_pr_auc = float(y_true.mean())

    # Explainability case studies (TP, TN, FP, FN)
    te_reset = te.reset_index(drop=True)
    case_indices = {}
    for label, mask in [
        ("true_positive", (y_true == 1) & (y_pred == 1)),
        ("true_negative", (y_true == 0) & (y_pred == 0)),
        ("false_positive", (y_true == 0) & (y_pred == 1)),
        ("false_negative", (y_true == 1) & (y_pred == 0)),
    ]:
        idxs = np.where(mask)[0]
        if len(idxs):
            case_indices[label] = int(idxs[0])

    cases = {}
    for label, idx in case_indices.items():
        row = te_reset.iloc[idx]
        rec = {
            "Type": str(row["Type"]),
            "Air temperature [K]": float(row["Air temperature [K]"]),
            "Process temperature [K]": float(row["Process temperature [K]"]),
            "Rotational speed [rpm]": float(row["Rotational speed [rpm]"]),
            "Torque [Nm]": float(row["Torque [Nm]"]),
            "Tool wear [min]": float(row["Tool wear [min]"]),
        }
        pred = maintenance.predict(rec)
        cases[label] = {
            "actual_label": int(row[maintenance.TARGET]),
            "inputs": rec,
            "score": pred["probability"],
            "predicted_class": pred["predicted_failure"],
            "risk_category": pred["risk_class"],
            "threshold": pred["threshold"],
            "explanation_method": pred["explanation_method"],
            "top_features": pred["explanation"][:3],
        }

    out = {
        "dataset": "data/ai4i2020.csv",
        "rows": int(len(df)),
        "positive_failures": int(df[maintenance.TARGET].sum()),
        "positive_rate": round(float(df[maintenance.TARGET].mean()), 6),
        "selected_model": report["maintenance"]["selected_model"],
        "threshold": thr,
        "test_accuracy": round(acc, 6),
        "majority_class_accuracy": round(maj_acc, 6),
        "no_skill_pr_auc": round(no_skill_pr_auc, 6),
        "confusion_matrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
        "models": report["maintenance"]["comparison"],
        "global_feature_importance": report["maintenance"].get("feature_importance", bundle.get("feature_importance")),
        "explainability_cases": cases,
        "runtime_sec": round(time.perf_counter() - t0, 3),
    }
    save_json("maintenance_model_metrics.json", out)
    return out


# ------------------------------------------------------------------ 2. Energy
def run_energy_eval(ecfg: dict):
    t0 = time.perf_counter()
    fit = energy.fit_all()
    res = fit["results"]
    best_name = fit["best"]
    best_model = fit["best_model"]
    q_lo, q_hi = fit["q_lo"], fit["q_hi"]

    strongest_baseline_mae = min(
        v["test"]["mae_kwh"] for k, v in res.items() if k != best_name
    )
    best_mae = res[best_name]["test"]["mae_kwh"]
    mae_improv_pct = 100.0 * (strongest_baseline_mae - best_mae) / strongest_baseline_mae

    # Genuine multi-origin horizon evaluation on non-overlapping 24h test windows
    sl_test = fit["slices"]["test"]
    X_test = fit["X"].iloc[sl_test].reset_index(drop=True)
    y_test = fit["y"].iloc[sl_test].to_numpy()
    dates_test = fit["dates"].iloc[sl_test].reset_index(drop=True)
    preds_test = best_model.predict(X_test)

    horizon_rows = []
    for h_hours in ecfg["energy_horizon_backtest"]["horizons_hours"]:
        steps = h_hours * 4
        # Non-overlapping 24h (96-step) origins so all windows evaluate cleanly
        origins = list(range(0, len(y_test) - steps + 1, 96))
        maes, rmses, wapes, covs = [], [], [], []
        for o in origins:
            yt = y_test[o:o + steps]
            yp = preds_test[o:o + steps]
            err = yt - yp
            maes.append(float(np.mean(np.abs(err))))
            rmses.append(float(np.sqrt(np.mean(err ** 2))))
            wapes.append(float(np.sum(np.abs(err)) / max(np.sum(np.abs(yt)), 1e-9)))
            covs.append(float(np.mean((yt >= yp + q_lo) & (yt <= yp + q_hi))))
        horizon_rows.append({
            "horizon_hours": h_hours,
            "horizon_steps": steps,
            "n_windows": len(origins),
            "mae_mean_kwh": round(float(np.mean(maes)), 4),
            "mae_std_kwh": round(float(np.std(maes, ddof=1)) if len(maes) > 1 else 0.0, 4),
            "rmse_mean_kwh": round(float(np.mean(rmses)), 4),
            "wape_mean": round(float(np.mean(wapes)), 4),
            "pi80_coverage_mean": round(float(np.mean(covs)), 4),
            "pi_width_kwh": round(float(q_hi - q_lo), 4),
        })
    save_csv("energy_horizon_evaluation.csv", horizon_rows)

    out = {
        "dataset": "data/Steel_industry_data.csv",
        "selected_model": best_name,
        "strongest_baseline_test_mae_kwh": round(strongest_baseline_mae, 4),
        "mae_improvement_vs_strongest_baseline_pct": round(mae_improv_pct, 2),
        "pi80_q_lo_kwh": round(q_lo, 4),
        "pi80_q_hi_kwh": round(q_hi, 4),
        "pi80_avg_width_kwh": round(q_hi - q_lo, 4),
        "pi80_test_coverage": round(fit["test_coverage_80"], 4),
        "models": res,
        "runtime_sec": round(time.perf_counter() - t0, 3),
    }
    save_json("energy_model_metrics.json", out)
    return out


# ------------------------------------------------------------------ 3. Carbon
def run_carbon_eval(ecfg: dict):
    ref_e = float(ecfg["carbon_sensitivity"]["reference_energy_kwh"])
    implied = carbon._dataset_implied()
    ref_factor = float(implied["factor_kg_per_kwh"])
    ref_em = carbon.emissions_kg(ref_e, ref_factor)

    # Deterministic validation checks
    checks = {
        "zero_energy_zero_emissions": carbon.emissions_kg(0.0, ref_factor) == 0.0,
        "zero_factor_zero_emissions": carbon.emissions_kg(ref_e, 0.0) == 0.0,
        "monotonic_increase": carbon.emissions_kg(ref_e, 0.8) > carbon.emissions_kg(ref_e, 0.2),
        "negative_energy_rejected": False,
        "negative_factor_rejected": False,
    }
    try:
        carbon.emissions_kg(-1.0, 0.4)
    except ValueError:
        checks["negative_energy_rejected"] = True
    try:
        carbon.emissions_kg(100.0, -0.1)
    except ValueError:
        checks["negative_factor_rejected"] = True

    rows = []
    presets = carbon.get_config()["available"]
    factors = [
        ("dataset_implied", ref_factor, implied.get("provenance", implied.get("note", "Dataset-implied OLS factor"))),
        ("scenario_low", presets["scenario_low"]["factor_kg_per_kwh"], presets["scenario_low"].get("provenance", "Illustrative low assumption")),
        ("scenario_medium", presets["scenario_medium"]["factor_kg_per_kwh"], presets["scenario_medium"].get("provenance", "Illustrative medium assumption")),
        ("scenario_high", presets["scenario_high"]["factor_kg_per_kwh"], presets["scenario_high"].get("provenance", "Illustrative high assumption")),
        ("custom_0.4", float(ecfg["carbon_sensitivity"]["custom_factor"]), "User-configured custom assumption"),
    ]
    for name, fval, prov in factors:
        em = carbon.emissions_kg(ref_e, fval)
        rows.append({
            "factor_id": name,
            "factor_kg_per_kwh": round(fval, 6),
            "energy_kwh": ref_e,
            "emissions_kg": round(em, 4),
            "diff_vs_implied_kg": round(em - ref_em, 4),
            "diff_vs_implied_pct": safe_pct(em, ref_em),
            "provenance": prov,
        })
    save_csv("carbon_sensitivity.csv", rows)
    return {"checks": checks, "implied": implied, "rows": rows}


# ------------------------------------------------------------------ 4. Maintenance Multi-Seed & Sensitivity
def run_maintenance_sim(ecfg: dict):
    seeds = ecfg["seeds_5"]
    steps = int(ecfg["maintenance_experiment"]["steps"])
    rows = []
    for seed in seeds:
        t0 = time.perf_counter()
        res = twin.compare_maintenance({"seed": seed}, steps)
        dt = time.perf_counter() - t0
        by_p = {r["policy"]: r["metrics"] for r in res["rows"]}
        react = by_p["reactive"]
        for pol in ("reactive", "predictive"):
            m = by_p[pol]
            rows.append({
                "seed": seed,
                "steps": steps,
                "policy": pol,
                "failures": int(m["failures"]),
                "preventive_maintenance": int(m["preventive_maintenance"]),
                "jobs_completed": int(m["jobs_completed"]),
                "factory_energy_kwh": round(m["factory_energy_kwh"], 3),
                "factory_emissions_kg": round(m["factory_emissions_kg"], 3),
                "total_emissions_kg": round(m["total_emissions_kg"], 3),
                "fail_diff_vs_reactive": int(m["failures"] - react["failures"]),
                "fail_pct_vs_reactive": safe_pct(m["failures"], react["failures"]),
                "jobs_diff_vs_reactive": int(m["jobs_completed"] - react["jobs_completed"]),
                "runtime_sec": round(dt / 2.0, 3),
            })
    save_csv("maintenance_multiseed.csv", rows)

    # Sensitivity across 3 seeds
    sens_rows = []
    for param, values in ecfg["maintenance_experiment"]["sweeps"].items():
        for seed in ecfg["seeds_3"]:
            for pol in ("reactive", "predictive"):
                t0 = time.perf_counter()
                sw = twin.sweep({"seed": seed, "maintenance_policy": pol}, param, values, steps)
                dt = time.perf_counter() - t0
                for item in sw["rows"]:
                    m = item["metrics"]
                    sens_rows.append({
                        "param": param,
                        "value": item["value"],
                        "seed": seed,
                        "policy": pol,
                        "steps": steps,
                        "failures": int(m["failures"]),
                        "preventive_maintenance": int(m["preventive_maintenance"]),
                        "jobs_completed": int(m["jobs_completed"]),
                        "factory_emissions_kg": round(m["factory_emissions_kg"], 3),
                        "runtime_sec": round(dt / len(values), 3),
                    })
    save_csv("maintenance_sensitivity.csv", sens_rows)
    return rows, sens_rows


# ------------------------------------------------------------------ 5. Scheduling Multi-Seed & Feasibility
def verify_schedule_feasibility(sc: dict, run_out: dict) -> dict:
    asg = run_out["assignments"]
    jobs_by_id = {j["id"]: j for j in sc["jobs"]}
    machines = scheduling.validate_scenario(sc)["machines"]
    assigned_ids = [a["job_id"] for a in asg]
    all_once = len(assigned_ids) == len(sc["jobs"]) and set(assigned_ids) == set(jobs_by_id.keys())

    # Check non-overlap & blocked intervals per machine
    by_m = {i: [] for i in range(len(machines))}
    avail_ok = True
    dur_ok = True
    tard_ok = True
    for a in asg:
        m_idx = a["machine"]
        j = jobs_by_id[a["job_id"]]
        if a["end"] - a["start"] != j["duration_h"]:
            dur_ok = False
        if a["tardiness"] != max(0, a["end"] - j["deadline_h"]):
            tard_ok = False
        m_info = machines[m_idx]
        if a["start"] < m_info["available_from_h"]:
            avail_ok = False
        for b0, b1 in m_info.get("blocked_intervals", []):
            if a["start"] < b1 and a["end"] > b0:
                avail_ok = False
        by_m[m_idx].append((a["start"], a["end"]))

    no_overlap = True
    for intervals in by_m.values():
        intervals.sort()
        for k in range(1, len(intervals)):
            if intervals[k][0] < intervals[k - 1][1]:
                no_overlap = False
                break

    mk_calc = max((a["end"] for a in asg), default=0)
    makespan_ok = mk_calc == run_out["metrics"]["makespan_h"]
    energy_ok = abs(sum(a["energy_kwh"] for a in asg) - run_out["metrics"]["total_energy_kwh"]) < 1e-6

    return {
        "all_jobs_assigned_once": all_once,
        "no_machine_overlap": no_overlap,
        "availability_respected": avail_ok,
        "duration_preserved": dur_ok,
        "makespan_matches": makespan_ok,
        "tardiness_matches": tard_ok,
        "energy_matches": energy_ok,
        "all_passed": all([all_once, no_overlap, avail_ok, dur_ok, makespan_ok, tard_ok, energy_ok]),
    }


def run_scheduling_eval(ecfg: dict):
    seeds = ecfg["seeds_5"]
    scfg = ecfg["scheduling_experiment"]
    rows, feas_rows = [], []

    configs = [
        ("benchmark_no_forecast", {"source": "benchmark", "use_forecast": False, "n_machines": scfg["n_machines_benchmark"], "demand_limit_kw": None, "peak_penalty_weight": 0.0}),
        ("benchmark_forecast_aware", {"source": "benchmark", "use_forecast": True, "n_machines": scfg["n_machines_benchmark"], "demand_limit_kw": scfg["demand_limit_kw"], "peak_penalty_weight": scfg["peak_penalty_weight"]}),
    ]

    for mode_name, extra in configs:
        for seed in seeds:
            sc = scheduling.generate_scenario(
                seed=seed, n_jobs=scfg["n_jobs"], risk_source="m1_benchmark", **extra
            )
            t0 = time.perf_counter()
            comp = scheduling.compare(sc)
            dt = time.perf_counter() - t0
            for r in comp["runs"]:
                m = r["metrics"]
                chk = verify_schedule_feasibility(sc, r)
                rows.append({
                    "mode": mode_name,
                    "seed": seed,
                    "policy": r["policy"],
                    "makespan_h": m["makespan_h"],
                    "total_tardiness_h": m["total_tardiness_h"],
                    "late_jobs": m["late_jobs"],
                    "total_cost": round(m["total_cost"], 4),
                    "total_emissions_kg": round(m["total_emissions_kg"], 4),
                    "total_energy_kwh": round(m["total_energy_kwh"], 2),
                    "job_risk_exposure": round(m["job_risk_exposure"], 4),
                    "machine_risk_exposure": m["machine_risk_exposure"],
                    "unknown_risk_penalty": round(m["unknown_machine_risk_penalty"], 4),
                    "risk_exposure": round(m["risk_exposure"], 4),
                    "utilization": round(m["utilization"], 4),
                    "peak_combined_kw": round(m["peak_combined_kw"], 3),
                    "demand_violation_hours": m["demand_violation_hours"],
                    "cost_vs_fifo_pct": round(r["vs_fifo_pct"]["total_cost"], 3) if r["vs_fifo_pct"]["total_cost"] is not None else None,
                    "co2_vs_fifo_pct": round(r["vs_fifo_pct"]["total_emissions_kg"], 3) if r["vs_fifo_pct"]["total_emissions_kg"] is not None else None,
                    "runtime_sec": round(dt / 5.0, 4),
                })
                feas_rows.append({"mode": mode_name, "seed": seed, "policy": r["policy"], **chk})

    save_csv("scheduling_multiseed.csv", rows)
    save_csv("scheduling_feasibility.csv", feas_rows)
    return rows, feas_rows


# ------------------------------------------------------------------ 6. Optimization
def run_optimization_eval(ecfg: dict):
    ocfg = ecfg["optimization_experiment"]
    sc = scheduling.generate_scenario(
        seed=ocfg["seed"], n_jobs=12, n_machines=2, risk_source="m1_benchmark",
        source="benchmark", use_forecast=True, demand_limit_kw=260.0, peak_penalty_weight=1.0,
    )
    opt_rows = []
    for pname, weights in ocfg["presets"].items():
        t0 = time.perf_counter()
        res = optimization.optimize(sc, weights, normalization="minmax")
        dt = time.perf_counter() - t0
        sel = res["selected"]
        opt_rows.append({
            "case_type": "preset",
            "case_name": pname,
            "n_generated": res["n_generated_candidates"],
            "n_distinct": res["n_candidates"],
            "n_pareto": len(res["pareto_ids"]),
            "selected_id": sel["id"] if sel else None,
            "selected_policy": sel["policy"] if sel else None,
            "score": round(sel["score"], 4) if sel else None,
            "makespan_h": sel["metrics"]["makespan_h"] if sel else None,
            "total_cost": round(sel["metrics"]["total_cost"], 4) if sel else None,
            "total_emissions_kg": round(sel["metrics"]["total_emissions_kg"], 4) if sel else None,
            "risk_exposure": round(sel["metrics"]["risk_exposure"], 4) if sel else None,
            "peak_combined_kw": round(sel["metrics"]["peak_combined_kw"], 3) if sel else None,
            "total_tardiness_h": sel["metrics"]["total_tardiness_h"] if sel else None,
            "runtime_sec": round(dt, 4),
        })

    # Constraint regimes (unconstrained, moderate, restrictive, infeasible)
    bal = ocfg["presets"]["Balanced"]
    base_res = optimization.optimize(sc, bal, normalization="minmax")
    peaks = sorted(c["metrics"]["peak_combined_kw"] for c in base_res["candidates"])
    mid_peak = round(peaks[len(peaks) // 2], 1)
    tight_peak = round(peaks[0] + 1.0, 1)
    constraint_cases = [
        ("unconstrained", None, None),
        ("moderate_peak", 5, mid_peak),
        ("tight_zero_tardiness", 0, tight_peak),
        ("deliberately_infeasible", 0, 50.0),
    ]
    for cname, mt, mp in constraint_cases:
        t0 = time.perf_counter()
        res = optimization.optimize(sc, bal, normalization="minmax", max_tardiness=mt, max_peak_kw=mp)
        dt = time.perf_counter() - t0
        sel = res["selected"]
        feas_n = sum(
            1 for c in res["candidates"]
            if (mt is None or c["metrics"]["total_tardiness_h"] <= mt)
            and (mp is None or c["metrics"]["peak_combined_kw"] <= mp)
        )
        opt_rows.append({
            "case_type": "constraint",
            "case_name": f"{cname}(t={mt},pk={mp})",
            "n_generated": res["n_generated_candidates"],
            "n_distinct": feas_n,
            "n_pareto": len(res["pareto_ids"]),
            "selected_id": sel["id"] if sel else "INFEASIBLE_NONE",
            "selected_policy": sel["policy"] if sel else None,
            "score": round(sel["score"], 4) if sel else None,
            "makespan_h": sel["metrics"]["makespan_h"] if sel else None,
            "total_cost": round(sel["metrics"]["total_cost"], 4) if sel else None,
            "total_emissions_kg": round(sel["metrics"]["total_emissions_kg"], 4) if sel else None,
            "risk_exposure": round(sel["metrics"]["risk_exposure"], 4) if sel else None,
            "peak_combined_kw": round(sel["metrics"]["peak_combined_kw"], 3) if sel else None,
            "total_tardiness_h": sel["metrics"]["total_tardiness_h"] if sel else None,
            "runtime_sec": round(dt, 4),
        })

    # Weight sensitivity rows from balanced run
    sens_rows = [
        {
            "objective": s["objective"],
            "weight": s["weight"],
            "selected_id": s["selected_id"],
            "makespan": s["objectives"]["makespan"],
            "cost": round(s["objectives"]["cost"], 4),
            "emissions": round(s["objectives"]["emissions"], 4),
            "risk": round(s["objectives"]["risk"], 4),
        }
        for s in base_res["sensitivity"]
    ]
    save_csv("optimization_results.csv", opt_rows)
    save_csv("optimization_sensitivity.csv", sens_rows)
    return base_res, opt_rows, sens_rows


# ------------------------------------------------------------------ 7. Cloud Multi-Seed, Modes & Sensitivity
def run_cloud_eval(ecfg: dict):
    ccfg = ecfg["cloud_experiment"]
    steps = int(ccfg["steps"])
    rows = []
    for seed in ecfg["seeds_5"]:
        t0 = time.perf_counter()
        res = twin.compare_cloud_policies({"seed": seed, "workload_rate": ccfg["workload_rate"]}, steps)
        dt = time.perf_counter() - t0
        by_p = {r["policy"]: r["metrics"] for r in res["rows"]}
        base = by_p["FIRST_FIT"]
        for pol in ccfg["policies"]:
            m = by_p[pol]
            done = int(m["workloads_completed"])
            rows.append({
                "seed": seed,
                "steps": steps,
                "policy": pol,
                "workloads_generated_poisson": int(m["workloads_generated_poisson"]),
                "workloads_completed": done,
                "mean_cloud_util_active_pct": round(m["mean_cloud_utilisation_active"] * 100.0, 2),
                "mean_queue": round(m["mean_workload_queue"], 3),
                "mean_wait_steps": round(m["mean_workload_wait_steps"], 3),
                "cloud_energy_kwh": round(m["cloud_energy_kwh"], 3),
                "cloud_emissions_kg": round(m["cloud_emissions_kg"], 3),
                "kwh_per_completed": round(m["cloud_energy_kwh"] / done, 4) if done > 0 else None,
                "kg_co2_per_completed": round(m["cloud_emissions_kg"] / done, 4) if done > 0 else None,
                "co2_diff_vs_firstfit_kg": round(m["cloud_emissions_kg"] - base["cloud_emissions_kg"], 3),
                "co2_diff_vs_firstfit_pct": safe_pct(m["cloud_emissions_kg"], base["cloud_emissions_kg"]),
                "runtime_sec": round(dt / 5.0, 3),
            })
    save_csv("cloud_multiseed.csv", rows)

    mode_rows = []
    for seed in ecfg["seeds_5"]:
        for mode in ccfg["workload_modes"]:
            sim = twin.Simulation({"seed": seed, "cloud_workload_mode": mode, "workload_rate": ccfg["workload_rate"]})
            sim.run(steps)
            st = sim.state()
            m = st["metrics"]
            by_s = st["cloud"]["workloads_by_source"]
            mode_rows.append({
                "seed": seed,
                "steps": steps,
                "workload_mode": mode,
                "generated_poisson": int(m["workloads_generated_poisson"]),
                "generated_factory": int(m["workloads_generated_factory"]),
                "factory_telemetry": int(by_s["factory_telemetry"]),
                "factory_job_event": int(by_s["factory_job_event"]),
                "factory_alert": int(by_s["factory_alert"]),
                "workloads_completed": int(m["workloads_completed"]),
                "pending_queue": len(st["cloud"]["queue"]),
                "cloud_energy_kwh": round(m["cloud_energy_kwh"], 3),
                "cloud_emissions_kg": round(m["cloud_emissions_kg"], 3),
            })
    save_csv("cloud_workload_modes.csv", mode_rows)

    sens_rows = []
    for param, values in ccfg["sweeps"].items():
        for seed in ecfg["seeds_3"]:
            t0 = time.perf_counter()
            sw = twin.sweep({"seed": seed, "cloud_workload_mode": "hybrid"}, param, values, steps)
            dt = time.perf_counter() - t0
            for item in sw["rows"]:
                m = item["metrics"]
                sens_rows.append({
                    "param": param,
                    "value": item["value"],
                    "seed": seed,
                    "steps": steps,
                    "workloads_completed": int(m["workloads_completed"]),
                    "mean_cloud_util_active_pct": round(m["mean_cloud_utilisation_active"] * 100.0, 2),
                    "mean_wait_steps": round(m["mean_workload_wait_steps"], 3),
                    "cloud_energy_kwh": round(m["cloud_energy_kwh"], 3),
                    "cloud_emissions_kg": round(m["cloud_emissions_kg"], 3),
                    "runtime_sec": round(dt / len(values), 3),
                })
    save_csv("cloud_sensitivity.csv", sens_rows)
    return rows, mode_rows, sens_rows


# ------------------------------------------------------------------ 8. Closed-Loop Integration
def run_closed_loop(ecfg: dict):
    cl = ecfg["closed_loop_experiment"]
    t0 = time.perf_counter()
    sim = twin.Simulation({"seed": cl["seed"], "cloud_workload_mode": "hybrid", "cloud_policy": "FIRST_FIT"})
    sim.run(cl["init_steps"])
    snap = sim.scheduling_snapshot()
    hf = energy.hourly_forecast(24)
    cfg_c = carbon.get_config()

    # Build Twin-derived scenario directly from isolated sim snapshot (matching scheduling.generate_scenario)
    base_sc = scheduling.generate_scenario(
        seed=cl["seed"], n_jobs=cl["n_jobs"], risk_source="m1_benchmark",
        source="benchmark", use_forecast=True,
        demand_limit_kw=cl["demand_limit_kw"], peak_penalty_weight=cl["peak_penalty_weight"],
    )
    sc = {
        **base_sc,
        "source": "twin",
        "n_machines": len(snap["machines"]),
        "machines": snap["machines"],
        "start_hour": snap["hour_of_day"],
        "twin_step": snap["twin_step"],
        "twin_session_id": snap["twin_session_id"],
        "twin_revision": snap["twin_revision"],
    }
    comp = scheduling.compare(sc)
    opt = optimization.optimize(sc, {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1})
    sel = opt["selected"]
    disp = sim.dispatch_schedule({
        "scenario": sc,
        "assignments": sel["assignments"],
        "policy": sel["policy"],
        "candidate_id": sel["id"],
        "planned_metrics": sel["metrics"],
        "allow_random_arrivals": False,
    })
    sim.run(cl["exec_steps"])
    sched_after = sim.schedule_status()
    state_before_switch = sim.state()
    switched = sim.set_cloud_policy("CARBON_AWARE", "factory_driven")
    preserved = (
        switched["session_id"] == state_before_switch["session_id"]
        and switched["step"] == state_before_switch["step"]
        and switched["metrics"]["factory_energy_kwh"] == state_before_switch["metrics"]["factory_energy_kwh"]
        and switched["cloud"]["policy"] == "CARBON_AWARE"
    )
    out = {
        "seed": cl["seed"],
        "init_step": cl["init_steps"],
        "exec_steps": cl["exec_steps"],
        "selected_candidate": sel["id"],
        "selected_policy": sel["policy"],
        "planned": sched_after["planned"],
        "actual": sched_after["actual"],
        "deviations_count": len(sched_after["deviations"]),
        "rerouted_jobs": sum(1 for d in sched_after["deviations"] if d.get("type") == "rerouted"),
        "cloud_by_source": switched["cloud"]["workloads_by_source"],
        "cloud_energy_kwh": switched["metrics"]["cloud_energy_kwh"],
        "cloud_emissions_kg": switched["metrics"]["cloud_emissions_kg"],
        "policy_switch_preserved_state": preserved,
        "runtime_sec": round(time.perf_counter() - t0, 3),
    }
    save_json("closed_loop_execution.json", out)
    return out


# ------------------------------------------------------------------ 9. Runtime Benchmarks & Integration Matrix
def run_runtime_and_matrix():
    rec = {
        "Type": "M",
        "Air temperature [K]": 300.0,
        "Process temperature [K]": 310.0,
        "Rotational speed [rpm]": 1500.0,
        "Torque [Nm]": 40.0,
        "Tool wear [min]": 100.0,
    }
    maintenance.predict(rec)  # warm-up
    m_times = []
    for _ in range(30):
        t0 = time.perf_counter()
        maintenance.predict(rec)
        m_times.append((time.perf_counter() - t0) * 1000.0)

    energy.forecast(96)  # ensure warm
    e_times = []
    for _ in range(20):
        t0 = time.perf_counter()
        energy.forecast(96)
        e_times.append((time.perf_counter() - t0) * 1000.0)

    sc = scheduling.generate_scenario(seed=42, n_jobs=12, n_machines=2, use_forecast=True)
    s_times, o_times = [], []
    for _ in range(5):
        t0 = time.perf_counter()
        scheduling.compare(sc)
        s_times.append((time.perf_counter() - t0) * 1000.0)
        t0 = time.perf_counter()
        optimization.optimize(sc, {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1})
        o_times.append((time.perf_counter() - t0) * 1000.0)

    out = {
        "environment": {
            "os": platform.platform(),
            "python": platform.python_version(),
            "processor": platform.processor(),
        },
        "maintenance_predict_model_ms": stats_summary(m_times),
        "energy_forecast_warm_ms": stats_summary(e_times),
        "scheduling_compare_ms": stats_summary(s_times),
        "optimization_run_ms": stats_summary(o_times),
    }
    save_json("runtime_measurements.json", out)

    matrix = [
        {"connection": "M1 -> Twin", "source": "Predictive Maintenance", "data": "Simulated sensor failure risk score", "destination": "Digital Twin", "method": "Unit & closed-loop test", "result": "Verified", "limitation": "Synthetic AI4I score, not physical probability"},
        {"connection": "M1 -> Scheduling", "source": "Predictive Maintenance", "data": "Job-level sampled risk + machine risk", "destination": "Production Scheduling", "method": "Scenario schema & RISK_AWARE tests", "result": "Verified", "limitation": "AI4I job risk is benchmark-sampled"},
        {"connection": "M2 -> Carbon", "source": "Energy Forecasting", "data": "15-min kWh forecast + 80% PI bounds", "destination": "Carbon Accounting", "method": "Unit & API tests", "result": "Verified", "limitation": "Pointwise interval propagation only"},
        {"connection": "M2 -> Scheduling", "source": "Energy Forecasting", "data": "24h hourly background kW profile", "destination": "Production Scheduling", "method": "Forecast-aware evaluation", "result": "Verified", "limitation": "Cyclic repetition >=24h; Steel != AI4I plant"},
        {"connection": "M3 -> Scheduling", "source": "Carbon Accounting", "data": "Snapshot factor_kg_per_kwh", "destination": "Production Scheduling", "method": "Snapshot & refresh tests", "result": "Verified", "limitation": "Constant factor × assumed 24h multiplier"},
        {"connection": "M4 -> Optimization", "source": "Production Scheduling", "data": "39 candidate schedules & metrics", "destination": "Joint Optimization", "method": "Pareto & preset tests", "result": "Verified", "limitation": "Finite candidate grid, not global MILP"},
        {"connection": "M5 -> Twin", "source": "Joint Optimization", "data": "Selected candidate assignments & meta", "destination": "Digital Twin", "method": "Closed-loop dispatch test", "result": "Verified", "limitation": "Rejects stale snapshots cleanly"},
        {"connection": "M6 -> Scheduling", "source": "Digital Twin", "data": "Machine availability, blocked slots, queue", "destination": "Production Scheduling", "method": "Snapshot & feasibility check", "result": "Verified", "limitation": "In-memory simulation state"},
        {"connection": "M6 -> Cloud", "source": "Digital Twin", "data": "Telemetry, job & alert cloud workloads", "destination": "Cloud Resources", "method": "Factory-driven & policy-switch tests", "result": "Verified", "limitation": "Local simulated servers, not AWS/GCP"},
        {"connection": "Cloud -> M3", "source": "Cloud Resources", "data": "Server power (kW) × regional intensity", "destination": "Sustainability Accounting", "method": "Non-double-counting check", "result": "Verified", "limitation": "Linear server power & assumed region mult"},
    ]
    save_csv("integration_matrix.csv", matrix)
    return out


# ------------------------------------------------------------------ 10. Figures
def generate_figures():
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    plt.rcParams.update({"font.size": 10, "axes.grid": True, "grid.alpha": 0.25})

    # 1 & 2. Maintenance model comparison & confusion matrix
    mm_path = RES_DIR / "maintenance_model_metrics.json"
    if mm_path.exists():
        mm = json.loads(mm_path.read_text(encoding="utf-8"))
        names = list(mm["models"].keys())
        pr = [mm["models"][n]["test"]["pr_auc"] for n in names]
        roc = [mm["models"][n]["test"]["roc_auc"] for n in names]
        f1 = [mm["models"][n]["test"]["f1"] for n in names]
        x = np.arange(len(names))
        fig, ax = plt.subplots(figsize=(7.5, 4.2))
        ax.bar(x - 0.25, pr, 0.25, label="PR-AUC", color="#0d9488")
        ax.bar(x, roc, 0.25, label="ROC-AUC", color="#1d4ed8")
        ax.bar(x + 0.25, f1, 0.25, label="F1-score", color="#d97706")
        ax.set_xticks(x)
        ax.set_xticklabels([n.replace("_", "\n") for n in names])
        ax.set_ylim(0, 1.08)
        ax.set_ylabel("Score")
        ax.set_title("AI4I 2020 Held-Out Test Performance by Classifier")
        ax.legend()
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig01_maintenance_model_comparison.png", dpi=200)
        plt.close(fig)

        cm = mm["confusion_matrix"]
        mat = np.array([[cm["tn"], cm["fp"]], [cm["fn"], cm["tp"]]])
        fig, ax = plt.subplots(figsize=(4.8, 4.2))
        im = ax.imshow(mat, cmap="Blues")
        ax.set_xticks([0, 1]); ax.set_yticks([0, 1])
        ax.set_xticklabels(["Pred 0", "Pred 1"]); ax.set_yticklabels(["Actual 0", "Actual 1"])
        for i in range(2):
            for j in range(2):
                ax.text(j, i, str(mat[i, j]), ha="center", va="center", color="white" if mat[i, j] > 500 else "black", fontweight="bold")
        ax.set_title("Selected Maintenance Model Confusion Matrix (Test, n=2000)")
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig02_maintenance_confusion_matrix.png", dpi=200)
        plt.close(fig)

    # 3 & 4. Energy baseline comparison & held-out sample
    em_path = RES_DIR / "energy_model_metrics.json"
    if em_path.exists():
        em = json.loads(em_path.read_text(encoding="utf-8"))
        names = list(em["models"].keys())
        maes = [em["models"][n]["test"]["mae_kwh"] for n in names]
        rmses = [em["models"][n]["test"]["rmse_kwh"] for n in names]
        x = np.arange(len(names))
        fig, ax = plt.subplots(figsize=(7.5, 4.2))
        ax.bar(x - 0.18, maes, 0.36, label="Test MAE (kWh)", color="#0d9488")
        ax.bar(x + 0.18, rmses, 0.36, label="Test RMSE (kWh)", color="#64748b")
        ax.set_xticks(x)
        ax.set_xticklabels([n.replace("_", "\n") for n in names], fontsize=8.5)
        ax.set_ylabel("Error (kWh per 15-min interval)")
        ax.set_title("Steel Industry Energy Forecasting — Test Error Comparison")
        ax.legend()
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig03_energy_baseline_comparison.png", dpi=200)
        plt.close(fig)

        ev = energy.evaluation_series(limit_days=3)
        fig, ax = plt.subplots(figsize=(8.2, 4.0))
        ax.plot(ev["actual"], label="Actual (kWh/15m)", color="#0f172a", lw=1.3)
        ax.plot(ev["predicted"], label="Predicted (kWh/15m)", color="#0d9488", lw=1.3)
        ax.fill_between(range(len(ev["lower"])), ev["lower"], ev["upper"], color="#99f6e4", alpha=0.45, label="80% Empirical PI")
        ax.set_xlabel("15-min Test Intervals (First 3 Days)")
        ax.set_ylabel("Energy (kWh / 15-min)")
        ax.set_title("Held-Out Test Energy Forecast vs Actual (Steel Industry 2018)")
        ax.legend()
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig04_energy_actual_vs_predicted.png", dpi=200)
        plt.close(fig)

    # 5. Maintenance multi-seed
    ms_path = RES_DIR / "maintenance_multiseed.csv"
    if ms_path.exists():
        with open(ms_path, "r", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        pols = ["reactive", "predictive"]
        fig, ax = plt.subplots(figsize=(6.8, 4.2))
        means = [np.mean([float(r["failures"]) for r in rows if r["policy"] == p]) for p in pols]
        stds = [np.std([float(r["failures"]) for r in rows if r["policy"] == p], ddof=1) for p in pols]
        ax.bar(pols, means, yerr=stds, capsize=6, color=["#d97706", "#0d9488"], alpha=0.88)
        for i, p in enumerate(pols):
            pts = [float(r["failures"]) for r in rows if r["policy"] == p]
            ax.scatter([i] * len(pts), pts, color="#0f172a", zorder=5, s=28)
        ax.set_ylabel("Simulated Failures (200 steps)")
        ax.set_title("Reactive vs Predictive Maintenance Across 5 Seeds (Mean ± Sample SD)")
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig05_maintenance_multiseed.png", dpi=200)
        plt.close(fig)

    # 6 & 7. Scheduling multi-seed & trade-off
    sc_path = RES_DIR / "scheduling_multiseed.csv"
    if sc_path.exists():
        with open(sc_path, "r", encoding="utf-8") as f:
            rows = [r for r in csv.DictReader(f) if r["mode"] == "benchmark_forecast_aware"]
        pols = ["FIFO", "COST_AWARE", "CARBON_AWARE", "RISK_AWARE", "COMBINED"]
        fig, ax = plt.subplots(figsize=(8.0, 4.2))
        c_means = [np.mean([float(r["total_cost"]) for r in rows if r["policy"] == p]) for p in pols]
        e_means = [np.mean([float(r["total_emissions_kg"]) for r in rows if r["policy"] == p]) for p in pols]
        x = np.arange(len(pols))
        ax.bar(x - 0.18, c_means, 0.36, label="Est. Cost (model units)", color="#d97706")
        ax.bar(x + 0.18, e_means, 0.36, label="Emissions (kg CO2)", color="#0d9488")
        ax.set_xticks(x); ax.set_xticklabels([p.replace("_AWARE", "") for p in pols])
        ax.set_title("Forecast-Aware Scheduling Policies Across 5 Seeds (Mean)")
        ax.legend()
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig06_scheduling_multiseed.png", dpi=200)
        plt.close(fig)

    # 8. Cloud multi-seed
    cl_path = RES_DIR / "cloud_multiseed.csv"
    if cl_path.exists():
        with open(cl_path, "r", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        pols = ["FIRST_FIT", "BEST_FIT", "CONSOLIDATE", "SPREAD", "CARBON_AWARE"]
        means = [np.mean([float(r["cloud_emissions_kg"]) for r in rows if r["policy"] == p]) for p in pols]
        stds = [np.std([float(r["cloud_emissions_kg"]) for r in rows if r["policy"] == p], ddof=1) for p in pols]
        fig, ax = plt.subplots(figsize=(7.6, 4.2))
        ax.bar([p.replace("_", "\n") for p in pols], means, yerr=stds, capsize=5, color="#0d9488")
        ax.set_ylabel("Simulated Cloud Emissions (kg CO2)")
        ax.set_title("Cloud Allocation Policies Across 5 Seeds (100 steps, Mean ± Sample SD)")
        fig.tight_layout()
        fig.savefig(FIG_DIR / "fig07_cloud_multiseed_emissions.png", dpi=200)
        plt.close(fig)


# ------------------------------------------------------------------ 11. Aggregate Summary
def build_summary():
    summary = {"generated_at": datetime.now(timezone.utc).isoformat()}
    if (RES_DIR / "maintenance_multiseed.csv").exists():
        with open(RES_DIR / "maintenance_multiseed.csv", "r", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        summary["maintenance_multiseed"] = {
            p: {
                "failures": stats_summary([float(r["failures"]) for r in rows if r["policy"] == p]),
                "preventive": stats_summary([float(r["preventive_maintenance"]) for r in rows if r["policy"] == p]),
                "jobs_completed": stats_summary([float(r["jobs_completed"]) for r in rows if r["policy"] == p]),
                "factory_emissions_kg": stats_summary([float(r["factory_emissions_kg"]) for r in rows if r["policy"] == p]),
            }
            for p in ("reactive", "predictive")
        }
    if (RES_DIR / "scheduling_multiseed.csv").exists():
        with open(RES_DIR / "scheduling_multiseed.csv", "r", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        summary["scheduling_multiseed"] = {}
        for mode in ("benchmark_no_forecast", "benchmark_forecast_aware"):
            summary["scheduling_multiseed"][mode] = {
                p: {
                    "makespan_h": stats_summary([float(r["makespan_h"]) for r in rows if r["mode"] == mode and r["policy"] == p]),
                    "total_cost": stats_summary([float(r["total_cost"]) for r in rows if r["mode"] == mode and r["policy"] == p]),
                    "total_emissions_kg": stats_summary([float(r["total_emissions_kg"]) for r in rows if r["mode"] == mode and r["policy"] == p]),
                    "risk_exposure": stats_summary([float(r["risk_exposure"]) for r in rows if r["mode"] == mode and r["policy"] == p]),
                    "peak_combined_kw": stats_summary([float(r["peak_combined_kw"]) for r in rows if r["mode"] == mode and r["policy"] == p]),
                }
                for p in ("FIFO", "COST_AWARE", "CARBON_AWARE", "RISK_AWARE", "COMBINED")
            }
    if (RES_DIR / "cloud_multiseed.csv").exists():
        with open(RES_DIR / "cloud_multiseed.csv", "r", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        summary["cloud_multiseed"] = {
            p: {
                "workloads_completed": stats_summary([float(r["workloads_completed"]) for r in rows if r["policy"] == p]),
                "cloud_energy_kwh": stats_summary([float(r["cloud_energy_kwh"]) for r in rows if r["policy"] == p]),
                "cloud_emissions_kg": stats_summary([float(r["cloud_emissions_kg"]) for r in rows if r["policy"] == p]),
                "mean_util_pct": stats_summary([float(r["mean_cloud_util_active_pct"]) for r in rows if r["policy"] == p]),
            }
            for p in ("FIRST_FIT", "BEST_FIT", "CONSOLIDATE", "SPREAD", "CARBON_AWARE")
        }
    save_json("experiment_summary.json", summary)
    return summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="all", help="all|models|energy|carbon|maintenance|scheduling|optimization|cloud|closed_loop|runtime|figures|summary")
    args = ap.parse_args()
    ecfg = load_cfg()
    t_start = time.perf_counter()

    if args.only in ("all", "models"):
        run_maintenance_model_eval()
    if args.only in ("all", "energy"):
        run_energy_eval(ecfg)
    if args.only in ("all", "carbon"):
        run_carbon_eval(ecfg)
    if args.only in ("all", "maintenance"):
        run_maintenance_sim(ecfg)
    if args.only in ("all", "scheduling"):
        run_scheduling_eval(ecfg)
    if args.only in ("all", "optimization"):
        run_optimization_eval(ecfg)
    if args.only in ("all", "cloud"):
        run_cloud_eval(ecfg)
    if args.only in ("all", "closed_loop"):
        run_closed_loop(ecfg)
    if args.only in ("all", "runtime"):
        run_runtime_and_matrix()
    if args.only in ("all", "figures"):
        generate_figures()
    if args.only in ("all", "summary"):
        build_summary()

    print(f"COMPLETED_RESEARCH_RUN only={args.only} elapsed_sec={time.perf_counter() - t_start:.2f}")


if __name__ == "__main__":
    main()
