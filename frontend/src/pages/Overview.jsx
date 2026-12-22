import React from "react";
import { get } from "../api.js";
import { useApi } from "../hooks.js";
import { fmt, prob, shortDate } from "../format.js";
import {
  AlertCard, Button, Card, CollapsibleSection, EmptyState, ErrorState,
  KpiCard, Page, RecommendationCard, SectionHeader, SkeletonGrid, StatusBadge, Table, Tag,
} from "../components/ui.jsx";

function buildRecommendations(twin, maintThreshold, carbonCfg) {
  const recs = [];
  if (!twin) return recs;

  const machines = twin.machines || [];
  const sch = twin.schedule || {};
  const cloud = twin.cloud || {};
  const m = twin.metrics || {};
  const notStarted = twin.step === 0 && !sch.active;

  const failed = machines.filter((x) => x.status === "FAILED");
  if (failed.length > 0) {
    recs.push({
      priority: "high",
      condition: `${failed.length} failed machine(s): ${failed.map((x) => `M${x.id}`).join(", ")}`,
      action: "Inspect failed equipment and advance recovery in Digital Twin",
      reason: "Machines in FAILED state block planned capacity until repair steps complete.",
      href: "#/twin",
      actionLabel: "Open Digital Twin",
    });
  }

  if (typeof maintThreshold === "number") {
    const highRisk = machines.filter((x) => x.risk !== null && x.risk !== undefined && x.risk >= maintThreshold);
    if (highRisk.length > 0) {
      recs.push({
        priority: "high",
        condition: `Elevated model-derived risk on ${highRisk.map((x) => `M${x.id} (${prob(x.risk)})`).join(", ")}`,
        action: "Assess sensor inputs or run predictive maintenance check",
        reason: `Score meets or exceeds the validation threshold (${prob(maintThreshold)}). Classifier score is an uncalibrated indicator.`,
        href: "#/maintenance",
        actionLabel: "Assess Machine Health",
      });
    }
  }

  if (sch.active && ((sch.actual?.interrupted_jobs ?? 0) > 0 || (sch.actual?.delayed_jobs ?? 0) > 0)) {
    recs.push({
      priority: "medium",
      condition: `${sch.actual.interrupted_jobs} interrupted, ${sch.actual.delayed_jobs} delayed scheduled job(s)`,
      action: "Review schedule deviations and recovery routing",
      reason: "Active schedule experienced machine unavailability or mid-run interruptions.",
      href: "#/twin",
      actionLabel: "Inspect Schedule",
    });
  }

  const pendingQueue = (twin.job_queue || []).length;
  if (notStarted) {
    recs.push({
      priority: "info",
      condition: "Digital Twin is at Step 0 (not started)",
      action: "Initialize or run Digital Twin steps, or generate a production schedule",
      reason: "Operational KPIs remain in standby until simulation steps or a dispatched schedule are executed.",
      href: "#/twin",
      actionLabel: "Open Digital Twin",
    });
  } else if (pendingQueue > 0 && !sch.active) {
    recs.push({
      priority: "medium",
      condition: `${pendingQueue} unscheduled job(s) in Twin queue with no active dispatched schedule`,
      action: "Generate and optimize a Twin-derived production schedule",
      reason: "Jobs are currently processed FIFO without cost, carbon, peak-demand, or risk optimization.",
      href: "#/scheduling",
      actionLabel: "Plan Production",
    });
  }

  const cloudUtil = m.mean_cloud_utilisation_active ?? 0;
  const cloudQueue = (cloud.queue || []).length;
  if (cloudQueue > 0 || cloudUtil >= 0.8 || (twin.step > 0 && cloud.policy === "FIRST_FIT" && cloud.workload_mode === "poisson")) {
    recs.push({
      priority: cloudQueue > 0 || cloudUtil >= 0.8 ? "medium" : "info",
      condition: cloudQueue > 0
        ? `${cloudQueue} cloud workload(s) queued (utilisation ${fmt(cloudUtil * 100, 0)}%)`
        : `Cloud running ${cloud.policy} (${cloud.workload_mode} arrivals)`,
      action: "Review cloud allocation policy or factory-driven workload coupling",
      reason: "Switching to CONSOLIDATE or CARBON_AWARE in Cloud Resources preserves active factory progress.",
      href: "#/cloud",
      actionLabel: "Open Cloud Resources",
    });
  }

  if (carbonCfg?.active_id && String(carbonCfg.active_id).startsWith("scenario_")) {
    recs.push({
      priority: "info",
      condition: `Active emission factor uses illustrative preset (${carbonCfg.active_id})`,
      action: "Verify or configure a custom grid emission factor for reporting",
      reason: "Scenario presets are round-number assumptions rather than published grid intensity factors.",
      href: "#/carbon",
      actionLabel: "Configure Carbon",
    });
  }

  return recs;
}

