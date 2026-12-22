# API reference (base `/api`, interactive docs at `/docs`)

| Method & path | Purpose |
|---|---|
| GET `/health`, `/overview` | status; summary assembled from real module outputs |
| GET `/maintenance/status` `/maintenance/metrics` | model status; comparison, confusion matrices, permutation importance |
| POST `/maintenance/predict` | `{type, air_temperature_k, process_temperature_k, rotational_speed_rpm, torque_nm, tool_wear_min}` -> probability, class, occlusion explanation |
| POST `/maintenance/train` | retrain and persist |
| GET `/energy/validation` `/energy/metrics` | data checks; model comparison, splits, interval coverage |
| GET `/energy/history?resample=15min\|H\|D&start&end` | observed series |
| GET `/energy/evaluation?days=` | held-out test predictions (past; labelled) |
| GET `/energy/forecast?horizon_steps=1..96` | future forecast after last observation |
| GET `/energy/heatmap` | weekday x hour mean load |
| GET/PUT `/carbon/config` | active factor + metadata; set preset or custom |
| POST `/carbon/calculate` `/carbon/series` `/carbon/compare` | calculations; compare factors (assumption what-if) |
| GET `/carbon/forecast` | Module 2 forecast passed through Module 3 |
| GET `/scheduling/policies`; POST `/scheduling/generate` `/scheduling/compare` | rules; seeded scenario; run all policies |
| POST `/optimization/run` | `{scenario, weights, normalization, max_tardiness_h}` -> selection, Pareto, baseline, sensitivity |
| GET `/twin/health` `/twin/state` `/twin/cloud` `/twin/events` | simulation views |
| POST `/twin/initialize` `/twin/step` `/twin/run` `/twin/reset` | lifecycle |
| POST `/twin/whatif/cloud` `/twin/whatif/maintenance` `/twin/whatif/sweep` | fair comparisons from identical seeds |

Errors: invalid input returns `422 {"detail": "..."}`; nothing returns placeholder data on failure.
