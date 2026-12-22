"""Module 1: predictive maintenance on the AI4I 2020 SYNTHETIC benchmark.

Leakage control: TWF/HDF/PWF/OSF/RNF are the components of the target
(Machine failure = any of them) and are never used as features.
UDI / Product ID are identifiers and are also excluded.
Split: stratified 60/20/20 train/validation/test. Models and the decision
threshold are chosen on validation only; test is touched once for reporting.
"""
from __future__ import annotations

import time
from functools import lru_cache

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, confusion_matrix,
                             f1_score, precision_score, recall_score, roc_auc_score)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .. import config

TARGET = "Machine failure"
LEAKY = ["TWF", "HDF", "PWF", "OSF", "RNF"]
IDS = ["UDI", "Product ID"]
RAW = ["Type", "Air temperature [K]", "Process temperature [K]",
       "Rotational speed [rpm]", "Torque [Nm]", "Tool wear [min]"]
FEATURES = ["type_code", "air_k", "proc_k", "rpm", "torque", "wear",
            "temp_diff", "power_w", "wear_torque"]
TYPE_MAP = {"L": 0, "M": 1, "H": 2}
BOUNDS = {"Air temperature [K]": (250, 350), "Process temperature [K]": (250, 400),
          "Rotational speed [rpm]": (1, 10000), "Torque [Nm]": (0, 500),
          "Tool wear [min]": (0, 1000)}
ARTIFACT = config.ARTIFACTS / "maintenance_bundle.joblib"


def load_ai4i() -> pd.DataFrame:
    df = pd.read_csv(config.AI4I_CSV, encoding="utf-8-sig")
    missing = [c for c in RAW + [TARGET] + LEAKY if c not in df.columns]
    if missing:
        raise ValueError(f"AI4I file missing columns: {missing}")
    if df[RAW + [TARGET]].isna().any().any():
        raise ValueError("AI4I contains missing values")
    if not set(df[TARGET].unique()) <= {0, 1}:
        raise ValueError("target must be binary")
    if df["UDI"].duplicated().any():
        raise ValueError("duplicate UDI rows")
    return df


def engineer(df: pd.DataFrame) -> pd.DataFrame:
    """Single feature-engineering function used for training AND inference."""
    o = pd.DataFrame(index=df.index)
    o["type_code"] = df["Type"].map(TYPE_MAP)
    o["air_k"] = df["Air temperature [K]"].astype(float)
    o["proc_k"] = df["Process temperature [K]"].astype(float)
    o["rpm"] = df["Rotational speed [rpm]"].astype(float)
    o["torque"] = df["Torque [Nm]"].astype(float)
    o["wear"] = df["Tool wear [min]"].astype(float)
    o["temp_diff"] = o["proc_k"] - o["air_k"]
    o["power_w"] = o["torque"] * o["rpm"] * 2 * np.pi / 60
    o["wear_torque"] = o["wear"] * o["torque"]
    return o[FEATURES]


def validate_record(rec: dict) -> dict:
    if rec.get("Type") not in TYPE_MAP:
        raise ValueError("Type must be one of L, M, H")
    for k, (lo, hi) in BOUNDS.items():
        v = rec.get(k)
        if v is None or not np.isfinite(v):
            raise ValueError(f"{k} is required and must be finite")
        if not lo <= v <= hi:
            raise ValueError(f"{k}={v} outside plausible range [{lo}, {hi}]")
    return {k: rec[k] for k in RAW}


def _models(seed):
    return {
        "logistic_regression": make_pipeline(StandardScaler(), LogisticRegression(
            class_weight="balanced", max_iter=2000, random_state=seed)),
        "random_forest": RandomForestClassifier(
            n_estimators=200, min_samples_leaf=2, class_weight="balanced",
            n_jobs=1, random_state=seed),
        "gradient_boosting": HistGradientBoostingClassifier(
            max_depth=4, learning_rate=0.05, max_iter=250, random_state=seed),
    }


def _metrics(y, p, thr):
    pred = (p >= thr).astype(int)
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    return {"precision": float(precision_score(y, pred, zero_division=0)),
            "recall": float(recall_score(y, pred, zero_division=0)),
            "f1": float(f1_score(y, pred, zero_division=0)),
            "roc_auc": float(roc_auc_score(y, p)),
            "pr_auc": float(average_precision_score(y, p)),
            "confusion_matrix": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
            "threshold": float(thr), "n": int(len(y)), "positives": int(np.sum(y))}


def _best_threshold(y, p):
    grid = np.linspace(0.02, 0.98, 97)
    f1s = [f1_score(y, (p >= t).astype(int), zero_division=0) for t in grid]
    return float(grid[int(np.argmax(f1s))])


