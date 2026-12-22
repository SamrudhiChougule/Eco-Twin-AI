# Eco-Twin AI

**An Intelligent Digital Twin Platform for Sustainable Cloud-Connected Smart Factories**

Eco-Twin AI is a full-stack industrial decision-support and simulation platform combining machine learning, carbon-aware production scheduling, multi-objective optimization, and a discrete-time Digital Twin with simulated cloud resource management.

> **Scope & Provenance Notice:** Predictive maintenance and energy forecasting models are trained and evaluated on separate public UCI benchmark datasets (**AI4I 2020** and **Steel Industry 2018**). Factory sensors, machine failures, electricity/carbon profiles, and cloud servers are software simulations—no physical factory hardware or external cloud provider (AWS/Azure/GCP) is connected.

---

## Key Features

- **Factory Command Center (`Overview`):** Live simulated factory and cloud KPIs, machine health alerts, deterministic recommendations, and active schedule progress.
- **Interactive Digital Twin (`Digital Twin`):** 2D SVG factory floor, `reactive` vs `predictive` maintenance, closed-loop schedule execution, deterministic job rerouting on machine failure, and session-only trend charts.
- **Explainable Predictive Maintenance (`Predictive Maintenance`):** `HistGradientBoostingClassifier` risk scoring with 6-feature median occlusion explanations (explicitly distinguished from SHAP) and stale post-repair sensor flags.
- **Day-Ahead Energy Forecasting (`Energy Forecasting`):** `HistGradientBoostingRegressor` 15-minute `Usage_kWh` forecasts (`6h`/`12h`/`24h`), 80% empirical residual prediction intervals, hourly kW aggregation, and 24-hour polar clock analysis.
- **Carbon Emissions Accounting (`Carbon Emissions`):** Canonical `emissions_kg = energy_kWh × factor` supporting `dataset_implied` (`0.4546 kg CO₂/kWh`), illustrative presets, and custom factors without double-counting factory, dispatched, or cloud boundaries.
- **Machine- & Forecast-Aware Scheduling (`Production Scheduling`):** Evaluates 5 deterministic heuristics (`FIFO`, `COST_AWARE`, `CARBON_AWARE`, `RISK_AWARE`, `COMBINED`) over 600 hourly slots with interactive Gantt visualization and combined peak-demand curves.
- **Explainable Joint Optimization (`Joint Optimization`):** Evaluates 39 generated simplex-grid + heuristic candidates, 4-objective Pareto frontier, weighted score decomposition, hard peak/tardiness constraints, and snapshot-validated Twin dispatch.
- **Factory-to-Cloud Intelligence (`Cloud Resources`):** Models how factory telemetry, job lifecycle events, and failure alerts generate bounded cloud workloads across 6 multi-region servers with non-destructive policy switching (`FIRST_FIT`, `BEST_FIT`, `CONSOLIDATE`, `SPREAD`, `CARBON_AWARE`).
- **Isolated What-If Research Lab (`What-If Lab`):** Reproducible seeded comparisons of maintenance strategies, cloud policies, and parameter sweeps with JSON/CSV export.

---

## Six Integrated Modules

| # | Module | Backend Service | Primary Data / Model |
|---|---|---|---|
| 1 | Predictive Maintenance | `backend/services/maintenance.py` | AI4I 2020 (`HistGradientBoostingClassifier`, threshold `0.33`) |
| 2 | Energy Forecasting | `backend/services/energy.py` | Steel Industry 2018 (`HistGradientBoostingRegressor`, lags `>= 96`) |
| 3 | Carbon Accounting | `backend/services/carbon.py` | OLS `dataset_implied` (`0.4546`), presets, custom factor |
| 4 | Production Scheduling | `backend/services/scheduling.py` | 5 heuristics + Twin snapshots + 24h forecast background |
| 5 | Joint Optimization | `backend/services/optimization.py` | Weighted-sum (`minmax`/`zscore`) + 4D Pareto frontier |
| 6 | Digital Twin & Cloud | `backend/services/twin.py` | Discrete-step (`1h/step`) factory + 6-server simulated cloud |

---

## System Architecture

