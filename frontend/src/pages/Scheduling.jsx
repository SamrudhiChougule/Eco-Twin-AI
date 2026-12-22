import React, { useMemo, useState } from "react";
import { get, post } from "../api.js";
import { shared, useAction, useApi } from "../hooks.js";
import { fmt, pct } from "../format.js";
import {
  AlertCard, Busy, Button, Card, ChartContainer, CollapsibleSection, EmptyState,
  ErrorNote, Field, KpiCard, NumInput, Page, RecommendationCard, SectionHeader,
  Select, StatusBadge, Table, Tabs, Tag, TooltipHint,
} from "../components/ui.jsx";
import { BarChart, Gantt, LineChart } from "../components/charts.jsx";

export const scenarioPayload = (s) => {
  if (!s || !Array.isArray(s.jobs)) return null;
  return {
    n_machines: s.n_machines,
    machines: s.machines || undefined,
    start_hour: s.start_hour ?? 0,
    jobs: s.jobs.map(({ id, duration_h, power_kw, deadline_h, priority, risk, origin }) => ({
      id, duration_h, power_kw, deadline_h, priority, risk, origin,
    })),
    seed: s.seed,
    base_price: s.base_price,
    factor_kg_per_kwh: s.factor_kg_per_kwh,
    factor_meta: s.factor_meta,
    price_profile: s.price_profile,
    carbon_profile: s.carbon_profile,
    background_load_kw: s.background_load_kw || undefined,
    background_load_source: s.background_load_source || undefined,
    demand_limit_kw: s.demand_limit_kw ?? undefined,
    peak_penalty_weight: s.peak_penalty_weight ?? 0,
    source: s.source || undefined,
    twin_step: s.twin_step ?? undefined,
    twin_session_id: s.twin_session_id || undefined,
    twin_revision: s.twin_revision ?? undefined,
  };
};

const POLICY_META = [
  {
    id: "FIFO",
    title: "FIFO (Baseline)",
    objective: "Processes jobs in given order at the earliest open machine slot.",
    whenUseful: "Baseline benchmark or strict arrival-order execution.",
    tradeoff: "Does not optimize electricity price, carbon intensity, or risk.",
  },
  {
    id: "COST_AWARE",
    title: "Cost-Aware",
    objective: "Prioritizes lower estimated operating cost under 24h tariff multipliers.",
    whenUseful: "Reducing modeled electricity spend when slack allows shifting.",
    tradeoff: "May increase makespan or concentrate load in cheaper hours.",
  },
  {
    id: "CARBON_AWARE",
    title: "Carbon-Aware",
    objective: "Prioritizes lower estimated CO2 emissions under 24h carbon multipliers.",
    whenUseful: "Meeting sustainability targets by shifting jobs to cleaner hours.",
    tradeoff: "May increase cost or makespan if clean hours occur later.",
  },
  {
    id: "RISK_AWARE",
    title: "Risk-Aware",
    objective: "Orders jobs by risk/duration and prefers lower-risk machine slots.",
    whenUseful: "Mitigating modeled job and machine risk exposure.",
    tradeoff: "May forego lower-cost or lower-carbon time slots.",
  },
  {
    id: "COMBINED",
    title: "Combined",
    objective: "Balances completion time, cost, emissions, risk, and peak penalty.",
    whenUseful: "Multi-objective planning with user-defined priority weights.",
    tradeoff: "Heuristic weighted balance; does not guarantee global optimality.",
  },
];

const DEFAULT_FORM = {
  seed: 42,
  n_jobs: 12,
  n_machines: 2,
  risk_source: "m1_benchmark",
  source: "benchmark",
  use_forecast: false,
  demand_limit_kw: "",
  peak_penalty_weight: 0,
};

const cleanWeights = (w) => Object.fromEntries(
  Object.entries(w).map(([k, v]) => [k, v === "" || !Number.isFinite(Number(v)) ? 0 : Number(v)]),
);

const formSig = (f) => JSON.stringify({
  seed: f.seed, n_jobs: f.n_jobs, n_machines: f.source === "twin" ? "twin" : f.n_machines,
  risk_source: f.risk_source, source: f.source, use_forecast: f.use_forecast,
  demand_limit_kw: f.demand_limit_kw, peak_penalty_weight: f.peak_penalty_weight,
});

function validateGenForm(f) {
  if (f.seed === "" || !Number.isInteger(Number(f.seed))) return "Seed must be an integer.";
  const nj = Number(f.n_jobs);
  if (f.n_jobs === "" || !Number.isInteger(nj) || nj < 1 || nj > 60) return "Number of jobs must be an integer between 1 and 60.";
  if (f.source === "benchmark") {
    const nm = Number(f.n_machines);
    if (f.n_machines === "" || !Number.isInteger(nm) || nm < 1 || nm > 50) return "Number of machines must be an integer between 1 and 50.";
  }
  if (f.demand_limit_kw !== "") {
    const dl = Number(f.demand_limit_kw);
    if (!Number.isFinite(dl) || dl <= 0) return "Demand limit (kW) must be greater than 0 when provided.";
  }
  const pp = Number(f.peak_penalty_weight);
  if (f.peak_penalty_weight === "" || !Number.isFinite(pp) || pp < 0) return "Peak penalty weight must be 0 or greater.";
  return null;
}

function validateWeights(w) {
  const vals = Object.values(w).map((v) => (v === "" ? 0 : Number(v)));
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) return "Policy weights must be finite numbers >= 0.";
  if (vals.reduce((a, b) => a + b, 0) <= 0) return "At least one COMBINED weight must be greater than 0.";
  return null;
}

function buildDemandSeries(scenario, assignments, makespan) {
  if (!scenario || !assignments?.length || !makespan) return null;
  const bg = scenario.background_load_kw;
  const sh = scenario.start_hour ?? 0;
  const hours = Array.from({ length: makespan }, (_, t) => t);
  const sched = new Array(makespan).fill(0);
  for (const a of assignments) {
    for (let t = a.start; t < a.end && t < makespan; t += 1) {
      sched[t] += Number(a.power_kw || 0);
    }
  }
  const bgVals = bg ? hours.map((t) => Number(bg[(sh + t) % bg.length])) : null;
  const combined = hours.map((t) => (bgVals ? bgVals[t] : 0) + sched[t]);
  return { hours, sched, bgVals, combined };
}

