# Eco-Twin AI — Research Findings & Experimental Evaluation

## RQ1 — Predictive Maintenance (AI4I 2020 Benchmark & Multi-Seed Simulation)
- **Model Performance (`maintenance_model_metrics.json`):** On the held-out stratified test split (`n=2,000`, `68` positives, `3.39%` dataset positive rate), `gradient_boosting` (`threshold=0.33`) achieved **PR-AUC `0.8909`** (vs no-skill baseline `0.0340`), **ROC-AUC `0.9705`**, **Precision `0.9322`**, **Recall `0.8088`**, **F1 `0.8661`**, and **Accuracy `0.9915`** (vs majority-class baseline `0.9660`), with confusion matrix `TN=1928, FP=4, FN=13, TP=55`. Because `96.6%` of rows are non-failures, accuracy alone is uninformative; PR-AUC and F1 better reflect rare-failure detection.
- **Explainability Validation:** Local occlusion explanations (`maintenance.predict()`) produced consistent signed probability shifts across TP (`score=0.965`), TN (`0.004`), FP (`0.512`), and FN (`0.318`) test records; occlusion measures input-to-median replacement sensitivity (not SHAP or causation).
- **Multi-Seed Simulation (`maintenance_multiseed.csv`, 5 seeds × 200 steps):** Predictive maintenance reduced mean simulated failures from **`22.60 ± 5.94`** (reactive) to **`2.20 ± 0.84`** (**`-90.3%`**) while increasing preventive interventions from `0.00` to **`41.00 ± 5.43`**. Mean completed jobs remained **`115.40 ± 13.09`** in both modes, and mean factory emissions were `11,429.41 kg` vs `11,434.57 kg` (`-5.16 kg`).

## RQ2 — Energy Forecasting (Steel Industry 2018)
- **Model Comparison (`energy_model_metrics.json`):** On the chronological test split (`5,156` rows, 15-min `Usage_kWh`), `gradient_boosting` achieved **Test MAE `10.5410 kWh`**, **RMSE `18.8362 kWh`**, **R² `0.6372`**, and **WAPE `42.93%`** — a **`17.74%`** MAE improvement over the strongest baseline (`naive_same_time_last_week`, MAE `12.8135 kWh`).
- **Horizon & Uncertainty Evaluation (`energy_horizon_evaluation.csv`):** Using day-ahead lags (`>=96` steps), non-overlapping test windows yielded mean MAE `14.19 kWh` (6h, `54` windows), `15.69 kWh` (12h, `54` windows), and `10.04 kWh` (24h, `53` windows). The 80% empirical validation residual interval (`[-21.783, +18.645] kWh`, width `40.43 kWh`) achieved **`82.85%`** held-out test coverage (pointwise coverage, not simultaneous multi-step confidence bands).

## RQ3 — Carbon Accounting & Sensitivity
- **Consistency & Validation (`carbon_sensitivity.csv`):** Verified deterministic `emissions = energy_kWh × factor_kg_per_kWh` (`0` energy → `0` CO₂, `0` factor → `0` CO₂, negative inputs rejected with `ValueError`, monotonic increase, and no double-counting across factory/dispatched/cloud boundaries).
- **Sensitivity (at fixed `1,000 kWh`):** Estimated emissions scaled linearly from `200.0 kg CO₂` (`scenario_low=0.2`, `-56.0%` vs `dataset_implied=0.4546`, `454.56 kg`) to `400.0 kg` (`custom=0.4`), `500.0 kg` (`scenario_medium=0.5`), and `800.0 kg` (`scenario_high=0.8`, `+76.0%`). Factor changes scale reported emissions linearly without reducing physical electricity demand.