```mermaid
flowchart LR
  UI["React + Vite Frontend (9 Pages, :5173)"] -->|"/api proxy"| API["FastAPI Router (36 Routes, :8000)"]
  API --> M1["M1: Predictive Maintenance"]
  API --> M2["M2: Energy Forecasting"]
  API --> M3["M3: Carbon Accounting"]
  API --> M4["M4: Production Scheduling"]
  API --> M5["M5: Joint Optimization"]
  API --> M6["M6: Digital Twin & Cloud"]
  M1 -->|"Machine & Job Risk"| M4
  M2 -->|"24h Background kW"| M4
  M2 -->|"15-min kWh + 80% PI"| M3
  M3 -->|"Carbon Factor Snapshot"| M4
  M4 -->|"39 Candidate Schedules"| M5
  M5 -->|"Validated Dispatch"| M6
  M6 -->|"Availability & Queue Snapshot"| M4
  M6 -->|"Telemetry, Job & Alert Workloads"| Cloud["Simulated Cloud Servers (R0, R1, R2)"]
  Cloud -->|"Server kW × Regional Intensity"| M3
```

---

## Technology Stack

- **Backend:** Python 3.10+, FastAPI, Uvicorn, Pydantic, scikit-learn, pandas, numpy, joblib
- **Frontend:** Node.js 18+, React 18, Vite 5, custom SVG charts (`LineChart`, `BarChart`, `Heatmap`, `Scatter`, `Gantt`, `PolarClockChart`)
- **Testing & Research:** `unittest` / `pytest`, `httpx`, `matplotlib`

---

## Installation & Setup

### Prerequisites
- **Python 3.10+** and **Node.js 18+** (verified on Python `3.10.9` and Node `v22.18.0`)

### 1. Backend Dependencies
```bash
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux/macOS/Git Bash: source .venv/bin/activate
pip install -r requirements.txt
# Optional (for tests and research scripts):
pip install -r requirements-dev.txt
```

### 2. Frontend Dependencies
```bash
cd frontend
npm install
cd ..
```

### 3. Dataset Setup & Model Training (Required on Fresh Clone)
Raw dataset CSVs and binary `.joblib` model artifacts are excluded from Git. Download both datasets from the official UCI Machine Learning Repository and place them inside `data/`:

1. **AI4I 2020 Predictive Maintenance Dataset** (`data/ai4i2020.csv`):  
   https://archive.ics.uci.edu/dataset/601/ai4i+2020+predictive+maintenance+dataset
2. **Steel Industry Energy Consumption Dataset** (`data/Steel_industry_data.csv`):  
   https://archive.ics.uci.edu/dataset/851/steel+industry+energy+consumption

`.env.example` is **optional**—no `.env` file is required for normal operation. If you store datasets or artifacts outside the default `data/` and `backend/artifacts/` folders, `backend/config.py` supports `ECO_DATA_DIR` and `ECO_ARTIFACTS`.

On a fresh clone, train the predictive maintenance model (`backend/artifacts/maintenance_bundle.joblib`) and generate `backend/artifacts/training_report.json` before starting the backend:
```bash
python train.py
```

---

## Running the Application

### Shortcut (Bash / Git Bash)
```bash
./run_project.sh
```
This starts the FastAPI backend (`http://127.0.0.1:8000`) and Vite frontend (`http://localhost:5173`) together and stops both cleanly on `Ctrl+C`.

### Manual Startup (Two Terminals)
- **Backend (Terminal 1):**
  ```powershell
  # Windows PowerShell
  $env:PYTHONPATH = "."
  python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
  ```
- **Frontend (Terminal 2):**
  ```bash
  cd frontend
  npm run dev
  ```
Open `http://localhost:5173` in your browser (API docs at `http://127.0.0.1:8000/docs`).

---

## Experimental Results (Benchmark & Simulated)

Detailed reproducible scripts and raw outputs are in `research/` (`python research/run_experiments.py --only all`).