def split(df: pd.DataFrame, seed: int = config.SEED):
    tr_val, te = train_test_split(df.index, test_size=0.2, stratify=df[TARGET], random_state=seed)
    tr, va = train_test_split(tr_val, test_size=0.25, stratify=df.loc[tr_val, TARGET], random_state=seed)
    return np.array(tr), np.array(va), np.array(te)


def train(seed: int = config.SEED, save: bool = True) -> dict:
    t0 = time.time()
    df = load_ai4i()
    tr, va, te = split(df, seed)
    X, y = engineer(df), df[TARGET]
    results, fitted = {}, {}
    for name, m in _models(seed).items():
        m.fit(X.loc[tr], y.loc[tr])
        pv = m.predict_proba(X.loc[va])[:, 1]
        thr = _best_threshold(y.loc[va], pv)
        pt = m.predict_proba(X.loc[te])[:, 1]
        results[name] = {"validation": _metrics(y.loc[va], pv, thr),
                         "test": _metrics(y.loc[te], pt, thr)}
        fitted[name] = m
    best = max(results, key=lambda n: results[n]["validation"]["pr_auc"])
    model = fitted[best]
    pi = permutation_importance(model, X.loc[te], y.loc[te], scoring="average_precision",
                                n_repeats=5, random_state=seed, n_jobs=1)
    importance = sorted(
        [{"feature": f, "importance": float(m), "std": float(s)}
         for f, m, s in zip(FEATURES, pi.importances_mean, pi.importances_std)],
        key=lambda d: -d["importance"])
    ref = {"Type": "M"}
    for k in BOUNDS:
        ref[k] = float(df.loc[tr, k].median())
    bundle = {
        "model": model, "model_name": best, "threshold": results[best]["validation"]["threshold"],
        "comparison": results, "selection_rule": "highest validation PR-AUC",
        "importance": importance, "reference_record": ref,
        "split_sizes": {"train": len(tr), "validation": len(va), "test": len(te)},
        "positive_rate": float(y.mean()), "seed": seed, "train_seconds": round(time.time() - t0, 2),
        "excluded_columns": LEAKY + IDS,
        "dataset_note": "AI4I 2020 is a SYNTHETIC benchmark; metrics do not prove real-world performance.",
    }
    if save:
        ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
        joblib.dump(bundle, ARTIFACT)
        get_bundle.cache_clear()
    return bundle


@lru_cache(maxsize=1)
def get_bundle() -> dict:
    if ARTIFACT.exists():
        return joblib.load(ARTIFACT)
    return train()


def status() -> dict:
    exists = ARTIFACT.exists()
    b = get_bundle()
    return {"trained": True, "artifact_existed": exists, "model": b["model_name"],
            "threshold": b["threshold"], "split_sizes": b["split_sizes"],
            "selection_rule": b["selection_rule"], "excluded_columns": b["excluded_columns"],
            "dataset_note": b["dataset_note"], "seed": b["seed"]}


def metrics() -> dict:
    b = get_bundle()
    return {"selected_model": b["model_name"], "comparison": b["comparison"],
            "importance": b["importance"], "importance_method": "permutation importance (average precision) on the test split",
            "positive_rate": b["positive_rate"], "split_sizes": b["split_sizes"],
            "kind": "Predicted (held-out benchmark evaluation)", "dataset_note": b["dataset_note"]}


def risk_class(p: float, thr: float) -> str:
    return "HIGH" if p >= thr else "MEDIUM" if p >= thr * 0.5 else "LOW"


def predict_proba_rows(rows: pd.DataFrame) -> np.ndarray:
    return get_bundle()["model"].predict_proba(engineer(rows))[:, 1]


def predict(record: dict) -> dict:
    rec = validate_record(record)
    b = get_bundle()
    df = pd.DataFrame([rec])
    p = float(predict_proba_rows(df)[0])
    # occlusion explanation: swap one input for the training-median value
    contribs = []
    for k in RAW:
        alt = dict(rec)
        alt[k] = b["reference_record"][k]
        p_alt = float(predict_proba_rows(pd.DataFrame([alt]))[0])
        contribs.append({"feature": k, "value": rec[k], "reference": b["reference_record"][k],
                         "effect_on_probability": p - p_alt})
    contribs.sort(key=lambda d: -abs(d["effect_on_probability"]))
    return {"probability": p, "risk_class": risk_class(p, b["threshold"]),
            "predicted_failure": p >= b["threshold"], "threshold": b["threshold"],
            "model": b["model_name"], "explanation": contribs,
            "explanation_method": "occlusion: probability change when this input is replaced by the training median (not SHAP; interactions are not separated)",
            "kind": "Predicted (single record); benchmark model, not a real-world guarantee"}
