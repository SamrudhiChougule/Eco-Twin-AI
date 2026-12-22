"""Module 5: joint sustainability optimisation (weighted sum + Pareto).

Candidates = FIFO, COST_AWARE, CARBON_AWARE, RISK_AWARE plus a grid of
COMBINED schedules (weights on a 0.25 simplex grid, 35 points). Identical
schedules are de-duplicated. The selection is the best CANDIDATE under the
user weights; it is not a global optimum over all possible schedules.
"""
from __future__ import annotations

import itertools

import numpy as np

from . import scheduling

OBJECTIVES = {"makespan": "makespan_h", "cost": "total_cost", "emissions": "total_emissions_kg", "risk": "risk_exposure"}
GRID_STEP = 0.25


def weight_grid():
    n = int(round(1 / GRID_STEP))
    for a in itertools.product(range(n + 1), repeat=4):
        if sum(a) == n:
            yield dict(zip(("time", "cost", "carbon", "risk"), [x / n for x in a]))


TOTAL_GENERATED_CANDIDATES = 4 + 35  # 4 individual policies + 35 COMBINED simplex weight points


def build_candidates(scenario: dict) -> list[dict]:
    sc = scheduling.validate_scenario(scenario)
    raw = [(p, None) for p in ("FIFO", "COST_AWARE", "CARBON_AWARE", "RISK_AWARE")]
    raw += [("COMBINED", w) for w in weight_grid()]
    seen, out = {}, []
    for pol, w in raw:
        r = scheduling.schedule(sc, pol, w)
        sig = tuple((a["job_id"], a["machine"], a["start"]) for a in r["assignments"])
        name = pol if w is None else "COMBINED(t={time:.2f},c={cost:.2f},e={carbon:.2f},r={risk:.2f})".format(**w)
        if sig in seen:
            seen[sig]["also_produced_by"].append(name)
            continue
        c = {"id": name, "policy": pol, "grid_weights": w, "metrics": r["metrics"],
             "objectives": {k: r["metrics"][m] for k, m in OBJECTIVES.items()},
             "also_produced_by": [], "assignments": r["assignments"], "infeasible": r["infeasible"]}
        seen[sig] = c
        out.append(c)
    return out


def normalize(values: np.ndarray, method: str) -> np.ndarray:
    v = np.asarray(values, dtype=float)
    if method == "minmax":
        r = v.max() - v.min()
        return np.zeros_like(v) if r == 0 else (v - v.min()) / r
    if method == "zscore":
        s = v.std()
        return np.zeros_like(v) if s == 0 else (v - v.mean()) / s
    raise ValueError("normalization must be minmax or zscore")


def validate_weights(w: dict) -> dict:
    if set(w) - set(OBJECTIVES):
        raise ValueError(f"unknown objective(s): {set(w) - set(OBJECTIVES)}")
    full = {k: float(w.get(k, 0.0)) for k in OBJECTIVES}
    if any(v < 0 or not np.isfinite(v) for v in full.values()):
        raise ValueError("weights must be finite and >= 0")
    t = sum(full.values())
    if t <= 0:
        raise ValueError("at least one weight must be > 0")
    return {k: v / t for k, v in full.items()}


def pareto_front(objs: np.ndarray) -> list[int]:
    """Indices not dominated by any other row (all objectives minimised)."""
    keep = []
    for i in range(len(objs)):
        dominated = any(np.all(objs[j] <= objs[i]) and np.any(objs[j] < objs[i])
                        for j in range(len(objs)) if j != i)
        if not dominated:
            keep.append(i)
    return keep


def select(cands, weights, method, max_tardiness=None, max_peak_kw=None):
    if max_peak_kw is not None and (not np.isfinite(max_peak_kw) or max_peak_kw <= 0):
        raise ValueError("max_peak_kw must be finite and > 0")
    idx = [i for i, c in enumerate(cands)
           if (max_tardiness is None or c["metrics"]["total_tardiness_h"] <= max_tardiness)
           and (max_peak_kw is None or c["metrics"]["peak_combined_kw"] <= max_peak_kw)]
    if not idx:
        return None, None
    M = np.array([[cands[i]["objectives"][k] for k in OBJECTIVES] for i in idx])
    N = np.column_stack([normalize(M[:, c], method) for c in range(M.shape[1])])
    w = np.array([weights[k] for k in OBJECTIVES])
    scores = N @ w
    best = int(np.argmin(scores))  # argmin picks first on ties -> deterministic
    return idx[best], {cands[i]["id"]: float(s) for i, s in zip(idx, scores)}


