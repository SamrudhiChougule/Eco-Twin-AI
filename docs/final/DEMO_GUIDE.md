# Eco-Twin AI — Faculty Demonstration Guide & Evaluation Reference

## A. Five-Minute Demonstration
1. **Overview (`#/overview`):** Verify `API Connected (6 modules)` badge and explain operational KPIs vs expandable provenance.
2. **Digital Twin (`#/twin`):** Click **Run Steps** (`8` steps, seed `42`), select a running machine on the 2D floor, and click **Assess Machine Health**.
3. **Predictive Maintenance (`#/maintenance`):** Show the model score, threshold (`0.33`), and local occlusion explanation (not SHAP).
4. **Energy & Carbon (`#/energy`, `#/carbon`):** Show 24h forecast with 80% empirical bounds, historical polar chart, and active carbon factor (`0.4 kg CO₂/kWh`).
5. **Scheduling & Optimization (`#/scheduling`, `#/optimization`):** Generate **Current Digital Twin Snapshot** + **Forecast-aware**, evaluate all 5 policies, inspect Gantt, optimize with **Balanced** preset, inspect **Why This Schedule Was Selected**, and dispatch to Twin.
6. **Cloud & What-If (`#/cloud`, `#/whatif`):** Show the 7-stage Factory-to-Cloud pipeline and highlight Phase 08 multi-seed findings (`research/results/`).

## B. Ten-Minute & Detailed Technical Demonstration
Follow the 5-minute flow, plus:
- On `#/twin` (after dispatch): run `30` steps to demonstrate **Planned vs Actual** execution (`completed`, `delayed`, `rerouted` events).
- On `#/cloud`: switch policy non-destructively (`FIRST_FIT → CARBON_AWARE`) and confirm `step` and `factory_energy_kwh` remain intact.
- On `#/whatif`: run **Cloud policies** (`seed=42`, `steps=100` for fast demo) and export CSV/JSON; verify Twin step is unchanged.
- **Recovery:** If `#/scheduling` dispatch rejects a stale snapshot, click **Regenerate Fresh Snapshot** and re-run Optimization.

## C. Faculty Q&A Quick Reference
- **Why Digital Twin?** Software representation of factory machines (`IDLE`/`RUNNING`/`FAILED`/`MAINTENANCE`), wear, sensors, jobs, and cloud servers updated step-by-step, feeding scheduling and receiving dispatched schedules.
- **Is the cloud real?** No. It is a local discrete-time simulation of 6 multi-region servers; no AWS/Azure/GCP APIs are called.
- **Why PR-AUC for maintenance?** AI4I 2020 has only `3.39%` failures; a majority-class classifier gets `96.6%` accuracy. PR-AUC (`0.8909`) measures precision-recall trade-off on the rare failure class.
- **How was data leakage prevented?** Maintenance uses stratified `60/20/20` splits with median/threshold fit only on train/val; Energy uses chronological `70/15/15` splits with lags `>= 96` (`24h`) and excludes concurrent columns (`CO2`, `Load_Type`, power factor).
- **Is Optimization globally optimal?** No. It evaluates `39` generated (`0.25` simplex + 4 single-objective) deduplicated schedules via weighted sum and 4D Pareto dominance.
- **Industrial deployment requirements:** Real PLC/OPC-UA telemetry, calibrated failure hazard curves, verified utility tariffs & grid carbon feeds, persistent database, and authentication/TLS.
