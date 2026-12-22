"""Train Module 1, evaluate Module 2 and save reports.  python train.py"""
import json

from backend import config
from backend.services import energy, maintenance

config.ARTIFACTS.mkdir(parents=True, exist_ok=True)
b = maintenance.train()
em, mm = energy.metrics(), maintenance.metrics()
(config.ARTIFACTS / "training_report.json").write_text(json.dumps(
    {"maintenance": {k: mm[k] for k in ("selected_model", "comparison", "importance", "split_sizes")},
     "energy": em}, indent=2, default=str))
print("Module 1 selected:", b["model_name"])
for n, r in mm["comparison"].items():
    t = r["test"]
    print(f"  {n:22s} test PR-AUC={t['pr_auc']:.3f} ROC-AUC={t['roc_auc']:.3f} P={t['precision']:.2f} R={t['recall']:.2f} F1={t['f1']:.2f}")
print("Module 2 selected:", em["selected_model"])
for n, r in em["models"].items():
    t = r["test"]
    print(f"  {n:28s} test MAE={t['mae_kwh']:.2f} kWh RMSE={t['rmse_kwh']:.2f} R2={t['r2']:.3f}")
print("interval coverage on test:", round(em["interval"]["test_coverage"], 3))
