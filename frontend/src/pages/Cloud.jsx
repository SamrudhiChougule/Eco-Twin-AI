import React, { useMemo, useState } from "react";
import { fmt } from "../format.js";
import {
  AlertCard, Bar, Busy, Button, Card, ChartContainer, CollapsibleSection,
  EmptyState, ErrorNote, ErrorState, KpiCard, NumInput, Page,
  RecommendationCard, SectionHeader, Select, StatusBadge, Table, Tabs, Tag,
  TooltipHint,
} from "../components/ui.jsx";
import { BarChart, LineChart } from "../components/charts.jsx";
import { useTwin } from "./twinShared.js";

const POLICIES = [
  {
    id: "FIRST_FIT",
    title: "First Fit",
    behavior: "Selects the lowest-numbered server with enough free CPU and memory.",
    tradeoff: "Simple baseline; may leave earlier servers busy while higher-ID servers stay idle.",
  },
  {
    id: "BEST_FIT",
    title: "Best Fit",
    behavior: "Selects the eligible server leaving the least free CPU after placement.",
    tradeoff: "Packs fragmented capacity tightly; does not consider power or regional carbon.",
  },
  {
    id: "CONSOLIDATE",
    title: "Consolidate",
    behavior: "Prefers already powered-on servers (least free CPU); powers on a new server only if needed.",
    tradeoff: "Reduces idle-server base power (0.05 × CPU cap), while raising utilization on active servers.",
  },
  {
    id: "SPREAD",
    title: "Spread",
    behavior: "Selects the eligible server with the lowest current CPU utilization.",
    tradeoff: "Balances load across servers, but keeps more servers powered on (higher base power).",
  },
  {
    id: "CARBON_AWARE",
    title: "Carbon-Aware",
    behavior: "Selects the eligible server in the region with lowest current intensity (ties: powered-on, lowest ID).",
    tradeoff: "Lowers modeled emissions under regional multipliers; does not guarantee global minimum.",
  },
];

const WL_MODES = [
  { value: "poisson", label: "Poisson (stochastic background)" },
  { value: "factory_driven", label: "Factory-driven (Twin events only)" },
  { value: "hybrid", label: "Hybrid (Poisson + Factory events)" },
];

const MODE_DESC = {
  poisson: "Generates simulated background workloads via Poisson arrivals.",
  factory_driven: "Generates workloads exclusively from simulated factory telemetry, job events, and alerts.",
  hybrid: "Combines stochastic background Poisson arrivals with factory-driven event workloads.",
};

const estServerPowerKw = (srv) => {
  if (!srv.powered_on) return 0;
  const u = srv.cpu_cap > 0 ? srv.cpu_used / srv.cpu_cap : 0;
  return 0.05 * srv.cpu_cap + 0.1 * srv.cpu_cap * u;
};

