# Eco-Twin AI — Module Reference

| Module | Source File | Purpose & Algorithms | Key Dependencies & Connections |
|---|---|---|---|
| **M1: Maintenance** | `backend/services/maintenance.py` | Failure classification (`HistGradientBoostingClassifier`, threshold `0.33`) + median-replacement occlusion explanation. | `data/ai4i2020.csv`, `maintenance_bundle.joblib`; feeds M4 & M6. |
| **M2: Energy** | `backend/services/energy.py` | 15-min `Usage_kWh` forecasting (`HistGradientBoostingRegressor`, lags `>=96`) + empirical 10th/90th residual PI + 24h hourly aggregation. | `data/Steel_industry_data.csv`; feeds M3 & M4. |
| **M3: Carbon** | `backend/services/carbon.py` | `emissions_kg = energy_kWh × factor`, OLS `dataset_implied` (`0.4546`), presets (`0.2/0.5/0.8`), persisted `custom`. | `backend/artifacts/carbon_config.json`; feeds M4 & M6. |
| **M4: Scheduling** | `backend/services/scheduling.py` | 5 heuristics (`FIFO`, `COST_AWARE`, `CARBON_AWARE`, `RISK_AWARE`, `COMBINED`), machine availability, soft demand limit, `>=24h` cyclic fallback. | Consumes M1, M2, M3, M6; feeds M5. |
| **M5: Optimization** | `backend/services/optimization.py` | Weighted-sum (`minmax`/`zscore`) + 4D Pareto frontier over `39` generated (`0.25` simplex) candidates + hard `max_tardiness_h`/`max_peak_kw`. | Consumes M4; dispatches to M6. |
| **M6: Digital Twin & Cloud** | `backend/services/twin.py` | Discrete-step factory (`stochastic`/`scheduled`), deterministic failure rerouting, 6 multi-region servers, 5 cloud policies, isolated What-If runner. | Consumes M1, M3, M5; feeds M4. |
