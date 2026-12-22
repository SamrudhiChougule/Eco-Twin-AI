"""Module 3: carbon emissions estimation (the ONLY place the formula lives).

    emissions_kgCO2 = energy_kWh * emissions_factor_kgCO2_per_kWh

Other modules must call `emissions_kg` rather than re-implement it.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .. import config

CONFIG_PATH: Path = config.ARTIFACTS / "carbon_config.json"
EQUATION = "emissions_kgCO2 = energy_kWh x emissions_factor_kgCO2_per_kWh"

# Scenario presets are ASSUMED round numbers, not published grid factors.
_PRESETS = {
    "scenario_low": 0.2, "scenario_medium": 0.5, "scenario_high": 0.8}
DEFAULT_ACTIVE = "dataset_implied"


def emissions_kg(energy_kwh, factor_kg_per_kwh):
    """Canonical calculation. Accepts scalars or numpy arrays."""
    e = np.asarray(energy_kwh, dtype=float)
    f = float(factor_kg_per_kwh)
    if not math.isfinite(f) or f < 0:
        raise ValueError("emissions factor must be a finite number >= 0")
    if not np.all(np.isfinite(e)) or np.any(e < 0):
        raise ValueError("energy must be finite and >= 0 kWh")
    out = e * f
    return float(out) if out.ndim == 0 else out


def _dataset_implied() -> dict:
    """Least-squares factor (through origin) from the steel dataset's own
    kWh and tCO2 columns. An empirical fit, not an authoritative factor."""
    from . import energy
    df = energy.load_steel()
    x = df["Usage_kWh"].to_numpy()
    y = df["CO2(tCO2)"].to_numpy() * 1000.0  # t -> kg
    f = float((x * y).sum() / (x * x).sum())
    ss_res = float(((y - f * x) ** 2).sum())
    ss_tot = float(((y - y.mean()) ** 2).sum())
    return {
        "id": "dataset_implied", "factor_kg_per_kwh": f,
        "type": "empirical fit (least squares through origin)",
        "source": "Fitted from Usage_kWh and CO2(tCO2) columns of the steel dataset",
        "geography": "not stated in dataset", "year": "2018 (data year)",
        "fit_r2": 1 - ss_res / ss_tot,
        "note": "CO2 column is rounded to 0.01 t, so the fit is approximate."}


def factors() -> dict:
    out = {"dataset_implied": _dataset_implied()}
    for k, v in _PRESETS.items():
        out[k] = {"id": k, "factor_kg_per_kwh": v, "type": "assumed scenario value",
                  "source": "illustrative round number, not a published grid factor",
                  "geography": "n/a", "year": "n/a"}
    cfg = _read()
    if cfg.get("custom_factor") is not None:
        out["custom"] = {"id": "custom", "factor_kg_per_kwh": cfg["custom_factor"],
                         "type": "user-configured", "source": cfg.get("custom_source", "user supplied"),
                         "geography": cfg.get("custom_geography", "user supplied"),
                         "year": cfg.get("custom_year", "user supplied")}
    return out


def _read() -> dict:
    try:
        return json.loads(CONFIG_PATH.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {"active": DEFAULT_ACTIVE, "custom_factor": None}


def get_config() -> dict:
    cfg = _read()
    allf = factors()
    active = cfg["active"] if cfg["active"] in allf else DEFAULT_ACTIVE
    return {"active_id": active, "active": allf[active], "available": allf,
            "equation": EQUATION, "kind": "Assumed/configured"}


def set_config(active: str, custom_factor: float | None = None,
               source: str | None = None, geography: str | None = None,
               year: str | None = None) -> dict:
    cfg = _read()
    if custom_factor is not None:
        if not math.isfinite(custom_factor) or custom_factor < 0:
            raise ValueError("custom factor must be finite and >= 0")
        cfg.update(custom_factor=float(custom_factor), custom_source=source or "user supplied",
                   custom_geography=geography or "user supplied", custom_year=year or "user supplied")
    if active not in {*_PRESETS, "dataset_implied", "custom"}:
        raise ValueError(f"unknown factor id '{active}'")
    if active == "custom" and cfg.get("custom_factor") is None:
        raise ValueError("custom factor not set")
    cfg["active"] = active
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg))
    return get_config()


def active_factor() -> float:
    return float(get_config()["active"]["factor_kg_per_kwh"])


def calculate(energy_kwh: float, factor_id: str | None = None) -> dict:
    cfg = get_config()
    meta = cfg["available"][factor_id] if factor_id else cfg["active"]
    kg = emissions_kg(energy_kwh, meta["factor_kg_per_kwh"])
    return {"energy_kwh": energy_kwh, "factor": meta, "emissions_kg": kg,
            "equation": EQUATION, "kind": "Calculated (estimate, not measured)"}


def series(timestamps: list[str], energy_kwh: list[float], factor_id: str | None = None) -> dict:
    if len(timestamps) != len(energy_kwh):
        raise ValueError("timestamps and energy must have the same length")
    meta = get_config()["available"][factor_id] if factor_id else get_config()["active"]
    em = emissions_kg(energy_kwh, meta["factor_kg_per_kwh"])
    return {"timestamps": timestamps, "energy_kwh": list(map(float, energy_kwh)),
            "emissions_kg": em.tolist(), "factor": meta,
            "total_energy_kwh": float(np.sum(energy_kwh)), "total_emissions_kg": float(em.sum()),
            "equation": EQUATION, "kind": "Calculated (estimate, not measured)"}


def compare(energy_kwh: float, factor_ids: list[str] | None = None) -> dict:
    allf = get_config()["available"]
    ids = factor_ids or list(allf)
    rows = [{"factor_id": i, "factor_kg_per_kwh": allf[i]["factor_kg_per_kwh"], "type": allf[i]["type"],
             "emissions_kg": emissions_kg(energy_kwh, allf[i]["factor_kg_per_kwh"])} for i in ids]
    return {"energy_kwh": energy_kwh, "scenarios": rows, "equation": EQUATION,
            "kind": "Calculated; factors are assumptions, compare only as what-if"}
