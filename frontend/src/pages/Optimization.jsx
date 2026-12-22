import React, { useMemo, useState } from "react";
import { get, post } from "../api.js";
import { shared, useAction, useApi } from "../hooks.js";
import { fmt, pct } from "../format.js";
import {
  AlertCard, Busy, Button, Card, ChartContainer, EmptyState, ErrorNote,
  Field, KpiCard, NumInput, Page, SectionHeader, Select, StatusBadge,
  Table, Tabs, Tag, TooltipHint,
} from "../components/ui.jsx";
import { Scatter } from "../components/charts.jsx";
import { scenarioPayload } from "./Scheduling.jsx";

const OBJ = [
  ["makespan", "Production speed (Makespan h)", "Makespan (h)"],
  ["cost", "Operating cost (model units)", "Est. Cost"],
  ["emissions", "Environmental impact (kg CO2)", "Emissions (kg CO2)"],
  ["risk", "Maintenance-related risk", "Risk exposure"],
];

const PRESETS = [
  { name: "Balanced", weights: { makespan: 1, cost: 1, emissions: 1, risk: 1 }, note: "Equal 25% weight on all four objectives." },
  { name: "Productivity-focused", weights: { makespan: 3, cost: 1, emissions: 1, risk: 1 }, note: "Prioritizes shorter makespan (50% / 16.7% / 16.7% / 16.7%)." },
  { name: "Cost-focused", weights: { makespan: 1, cost: 3, emissions: 1, risk: 1 }, note: "Prioritizes lower estimated operating cost." },
  { name: "Sustainability-focused", weights: { makespan: 1, cost: 1, emissions: 3, risk: 1 }, note: "Prioritizes lower estimated CO2 emissions." },
  { name: "Risk-focused", weights: { makespan: 1, cost: 1, emissions: 1, risk: 3 }, note: "Prioritizes lower modeled risk exposure." },
];

const AXIS_PRESETS = [
  { label: "Cost vs Carbon emissions", x: "cost", y: "emissions" },
  { label: "Makespan vs Carbon emissions", x: "makespan", y: "emissions" },
  { label: "Makespan vs Cost", x: "makespan", y: "cost" },
  { label: "Risk exposure vs Makespan", x: "risk", y: "makespan" },
];

function isFeasible(c, maxT, maxP) {
  if (maxT !== null && maxT !== undefined && c.metrics.total_tardiness_h > maxT) return false;
  if (maxP !== null && maxP !== undefined && c.metrics.peak_combined_kw > maxP) return false;
  return true;
}

function computeContributions(r) {
  if (!r?.selected || !Array.isArray(r.candidates)) return null;
  const feasible = r.candidates.filter((c) => isFeasible(c, r.max_tardiness_h, r.max_peak_kw));
  if (!feasible.length) return null;

  const keys = OBJ.map(([k]) => k);
  const rows = [];
  let sumContrib = 0;

  for (const [k, label] of OBJ) {
    const vals = feasible.map((c) => Number(c.objectives[k]));
    const selVal = Number(r.selected.objectives[k]);
    let normVal = 0;
    if (r.normalization === "minmax") {
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      normVal = hi - lo === 0 ? 0 : (selVal - lo) / (hi - lo);
    } else if (r.normalization === "zscore") {
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
      const std = Math.sqrt(variance);
      normVal = std === 0 ? 0 : (selVal - mean) / std;
    } else {
      return null;
    }
    const weight = Number(r.weights?.[k] ?? 0);
    const contrib = normVal * weight;
    sumContrib += contrib;
    rows.push({ key: k, label, raw: selVal, norm: normVal, weight, contrib });
  }

  if (Math.abs(sumContrib - Number(r.selected.score)) > 1e-4) {
    return null;
  }
  return { rows, sumContrib, feasibleCount: feasible.length };
}

