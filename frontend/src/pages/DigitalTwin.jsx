import React, { useEffect, useMemo, useRef, useState } from "react";
import { get } from "../api.js";
import { shared, useApi } from "../hooks.js";
import { fmt, prob } from "../format.js";
import {
  Bar, Button, Card, ChartContainer, CollapsibleSection, EmptyState, ErrorNote,
  ErrorState, KpiCard, NumInput, Page, SectionHeader, Select, SkeletonGrid, StatusBadge, Table, Tag,
} from "../components/ui.jsx";
import { LineChart } from "../components/charts.jsx";
import { useTwin } from "./twinShared.js";

const MAINT = ["reactive", "predictive"];
const WL_MODES = ["poisson", "factory_driven", "hybrid"];
const SPEEDS = [
  { value: "1000", label: "Normal (1.0s/step)" },
  { value: "500", label: "Fast (0.5s/step)" },
  { value: "250", label: "Rapid (0.25s/step)" },
];

const STATUS_STYLE = {
  RUNNING: { fill: "#eff6ff", stroke: "#1d4ed8", badge: "#1d4ed8", body: "#bfdbfe" },
  IDLE: { fill: "#ecfdf3", stroke: "#15803d", badge: "#15803d", body: "#bbf7d0" },
  MAINTENANCE: { fill: "#fffbeb", stroke: "#b45309", badge: "#b45309", body: "#fde68a" },
  FAILED: { fill: "#fef2f2", stroke: "#b91c1c", badge: "#b91c1c", body: "#fecaca" },
};

const EVENT_META = {
  job_arrival: { cat: "Production", sev: "info" },
  job_start: { cat: "Production", sev: "info" },
  job_done: { cat: "Production", sev: "ok" },
  preventive_maintenance: { cat: "Maintenance", sev: "warn" },
  machine_ready: { cat: "Maintenance", sev: "ok" },
  machine_failure: { cat: "Failure", sev: "danger" },
  schedule_dispatched: { cat: "Recovery", sev: "info" },
  schedule_delay: { cat: "Recovery", sev: "warn" },
  schedule_reroute: { cat: "Recovery", sev: "warn" },
  schedule_interrupted: { cat: "Recovery", sev: "danger" },
  allocation: { cat: "Cloud", sev: "info" },
  workload_done: { cat: "Cloud", sev: "ok" },
  cloud_policy_change: { cat: "Cloud", sev: "info" },
  reset: { cat: "System", sev: "neutral" },
};

const EVENT_FILTERS = ["All", "Production", "Maintenance", "Failure", "Recovery", "Cloud"];

function riskCategory(risk, threshold) {
  if (risk === null || risk === undefined) return "Unknown";
  if (typeof threshold !== "number") return "Indicator";
  if (risk >= threshold) return "HIGH";
  if (risk >= threshold * 0.5) return "MEDIUM";
  return "LOW";
}

function machineRecommendation(m, threshold) {
  if (!m) return null;
  if (m.status === "FAILED") {
    return `Machine M${m.id} is failed (${m.timer > 0 ? `${m.timer} repair step(s) remaining` : "repair pending"}). Monitor recovery or review schedule rerouting.`;
  }
  if (m.status === "MAINTENANCE") {
    return `Machine M${m.id} is undergoing maintenance (${m.timer > 0 ? `${m.timer} step(s) remaining` : "completing"}). It will return to IDLE with reset tool wear.`;
  }
  if (m.risk !== null && m.risk !== undefined && typeof threshold === "number" && m.risk >= threshold) {
    return `Model-derived risk (${prob(m.risk)}) meets or exceeds threshold (${prob(threshold)}). Open Predictive Maintenance to inspect contributing sensor factors.`;
  }
  if (m.risk === null || m.risk === undefined) {
    return "No sensor risk score recorded yet. Run simulation steps while a job is assigned to generate sensor telemetry.";
  }
  return `Operating within normal simulated bounds (model risk ${prob(m.risk)} < ${typeof threshold === "number" ? prob(threshold) : "threshold"}).`;
}

