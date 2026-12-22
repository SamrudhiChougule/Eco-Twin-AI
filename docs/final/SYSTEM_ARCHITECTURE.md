# Eco-Twin AI — System Architecture

## High-Level Architecture
```mermaid
flowchart LR
  UI["React + Vite Frontend (9 Pages, :5173)"] -->|"/api proxy"| API["FastAPI Router (36 Routes, :8000)"]
  API --> M1["M1: Predictive Maintenance (AI4I 2020)"]
  API --> M2["M2: Energy Forecasting (Steel 2018)"]
  API --> M3["M3: Carbon Accounting"]
  API --> M4["M4: Production Scheduling"]
  API --> M5["M5: Joint Optimization"]
  API --> M6["M6: Digital Twin & Cloud Simulation"]
  M1 -->|"Machine & Job Risk"| M4
  M2 -->|"24h Background kW"| M4
  M2 -->|"15-min kWh + 80% PI"| M3
  M3 -->|"Carbon Factor Snapshot"| M4
  M4 -->|"39 Candidate Schedules"| M5
  M5 -->|"Dispatch Schedule"| M6
  M6 -->|"Machine Availability & Queue"| M4
  M6 -->|"Telemetry, Job & Alert Workloads"| Cloud["Simulated Cloud Servers (R0, R1, R2)"]
  Cloud -->|"Server Power × Regional Intensity"| M3
```

## Shared Frontend State & In-Memory Simulation
- **Backend State:** `twin._SIM` holds the active simulation in Python process memory (`session_id`, `factory_revision`, `step_no`, `machines`, `dispatched_schedule`, `servers`, `wl_queue`, `events`). Restarting Uvicorn resets `_SIM`.
- **Frontend State (`hooks.js`):** `shared` retains `scenario`, `scenarioForm`, `schedulingCompare`, `selectedPolicy`, `optimizationResult`, `optimizationSettings`, `selectedMachineId`, `forecastHorizon`, and `twinHistory` across SPA hash navigation (`#/route`). Full browser refresh resets `shared`.