### Benchmark ML Performance (Held-Out Test Splits)
- **Predictive Maintenance (`ai4i2020.csv`, `n=2,000` test, `3.39%` positive rate):** `HistGradientBoostingClassifier` (`threshold=0.33`) achieved **PR-AUC `0.8909`** (vs no-skill `0.0340`), **ROC-AUC `0.9705`**, **Precision `0.9322`**, **Recall `0.8088`**, **F1 `0.8661`**, and **Accuracy `0.9915`** (`TN=1928, FP=4, FN=13, TP=55`).
- **Energy Forecasting (`Steel_industry_data.csv`, `n=5,156` chronological test):** `HistGradientBoostingRegressor` achieved **MAE `10.5410 kWh`** (`17.74%` improvement over strongest baseline `naive_same_time_last_week` at `12.8135 kWh`), **RMSE `18.8362 kWh`**, **R² `0.6372`**, and **80% empirical PI test coverage `82.85%`**.

### Simulated Multi-Seed & Closed-Loop Results (`seeds = [7, 21, 42, 84, 123]`)
- **Maintenance Policy (`200` steps):** `predictive` reduced mean simulated failures from `22.60 ± 5.94` (`reactive`) to **`2.20 ± 0.84`** (`-90.3%`) while performing `41.00 ± 5.43` preventive stops (`115.40 ± 13.09` completed jobs in both).
- **Scheduling (`50/50` feasibility checks passed, forecast-aware):** `COST_AWARE` achieved lowest mean cost (`313.16` vs `353.70` FIFO), `CARBON_AWARE` lowest mean CO₂ (`1,306.81` vs `1,363.65 kg`), `RISK_AWARE` lowest risk exposure (`1.32` vs `1.76`), and `COMBINED` lowest peak demand (`260.78` vs `338.27 kW`).
- **Cloud Allocation (`100` steps, `197.20` mean completed workloads):** `CARBON_AWARE` reduced mean modeled cloud emissions to **`179.05 kg CO₂`** (`-29.8%` vs `FIRST_FIT` `254.96 kg`), while `CONSOLIDATE` achieved lowest mean energy (`669.28 kWh`).
- **Closed-Loop Integration (`seed=42`):** Dispatched `12/12` jobs completed in `28h` actual vs `28h` planned makespan (`3` reroutes), generating `68` factory-driven cloud workloads and preserving simulation state across live `FIRST_FIT → CARBON_AWARE` switching.

---

## Screenshots

Verified screenshots of all nine pages are stored in `docs/final/screenshots/`:

| Overview | Digital Twin | Predictive Maintenance |
|---|---|---|
| ![Overview](docs/final/screenshots/01_overview.png) | ![Digital Twin](docs/final/screenshots/02_digital_twin.png) | ![Maintenance](docs/final/screenshots/03_predictive_maintenance.png) |

| Energy Forecasting | Carbon Emissions | Production Scheduling |
|---|---|---|
| ![Energy](docs/final/screenshots/04_energy_forecasting.png) | ![Carbon](docs/final/screenshots/05_carbon_emissions.png) | ![Scheduling](docs/final/screenshots/06_production_scheduling.png) |

| Joint Optimization | Cloud Resources | What-If Lab |
|---|---|---|
| ![Optimization](docs/final/screenshots/07_joint_optimization.png) | ![Cloud](docs/final/screenshots/08_cloud_resources.png) | ![WhatIf](docs/final/screenshots/09_whatif_lab.png) |

---

## Testing

```bash
# Unit tests (71 tests across 6 modules)
python -m unittest tests.test_maintenance tests.test_energy tests.test_carbon tests.test_scheduling tests.test_optimization tests.test_twin

# API integration tests (7 tests)
python -m unittest tests.test_api

# Frontend production build
npm --prefix frontend run build
```

---

## Limitations & Future Scope

- **Current Limitations:** Synthetic/historical disconnected datasets (`AI4I 2020` and `Steel 2018`), uncalibrated classifier risk scores, assumed 24h tariff/carbon multipliers and linear server power curves, heuristic finite-grid optimization (not MILP global optimality), in-memory session state (lost on backend restart), and no authentication/TLS.
- **Future Scope:** Live OPC-UA/MQTT sensor ingestion, persistent PostgreSQL storage, exact MILP/CP-SAT solvers for larger shop floors, real grid carbon intensity APIs, and containerized multi-user deployment with authentication.