def optimize(scenario: dict, weights: dict, normalization: str = "minmax",
             max_tardiness: float | None = None, max_peak_kw: float | None = None) -> dict:
    w = validate_weights(weights)
    sc = scheduling.validate_scenario(scenario)
    cands = build_candidates(sc)
    sel, scores = select(cands, w, normalization, max_tardiness, max_peak_kw)
    objs = np.array([[c["objectives"][k] for k in OBJECTIVES] for c in cands])
    front = pareto_front(objs)
    out = {"weights": w, "normalization": normalization, "max_tardiness_h": max_tardiness, "max_peak_kw": max_peak_kw,
           "n_generated_candidates": TOTAL_GENERATED_CANDIDATES,
           "n_candidates": len(cands), "pareto_ids": [cands[i]["id"] for i in front],
           "candidates": [{k: c[k] for k in ("id", "policy", "grid_weights", "metrics", "objectives", "also_produced_by")}
                          | {"pareto": i in front} for i, c in enumerate(cands)],
           "objective_directions": {k: "minimise" for k in OBJECTIVES},
           "constraint_mode": {"max_tardiness_h": "hard_filter", "max_peak_kw": "hard_filter",
                               "demand_limit_kw": "soft_preference_in_scheduling"},
           "scenario_assumptions": {"factor_kg_per_kwh": sc["factor_kg_per_kwh"],
                                    "forecast_aware": sc["background_load_kw"] is not None,
                                    "demand_limit_kw": sc["demand_limit_kw"],
                                    "has_machine_risk": any(m["risk_score"] is not None for m in sc["machines"]),
                                    "source": sc["source"],
                                    "twin_step": sc.get("twin_step")}}
    if sel is None:
        out.update(selected=None, message="No candidate satisfies the tardiness / peak-demand constraints (infeasible).")
        return out
    s, fifo = cands[sel], cands[0]
    out["selected"] = {"id": s["id"], "policy": s["policy"], "objectives": s["objectives"], "metrics": s["metrics"],
                       "score": scores[s["id"]], "assignments": s["assignments"], "infeasible": s["infeasible"]}
    out["baseline_fifo"] = {"objectives": fifo["objectives"], "metrics": fifo["metrics"]}
    out["vs_fifo_pct"] = {k: (None if fifo["objectives"][k] == 0 else 100 * (s["objectives"][k] - fifo["objectives"][k]) / fifo["objectives"][k])
                          for k in OBJECTIVES}
    out["vs_fifo_pct"]["peak_combined_kw"] = (
        None if fifo["metrics"]["peak_combined_kw"] == 0
        else 100 * (s["metrics"]["peak_combined_kw"] - fifo["metrics"]["peak_combined_kw"]) / fifo["metrics"]["peak_combined_kw"]
    )
    out["sensitivity"] = sensitivity(cands, normalization, max_tardiness, max_peak_kw)
    out["note"] = ("'Best' depends on the weights, normalisation, constraints and the candidate set. "
                   "This is a search over generated candidate schedules, not a proof of global optimality.")
    return out


def sensitivity(cands, method, max_tardiness, max_peak_kw=None):
    rows = []
    for obj in OBJECTIVES:
        for w_obj in (0.0, 0.25, 0.5, 0.75, 1.0):
            others = (1 - w_obj) / 3
            w = {k: (w_obj if k == obj else others) for k in OBJECTIVES}
            i, _ = select(cands, w, method, max_tardiness, max_peak_kw)
            if i is not None:
                rows.append({"objective": obj, "weight": w_obj, "selected_id": cands[i]["id"],
                             "objectives": cands[i]["objectives"]})
    return rows
