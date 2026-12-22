import React, { useEffect, useState } from "react";
import { get, post } from "../api.js";
import { shared, useAction, useApi } from "../hooks.js";
import { fmt, prob } from "../format.js";
import {
  Busy, Button, Card, ChartContainer, DataState, EmptyState, ErrorNote, ErrorState,
  KpiCard, NumInput, Page, SectionHeader, Select, SkeletonGrid, StatusBadge, Table, Tabs,
} from "../components/ui.jsx";
import { BarChart } from "../components/charts.jsx";

const PRESETS = {
  "Typical machine": { type: "M", air_temperature_k: 300, process_temperature_k: 310, rotational_speed_rpm: 1500, torque_nm: 40, tool_wear_min: 100 },
  "Worn & overloaded": { type: "L", air_temperature_k: 300, process_temperature_k: 309.5, rotational_speed_rpm: 1300, torque_nm: 65, tool_wear_min: 230 },
};

const RAW_LABELS = {
  Type: "Machine / Product Type",
  "Air temperature [K]": "Air Temperature (K)",
  "Process temperature [K]": "Process Temperature (K)",
  "Rotational speed [rpm]": "Rotational Speed (rpm)",
  "Torque [Nm]": "Torque (Nm)",
  "Tool wear [min]": "Tool Wear (min)",
};

const FEAT_LABELS = {
  rpm: "Rotational Speed",
  temp_diff: "Temperature Difference",
  wear_torque: "Wear × Torque",
  power_w: "Mechanical Power",
  wear: "Tool Wear",
  type_code: "Machine Type",
  torque: "Torque",
  proc_k: "Process Temp",
  air_k: "Air Temp",
};

function Confusion({ cm }) {
  const cell = (v, label, bad) => (
    <div style={{ padding: 12, textAlign: "center", background: bad ? "var(--red-soft)" : "var(--green-soft)", border: "1px solid var(--line)" }}>
      <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>{v}</div>
      <div className="muted" style={{ fontSize: 11.5 }}>{label}</div>
    </div>
  );
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", maxWidth: 320, borderRadius: 6, overflow: "hidden" }}>
      {cell(cm.tn, "True Negative")}{cell(cm.fp, "False Positive", true)}
      {cell(cm.fn, "False Negative", true)}{cell(cm.tp, "True Positive")}
    </div>
  );
}

function recommendedAction(riskClass, twinMachine) {
  if (twinMachine?.status === "FAILED") {
    return "Machine is currently in FAILED state in the Digital Twin. Wait for simulated repair completion and review production schedule recovery.";
  }
  if (twinMachine?.status === "MAINTENANCE") {
    return "Machine is currently undergoing maintenance in the Digital Twin. Wait for maintenance steps to finish before scheduling new jobs.";
  }
  if (riskClass === "HIGH") {
    return "High model-derived failure risk (meets or exceeds validation threshold). Review contributing sensor factors and consider preventive maintenance or scheduling lower-risk capacity in Production Scheduling.";
  }
  if (riskClass === "MEDIUM") {
    return "Moderate model-derived failure risk (between 50% and 100% of validation threshold). Continue monitoring sensor readings and tool wear over upcoming steps.";
  }
  return "Low model-derived failure risk (below 50% of validation threshold). Normal simulated operation; no immediate maintenance action indicated.";
}

