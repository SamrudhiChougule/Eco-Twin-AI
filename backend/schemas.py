"""Pydantic request models (response shapes are documented in docs/API.md)."""
from typing import Optional

from pydantic import BaseModel, Field


class PredictIn(BaseModel):
    type: str = Field(..., pattern="^[LMH]$")
    air_temperature_k: float
    process_temperature_k: float
    rotational_speed_rpm: float
    torque_nm: float
    tool_wear_min: float


class CarbonConfigIn(BaseModel):
    active: str
    custom_factor: Optional[float] = None
    source: Optional[str] = None
    geography: Optional[str] = None
    year: Optional[str] = None


class CarbonCalcIn(BaseModel):
    energy_kwh: float
    factor_id: Optional[str] = None


class CarbonSeriesIn(BaseModel):
    timestamps: list[str]
    energy_kwh: list[float]
    factor_id: Optional[str] = None


class CarbonCompareIn(BaseModel):
    energy_kwh: float
    factor_ids: Optional[list[str]] = None


class JobIn(BaseModel):
    id: str
    duration_h: int
    power_kw: float
    deadline_h: int
    priority: int = 1
    risk: float = 0.0
    origin: Optional[str] = None


class MachineIn(BaseModel):
    id: str | int
    status: str = "IDLE"
    available_from_h: int = 0
    blocked_intervals: list[list[int]] = []
    risk_score: Optional[float] = None
    risk_provenance: Optional[str] = None
    active_job: Optional[str] = None
    wear_min: Optional[float] = None
    machine_type: Optional[str] = None


class ScenarioIn(BaseModel):
    n_machines: Optional[int] = None
    machines: Optional[list[MachineIn]] = None
    start_hour: Optional[int] = None
    jobs: list[JobIn]
    seed: Optional[int] = None
    base_price: Optional[float] = None
    factor_kg_per_kwh: Optional[float] = None
    factor_meta: Optional[dict] = None
    price_profile: Optional[list[float]] = None
    carbon_profile: Optional[list[float]] = None
    background_load_kw: Optional[list[float]] = None
    background_load_source: Optional[str] = None
    demand_limit_kw: Optional[float] = None
    peak_penalty_weight: Optional[float] = None
    source: Optional[str] = None
    twin_step: Optional[int] = None
    twin_session_id: Optional[str] = None
    twin_revision: Optional[int] = None
    labels: Optional[dict] = None


class GenerateIn(BaseModel):
    seed: int = 42
    n_jobs: int = 12
    n_machines: int = 2
    risk_source: str = "m1_benchmark"
    source: str = "benchmark"
    use_forecast: bool = False
    demand_limit_kw: Optional[float] = None
    peak_penalty_weight: float = 0.0


class ScheduleCompareIn(BaseModel):
    scenario: ScenarioIn
    weights: Optional[dict[str, float]] = None


class OptimizeIn(BaseModel):
    scenario: ScenarioIn
    weights: dict[str, float] = {"makespan": 1, "cost": 1, "emissions": 1, "risk": 1}
    normalization: str = "minmax"
    max_tardiness_h: Optional[float] = None
    max_peak_kw: Optional[float] = None


class TwinConfigIn(BaseModel):
    seed: Optional[int] = None
    n_machines: Optional[int] = None
    n_servers: Optional[int] = None
    cloud_policy: Optional[str] = None
    cloud_workload_mode: Optional[str] = None
    maintenance_policy: Optional[str] = None
    job_rate: Optional[float] = None
    workload_rate: Optional[float] = None
    hazard_scale: Optional[float] = None
    wear_per_step: Optional[float] = None
    start_hour: Optional[int] = None


class AssignmentIn(BaseModel):
    job_id: str
    machine: int
    machine_id: Optional[str] = None
    start: int
    end: Optional[int] = None
    duration_h: Optional[int] = None
    power_kw: Optional[float] = None
    energy_kwh: Optional[float] = None
    deadline_h: Optional[int] = None
    origin: Optional[str] = None


class DispatchScheduleIn(BaseModel):
    scenario: ScenarioIn
    assignments: list[AssignmentIn]
    policy: Optional[str] = None
    candidate_id: Optional[str] = None
    planned_metrics: Optional[dict] = None
    allow_random_arrivals: bool = False


class CloudPolicyIn(BaseModel):
    cloud_policy: str
    cloud_workload_mode: Optional[str] = None


class StepsIn(BaseModel):
    steps: int = 1


class WhatIfIn(BaseModel):
    config: TwinConfigIn = TwinConfigIn()
    steps: int = 200


class SweepIn(WhatIfIn):
    param: str
    values: list[float]
