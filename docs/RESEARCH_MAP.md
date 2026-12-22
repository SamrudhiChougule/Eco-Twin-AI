# Paper-to-module map (fill in the citations of your paper)

| Module | Research question | Gap addressed | Baseline | Method | Evaluation | What this project actually contributes |
|---|---|---|---|---|---|---|
| 1 | Can sensor features flag impending failure? | Leakage-safe, imbalance-aware benchmark comparison | Logistic regression | RF, gradient boosting; threshold on validation | PR-AUC, recall, confusion matrix on held-out test | A reproducible comparison on a synthetic dataset. No real-world claim |
| 2 | How well can plant energy be forecast a day ahead? | Honest separation of evaluation vs future forecast | Same time yesterday / last week | Ridge, gradient boosting on lagged calendar features | Chronological hold-out MAE/RMSE/R2/WAPE, interval coverage | Day-ahead model that is better than the baselines in this data (see metrics) |
| 3 | What are the emissions of that energy? | Transparent, configurable factor | Fixed factor | kWh x factor | Hand-checked arithmetic | Single canonical service with provenance |
| 4 | How do scheduling policies trade time, cost, carbon, risk? | Same-scenario comparison | FIFO | 5 rule-based policies with backfilling | Metrics computed from schedules | Comparative tool; trade-offs, no universal winner |
| 5 | How does the weighting change the best choice? | Explicit multi-objective view | FIFO | weighted sum, grid, Pareto, sensitivity | Dominance checks, determinism | Selection among generated candidates; not global optimum |
| 6 | How do allocation/maintenance policies affect energy and carbon in a twin? | Integrated what-if | FIRST_FIT / reactive | Seeded simulation, common random numbers | Fair repeated runs | A simulation testbed with assumed parameters |

Do not claim novelty, superiority or production readiness without evidence beyond this table.
