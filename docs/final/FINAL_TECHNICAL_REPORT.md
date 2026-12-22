# Eco-Twin AI — Final Technical Report

**Project Title:** Eco-Twin AI: An Intelligent Digital Twin Platform for Sustainable Cloud-Connected Smart Factories  
**Readiness Status:** **READY** (All 9 pages verified in live headless Edge browser with `0` console errors, `0` horizontal overflow at `1280×800` and `1440×900`, `71/71` unit tests and `7/7` API tests passing, `vite build` succeeding).

## 1. Problem Statement, Motivation & System-Level Novelty
Industrial manufacturing faces coupled challenges across unplanned equipment downtime, volatile energy demand, carbon emissions accounting, and cloud compute overhead. **Eco-Twin AI** integrates six computational modules into one closed-loop decision-support platform:
1. **Predictive Maintenance (M1):** `HistGradientBoostingClassifier` trained on AI4I 2020 (`10,000` rows, `3.39%` failure rate, stratified `60/20/20` split, threshold `0.33` tuned on validation F1, leakage-free engineering, occlusion-based local explanations).
2. **Energy Forecasting (M2):** `HistGradientBoostingRegressor` on 2018 Steel Industry 15-min data (`35,040` rows, chronological `70/15/15` split, day-ahead lags `>= 96` steps, empirical 10th/90th validation residual intervals).
3. **Carbon Accounting (M3):** Deterministic `emissions_kg = energy_kWh × factor_kg_per_kWh` supporting `dataset_implied` (`0.4546 kg CO₂/kWh`), illustrative presets (`0.2`, `0.5`, `0.8`), and persisted custom factors.
4. **Production Scheduling (M4):** Five deterministic heuristics (`FIFO`, `COST_AWARE`, `CARBON_AWARE`, `RISK_AWARE`, `COMBINED`) supporting Digital Twin machine snapshots, blocked intervals, separate job/machine risk, and 24h forecast-aware background demand with cyclic `>= 24h` fallback.
5. **Joint Optimization (M5):** Weighted-sum selection (`minmax` / `zscore`) and 4-objective Pareto frontier over `39` generated (`0.25` simplex grid + 4 single-objective) deduplicated candidates, with hard constraints (`max_tardiness_h`, `max_peak_kw`), explainable score decomposition, and 20-point weight sensitivity.
6. **Digital Twin & Cloud Simulation (M6):** Discrete-step (`1h/step`) factory simulation (`stochastic` or `scheduled` closed-loop execution with deterministic failure recovery/rerouting) coupled to simulated multi-region cloud servers (`FIRST_FIT`, `BEST_FIT`, `CONSOLIDATE`, `SPREAD`, `CARBON_AWARE`) with `poisson`, `factory_driven`, and `hybrid` workloads and non-destructive live policy switching.

**Contribution vs Scope:** The contribution is **system-level closed-loop integration** across nine React + Vite pages (`Overview`, `Digital Twin`, `Predictive Maintenance`, `Energy Forecasting`, `Carbon Emissions`, `Production Scheduling`, `Joint Optimization`, `Cloud Resources`, `What-If Lab`) and six FastAPI modules. It does not claim novel ML/scheduling algorithms, physical sensor integration, or real AWS/GCP deployment.

## 2. Key Phase 08 Research & Performance Summary
- **Predictive Maintenance:** Test Accuracy `99.15%`, F1 `86.61%`, PR-AUC `89.09%`, ROC-AUC `97.05%`, Recall `80.88%`. Across 5 seeds (`200` steps), predictive maintenance reduced mean simulated failures from `22.60` (reactive) to `2.20` (`-90.3%`) while executing `41.00` preventive stops (`115.40` completed jobs in both).
- **Energy Forecasting:** Test MAE `10.5410 kWh` (`17.74%` improvement over `naive_same_time_last_week`), R² `0.6372`, 80% empirical PI test coverage `82.85%`.
- **Scheduling & Optimization:** `50/50` feasibility checks passed; `COST_AWARE` reduced mean cost (`313.16` vs `353.70` FIFO), `CARBON_AWARE` reduced mean CO₂ (`1,306.81` vs `1,363.65 kg`), `COMBINED` lowered mean peak (`260.78` vs `338.27 kW`).
- **Cloud Allocation (5 seeds × 100 steps):** `CARBON_AWARE` reduced mean cloud CO₂ to `179.05 kg` (`-29.8%` vs `FIRST_FIT` `254.96 kg`) with identical `197.20` completed workloads.
- **Closed-Loop Execution (seed 42):** `12/12` jobs completed (`28h` planned / `28h` actual makespan, `3` reroutes), generating `68` factory cloud workloads and preserving state across `FIRST_FIT → CARBON_AWARE` switching.

## 3. Technology Stack
- **Backend:** Python `3.10.9`, FastAPI `0.141.1`, Uvicorn `0.52.4`, Pydantic `2.13.4`, scikit-learn `1.7.2`, pandas `2.3.3`, numpy `2.2.6`, joblib `1.5.3`.
- **Frontend:** Node.js `v22.18.0`, React `18.3.1`, Vite `5.4.21`, custom SVG charts (`LineChart`, `BarChart`, `Heatmap`, `Scatter`, `Gantt`, `PolarClockChart`, 2D Factory Floor).