function buildRecommendations({ runs, shown, scenario, isTwin, isFresh, carbonStale }) {
  const recs = [];
  if (isTwin && !isFresh) {
    recs.push({
      priority: "high",
      condition: "Digital Twin snapshot is stale",
      action: "Refresh the Digital Twin scenario before dispatching.",
      reason: `Scenario captured at Twin step ${scenario.twin_step} (rev ${scenario.twin_revision}), which no longer matches the active Twin state.`,
      href: "#/twin",
      actionLabel: "Inspect Twin",
    });
  }
  if (carbonStale) {
    recs.push({
      priority: "warn",
      condition: "Global carbon factor changed",
      action: "Use 'Refresh carbon' to update this scenario's emission factor snapshot.",
      reason: `Scenario currently uses ${fmt(scenario.factor_kg_per_kwh, 4)} kg CO2/kWh.`,
      href: "#/carbon",
      actionLabel: "Carbon Settings",
    });
  }
  if (!runs?.length || !shown) return recs;

  const fifo = runs.find((r) => r.policy === "FIFO") || runs[0];
  const costBest = runs.reduce((a, b) => (b.metrics.total_cost < a.metrics.total_cost ? b : a), runs[0]);
  const carbBest = runs.reduce((a, b) => (b.metrics.total_emissions_kg < a.metrics.total_emissions_kg ? b : a), runs[0]);

  if (costBest.policy !== "FIFO" && costBest.metrics.total_cost < fifo.metrics.total_cost - 1e-6) {
    const diff = fifo.metrics.total_cost - costBest.metrics.total_cost;
    recs.push({
      priority: "info",
      condition: `${costBest.policy} lowers modeled operating cost vs FIFO`,
      action: `Review ${costBest.policy} if makespan (${costBest.metrics.makespan_h}h vs ${fifo.metrics.makespan_h}h) is acceptable.`,
      reason: `Estimated cost ${fmt(costBest.metrics.total_cost, 2)} vs FIFO ${fmt(fifo.metrics.total_cost, 2)} (-${fmt(diff, 2)} model units).`,
    });
  }
  if (carbBest.policy !== "FIFO" && carbBest.metrics.total_emissions_kg < fifo.metrics.total_emissions_kg - 1e-6) {
    const diff = fifo.metrics.total_emissions_kg - carbBest.metrics.total_emissions_kg;
    recs.push({
      priority: "info",
      condition: `${carbBest.policy} lowers modeled CO2 emissions vs FIFO`,
      action: `Review ${carbBest.policy} to prioritize lower emissions.`,
      reason: `Estimated emissions ${fmt(carbBest.metrics.total_emissions_kg, 2)} kg CO2 vs FIFO ${fmt(fifo.metrics.total_emissions_kg, 2)} kg (-${fmt(diff, 2)} kg).`,
    });
  }
  if (shown.metrics.late_jobs > 0) {
    recs.push({
      priority: "high",
      condition: `${shown.metrics.late_jobs} job(s) finish after deadline under ${shown.policy}`,
      action: "Inspect late jobs on the Gantt timeline or relax tight deadlines / add capacity.",
      reason: `Total tardiness is ${shown.metrics.total_tardiness_h}h (makespan ${shown.metrics.makespan_h}h).`,
    });
  }
  if (shown.metrics.demand_limit_exceeded) {
    recs.push({
      priority: "warn",
      condition: `Soft demand limit (${shown.metrics.demand_limit_kw} kW) exceeded in ${shown.metrics.demand_violation_hours} hour(s)`,
      action: "Inspect peak combined intervals or enforce a hard max_peak_kw constraint in Joint Optimization.",
      reason: `Peak combined demand reached ${fmt(shown.metrics.peak_combined_kw, 1)} kW.`,
      href: "#/optimization",
      actionLabel: "Open Optimization",
    });
  }
  if (shown.metrics.machine_risk_exposure !== null && shown.metrics.machine_risk_exposure > 0.5 * shown.assignments.length) {
    recs.push({
      priority: "warn",
      condition: "Elevated machine risk exposure in selected schedule",
      action: "Compare RISK_AWARE policy or inspect high-wear machines in Predictive Maintenance.",
      reason: `Known machine risk exposure is ${fmt(shown.metrics.machine_risk_exposure, 2)}.`,
      href: "#/maintenance",
      actionLabel: "Machine Health",
    });
  }
  if (costBest.policy !== carbBest.policy || costBest.policy !== "FIFO") {
    recs.push({
      priority: "info",
      condition: "Policies optimize conflicting objectives",
      action: "Use Joint Optimization to balance makespan, cost, emissions, and risk with Pareto analysis.",
      reason: `Lowest cost: ${costBest.policy} (${fmt(costBest.metrics.total_cost, 1)}); lowest CO2: ${carbBest.policy} (${fmt(carbBest.metrics.total_emissions_kg, 1)} kg).`,
      href: "#/optimization",
      actionLabel: "Joint Optimization",
    });
  }
  return recs;
}

