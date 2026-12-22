"""Module 2: industrial energy forecasting (Steel Industry dataset, 15-min).

Design decisions (all verifiable in tests):
* Target is Usage_kWh. Load_Type, CO2, reactive power and power-factor columns
  are NOT features: they are concurrent measurements or derived from the
  target and would not exist when forecasting ahead.
* The model is a DAY-AHEAD model: every lag is >= 96 steps (24 h). So a
  forecast for any of the next 96 steps uses only values already observed.
* Evaluation is chronological (70/15/15) and clearly labelled as held-out
  evaluation. `forecast()` is a real future forecast beyond the last
  observation, with no actuals.
* Prediction interval = empirical 10th/90th percentile of validation
  residuals (genuinely calculated), with test coverage reported.
"""
from __future__ import annotations

from functools import lru_cache

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score, mean_squared_error
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .. import config

TARGET = "Usage_kWh"
STEP = pd.Timedelta(minutes=15)
STEPS_PER_DAY = 96
FEATURES = ["hour_sin", "hour_cos", "dow", "is_weekend",
            "lag_96", "lag_192", "lag_672", "roll96_lag96"]
MIN_LAG = 96


def load_steel() -> pd.DataFrame:
    df = pd.read_csv(config.STEEL_CSV, encoding="utf-8-sig")
    df["date"] = pd.to_datetime(df["date"], format="%d/%m/%Y %H:%M")
    return df.sort_values("date").reset_index(drop=True)


def validate(df: pd.DataFrame | None = None) -> dict:
    df = load_steel() if df is None else df
    d = df["date"].diff().dropna()
    return {"rows": int(len(df)), "start": df["date"].iloc[0].isoformat(), "end": df["date"].iloc[-1].isoformat(),
            "sorted": bool(df["date"].is_monotonic_increasing),
            "duplicate_timestamps": int(df["date"].duplicated().sum()),
            "irregular_intervals": int((d != STEP).sum()),
            "interval": "15 min" if (d == STEP).all() else "irregular",
            "missing_values": int(df[[TARGET]].isna().sum().sum()),
            "negative_values": int((df[TARGET] < 0).sum()), "unit": "kWh per 15-minute interval",
            "kind": "Observed"}


def make_features(frame: pd.DataFrame) -> pd.DataFrame:
    """frame: columns date, Usage_kWh (NaN allowed for future rows)."""
    s = frame[TARGET]
    h = frame["date"].dt.hour + frame["date"].dt.minute / 60
    o = pd.DataFrame(index=frame.index)
    o["hour_sin"] = np.sin(2 * np.pi * h / 24)
    o["hour_cos"] = np.cos(2 * np.pi * h / 24)
    o["dow"] = frame["date"].dt.dayofweek
    o["is_weekend"] = (o["dow"] >= 5).astype(int)
    o["lag_96"] = s.shift(96)
    o["lag_192"] = s.shift(192)
    o["lag_672"] = s.shift(672)
    o["roll96_lag96"] = s.shift(96).rolling(96).mean()
    return o[FEATURES]


def _metrics(y, p):
    y, p = np.asarray(y), np.asarray(p)
    return {"mae_kwh": float(mean_absolute_error(y, p)),
            "rmse_kwh": float(np.sqrt(mean_squared_error(y, p))),
            "r2": float(r2_score(y, p)),
            "wape": float(np.abs(y - p).sum() / np.abs(y).sum())}


class _Naive:
    def __init__(self, col): self.col = col
    def fit(self, X, y): return self
    def predict(self, X): return X[self.col].to_numpy()


def _candidates():
    return {
        "naive_same_time_yesterday": lambda: _Naive("lag_96"),
        "naive_same_time_last_week": lambda: _Naive("lag_672"),
        "ridge": lambda: make_pipeline(StandardScaler(), Ridge(alpha=1.0)),
        "gradient_boosting": lambda: HistGradientBoostingRegressor(
            max_depth=6, learning_rate=0.05, max_iter=300, random_state=config.SEED),
    }