function buildCloudRecommendations(s, c, agg) {
  const recs = [];
  if (!s || !c || !agg) return recs;

  if (c.queue.length > 0) {
    recs.push({
      priority: "high",
      condition: `${c.queue.length} workload(s) waiting in cloud queue`,
      action: "Inspect server CPU/memory headroom or advance simulation steps to clear queued demand.",
      reason: `Allocated CPU is ${agg.cpuUsed}/${agg.cpuCap} (${fmt(agg.cpuPct, 1)}%); memory is ${agg.memUsed}/${agg.memCap} GB.`,
    });
  }
  const highUtil = c.servers.filter((v) => v.utilisation >= 0.85);
  if (highUtil.length > 0) {
    recs.push({
      priority: "warn",
      condition: `${highUtil.length} server(s) at >=85% interface CPU threshold`,
      action: "Inspect server details below or evaluate SPREAD vs CONSOLIDATE in the What-If Lab.",
      reason: `Servers: ${highUtil.map((v) => `S${v.id} (${fmt(v.utilisation * 100, 0)}%)`).join(", ")}.`,
      href: "#/whatif",
      actionLabel: "What-If Lab",
    });
  }
  const activeCount = agg.activeServers;
  if (activeCount > 1 && agg.cpuPct < 35 && c.policy !== "CONSOLIDATE") {
    recs.push({
      priority: "info",
      condition: `${activeCount} servers powered on at ${fmt(agg.cpuPct, 1)}% aggregate CPU utilization`,
      action: "Compare CONSOLIDATE vs current policy in the What-If Lab to evaluate base-power trade-offs.",
      reason: "Each powered-on server incurs a simulated 0.05 × CPU_cap base load per hour.",
      href: "#/whatif",
      actionLabel: "Compare Policies",
    });
  }
  const intensities = c.servers.map((v) => v.intensity_kg_per_kwh);
  const spread = intensities.length ? Math.max(...intensities) - Math.min(...intensities) : 0;
  if (spread > 0.05 && c.policy !== "CARBON_AWARE") {
    recs.push({
      priority: "info",
      condition: `Regional carbon intensity varies (${fmt(Math.min(...intensities), 3)}–${fmt(Math.max(...intensities), 3)} kg/kWh)`,
      action: "Evaluate CARBON_AWARE placement in What-If Lab or switch policy non-destructively.",
      reason: "Simulated regional multipliers (0.6 / 1.0 / 1.4) create emissions differences across regions.",
      href: "#/whatif",
      actionLabel: "Compare Carbon-Aware",
    });
  }
  if ((s.metrics.workloads_generated_factory ?? 0) > 0) {
    recs.push({
      priority: "info",
      condition: `${s.metrics.workloads_generated_factory} factory-driven workloads generated`,
      action: "Inspect factory machines and active production schedules on the Digital Twin page.",
      reason: `Telemetry: ${c.workloads_by_source?.factory_telemetry ?? 0}, Job events: ${c.workloads_by_source?.factory_job_event ?? 0}, Alerts: ${c.workloads_by_source?.factory_alert ?? 0}.`,
      href: "#/twin",
      actionLabel: "Digital Twin",
    });
  }
  return recs;
}

