# Eco-Twin AI — Research Results Summary (Phase 08 Verified)

All metrics below are traced directly to `research/results/`:

- **Predictive Maintenance (`maintenance_model_metrics.json`):** `gradient_boosting` (`threshold=0.33`) achieved Test Accuracy `99.15%`, F1 `86.61%`, PR-AUC `89.09%`, ROC-AUC `97.05%`, Precision `93.22%`, Recall `80.88%` (`TN=1928, FP=4, FN=13, TP=55`).
- **Multi-Seed Maintenance (`maintenance_multiseed.csv`, 5 seeds × 200 steps):** Reactive `22.60 ± 5.94` failures vs Predictive `2.20 ± 0.84` failures (`-90.3%`), with `41.00 ± 5.43` preventive stops and `115.40 ± 13.09` completed jobs in both.
- **Energy Forecasting (`energy_model_metrics.json`, `energy_horizon_evaluation.csv`):** Test MAE `10.5410 kWh` (`17.74%` improvement over `naive_same_time_last_week` `12.8135 kWh`), RMSE `18.8362 kWh`, R² `0.6372`, 80% empirical PI test coverage `82.85%`.
- **Carbon Sensitivity (`carbon_sensitivity.csv`):** At `1,000 kWh`: `200.0 kg` (`0.2`), `400.0 kg` (`0.4`), `454.56 kg` (`0.4546` implied), `500.0 kg` (`0.5`), `800.0 kg` (`0.8`).
- **Scheduling (`scheduling_multiseed.csv`, `scheduling_feasibility.csv`, 5 seeds):** `50/50` feasibility checks passed. Forecast-aware means: `FIFO` (`353.70` cost, `1,363.65 kg` CO₂, `338.27 kW` peak), `COST_AWARE` (`313.16` cost, `262.89 kW` peak), `CARBON_AWARE` (`1,306.81 kg` CO₂), `RISK_AWARE` (`1.32` risk exposure), `COMBINED` (`260.78 kW` peak).
- **Cloud Allocation (`cloud_multiseed.csv`, 5 seeds × 100 steps):** `197.20` mean completed workloads across all 5 policies; `CARBON_AWARE` achieved `179.05 kg CO₂` (`-29.8%` vs `FIRST_FIT` `254.96 kg`), `CONSOLIDATE` achieved `669.28 kWh` (`-1.1%` vs `FIRST_FIT` `676.64 kWh`).
- **Closed-Loop Execution (`closed_loop_execution.json`, seed 42):** `12/12` jobs completed (`28h` planned / `28h` actual makespan, `3` reroutes), `68` factory cloud workloads generated, and Twin state preserved across live `FIRST_FIT → CARBON_AWARE` switching.