@lru_cache(maxsize=1)
def fit_all() -> dict:
    df = load_steel()
    X = make_features(df)
    ok = X.notna().all(axis=1)
    Xv, yv, dv = X[ok], df.loc[ok, TARGET], df.loc[ok, "date"]
    n = len(Xv)
    a, b = int(n * 0.70), int(n * 0.85)
    sl = {"train": slice(0, a), "validation": slice(a, b), "test": slice(b, n)}
    res, models = {}, {}
    for name, mk in _candidates().items():
        m = mk().fit(Xv.iloc[sl["train"]], yv.iloc[sl["train"]])
        models[name] = m
        res[name] = {k: _metrics(yv.iloc[sl[k]], m.predict(Xv.iloc[sl[k]])) for k in ("validation", "test")}
    best = min(res, key=lambda k: res[k]["validation"]["mae_kwh"])
    m = models[best]
    resid_val = yv.iloc[sl["validation"]].to_numpy() - m.predict(Xv.iloc[sl["validation"]])
    q_lo, q_hi = np.quantile(resid_val, [0.10, 0.90])
    pt = m.predict(Xv.iloc[sl["test"]])
    yt = yv.iloc[sl["test"]].to_numpy()
    coverage = float(np.mean((yt >= pt + q_lo) & (yt <= pt + q_hi)))
    return {"results": res, "best": best, "best_model": m, "q_lo": float(q_lo), "q_hi": float(q_hi),
            "test_coverage_80": coverage, "dates": dv.reset_index(drop=True), "X": Xv.reset_index(drop=True),
            "y": yv.reset_index(drop=True), "slices": sl, "df": df,
            "train_end": dv.iloc[a - 1], "val_end": dv.iloc[b - 1], "test_start": dv.iloc[b]}


@lru_cache(maxsize=1)
def _forecast_model():
    """Fit the selected day-ahead model once on all usable history."""
    f = fit_all()
    return _candidates()[f["best"]]().fit(f["X"], f["y"])


def metrics() -> dict:
    f = fit_all()
    sl = f["slices"]
    d = f["dates"]
    return {"selected_model": f["best"], "selection_rule": "lowest validation MAE (baselines included)",
            "models": f["results"],
            "splits": {k: {"start": d.iloc[s.start].isoformat(), "end": d.iloc[s.stop - 1].isoformat(),
                           "rows": s.stop - s.start} for k, s in sl.items()},
            "interval": {"nominal": 0.8, "method": "empirical 10th/90th percentile of validation residuals",
                         "lower_offset_kwh": f["q_lo"], "upper_offset_kwh": f["q_hi"],
                         "test_coverage": f["test_coverage_80"]},
            "horizon": "day-ahead (up to 96 steps = 24 h); features use lags >= 24 h only",
            "excluded_features": ["Load_Type", "CO2(tCO2)", "reactive power", "power factor", "NSM"],
            "kind": "Predicted (held-out evaluation, not future)"}


def evaluation_series(limit_days: int = 7) -> dict:
    """Held-out TEST predictions (past data the model never trained on)."""
    f = fit_all()
    sl = f["slices"]["test"]
    m = f["best_model"]
    X = f["X"].iloc[sl][: limit_days * STEPS_PER_DAY]
    p = m.predict(X)
    return {"label": "held-out evaluation (NOT a future forecast)", "model": f["best"], "unit": "kWh / 15 min",
            "timestamps": [t.isoformat() for t in f["dates"].iloc[sl][: limit_days * STEPS_PER_DAY]],
            "actual": f["y"].iloc[sl][: limit_days * STEPS_PER_DAY].tolist(),
            "predicted": p.tolist(), "lower": (p + f["q_lo"]).tolist(), "upper": (p + f["q_hi"]).tolist(),
            "kind": "Predicted vs Observed"}


