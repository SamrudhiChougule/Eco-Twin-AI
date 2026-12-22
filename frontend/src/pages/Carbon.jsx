import React, { useMemo, useState } from "react";
import { get, post, put } from "../api.js";
import { shared, useAction, useApi } from "../hooks.js";
import { fmt, pct, shortTime } from "../format.js";
import {
  Busy, Button, Card, ChartContainer, CollapsibleSection, DataState, EmptyState, ErrorNote, ErrorState,
  KpiCard, NumInput, Page, RecommendationCard, SectionHeader, Select, SkeletonGrid, StatusBadge, Table, Tabs,
} from "../components/ui.jsx";
import { BarChart, LineChart } from "../components/charts.jsx";
import { scenarioPayload } from "./Scheduling.jsx";

const FACTOR_NOTES = {
  dataset_implied: "Empirical least-squares fit through the origin from 2018 Steel Industry Usage_kWh and rounded CO2(tCO2) columns.",
  scenario_low: "Illustrative low-carbon assumption (0.2 kg CO₂/kWh) — NOT a verified regional grid emission factor.",
  scenario_medium: "Illustrative medium-carbon assumption (0.5 kg CO₂/kWh) — NOT a verified regional grid emission factor.",
  scenario_high: "Illustrative high-carbon assumption (0.8 kg CO₂/kWh) — NOT a verified regional grid emission factor.",
  custom: "User-configured emission factor — NOT independently verified unless backed by a published grid authority.",
};

function buildCarbonRecommendations(cfgData, fcData, twinData) {
  const recs = [];
  if (cfgData?.active_id?.startsWith("scenario_")) {
    recs.push({
      priority: "info",
      condition: `Active emission factor uses illustrative preset (${cfgData.active_id})`,
      action: "Configure a custom emission factor with source, geography, and year if reporting",
      reason: "Scenario presets are round-number assumptions, not verified regional grid intensity factors.",
      href: "#/scheduling",
      actionLabel: "Plan Production",
    });
  } else if (cfgData?.active_id === "custom") {
    recs.push({
      priority: "info",
      condition: `Custom emission factor active (${fmt(cfgData.active?.factor_kg_per_kwh, 4)} kg CO₂/kWh)`,
      action: "Verify source, geography, and year metadata before exporting estimates",
      reason: `Current metadata: ${cfgData.active?.source || "unspecified"} · ${cfgData.active?.geography || "unspecified"} · ${cfgData.active?.year || "unspecified"}.`,
      href: "#/scheduling",
      actionLabel: "Compare Carbon-Aware Schedules",
    });
  }

  if (fcData && Number.isFinite(fcData.total_upper_emissions_kg) && Number.isFinite(fcData.total_lower_emissions_kg)) {
    const span = fcData.total_upper_emissions_kg - fcData.total_lower_emissions_kg;
    if (span > 0) {
      recs.push({
        priority: "info",
        condition: `Conditional forecast emissions span ${fmt(fcData.total_lower_emissions_kg, 0)}–${fmt(fcData.total_upper_emissions_kg, 0)} kg CO₂`,
        action: "Account for energy forecast uncertainty alongside carbon-aware scheduling",
        reason: "Uncertainty propagates Module 2's 80% validation-residual bounds conditional on the active emission factor.",
        href: "#/optimization",
        actionLabel: "Optimize Production",
      });
    }
  }

  if (twinData) {
    const sch = twinData.schedule;
    if (sch?.active && ((sch.actual?.delayed_jobs ?? 0) > 0 || (sch.actual?.interrupted_jobs ?? 0) > 0)) {
      recs.push({
        priority: "medium",
        condition: `Dispatched schedule has ${sch.actual.interrupted_jobs} interrupted / ${sch.actual.delayed_jobs} delayed jobs`,
        action: "Review simulated schedule deviations that may shift runtime into higher-carbon hours",
        reason: `Actual dispatched CO₂ is ${fmt(sch.actual.dispatched_emissions_kg, 1)} kg across ${sch.actual.elapsed_steps} elapsed step(s).`,
        href: "#/twin",
        actionLabel: "Review Simulated Outcomes",
      });
    }
    if (twinData.cloud?.workload_mode !== "poisson" || twinData.cloud?.policy === "FIRST_FIT") {
      recs.push({
        priority: "info",
        condition: `Cloud running ${twinData.cloud?.policy} policy (${twinData.cloud?.workload_mode} workloads)`,
        action: "Compare CARBON_AWARE or CONSOLIDATE cloud policies non-destructively",
        reason: "Cloud placement policies trade regional carbon intensity against server consolidation without resetting factory progress.",
        href: "#/cloud",
        actionLabel: "Open Cloud Resources",
      });
    }
  }

  if (shared.scenario) {
    recs.push({
      priority: "info",
      condition: `Active scheduling scenario uses ${fmt(shared.scenario.factor_kg_per_kwh, 4)} kg CO₂/kWh`,
      action: "Compare FIFO vs. CARBON_AWARE production schedules under the assumed 24h carbon profile",
      reason: "Scheduling shifts flexible jobs to cleaner midday multipliers without modifying total job kWh.",
      href: "#/scheduling",
      actionLabel: "Compare Carbon-Aware Schedules",
    });
  }

  return recs;
}