export default function Cloud() {
  const t = useTwin("limit=40");
  const [nSteps, setNSteps] = useState(12);
  const [stepErr, setStepErr] = useState(null);
  const [selectedPolicy, setSelectedPolicy] = useState(null);
  const [selectedMode, setSelectedMode] = useState(null);
  const [policyMsg, setPolicyMsg] = useState(null);
  const [selectedServerId, setSelectedServerId] = useState(0);
  const [wlFilter, setWlFilter] = useState("All");
  const [tab, setTab] = useState("Infrastructure & Servers");

  const s = t.state;
  const c = s?.cloud;

  const activePolicy = selectedPolicy ?? c?.policy ?? "FIRST_FIT";
  const activeMode = selectedMode ?? c?.workload_mode ?? "poisson";
  const policyChanged = Boolean(c && (activePolicy !== c.policy || activeMode !== c.workload_mode));

  const agg = useMemo(() => {
    if (!s || !c) return null;
    const servers = c.servers || [];
    const cpuCap = servers.reduce((a, v) => a + v.cpu_cap, 0);
    const cpuUsed = servers.reduce((a, v) => a + v.cpu_used, 0);
    const memCap = servers.reduce((a, v) => a + v.mem_cap, 0);
    const memUsed = servers.reduce((a, v) => a + v.mem_used, 0);
    const activeServers = servers.filter((v) => v.powered_on).length;
    const runningWl = servers.reduce((a, v) => a + (v.workloads?.length ?? 0), 0);
    const currentPowerKw = servers.reduce((a, v) => a + estServerPowerKw(v), 0);
    const regions = [...new Set(servers.map((v) => v.region))].sort((a, b) => a - b);
    return {
      totalServers: servers.length,
      activeServers,
      idleServers: servers.length - activeServers,
      regions,
      cpuCap,
      cpuUsed,
      cpuFree: cpuCap - cpuUsed,
      cpuPct: cpuCap > 0 ? (cpuUsed / cpuCap) * 100 : 0,
      memCap,
      memUsed,
      memFree: memCap - memUsed,
      memPct: memCap > 0 ? (memUsed / memCap) * 100 : 0,
      runningWl,
      pendingWl: c.queue?.length ?? 0,
      completedWl: s.metrics?.workloads_completed ?? 0,
      currentPowerKw,
    };
  }, [s, c]);

  const serversByRegion = useMemo(() => {
    if (!c?.servers) return [];
    const map = new Map();
    for (const srv of c.servers) {
      if (!map.has(srv.region)) map.set(srv.region, []);
      map.get(srv.region).push(srv);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [c]);

  const selectedServer = useMemo(() => {
    if (!c?.servers?.length) return null;
    return c.servers.find((v) => v.id === selectedServerId) || c.servers[0];
  }, [c, selectedServerId]);

  const workloadRows = useMemo(() => {
    if (!c) return [];
    const rows = [];
    for (const q of c.queue || []) {
      rows.push({
        id: q.id,
        status: "PENDING",
        source: q.source || "poisson",
        factory_event: q.factory_event || "—",
        cpu: q.cpu,
        mem: q.mem,
        server: "Queued",
        remaining: "—",
      });
    }
    for (const srv of c.servers || []) {
      for (const w of srv.workloads || []) {
        rows.push({
          id: w.id,
          status: "RUNNING",
          source: w.source || "poisson",
          factory_event: w.factory_event || "—",
          cpu: w.cpu,
          mem: null,
          server: `Server ${srv.id} (R${srv.region})`,
          remaining: `${w.remaining}h`,
        });
      }
    }
    if (wlFilter === "Pending") return rows.filter((r) => r.status === "PENDING");
    if (wlFilter === "Running") return rows.filter((r) => r.status === "RUNNING");
    if (wlFilter === "Factory") return rows.filter((r) => r.source.startsWith("factory_"));
    if (wlFilter === "Alerts") return rows.filter((r) => r.source === "factory_alert");
    if (wlFilter === "Poisson") return rows.filter((r) => r.source === "poisson");
    return rows;
  }, [c, wlFilter]);

  const recentCloudEvents = useMemo(() => {
    const evs = t.events.data?.events || [];
    return evs.filter((e) => e.type === "allocation" || e.type === "workload_done").slice(0, 20);
  }, [t.events.data]);

  const recs = useMemo(() => buildCloudRecommendations(s, c, agg), [s, c, agg]);

  const applyPolicy = async () => {
    setPolicyMsg(null);
    const res = await t.act.run("cloudPolicy", {
      cloud_policy: activePolicy,
      cloud_workload_mode: activeMode,
    });
    if (res) {
      setSelectedPolicy(null);
      setSelectedMode(null);
      setPolicyMsg(
        `Applied ${res.cloud.policy} (${res.cloud.workload_mode}) at step ${res.step}. ` +
        "Existing workloads, Twin machines, active schedule, and energy totals were preserved.",
      );
    }
  };

  const runSteps = (count) => {
    const num = Number(count);
    if (!Number.isInteger(num) || num < 1 || num > 2000) {
      setStepErr("Steps must be an integer between 1 and 2000.");
      return;
    }
    setStepErr(null);
    setPolicyMsg(null);
    t.act.run("step", { steps: num });
  };

  const runningMachines = s?.machines?.filter((m) => m.status === "RUNNING").length ?? 0;

  return (
    <Page
      title="Cloud Resource Intelligence"
      sub="Integrated factory-to-cloud resource simulation. Demonstrates how factory events generate workloads and how allocation policies affect server utilization, energy, and modeled emissions (no external cloud provisioning)."
      actions={(
        <>
          <a className="btn secondary sm" href="#/whatif">What-If Lab →</a>
          <a className="btn ghost sm" href="#/twin">Digital Twin</a>
        </>
      )}
    >
      {t.loading && !s && <div className="card state"><span className="spinner" />Loading cloud simulation state…</div>}
      {t.error && !s && <ErrorState message={t.error} onRetry={t.reload} />}

      {s && c && agg && (
        <>
          {s.step === 0 && (
            <AlertCard
              severity="info"
              title="Simulation is at Step 0"
              detail="Advance steps here or on the Digital Twin page to generate factory/Poisson workloads and observe server allocations."
              action={<a className="btn secondary sm" href="#/twin">Open Digital Twin →</a>}
            />
          )}

          {/* 1. Cloud Infrastructure Overview */}
          <SectionHeader
            title="Cloud Infrastructure Overview"
            sub={`Session ${s.session_id} · Step ${s.step} (${String(s.hour_of_day).padStart(2, "0")}:00) · Instantaneous capacity vs cumulative workload totals.`}
            right={<Tag kind="Simulated" />}
          />
          <div className="grid g4" style={{ marginBottom: 14 }}>
            <KpiCard
              label="Servers (Active / Idle)"
              tag="Simulated"
              value={`${agg.activeServers} / ${agg.idleServers}`}
              sub={`${agg.totalServers} total across ${agg.regions.length} region(s): ${agg.regions.map((r) => `R${r}`).join(", ")}`}
            />
            <KpiCard
              label="Aggregate CPU Capacity"
              tag="Simulated"
              value={`${agg.cpuUsed} / ${agg.cpuCap} vCPU`}
              sub={`${fmt(agg.cpuPct, 1)}% allocated · ${agg.cpuFree} vCPU available`}
              hint="Sum of cpu_used divided by sum of cpu_cap across all servers (capacity-weighted)."
            />
            <KpiCard
              label="Aggregate Memory"
              tag="Simulated"
              value={`${agg.memUsed} / ${agg.memCap} GB`}
              sub={`${fmt(agg.memPct, 1)}% allocated · ${agg.memFree} GB available`}
            />
            <KpiCard
              label="Workloads (Run / Queue / Done)"
              tag="Simulated"
              value={`${agg.runningWl} / ${agg.pendingWl} / ${agg.completedWl}`}
              sub={`Policy: ${c.policy} · Mode: ${c.workload_mode}`}
              tone={agg.pendingWl > 0 ? "amber" : undefined}
            />
          </div>

          <div className="grid g4" style={{ marginBottom: 14 }}>
            <KpiCard
              label="Cloud Power Now"
              tag="Calculated"
              value={`${fmt(agg.currentPowerKw, 2)} kW`}
              sub="Linear model on powered-on servers"
            />
            <KpiCard
              label="Cumulative Cloud Energy"
              tag="Simulated"
              value={`${fmt(s.metrics.cloud_energy_kwh, 2)} kWh`}
              sub={`Mean active util: ${fmt(s.metrics.mean_cloud_utilisation_active * 100, 1)}%`}
            />
            <KpiCard
              label="Cumulative Cloud CO2"
              tag="Calculated"
              value={`${fmt(s.metrics.cloud_emissions_kg, 2)} kg CO2`}
              sub={`Combined Factory+Cloud: ${fmt(s.metrics.total_emissions_kg, 2)} kg`}
            />
            <KpiCard
              label="Mean Workload Wait"
              tag="Simulated"
              value={`${fmt(s.metrics.mean_workload_wait_steps, 2)} steps`}
              sub={`Generated: ${s.metrics.workloads_generated_poisson ?? 0} Poisson, ${s.metrics.workloads_generated_factory ?? 0} Factory`}
            />
          </div>

          {/* 2. Factory-to-Cloud Connectivity Visualization */}
          <Card
            title="Integrated Factory-to-Cloud Simulation Architecture"
            subtitle="Shows the actual implemented event and allocation pipeline inside the local simulation (not physical network traffic or external cloud telemetry)."
            tag="Simulated"
          >
            <div className="arch-flow">
              <a className="arch-node" href="#/twin">
                <div className="a-stage">1. Factory Floor</div>
                <div className="a-title">Machines</div>
                <div className="a-val">{runningMachines}/{s.machines.length} running</div>
                <div className="a-sub">Active schedule: {s.schedule?.active ? s.schedule.policy : "None"}</div>
              </a>
              <a className="arch-node" href="#/maintenance">
                <div className="a-stage">2. Events</div>
                <div className="a-title">Sensors &amp; Alerts</div>
                <div className="a-val">{s.metrics.failures ?? 0} fails · {s.metrics.jobs_completed ?? 0} jobs</div>
                <div className="a-sub">Triggers factory workloads</div>
              </a>
              <div className="arch-node">
                <div className="a-stage">3. Workload Gen</div>
                <div className="a-title">{c.workload_mode}</div>
                <div className="a-val">{(s.metrics.workloads_generated_factory ?? 0) + (s.metrics.workloads_generated_poisson ?? 0)} total</div>
                <div className="a-sub">Tel {c.workloads_by_source?.factory_telemetry ?? 0} · Job {c.workloads_by_source?.factory_job_event ?? 0} · Alert {c.workloads_by_source?.factory_alert ?? 0}</div>
              </div>
              <div className="arch-node">
                <div className="a-stage">4. Queue</div>
                <div className="a-title">Pending Buffer</div>
                <div className="a-val">{agg.pendingWl} pending</div>
                <div className="a-sub">Mean wait: {fmt(s.metrics.mean_workload_wait_steps, 2)} steps</div>
              </div>
              <div className="arch-node">
                <div className="a-stage">5. Allocator</div>
                <div className="a-title">{c.policy}</div>
                <div className="a-val">{agg.runningWl} running</div>
                <div className="a-sub">CPU &amp; memory fit check</div>
              </div>
              <div className="arch-node">
                <div className="a-stage">6. Cloud Infra</div>
                <div className="a-title">Simulated Servers</div>
                <div className="a-val">{agg.activeServers}/{agg.totalServers} active</div>
                <div className="a-sub">{agg.cpuUsed}/{agg.cpuCap} vCPU ({fmt(agg.cpuPct, 0)}%)</div>
              </div>
              <a className="arch-node" href="#/carbon">
                <div className="a-stage">7. Accounting</div>
                <div className="a-title">Energy &amp; CO2</div>
                <div className="a-val">{fmt(s.metrics.cloud_emissions_kg, 1)} kg CO2</div>
                <div className="a-sub">{fmt(s.metrics.cloud_energy_kwh, 1)} kWh simulated</div>
              </a>
            </div>
          </Card>

          <Tabs
            tabs={["Infrastructure & Servers", "Workloads & Queue", "Policies & Analytics", "Methodology & Recommendations"]}
            value={tab}
            onChange={setTab}
          />

          {tab === "Infrastructure & Servers" && (
            <div className="grid g2">
              <Card
                title="Simulated Cloud Servers by Region"
                subtitle="Thresholds (>=85% high, >=50% moderate) are UI capacity indicators, not server fault predictions."
                tag="Simulated"
              >
                {serversByRegion.map(([region, srvs]) => (
                  <div key={region} style={{ marginBottom: 14 }}>
                    <div className="sec-head" style={{ marginTop: 0, marginBottom: 6 }}>
                      <h2 style={{ fontSize: 13 }}>Region {region}</h2>
                      <span className="muted" style={{ fontSize: 12 }}>Intensity: {fmt(srvs[0].intensity_kg_per_kwh, 4)} kg CO2/kWh</span>
                    </div>
                    <div className="grid g2">
                      {srvs.map((v) => {
                        const memRatio = v.mem_cap > 0 ? v.mem_used / v.mem_cap : 0;
                        const statusText = !v.powered_on ? "Idle" : v.utilisation >= 0.85 ? "High util" : v.utilisation >= 0.5 ? "Moderate" : "Active";
                        return (
                          <button
                            key={v.id}
                            type="button"
                            className={`srv-card${selectedServer?.id === v.id ? " sel" : ""}`}
                            onClick={() => setSelectedServerId(v.id)}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                              <b>Server {v.id}</b>
                              <StatusBadge status={v.powered_on ? "RUNNING" : "IDLE"} label={statusText} />
                            </div>
                            <div className="mono muted" style={{ fontSize: 12 }}>
                              CPU {v.cpu_used}/{v.cpu_cap} ({fmt(v.utilisation * 100, 0)}%) · Mem {v.mem_used}/{v.mem_cap} GB
                            </div>
                            <Bar value={v.utilisation} color={v.utilisation >= 0.85 ? "#cf3b3b" : v.utilisation >= 0.5 ? "#d97706" : "#0e9384"} />
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              Mem {fmt(memRatio * 100, 0)}% · {fmt(estServerPowerKw(v), 2)} kW · {v.workloads.length} workload(s)
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </Card>

              <Card
                title={selectedServer ? `Server ${selectedServer.id} Inspector` : "Server Inspector"}
                subtitle="Select any simulated server card to inspect capacity, power model output, and active workloads."
                tag="Simulated"
              >
                {selectedServer ? (
                  <>
                    <div className="kv-grid" style={{ marginBottom: 12 }}>
                      <div className="kv-item"><div className="k">Server / Region</div><div className="v">S{selectedServer.id} · Region {selectedServer.region}</div></div>
                      <div className="kv-item"><div className="k">State</div><div className="v">{selectedServer.powered_on ? "Powered On" : "Idle (0 kW)"}</div></div>
                      <div className="kv-item"><div className="k">CPU Allocation</div><div className="v">{selectedServer.cpu_used} / {selectedServer.cpu_cap} vCPU</div></div>
                      <div className="kv-item"><div className="k">Memory Allocation</div><div className="v">{selectedServer.mem_used} / {selectedServer.mem_cap} GB</div></div>
                      <div className="kv-item"><div className="k">Est. Power</div><div className="v">{fmt(estServerPowerKw(selectedServer), 3)} kW</div></div>
                      <div className="kv-item"><div className="k">Carbon Intensity</div><div className="v">{fmt(selectedServer.intensity_kg_per_kwh, 4)} kg/kWh</div></div>
                    </div>
                    <h2 style={{ fontSize: 13, marginBottom: 6 }}>Active Workloads on Server {selectedServer.id}</h2>
                    {selectedServer.workloads.length === 0 ? (
                      <EmptyState title="No active workloads" detail="Server is currently idle." />
                    ) : (
                      <Table
                        maxHeight={200}
                        columns={[
                          { key: "id", label: "ID", render: (w) => <span className="mono">{w.id}</span> },
                          { key: "cpu", label: "CPU", num: true },
                          { key: "remaining", label: "Rem. h", num: true },
                          { key: "source", label: "Source" },
                          { key: "factory_event", label: "Factory event", render: (w) => w.factory_event || "—" },
                        ]}
                        rows={selectedServer.workloads}
                      />
                    )}
                  </>
                ) : (
                  <EmptyState title="No server selected" />
                )}
              </Card>
            </div>
          )}

          {tab === "Workloads & Queue" && (
            <div className="grid g2">
              <Card
                title="Workload Source Distribution"
                subtitle={`Active mode: ${c.workload_mode} — ${MODE_DESC[c.workload_mode] || ""}`}
                tag="Simulated"
              >
                <BarChart
                  labels={["Poisson", "Telemetry", "Job Events", "Alerts"]}
                  yLabel="Generated count"
                  digits={0}
                  series={[{
                    name: "Generated workloads",
                    values: [
                      c.workloads_by_source?.poisson ?? 0,
                      c.workloads_by_source?.factory_telemetry ?? 0,
                      c.workloads_by_source?.factory_job_event ?? 0,
                      c.workloads_by_source?.factory_alert ?? 0,
                    ],
                    color: "#0d9488",
                  }]}
                />
                <div className="kv-grid" style={{ marginTop: 10 }}>
                  <div className="kv-item"><div className="k">Total Generated</div><div className="v">{(s.metrics.workloads_generated_poisson ?? 0) + (s.metrics.workloads_generated_factory ?? 0)}</div></div>
                  <div className="kv-item"><div className="k">Running Now</div><div className="v">{agg.runningWl}</div></div>
                  <div className="kv-item"><div className="k">Pending in Queue</div><div className="v">{agg.pendingWl}</div></div>
                  <div className="kv-item"><div className="k">Completed (Cumul.)</div><div className="v">{agg.completedWl}</div></div>
                </div>
              </Card>

              <Card
                title={`Active & Pending Workload Queue (${workloadRows.length})`}
                subtitle="Shows current pending queue and running server workloads. Completed history is tracked via aggregate totals and event logs."
                tag="Simulated"
              >
                <div className="filter-pills" style={{ marginBottom: 8 }}>
                  {["All", "Pending", "Running", "Factory", "Alerts", "Poisson"].map((f) => (
                    <button key={f} type="button" className={`filter-pill${wlFilter === f ? " on" : ""}`} onClick={() => setWlFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
                {workloadRows.length === 0 ? (
                  <EmptyState title="No matching active or queued workloads" detail="Advance simulation steps or change filter." />
                ) : (
                  <Table
                    maxHeight={240}
                    columns={[
                      { key: "id", label: "ID", render: (r) => <span className="mono">{r.id}</span> },
                      { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status === "RUNNING" ? "RUNNING" : "MAINTENANCE"} label={r.status} /> },
                      { key: "source", label: "Source" },
                      { key: "cpu", label: "CPU", num: true },
                      { key: "mem", label: "Mem GB", num: true, render: (r) => (r.mem === null ? "—" : r.mem) },
                      { key: "server", label: "Server" },
                      { key: "remaining", label: "Rem.", num: true },
                    ]}
                    rows={workloadRows}
                  />
                )}
              </Card>
            </div>
          )}

          {tab === "Policies & Analytics" && (
            <>
              <Card
                title="Non-Destructive Resource Allocation Policy & Simulation Controls"
                subtitle="Applies policy/mode to subsequent workload placements via POST /api/twin/cloud-policy without migrating existing workloads or resetting factory state."
                tag="Simulated"
              >
                <div className="policy-grid" style={{ marginBottom: 12 }}>
                  {POLICIES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`policy-card${activePolicy === p.id ? " on" : ""}`}
                      onClick={() => { setSelectedPolicy(p.id); setPolicyMsg(null); }}
                    >
                      <div className="p-title">
                        <span>{p.title}</span>
                        {c.policy === p.id && <StatusBadge status="HEALTHY" label="Active" />}
                      </div>
                      <div className="p-desc">{p.behavior}</div>
                      <div className="p-tradeoff"><b>Trade-off:</b> {p.tradeoff}</div>
                    </button>
                  ))}
                </div>

                <div className="row">
                  <Select label="Workload mode" value={activeMode} onChange={(m) => { setSelectedMode(m); setPolicyMsg(null); }} options={WL_MODES} />
                  <Button variant="primary" loading={t.act.loading} disabled={t.act.loading || !policyChanged} onClick={applyPolicy}>
                    Apply Policy &amp; Mode
                  </Button>
                  <Button variant="secondary" disabled={t.act.loading} onClick={() => runSteps(1)}>Step ×1</Button>
                  <NumInput label="Run steps (1–2000)" value={nSteps} min={1} max={2000} step={1} onChange={setNSteps} />
                  <Button variant="secondary" disabled={t.act.loading} onClick={() => runSteps(nSteps)}>Run Steps</Button>
                  <Busy on={t.act.loading} text="Updating simulation…" />
                </div>
                <ErrorNote error={stepErr || t.act.error} />
                {policyMsg && <div className="notice ok" style={{ marginTop: 10 }}>{policyMsg}</div>}
              </Card>

              <div className="grid g2">
                <ChartContainer title="Current Server CPU & Memory Utilization (%)" subtitle="Instantaneous snapshot across configured servers." tag="Simulated">
                  <BarChart
                    labels={c.servers.map((v) => `S${v.id} (R${v.region})`)}
                    yLabel="Utilization %"
                    series={[
                      { name: "CPU %", values: c.servers.map((v) => v.utilisation * 100), color: "#0d9488" },
                      { name: "Memory %", values: c.servers.map((v) => (v.mem_cap > 0 ? (v.mem_used / v.mem_cap) * 100 : 0)), color: "#1d4ed8" },
                    ]}
                  />
                </ChartContainer>

                <ChartContainer
                  title="Cumulative Cloud Energy Over Session"
                  subtitle={t.history.length > 1 ? `Recorded across ${t.history.length} session snapshots.` : "Advance simulation steps to record a multi-step energy trend."}
                  tag="Simulated"
                >
                  {t.history.length > 1 ? (
                    <LineChart
                      x={t.history.map((h) => h.label)}
                      xFormat={(v) => String(v)}
                      yLabel="Energy (kWh)"
                      series={[{ name: "Cloud Energy (kWh)", values: t.history.map((h) => h.cloudEnergy), color: "#0d9488" }]}
                    />
                  ) : (
                    <EmptyState title="Single snapshot only" detail="Run simulation steps to observe cumulative cloud energy over time." />
                  )}
                </ChartContainer>
              </div>

              <Card title={`Recent Cloud Allocation & Completion Events (${recentCloudEvents.length})`} tag="Simulated">
                {recentCloudEvents.length === 0 ? (
                  <EmptyState title="No cloud events yet" detail="Run simulation steps to see allocation candidate evaluations." />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {recentCloudEvents.slice(0, 10).map((e, i) => (
                      <details className="collapse" key={`${e.step}-${e.entity}-${i}`}>
                        <summary>
                          <span>Step {e.step}: {e.message}</span>
                          <span className="muted" style={{ fontSize: 12 }}>{e.type}</span>
                        </summary>
                        <div className="collapse-body">
                          {e.details?.candidates ? (
                            <Table
                              columns={[
                                { key: "server", label: "Server", num: true },
                                { key: "free_cpu_after", label: "Free CPU after", num: true },
                                { key: "utilisation", label: "Util", num: true },
                                { key: "powered_on", label: "On", render: (r) => (r.powered_on ? "Yes" : "No") },
                                { key: "intensity_kg_per_kwh", label: "kg/kWh", num: true },
                              ]}
                              rows={e.details.candidates}
                            />
                          ) : (
                            <p className="muted" style={{ margin: 0 }}>{e.message}</p>
                          )}
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}

          {tab === "Methodology & Recommendations" && (
            <div className="grid g2">
              <Card title="Operational Recommendations" subtitle="Deterministic rules from live simulated cloud state." tag="Calculated">
                {recs.length === 0 ? (
                  <EmptyState title="No immediate capacity or intensity alerts" detail="Current simulated cloud capacity and distribution are balanced." />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {recs.map((rec, i) => <RecommendationCard key={i} {...rec} />)}
                  </div>
                )}
              </Card>

              <Card title="Simulation Methodology & Provenance" tag="Assumed">
                <CollapsibleSection title="Server Power & Carbon Equations" defaultOpen={true}>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ink-secondary)" }}>
                    <li><b>Power model (per powered-on server):</b> <span className="mono">P(kW) = 0.05 × cpu_cap + 0.10 × cpu_cap × (cpu_used / cpu_cap)</span>; idle servers consume <span className="mono">0 kW</span>. Each step is 1 hour, so kW numerically equals kWh/step.</li>
                    <li><b>Regional intensity:</b> <span className="mono">factor × REGION_MULT[region] × CARBON_PROFILE[hour]</span> with assumed multipliers <span className="mono">[0.6, 1.0, 1.4]</span>.</li>
                    <li><b>Factory-to-cloud sizing:</b> Telemetry (2–4 CPU), Job start/done (2 CPU, 4 GB), Maintenance/Failure alerts (4 CPU, 16 GB), capped at 12 factory workloads/step.</li>
                  </ul>
                </CollapsibleSection>
                <div style={{ marginTop: 10 }}>
                  <CollapsibleSection title="Explicit Scope & Simulation Limitations" defaultOpen={true}>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ink-secondary)" }}>
                      <li>No external cloud provider (AWS, Azure, GCP) is connected or provisioned.</li>
                      <li>No physical server electricity consumption or external network latency is measured.</li>
                      <li>No real cloud billing rates are used; regional carbon values are simulation assumptions.</li>
                      <li>Cloud emissions and factory emissions are tracked separately and summed once in <span className="mono">total_emissions_kg</span>.</li>
                    </ul>
                  </CollapsibleSection>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
    </Page>
  );
}