## RQ4 — Sustainable Production Scheduling (5 Seeds)
- **Comparative Results (`scheduling_multiseed.csv`, forecast-aware mode, 5 seeds):**
  - `FIFO` (baseline): mean makespan `26.0h`, cost `353.70`, CO₂ `1,363.65 kg`, risk exposure `1.76`, peak `338.27 kW`.
  - `COST_AWARE`: lowest mean cost **`313.16`** (`-11.5%` vs FIFO) and lowest mean peak **`262.89 kW`**, with longer makespan `32.6h`.
  - `CARBON_AWARE`: lowest mean CO₂ **`1,306.81 kg`** (`-4.2%` vs FIFO), with longest mean makespan `34.8h`.
  - `RISK_AWARE`: lowest mean risk exposure **`1.32`**, makespan `26.8h`, CO₂ `1,370.92 kg`.
  - `COMBINED`: balanced trade-offs (makespan `32.8h`, cost `319.43`, CO₂ `1,341.00 kg`, peak **`260.78 kW`**).
- **Feasibility (`scheduling_feasibility.csv`):** **`50 / 50`** evaluated schedules passed all job-uniqueness, non-overlap, machine-availability, duration, makespan, tardiness, and energy-accounting checks.

## RQ5 — Joint Optimization & Constraint Sensitivity
- **Preset & Constraint Results (`optimization_results.csv`, seed `42`):** Out of `39` generated candidates (`17` distinct, `11` Pareto-optimal), `Balanced`, `Productivity-focused`, and `Risk-focused` selected `RISK_AWARE` (`26h`, cost `334.07`, CO₂ `1,361.50 kg`, risk `5.99`), `Cost-focused` selected `COMBINED(t=0.00,c=0.25,e=0.25,r=0.50)` (`33h`, cost `304.76`), and `Sustainability-focused` selected `COMBINED(t=0.00,c=0.00,e=0.75,r=0.25)` (`37h`, CO₂ `1,243.32 kg`). Tightening hard constraints (`max_tardiness=0, max_peak=225.8 kW`) reduced feasible candidates from `17` to `4`; deliberately infeasible (`max_peak=50 kW`) returned `0` feasible candidates (`selected=None`).

## RQ6 — Cloud Resource Allocation (5 Seeds × 100 Steps)
- **Multi-Seed Policy Comparison (`cloud_multiseed.csv`):** All 5 policies completed identical mean workloads (`197.20 ± 13.33` per 100 steps).
  - `FIRST_FIT`: `676.64 kWh`, `254.96 kg CO₂`, `70.04%` active util.
  - `CONSOLIDATE`: lowest mean energy **`669.28 kWh`** (`70.62%` util, `260.89 kg CO₂`).
  - `SPREAD`: highest energy **`1,400.32 kWh`** and CO₂ **`571.60 kg`** (`22.87%` util due to idle base load across more active servers).
  - `CARBON_AWARE`: lowest mean emissions **`179.05 kg CO₂`** (`-29.8%` vs `FIRST_FIT`, `688.96 kWh`).
- **Workload Modes (`cloud_workload_modes.csv`):** `factory_driven` generated `214.0` mean factory workloads (`0` Poisson, `210.4` completed, `47.58 kg CO₂`), demonstrating direct coupling from Twin events without external cloud APIs.

## RQ7 — Closed-Loop Integration & Contribution Statement
- **Closed-Loop Execution (`closed_loop_execution.json`, seed `42`):** Initialized Twin (`8` steps) → generated Twin+forecast scenario (`12` jobs, `5` machines) → optimized (`COMBINED(t=0,c=0,e=0.5,r=0.5)`) → dispatched → ran `30` steps: `12/12` jobs completed in `28h` actual vs `28h` planned (`3` delayed/rerouted jobs, `5` deviation records, `1h` tardiness), generating `68` factory cloud workloads (`24` telemetry, `41` job events, `3` alerts) alongside `75` Poisson workloads. Switching `FIRST_FIT → CARBON_AWARE` preserved `session_id`, `step`, `factory_energy_kwh` (`6,011.52 kWh`), and `12/12` completed jobs.
- **Contribution Statement:** Eco-Twin AI demonstrates **system-level closed-loop integration** connecting benchmark predictive maintenance, 15-min energy forecasting, transparent carbon accounting, machine/forecast-aware heuristic scheduling, explainable Pareto optimization, and factory-driven simulated cloud allocation within one reproducible architecture. It does not claim novel ML/scheduling algorithms or validated physical factory savings.