function FactoryFloorSvg({ machines, selectedId, onSelect, threshold }) {
  if (!machines?.length) return null;
  const cols = Math.min(4, Math.max(2, machines.length));
  const rows = Math.ceil(machines.length / cols);
  const bw = 186;
  const bh = 132;
  const gap = 14;
  const pad = 12;
  const W = pad * 2 + cols * bw + (cols - 1) * gap;
  const H = pad * 2 + rows * bh + (rows - 1) * gap;

  return (
    <div className="floor-wrap">
      <svg className="floor-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Interactive 2D Digital Twin factory floor">
        {machines.map((m, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const x = pad + col * (bw + gap);
          const y = pad + row * (bh + gap);
          const st = STATUS_STYLE[m.status] || STATUS_STYLE.IDLE;
          const sel = m.id === selectedId;
          const rk = riskCategory(m.risk, threshold);
          const isRunning = m.status === "RUNNING";
          return (
            <g
              key={m.id}
              className="machine-node"
              transform={`translate(${x}, ${y})`}
              tabIndex={0}
              role="button"
              aria-pressed={sel}
              aria-label={`Machine M${m.id}, status ${m.status}, risk ${rk}`}
              onClick={() => onSelect(m.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(m.id);
                }
              }}
            >
              <rect
                className="bay-frame"
                x="0" y="0" width={bw} height={bh} rx="8"
                fill={st.fill}
                stroke={sel ? "#0d9488" : st.stroke}
                strokeWidth={sel ? "2.6" : "1.3"}
              />
              {/* Machine header */}
              <text x="10" y="20" fill="#0f172a" fontSize="12.5" fontWeight="700">M{m.id} · {m.type}</text>
              <rect x={bw - 84} y="8" width="74" height="17" rx="8.5" fill={st.badge} />
              <text x={bw - 47} y="20" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="700">{m.status}</text>

              {/* Industrial machine silhouette */}
              <g transform="translate(12, 32)">
                <rect x="0" y="10" width="54" height="32" rx="4" fill="#ffffff" stroke={st.stroke} strokeWidth="1.4" />
                <rect x="6" y="4" width="24" height="8" rx="2" fill={st.body} stroke={st.stroke} strokeWidth="1" />
                <circle cx="44" cy="6" r="4" fill={st.badge} />
                {/* Rotating rotor only when RUNNING */}
                <g className={isRunning ? "rotor-spin" : undefined}>
                  <circle cx="20" cy="26" r="9" fill="none" stroke={st.stroke} strokeWidth="2" strokeDasharray="4 3" />
                  <circle cx="20" cy="26" r="3" fill={st.stroke} />
                </g>
                <rect x="34" y="18" width="14" height="14" rx="2" fill={st.body} />
              </g>

              {/* Job & Risk metadata */}
              <text x="76" y="48" fill="#334155" fontSize="10.5" fontWeight="600">
                {m.job ? `Job: ${m.job}` : (m.status === "FAILED" ? "Faulted" : m.status === "MAINTENANCE" ? "Servicing" : "Standby")}
              </text>
              <text x="76" y="63" fill="#526071" fontSize="10">
                Wear: {fmt(m.wear, 0)} min
              </text>
              <text x="76" y="78" fill="#526071" fontSize="10">
                Risk: {m.risk === null || m.risk === undefined ? "Unknown" : `${prob(m.risk)} (${rk})`}
              </text>

              {/* Bottom status bar */}
              <line x1="10" y1="95" x2={bw - 10} y2="95" stroke="#dbe2ea" strokeWidth="1" />
              <text x="10" y="114" fill="#526071" fontSize="10">
                Done: {m.jobs_done} · Failures: {m.failures}
              </text>
              {sel && (
                <text x={bw - 10} y="114" textAnchor="end" fill="#0d9488" fontSize="10" fontWeight="700">
                  Selected
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function DigitalTwin() {
  const t = useTwin("limit=120");
  const mStatus = useApi((sig) => get("/maintenance/status", sig), []);
  const [cfg, setCfg] = useState({
    seed: 42, n_machines: 5, maintenance_policy: "reactive",
    cloud_workload_mode: "poisson", job_rate: 0.6, hazard_scale: 0.5,
  });
  const [n, setN] = useState(12);
  const [speed, setSpeed] = useState("500");
  const [runningAuto, setRunningAuto] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [selectedId, setSelectedId] = useState(() => shared.selectedMachineId ?? 0);
  const [evFilter, setEvFilter] = useState("All");

  const autoRef = useRef(false);
  const timerRef = useRef(null);
  const s = t.state;
  const sch = s?.schedule;
  const threshold = mStatus.data?.threshold;

  // Keep selectedId valid when machine count changes
  useEffect(() => {
    if (s?.machines?.length) {
      const exists = s.machines.some((m) => m.id === selectedId);
      if (!exists) {
        const nextId = s.machines[0].id;
        setSelectedId(nextId);
        shared.selectedMachineId = nextId;
      }
    }
  }, [s?.machines, selectedId]);

  const stopAuto = () => {
    autoRef.current = false;
    setRunningAuto(false);
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  // Stop auto-execution on unmount
  useEffect(() => () => stopAuto(), []);

  const startAuto = () => {
    if (autoRef.current || !s) return;
    autoRef.current = true;
    setRunningAuto(true);
    const tick = async () => {
      if (!autoRef.current) return;
      const res = await t.stepOnce();
      if (!res || !autoRef.current) {
        stopAuto();
        return;
      }
      timerRef.current = setTimeout(tick, Number(speed));
    };
    tick();
  };

  const handleSelectMachine = (id) => {
    setSelectedId(id);
    shared.selectedMachineId = id;
  };

  const selectedMachine = useMemo(
    () => (s?.machines ? s.machines.find((m) => m.id === selectedId) || s.machines[0] : null),
    [s?.machines, selectedId],
  );

  const machineEvents = useMemo(() => {
    const evs = t.events.data?.events || [];
    if (!selectedMachine) return [];
    const mKey = `M${selectedMachine.id}`;
    const jKey = selectedMachine.job;
    return evs.filter((e) => e.entity === mKey || (jKey && e.entity === jKey)).slice(0, 6);
  }, [t.events.data, selectedMachine]);

  const filteredEvents = useMemo(() => {
    const evs = t.events.data?.events || [];
    if (evFilter === "All") return evs;
    return evs.filter((e) => (EVENT_META[e.type]?.cat || "System") === evFilter);
  }, [t.events.data, evFilter]);

  const metrics = s?.metrics || {};
  const notStarted = Boolean(s && s.step === 0 && !sch?.active && (metrics.total_energy_kwh ?? 0) === 0);
  const runningCount = s ? s.machines.filter((m) => m.status === "RUNNING").length : 0;
  const idleCount = s ? s.machines.filter((m) => m.status === "IDLE").length : 0;
  const failedCount = s ? s.machines.filter((m) => m.status === "FAILED").length : 0;
  const maintCount = s ? s.machines.filter((m) => m.status === "MAINTENANCE").length : 0;
  const pendingJobs = s
    ? (s.job_queue?.length ?? 0) + (sch?.active ? ((sch.actual?.pending_jobs ?? 0) + (sch.actual?.interrupted_jobs ?? 0)) : 0)
    : 0;

  const rerouteCount = sch?.deviations ? sch.deviations.filter((d) => d.type === "rerouted").length : 0;
  const busy = t.act.loading || runningAuto;

  return (
    <Page
      title="Digital Twin — Interactive Factory Floor"
      sub="Simulation-based digital twin with live machine state, sequential step execution, schedule tracking, and session-only trends. Not connected to physical telemetry."
      actions={s && (
        <span className="row" style={{ gap: 6, alignItems: "center" }}>
          <Tag kind="Simulated" />
          <span className="pill-soft info mono">Step {s.step} · {String(s.hour_of_day).padStart(2, "0")}:00</span>
          <span className="pill-soft">{s.execution_mode} · rev {s.revision}</span>
        </span>
      )}
    >
      {/* Simulation Toolbar */}
      <Card title="Simulation Controls">
        <div className="toolbar">
          <div className="toolbar-group">
            {!runningAuto ? (
              <Button disabled={!s || t.act.loading} onClick={startAuto}>Start</Button>
            ) : (
              <Button variant="secondary" onClick={stopAuto}>Pause</Button>
            )}
            <Button variant="secondary" disabled={!s || busy} onClick={() => t.act.run("step", { steps: 1 })}>Step ×1</Button>
            <NumInput label="Run steps" value={n} min={1} max={2000} step={1} onChange={setN} />
            <Button variant="secondary" disabled={!s || busy || n === ""} onClick={() => t.act.run("step", { steps: n })}>Run</Button>
            <Select label="Auto speed" value={speed} onChange={setSpeed} options={SPEEDS} />
          </div>
          <div className="toolbar-group">
            {!confirmReset ? (
              <Button variant="danger" disabled={!s || busy} onClick={() => setConfirmReset(true)}>Reset</Button>
            ) : (
              <div className="row" style={{ gap: 6, alignItems: "center" }}>
                <span className="muted" style={{ fontSize: 12 }}>Confirm reset?</span>
                <Button variant="danger" size="sm" disabled={busy} onClick={() => { setConfirmReset(false); t.act.run("reset"); }}>Yes, Reset</Button>
                <Button variant="secondary" size="sm" onClick={() => setConfirmReset(false)}>Cancel</Button>
              </div>
            )}
          </div>
        </div>
        <ErrorNote error={t.act.error} />

        <div style={{ marginTop: 12 }}>
          <CollapsibleSection title="Advanced Simulation Settings" summary="Seed, machine count, policies, arrival & hazard rates" defaultOpen={false}>
            <div className="row" style={{ paddingTop: 12 }}>
              <NumInput label="Seed" value={cfg.seed} step={1} onChange={(v) => setCfg({ ...cfg, seed: v })} />
              <NumInput label="Machines" value={cfg.n_machines} min={1} max={20} step={1} onChange={(v) => setCfg({ ...cfg, n_machines: v })} />
              <Select label="Maintenance policy" value={cfg.maintenance_policy} onChange={(v) => setCfg({ ...cfg, maintenance_policy: v })} options={MAINT} />
              <Select label="Cloud workload mode" value={cfg.cloud_workload_mode} onChange={(v) => setCfg({ ...cfg, cloud_workload_mode: v })} options={WL_MODES} />
              <NumInput label="Job arrivals / step" value={cfg.job_rate} min={0} step={0.1} onChange={(v) => setCfg({ ...cfg, job_rate: v })} />
              <NumInput label="Hazard scale" value={cfg.hazard_scale} min={0} step={0.1} onChange={(v) => setCfg({ ...cfg, hazard_scale: v })} />
              <Button
                disabled={busy}
                onClick={() => {
                  setConfirmReset(false);
                  t.act.run("init", {
                    ...cfg,
                    seed: cfg.seed === "" ? 42 : cfg.seed,
                    n_machines: cfg.n_machines === "" ? 5 : cfg.n_machines,
                    job_rate: cfg.job_rate === "" ? 0.6 : cfg.job_rate,
                    hazard_scale: cfg.hazard_scale === "" ? 0.5 : cfg.hazard_scale,
                    cloud_policy: s ? s.config.cloud_policy : "FIRST_FIT",
                  });
                }}
              >
                Initialize Factory
              </Button>
            </div>
            <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>
              Hazard scale multiplies the Module 1 risk score into a per-step failure probability (assumed). Hazard scale 0 disables failures.
            </p>
          </CollapsibleSection>
        </div>
      </Card>

      {t.error && !s && <ErrorState title="Digital Twin unavailable" message={t.error} onRetry={t.reload} />}
      {t.loading && !s && <div style={{ marginTop: 14 }}><SkeletonGrid count={4} /></div>}

      {s && (
        <>
          {/* Operational KPIs */}
          <SectionHeader
            title="Operational Summary"
            sub="Simulated factory totals kept separate from cloud infrastructure and historical 2018 steel data."
          />
          <div className="grid g6">
            <KpiCard label="Running" value={notStarted ? "Not started" : runningCount} unavailable={notStarted} sub={`of ${s.machines.length} machines`} tone={runningCount > 0 ? "info" : undefined} />
            <KpiCard label="Idle" value={notStarted ? "Not started" : idleCount} unavailable={notStarted} sub="Available capacity" tone={!notStarted && idleCount > 0 ? "ok" : undefined} />
            <KpiCard label="Failed / Maint." value={notStarted ? "Not started" : `${failedCount} / ${maintCount}`} unavailable={notStarted} sub={`${s.metrics.failures} total failures`} tone={failedCount > 0 ? "danger" : maintCount > 0 ? "warn" : undefined} />
            <KpiCard label="Jobs Completed" value={notStarted ? "Not started" : fmt(metrics.jobs_completed, 0)} unavailable={notStarted} sub={`${pendingJobs} pending`} />
            <KpiCard label="Factory Energy" tag="Simulated" value={notStarted ? "Not started" : `${fmt(metrics.factory_energy_kwh, 1)} kWh`} unavailable={notStarted} sub={notStarted ? "Step 0 standby" : `Dispatched ${fmt(metrics.dispatched_energy_kwh, 1)} · standby ${fmt(metrics.standby_energy_kwh, 1)}`} />
            <KpiCard label="Factory CO₂" tag="Calculated" value={notStarted ? "Not started" : `${fmt(metrics.factory_emissions_kg, 1)} kg`} unavailable={notStarted} sub={notStarted ? "Awaiting execution" : `Cloud separate: ${fmt(metrics.cloud_energy_kwh, 1)} kWh (${fmt(metrics.cloud_emissions_kg, 1)} kg)`} />
          </div>

          {/* Interactive 2D Factory Floor + Selected Machine Detail Panel */}
          <SectionHeader
            title="Interactive Factory Floor"
            sub="Select any machine bay to inspect live simulated telemetry, failure risk, and recommended action."
          />
          <div className="twin-workspace">
            <Card title={`Factory Floor (${s.machines.length} machines)`} tag="Simulated">
              <FactoryFloorSvg machines={s.machines} selectedId={selectedMachine?.id} onSelect={handleSelectMachine} threshold={threshold} />
            </Card>

            <Card
              title={selectedMachine ? `Machine M${selectedMachine.id} Detail` : "Machine Detail"}
              right={selectedMachine && <StatusBadge status={selectedMachine.status} />}
            >
              {!selectedMachine ? (
                <EmptyState title="No machine selected" detail="Select a machine on the factory floor." />
              ) : (
                <>
                  <div className="kv-grid">
                    <div className="kv-item">
                      <div className="k">Type / Wear</div>
                      <div className="v">{selectedMachine.type} · {fmt(selectedMachine.wear, 0)} min</div>
                    </div>
                    <div className="kv-item">
                      <div className="k">Failure Risk</div>
                      <div className="v">
                        {selectedMachine.risk === null || selectedMachine.risk === undefined
                          ? "Unknown"
                          : `${prob(selectedMachine.risk)} (${riskCategory(selectedMachine.risk, threshold)})`}
                      </div>
                    </div>
                    <div className="kv-item">
                      <div className="k">Current Job</div>
                      <div className="v">{selectedMachine.job || "None"}</div>
                    </div>
                    <div className="kv-item">
                      <div className="k">Remaining Time</div>
                      <div className="v">
                        {selectedMachine.job_remaining !== null && selectedMachine.job_remaining !== undefined
                          ? `${selectedMachine.job_remaining} h`
                          : "Unavailable"}
                      </div>
                    </div>
                    <div className="kv-item">
                      <div className="k">Maint. / Repair</div>
                      <div className="v">
                        {selectedMachine.timer > 0 ? `${selectedMachine.timer} step(s)` : "None"}
                      </div>
                    </div>
                    <div className="kv-item">
                      <div className="k">Jobs / Failures</div>
                      <div className="v">{selectedMachine.jobs_done} / {selectedMachine.failures}</div>
                    </div>
                  </div>

                  <p className="muted" style={{ fontSize: 12, marginTop: 8, marginBottom: 8 }}>
                    Model risk is an uncalibrated classifier score{typeof threshold === "number" ? ` (validation threshold ${prob(threshold)})` : ""}, not an hourly failure probability.
                  </p>

                  <h2 style={{ fontSize: 13.5, marginTop: 10 }}>
                    {selectedMachine.sensors_stale ? "Last Recorded Sensor Readings" : "Latest Sensor Readings"}
                    {selectedMachine.sensors_step !== null && selectedMachine.sensors_step !== undefined ? ` (Step ${selectedMachine.sensors_step})` : ""}
                  </h2>
                  {selectedMachine.sensors_stale && (
                    <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>
                      Retained from Step {selectedMachine.sensors_step} prior to repair/maintenance. Current post-repair risk is <b>Unknown</b> until the next active job step.
                    </div>
                  )}
                  {selectedMachine.sensors ? (
                    <Table
                      columns={[{ key: "k", label: "Sensor" }, { key: "v", label: "Reading", num: true }]}
                      rows={[
                        { k: "Air Temperature [K]", v: fmt(selectedMachine.sensors["Air temperature [K]"], 2) },
                        { k: "Process Temperature [K]", v: fmt(selectedMachine.sensors["Process temperature [K]"], 2) },
                        { k: "Rotational Speed [rpm]", v: fmt(selectedMachine.sensors["Rotational speed [rpm]"], 0) },
                        { k: "Torque [Nm]", v: fmt(selectedMachine.sensors["Torque [Nm]"], 2) },
                        { k: "Tool Wear [min]", v: fmt(selectedMachine.sensors["Tool wear [min]"], 0) },
                      ]}
                    />
                  ) : (
                    <EmptyState title="Sensor readings unavailable" detail="Machine has not executed a simulation step with active sensor scoring yet." />
                  )}

                  <div className="notice info" style={{ marginTop: 10, marginBottom: 10 }}>
                    <b>Recommended Action:</b> {machineRecommendation(selectedMachine, threshold)}
                  </div>

                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                    <a
                      className="btn sm"
                      href="#/maintenance"
                      onClick={() => { shared.selectedMachineId = selectedMachine.id; }}
                    >
                      Assess Machine Health →
                    </a>
                    <a className="btn secondary sm" href="#/scheduling">Plan Production</a>
                  </div>

                  {machineEvents.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <h2 style={{ fontSize: 13.5 }}>Recent Machine Events</h2>
                      <Table
                        maxHeight={140}
                        columns={[
                          { key: "step", label: "Step", num: true },
                          { key: "type", label: "Event" },
                          { key: "message", label: "Details" },
                        ]}
                        rows={machineEvents}
                      />
                    </div>
                  )}
                </>
              )}
            </Card>
          </div>

          {/* Production Schedule Execution */}
          <SectionHeader
            title="Production Schedule Execution"
            sub="Tracks dispatched optimization schedules, planned vs. actual progress, and recovery deviations."
          />
          {!sch?.active ? (
            <EmptyState
              title="No active dispatched schedule"
              detail="Simulation is running in stochastic mode. Generate a Twin-derived schedule in Production Scheduling and dispatch it from Joint Optimization."
              action={
                <div className="row" style={{ justifyContent: "center" }}>
                  <a className="btn sm" href="#/scheduling">Plan Production</a>
                  <a className="btn secondary sm" href="#/optimization">Optimize Schedule</a>
                </div>
              }
            />
          ) : (
            <Card
              title={`Dispatched Schedule: ${sch.candidate_id}`}
              tag="Simulated"
              right={
                <StatusBadge
                  status={sch.actual.all_completed ? "COMPLETED" : "RUNNING"}
                  label={sch.actual.all_completed ? "Completed" : "Ongoing"}
                />
              }
            >
              <div style={{ marginBottom: 12 }}>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    Progress: <b>{sch.actual.completed_jobs}</b> of <b>{sch.jobs.length}</b> scheduled jobs completed
                  </span>
                  <span className="mono" style={{ fontSize: 12.5 }}>
                    {Math.round((sch.actual.completed_jobs / Math.max(sch.jobs.length, 1)) * 100)}%
                  </span>
                </div>
                <Bar value={sch.actual.completed_jobs} max={Math.max(sch.jobs.length, 1)} />
              </div>

              <div className="grid g4" style={{ marginBottom: 12 }}>
                <KpiCard label="Planned vs Actual Makespan" value={`${sch.planned.makespan_h}h vs ${sch.actual.actual_makespan_h}h`} sub={sch.actual.all_completed ? "All jobs completed" : `${sch.actual.elapsed_steps}h elapsed`} />
                <KpiCard label="Delayed / Interrupted" value={`${sch.actual.delayed_jobs} / ${sch.actual.interrupted_jobs}`} sub={`Tardiness ${sch.actual.total_tardiness_h}h · Reroutes ${rerouteCount}`} tone={sch.actual.interrupted_jobs > 0 ? "danger" : sch.actual.delayed_jobs > 0 ? "warn" : "ok"} />
                <KpiCard label="Dispatched Job Energy" value={`${fmt(sch.actual.dispatched_energy_kwh, 1)} kWh`} sub={`Planned ${fmt(sch.planned.total_energy_kwh, 1)} kWh`} />
                <KpiCard label="Dispatched Job CO₂" value={`${fmt(sch.actual.dispatched_emissions_kg, 1)} kg`} sub={`Total factory ${fmt(sch.actual.factory_emissions_kg, 1)} kg`} />
              </div>

              {sch.deviations?.length > 0 && (
                <div className="notice" style={{ marginBottom: 12 }}>
                  <b>Schedule Deviations ({sch.deviations.length}):</b>{" "}
                  {sch.deviations.slice(-4).map((d) => `${d.job_id}@step ${d.step}: ${d.reason}`).join(" · ")}
                </div>
              )}

              <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{sch.boundary_note}</p>

              <CollapsibleSection title="Planned vs. Actual Job Execution Table" summary={`${sch.jobs.length} jobs`} defaultOpen={sch.deviations?.length > 0}>
                <div style={{ paddingTop: 10 }}>
                  <Table
                    maxHeight={260}
                    columns={[
                      { key: "job_id", label: "Job" },
                      { key: "pm", label: "Planned", render: (j) => `${j.planned_machine_id} [${j.planned_start}..${j.planned_end})` },
                      { key: "am", label: "Actual", render: (j) => (j.actual_machine_id ? `${j.actual_machine_id} [${j.actual_start ?? "-"}..${j.actual_end ?? "-"})` : "-") },
                      { key: "status", label: "Status", render: (j) => <StatusBadge status={j.status} /> },
                      { key: "tardiness_h", label: "Tardiness h", num: true },
                      { key: "dev", label: "Deviation Reasons", render: (j) => (j.deviation_reasons.length ? j.deviation_reasons.join("; ") : "—") },
                    ]}
                    rows={sch.jobs}
                  />
                </div>
              </CollapsibleSection>
            </Card>
          )}

          {/* Trends & Event Monitoring */}
          <div className="grid g2" style={{ marginTop: 16 }}>
            <ChartContainer
              title="Session Energy & Emissions Trend"
              tag="Simulated"
              subtitle="Session-only snapshots recorded from actual step responses (resets when session changes)."
            >
              {t.history.length < 2 ? (
                <EmptyState title="Insufficient session history" detail="Run at least 2 simulation steps to plot energy and emissions trends." />
              ) : (
                <LineChart
                  x={t.history.map((p) => p.label)}
                  xFormat={(v) => String(v)}
                  series={[
                    { name: "Factory Energy (kWh)", values: t.history.map((p) => p.factoryEnergy), color: "#0d9488" },
                    { name: "Factory CO₂ (kg)", values: t.history.map((p) => p.factoryEmissions), color: "#6d28d9" },
                  ]}
                  yLabel="kWh / kg CO₂"
                  height={230}
                />
              )}
            </ChartContainer>

            <Card
              title="Operational Event Log"
              right={
                <div className="filter-pills">
                  {EVENT_FILTERS.map((f) => (
                    <button key={f} type="button" className={`filter-pill${evFilter === f ? " on" : ""}`} onClick={() => setEvFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              }
            >
              {t.events.error && <ErrorState title="Events unavailable" message={t.events.error} onRetry={t.events.reload} />}
              {t.events.data && filteredEvents.length === 0 && (
                <EmptyState title="No events in this category" detail="Run simulation steps or switch event filter." />
              )}
              {t.events.data && filteredEvents.length > 0 && (
                <>
                  <Table
                    maxHeight={260}
                    columns={[
                      { key: "step", label: "Step", num: true },
                      { key: "cat", label: "Category", render: (e) => EVENT_META[e.type]?.cat || "System" },
                      { key: "sev", label: "Severity", render: (e) => <StatusBadge status={EVENT_META[e.type]?.sev || "neutral"} label={e.type.replace(/_/g, " ")} /> },
                      { key: "entity", label: "Entity" },
                      {
                        key: "message",
                        label: "Description",
                        render: (e) => (
                          <div>
                            <div>{e.message}</div>
                            {e.details && Object.keys(e.details).length > 0 && (
                              <details style={{ fontSize: 11.5, marginTop: 2 }}>
                                <summary>Raw details</summary>
                                <pre className="mono" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", fontSize: 11 }}>{JSON.stringify(e.details)}</pre>
                              </details>
                            )}
                          </div>
                        ),
                      },
                    ]}
                    rows={filteredEvents}
                  />
                  <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>
                    Showing {filteredEvents.length} of {t.events.data.total} stored events{t.events.data.dropped_older ? ` (${t.events.data.dropped_older} oldest dropped)` : ""}.
                  </p>
                </>
              )}
            </Card>
          </div>
        </>
      )}
    </Page>
  );
}