export default function Carbon() {
  const [tab, setTab] = useState("Sustainability Dashboard");
  const [horizon, setHorizon] = useState(String(shared.forecastHorizon || 96));
  const [custom, setCustom] = useState({ factor: 0.4, source: "", geography: "", year: "" });
  const [cmpEnergy, setCmpEnergy] = useState(1000);
  const [calcEnergy, setCalcEnergy] = useState(100);
  const [refNotice, setRefNotice] = useState(null);

  const horizonSteps = Number(horizon);
  const horizonHours = Math.max(1, Math.round(horizonSteps / 4));

  const cfg = useApi((s) => get("/carbon/config", s));
  const twin = useApi((s) => get("/twin/state", s));
  const fc = useApi(
    (s) => get(`/carbon/forecast?horizon_steps=${horizonSteps}`, s),
    [horizonSteps, cfg.data?.active_id, cfg.data?.active?.factor_kg_per_kwh],
  );

  const setCfg = useAction(async (body) => {
    const r = await put("/carbon/config", body);
    cfg.reload();
    return r;
  });
  const cmp = useAction((e) => post("/carbon/compare", { energy_kwh: e }));
  const calc = useAction((e) => post("/carbon/calculate", { energy_kwh: e }));
  const refreshScenario = useAction(async () => {
    const payload = scenarioPayload(shared.scenario);
    if (!payload) throw new Error("No scheduling scenario loaded.");
    const updated = await post("/scheduling/refresh-carbon", payload);
    shared.scenario = updated;
    setRefNotice(`Refreshed scenario factor to ${fmt(updated.factor_kg_per_kwh, 4)} kg CO₂/kWh.`);
    return updated;
  });

  const onHorizonChange = (v) => {
    setHorizon(v);
    shared.forecastHorizon = Number(v);
  };

  const twinData = twin.data;
  const twinNotStarted = Boolean(twinData && twinData.step === 0 && !twinData.schedule?.active && (twinData.metrics?.total_energy_kwh ?? 0) === 0);
  const sch = twinData?.schedule;
  const fcData = fc.data;
  const cfgData = cfg.data;

  const fcPeak = useMemo(() => {
    if (!fcData?.emissions_kg?.length) return null;
    const vals = fcData.emissions_kg;
    const idx = vals.indexOf(Math.max(...vals));
    return { idx, ts: shortTime(fcData.timestamps[idx]), val: vals[idx] };
  }, [fcData]);

  const cmpRows = useMemo(() => {
    if (!cmp.data?.scenarios?.length || !cfgData) return [];
    const refRow = cmp.data.scenarios.find((s) => s.factor_id === cfgData.active_id) || cmp.data.scenarios[0];
    const refEm = refRow?.emissions_kg || 0;
    return cmp.data.scenarios.map((s) => {
      const diff = s.emissions_kg - refEm;
      const diffPct = refEm > 0 ? (diff / refEm) * 100 : null;
      return { ...s, energy_kwh: cmp.data.energy_kwh, diff, diffPct, isRef: s.factor_id === refRow.factor_id };
    });
  }, [cmp.data, cfgData]);

  const recommendations = buildCarbonRecommendations(cfgData, fcData, twinData);

  return (
    <Page
      title="Carbon Emissions — Sustainability Management"
      sub="Calculated CO₂ estimates from simulated operations and historical benchmark forecasts. Emissions = Energy (kWh) × Emission Factor (kg CO₂/kWh)."
      actions={
        <div className="row" style={{ gap: 8 }}>
          <a className="btn secondary sm" href="#/energy">← Energy Forecasting</a>
          <a className="btn sm" href="#/scheduling">Compare Carbon-Aware Schedules →</a>
        </div>
      }
    >
      <Tabs tabs={["Sustainability Dashboard", "Methodology & Provenance"]} value={tab} onChange={setTab} />

      {tab === "Sustainability Dashboard" && (
        <>
          {/* 1. Sustainability Overview */}
          <SectionHeader
            title="Sustainability Overview"
            sub="Simulated operational emissions are kept strictly separate from historical 2018 benchmark forecast emissions. Dispatched-job CO₂ is a subset of factory CO₂ (not added twice)."
          />
          {(twin.loading && !twinData) && (cfg.loading && !cfgData) ? (
            <SkeletonGrid count={4} />
          ) : (
            <div className="grid g4">
              <KpiCard
                label="Sim. Factory Emissions"
                tag="Simulated"
                value={!twinData ? "Unavailable" : twinNotStarted ? "Not started" : `${fmt(twinData.metrics.factory_emissions_kg, 1)} kg CO₂`}
                unavailable={!twinData || twinNotStarted}
                sub={twinData && !twinNotStarted ? `Includes standby + jobs (${fmt(twinData.metrics.factory_energy_kwh, 0)} kWh)` : "Run Digital Twin steps"}
              />
              <KpiCard
                label="Sim. Cloud Emissions"
                tag="Simulated"
                value={!twinData ? "Unavailable" : twinNotStarted ? "Not started" : `${fmt(twinData.metrics.cloud_emissions_kg, 1)} kg CO₂`}
                unavailable={!twinData || twinNotStarted}
                sub={twinData ? `Policy ${twinData.cloud?.policy} · ${twinData.cloud?.workload_mode}` : "Regional multipliers"}
              />
              <KpiCard
                label="Dispatched Job CO₂"
                tag="Calculated"
                value={!twinData ? "Unavailable" : !sch?.active ? "No active schedule" : `${fmt(sch.actual.dispatched_emissions_kg, 1)} kg CO₂`}
                unavailable={!twinData || !sch?.active}
                sub={sch?.active ? `Subset of factory CO₂ (${sch.candidate_id})` : "Dispatch schedule in Optimization"}
              />
              <KpiCard
                label="Forecast Emissions (2018 Ref)"
                tag="Predicted"
                value={!fcData ? "Unavailable" : `${fmt(fcData.total_emissions_kg, 0)} kg CO₂`}
                unavailable={!fcData}
                sub={fcData ? `${horizonHours} h horizon · ${fmt(fcData.total_energy_kwh, 0)} kWh × ${fmt(fcData.factor.factor_kg_per_kwh, 4)}` : "Loading forecast"}
              />
            </div>
          )}

          {/* 2. Carbon Emissions Forecast */}
          <SectionHeader
            title="Carbon Emissions Forecast (Historical Benchmark Reference)"
            sub="Constant active emission factor scales Module 2's energy forecast proportionally; scheduling separately applies an assumed 24h time-varying carbon profile."
            right={
              <Select
                label="Horizon"
                value={horizon}
                onChange={onHorizonChange}
                options={[{ value: "24", label: "6 hours" }, { value: "48", label: "12 hours" }, { value: "96", label: "24 hours" }]}
              />
            }
          />
          <DataState state={fc}>
            {(f) => (
              <ChartContainer
                title={`Estimated Emissions (${horizonHours} h, Origin ${shortTime(f.timestamps[0])} → ${shortTime(f.timestamps[f.timestamps.length - 1])})`}
                tag="Calculated"
                subtitle={f.uncertainty_note}
              >
                <div className="grid g4" style={{ marginBottom: 12 }}>
                  <KpiCard label="Total Est. Emissions" value={`${fmt(f.total_emissions_kg, 1)} kg CO₂`} sub={`Conditional range: ${fmt(f.total_lower_emissions_kg, 0)}–${fmt(f.total_upper_emissions_kg, 0)} kg`} />
                  <KpiCard label="Active Factor" value={`${fmt(f.factor.factor_kg_per_kwh, 4)} kg/kWh`} sub={`${f.factor.id} (${f.factor.type})`} />
                  <KpiCard label="Highest-Emission Step" value={fcPeak ? `${fmt(fcPeak.val, 2)} kg` : "—"} sub={fcPeak ? `15-min interval at ${fcPeak.ts}` : undefined} tone="warn" />
                  <KpiCard label="Forecast Energy" value={`${fmt(f.total_energy_kwh, 1)} kWh`} sub="From Module 2 day-ahead model" />
                </div>
                <LineChart
                  x={f.timestamps}
                  series={[{ name: "Estimated kg CO₂ / 15 min", values: f.emissions_kg, color: "#0d9488" }]}
                  band={{ name: "Conditional 80% bounds", lower: f.lower_emissions_kg, upper: f.upper_emissions_kg }}
                  markers={fcPeak ? [{ index: fcPeak.idx, label: "Peak", color: "#b91c1c" }] : undefined}
                  yLabel="kg CO₂ / 15 min"
                  height={260}
                />
              </ChartContainer>
            )}
          </DataState>

          {/* 3. Carbon Intensity Configuration */}
          <SectionHeader
            title="Carbon Intensity Configuration"
            sub="Select empirical fit, illustrative round-number presets, or a custom factor. Existing scheduling scenarios retain their snapshot until refreshed."
          />
          <DataState state={cfg}>
            {(c) => (
              <div className="grid g2">
                <Card
                  title="Active Emission Factor"
                  tag="Assumed"
                  right={<StatusBadge status={c.active_id === "dataset_implied" ? "ok" : "warn"} label={c.active_id} />}
                >
                  <div className="eq">{c.equation}</div>
                  <div className="grid g2" style={{ marginBottom: 10 }}>
                    <KpiCard label="Factor Value" value={`${fmt(c.active.factor_kg_per_kwh, 4)} kg/kWh`} sub={c.active.type} />
                    <KpiCard label="Provenance" value={c.active.geography} sub={`${c.active.source} · ${c.active.year}`} unavailable />
                  </div>
                  <p className="muted" style={{ fontSize: 12.5, marginBottom: 0 }}>
                    {FACTOR_NOTES[c.active_id] || c.active.note}
                    {c.active.fit_r2 !== undefined ? ` (OLS fit R² = ${fmt(c.active.fit_r2, 3)})` : ""}
                  </p>
                </Card>

                <Card title="Configure Factor & Scenario Sync">
                  <div className="row" style={{ marginBottom: 10 }}>
                    <Select
                      label="Active factor"
                      value={c.active_id}
                      onChange={(id) => setCfg.run({ active: id })}
                      options={Object.values(c.available).map((f) => ({ value: f.id, label: `${f.id} (${fmt(f.factor_kg_per_kwh, 3)} kg/kWh)` }))}
                    />
                    <Busy on={setCfg.loading} text="Updating…" />
                  </div>
                  <div className="row">
                    <NumInput label="Custom kg/kWh" value={custom.factor} min={0} step={0.01} onChange={(v) => setCustom({ ...custom, factor: v })} />
                    <label className="f">Source<input value={custom.source} placeholder="e.g. EPA eGRID" onChange={(e) => setCustom({ ...custom, source: e.target.value })} /></label>
                    <label className="f">Geography<input value={custom.geography} placeholder="e.g. US" onChange={(e) => setCustom({ ...custom, geography: e.target.value })} /></label>
                    <label className="f">Year<input value={custom.year} placeholder="2024" onChange={(e) => setCustom({ ...custom, year: e.target.value })} style={{ width: 80 }} /></label>
                    <Button
                      size="sm"
                      loading={setCfg.loading}
                      disabled={custom.factor === "" || Number(custom.factor) < 0}
                      onClick={() => setCfg.run({
                        active: "custom",
                        custom_factor: Number(custom.factor),
                        source: custom.source || null,
                        geography: custom.geography || null,
                        year: custom.year || null,
                      })}
                    >
                      Save Custom
                    </Button>
                  </div>
                  <ErrorNote error={setCfg.error || refreshScenario.error} />
                  <div className="notice" style={{ marginTop: 10, marginBottom: 0, fontSize: 12.5 }}>
                    Previously generated scheduling scenarios retain their original factor for reproducibility.
                    <div className="row" style={{ marginTop: 6, gap: 8 }}>
                      {shared.scenario && (
                        <Button variant="secondary" size="sm" loading={refreshScenario.loading} onClick={() => refreshScenario.run()}>
                          Refresh Scenario Carbon
                        </Button>
                      )}
                      <a className="btn secondary sm" href="#/scheduling">Open Production Scheduling →</a>
                    </div>
                    {refNotice && <div className="pos" style={{ marginTop: 6 }}>{refNotice}</div>}
                  </div>
                </Card>
              </div>
            )}
          </DataState>

          {/* 4. Carbon Scenario Comparison & 5. Sustainability Recommendations */}
          <div className="grid g2" style={{ marginTop: 14 }}>
            <Card
              title="Emission Factor Sensitivity Comparison"
              tag="Assumed"
              subtitle="Illustrative sensitivity analysis holding energy constant. Selecting a lower factor does not physically reduce factory emissions."
            >
              <div className="row" style={{ marginBottom: 10 }}>
                <NumInput label="Reference energy [kWh]" value={cmpEnergy} min={0} onChange={setCmpEnergy} />
                <Button size="sm" loading={cmp.loading} disabled={cmpEnergy === "" || Number(cmpEnergy) < 0} onClick={() => cmp.run(Number(cmpEnergy))}>
                  Compare Factors
                </Button>
                {fcData && (
                  <Button variant="secondary" size="sm" onClick={() => { const e = Math.round(fcData.total_energy_kwh); setCmpEnergy(e); cmp.run(e); }}>
                    Use Forecast ({fmt(fcData.total_energy_kwh, 0)} kWh)
                  </Button>
                )}
              </div>
              <ErrorNote error={cmp.error} />
              {!cmp.data ? (
                <EmptyState title="Run factor comparison" detail="Compare estimated CO₂ across dataset_implied, low/medium/high presets, and custom factors." />
              ) : (
                <>
                  <BarChart
                    labels={cmpRows.map((s) => s.factor_id.replace("scenario_", ""))}
                    series={[{ name: "Estimated kg CO₂", values: cmpRows.map((s) => s.emissions_kg), color: "#0d9488" }]}
                    yLabel="kg CO₂"
                    height={210}
                  />
                  <Table
                    columns={[
                      { key: "factor_id", label: "Factor", render: (r) => <b>{r.factor_id}{r.isRef ? " (ref)" : ""}</b> },
                      { key: "factor_kg_per_kwh", label: "kg/kWh", num: true, render: (r) => fmt(r.factor_kg_per_kwh, 4) },
                      { key: "emissions_kg", label: "Est. kg CO₂", num: true, render: (r) => fmt(r.emissions_kg, 1) },
                      { key: "diff", label: "Δ kg CO₂", num: true, render: (r) => (r.isRef ? "—" : `${r.diff > 0 ? "+" : ""}${fmt(r.diff, 1)}`) },
                      { key: "diffPct", label: "Δ %", num: true, render: (r) => (r.isRef ? "—" : pct(r.diffPct)) },
                    ]}
                    rows={cmpRows}
                  />
                </>
              )}
              {shared.scenario && (
                <div className="notice info" style={{ marginTop: 10, marginBottom: 0, fontSize: 12.5 }}>
                  <b>Active Scheduling Scenario Snapshot:</b> Factor {fmt(shared.scenario.factor_kg_per_kwh, 4)} kg/kWh · {shared.scenario.jobs?.length ?? 0} jobs.{" "}
                  <a href="#/optimization">Compare Optimization Trade-offs →</a>
                </div>
              )}
            </Card>

            <Card
              title="Sustainability Recommendations"
              subtitle="Conditional advisories derived strictly from active carbon config, forecast uncertainty, and Twin state."
            >
              {recommendations.length === 0 ? (
                <EmptyState title="No sustainability advisories" detail="No pending advisories under current configuration." />
              ) : (
                <div className="rec-list">
                  {recommendations.map((rec, i) => <RecommendationCard key={i} {...rec} />)}
                </div>
              )}
            </Card>
          </div>

          {/* 6. Collapsible Carbon Calculator */}
          <div style={{ marginTop: 14 }}>
            <CollapsibleSection title="Point Carbon Calculator" summary="Compute kg CO₂ for a single energy quantity using the active factor" defaultOpen={false}>
              <div style={{ paddingTop: 12 }}>
                <div className="row">
                  <NumInput label="Energy [kWh]" value={calcEnergy} min={0} onChange={setCalcEnergy} />
                  <Button size="sm" loading={calc.loading} disabled={calcEnergy === "" || Number(calcEnergy) < 0} onClick={() => calc.run(Number(calcEnergy))}>
                    Calculate Emissions
                  </Button>
                </div>
                <ErrorNote error={calc.error} />
                {calc.data && (
                  <div className="eq" style={{ marginTop: 10 }}>
                    {fmt(calc.data.energy_kwh, 3)} kWh × {fmt(calc.data.factor.factor_kg_per_kwh, 4)} kg/kWh = <b>{fmt(calc.data.emissions_kg, 3)} kg CO₂</b>{" "}
                    <span className="muted">({calc.data.kind})</span>
                  </div>
                )}
              </div>
            </CollapsibleSection>
          </div>
        </>
      )}

      {tab === "Methodology & Provenance" && (
        <div className="grid g2">
          <Card title="Carbon Accounting & Factor Methodology" tag="Calculated">
            <div className="eq">emissions_kgCO₂ = energy_kWh × emissions_factor_kgCO₂_per_kWh</div>
            <p>All modules call the single canonical <code>carbon.emissions_kg()</code> service.</p>
            <Table
              columns={[{ key: "k", label: "Concept" }, { key: "v", label: "Implementation & Limitations" }]}
              rows={[
                { k: "Dataset-implied factor", v: "OLS through origin from Steel 2018 Usage_kWh and rounded CO2(tCO2) columns (R² ≈ 0.971). Empirical fit only." },
                { k: "Scenario presets", v: "scenario_low (0.2), scenario_medium (0.5), scenario_high (0.8) are illustrative round numbers, not grid factors." },
                { k: "Custom factor", v: "User-supplied value + metadata; not independently verified." },
                { k: "Conditional uncertainty", v: "Propagates Module 2's pointwise 80% validation-residual bounds through the active factor; summed totals are not a calibrated joint interval." },
              ]}
            />
          </Card>

          <Card title="System Boundaries & Scheduling Profiles" tag="Assumed">
            <Table
              columns={[{ key: "k", label: "Boundary" }, { key: "v", label: "Distinction" }]}
              rows={[
                { k: "Constant vs. time-varying", v: "Carbon Forecast uses a constant factor (curve follows Module 2 energy shape). Scheduling & Twin apply an assumed 24h CARBON_PROFILE multiplier." },
                { k: "Historical vs. simulated", v: "Steel 2018 forecast emissions are kept strictly separate from simulated Twin factory and cloud emissions." },
                { k: "Dispatched vs. factory CO₂", v: "Dispatched-job CO₂ is a subset of simulated factory CO₂ (never summed on top of total factory CO₂)." },
                { k: "No real-world claims", v: "Estimates do not represent metered facility emissions or verified carbon reductions." },
              ]}
            />
          </Card>
        </div>
      )}
    </Page>
  );
}
