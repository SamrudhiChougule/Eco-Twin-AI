# Eco-Twin AI — API Reference (Key Endpoints)

All endpoints are served under `/api` (proxied by Vite `:5173/api` → `:8000/api`).

- **Health:** `GET /api/health` → `{ status, modules }`
- **Maintenance (M1):**
  - `GET /api/maintenance/metrics`, `GET /api/maintenance/status`, `GET /api/maintenance/samples`
  - `POST /api/maintenance/predict` → `{ Type, Air temperature [K], Process temperature [K], Rotational speed [rpm], Torque [Nm], Tool wear [min] }` → `{ probability, risk_class, predicted_failure, threshold, explanation }`
- **Energy (M2):**
  - `GET /api/energy/metrics`, `GET /api/energy/history`, `GET /api/energy/heatmap`, `GET /api/energy/summary`
  - `GET /api/energy/forecast?horizon_steps=96` (24/48/96), `GET /api/energy/forecast/hourly?horizon_hours=24`
- **Carbon (M3):**
  - `GET /api/carbon/config`, `PUT /api/carbon/config`, `GET /api/carbon/forecast?horizon_steps=96`, `POST /api/carbon/calculate`
- **Scheduling (M4):**
  - `POST /api/scheduling/generate` → `{ seed, n_jobs, n_machines, risk_source, source, use_forecast, demand_limit_kw, peak_penalty_weight }`
  - `POST /api/scheduling/refresh-carbon`, `POST /api/scheduling/compare`
- **Optimization (M5):**
  - `POST /api/optimization/run` → `{ scenario, weights, normalization, max_tardiness_h, max_peak_kw }`
- **Digital Twin & Cloud (M6):**
  - `GET /api/twin/state`, `GET /api/twin/schedule`, `GET /api/twin/cloud`, `GET /api/twin/events`
  - `POST /api/twin/initialize`, `POST /api/twin/step`, `POST /api/twin/reset`
  - `POST /api/twin/dispatch-schedule` (validates Twin snapshot freshness, non-overlap, no duplicate dispatch)
  - `POST /api/twin/cloud-policy` (`{ cloud_policy, cloud_workload_mode }`, non-destructive)
  - `POST /api/twin/whatif/cloud`, `POST /api/twin/whatif/maintenance`, `POST /api/twin/whatif/sweep`
