"""HTTP layer. Thin: validation + calls into backend/services."""
from fastapi import APIRouter, HTTPException

from . import schemas as S
from .services import carbon, energy, maintenance, optimization, scheduling, twin

router = APIRouter(prefix="/api")


def _call(fn, *a, **k):
    try:
        return fn(*a, **k)
    except (ValueError, KeyError) as e:
        raise HTTPException(status_code=422, detail=str(e))


def _scn(s: S.ScenarioIn) -> dict:
    return s.model_dump(exclude_none=True)


@router.get("/health")
def health():
    return {"status": "ok", "modules": ["maintenance", "energy", "carbon", "scheduling", "optimization", "twin"]}


@router.get("/overview")
def overview():
    m, e = maintenance.metrics(), energy.metrics()
    sim = twin.get_sim()
    best = m["comparison"][m["selected_model"]]["test"]
    return {"maintenance": {"model": m["selected_model"], "test_pr_auc": best["pr_auc"], "test_recall": best["recall"],
                            "test_precision": best["precision"], "kind": "Predicted (synthetic benchmark)"},
            "energy": {"model": e["selected_model"], "test_mae_kwh": e["models"][e["selected_model"]]["test"]["mae_kwh"],
                       "baseline_mae_kwh": e["models"]["naive_same_time_yesterday"]["test"]["mae_kwh"], "summary": energy.summary(),
                       "kind": "Observed + Predicted"},
            "carbon": carbon.get_config(),
            "twin": {"step": sim.step_no, "metrics": sim.metrics(), "kind": "Simulated"},
            "dataset_notice": "AI4I (synthetic benchmark) and the steel energy dataset are separate sources; they are not the same factory."}


# ---- Module 1
@router.get("/maintenance/status")
def m_status(): return maintenance.status()


@router.get("/maintenance/metrics")
def m_metrics(): return maintenance.metrics()


@router.post("/maintenance/predict")
def m_predict(b: S.PredictIn):
    rec = {"Type": b.type, "Air temperature [K]": b.air_temperature_k, "Process temperature [K]": b.process_temperature_k,
           "Rotational speed [rpm]": b.rotational_speed_rpm, "Torque [Nm]": b.torque_nm, "Tool wear [min]": b.tool_wear_min}
    return _call(maintenance.predict, rec)


@router.post("/maintenance/train")
def m_train():
    b = maintenance.train()
    return {"model": b["model_name"], "train_seconds": b["train_seconds"]}


# ---- Module 2
@router.get("/energy/validation")
def e_validation(): return energy.validate()


@router.get("/energy/metrics")
def e_metrics(): return energy.metrics()


@router.get("/energy/history")
def e_history(resample: str = "D", start: str | None = None, end: str | None = None):
    return _call(energy.history, resample, start, end)


@router.get("/energy/evaluation")
def e_eval(days: int = 7): return _call(energy.evaluation_series, max(1, min(days, 30)))


@router.get("/energy/forecast")
def e_forecast(horizon_steps: int = 96): return _call(energy.forecast, horizon_steps)


@router.get("/energy/forecast/hourly")
def e_forecast_hourly(horizon_hours: int = 24): return _call(energy.hourly_forecast, horizon_hours)


@router.get("/energy/heatmap")
def e_heatmap(): return energy.heatmap()


# ---- Module 3
@router.get("/carbon/config")
def c_config(): return carbon.get_config()


@router.put("/carbon/config")
def c_set(b: S.CarbonConfigIn):
    return _call(carbon.set_config, b.active, b.custom_factor, b.source, b.geography, b.year)


@router.post("/carbon/calculate")
def c_calc(b: S.CarbonCalcIn): return _call(carbon.calculate, b.energy_kwh, b.factor_id)


@router.post("/carbon/series")
def c_series(b: S.CarbonSeriesIn): return _call(carbon.series, b.timestamps, b.energy_kwh, b.factor_id)


@router.post("/carbon/compare")
def c_compare(b: S.CarbonCompareIn): return _call(carbon.compare, b.energy_kwh, b.factor_ids)