export default function Maintenance() {
  const [tab, setTab] = useState("Machine Health");
  const [mode, setMode] = useState("Digital Twin Machine");
  const status = useApi((s) => get("/maintenance/status", s));
  const metrics = useApi((s) => get("/maintenance/metrics", s));
  const twin = useApi((s) => get("/twin/state", s));

  const [selectedId, setSelectedId] = useState(() => shared.selectedMachineId ?? 0);
  const [form, setForm] = useState(PRESETS["Typical machine"]);
  const pred = useAction((b) => post("/maintenance/predict", b));
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const machines = twin.data?.machines || [];
  useEffect(() => {
    if (machines.length && !machines.some((m) => m.id === selectedId)) {
      setSelectedId(machines[0].id);
      shared.selectedMachineId = machines[0].id;
    }
  }, [machines, selectedId]);

  const selectedMachine = machines.find((m) => m.id === selectedId) || machines[0] || null;
  const threshold = status.data?.threshold;
  const highRiskCount = typeof threshold === "number"
    ? machines.filter((m) => m.risk !== null && m.risk !== undefined && m.risk >= threshold).length
    : null;
  const faultCount = machines.filter((m) => m.status === "FAILED" || m.status === "MAINTENANCE").length;
  const unknownCount = machines.filter((m) => m.risk === null || m.risk === undefined).length;

  const assessTwinMachine = () => {
    if (!selectedMachine?.sensors) return;
    const sn = selectedMachine.sensors;
    pred.run({
      type: selectedMachine.type,
      air_temperature_k: sn["Air temperature [K]"],
      process_temperature_k: sn["Process temperature [K]"],
      rotational_speed_rpm: sn["Rotational speed [rpm]"],
      torque_nm: sn["Torque [Nm]"],
      tool_wear_min: sn["Tool wear [min]"],
    });
  };

  return (
    <Page
      title="Predictive Maintenance — Machine Health"
      sub="Operational failure-risk assessment using the AI4I 2020 benchmark classifier. Model scores are uncalibrated risk indicators, not calibrated hourly probabilities or Remaining Useful Life predictions."
    >
      <Tabs tabs={["Machine Health", "Research Analytics"]} value={tab} onChange={setTab} />

      {tab === "Machine Health" && (
        <>
          {/* A. Machine Health Summary */}
          <SectionHeader
            title="Twin Machine Health Summary"
            sub="Current machine conditions from the Digital Twin simulation evaluated against the validation-tuned model threshold."
          />
          {twin.loading && !twin.data && <SkeletonGrid count={5} />}
          {twin.error && !twin.data && (
            <ErrorState title="Digital Twin state unavailable" message={twin.error} onRetry={twin.reload} />
          )}
          {twin.data && (
            <div className="grid g4">
              <KpiCard label="Monitored Machines" value={machines.length} sub={`Twin step ${twin.data.step} (${twin.data.execution_mode})`} />
              <KpiCard label="High-Risk Machines" value={highRiskCount ?? "Unavailable"} unavailable={highRiskCount === null} sub={typeof threshold === "number" ? `Score ≥ ${prob(threshold)}` : "Awaiting threshold"} tone={highRiskCount > 0 ? "danger" : "ok"} />
              <KpiCard label="Failed / Maintenance" value={faultCount} sub="Offline or servicing" tone={faultCount > 0 ? "warn" : "ok"} />
              <KpiCard label="Unknown Risk" value={unknownCount} sub="No sensor telemetry yet" tone={unknownCount > 0 ? "info" : undefined} />
            </div>
          )}

          {/* B. Assessment Mode & C. Inputs / Sensor Readings */}
          <SectionHeader
            title="Failure-Risk Assessment"
            sub="Assess a live Digital Twin machine using its latest simulated sensors, or test custom sensor inputs."
          />
          <Card
            title="Assessment Workspace"
            right={
              <div className="filter-pills">
                {["Digital Twin Machine", "Custom Sensor Assessment"].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`filter-pill${mode === m ? " on" : ""}`}
                    onClick={() => { setMode(m); pred.reset(); }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            }
          >
            {mode === "Digital Twin Machine" ? (
              <>
                {!twin.data && twin.loading && <p className="muted"><span className="spinner" />Loading Twin machines…</p>}
                {!twin.data && twin.error && <ErrorState title="Twin machines unavailable" message={twin.error} onRetry={twin.reload} />}
                {twin.data && selectedMachine && (
                  <>
                    <div className="row" style={{ alignItems: "end", justifyContent: "space-between", marginBottom: 12 }}>
                      <div className="row" style={{ alignItems: "end" }}>
                        <Select
                          label="Select Twin Machine"
                          value={String(selectedMachine.id)}
                          onChange={(v) => {
                            const id = Number(v);
                            setSelectedId(id);
                            shared.selectedMachineId = id;
                            pred.reset();
                          }}
                          options={machines.map((m) => ({
                            value: String(m.id),
                            label: `M${m.id} (${m.type}) — ${m.status}${m.risk === null ? " · Unknown risk" : ` · ${prob(m.risk)}`}`,
                          }))}
                        />
                        <StatusBadge status={selectedMachine.status} />
                        <span className="muted mono" style={{ fontSize: 12.5 }}>
                          Wear: {fmt(selectedMachine.wear, 0)} min · Failures: {selectedMachine.failures}
                        </span>
                      </div>
                      <Button disabled={!selectedMachine.sensors || pred.loading} loading={pred.loading} onClick={assessTwinMachine}>
                        {selectedMachine.sensors_stale ? "Assess Last Recorded Readings" : "Assess Machine Health"}
                      </Button>
                    </div>

                    {selectedMachine.sensors_stale && (
                      <div className="notice" style={{ marginBottom: 10 }}>
                        <b>Stale pre-repair readings (Step {selectedMachine.sensors_step}):</b> M{selectedMachine.id} was reset/repaired and its current post-repair risk is <b>Unknown</b>. Any prediction below evaluates the last recorded pre-repair readings, not current post-repair telemetry.
                      </div>
                    )}

                    {!selectedMachine.sensors ? (
                      <EmptyState
                        title={`Sensor readings unavailable for M${selectedMachine.id}`}
                        detail="This machine has not executed a simulation step with active sensor telemetry yet. Do not substitute arbitrary defaults—run steps in Digital Twin or switch to Custom Sensor Assessment."
                        action={<a className="btn sm" href="#/twin">Open Digital Twin →</a>}
                      />
                    ) : (
                      <Table
                        columns={[
                          { key: "label", label: "Sensor / Attribute" },
                          { key: "value", label: "Latest Simulated Reading", num: true },
                        ]}
                        rows={[
                          { label: "Machine / Product Type", value: selectedMachine.type },
                          { label: "Air Temperature (K)", value: fmt(selectedMachine.sensors["Air temperature [K]"], 2) },
                          { label: "Process Temperature (K)", value: fmt(selectedMachine.sensors["Process temperature [K]"], 2) },
                          { label: "Rotational Speed (rpm)", value: fmt(selectedMachine.sensors["Rotational speed [rpm]"], 0) },
                          { label: "Torque (Nm)", value: fmt(selectedMachine.sensors["Torque [Nm]"], 2) },
                          { label: "Tool Wear (min)", value: fmt(selectedMachine.sensors["Tool wear [min]"], 0) },
                        ]}
                      />
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 10 }}>
                  {Object.keys(PRESETS).map((k) => (
                    <Button key={k} variant="secondary" size="sm" onClick={() => setForm(PRESETS[k])}>{k}</Button>
                  ))}
                </div>
                <div className="row">
                  <Select label="Machine / Product Type" value={form.type} onChange={set("type")} options={["L", "M", "H"]} />
                  <NumInput label="Air Temperature [K]" value={form.air_temperature_k} onChange={set("air_temperature_k")} />
                  <NumInput label="Process Temperature [K]" value={form.process_temperature_k} onChange={set("process_temperature_k")} />
                  <NumInput label="Rotational Speed [rpm]" value={form.rotational_speed_rpm} onChange={set("rotational_speed_rpm")} />
                  <NumInput label="Torque [Nm]" value={form.torque_nm} onChange={set("torque_nm")} />
                  <NumInput label="Tool Wear [min]" value={form.tool_wear_min} onChange={set("tool_wear_min")} />
                  <Button loading={pred.loading} onClick={() => pred.run(form)}>Assess Risk</Button>
                </div>
              </>
            )}
            <ErrorNote error={pred.error} />
          </Card>

          {/* D, E, F. Prediction Result, Local Explanation & Recommended Action */}
          {pred.data && (
            <div className="grid g2" style={{ marginTop: 14 }}>
              <Card
                title="Failure-Risk Result & Recommended Action"
                tag="Predicted"
                right={<StatusBadge status={pred.data.risk_class} label={`${pred.data.risk_class} RISK`} />}
              >
                <div className="grid g3" style={{ marginBottom: 12 }}>
                  <KpiCard
                    label="Model Risk Score"
                    value={prob(pred.data.probability)}
                    tone={pred.data.risk_class === "HIGH" ? "danger" : pred.data.risk_class === "MEDIUM" ? "warn" : "ok"}
                  />
                  <KpiCard
                    label="Validation Threshold"
                    value={prob(pred.data.threshold)}
                    sub="Tuned on validation F1"
                  />
                  <KpiCard
                    label="Classifier"
                    value={pred.data.model.replace("_", " ")}
                    sub="AI4I 2020 benchmark"
                  />
                </div>
                <div className={`notice ${pred.data.risk_class === "HIGH" ? "err" : pred.data.risk_class === "MEDIUM" ? "" : "ok"}`}>
                  <b>Recommended Action:</b> {recommendedAction(pred.data.risk_class, mode === "Digital Twin Machine" ? selectedMachine : null)}
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <a className="btn secondary sm" href="#/twin">← Back to Digital Twin</a>
                  <a className="btn sm" href="#/scheduling">Plan Production →</a>
                </div>
              </Card>

              <Card
                title="Local Prediction Explanation"
                subtitle="Sensitivity when replacing each input with its training-set median (not SHAP; does not establish causation)."
              >
                <Table
                  columns={[
                    { key: "feature", label: "Input Factor", render: (r) => RAW_LABELS[r.feature] || r.feature },
                    { key: "value", label: "Input Value", num: true },
                    { key: "reference", label: "Training Median", num: true },
                    {
                      key: "e",
                      label: "Risk Effect",
                      num: true,
                      render: (r) => (
                        <span className={r.effect_on_probability > 0 ? "neg" : "pos"}>
                          {r.effect_on_probability > 0 ? "+" : ""}{(r.effect_on_probability * 100).toFixed(1)} pts
                        </span>
                      ),
                    },
                  ]}
                  rows={pred.data.explanation}
                />
                <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>{pred.data.kind}.</p>
              </Card>
            </div>
          )}
        </>
      )}

      {tab === "Research Analytics" && (
        <>
          <DataState state={status}>
            {(s) => (
              <div className="notice" style={{ marginBottom: 14 }}>
                {s.dataset_note} Split {s.split_sizes.train}/{s.split_sizes.validation}/{s.split_sizes.test} (train/val/test). Model chosen by {s.selection_rule}. Excluded as leaky or identifiers: {s.excluded_columns.join(", ")}.
              </div>
            )}
          </DataState>
          <DataState state={metrics}>
            {(m) => {
              const sel = m.comparison[m.selected_model].test;
              const names = Object.keys(m.comparison);
              return (
                <>
                  <div className="grid g4">
                    <KpiCard label="Selected Model" value={m.selected_model.replace("_", " ")} />
                    <KpiCard label="PR-AUC (test)" value={fmt(sel.pr_auc, 3)} sub={`Positive rate ${prob(m.positive_rate)}`} />
                    <KpiCard label="Recall (test)" value={prob(sel.recall)} sub={`${sel.confusion_matrix.fn} missed of ${sel.positives} failures`} />
                    <KpiCard label="Precision (test)" value={prob(sel.precision)} sub={`Threshold ${fmt(sel.threshold, 2)} (validation)`} />
                  </div>
                  <div className="grid g2" style={{ marginTop: 14 }}>
                    <Card title="Model Comparison (Held-Out Test Split)" tag="Predicted">
                      <Table
                        columns={[
                          { key: "n", label: "Model", render: (r) => <b>{r.n}{r.n === m.selected_model ? " ✓" : ""}</b> },
                          { key: "pr", label: "PR-AUC", num: true }, { key: "roc", label: "ROC-AUC", num: true },
                          { key: "p", label: "Prec", num: true }, { key: "r", label: "Recall", num: true }, { key: "f", label: "F1", num: true },
                        ]}
                        rows={names.map((n) => {
                          const t = m.comparison[n].test;
                          return { n, pr: fmt(t.pr_auc, 3), roc: fmt(t.roc_auc, 3), p: fmt(t.precision, 2), r: fmt(t.recall, 2), f: fmt(t.f1, 2) };
                        })}
                      />
                    </Card>
                    <Card title="Confusion Matrix (Selected Model, Test)">
                      <Confusion cm={sel.confusion_matrix} />
                    </Card>
                  </div>
                  <ChartContainer
                    title="Global Feature Importance (Permutation)"
                    tag="Predicted"
                    subtitle="Drop in average precision on the held-out test split when each feature is permuted. Correlation-based importance does not establish causation."
                  >
                    <BarChart
                      labels={m.importance.map((i) => FEAT_LABELS[i.feature] || i.feature)}
                      series={[{ name: "Drop in average precision", values: m.importance.map((i) => i.importance), color: "#6d28d9" }]}
                      yLabel="Δ avg. precision"
                      digits={3}
                    />
                  </ChartContainer>
                </>
              );
            }}
          </DataState>
        </>
      )}
    </Page>
  );
}