export default function Scheduling() {
  const [gen, setGen] = useState(() => shared.scenarioForm || DEFAULT_FORM);
  const [scenario, setScenario] = useState(() => shared.scenario);
  const [genSig, setGenSig] = useState(() => (shared.scenario && shared.scenarioForm ? formSig(shared.scenarioForm) : null));
  const [w, setW] = useState({ time: 1, cost: 1, carbon: 1, risk: 1 });
  const [view, setView] = useState(() => shared.selectedPolicy || "FIFO");
  const [compareData, setCompareData] = useState(() => shared.schedulingCompare);
  const [formErr, setFormErr] = useState(null);
  const [jobFilter, setJobFilter] = useState("All");
  const [jobSort, setJobSort] = useState("default");
  const [selectedJob, setSelectedJob] = useState(null);
  const [tab, setTab] = useState("Comparison & Timeline");
  const [allowRandom, setAllowRandom] = useState(false);
  const [confirmDispatch, setConfirmDispatch] = useState(false);

  const twinState = useApi((s) => get("/twin/state", s), []);
  const twinSched = useApi((s) => get("/twin/schedule", s), []);
  const carbonCfg = useApi((s) => get("/carbon/config", s), []);

  const run = useAction(async () => {
    const wErr = validateWeights(w);
    if (wErr) throw new Error(wErr);
    const payload = scenarioPayload(scenario);
    if (!payload || !payload.jobs.length) throw new Error("Generate a valid production scenario first.");
    const res = await post("/scheduling/compare", { scenario: payload, weights: cleanWeights(w) });
    shared.schedulingCompare = res;
    setCompareData(res);
    setSelectedJob(null);
    return res;
  });

  const g = useAction(async () => {
    const err = validateGenForm(gen);
    if (err) {
      setFormErr(err);
      throw new Error(err);
    }
    setFormErr(null);
    const s = await post("/scheduling/generate", {
      seed: Number(gen.seed),
      n_jobs: Number(gen.n_jobs),
      n_machines: Number(gen.n_machines),
      risk_source: gen.risk_source,
      source: gen.source,
      use_forecast: Boolean(gen.use_forecast),
      demand_limit_kw: gen.demand_limit_kw === "" ? null : Number(gen.demand_limit_kw),
      peak_penalty_weight: Number(gen.peak_penalty_weight),
    });
    shared.scenario = s;
    shared.scenarioForm = { ...gen };
    shared.schedulingCompare = null;
    shared.optimizationResult = null;
    shared.selectedPolicy = "FIFO";
    setScenario(s);
    setGenSig(formSig(gen));
    setCompareData(null);
    setView("FIFO");
    setSelectedJob(null);
    setConfirmDispatch(false);
    run.reset();
    disp.reset();
    twinState.reload();
    return s;
  });

  const refCarb = useAction(async () => {
    const payload = scenarioPayload(scenario);
    if (!payload) throw new Error("Generate a scenario first.");
    const s = await post("/scheduling/refresh-carbon", payload);
    shared.scenario = s;
    shared.schedulingCompare = null;
    shared.optimizationResult = null;
    setScenario(s);
    setCompareData(null);
    setSelectedJob(null);
    run.reset();
    disp.reset();
    carbonCfg.reload();
    return s;
  });

  const disp = useAction(async (policyRun) => {
    const payload = scenarioPayload(scenario);
    if (!payload) throw new Error("No scenario available.");
    const res = await post("/twin/dispatch-schedule", {
      scenario: payload,
      assignments: policyRun.assignments,
      policy: policyRun.policy,
      candidate_id: policyRun.policy,
      planned_metrics: policyRun.metrics,
      allow_random_arrivals: allowRandom,
    });
    setConfirmDispatch(false);
    twinState.reload();
    twinSched.reload();
    return res;
  });

  const ts = twinState.data;
  const tSched = twinSched.data;
  const activeFactor = carbonCfg.data?.active?.factor_kg_per_kwh;
  const isTwin = scenario?.source === "twin";
  const isFresh = Boolean(
    isTwin && ts
    && scenario.twin_session_id === ts.session_id
    && scenario.twin_revision === ts.revision
    && scenario.twin_step === ts.step,
  );
  const configDirty = Boolean(scenario && genSig && formSig(gen) !== genSig);
  const carbonStale = Boolean(
    scenario && Number.isFinite(activeFactor)
    && Math.abs(Number(scenario.factor_kg_per_kwh) - Number(activeFactor)) > 1e-6,
  );

  const runs = Array.isArray(compareData?.runs) ? compareData.runs : null;
  const shown = runs && runs.length ? runs.find((r) => r.policy === view) || runs[0] : null;
  const fifo = runs && runs.length ? runs.find((r) => r.policy === "FIFO") || runs[0] : null;

  const twinMachineSummary = useMemo(() => {
    if (!ts?.machines) return null;
    const ms = ts.machines;
    return {
      total: ms.length,
      idle: ms.filter((m) => m.status === "IDLE").length,
      running: ms.filter((m) => m.status === "RUNNING").length,
      failed: ms.filter((m) => m.status === "FAILED").length,
      maintenance: ms.filter((m) => m.status === "MAINTENANCE").length,
      queued: ts.job_queue?.length ?? 0,
    };
  }, [ts]);

  const filteredJobs = useMemo(() => {
    if (!scenario?.jobs) return [];
    let list = scenario.jobs.map((j, idx) => ({ ...j, __idx: idx }));
    if (jobFilter === "Twin queue") list = list.filter((j) => j.origin === "twin_queue");
    else if (jobFilter === "Benchmark") list = list.filter((j) => j.origin !== "twin_queue");
    else if (jobFilter === "Higher risk (>=0.4)") list = list.filter((j) => Number(j.risk) >= 0.4);
    else if (jobFilter === "Early deadline (<=12h)") list = list.filter((j) => Number(j.deadline_h) <= 12);

    if (jobSort === "deadline") list.sort((a, b) => a.deadline_h - b.deadline_h || a.__idx - b.__idx);
    else if (jobSort === "risk") list.sort((a, b) => b.risk - a.risk || a.__idx - b.__idx);
    else if (jobSort === "power") list.sort((a, b) => b.power_kw - a.power_kw || a.__idx - b.__idx);
    else if (jobSort === "duration") list.sort((a, b) => b.duration_h - a.duration_h || a.__idx - b.__idx);
    return list;
  }, [scenario, jobFilter, jobSort]);

  const bestByMetric = useMemo(() => {
    if (!runs?.length) return null;
    const pick = (fn) => runs.reduce((a, b) => (fn(b) < fn(a) ? b : a), runs[0]);
    return {
      makespan: pick((r) => r.metrics.makespan_h),
      cost: pick((r) => r.metrics.total_cost),
      emissions: pick((r) => r.metrics.total_emissions_kg),
      risk: pick((r) => r.metrics.risk_exposure),
      peak: pick((r) => r.metrics.peak_combined_kw),
      tardiness: pick((r) => r.metrics.total_tardiness_h),
    };
  }, [runs]);

  const demandSeries = useMemo(
    () => (shown ? buildDemandSeries(scenario, shown.assignments, shown.metrics.makespan_h) : null),
    [scenario, shown],
  );

  const recommendations = useMemo(
    () => buildRecommendations({ runs, shown, scenario, isTwin, isFresh, carbonStale }),
    [runs, shown, scenario, isTwin, isFresh, carbonStale],
  );

  const selectPolicy = (p) => {
    setView(p);
    shared.selectedPolicy = p;
    setSelectedJob(null);
    setConfirmDispatch(false);
  };

  return (
    <Page
      title="Production Scheduling"
      sub="Plan production jobs across machines, compare five heuristic scheduling policies on identical inputs, inspect demand & sustainability trade-offs, and dispatch Twin-derived schedules."
      actions={(
        <>
          <a className="btn secondary sm" href="#/optimization">Joint Optimization →</a>
          <a className="btn ghost sm" href="#/twin">Digital Twin</a>
        </>
      )}
    >
      {/* 1. Planning Context */}
      <SectionHeader
        title="Planning Context"
        sub="Live Digital Twin factory snapshot & active global sustainability configuration."
        right={<Tag kind={scenario ? (isTwin ? "Simulated" : "Assumed") : "Simulated"} />}
      />
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <KpiCard
          label="Digital Twin Step"
          tag="Simulated"
          value={ts ? `Step ${ts.step}` : (twinState.loading ? "…" : "Unavailable")}
          sub={twinMachineSummary
            ? `${twinMachineSummary.total} machines (${twinMachineSummary.idle} idle, ${twinMachineSummary.running} running)`
            : "Simulated factory status"}
        />
        <KpiCard
          label="Twin Machine Health & Queue"
          tag="Simulated"
          value={twinMachineSummary ? `${twinMachineSummary.queued} queued` : "—"}
          sub={twinMachineSummary
            ? `${twinMachineSummary.failed} failed · ${twinMachineSummary.maintenance} maintenance`
            : "Requires Twin connection"}
          tone={twinMachineSummary?.failed > 0 ? "amber" : undefined}
        />
        <KpiCard
          label="Active Carbon Factor"
          tag="Assumed"
          value={Number.isFinite(activeFactor) ? `${fmt(activeFactor, 4)} kg/kWh` : "—"}
          sub={carbonCfg.data ? `Profile: ${carbonCfg.data.active_id}` : "Global Module 3 setting"}
        />
        <KpiCard
          label="Dispatched Twin Schedule"
          tag="Simulated"
          value={tSched?.active ? `${tSched.policy}` : "None active"}
          sub={tSched?.active
            ? `${tSched.actual?.completed_jobs ?? 0}/${tSched.jobs?.length ?? 0} done · mode: ${tSched.execution_mode}`
            : "Horizon slot limit: 600h"}
          tone={tSched?.active ? "blue" : undefined}
        />
      </div>

      {ts && ts.step === 0 && !tSched?.active && (
        <AlertCard
          severity="info"
          title="Digital Twin is at Step 0 (initial state)"
          detail="Standalone benchmark planning is ready right now. You can also step the Digital Twin first to generate machine wear, sensor readings, and queued jobs."
          action={<a className="btn secondary sm" href="#/twin">Open Digital Twin →</a>}
        />
      )}

      {/* 2. Production Scenario Configuration */}
      <Card
        title="1. Production Scenario Configuration"
        subtitle="Configure scenario source, job count, sustainability assumptions, and advanced risk parameters."
        tag={gen.source === "twin" ? "Simulated" : "Assumed"}
      >
        <div className="sec-head" style={{ marginTop: 0 }}>
          <h2 style={{ fontSize: 13 }}>Basic Configuration</h2>
        </div>
        <div className="row">
          <Select
            label="Scenario source"
            value={gen.source}
            onChange={(v) => setGen({ ...gen, source: v })}
            options={[
              { value: "benchmark", label: "Standalone Benchmark (identical machines)" },
              { value: "twin", label: "Current Digital Twin Snapshot" },
            ]}
          />
          <NumInput label="Production jobs (1–60)" value={gen.n_jobs} min={1} max={60} step={1}
            onChange={(v) => setGen({ ...gen, n_jobs: v })} />
          {gen.source === "benchmark" && (
            <NumInput label="Machines (1–50)" value={gen.n_machines} min={1} max={50} step={1}
              onChange={(v) => setGen({ ...gen, n_machines: v })} />
          )}
          <NumInput label="Random seed" value={gen.seed} step={1}
            onChange={(v) => setGen({ ...gen, seed: v })} />
          <Field label="Planning horizon">
            <input type="text" readOnly value="Up to 600h slots" style={{ width: 135, background: "#f8fafc", color: "#526071" }} />
          </Field>
        </div>

        <div className="sec-head" style={{ marginTop: 12 }}>
          <h2 style={{ fontSize: 13 }}>
            Sustainability Configuration{" "}
            <TooltipHint text="Soft demand-limit penalty guides slot tie-breaking/scoring in scheduling; hard feasibility filtering (max tardiness, max peak kW) is applied in Joint Optimization." />
          </h2>
        </div>
        <div className="row">
          <Field label="Forecast-aware background (24h steel)">
            <label style={{ display: "flex", alignItems: "center", gap: 6, height: 34, fontSize: 13 }}>
              <input type="checkbox" checked={gen.use_forecast} onChange={(e) => setGen({ ...gen, use_forecast: e.target.checked })} style={{ width: 17, height: 17 }} />
              <span>Include 24h benchmark forecast</span>
            </label>
          </Field>
          <NumInput label="Soft demand limit kW (optional)" value={gen.demand_limit_kw} min={1}
            onChange={(v) => setGen({ ...gen, demand_limit_kw: v })} />
          <NumInput label="Peak penalty weight" value={gen.peak_penalty_weight} min={0} step={0.25}
            onChange={(v) => setGen({ ...gen, peak_penalty_weight: v })} />
          <Field label="Active carbon factor">
            <input type="text" readOnly value={Number.isFinite(activeFactor) ? `${fmt(activeFactor, 4)} kg/kWh` : "From Module 3"} style={{ width: 145, background: "#f8fafc", color: "#526071" }} />
          </Field>
        </div>

        <div style={{ marginTop: 10 }}>
          <CollapsibleSection
            title="Advanced Configuration"
            summary="Job risk source & COMBINED heuristic weights"
          >
            <div className="row">
              <Select
                label="Job risk source"
                value={gen.risk_source}
                onChange={(v) => setGen({ ...gen, risk_source: v })}
                options={[
                  { value: "m1_benchmark", label: "Module 1 model on sampled AI4I rows" },
                  { value: "random_assumed", label: "Random (assumed uniform 0–0.6)" },
                ]}
              />
              {[["time", "COMBINED: time"], ["cost", "cost"], ["carbon", "carbon"], ["risk", "risk"]].map(([k, l]) => (
                <NumInput key={k} label={`${l} weight`} value={w[k]} min={0} step={0.25}
                  onChange={(v) => setW({ ...w, [k]: v })} />
              ))}
            </div>
            <p className="muted" style={{ marginBottom: 0 }}>
              Note: Soft demand limits prefer feasible slots during scheduling without rejecting a schedule; hard peak/tardiness constraints are enforced in Joint Optimization.
            </p>
          </CollapsibleSection>
        </div>

        <div className="row" style={{ marginTop: 12 }}>
          <Button variant="primary" loading={g.loading} disabled={g.loading || refCarb.loading} onClick={() => g.run()}>
            {scenario ? "Regenerate Scenario" : "Generate Scenario"}
          </Button>
          {scenario && (
            <Button variant="secondary" loading={refCarb.loading} disabled={refCarb.loading || g.loading} onClick={() => refCarb.run()}>
              Refresh Carbon Snapshot
            </Button>
          )}
          <Busy on={g.loading} text="Generating scenario…" />
        </div>
        <ErrorNote error={formErr || g.error || refCarb.error} />

        {configDirty && (
          <div className="notice warn" style={{ marginTop: 10 }}>
            <b>Configuration edited:</b> Scenario parameters changed since the current scenario was generated. Click <b>Regenerate Scenario</b> to apply your edits; results below still reflect the earlier scenario.
          </div>
        )}
        {carbonStale && (
          <div className="notice warn" style={{ marginTop: 10 }}>
            <b>Carbon snapshot differs:</b> Global carbon factor is now <b>{fmt(activeFactor, 4)}</b> kg CO2/kWh, while this scenario uses <b>{fmt(scenario.factor_kg_per_kwh, 4)}</b> kg CO2/kWh. Click <b>Refresh Carbon Snapshot</b> to update explicitly.
          </div>
        )}

        {scenario && (
          <div className="notice info" style={{ marginTop: 10 }}>
            <b>Scenario Provenance ({isTwin ? "Digital Twin Snapshot" : "Standalone Benchmark"}):</b>{" "}
            {scenario.labels?.machines || scenario.source} · {scenario.labels?.jobs} · {scenario.labels?.risk}.{" "}
            {scenario.time_origin_note && <>{scenario.time_origin_note} </>}
            {scenario.background_load_kw
              ? `Background demand: 24h steel benchmark forecast (${scenario.background_load_fallback}).`
              : "Background demand: none (jobs only)."}
            {" "}Snapshot factor: <b className="mono">{fmt(scenario.factor_kg_per_kwh, 4)}</b> kg CO2/kWh.
          </div>
        )}
      </Card>

      {!scenario ? (
        <EmptyState
          title="No production scenario generated yet"
          detail="Choose Standalone Benchmark or Current Digital Twin above and click Generate Scenario to inspect machines, job queue, and scheduling policies."
        />
      ) : (
        <>
          {/* 3. Machine Availability & 4. Production Job Queue */}
          <div className="grid g2">
            <Card
              title="Machine Availability & Health"
              tag={isTwin ? "Simulated" : "Assumed"}
              subtitle={isTwin
                ? `Snapshot at Twin step ${scenario.twin_step} (rev ${scenario.twin_revision}). Unavailable or blocked machines cannot receive jobs during blocked slots.`
                : "Identical benchmark machines (initially idle at slot 0, risk unknown)."}
            >
              {isTwin && !isFresh && ts && (
                <div className="notice warn" style={{ marginBottom: 8 }}>
                  <b>Snapshot stale:</b> Twin has moved to step {ts.step} (rev {ts.revision}). Regenerate scenario before dispatching.
                </div>
              )}
              <Table
                maxHeight={220}
                columns={[
                  { key: "id", label: "Machine", render: (m) => <b>{m.id}</b> },
                  { key: "status", label: "Status", render: (m) => <StatusBadge status={m.status} /> },
                  { key: "avail", label: "Avail. h", num: true, render: (m) => m.available_from_h },
                  {
                    key: "blk",
                    label: "Blocked intervals",
                    render: (m) => (m.blocked_intervals?.length ? m.blocked_intervals.map(([a, b]) => `${a}–${b}h`).join(", ") : "None"),
                  },
                  {
                    key: "risk",
                    label: "Machine risk",
                    num: true,
                    render: (m) => (m.risk_score === null || m.risk_score === undefined ? <span className="muted">Unknown</span> : fmt(m.risk_score, 3)),
                  },
                  { key: "prov", label: "Provenance", render: (m) => <span className="muted" style={{ fontSize: 12 }}>{m.risk_provenance}</span> },
                ]}
                rows={scenario.machines || []}
              />
              <p className="muted" style={{ marginBottom: 0 }}>
                Unknown machine risk is never coerced to 0.0; when both known and unknown risks exist, the scheduler applies an assumed conservative penalty (<span className="mono">max(0.5, mean known)</span>) rather than a measured failure probability.
              </p>
            </Card>

            <Card
              title={`Production Job Queue (${filteredJobs.length}/${scenario.jobs.length})`}
              tag={scenario.risk_source === "m1_benchmark" ? "Predicted" : "Assumed"}
              subtitle="Job-level risk is sampled separately from machine-level risk. Energy = Power × Duration."
              right={(
                <Select
                  label="Sort"
                  value={jobSort}
                  onChange={setJobSort}
                  options={[
                    { value: "default", label: "Queue order" },
                    { value: "deadline", label: "Earliest deadline" },
                    { value: "risk", label: "Highest job risk" },
                    { value: "power", label: "Highest power kW" },
                    { value: "duration", label: "Longest duration" },
                  ]}
                />
              )}
            >
              <div className="filter-pills" style={{ marginBottom: 8 }}>
                {["All", "Twin queue", "Benchmark", "Higher risk (>=0.4)", "Early deadline (<=12h)"].map((f) => (
                  <button key={f} type="button" className={`filter-pill${jobFilter === f ? " on" : ""}`} onClick={() => setJobFilter(f)}>
                    {f}
                  </button>
                ))}
              </div>
              <Table
                maxHeight={220}
                columns={[
                  { key: "id", label: "Job", render: (j) => <b>{j.id}</b> },
                  { key: "duration_h", label: "Dur h", num: true },
                  { key: "deadline_h", label: "DL h", num: true },
                  { key: "power_kw", label: "Power kW", num: true, render: (j) => fmt(j.power_kw, 1) },
                  { key: "energy", label: "Energy kWh", num: true, render: (j) => fmt(j.power_kw * j.duration_h, 1) },
                  {
                    key: "risk",
                    label: "Job risk",
                    num: true,
                    render: (j) => (
                      <span style={{ color: j.risk >= 0.4 ? "var(--amber)" : "inherit", fontWeight: j.risk >= 0.4 ? 700 : 400 }}>
                        {fmt(j.risk, 3)}
                      </span>
                    ),
                  },
                  { key: "origin", label: "Origin", render: (j) => <span className="muted" style={{ fontSize: 12 }}>{j.origin || "scenario"}</span> },
                ]}
                rows={filteredJobs}
              />
            </Card>
          </div>

          {/* 5. Scheduling Policy Selection */}
          <Card
            title="2. Scheduling Policy Selection"
            subtitle="All five policies are deterministic heuristic scheduling methods evaluated on identical scenario inputs. None guarantees a global optimum."
            right={(
              <div className="row">
                <Button variant="primary" loading={run.loading} disabled={run.loading || g.loading} onClick={() => run.run()}>
                  {runs ? "Re-run All 5 Policies" : "Evaluate All 5 Policies"}
                </Button>
                <Busy on={run.loading} text="Evaluating policies…" />
              </div>
            )}
          >
            <div className="policy-grid">
              {POLICY_META.map((p) => {
                const active = view === p.id;
                const r = runs?.find((x) => x.policy === p.id);
                return (
                  <button key={p.id} type="button" className={`policy-card${active ? " on" : ""}`} onClick={() => selectPolicy(p.id)}>
                    <div className="p-title">
                      <span>{p.title}</span>
                      {r && <span className="mono" style={{ fontSize: 11, color: "var(--accent-hover)" }}>{r.metrics.makespan_h}h</span>}
                    </div>
                    <div className="p-desc">{p.objective}</div>
                    <div className="p-tradeoff"><b>Useful:</b> {p.whenUseful}</div>
                    <div className="p-tradeoff"><b>Trade-off:</b> {p.tradeoff}</div>
                  </button>
                );
              })}
            </div>
            <ErrorNote error={run.error} />
          </Card>

          {/* 6. Results Overview, Comparison, Timeline, Demand, Recommendations & Dispatch */}
          {runs && shown && (
            <>
              <SectionHeader
                title={`Scheduling Results — ${shown.policy}`}
                sub={`${shown.rule} (Illustrative model currency units for cost; risk exposure is not a failure probability.)`}
                right={<Tag kind="Calculated" />}
              />
              <div className="grid g4" style={{ marginBottom: 14 }}>
                <KpiCard label="Makespan" tag="Calculated" value={`${fmt(shown.metrics.makespan_h, 0)} h`}
                  sub={`Tardiness: ${fmt(shown.metrics.total_tardiness_h, 0)} h (${shown.metrics.late_jobs} late)`}
                  tone={shown.metrics.late_jobs > 0 ? "amber" : "green"} />
                <KpiCard label="Estimated Operating Cost" tag="Assumed" value={fmt(shown.metrics.total_cost, 2)}
                  sub="Illustrative tariff units (24h profile)"
                  hint="Calculated from job power, duration, base price, and 24h tariff multipliers. Not a verified utility invoice." />
                <KpiCard label="Estimated Carbon Emissions" tag="Calculated" value={`${fmt(shown.metrics.total_emissions_kg, 2)} kg CO2`}
                  sub={`Scheduled energy: ${fmt(shown.metrics.total_energy_kwh, 1)} kWh`} />
                <KpiCard label="Combined Peak Demand" tag="Calculated" value={`${fmt(shown.metrics.peak_combined_kw, 1)} kW`}
                  sub={shown.metrics.demand_limit_kw
                    ? `Limit ${shown.metrics.demand_limit_kw} kW · ${shown.metrics.demand_violation_hours}h over`
                    : `Utilization ${fmt(shown.metrics.utilization * 100, 1)}%`}
                  tone={shown.metrics.demand_limit_exceeded ? "red" : undefined} />
              </div>
              <div className="grid g4" style={{ marginBottom: 14 }}>
                <KpiCard label="Job Risk Exposure" tag="Calculated" value={fmt(shown.metrics.job_risk_exposure, 2)}
                  sub="Sum of job_risk × completion_h"
                  hint="Modeled risk indicator exposure, not a calibrated probability of machine failure." />
                <KpiCard label="Known Machine Risk Exp." tag="Calculated"
                  value={shown.metrics.machine_risk_exposure === null ? "Unknown" : fmt(shown.metrics.machine_risk_exposure, 2)}
                  unavailable={shown.metrics.machine_risk_exposure === null}
                  sub="Sum of known machine_risk × duration_h" />
                <KpiCard label="Unknown-Risk Penalty" tag="Assumed" value={fmt(shown.metrics.unknown_machine_risk_penalty, 2)}
                  sub={`${shown.metrics.unknown_machine_risk_jobs} job(s) on unknown-risk machines`} />
                <KpiCard label="Machine Utilization" tag="Calculated" value={`${fmt(shown.metrics.utilization * 100, 1)}%`}
                  sub={`Scheduled-only peak: ${fmt(shown.metrics.peak_scheduled_kw, 1)} kW`} />
              </div>

              <Tabs
                tabs={["Comparison & Timeline", "Demand & Sustainability", "Recommendations & Dispatch"]}
                value={tab}
                onChange={setTab}
              />

              {tab === "Comparison & Timeline" && (
                <>
                  <Card
                    title="Policy Comparison vs FIFO Baseline"
                    subtitle="All policies evaluated on identical inputs. Zero-valued FIFO metrics show '—' for percentage change. No single overall winner is claimed."
                    tag="Calculated"
                  >
                    {bestByMetric && (
                      <div className="kv-grid" style={{ marginBottom: 12 }}>
                        <div className="kv-item"><div className="k">Shortest Makespan</div><div className="v">{bestByMetric.makespan.policy} ({bestByMetric.makespan.metrics.makespan_h}h)</div></div>
                        <div className="kv-item"><div className="k">Lowest Est. Cost</div><div className="v">{bestByMetric.cost.policy} ({fmt(bestByMetric.cost.metrics.total_cost, 1)})</div></div>
                        <div className="kv-item"><div className="k">Lowest CO2</div><div className="v">{bestByMetric.emissions.policy} ({fmt(bestByMetric.emissions.metrics.total_emissions_kg, 1)} kg)</div></div>
                        <div className="kv-item"><div className="k">Lowest Risk Exp.</div><div className="v">{bestByMetric.risk.policy} ({fmt(bestByMetric.risk.metrics.risk_exposure, 2)})</div></div>
                        <div className="kv-item"><div className="k">Lowest Peak kW</div><div className="v">{bestByMetric.peak.policy} ({fmt(bestByMetric.peak.metrics.peak_combined_kw, 1)})</div></div>
                      </div>
                    )}
                    <Table
                      columns={[
                        {
                          key: "policy",
                          label: "Policy",
                          render: (r) => (
                            <button type="button" className={`ghost sm`} style={{ fontWeight: r.policy === view ? 700 : 500, padding: "2px 6px" }} onClick={() => selectPolicy(r.policy)}>
                              {r.policy}{r.policy === view ? " ✓" : ""}
                            </button>
                          ),
                        },
                        { key: "mk", label: "Makespan h", num: true, render: (r) => fmt(r.metrics.makespan_h, 0) },
                        { key: "td", label: "Tardiness h", num: true, render: (r) => fmt(r.metrics.total_tardiness_h, 0) },
                        { key: "cost", label: "Est. Cost", num: true, render: (r) => fmt(r.metrics.total_cost, 2) },
                        {
                          key: "cp",
                          label: "Cost vs FIFO",
                          num: true,
                          render: (r) => {
                            const d = r.vs_fifo_pct.total_cost;
                            return <span className={d < 0 ? "pos" : d > 0 ? "neg" : ""}>{pct(d)}</span>;
                          },
                        },
                        { key: "em", label: "CO2 kg", num: true, render: (r) => fmt(r.metrics.total_emissions_kg, 2) },
                        {
                          key: "ep",
                          label: "CO2 vs FIFO",
                          num: true,
                          render: (r) => {
                            const d = r.vs_fifo_pct.total_emissions_kg;
                            return <span className={d < 0 ? "pos" : d > 0 ? "neg" : ""}>{pct(d)}</span>;
                          },
                        },
                        { key: "rk", label: "Job Risk", num: true, render: (r) => fmt(r.metrics.job_risk_exposure, 2) },
                        { key: "mrk", label: "Mach Risk", num: true, render: (r) => (r.metrics.machine_risk_exposure === null ? "Unknown" : fmt(r.metrics.machine_risk_exposure, 2)) },
                        { key: "pk", label: "Peak kW", num: true, render: (r) => fmt(r.metrics.peak_combined_kw, 1) },
                      ]}
                      rows={runs}
                    />
                  </Card>

                  <div className="grid g2">
                    <ChartContainer title="Cost and Emissions by Policy" tag="Calculated">
                      <BarChart
                        labels={runs.map((r) => r.policy.replace("_AWARE", ""))}
                        series={[
                          { name: "Est. Cost", values: runs.map((r) => r.metrics.total_cost), color: "#d97706" },
                          { name: "kg CO2", values: runs.map((r) => r.metrics.total_emissions_kg), color: "#0e9384" },
                        ]}
                      />
                    </ChartContainer>
                    <ChartContainer title="Makespan and Combined Peak Demand" tag="Calculated">
                      <BarChart
                        labels={runs.map((r) => r.policy.replace("_AWARE", ""))}
                        series={[
                          { name: "Makespan (h)", values: runs.map((r) => r.metrics.makespan_h), color: "#1d4ed8" },
                          { name: "Peak Combined (kW)", values: runs.map((r) => r.metrics.peak_combined_kw), color: "#6d28d9" },
                        ]}
                      />
                    </ChartContainer>
                  </div>

                  <Card
                    title={`Interactive Production Timeline (${shown.policy})`}
                    subtitle="Hover or click any job bar to inspect exact timing, energy, cost, emissions, and risk."
                    tag="Simulated"
                    right={<Select label="Inspect policy" value={view} onChange={selectPolicy} options={runs.map((r) => r.policy)} />}
                  >
                    <Gantt
                      assignments={shown.assignments}
                      machines={scenario.n_machines}
                      machineList={scenario.machines}
                      makespan={shown.metrics.makespan_h}
                      startHour={scenario.start_hour ?? 0}
                      onSelectJob={setSelectedJob}
                      selectedJobId={selectedJob?.job_id}
                    />
                    {selectedJob && (
                      <div className="confirm-box">
                        <div className="card-head" style={{ marginBottom: 6 }}>
                          <h2 style={{ fontSize: 13 }}>Selected Job: <span className="mono">{selectedJob.job_id}</span></h2>
                          <button type="button" className="ghost sm" onClick={() => setSelectedJob(null)}>Close</button>
                        </div>
                        <div className="kv-grid">
                          <div className="kv-item"><div className="k">Machine</div><div className="v">{selectedJob.machine_id || `M${selectedJob.machine}`}</div></div>
                          <div className="kv-item"><div className="k">Window</div><div className="v">{selectedJob.start}h → {selectedJob.end}h</div></div>
                          <div className="kv-item"><div className="k">Duration / DL</div><div className="v">{selectedJob.duration_h}h / {selectedJob.deadline_h}h</div></div>
                          <div className="kv-item"><div className="k">Energy</div><div className="v">{fmt(selectedJob.energy_kwh, 1)} kWh</div></div>
                          <div className="kv-item"><div className="k">Est. Cost</div><div className="v">{fmt(selectedJob.cost, 2)}</div></div>
                          <div className="kv-item"><div className="k">Est. CO2</div><div className="v">{fmt(selectedJob.emissions_kg, 2)} kg</div></div>
                          <div className="kv-item"><div className="k">Job Risk</div><div className="v">{fmt(selectedJob.risk, 3)}</div></div>
                          <div className="kv-item"><div className="k">Status</div><div className="v">{selectedJob.on_time ? "On time" : `Late (+${selectedJob.tardiness}h)`}</div></div>
                        </div>
                      </div>
                    )}
                    {shown.infeasible?.length > 0 && (
                      <div className="notice err" style={{ marginTop: 10 }}>
                        {shown.infeasible.map((i) => `${i.job_id}: ${i.reason}`).join(" · ")}
                      </div>
                    )}
                  </Card>
                </>
              )}

              {tab === "Demand & Sustainability" && (
                <Card
                  title={`Hourly Power Demand Profile (${shown.policy})`}
                  subtitle="Power (kW) per hourly slot vs total energy (kWh). Background forecast uses the 24h historical steel benchmark indexed from start_hour."
                  tag={scenario.background_load_kw ? "Predicted" : "Calculated"}
                >
                  {demandSeries && (
                    <LineChart
                      x={demandSeries.hours.map((t) => `${t}h`)}
                      xFormat={(v) => String(v)}
                      yLabel="Power (kW)"
                      threshold={shown.metrics.demand_limit_kw ? { value: shown.metrics.demand_limit_kw, label: `Soft limit (${shown.metrics.demand_limit_kw} kW)`, color: "#b91c1c" } : undefined}
                      series={[
                        ...(demandSeries.bgVals ? [{ name: "Background (24h steel forecast)", values: demandSeries.bgVals, color: "#64748b", dashed: true }] : []),
                        { name: "Scheduled production (kW)", values: demandSeries.sched, color: "#1d4ed8" },
                        { name: "Combined modeled (kW)", values: demandSeries.combined, color: "#0d9488" },
                      ]}
                    />
                  )}
                  {shown.fallback_note && (
                    <div className="notice warn" style={{ marginTop: 10 }}>
                      <b>Cyclic forecast fallback ({shown.metrics.fallback_hours_used}h):</b> {shown.fallback_note}
                    </div>
                  )}
                  {shown.demand_violations?.length > 0 ? (
                    <div style={{ marginTop: 10 }}>
                      <div className="notice err" style={{ marginBottom: 8 }}>
                        Soft demand limit ({shown.metrics.demand_limit_kw} kW) exceeded in {shown.demand_violations.length} hour(s). Schedule remains valid under soft penalty; use Joint Optimization for hard peak limits.
                      </div>
                      <Table
                        maxHeight={180}
                        columns={[
                          { key: "hour", label: "Slot h", num: true },
                          { key: "hour_of_day", label: "Hour of day", num: true, render: (v) => `${String(v.hour_of_day).padStart(2, "0")}:00` },
                          { key: "background_kw", label: "Background kW", num: true, render: (v) => fmt(v.background_kw, 1) },
                          { key: "scheduled_kw", label: "Scheduled kW", num: true, render: (v) => fmt(v.scheduled_kw, 1) },
                          { key: "combined_kw", label: "Combined kW", num: true, render: (v) => fmt(v.combined_kw, 1) },
                          { key: "excess_kw", label: "Excess kW", num: true, render: (v) => fmt(v.excess_kw, 1) },
                        ]}
                        rows={shown.demand_violations}
                      />
                    </div>
                  ) : (
                    <p className="muted" style={{ marginBottom: 0 }}>
                      {shown.metrics.demand_limit_kw
                        ? `All ${shown.metrics.makespan_h} hours stay within the ${shown.metrics.demand_limit_kw} kW soft demand limit.`
                        : "No demand limit configured. Add one under Sustainability Configuration to highlight peak violations."}
                    </p>
                  )}
                </Card>
              )}

              {tab === "Recommendations & Dispatch" && (
                <div className="grid g2">
                  <Card title="Operational Recommendations" subtitle="Deterministic rules derived from the evaluated comparison results." tag="Calculated">
                    {recommendations.length === 0 ? (
                      <EmptyState title="No critical issues detected" detail="All evaluated metrics are within configured thresholds." />
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {recommendations.map((rec, i) => (
                          <RecommendationCard key={i} {...rec} />
                        ))}
                      </div>
                    )}
                  </Card>

                  <Card
                    title={`Dispatch ${shown.policy} to Digital Twin`}
                    subtitle="Initiates scheduled execution inside the simulated factory (no physical machinery is controlled)."
                    tag="Simulated"
                  >
                    {!isTwin ? (
                      <div className="notice warn">
                        <b>Benchmark scenario cannot be dispatched:</b> Change Scenario source to <b>Current Digital Twin Snapshot</b> and regenerate to bind assignments to live Twin machines.
                      </div>
                    ) : !isFresh ? (
                      <div className="notice warn">
                        <b>Stale Digital Twin snapshot:</b> Scenario was captured at step {scenario.twin_step} (rev {scenario.twin_revision}), while Twin is now at step {ts?.step} (rev {ts?.revision}). Regenerate the scenario before dispatching.
                        <div style={{ marginTop: 8 }}>
                          <Button variant="secondary" size="sm" onClick={() => g.run()} loading={g.loading}>Regenerate Fresh Snapshot</Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="kv-grid" style={{ marginBottom: 10 }}>
                          <div className="kv-item"><div className="k">Policy</div><div className="v">{shown.policy}</div></div>
                          <div className="kv-item"><div className="k">Jobs / Machines</div><div className="v">{shown.assignments.length} / {scenario.n_machines}</div></div>
                          <div className="kv-item"><div className="k">Planned Makespan</div><div className="v">{shown.metrics.makespan_h} h</div></div>
                          <div className="kv-item"><div className="k">Est. Energy / CO2</div><div className="v">{fmt(shown.metrics.total_energy_kwh, 0)} kWh / {fmt(shown.metrics.total_emissions_kg, 0)} kg</div></div>
                        </div>
                        <Field label="Allow random Poisson arrivals during execution">
                          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                            <input type="checkbox" checked={allowRandom} onChange={(e) => setAllowRandom(e.target.checked)} style={{ width: 17, height: 17 }} />
                            <span>Permit stochastic arrivals alongside dispatched jobs</span>
                          </label>
                        </Field>
                        {!confirmDispatch ? (
                          <div className="row" style={{ marginTop: 10 }}>
                            <Button variant="primary" disabled={disp.loading || Boolean(disp.data)} onClick={() => setConfirmDispatch(true)}>
                              {disp.data ? "Dispatched" : `Review & Dispatch ${shown.policy}`}
                            </Button>
                            <a className="btn secondary" href="#/optimization">Optimize Weights First →</a>
                          </div>
                        ) : (
                          <div className="confirm-box">
                            <p style={{ marginTop: 0, fontSize: 13 }}>
                              <b>Confirm simulated dispatch:</b> Dispatch <b>{shown.policy}</b> ({shown.assignments.length} jobs, Twin step {ts.step}, rev {ts.revision}) to the Digital Twin?
                            </p>
                            <div className="row">
                              <Button variant="primary" size="sm" loading={disp.loading} onClick={() => disp.run(shown)}>Confirm Dispatch</Button>
                              <Button variant="ghost" size="sm" disabled={disp.loading} onClick={() => setConfirmDispatch(false)}>Cancel</Button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                    <ErrorNote error={disp.error} />
                    {disp.data?.schedule?.active && (
                      <div className="notice ok" style={{ marginTop: 10 }}>
                        Dispatched <b>{disp.data.schedule.candidate_id}</b> (dispatch {disp.data.schedule.dispatch_id}, {disp.data.schedule.jobs.length} jobs).{" "}
                        <a href="#/twin"><b>Open Digital Twin to run &amp; monitor →</b></a>
                      </div>
                    )}
                  </Card>
                </div>
              )}
            </>
          )}
        </>
      )}
    </Page>
  );
}