export default function Overview() {
  const ov = useApi((s) => get("/overview", s));
  const tw = useApi((s) => get("/twin/state", s));
  const ms = useApi((s) => get("/maintenance/status", s));
  const ev = useApi((s) => get("/energy/validation", s));

  const refreshing = ov.loading || tw.loading || ms.loading || ev.loading;
  const refreshAll = () => { ov.reload(); tw.reload(); ms.reload(); ev.reload(); };

  const twin = tw.data;
  const over = ov.data;
  const mStatus = ms.data;
  const eVal = ev.data;

  const machines = twin?.machines || [];
  const metrics = twin?.metrics || {};
  const sch = twin?.schedule || {};
  const notStarted = Boolean(twin && twin.step === 0 && !sch.active && (metrics.total_energy_kwh ?? 0) === 0);

  const runningCount = machines.filter((m) => m.status === "RUNNING").length;
  const idleCount = machines.filter((m) => m.status === "IDLE").length;
  const failedCount = machines.filter((m) => m.status === "FAILED").length;
  const maintCount = machines.filter((m) => m.status === "MAINTENANCE").length;
  const pendingJobs = twin
    ? (twin.job_queue?.length ?? 0) + (sch.active ? ((sch.actual?.pending_jobs ?? 0) + (sch.actual?.interrupted_jobs ?? 0)) : 0)
    : null;

  const threshold = mStatus?.threshold;
  const highRiskMachines = typeof threshold === "number"
    ? machines.filter((m) => m.risk !== null && m.risk !== undefined && m.risk >= threshold)
    : [];

  const alerts = [];
  if (twin) {
    machines.filter((m) => m.status === "FAILED").forEach((m) => {
      alerts.push({
        severity: "critical",
        title: `Machine M${m.id} (${m.type}) has failed`,
        detail: `Tool wear ${fmt(m.wear, 0)} min · model risk ${m.risk === null ? "Unknown" : prob(m.risk)}. Repair timer active in Digital Twin.`,
        meta: <StatusBadge status="FAILED" />,
        action: <a className="btn secondary sm" href="#/twin">Inspect →</a>,
      });
    });
    machines.filter((m) => m.status === "MAINTENANCE").forEach((m) => {
      alerts.push({
        severity: "warning",
        title: `Machine M${m.id} (${m.type}) undergoing maintenance`,
        detail: `Tool wear ${fmt(m.wear, 0)} min · temporarily offline for scheduled maintenance steps.`,
        meta: <StatusBadge status="MAINTENANCE" />,
      });
    });
    highRiskMachines.filter((m) => m.status === "RUNNING").forEach((m) => {
      alerts.push({
        severity: "warning",
        title: `High failure risk detected on running machine M${m.id}`,
        detail: `Model-derived score ${prob(m.risk)} meets/exceeds threshold ${prob(threshold)} (uncalibrated indicator, not hourly failure rate).`,
        meta: <StatusBadge status="HIGH" label="HIGH RISK" />,
        action: <a className="btn secondary sm" href="#/maintenance">Assess →</a>,
      });
    });
    if (sch.active && ((sch.actual?.interrupted_jobs ?? 0) > 0 || (sch.actual?.delayed_jobs ?? 0) > 0)) {
      alerts.push({
        severity: "warning",
        title: "Dispatched schedule deviations recorded",
        detail: `${sch.actual.interrupted_jobs} interrupted · ${sch.actual.delayed_jobs} delayed · tardiness ${sch.actual.total_tardiness_h} h.`,
        meta: <StatusBadge status="warn" label="DEVIATION" />,
        action: <a className="btn secondary sm" href="#/twin">View Schedule →</a>,
      });
    }
  }

  const recommendations = buildRecommendations(twin, threshold, over?.carbon);

  return (
    <Page
      title="Factory Command Center"
      sub="Operational overview of simulated factory assets, energy, emissions, active schedules, and deterministic advisories."
      actions={
        <Button variant="secondary" size="sm" loading={refreshing} onClick={refreshAll}>
          Refresh status
        </Button>
      }
    >
      {/* A. Factory Status Summary */}
      <SectionHeader
        title="Factory Status Summary"
        sub={twin
          ? (notStarted
            ? "Simulation session is at Step 0 (standby). Start steps in Digital Twin to generate simulated operational metrics."
            : `Active simulation session (mode: ${twin.execution_mode}, revision ${twin.revision}).`)
          : "Live state from Digital Twin simulation."}
        right={twin && (
          <span className="row" style={{ gap: 6, alignItems: "center" }}>
            <Tag kind="Simulated" />
            <StatusBadge
              status={notStarted ? "neutral" : (failedCount > 0 ? "danger" : "ok")}
              label={notStarted ? "Not Started" : (failedCount > 0 ? `${failedCount} Failed` : "Operational")}
            />
          </span>
        )}
      />

      {tw.loading && !twin && <SkeletonGrid count={6} />}
      {tw.error && !twin && <ErrorState title="Twin status unavailable" message={tw.error} onRetry={tw.reload} />}
      {twin && (
        <div className="grid g6">
          <KpiCard
            label="Running Machines"
            value={notStarted ? "Not started" : runningCount}
            unavailable={notStarted}
            sub={notStarted ? `${machines.length} configured (standby)` : `of ${machines.length} total machines`}
            tone={runningCount > 0 ? "info" : undefined}
          />
          <KpiCard
            label="Idle Machines"
            value={notStarted ? "Not started" : idleCount}
            unavailable={notStarted}
            sub={notStarted ? "Awaiting first simulation step" : "Available for job assignment"}
            tone={!notStarted && idleCount > 0 ? "ok" : undefined}
          />
          <KpiCard
            label="Failed / Maint."
            value={notStarted ? "Not started" : `${failedCount} / ${maintCount}`}
            unavailable={notStarted}
            sub={notStarted ? "No active faults" : `${failedCount} failed · ${maintCount} maintenance`}
            tone={failedCount > 0 ? "danger" : maintCount > 0 ? "warn" : undefined}
          />
          <KpiCard
            label="Completed Jobs"
            value={notStarted ? "Not started" : fmt(metrics.jobs_completed, 0)}
            unavailable={notStarted}
            sub={sch.active ? `${sch.actual?.completed_jobs ?? 0}/${sch.jobs?.length ?? 0} in dispatched plan` : "Simulated production jobs"}
          />
          <KpiCard
            label="Pending Jobs"
            value={notStarted ? "Not started" : pendingJobs}
            unavailable={notStarted}
            sub={notStarted ? "Queue empty at Step 0" : `${twin.job_queue?.length ?? 0} queued${sch.active ? ` · ${sch.actual?.pending_jobs ?? 0} scheduled` : ""}`}
          />
          <KpiCard
            label="Simulation Time"
            value={notStarted ? "Step 0" : `Step ${twin.step}`}
            sub={`Clock ${String(twin.hour_of_day).padStart(2, "0")}:00 · ${twin.execution_mode}`}
          />
        </div>
      )}

      {/* B. Energy & Sustainability Summary */}
      <SectionHeader
        title="Energy & Sustainability Summary"
        sub="Simulated operational energy and carbon estimates (kept separate from historical 2018 Steel benchmark data)."
      />
      {(tw.loading && !twin) || (ov.loading && !over) ? (
        <SkeletonGrid count={5} />
      ) : (
        <>
          {ov.error && !over && <ErrorState title="Carbon config unavailable" message={ov.error} onRetry={ov.reload} />}
          <div className="grid g4">
            <KpiCard
              label="Simulated Factory Energy"
              tag="Simulated"
              value={!twin ? "Unavailable" : notStarted ? "Not started" : `${fmt(metrics.factory_energy_kwh, 1)} kWh`}
              unavailable={!twin || notStarted}
              sub={twin && !notStarted ? `Dispatched ${fmt(metrics.dispatched_energy_kwh, 1)} · standby ${fmt(metrics.standby_energy_kwh, 1)} kWh` : "Run Twin steps to accumulate"}
            />
            <KpiCard
              label="Simulated Cloud Energy"
              tag="Simulated"
              value={!twin ? "Unavailable" : notStarted ? "Not started" : `${fmt(metrics.cloud_energy_kwh, 1)} kWh`}
              unavailable={!twin || notStarted}
              sub={twin ? `Policy ${twin.cloud?.policy} · ${twin.cloud?.workload_mode}` : "Assumed server power model"}
            />
            <KpiCard
              label="Est. Factory Emissions"
              tag="Calculated"
              value={!twin ? "Unavailable" : notStarted ? "Not started" : `${fmt(metrics.factory_emissions_kg, 1)} kg CO₂`}
              unavailable={!twin || notStarted}
              sub={twin && !notStarted ? `Dispatched jobs ${fmt(metrics.dispatched_emissions_kg, 1)} kg CO₂` : "Energy × hourly carbon multiplier"}
            />
            <KpiCard
              label="Est. Cloud Emissions"
              tag="Calculated"
              value={!twin ? "Unavailable" : notStarted ? "Not started" : `${fmt(metrics.cloud_emissions_kg, 1)} kg CO₂`}
              unavailable={!twin || notStarted}
              sub={over?.carbon?.active ? `Active factor ${fmt(over.carbon.active.factor_kg_per_kwh, 4)} kg/kWh (${over.carbon.active_id})` : "Regional & hourly multipliers"}
              hint={over?.carbon?.active ? `${over.carbon.active.type}. Source: ${over.carbon.active.source}.` : undefined}
            />
          </div>
          {over?.carbon?.active && (
            <div className="notice info" style={{ marginTop: 10, marginBottom: 0 }}>
              <b>Active Carbon Factor:</b> <span className="mono">{fmt(over.carbon.active.factor_kg_per_kwh, 4)} kg CO₂/kWh</span> ({over.carbon.active_id} · {over.carbon.active.type} · Source: {over.carbon.active.source}).
            </div>
          )}
        </>
      )}

      {/* C. Machine Health & Operational Alerts + D. Intelligent Recommendations */}
      <div className="grid g2" style={{ marginTop: 18 }}>
        <Card
          title="Machine Health & Operational Alerts"
          tag="Simulated"
          subtitle={typeof threshold === "number" ? `Failure risk evaluated against Module 1 threshold (${prob(threshold)}). Unknown risk is never treated as zero.` : undefined}
        >
          {!twin && tw.loading && <p className="muted"><span className="spinner" />Loading machine telemetry…</p>}
          {!twin && tw.error && <ErrorState title="Machine state unavailable" message={tw.error} onRetry={tw.reload} />}
          {twin && (
            <>
              {alerts.length > 0 ? (
                <div className="alert-list" style={{ marginBottom: 12 }}>
                  {alerts.map((a, idx) => <AlertCard key={idx} {...a} />)}
                </div>
              ) : (
                <div className="notice ok" style={{ marginBottom: 12 }}>
                  {notStarted
                    ? "No active alerts — simulation has not started yet."
                    : "No active machine failures, high-risk alerts, or schedule interruptions."}
                </div>
              )}
              <Table
                maxHeight={230}
                columns={[
                  { key: "id", label: "Machine", render: (m) => <b>M{m.id} ({m.type})</b> },
                  { key: "status", label: "Status", render: (m) => <StatusBadge status={m.status} /> },
                  { key: "wear", label: "Wear", num: true, render: (m) => `${fmt(m.wear, 0)} min` },
                  { key: "job", label: "Active Job", render: (m) => m.job || "—" },
                  {
                    key: "risk",
                    label: "Model Risk",
                    num: true,
                    render: (m) => (m.risk === null || m.risk === undefined
                      ? <span className="pill-soft">Unknown</span>
                      : <span className={typeof threshold === "number" && m.risk >= threshold ? "neg" : ""}>{prob(m.risk)}</span>),
                  },
                ]}
                rows={machines}
              />
            </>
          )}
        </Card>

        <Card
          title="Intelligent Recommendations"
          subtitle="Deterministic advisories derived strictly from current Twin state, model thresholds, and active configuration."
        >
          {!twin && tw.loading && <p className="muted"><span className="spinner" />Evaluating operational rules…</p>}
          {!twin && tw.error && <ErrorState title="Recommendations unavailable" message={tw.error} onRetry={tw.reload} />}
          {twin && recommendations.length === 0 && (
            <EmptyState title="No immediate actions required" detail="Simulation is running normally with no pending advisories." />
          )}
          {twin && recommendations.length > 0 && (
            <div className="rec-list">
              {recommendations.map((rec, i) => <RecommendationCard key={i} {...rec} />)}
            </div>
          )}
        </Card>
      </div>

      {/* E. Production Schedule Progress */}
      <SectionHeader
        title="Production Schedule Progress"
        sub="Tracks any optimization schedule currently dispatched to the Digital Twin."
      />
      {!twin && tw.loading && <SkeletonGrid count={4} />}
      {twin && !sch.active && (
        <EmptyState
          title="No active dispatched schedule"
          detail="Generate a Twin-derived scenario in Production Scheduling, select a schedule in Joint Optimization, and dispatch it to the Digital Twin."
          action={
            <div className="row" style={{ justifyContent: "center" }}>
              <a className="btn sm" href="#/scheduling">Plan Production</a>
              <a className="btn secondary sm" href="#/optimization">Optimize Schedule</a>
            </div>
          }
        />
      )}
      {twin && sch.active && (
        <Card
          title={`Dispatched Schedule: ${sch.candidate_id}`}
          tag="Simulated"
          right={
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <StatusBadge
                status={sch.actual?.all_completed ? "COMPLETED" : "RUNNING"}
                label={sch.actual?.all_completed ? "Completed" : "Ongoing"}
              />
              <a className="btn secondary sm" href="#/twin">Open Digital Twin →</a>
            </div>
          }
        >
          <div className="grid g4">
            <KpiCard
              label="Planned vs Actual Makespan"
              value={`${sch.planned?.makespan_h ?? "—"}h vs ${sch.actual?.actual_makespan_h ?? 0}h`}
              sub={sch.actual?.all_completed ? "Schedule execution finished" : `${sch.actual?.elapsed_steps ?? 0}h elapsed since dispatch`}
              tone={sch.actual?.all_completed ? "ok" : "info"}
            />
            <KpiCard
              label="Scheduled Jobs"
              value={`${sch.actual?.completed_jobs ?? 0} / ${sch.jobs?.length ?? 0}`}
              sub={`${sch.actual?.running_jobs ?? 0} running · ${sch.actual?.pending_jobs ?? 0} pending`}
            />
            <KpiCard
              label="Delayed / Interrupted"
              value={`${sch.actual?.delayed_jobs ?? 0} / ${sch.actual?.interrupted_jobs ?? 0}`}
              sub={`Total tardiness ${sch.actual?.total_tardiness_h ?? 0} h`}
              tone={(sch.actual?.interrupted_jobs ?? 0) > 0 ? "danger" : (sch.actual?.delayed_jobs ?? 0) > 0 ? "warn" : "ok"}
            />
            <KpiCard
              label="Dispatched Job Energy"
              value={`${fmt(sch.actual?.dispatched_energy_kwh, 1)} kWh`}
              sub={`Planned ${fmt(sch.planned?.total_energy_kwh, 1)} kWh · ${fmt(sch.actual?.dispatched_emissions_kg, 1)} kg CO₂`}
            />
          </div>
        </Card>
      )}

      {/* F. Quick Actions */}
      <SectionHeader title="Quick Actions" sub="Navigate directly to operational, planning, and simulation workflows." />
      <div className="quick-grid">
        <a className="quick-link" href="#/twin">
          <strong>Open Digital Twin</strong>
          <span>Run simulation steps &amp; monitor machines</span>
        </a>
        <a className="quick-link" href="#/maintenance">
          <strong>Assess Machine Health</strong>
          <span>Score sensor risk &amp; inspect explanations</span>
        </a>
        <a className="quick-link" href="#/scheduling">
          <strong>Plan Production</strong>
          <span>Compare policies on Twin or benchmark scenarios</span>
        </a>
        <a className="quick-link" href="#/optimization">
          <strong>Optimize Schedule</strong>
          <span>Run Pareto trade-offs &amp; dispatch to Twin</span>
        </a>
        <a className="quick-link" href="#/whatif">
          <strong>Run What-If Experiment</strong>
          <span>Compare cloud, maintenance &amp; parameter sweeps</span>
        </a>
      </div>

      {/* G. Research & Data Provenance (Collapsible) */}
      <div style={{ marginTop: 20 }}>
        <CollapsibleSection
          title="Model Performance & Data Provenance"
          summary="Benchmark metrics, historical dataset metadata, and methodology disclosures"
          defaultOpen={false}
        >
          <div style={{ paddingTop: 12 }}>
            {over?.dataset_notice && <div className="notice" style={{ marginBottom: 12 }}>{over.dataset_notice}</div>}
            {(ov.error || ev.error || ms.error) && (
              <ErrorState title="Some provenance details are unavailable" message={ov.error || ev.error || ms.error} onRetry={refreshAll} />
            )}
            <div className="grid g2">
              <Card title="Predictive Maintenance Benchmark" tag="Predicted">
                {over?.maintenance ? (
                  <>
                    <Table
                      columns={[{ key: "k", label: "Metric" }, { key: "v", label: "Value", num: true }]}
                      rows={[
                        { k: "Selected model", v: over.maintenance.model.replace("_", " ") },
                        { k: "Test PR-AUC", v: fmt(over.maintenance.test_pr_auc, 3) },
                        { k: "Test Recall / Precision", v: `${prob(over.maintenance.test_recall)} / ${prob(over.maintenance.test_precision)}` },
                        { k: "Decision threshold (val-tuned)", v: mStatus ? fmt(mStatus.threshold, 2) : "Unavailable" },
                        { k: "Split (train / val / test)", v: mStatus ? `${mStatus.split_sizes.train} / ${mStatus.split_sizes.validation} / ${mStatus.split_sizes.test}` : "Unavailable" },
                      ]}
                    />
                    <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>
                      {mStatus?.dataset_note || "AI4I 2020 is a synthetic benchmark; metrics do not prove real-world accuracy."}
                    </p>
                  </>
                ) : (
                  <p className="muted">Maintenance summary unavailable.</p>
                )}
              </Card>

              <Card title="Historical Steel Energy Forecast" tag="Observed">
                {over?.energy ? (
                  <>
                    <Table
                      columns={[{ key: "k", label: "Metric" }, { key: "v", label: "Value", num: true }]}
                      rows={[
                        { k: "Selected day-ahead model", v: over.energy.model.replace(/_/g, " ") },
                        { k: "Test MAE vs yesterday baseline", v: `${fmt(over.energy.test_mae_kwh)} vs ${fmt(over.energy.baseline_mae_kwh)} kWh` },
                        { k: "Historical total (2018)", v: `${fmt(over.energy.summary.total_kwh / 1000, 0)} MWh` },
                        { k: "Dataset date range", v: eVal ? `${shortDate(eVal.start)} → ${shortDate(eVal.end)}` : "Unavailable" },
                        { k: "Dataset rows & interval", v: eVal ? `${fmt(eVal.rows, 0)} rows (${eVal.interval})` : "Unavailable" },
                      ]}
                    />
                    <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>
                      Steel Industry 2018 plant meter data is separate from AI4I and Twin simulations. Twin energy, cloud power models, and 24h tariff/carbon multipliers are simulated assumptions.
                    </p>
                  </>
                ) : (
                  <p className="muted">Energy summary unavailable.</p>
                )}
              </Card>
            </div>
          </div>
        </CollapsibleSection>
      </div>
    </Page>
  );
}