export default function Optimization() {
  const [scenario, setScenario] = useState(() => shared.scenario);
  const [w, setW] = useState(() => shared.optimizationSettings?.w || { makespan: 1, cost: 1, emissions: 1, risk: 1 });
  const [norm, setNorm] = useState(() => shared.optimizationSettings?.norm || "minmax");
  const [maxT, setMaxT] = useState(() => shared.optimizationSettings?.maxT ?? "");
  const [maxPeak, setMaxPeak] = useState(() => shared.optimizationSettings?.maxPeak ?? "");
  const [allowRandom, setAllowRandom] = useState(false);
  const [ax, setAx] = useState({ x: "cost", y: "emissions" });
  const [r, setR] = useState(() => shared.optimizationResult);
  const [runSig, setRunSig] = useState(() => (shared.optimizationResult ? JSON.stringify(shared.optimizationSettings) : null));
  const [formErr, setFormErr] = useState(null);
  const [inspectedId, setInspectedId] = useState(null);
  const [candFilter, setCandFilter] = useState("All");
  const [confirmDispatch, setConfirmDispatch] = useState(false);
  const [tab, setTab] = useState("Decision & Explainability");

  const twinState = useApi((s) => get("/twin/state", s), []);
  const twinSched = useApi((s) => get("/twin/schedule", s), []);
  const carbonCfg = useApi((s) => get("/carbon/config", s), []);

  const currentSig = JSON.stringify({ w, norm, maxT, maxPeak });
  const settingsDirty = Boolean(r && runSig && currentSig !== runSig);

  const normalizedPreview = useMemo(() => {
    const nums = Object.fromEntries(OBJ.map(([k]) => [k, w[k] === "" ? 0 : Number(w[k])]));
    const sum = Object.values(nums).reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
    return {
      sum,
      weights: Object.fromEntries(OBJ.map(([k]) => [k, sum > 0 && Number.isFinite(nums[k]) ? nums[k] / sum : 0])),
    };
  }, [w]);

  const opt = useAction(async () => {
    const payload = scenarioPayload(scenario);
    if (!payload || !payload.jobs.length) throw new Error("Create a valid scenario in Production Scheduling first.");
    const weights = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v === "" ? 0 : Number(v)]));
    const wVals = Object.values(weights);
    if (wVals.some((v) => !Number.isFinite(v) || v < 0)) {
      const msg = "Objective weights must be finite numbers >= 0.";
      setFormErr(msg);
      throw new Error(msg);
    }
    if (wVals.reduce((a, b) => a + b, 0) <= 0) {
      const msg = "At least one objective weight must be greater than 0.";
      setFormErr(msg);
      throw new Error(msg);
    }
    if (maxT !== "" && (!Number.isFinite(Number(maxT)) || Number(maxT) < 0)) {
      const msg = "Max total tardiness (h) must be 0 or greater.";
      setFormErr(msg);
      throw new Error(msg);
    }
    if (maxPeak !== "" && (!Number.isFinite(Number(maxPeak)) || Number(maxPeak) <= 0)) {
      const msg = "Max combined peak demand (kW) must be greater than 0.";
      setFormErr(msg);
      throw new Error(msg);
    }
    setFormErr(null);

    const res = await post("/optimization/run", {
      scenario: payload,
      weights,
      normalization: norm,
      max_tardiness_h: maxT === "" ? null : Number(maxT),
      max_peak_kw: maxPeak === "" ? null : Number(maxPeak),
    });
    const savedSettings = { w: { ...w }, norm, maxT, maxPeak };
    shared.optimizationResult = res;
    shared.optimizationSettings = savedSettings;
    setR(res);
    setRunSig(JSON.stringify(savedSettings));
    setInspectedId(res.selected?.id || null);
    setConfirmDispatch(false);
    disp.reset();
    return res;
  });

  const disp = useAction(async (selected) => {
    const payload = scenarioPayload(scenario);
    if (!payload) throw new Error("No scenario available.");
    const res = await post("/twin/dispatch-schedule", {
      scenario: payload,
      assignments: selected.assignments,
      policy: selected.policy,
      candidate_id: selected.id,
      planned_metrics: selected.metrics,
      allow_random_arrivals: allowRandom,
    });
    setConfirmDispatch(false);
    twinState.reload();
    twinSched.reload();
    return res;
  });

  const gen = useAction(async () => {
    const s = await post("/scheduling/generate", { seed: 42, n_jobs: 12, n_machines: 2, risk_source: "m1_benchmark" });
    shared.scenario = s;
    shared.schedulingCompare = null;
    shared.optimizationResult = null;
    setScenario(s);
    setR(null);
    setInspectedId(null);
    opt.reset();
    disp.reset();
    return s;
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
  const carbonStale = Boolean(
    scenario && Number.isFinite(activeFactor)
    && Math.abs(Number(scenario.factor_kg_per_kwh) - Number(activeFactor)) > 1e-6,
  );

  const contrib = useMemo(() => computeContributions(r), [r]);

  const infeasibilityBreakdown = useMemo(() => {
    if (!r || r.selected || !Array.isArray(r.candidates)) return null;
    const tardFail = r.max_tardiness_h !== null && r.max_tardiness_h !== undefined
      ? r.candidates.filter((c) => c.metrics.total_tardiness_h > r.max_tardiness_h).length
      : 0;
    const peakFail = r.max_peak_kw !== null && r.max_peak_kw !== undefined
      ? r.candidates.filter((c) => c.metrics.peak_combined_kw > r.max_peak_kw).length
      : 0;
    const minTard = Math.min(...r.candidates.map((c) => c.metrics.total_tardiness_h));
    const minPeak = Math.min(...r.candidates.map((c) => c.metrics.peak_combined_kw));
    return { tardFail, peakFail, minTard, minPeak, total: r.candidates.length };
  }, [r]);

  const scatterPoints = useMemo(() => {
    if (!r?.candidates) return [];
    return r.candidates.map((c) => {
      const feas = isFeasible(c, r.max_tardiness_h, r.max_peak_kw);
      let kind = "other";
      if (!feas) kind = "infeasible";
      else if (r.selected && c.id === r.selected.id) kind = "selected";
      else if (c.id === "FIFO") kind = "baseline";
      else if (c.pareto) kind = "pareto";
      return {
        x: c.objectives[ax.x],
        y: c.objectives[ax.y],
        label: c.id,
        kind,
      };
    });
  }, [r, ax]);

  const inspectedCandidate = useMemo(() => {
    if (!r?.candidates?.length) return null;
    const target = inspectedId || r.selected?.id;
    return r.candidates.find((c) => c.id === target) || r.selected || r.candidates[0];
  }, [r, inspectedId]);

  const filteredCandidates = useMemo(() => {
    if (!r?.candidates) return [];
    let list = r.candidates.map((c) => ({ ...c, __feasible: isFeasible(c, r.max_tardiness_h, r.max_peak_kw) }));
    if (candFilter === "Pareto-optimal") list = list.filter((c) => c.pareto);
    else if (candFilter === "Feasible") list = list.filter((c) => c.__feasible);
    return list;
  }, [r, candFilter]);

  const sensitivitySummary = useMemo(() => {
    if (!r?.sensitivity?.length) return null;
    const distinct = new Set(r.sensitivity.map((x) => x.selected_id));
    return { rows: r.sensitivity.length, distinctCount: distinct.size };
  }, [r]);

  const axisMetaX = OBJ.find((o) => o[0] === ax.x);
  const axisMetaY = OBJ.find((o) => o[0] === ax.y);

  return (
    <Page
      title="Joint Optimization"
      sub="Multi-objective weighted-sum selection and Pareto trade-off analysis over generated candidate schedules. Selects the best feasible candidate found in the evaluated search space."
      actions={(
        <>
          <a className="btn secondary sm" href="#/scheduling">← Production Scheduling</a>
          <a className="btn ghost sm" href="#/twin">Digital Twin</a>
        </>
      )}
    >
      {/* 1. Optimization Context */}
      {!scenario ? (
        <EmptyState
          title="No production scenario loaded"
          detail="Build a Standalone Benchmark or Digital Twin-derived scenario on the Production Scheduling page first (scenarios are shared across pages without automatic regeneration)."
          action={(
            <div className="row" style={{ justifyContent: "center" }}>
              <a className="btn" href="#/scheduling">Open Production Scheduling →</a>
              <Button variant="secondary" onClick={() => gen.run()} loading={gen.loading}>Generate Default Benchmark Scenario</Button>
            </div>
          )}
        />
      ) : (
        <>
          <div className="grid g4" style={{ marginBottom: 14 }}>
            <KpiCard
              label="Active Scenario Source"
              tag={isTwin ? "Simulated" : "Assumed"}
              value={isTwin ? `Twin Step ${scenario.twin_step}` : "Benchmark"}
              sub={`${scenario.jobs.length} jobs on ${scenario.n_machines} machines (seed ${scenario.seed ?? "custom"})`}
            />
            <KpiCard
              label="Carbon Factor Snapshot"
              tag="Assumed"
              value={`${fmt(scenario.factor_kg_per_kwh, 4)} kg/kWh`}
              sub={carbonStale ? `Global factor changed to ${fmt(activeFactor, 4)}` : (scenario.labels?.factor || "Matches active config")}
              tone={carbonStale ? "amber" : undefined}
            />
            <KpiCard
              label="Background Demand"
              tag={scenario.background_load_kw ? "Predicted" : "Assumed"}
              value={scenario.background_load_kw ? "24h Steel Forecast" : "Jobs Only"}
              sub={scenario.demand_limit_kw ? `Soft limit: ${scenario.demand_limit_kw} kW` : "No soft demand limit"}
            />
            <KpiCard
              label="Twin Dispatch Readiness"
              tag="Simulated"
              value={!isTwin ? "Benchmark Only" : isFresh ? "Fresh & Ready" : "Snapshot Stale"}
              sub={isTwin
                ? `Scenario rev ${scenario.twin_revision} · Twin step ${ts?.step ?? "?"} rev ${ts?.revision ?? "?"}`
                : "Generate Twin scenario to dispatch"}
              tone={!isTwin ? undefined : isFresh ? "green" : "amber"}
            />
          </div>

          {carbonStale && (
            <AlertCard
              severity="warn"
              title="Scenario carbon factor differs from global Carbon Emissions configuration"
              detail={`This scenario uses ${fmt(scenario.factor_kg_per_kwh, 4)} kg CO2/kWh while global Module 3 is ${fmt(activeFactor, 4)}. Refresh explicitly on Production Scheduling if needed.`}
              action={<a className="btn secondary sm" href="#/scheduling">Refresh on Scheduling →</a>}
            />
          )}

          {/* 2. Operational Priorities & Constraints */}
          <Card
            title="1. Operational Priorities & Constraints"
            subtitle="Adjust plain-language objective weights and optional hard feasibility limits. Weights are normalized to sum to 1 before scoring."
            tag="Assumed"
          >
            <div className="sec-head" style={{ marginTop: 0 }}>
              <h2 style={{ fontSize: 13 }}>Priority Presets (Illustrative — not scientifically validated optima)</h2>
            </div>
            <div className="filter-pills" style={{ marginBottom: 12 }}>
              {PRESETS.map((p) => (
                <button key={p.name} type="button" className="filter-pill" title={p.note}
                  onClick={() => setW({ ...p.weights })}>
                  {p.name} ({p.weights.makespan}/{p.weights.cost}/{p.weights.emissions}/{p.weights.risk})
                </button>
              ))}
            </div>

            <div className="weight-grid">
              {OBJ.map(([k, label]) => (
                <div className="weight-box" key={k}>
                  <div className="w-head">
                    <span>{label}</span>
                    <span className="mono" style={{ color: "var(--accent-hover)" }}>
                      {fmt(normalizedPreview.weights[k] * 100, 1)}% eff.
                    </span>
                  </div>
                  <div className="row" style={{ alignItems: "center", flexWrap: "nowrap" }}>
                    <input type="range" min={0} max={3} step={0.25}
                      value={w[k] === "" ? 0 : w[k]}
                      onChange={(e) => setW({ ...w, [k]: Number(e.target.value) })} />
                    <input type="number" min={0} step={0.25} style={{ width: 68 }}
                      value={w[k]}
                      onChange={(e) => setW({ ...w, [k]: e.target.value === "" ? "" : Number(e.target.value) })} />
                  </div>
                </div>
              ))}
            </div>

            <div className="row" style={{ marginTop: 12 }}>
              <Select label="Normalization method" value={norm} onChange={setNorm}
                options={[{ value: "minmax", label: "Min-Max [0, 1]" }, { value: "zscore", label: "Z-score (mean 0, std 1)" }]} />
              <NumInput label="Hard max tardiness h (optional)" value={maxT} min={0} step={1} onChange={setMaxT} />
              <NumInput label="Hard max peak demand kW (optional)" value={maxPeak} min={1} step={10} onChange={setMaxPeak} />
              <Button variant="primary" loading={opt.loading} disabled={opt.loading || normalizedPreview.sum <= 0}
                onClick={() => opt.run()}>
                {r ? "Re-run Optimization" : "Run Optimization"}
              </Button>
              <Busy on={opt.loading} text="Evaluating candidate schedules…" />
            </div>
            <p className="muted" style={{ marginBottom: 0 }}>
              Hard constraints (<span className="mono">max_tardiness_h</span>, <span className="mono">max_peak_kw</span>) exclude infeasible candidates before scoring, whereas scheduling <span className="mono">demand_limit_kw</span> is a soft preference. Editing weights does not auto-run or auto-dispatch.
            </p>
            <ErrorNote error={formErr || opt.error} />
            {settingsDirty && (
              <div className="notice warn" style={{ marginTop: 10 }}>
                <b>Priorities or constraints edited:</b> Click <b>Re-run Optimization</b> to evaluate the updated weights/constraints. Results below reflect the previous run.
              </div>
            )}
          </Card>

          {/* 3. Infeasible State */}
          {r && !r.selected && (
            <Card title="No Feasible Schedule Found" tag="Calculated">
              <div className="notice err" style={{ marginBottom: 10 }}>
                <b>Infeasible constraints:</b> {r.message}
              </div>
              {infeasibilityBreakdown && (
                <div className="kv-grid" style={{ marginBottom: 10 }}>
                  <div className="kv-item"><div className="k">Candidates Evaluated</div><div className="v">{infeasibilityBreakdown.total}</div></div>
                  <div className="kv-item"><div className="k">Failed Max Tardiness</div><div className="v">{infeasibilityBreakdown.tardFail} (min observed: {infeasibilityBreakdown.minTard}h)</div></div>
                  <div className="kv-item"><div className="k">Failed Max Peak kW</div><div className="v">{infeasibilityBreakdown.peakFail} (min observed: {fmt(infeasibilityBreakdown.minPeak, 1)} kW)</div></div>
                </div>
              )}
              <p className="muted" style={{ marginBottom: 0 }}>
                Dispatch is disabled because no candidate satisfies all hard constraints. Review or relax <span className="mono">max_tardiness_h</span> or <span className="mono">max_peak_kw</span> above and re-run manually.
              </p>
            </Card>
          )}

          {/* 4. Optimization Results */}
          {r && r.selected && (
            <>
              <SectionHeader
                title={`Recommended Candidate: ${r.selected.id}`}
                sub={`Policy: ${r.selected.policy} · Best-scoring feasible candidate among ${r.n_generated_candidates} generated (${r.n_candidates} distinct, ${r.pareto_ids.length} Pareto-optimal), not a proven global optimum.`}
                right={<Tag kind="Calculated" />}
              />
              <div className="grid g4" style={{ marginBottom: 14 }}>
                <KpiCard label="Weighted Score" tag="Calculated" value={fmt(r.selected.score, 4)}
                  sub={`Normalization: ${r.normalization}`} />
                <KpiCard label="Makespan & Tardiness" tag="Calculated" value={`${fmt(r.selected.objectives.makespan, 0)} h`}
                  sub={`Tardiness: ${fmt(r.selected.metrics.total_tardiness_h, 0)} h (${r.selected.metrics.late_jobs} late)`}
                  tone={r.selected.metrics.late_jobs > 0 ? "amber" : "green"} />
                <KpiCard label="Cost & Emissions" tag="Calculated" value={`${fmt(r.selected.objectives.emissions, 1)} kg CO2`}
                  sub={`Est. cost: ${fmt(r.selected.objectives.cost, 2)} model units`} />
                <KpiCard label="Peak Demand & Risk" tag="Calculated" value={`${fmt(r.selected.metrics.peak_combined_kw, 1)} kW`}
                  sub={`Risk exp: ${fmt(r.selected.objectives.risk, 2)} · Mach: ${r.selected.metrics.machine_risk_exposure === null ? "Unknown" : fmt(r.selected.metrics.machine_risk_exposure, 2)}`} />
              </div>

              <Tabs
                tabs={["Decision & Explainability", "Pareto & Sensitivity", "Candidates & Dispatch"]}
                value={tab}
                onChange={setTab}
              />

              {tab === "Decision & Explainability" && (
                <div className="grid g2">
                  <Card
                    title="Why This Schedule Was Selected"
                    subtitle="Exact backend weighted-sum decomposition across the feasible candidate set."
                    tag="Calculated"
                  >
                    {contrib ? (
                      <>
                        <Table
                          columns={[
                            { key: "label", label: "Objective" },
                            { key: "raw", label: "Raw Value", num: true, render: (x) => fmt(x.raw, 2) },
                            { key: "norm", label: "Normalized", num: true, render: (x) => fmt(x.norm, 4) },
                            { key: "weight", label: "Eff. Weight", num: true, render: (x) => fmt(x.weight, 3) },
                            { key: "contrib", label: "Contribution", num: true, render: (x) => <b>{fmt(x.contrib, 4)}</b> },
                          ]}
                          rows={contrib.rows}
                        />
                        <div className="notice info" style={{ marginTop: 10 }}>
                          <b>Score verification:</b> Sum of weighted contributions = <b className="mono">{fmt(contrib.sumContrib, 4)}</b> vs reported score <b className="mono">{fmt(r.selected.score, 4)}</b> (over {contrib.feasibleCount} feasible candidates). Lower score is preferred.
                        </div>
                      </>
                    ) : (
                      <div className="notice info">
                        Selected candidate <b>{r.selected.id}</b> achieved weighted score <b>{fmt(r.selected.score, 4)}</b> under normalized weights ({OBJ.map(([k]) => `${k}: ${fmt(r.weights[k], 2)}`).join(", ")}).
                      </div>
                    )}
                  </Card>

                  <Card
                    title="Comparison vs FIFO Baseline"
                    subtitle={r.selected.id === "FIFO"
                      ? "FIFO achieved the lowest weighted score under your current priorities and constraints."
                      : "Favorable reductions are shown in green; trade-off increases are shown in red."}
                    tag="Calculated"
                  >
                    <Table
                      columns={[
                        { key: "o", label: "Metric" },
                        { key: "s", label: "Selected", num: true },
                        { key: "b", label: "FIFO Baseline", num: true },
                        { key: "d", label: "vs FIFO", num: true },
                      ]}
                      rows={[
                        ...OBJ.map(([k, label]) => ({
                          o: label,
                          s: fmt(r.selected.objectives[k], 2),
                          b: fmt(r.baseline_fifo.objectives[k], 2),
                          d: <span className={r.vs_fifo_pct[k] < 0 ? "pos" : r.vs_fifo_pct[k] > 0 ? "neg" : ""}>{pct(r.vs_fifo_pct[k])}</span>,
                        })),
                        {
                          o: "Peak combined kW",
                          s: fmt(r.selected.metrics.peak_combined_kw, 1),
                          b: fmt(r.baseline_fifo.metrics.peak_combined_kw, 1),
                          d: <span className={r.vs_fifo_pct.peak_combined_kw < 0 ? "pos" : r.vs_fifo_pct.peak_combined_kw > 0 ? "neg" : ""}>{pct(r.vs_fifo_pct.peak_combined_kw)}</span>,
                        },
                        {
                          o: "Known machine risk exp.",
                          s: r.selected.metrics.machine_risk_exposure === null ? "Unknown" : fmt(r.selected.metrics.machine_risk_exposure, 2),
                          b: r.baseline_fifo.metrics.machine_risk_exposure === null ? "Unknown" : fmt(r.baseline_fifo.metrics.machine_risk_exposure, 2),
                          d: "—",
                        },
                      ]}
                    />
                    {r.selected.metrics.demand_limit_exceeded && (
                      <div className="notice warn" style={{ marginTop: 10 }}>
                        Soft demand limit ({r.selected.metrics.demand_limit_kw} kW) exceeded in {r.selected.metrics.demand_violation_hours} hour(s).
                      </div>
                    )}
                  </Card>
                </div>
              )}

              {tab === "Pareto & Sensitivity" && (
                <>
                  <div className="grid g2">
                    <ChartContainer
                      title="Pareto Trade-off Frontier"
                      subtitle="Backend evaluates Pareto dominance across all 4 objectives; a point can look dominated in a 2D slice while Pareto-efficient in 4D. Click a point to inspect."
                      tag="Calculated"
                      right={(
                        <Select
                          label="Axes"
                          value={`${ax.x}|${ax.y}`}
                          onChange={(v) => { const [x, y] = v.split("|"); setAx({ x, y }); }}
                          options={AXIS_PRESETS.map((p) => ({ value: `${p.x}|${p.y}`, label: p.label }))}
                        />
                      )}
                    >
                      <Scatter
                        xLabel={axisMetaX?.[2] || ax.x}
                        yLabel={axisMetaY?.[2] || ax.y}
                        points={scatterPoints}
                        selectedLabel={inspectedCandidate?.id}
                        onSelectPoint={(p) => setInspectedId(p.label)}
                      />
                    </ChartContainer>

                    <Card
                      title="Inspected Candidate Details"
                      subtitle="Click any point in the Pareto chart or row in the candidate table to inspect without dispatching."
                      tag="Calculated"
                    >
                      {inspectedCandidate ? (
                        <>
                          <div className="kv-grid" style={{ marginBottom: 10 }}>
                            <div className="kv-item"><div className="k">Candidate ID</div><div className="v">{inspectedCandidate.id}</div></div>
                            <div className="kv-item"><div className="k">Policy</div><div className="v">{inspectedCandidate.policy}</div></div>
                            <div className="kv-item"><div className="k">Pareto / Feasible</div><div className="v">{inspectedCandidate.pareto ? "Pareto-optimal" : "Dominated"} · {isFeasible(inspectedCandidate, r.max_tardiness_h, r.max_peak_kw) ? "Feasible" : "Infeasible"}</div></div>
                            <div className="kv-item"><div className="k">Makespan / Peak</div><div className="v">{inspectedCandidate.metrics.makespan_h}h / {fmt(inspectedCandidate.metrics.peak_combined_kw, 1)} kW</div></div>
                            <div className="kv-item"><div className="k">Est. Cost / CO2</div><div className="v">{fmt(inspectedCandidate.objectives.cost, 2)} / {fmt(inspectedCandidate.objectives.emissions, 2)} kg</div></div>
                            <div className="kv-item"><div className="k">Risk Exp. / Tardiness</div><div className="v">{fmt(inspectedCandidate.objectives.risk, 2)} / {inspectedCandidate.metrics.total_tardiness_h}h</div></div>
                          </div>
                          {inspectedCandidate.also_produced_by?.length > 0 && (
                            <p className="muted" style={{ marginBottom: 0 }}>
                              Deduplicated from {inspectedCandidate.also_produced_by.length + 1} identical schedules ({inspectedCandidate.also_produced_by.slice(0, 4).join(", ")}{inspectedCandidate.also_produced_by.length > 4 ? "…" : ""}).
                            </p>
                          )}
                        </>
                      ) : (
                        <EmptyState title="Select a candidate" detail="Click any point on the Pareto scatter chart." />
                      )}
                    </Card>
                  </div>

                  <Card
                    title="Weight Sensitivity Analysis"
                    subtitle={sensitivitySummary
                      ? `Tested ${sensitivitySummary.rows} weight sweeps (0.00 → 1.00 per objective); ${sensitivitySummary.distinctCount} distinct candidate(s) selected.`
                      : "How the selected candidate responds as each objective weight rises."}
                    tag="Calculated"
                  >
                    <Table
                      maxHeight={260}
                      columns={[
                        { key: "objective", label: "Emphasized Objective" },
                        { key: "weight", label: "Its Weight", num: true, render: (x) => fmt(x.weight, 2) },
                        { key: "selected_id", label: "Selected Candidate", render: (x) => <span className="mono">{x.selected_id}</span> },
                        { key: "m", label: "Makespan h", num: true, render: (x) => fmt(x.objectives.makespan, 0) },
                        { key: "c", label: "Est. Cost", num: true, render: (x) => fmt(x.objectives.cost, 2) },
                        { key: "e", label: "CO2 kg", num: true, render: (x) => fmt(x.objectives.emissions, 2) },
                        { key: "k", label: "Risk Exp.", num: true, render: (x) => fmt(x.objectives.risk, 2) },
                      ]}
                      rows={r.sensitivity}
                    />
                  </Card>
                </>
              )}

              {tab === "Candidates & Dispatch" && (
                <>
                  <Card
                    title={`Evaluated Candidate Schedules (${filteredCandidates.length}/${r.n_candidates} distinct from ${r.n_generated_candidates} generated)`}
                    subtitle="Dispatch uses the selected optimal candidate returned with full assignments. Inspect alternatives below."
                    tag="Calculated"
                    right={(
                      <div className="filter-pills">
                        {["All", "Pareto-optimal", "Feasible"].map((f) => (
                          <button key={f} type="button" className={`filter-pill${candFilter === f ? " on" : ""}`} onClick={() => setCandFilter(f)}>
                            {f}
                          </button>
                        ))}
                      </div>
                    )}
                  >
                    <Table
                      maxHeight={260}
                      columns={[
                        {
                          key: "id",
                          label: "Candidate",
                          render: (c) => (
                            <button type="button" className="ghost sm" style={{ padding: "2px 6px", fontWeight: c.id === r.selected.id ? 700 : 500 }}
                              onClick={() => setInspectedId(c.id)}>
                              {c.id}{c.id === r.selected.id ? " ★" : ""}
                            </button>
                          ),
                        },
                        { key: "policy", label: "Policy" },
                        { key: "pareto", label: "Pareto", render: (c) => (c.pareto ? <StatusBadge status="HEALTHY" label="Pareto" /> : <span className="muted">Dominated</span>) },
                        { key: "feas", label: "Feasible", render: (c) => (c.__feasible ? "Yes" : <span style={{ color: "var(--red)", fontWeight: 600 }}>No</span>) },
                        { key: "m", label: "Makespan h", num: true, render: (c) => fmt(c.objectives.makespan, 0) },
                        { key: "c", label: "Cost", num: true, render: (c) => fmt(c.objectives.cost, 2) },
                        { key: "e", label: "CO2 kg", num: true, render: (c) => fmt(c.objectives.emissions, 2) },
                        { key: "r", label: "Risk", num: true, render: (c) => fmt(c.objectives.risk, 2) },
                        { key: "pk", label: "Peak kW", num: true, render: (c) => fmt(c.metrics.peak_combined_kw, 1) },
                      ]}
                      rows={filteredCandidates}
                    />
                  </Card>

                  <div className="grid g2">
                    <Card
                      title="Schedule Dispatch to Digital Twin"
                      subtitle="Dispatches the selected candidate into the simulated factory (does not control physical machinery)."
                      tag="Simulated"
                    >
                      <div className="kv-grid" style={{ marginBottom: 10 }}>
                        <div className="kv-item"><div className="k">Candidate / Policy</div><div className="v">{r.selected.id}</div></div>
                        <div className="kv-item"><div className="k">Source</div><div className="v">{isTwin ? `Twin Step ${scenario.twin_step}` : "Benchmark"}</div></div>
                        <div className="kv-item"><div className="k">Jobs / Machines</div><div className="v">{r.selected.assignments.length} / {scenario.n_machines}</div></div>
                        <div className="kv-item"><div className="k">Planned Makespan</div><div className="v">{r.selected.metrics.makespan_h} h</div></div>
                        <div className="kv-item"><div className="k">Est. Energy / Cost</div><div className="v">{fmt(r.selected.metrics.total_energy_kwh, 0)} kWh / {fmt(r.selected.metrics.total_cost, 1)}</div></div>
                        <div className="kv-item"><div className="k">Est. CO2 / Risk</div><div className="v">{fmt(r.selected.metrics.total_emissions_kg, 1)} kg / {fmt(r.selected.objectives.risk, 2)}</div></div>
                      </div>

                      {!isTwin ? (
                        <div className="notice warn">
                          <b>Incompatible for dispatch:</b> Independent benchmark scenarios cannot be dispatched. Generate a <b>Current Digital Twin Snapshot</b> scenario on <a href="#/scheduling">Production Scheduling</a>.
                        </div>
                      ) : !isFresh ? (
                        <div className="notice warn">
                          <b>Stale Twin snapshot:</b> Scenario step {scenario.twin_step} (rev {scenario.twin_revision}) no longer matches active Twin step {ts?.step} (rev {ts?.revision}). Regenerate on <a href="#/scheduling">Production Scheduling</a> before dispatching.
                        </div>
                      ) : (
                        <>
                          <Field label="Allow random Poisson arrivals during scheduled run">
                            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                              <input type="checkbox" checked={allowRandom} onChange={(e) => setAllowRandom(e.target.checked)} style={{ width: 17, height: 17 }} />
                              <span>Permit stochastic arrivals alongside dispatched schedule</span>
                            </label>
                          </Field>
                          {!confirmDispatch ? (
                            <div className="row" style={{ marginTop: 10 }}>
                              <Button variant="primary" disabled={disp.loading || Boolean(disp.data)} onClick={() => setConfirmDispatch(true)}>
                                {disp.data ? "Dispatched" : "Review & Dispatch Selected Schedule"}
                              </Button>
                            </div>
                          ) : (
                            <div className="confirm-box">
                              <p style={{ marginTop: 0, fontSize: 13 }}>
                                <b>Confirm dispatch:</b> Send <b>{r.selected.id}</b> ({r.selected.assignments.length} jobs, Twin step {ts.step}, rev {ts.revision}) to Digital Twin?
                              </p>
                              <div className="row">
                                <Button variant="primary" size="sm" loading={disp.loading} onClick={() => disp.run(r.selected)}>Confirm Dispatch</Button>
                                <Button variant="ghost" size="sm" disabled={disp.loading} onClick={() => setConfirmDispatch(false)}>Cancel</Button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      <ErrorNote error={disp.error} />
                      {disp.data?.schedule?.active && (
                        <div className="notice ok" style={{ marginTop: 10 }}>
                          Dispatched <b>{disp.data.schedule.candidate_id}</b> (dispatch {disp.data.schedule.dispatch_id}, mode: {disp.data.execution_mode}).{" "}
                          <a href="#/twin"><b>Open Digital Twin to step &amp; monitor →</b></a>
                        </div>
                      )}
                    </Card>

                    <Card
                      title="Planned vs Actual Twin Execution"
                      subtitle="Live status from GET /api/twin/schedule. Planned estimates vs actual simulated execution."
                      tag="Simulated"
                      right={<Button variant="ghost" size="sm" onClick={() => twinSched.reload()} loading={twinSched.loading}>Refresh Status</Button>}
                    >
                      {!tSched?.active ? (
                        <EmptyState
                          title="No active dispatched schedule in Twin"
                          detail="Dispatch a fresh Twin-derived schedule to monitor planned vs actual completion, delays, and reroutes."
                        />
                      ) : (
                        <>
                          <div className="kv-grid" style={{ marginBottom: 10 }}>
                            <div className="kv-item"><div className="k">Active Candidate</div><div className="v">{tSched.candidate_id}</div></div>
                            <div className="kv-item"><div className="k">Status</div><div className="v">{tSched.actual?.all_completed ? "Completed" : `Running (${tSched.execution_mode})`}</div></div>
                            <div className="kv-item"><div className="k">Planned vs Actual Makespan</div><div className="v">{tSched.planned?.makespan_h ?? "—"}h vs {tSched.actual?.actual_makespan_h ?? tSched.actual?.elapsed_steps ?? 0}h</div></div>
                            <div className="kv-item"><div className="k">Jobs (Done / Run / Pend)</div><div className="v">{tSched.actual?.completed_jobs ?? 0} / {tSched.actual?.running_jobs ?? 0} / {tSched.actual?.pending_jobs ?? 0}</div></div>
                            <div className="kv-item"><div className="k">Delayed / Interrupted</div><div className="v">{tSched.actual?.delayed_jobs ?? 0} / {tSched.actual?.interrupted_jobs ?? 0}</div></div>
                            <div className="kv-item"><div className="k">Tardiness / Deviations</div><div className="v">{tSched.actual?.total_tardiness_h ?? 0}h / {tSched.deviations?.length ?? 0}</div></div>
                          </div>
                          <a className="btn secondary sm" href="#/twin">Monitor Full Execution in Digital Twin →</a>
                        </>
                      )}
                    </Card>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </Page>
  );
}
