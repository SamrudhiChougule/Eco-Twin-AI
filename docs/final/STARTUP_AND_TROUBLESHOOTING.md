# Eco-Twin AI — Startup & Troubleshooting Guide (Windows)

## 1. Exact Project Directory & Software
- **Project Root:** `<repo-root>/eco-twin-ai` (the directory containing `backend/`, `frontend/`, `data/`, and `train.py`)
- **Python:** `3.10+` | **Node.js:** `v18+`
- **Models:** `backend/artifacts/maintenance_bundle.joblib`, `backend/artifacts/training_report.json`, `backend/artifacts/carbon_config.json` (run `python train.py` once on a fresh clone; no retraining needed on subsequent startups).
- **Datasets:** `data/ai4i2020.csv`, `data/Steel_industry_data.csv`.

## 2. Startup Commands (Two PowerShell Terminals)
**Terminal 1 — Backend (Port `8000`):**
```powershell
cd <repo-root>
.\run_backend.ps1
# Equivalent: $env:PYTHONPATH="."; python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```
**Terminal 2 — Frontend (Port `5173`):**
```powershell
cd <repo-root>\frontend
npm run dev
```
- **App URL:** `http://localhost:5173` (Vite proxies `/api/*` → `http://127.0.0.1:8000/api/*`).
- **Health Check:** `GET http://127.0.0.1:8000/api/health` → `{"status":"ok", ...}`.

## 3. Common Troubleshooting & Safe Shutdown
- **Slow first Energy Forecast (~12.5s):** First call to `/api/energy/forecast` fits `energy.fit_all()` once and caches it in memory (`~55ms` thereafter).
- **Port conflict (`8000` or `5173`):** Stop existing `uvicorn`/`node` processes or pass `--port`.
- **Browser refresh / backend restart:** Simulation state (`_SIM`) lives in backend memory (resets on backend restart); `shared` scenario/optimization state lives in browser memory (resets on full page reload). Use in-app hash navigation (`#/route`) to preserve `shared` state.
- **Safe Shutdown:** Press `Ctrl+C` in both terminals.
