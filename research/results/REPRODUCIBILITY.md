# Reproducibility & Environment Record

- **OS:** `Windows-10-10.0.26200-SP0` (Windows 11 Home 64-bit)
- **Processor:** `AMD Ryzen 3 3250U with Radeon Graphics` (`2` cores / `4` logical)
- **Python:** `3.10.9`
- **Key Dependencies:** `scikit-learn 1.7.2`, `pandas 2.3.3`, `numpy 2.2.6`, `fastapi 0.141.1`, `matplotlib 3.10.6`
- **Predefined Seed Sets:** `[7, 21, 42, 84, 123]` (5-seed comparisons), `[7, 42, 123]` (3-seed parameter sweeps)
- **Artifact & Dataset Preservation:** `backend/artifacts/maintenance_bundle.joblib`, `backend/artifacts/training_report.json`, `data/ai4i2020.csv`, and `data/Steel_industry_data.csv` were read-only and unmodified.

## Re-running Experiments
All results in `research/results/` can be regenerated deterministically from `eco-twin-ai/`:
```bash
python research/run_experiments.py --only all
```
All saved files use UTF-8 JSON/CSV and 200 DPI PNG figures under `research/results/figures/`.
