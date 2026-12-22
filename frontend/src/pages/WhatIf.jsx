import React, { useMemo, useState } from "react";
import { post } from "../api.js";
import { shared, useAction } from "../hooks.js";
import { fmt, pct } from "../format.js";
import {
  Busy, Button, Card, ChartContainer, CollapsibleSection, EmptyState,
  ErrorNote, Field, KpiCard, NumInput, Page, SectionHeader, Select,
  Table, Tabs, Tag,
} from "../components/ui.jsx";
import { BarChart } from "../components/charts.jsx";

const SWEEP_PARAMS = [
  { value: "hazard_scale", label: "Failure hazard scale (0–5)" },
  { value: "job_rate", label: "Factory job arrival rate (0–10)" },
  { value: "workload_rate", label: "Cloud workload arrival rate (0–20)" },
  { value: "wear_per_step", label: "Machine wear per step (>=0)" },
  { value: "n_servers", label: "Number of cloud servers (1–12)" },
  { value: "n_machines", label: "Number of factory machines (1–20)" },
];

const WL_MODES = [
  { value: "poisson", label: "Poisson (background)" },
  { value: "factory_driven", label: "Factory-driven" },
  { value: "hybrid", label: "Hybrid" },
];

const RESEARCH_QUESTIONS = {
  "Cloud policies": "How do the five cloud allocation policies affect resource utilization, workload completion, estimated cloud energy, and estimated carbon emissions under comparable workload arrivals?",
  "Maintenance policy": "How does predictive maintenance affect simulated machine failures, preventive stops, production throughput, and energy/emissions compared with reactive maintenance?",
  "Parameter sweep": "How sensitive are simulated factory failures, job throughput, energy consumption, and total emissions to systematic changes in a single operational parameter?",
  "Scheduling & Optimization": "How do heuristic scheduling policies and weighted-sum optimization compare against FIFO on the active production scenario?",
};

const safePct = (val, base) => {
  if (base === null || base === undefined || base === 0) return null;
  return ((val - base) / base) * 100;
};

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function buildCloudInterpretation(data) {
  if (!data?.rows?.length) return [];
  const rows = data.rows;
  const base = rows.find((r) => r.policy === "FIRST_FIT") || rows[0];
  const lowE = rows.reduce((a, b) => (b.metrics.cloud_energy_kwh < a.metrics.cloud_energy_kwh ? b : a), rows[0]);
  const lowC = rows.reduce((a, b) => (b.metrics.cloud_emissions_kg < a.metrics.cloud_emissions_kg ? b : a), rows[0]);
  const highDone = rows.reduce((a, b) => (b.metrics.workloads_completed > a.metrics.workloads_completed ? b : a), rows[0]);
  const notes = [];

  if (lowC.policy !== base.policy) {
    const cDiff = safePct(lowC.metrics.cloud_emissions_kg, base.metrics.cloud_emissions_kg);
    notes.push(
      `${lowC.policy} achieved the lowest modeled cloud emissions (${fmt(lowC.metrics.cloud_emissions_kg, 1)} kg CO2 vs FIRST_FIT ${fmt(base.metrics.cloud_emissions_kg, 1)} kg${cDiff !== null ? `, ${pct(cDiff)}` : ""}) with ${lowC.metrics.workloads_completed} completed workloads and ${fmt(lowC.metrics.mean_cloud_utilisation_active * 100, 1)}% mean active utilization.`,
    );
  }
  if (lowE.policy !== base.policy) {
    const eDiff = safePct(lowE.metrics.cloud_energy_kwh, base.metrics.cloud_energy_kwh);
    notes.push(
      `${lowE.policy} achieved the lowest modeled cloud energy (${fmt(lowE.metrics.cloud_energy_kwh, 1)} kWh vs FIRST_FIT ${fmt(base.metrics.cloud_energy_kwh, 1)} kWh${eDiff !== null ? `, ${pct(eDiff)}` : ""}).`,
    );
  }
  const completedSet = new Set(rows.map((r) => r.metrics.workloads_completed));
  if (completedSet.size > 1) {
    notes.push(
      `Policies completed different numbers of workloads (up to ${highDone.metrics.workloads_completed} on ${highDone.policy}); compare per-workload ratios alongside total energy.`,
    );
  } else {
    notes.push(`All policies completed ${base.metrics.workloads_completed} workloads under identical seeded arrivals (${data.steps} simulated hours).`);
  }
  notes.push("Results reflect a single seeded simulation run under assumed linear server power and regional carbon multipliers, not real-world statistical significance.");
  return notes;
}