@router.get("/carbon/forecast")
def c_forecast(horizon_steps: int = 96):
    """Module 2 forecast -> Module 3 emissions (including pointwise uncertainty bounds)."""
    f = _call(energy.forecast, horizon_steps)
    s = carbon.series(f["timestamps"], f["predicted"])
    factor = s["factor"]["factor_kg_per_kwh"]
    lo = carbon.emissions_kg(f["lower"], factor)
    hi = carbon.emissions_kg(f["upper"], factor)
    return {
        **s,
        "lower_emissions_kg": lo.tolist(),
        "upper_emissions_kg": hi.tolist(),
        "total_lower_emissions_kg": float(lo.sum()),
        "total_upper_emissions_kg": float(hi.sum()),
        "uncertainty_note": ("Pointwise bounds propagate Module 2's 80% validation-residual interval through the active emission factor. "
                             "Summed total bounds are conditional on the selected factor and are NOT a statistically calibrated total prediction interval."),
        "source": "Module 2 future forecast",
        "energy_kind": "Predicted",
    }


# ---- Module 4
@router.get("/scheduling/policies")
def s_policies(): return {"policies": scheduling.POLICIES, "rules": scheduling.POLICY_RULES}


@router.post("/scheduling/generate")
def s_generate(b: S.GenerateIn):
    return _call(scheduling.generate_scenario, b.seed, b.n_jobs, b.n_machines, b.risk_source,
                 b.source, b.use_forecast, b.demand_limit_kw, b.peak_penalty_weight)


@router.post("/scheduling/refresh-carbon")
def s_refresh_carbon(b: S.ScenarioIn):
    return _call(scheduling.refresh_carbon, _scn(b))


@router.post("/scheduling/compare")
def s_compare(b: S.ScheduleCompareIn): return _call(scheduling.compare, _scn(b.scenario), b.weights)


# ---- Module 5
@router.post("/optimization/run")
def o_run(b: S.OptimizeIn):
    return _call(optimization.optimize, _scn(b.scenario), b.weights, b.normalization, b.max_tardiness_h, b.max_peak_kw)


# ---- Module 6
def _cfg(c: S.TwinConfigIn) -> dict: return c.model_dump(exclude_none=True)


@router.get("/twin/health")
def t_health(): return {"status": "ok", "step": twin.get_sim().step_no, "kind": "Simulated"}


@router.post("/twin/initialize")
def t_init(c: S.TwinConfigIn): return _call(lambda: twin.initialize(_cfg(c)).state())


@router.get("/twin/state")
def t_state(): return twin.get_sim().state()


@router.post("/twin/step")
def t_step(b: S.StepsIn): return _call(lambda: (twin.get_sim().run(b.steps), twin.get_sim().state())[1])


@router.post("/twin/run")
def t_run(b: S.StepsIn): return t_step(b)


@router.post("/twin/reset")
def t_reset():
    sim = twin.get_sim()
    sim.reset()
    return sim.state()


@router.get("/twin/cloud")
def t_cloud(): return twin.get_sim().cloud_state()


@router.get("/twin/schedule")
def t_schedule(): return twin.get_sim().schedule_status()


@router.post("/twin/dispatch-schedule")
def t_dispatch(b: S.DispatchScheduleIn):
    return _call(twin.get_sim().dispatch_schedule, b.model_dump(exclude_none=True))


@router.post("/twin/cloud-policy")
def t_cloud_policy(b: S.CloudPolicyIn):
    return _call(twin.get_sim().set_cloud_policy, b.cloud_policy, b.cloud_workload_mode)


@router.get("/twin/events")
def t_events(limit: int = 100, type: str | None = None):
    sim = twin.get_sim()
    ev = [e for e in sim.events if type is None or e["type"] == type]
    return {"total": len(ev), "dropped_older": sim.dropped_events, "events": ev[-max(1, min(limit, 500)):][::-1]}


@router.post("/twin/whatif/cloud")
def t_wi_cloud(b: S.WhatIfIn): return _call(twin.compare_cloud_policies, _cfg(b.config), b.steps)


@router.post("/twin/whatif/maintenance")
def t_wi_maint(b: S.WhatIfIn): return _call(twin.compare_maintenance, _cfg(b.config), b.steps)


@router.post("/twin/whatif/sweep")
def t_wi_sweep(b: S.SweepIn):
    vals = [int(v) if b.param in ("n_servers", "n_machines") else v for v in b.values]
    return _call(twin.sweep, _cfg(b.config), b.param, vals, b.steps)