def forecast(horizon_steps: int = 96) -> dict:
    """Real future forecast: timestamps after the last observation."""
    if not 1 <= horizon_steps <= 96:
        raise ValueError("horizon_steps must be between 1 and 96 (day-ahead model)")
    f = fit_all()
    df = f["df"]
    last = df["date"].iloc[-1]
    fut = pd.DataFrame({"date": [last + STEP * (i + 1) for i in range(horizon_steps)], TARGET: np.nan})
    ext = pd.concat([df[["date", TARGET]], fut], ignore_index=True)
    X = make_features(ext).iloc[-horizon_steps:]
    if X.isna().any().any():
        raise RuntimeError("forecast features contain NaN: lag leak/availability bug")
    m = _forecast_model()
    p = np.maximum(m.predict(X), 0)
    return {"label": "future forecast (no actual values exist yet)", "model": f["best"], "unit": "kWh / 15 min",
            "origin": last.isoformat(), "horizon_steps": horizon_steps,
            "timestamps": [t.isoformat() for t in fut["date"]], "predicted": p.tolist(),
            "lower": np.maximum(p + f["q_lo"], 0).tolist(), "upper": (p + f["q_hi"]).tolist(),
            "interval_note": "80% empirical interval from validation residuals",
            "total_energy_kwh": float(p.sum()), "kind": "Predicted (future forecast)"}


def hourly_forecast(horizon_hours: int = 24) -> dict:
    """Aggregate 15-min day-ahead predictions into hourly kWh (== mean kW over 1h)."""
    if not 1 <= horizon_hours <= 24:
        raise ValueError("horizon_hours must be between 1 and 24 (day-ahead model)")
    fc = forecast(horizon_hours * 4)
    p = np.asarray(fc["predicted"], dtype=float).reshape(horizon_hours, 4)
    lo = np.asarray(fc["lower"], dtype=float).reshape(horizon_hours, 4)
    hi = np.asarray(fc["upper"], dtype=float).reshape(horizon_hours, 4)
    return {
        "label": fc["label"],
        "model": fc["model"],
        "origin": fc["origin"],
        "horizon_hours": horizon_hours,
        "unit": "kWh per hour (equivalent to mean kW over 1h)",
        "aggregation": "sum of four 15-min intervals per hour",
        "timestamps": fc["timestamps"][::4],
        "hourly_kwh": p.sum(axis=1).tolist(),
        "lower_kwh": lo.sum(axis=1).tolist(),
        "upper_kwh": hi.sum(axis=1).tolist(),
        "total_energy_kwh": fc["total_energy_kwh"],
        "provenance": "Historical Steel Industry benchmark (2018) day-ahead forecast; reference background load only (separate factory from AI4I).",
        "uncertainty_note": "Hourly lower/upper values sum four pointwise 15-min bounds and are not a calibrated joint hourly interval.",
        "kind": fc["kind"],
    }


def history(resample: str = "D", start: str | None = None, end: str | None = None) -> dict:
    if resample not in ("15min", "H", "D"):
        raise ValueError("resample must be 15min, H or D")
    df = load_steel().set_index("date")[TARGET]
    if start:
        df = df[pd.Timestamp(start):]
    if end:
        df = df[:pd.Timestamp(end)]
    if len(df) == 0:
        raise ValueError("no data in requested range")
    s = df if resample == "15min" else df.resample(resample).sum()
    return {"unit": "kWh per interval (sum)", "resample": resample,
            "timestamps": [t.isoformat() for t in s.index], "values": s.round(3).tolist(), "kind": "Observed"}


def heatmap() -> dict:
    df = load_steel()
    df["hour"], df["dow"] = df["date"].dt.hour, df["date"].dt.dayofweek
    g = df.pivot_table(index="dow", columns="hour", values=TARGET, aggfunc="mean")
    return {"unit": "mean kWh per 15 min", "rows": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
            "cols": list(range(24)), "values": g.round(3).values.tolist(), "kind": "Observed (aggregated)",
            "note": "Energy intensity (kWh per unit produced) is not shown: the dataset has no production volume."}


def summary() -> dict:
    df = load_steel()
    return {"total_kwh": float(df[TARGET].sum()), "mean_kwh_15min": float(df[TARGET].mean()),
            "peak_kwh_15min": float(df[TARGET].max()), "kind": "Observed"}