function buildMaintInterpretation(data) {
  if (!data?.rows?.length || data.rows.length < 2) return [];
  const react = data.rows.find((r) => r.policy === "reactive") || data.rows[0];
  const pred = data.rows.find((r) => r.policy === "predictive") || data.rows[1];
  const fDiff = pred.metrics.failures - react.metrics.failures;
  const pDiff = pred.metrics.preventive_maintenance - react.metrics.preventive_maintenance;
  const jDiff = pred.metrics.jobs_completed - react.metrics.jobs_completed;
  return [
    `Predictive maintenance recorded ${pred.metrics.failures} simulated failure(s) vs ${react.metrics.failures} under reactive (${fDiff >= 0 ? "+" : ""}${fDiff}), while executing ${pred.metrics.preventive_maintenance} preventive stop(s) vs ${react.metrics.preventive_maintenance} (+${pDiff}).`,
    `Production throughput was ${pred.metrics.jobs_completed} completed jobs vs ${react.metrics.jobs_completed} (${jDiff >= 0 ? "+" : ""}${jDiff}), with factory CO2 ${fmt(pred.metrics.factory_emissions_kg, 1)} kg vs ${fmt(react.metrics.factory_emissions_kg, 1)} kg.`,
    "Because failure events and preventive stops alter machine availability, the two runs can experience slightly different job counts. Failure hazards come from Module 1 scores on simulated sensors, not physical plant trials.",
  ];
}

function buildSweepInterpretation(data) {
  if (!data?.rows?.length) return [];
  const rows = data.rows;
  const first = rows[0], last = rows[rows.length - 1];
  return [
    `Varying ${data.param} from ${first.value} to ${last.value} over ${data.steps} steps shifted simulated failures from ${first.metrics.failures} to ${last.metrics.failures} and total emissions from ${fmt(first.metrics.total_emissions_kg, 1)} to ${fmt(last.metrics.total_emissions_kg, 1)} kg CO2.`,
    `Completed production jobs moved from ${first.metrics.jobs_completed} to ${last.metrics.jobs_completed}.`,
    "Single-parameter sweeps hold all other configuration parameters fixed.",
  ];
}

export default function WhatIf() {
  const [tab, setTab] = useState("Cloud policies");
  const [cfg, setCfg] = useState({
    seed: 42,
    steps: 200,
    workload_rate: 2,
    cloud_workload_mode: "poisson",
    n_machines: 5,
    n_servers: 6,
    job_rate: 0.6,
    hazard_scale: 0.5,
    wear_per_step: 12,
  });
  const [param, setParam] = useState("hazard_scale");
  const [vals, setVals] = useState("0, 0.5, 1, 2");
  const [formErr, setFormErr] = useState(null);
  const [cloudMeta, setCloudMeta] = useState(null);
  const [maintMeta, setMaintMeta] = useState(null);
  const [sweepMeta, setSweepMeta] = useState(null);

  const validateBase = () => {
    if (cfg.seed === "" || !Number.isInteger(Number(cfg.seed))) return "Seed must be an integer.";
    const st = Number(cfg.steps);
    if (!Number.isInteger(st) || st < 1 || st > 2000) return "Steps must be an integer between 1 and 2000.";
    if (!Number.isInteger(Number(cfg.n_machines)) || Number(cfg.n_machines) < 1 || Number(cfg.n_machines) > 20) return "Machines must be 1–20.";
    if (!Number.isInteger(Number(cfg.n_servers)) || Number(cfg.n_servers) < 1 || Number(cfg.n_servers) > 12) return "Servers must be 1–12.";
    if (Number(cfg.workload_rate) < 0 || Number(cfg.workload_rate) > 20) return "Workload rate must be 0–20.";
    if (Number(cfg.job_rate) < 0 || Number(cfg.job_rate) > 10) return "Job rate must be 0–10.";
    if (Number(cfg.hazard_scale) < 0 || Number(cfg.hazard_scale) > 5) return "Hazard scale must be 0–5.";
    if (Number(cfg.wear_per_step) < 0) return "Wear per step must be >= 0.";
    return null;
  };

  const simConfigPayload = () => ({
    seed: Number(cfg.seed),
    workload_rate: Number(cfg.workload_rate),
    cloud_workload_mode: cfg.cloud_workload_mode,
    n_machines: Number(cfg.n_machines),
    n_servers: Number(cfg.n_servers),
    job_rate: Number(cfg.job_rate),
    hazard_scale: Number(cfg.hazard_scale),
    wear_per_step: Number(cfg.wear_per_step),
  });

  const cloud = useAction(async () => {
    const err = validateBase();
    if (err) { setFormErr(err); throw new Error(err); }
    setFormErr(null);
    const snap = { ...cfg, tab: "Cloud policies" };
    const res = await post("/twin/whatif/cloud", { config: simConfigPayload(), steps: Number(cfg.steps) });
    setCloudMeta({ sig: JSON.stringify(snap), at: new Date().toISOString(), cfg: snap });
    return res;
  });

  const maint = useAction(async () => {
    const err = validateBase();
    if (err) { setFormErr(err); throw new Error(err); }
    setFormErr(null);
    const snap = { ...cfg, tab: "Maintenance policy" };
    const res = await post("/twin/whatif/maintenance", { config: simConfigPayload(), steps: Number(cfg.steps) });
    setMaintMeta({ sig: JSON.stringify(snap), at: new Date().toISOString(), cfg: snap });
    return res;
  });

  const sweep = useAction(async () => {
    const err = validateBase();
    if (err) { setFormErr(err); throw new Error(err); }
    const parsed = vals.split(",").map((v) => v.trim()).filter(Boolean).map(Number);
    if (!parsed.length || parsed.length > 12 || parsed.some((v) => !Number.isFinite(v))) {
      const msg = "Provide 1 to 12 valid numeric sweep values separated by commas.";
      setFormErr(msg);
      throw new Error(msg);
    }
    setFormErr(null);
    const snap = { ...cfg, param, vals, tab: "Parameter sweep" };
    const res = await post("/twin/whatif/sweep", { config: simConfigPayload(), param, steps: Number(cfg.steps), values: parsed });
    setSweepMeta({ sig: JSON.stringify(snap), at: new Date().toISOString(), cfg: snap });
    return res;
  });

  const currentCloudSig = JSON.stringify({ ...cfg, tab: "Cloud policies" });
  const currentMaintSig = JSON.stringify({ ...cfg, tab: "Maintenance policy" });
  const currentSweepSig = JSON.stringify({ ...cfg, param, vals, tab: "Parameter sweep" });

  const cloudBest = useMemo(() => {
    if (!cloud.data?.rows?.length) return null;
    const rows = cloud.data.rows;
    return {
      energy: rows.reduce((a, b) => (b.metrics.cloud_energy_kwh < a.metrics.cloud_energy_kwh ? b : a), rows[0]),
      emissions: rows.reduce((a, b) => (b.metrics.cloud_emissions_kg < a.metrics.cloud_emissions_kg ? b : a), rows[0]),
      completed: rows.reduce((a, b) => (b.metrics.workloads_completed > a.metrics.workloads_completed ? b : a), rows[0]),
      wait: rows.reduce((a, b) => (b.metrics.mean_workload_wait_steps < a.metrics.mean_workload_wait_steps ? b : a), rows[0]),
    };
  }, [cloud.data]);

  const exportCloudCsv = () => {
    if (!cloud.data?.rows) return;
    const header = "policy,workloads_completed,cloud_energy_kwh,cloud_emissions_kg,mean_util_pct,mean_queue,mean_wait_steps\n";
    const lines = cloud.data.rows.map((r) => [
      r.policy, r.metrics.workloads_completed, r.metrics.cloud_energy_kwh, r.metrics.cloud_emissions_kg,
      (r.metrics.mean_cloud_utilisation_active * 100).toFixed(2), r.metrics.mean_workload_queue, r.metrics.mean_workload_wait_steps,
    ].join(","));
    downloadFile("whatif_cloud_comparison.csv", header + lines.join("\n"), "text/csv");
  };

  const exportMaintCsv = () => {
    if (!maint.data?.rows) return;
    const header = "policy,failures,preventive_maintenance,jobs_completed,factory_energy_kwh,factory_emissions_kg,total_emissions_kg\n";
    const lines = maint.data.rows.map((r) => [
      r.policy, r.metrics.failures, r.metrics.preventive_maintenance, r.metrics.jobs_completed,
      r.metrics.factory_energy_kwh, r.metrics.factory_emissions_kg, r.metrics.total_emissions_kg,
    ].join(","));
    downloadFile("whatif_maintenance_comparison.csv", header + lines.join("\n"), "text/csv");
  };

  const exportSweepCsv = () => {
    if (!sweep.data?.rows) return;
    const header = `${sweep.data.param},failures,preventive_maintenance,jobs_completed,total_energy_kwh,total_emissions_kg\n`;
    const lines = sweep.data.rows.map((r) => [
      r.value, r.metrics.failures, r.metrics.preventive_maintenance, r.metrics.jobs_completed,
      r.metrics.total_energy_kwh, r.metrics.total_emissions_kg,
    ].join(","));
    downloadFile(`whatif_sweep_${sweep.data.param}.csv`, header + lines.join("\n"), "text/csv");
  };

  const schedCompare = shared.schedulingCompare;
  const optRes = shared.optimizationResult;
  const sharedSc = shared.scenario;

  return (
    <Page
      title="What-If Research Lab"
      sub="Controlled, reproducible simulation experiments. Each run instantiates isolated Simulation objects from the configured seed without modifying the active Digital Twin."
      actions={(
        <>
          <a className="btn secondary sm" href="#/cloud">← Cloud Resources</a>
          <a className="btn ghost sm" href="#/scheduling">Scheduling</a>
          <a className="btn ghost sm" href="#/optimization">Optimization</a>
        </>
      )}
    >
      <div className="notice info" style={{ marginBottom: 14 }}>
        <b>Experiment Isolation &amp; Memory Scope:</b> Running experiments here uses isolated simulation instances and never modifies the active Digital Twin session, step, machine state, or cloud policy. Results stay in browser memory for this session only (use Export JSON/CSV to save).
      </div>

      {/* Shared Experiment Configuration */}
      {tab !== "Scheduling & Optimization" && (
        <Card
          title="Experiment Configuration"
          subtitle="Identical seed, duration, and baseline rates are passed to each compared strategy."
          tag="Simulated"
        >
          <div className="row">
            <NumInput label="Random seed" value={cfg.seed} step={1} onChange={(v) => setCfg({ ...cfg, seed: v })} />
            <NumInput label="Simulation steps (hours, 1–2000)" value={cfg.steps} min={1} max={2000} step={1} onChange={(v) => setCfg({ ...cfg, steps: v })} />
            <NumInput label="Cloud workload rate / step" value={cfg.workload_rate} min={0} max={20} step={0.5} onChange={(v) => setCfg({ ...cfg, workload_rate: v })} />
            <Select label="Cloud workload mode" value={cfg.cloud_workload_mode} onChange={(v) => setCfg({ ...cfg, cloud_workload_mode: v })} options={WL_MODES} />
          </div>
          <div style={{ marginTop: 10 }}>
            <CollapsibleSection title="Advanced Simulation Parameters" summary={`Machines: ${cfg.n_machines}, Servers: ${cfg.n_servers}, Job rate: ${cfg.job_rate}, Hazard: ${cfg.hazard_scale}`}>
              <div className="row">
                <NumInput label="Factory machines (1–20)" value={cfg.n_machines} min={1} max={20} step={1} onChange={(v) => setCfg({ ...cfg, n_machines: v })} />
                <NumInput label="Cloud servers (1–12)" value={cfg.n_servers} min={1} max={12} step={1} onChange={(v) => setCfg({ ...cfg, n_servers: v })} />
                <NumInput label="Job arrival rate (0–10)" value={cfg.job_rate} min={0} max={10} step={0.2} onChange={(v) => setCfg({ ...cfg, job_rate: v })} />
                <NumInput label="Hazard scale (0–5)" value={cfg.hazard_scale} min={0} max={5} step={0.25} onChange={(v) => setCfg({ ...cfg, hazard_scale: v })} />
                <NumInput label="Wear per step (>=0)" value={cfg.wear_per_step} min={0} step={1} onChange={(v) => setCfg({ ...cfg, wear_per_step: v })} />
              </div>
            </CollapsibleSection>
          </div>
          <ErrorNote error={formErr} />
        </Card>
      )}

      <Tabs
        tabs={["Cloud policies", "Maintenance policy", "Parameter sweep", "Scheduling & Optimization"]}
        value={tab}
        onChange={setTab}
      />

      {/* Research Question Banner */}
      <div className="notice" style={{ marginBottom: 14 }}>
        <b>Research Question:</b> {RESEARCH_QUESTIONS[tab]}
      </div>

      {/* Experiment B: Cloud Allocation Policies */}
      {tab === "Cloud policies" && (
        <Card
          title="Experiment: Cloud Resource Allocation Policies"
          subtitle="Compares FIRST_FIT (baseline), BEST_FIT, CONSOLIDATE, SPREAD, and CARBON_AWARE over identical workload arrivals."
          tag="Simulated"
          right={(
            <div className="row">
              <Button variant="primary" loading={cloud.loading} disabled={cloud.loading} onClick={() => cloud.run()}>
                {cloud.data ? "Re-run Cloud Experiment" : "Run Cloud Experiment"}
              </Button>
              <Busy on={cloud.loading} text="Running 5 policy simulations…" />
            </div>
          )}
        >
          <ErrorNote error={cloud.error} />
          {cloud.data && cloudMeta && cloudMeta.sig !== currentCloudSig && (
            <div className="notice warn">
              <b>Configuration changed:</b> Results below were generated with seed {cloudMeta.cfg.seed}, {cloudMeta.cfg.steps} steps, workload_rate {cloudMeta.cfg.workload_rate}. Click <b>Re-run Cloud Experiment</b> to update.
            </div>
          )}
          {!cloud.data ? (
            <EmptyState title="No cloud experiment run yet" detail="Click 'Run Cloud Experiment' above to compare all five allocation policies." />
          ) : (
            <>
              {cloudBest && (
                <div className="grid g4" style={{ marginBottom: 12 }}>
                  <KpiCard label="Lowest Cloud Energy" tag="Simulated" value={`${cloudBest.energy.policy}`} sub={`${fmt(cloudBest.energy.metrics.cloud_energy_kwh, 1)} kWh`} />
                  <KpiCard label="Lowest Cloud CO2" tag="Calculated" value={`${cloudBest.emissions.policy}`} sub={`${fmt(cloudBest.emissions.metrics.cloud_emissions_kg, 1)} kg CO2`} />
                  <KpiCard label="Most Completed Workloads" tag="Simulated" value={`${cloudBest.completed.policy}`} sub={`${cloudBest.completed.metrics.workloads_completed} completed`} />
                  <KpiCard label="Lowest Mean Wait" tag="Simulated" value={`${cloudBest.wait.policy}`} sub={`${fmt(cloudBest.wait.metrics.mean_workload_wait_steps, 2)} steps`} />
                </div>
              )}

              <div className="grid g2">
                <ChartContainer title="Cloud CO2 Emissions by Policy (kg CO2)" tag="Calculated">
                  <BarChart
                    labels={cloud.data.rows.map((r) => r.policy.replace("_", " "))}
                    yLabel="kg CO2"
                    series={[{ name: "Cloud emissions (kg CO2)", values: cloud.data.rows.map((r) => r.metrics.cloud_emissions_kg), color: "#0d9488" }]}
                  />
                </ChartContainer>
                <ChartContainer title="Cloud Energy Consumption by Policy (kWh)" tag="Simulated">
                  <BarChart
                    labels={cloud.data.rows.map((r) => r.policy.replace("_", " "))}
                    yLabel="kWh"
                    series={[{ name: "Cloud energy (kWh)", values: cloud.data.rows.map((r) => r.metrics.cloud_energy_kwh), color: "#1d4ed8" }]}
                  />
                </ChartContainer>
              </div>

              <Table
                columns={[
                  { key: "p", label: "Policy", render: (r) => <b>{r.policy}</b> },
                  { key: "done", label: "Completed", num: true, render: (r) => r.metrics.workloads_completed },
                  { key: "e", label: "Energy kWh", num: true, render: (r) => fmt(r.metrics.cloud_energy_kwh, 1) },
                  { key: "c", label: "CO2 kg", num: true, render: (r) => fmt(r.metrics.cloud_emissions_kg, 1) },
                  {
                    key: "epw",
                    label: "kWh/done",
                    num: true,
                    render: (r) => (r.metrics.workloads_completed > 0 ? fmt(r.metrics.cloud_energy_kwh / r.metrics.workloads_completed, 2) : "—"),
                  },
                  { key: "u", label: "Active Util", num: true, render: (r) => `${fmt(r.metrics.mean_cloud_utilisation_active * 100, 1)}%` },
                  { key: "q", label: "Mean Queue", num: true, render: (r) => fmt(r.metrics.mean_workload_queue, 2) },
                  { key: "w", label: "Mean Wait", num: true, render: (r) => fmt(r.metrics.mean_workload_wait_steps, 2) },
                ]}
                rows={cloud.data.rows}
              />
              <p className="muted">Per-workload ratios (kWh/done) do not control for workload size, duration, or unfinished queue items.</p>

              <Card title="What Do These Results Tell Us?" tag="Calculated">
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {buildCloudInterpretation(cloud.data).map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </Card>

              <div className="row" style={{ marginTop: 10, justifyContent: "space-between" }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  Reproducibility: seed={cloudMeta?.cfg.seed}, steps={cloud.data.steps}, timestamp={cloudMeta?.at}
                </span>
                <div className="row">
                  <Button variant="secondary" size="sm" onClick={() => downloadFile("whatif_cloud.json", JSON.stringify({ meta: cloudMeta, result: cloud.data }, null, 2), "application/json")}>Export JSON</Button>
                  <Button variant="secondary" size="sm" onClick={exportCloudCsv}>Export CSV</Button>
                </div>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Experiment A: Maintenance Strategy */}
      {tab === "Maintenance policy" && (
        <Card
          title="Experiment: Reactive vs Predictive Maintenance"
          subtitle="Compares reactive repair after failure against predictive maintenance interventions using Module 1 risk scores on simulated sensors."
          tag="Simulated"
          right={(
            <div className="row">
              <Button variant="primary" loading={maint.loading} disabled={maint.loading} onClick={() => maint.run()}>
                {maint.data ? "Re-run Maintenance Experiment" : "Run Maintenance Experiment"}
              </Button>
              <Busy on={maint.loading} text="Running reactive & predictive simulations…" />
            </div>
          )}
        >
          <ErrorNote error={maint.error} />
          {maint.data && maintMeta && maintMeta.sig !== currentMaintSig && (
            <div className="notice warn">
              <b>Configuration changed:</b> Results below were generated with seed {maintMeta.cfg.seed}, {maintMeta.cfg.steps} steps. Click <b>Re-run Maintenance Experiment</b> to update.
            </div>
          )}
          {!maint.data ? (
            <EmptyState title="No maintenance experiment run yet" detail="Click 'Run Maintenance Experiment' above to compare reactive vs predictive maintenance." />
          ) : (
            <>
              <ChartContainer title="Simulated Failures, Preventive Stops & Completed Jobs" tag="Simulated">
                <BarChart
                  labels={["Failures", "Preventive Stops", "Jobs Completed"]}
                  digits={0}
                  series={maint.data.rows.map((r, i) => ({
                    name: r.policy,
                    values: [r.metrics.failures, r.metrics.preventive_maintenance, r.metrics.jobs_completed],
                    color: i ? "#0d9488" : "#d97706",
                  }))}
                />
              </ChartContainer>

              <Table
                columns={[
                  { key: "p", label: "Policy", render: (r) => <b>{r.policy}</b> },
                  { key: "f", label: "Simulated Failures", num: true, render: (r) => r.metrics.failures },
                  { key: "m", label: "Preventive Stops", num: true, render: (r) => r.metrics.preventive_maintenance },
                  { key: "j", label: "Jobs Completed", num: true, render: (r) => r.metrics.jobs_completed },
                  { key: "fe", label: "Factory Energy kWh", num: true, render: (r) => fmt(r.metrics.factory_energy_kwh, 1) },
                  { key: "fc", label: "Factory CO2 kg", num: true, render: (r) => fmt(r.metrics.factory_emissions_kg, 1) },
                  { key: "tc", label: "Total CO2 kg", num: true, render: (r) => fmt(r.metrics.total_emissions_kg, 1) },
                ]}
                rows={maint.data.rows}
              />

              <Card title="What Do These Results Tell Us?" tag="Calculated">
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {buildMaintInterpretation(maint.data).map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </Card>

              <div className="row" style={{ marginTop: 10, justifyContent: "space-between" }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  Reproducibility: seed={maintMeta?.cfg.seed}, steps={maint.data.steps}, timestamp={maintMeta?.at}
                </span>
                <div className="row">
                  <Button variant="secondary" size="sm" onClick={() => downloadFile("whatif_maintenance.json", JSON.stringify({ meta: maintMeta, result: maint.data }, null, 2), "application/json")}>Export JSON</Button>
                  <Button variant="secondary" size="sm" onClick={exportMaintCsv}>Export CSV</Button>
                </div>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Parameter Sweep */}
      {tab === "Parameter sweep" && (
        <Card
          title="Experiment: Single-Parameter Sensitivity Sweep"
          subtitle="Evaluates 1 to 12 values of one operational parameter while holding all other simulation inputs fixed."
          tag="Simulated"
          right={(
            <div className="row">
              <Button variant="primary" loading={sweep.loading} disabled={sweep.loading} onClick={() => sweep.run()}>
                {sweep.data ? "Re-run Sweep" : "Run Sweep"}
              </Button>
              <Busy on={sweep.loading} text="Running sweep…" />
            </div>
          )}
        >
          <div className="row" style={{ marginBottom: 10 }}>
            <Select label="Parameter" value={param} onChange={setParam} options={SWEEP_PARAMS} />
            <Field label="Values (1–12 comma-separated)">
              <input value={vals} onChange={(e) => setVals(e.target.value)} style={{ width: 220 }} />
            </Field>
          </div>
          <ErrorNote error={sweep.error} />
          {sweep.data && sweepMeta && sweepMeta.sig !== currentSweepSig && (
            <div className="notice warn">
              <b>Configuration changed:</b> Click <b>Re-run Sweep</b> to evaluate updated settings.
            </div>
          )}
          {!sweep.data ? (
            <EmptyState title="No parameter sweep run yet" detail="Choose a parameter and comma-separated values above, then click 'Run Sweep'." />
          ) : (
            <>
              <div className="grid g2">
                <ChartContainer title={`Simulated Failures vs ${sweep.data.param}`} tag="Simulated">
                  <BarChart
                    labels={sweep.data.rows.map((r) => String(r.value))}
                    yLabel="Failures"
                    digits={0}
                    series={[{ name: "Failures", values: sweep.data.rows.map((r) => r.metrics.failures), color: "#cf3b3b" }]}
                  />
                </ChartContainer>
                <ChartContainer title={`Total Emissions (kg CO2) vs ${sweep.data.param}`} tag="Calculated">
                  <BarChart
                    labels={sweep.data.rows.map((r) => String(r.value))}
                    yLabel="kg CO2"
                    series={[{ name: "Total CO2 (kg)", values: sweep.data.rows.map((r) => r.metrics.total_emissions_kg), color: "#0d9488" }]}
                  />
                </ChartContainer>
              </div>
              <Table
                columns={[
                  { key: "v", label: sweep.data.param, num: true, render: (r) => <b>{r.value}</b> },
                  { key: "f", label: "Failures", num: true, render: (r) => r.metrics.failures },
                  { key: "m", label: "Preventive", num: true, render: (r) => r.metrics.preventive_maintenance },
                  { key: "j", label: "Jobs Done", num: true, render: (r) => r.metrics.jobs_completed },
                  { key: "e", label: "Total Energy kWh", num: true, render: (r) => fmt(r.metrics.total_energy_kwh, 0) },
                  { key: "c", label: "Total CO2 kg", num: true, render: (r) => fmt(r.metrics.total_emissions_kg, 0) },
                ]}
                rows={sweep.data.rows}
              />
              <Card title="What Do These Results Tell Us?" tag="Calculated">
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {buildSweepInterpretation(sweep.data).map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </Card>
              <div className="row" style={{ marginTop: 10, justifyContent: "space-between" }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  Reproducibility: seed={sweepMeta?.cfg.seed}, steps={sweep.data.steps}, timestamp={sweepMeta?.at}
                </span>
                <div className="row">
                  <Button variant="secondary" size="sm" onClick={() => downloadFile(`whatif_sweep_${sweep.data.param}.json`, JSON.stringify({ meta: sweepMeta, result: sweep.data }, null, 2), "application/json")}>Export JSON</Button>
                  <Button variant="secondary" size="sm" onClick={exportSweepCsv}>Export CSV</Button>
                </div>
              </div>
            </>
          )}
        </Card>
      )}

      {/* Experiment C & D: Scheduling & Optimization Integration */}
      {tab === "Scheduling & Optimization" && (
        <Card
          title="Scheduling & Optimization Research Integration"
          subtitle="Inspects evaluated results from your shared production scenario without silently generating or optimizing scenarios."
          tag="Calculated"
        >
          {!sharedSc ? (
            <EmptyState
              title="No shared production scenario active"
              detail="Generate and evaluate a scenario in Production Scheduling and/or Joint Optimization to inspect integrated trade-offs here."
              action={(
                <div className="row" style={{ justifyContent: "center" }}>
                  <a className="btn" href="#/scheduling">Open Production Scheduling →</a>
                  <a className="btn secondary" href="#/optimization">Open Joint Optimization →</a>
                </div>
              )}
            />
          ) : (
            <>
              <div className="notice info" style={{ marginBottom: 12 }}>
                <b>Shared Scenario:</b> {sharedSc.jobs.length} jobs on {sharedSc.n_machines} machines ({sharedSc.source || "benchmark"}, factor {fmt(sharedSc.factor_kg_per_kwh, 4)} kg CO2/kWh).
              </div>
              {!schedCompare?.runs?.length && !optRes?.selected ? (
                <EmptyState
                  title="Scenario loaded, but no scheduling/optimization runs yet"
                  detail="Run policy comparison on Production Scheduling or weighted-sum optimization on Joint Optimization."
                  action={(
                    <div className="row" style={{ justifyContent: "center" }}>
                      <a className="btn" href="#/scheduling">Run Scheduling Comparison →</a>
                      <a className="btn secondary" href="#/optimization">Run Joint Optimization →</a>
                    </div>
                  )}
                />
              ) : (
                <>
                  <Table
                    columns={[
                      { key: "label", label: "Strategy / Candidate", render: (r) => <b>{r.label}</b> },
                      { key: "mk", label: "Makespan h", num: true, render: (r) => fmt(r.metrics.makespan_h, 0) },
                      { key: "td", label: "Tardiness h", num: true, render: (r) => fmt(r.metrics.total_tardiness_h, 0) },
                      { key: "cost", label: "Est. Cost", num: true, render: (r) => fmt(r.metrics.total_cost, 2) },
                      { key: "em", label: "CO2 kg", num: true, render: (r) => fmt(r.metrics.total_emissions_kg, 2) },
                      { key: "rk", label: "Risk Exp.", num: true, render: (r) => fmt(r.metrics.risk_exposure, 2) },
                      { key: "pk", label: "Peak kW", num: true, render: (r) => fmt(r.metrics.peak_combined_kw, 1) },
                    ]}
                    rows={[
                      ...(schedCompare?.runs || []).map((r) => ({ label: `Policy: ${r.policy}`, metrics: r.metrics })),
                      ...(optRes?.selected ? [{ label: `Opt Selected: ${optRes.selected.id}`, metrics: optRes.selected.metrics }] : []),
                    ]}
                  />
                  <div className="row" style={{ marginTop: 10 }}>
                    <a className="btn secondary sm" href="#/scheduling">Inspect in Production Scheduling →</a>
                    <a className="btn secondary sm" href="#/optimization">Inspect in Joint Optimization →</a>
                  </div>
                </>
              )}
            </>
          )}
        </Card>
      )}
    </Page>
  );
}
