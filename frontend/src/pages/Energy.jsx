import React, { useMemo, useState } from "react";
import { get } from "../api.js";
import { shared, useApi } from "../hooks.js";
import { fmt, shortDate, shortTime } from "../format.js";
import {
  Card, ChartContainer, DataState, EmptyState, KpiCard, NumInput, Page,
  RecommendationCard, SectionHeader, Select, SkeletonGrid, StatusBadge, Table, Tabs,
} from "../components/ui.jsx";
import { Heatmap, LineChart, PolarClockChart } from "../components/charts.jsx";

function buildEnergyRecommendations(hourly, thresholdVal, scenario) {
  const recs = [];
  if (!hourly?.hourly_kwh?.length) return recs;
  const vals = hourly.hourly_kwh;
  const maxVal = Math.max(...vals);
  const minVal = Math.min(...vals);
  const peakIdx = vals.indexOf(maxVal);
  const lowIdx = vals.indexOf(minVal);
  const spread = maxVal - minVal;

  if (spread > 10) {
    recs.push({
      priority: "info",
      condition: `Peak-to-trough spread of ${fmt(spread, 1)} kW (${fmt(minVal, 1)} to ${fmt(maxVal, 1)} kW)`,
      action: "Consider lower-demand scheduling windows where deadlines and machine availability permit",
      reason: `Lowest reference demand occurs around ${shortTime(hourly.timestamps[lowIdx])} (${fmt(minVal, 1)} kW) vs peak at ${shortTime(hourly.timestamps[peakIdx])} (${fmt(maxVal, 1)} kW). Note: shifting a fixed-energy job reduces peak demand without reducing its total kWh.`,
      href: "#/scheduling",
      actionLabel: "Plan Around Peak Demand",
    });
  }

  if (Number.isFinite(thresholdVal) && thresholdVal > 0) {
    const over = vals.filter((v) => v > thresholdVal).length;
    if (over > 0) {
      recs.push({
        priority: "medium",
        condition: `${over} forecast hour(s) exceed reference threshold of ${fmt(thresholdVal, 1)} kW`,
        action: "Use forecast-aware scheduling to evaluate combined background + production demand",
        reason: "Additional scheduled production jobs during high-demand hours will increase combined peak load.",
        href: "#/scheduling",
        actionLabel: "Open Production Scheduling",
      });
    }
  }

  if (scenario?.demand_limit_kw) {
    recs.push({
      priority: "info",
      condition: `Active scheduling scenario has a ${fmt(scenario.demand_limit_kw, 0)} kW demand limit`,
      action: "Verify combined peak demand and potential violations in Production Scheduling or Joint Optimization",
      reason: `Scenario includes ${scenario.jobs?.length ?? 0} job(s) (${scenario.background_load_kw ? "forecast-aware" : "without forecast background"}).`,
      href: "#/optimization",
      actionLabel: "Optimize Production",
    });
  }

  const lastLo = hourly.lower_kwh[peakIdx];
  const lastHi = hourly.upper_kwh[peakIdx];
  if (Number.isFinite(lastLo) && Number.isFinite(lastHi) && (lastHi - lastLo) > 20) {
    recs.push({
      priority: "info",
      condition: `Pointwise uncertainty band at peak hour spans ${fmt(lastLo, 1)}–${fmt(lastHi, 1)} kW`,
      action: "Review forecast uncertainty before relying on a single point estimate",
      reason: "Hourly bounds sum four pointwise 80% validation-residual intervals and are not a calibrated joint hourly interval.",
      href: "#/carbon",
      actionLabel: "Estimate Carbon Impact",
    });
  }

  return recs;
}

export default function Energy() {
  const [tab, setTab] = useState("Energy Intelligence");
  const [horizon, setHorizon] = useState(String(shared.forecastHorizon || 96));
  const [granularity, setGranularity] = useState("hourly");
  const [thresholdInput, setThresholdInput] = useState("");

  const horizonSteps = Number(horizon);
  const horizonHours = Math.max(1, Math.round(horizonSteps / 4));

  const val = useApi((s) => get("/energy/validation", s));
  const met = useApi((s) => get("/energy/metrics", s));
  const hist = useApi((s) => get("/energy/history?resample=D", s));
  const ev = useApi((s) => get("/energy/evaluation?days=4", s));
  const fc15 = useApi((s) => get(`/energy/forecast?horizon_steps=${horizonSteps}`, s), [horizonSteps]);
  const fcHr = useApi((s) => get(`/energy/forecast/hourly?horizon_hours=${horizonHours}`, s), [horizonHours]);
  const heat = useApi((s) => get("/energy/heatmap", s));

  const onHorizonChange = (v) => {
    setHorizon(v);
    shared.forecastHorizon = Number(v);
  };

  const hrData = fcHr.data;
  const f15Data = fc15.data;
  const thresholdVal = thresholdInput === "" ? null : Number(thresholdInput);

  const summary = useMemo(() => {
    if (!hrData?.hourly_kwh?.length) return null;
    const vals = hrData.hourly_kwh;
    const maxVal = Math.max(...vals);
    const minVal = Math.min(...vals);
    const peakIdx = vals.indexOf(maxVal);
    const lowIdx = vals.indexOf(minVal);
    const avgVal = vals.reduce((a, b) => a + b, 0) / vals.length;
    const ranked = vals.map((v, i) => ({
      hour: shortTime(hrData.timestamps[i]),
      kw: v,
      lo: hrData.lower_kwh[i],
      hi: hrData.upper_kwh[i],
    }));
    const highest = [...ranked].sort((a, b) => b.kw - a.kw).slice(0, 4);
    const lowest = [...ranked].sort((a, b) => a.kw - b.kw).slice(0, 4);
    const exceeding = Number.isFinite(thresholdVal) && thresholdVal > 0 ? ranked.filter((r) => r.kw > thresholdVal) : [];
    return { maxVal, minVal, peakIdx, lowIdx, avgVal, spread: maxVal - minVal, highest, lowest, exceeding };
  }, [hrData, thresholdVal]);

  const histAgg = useMemo(() => {
    const vals = heat.data?.values;
    if (!Array.isArray(vals) || vals.length !== 7) return null;
    const hourMeans = Array.from({ length: 24 }, (_, h) => vals.reduce((acc, row) => acc + row[h], 0) / 7);
    const weekdayMean = vals.slice(0, 5).flat().reduce((a, b) => a + b, 0) / (5 * 24);
    const weekendMean = vals.slice(5, 7).flat().reduce((a, b) => a + b, 0) / (2 * 24);
    const peakH = hourMeans.indexOf(Math.max(...hourMeans));
    const lowH = hourMeans.indexOf(Math.min(...hourMeans));
    return { hourMeans, weekdayMean, weekendMean, peakH, lowH };
  }, [heat.data]);

  const chartModel = useMemo(() => {
    if (granularity === "hourly" && hrData) {
      const vals = hrData.hourly_kwh;
      const pIdx = vals.indexOf(Math.max(...vals));
      const lIdx = vals.indexOf(Math.min(...vals));
      return {
        x: hrData.timestamps,
        series: [{ name: `Hourly avg demand (${hrData.model})`, values: vals, color: "#0d9488" }],
        band: { name: "Sum of 4×15-min 80% bounds", lower: hrData.lower_kwh, upper: hrData.upper_kwh },
        yLabel: "kW (kWh / h)",
        markers: [{ index: pIdx, label: "Peak", color: "#b91c1c" }, { index: lIdx, label: "Low", color: "#15803d" }],
        threshold: Number.isFinite(thresholdVal) && thresholdVal > 0 ? { value: thresholdVal, label: `Threshold (${fmt(thresholdVal, 1)} kW)`, color: "#b91c1c" } : null,
      };
    }
    if (granularity === "15min" && f15Data) {
      const vals = f15Data.predicted;
      const pIdx = vals.indexOf(Math.max(...vals));
      const lIdx = vals.indexOf(Math.min(...vals));
      return {
        x: f15Data.timestamps,
        series: [{ name: `15-min energy (${f15Data.model})`, values: vals, color: "#6d28d9" }],
        band: { name: "80% empirical interval", lower: f15Data.lower, upper: f15Data.upper },
        yLabel: "kWh / 15 min",
        markers: [{ index: pIdx, label: "Peak", color: "#b91c1c" }, { index: lIdx, label: "Low", color: "#15803d" }],
        threshold: null,
      };
    }
    return null;
  }, [granularity, hrData, f15Data, thresholdVal]);

  const recommendations = buildEnergyRecommendations(hrData, thresholdVal, shared.scenario);

  return (
    <Page
      title="Energy Forecasting — Energy Intelligence"
      sub="Day-ahead reference demand forecast derived from the 2018 Steel Industry plant dataset (lags ≥ 24 h). Kept separate from simulated Digital Twin factory energy."
      actions={
        <div className="row" style={{ gap: 8 }}>
          <a className="btn secondary sm" href="#/carbon">Estimate Carbon Impact →</a>
          <a className="btn sm" href="#/scheduling">Plan Around Peak Demand →</a>
        </div>
      }
    >
      <Tabs tabs={["Energy Intelligence", "Research Analytics"]} value={tab} onChange={setTab} />

      {tab === "Energy Intelligence" && (
        <>
          <div className="notice info">
            <b>Historical benchmark-derived energy forecast:</b> Origin {hrData ? shortTime(hrData.origin) : "2018-12-31 23:45"} →{" "}
            {hrData ? shortTime(hrData.timestamps[hrData.timestamps.length - 1]) : "—"}. This is a 2018 Steel Industry reference profile, not today's date or live Twin telemetry.
          </div>

          {/* 1. Energy Forecast Summary */}
          <SectionHeader
            title="Energy Forecast Summary"
            sub="Distinguishes cumulative energy (kWh) from average hourly power demand (kW)."
            right={
              <div className="row" style={{ gap: 8 }}>
                <Select
                  label="Horizon"
                  value={horizon}
                  onChange={onHorizonChange}
                  options={[{ value: "24", label: "6 hours" }, { value: "48", label: "12 hours" }, { value: "96", label: "24 hours" }]}
                />
                <Select
                  label="Resolution"
                  value={granularity}
                  onChange={setGranularity}
                  options={[{ value: "hourly", label: "Hourly avg demand (kW)" }, { value: "15min", label: "15-min energy (kWh)" }]}
                />
                <NumInput label="Demand threshold [kW]" value={thresholdInput} min={1} onChange={setThresholdInput} />
              </div>
            }
          />

          {(fcHr.loading && !hrData) ? (
            <SkeletonGrid count={5} />
          ) : (
            <DataState state={fcHr}>
              {(h) => (
                <div className="grid g4">
                  <KpiCard
                    label="Total Predicted Energy"
                    tag="Predicted"
                    value={`${fmt(h.total_energy_kwh, 1)} kWh`}
                    sub={`${horizonHours} h horizon (${horizonSteps} × 15-min steps)`}
                  />
                  <KpiCard
                    label="Peak Hourly Demand"
                    value={`${fmt(summary.maxVal, 1)} kW`}
                    sub={`At ${shortTime(h.timestamps[summary.peakIdx])} (ref. background)`}
                    tone="warn"
                  />
                  <KpiCard
                    label="Avg / Lowest Demand"
                    value={`${fmt(summary.avgVal, 1)} / ${fmt(summary.minVal, 1)} kW`}
                    sub={`Lowest at ${shortTime(h.timestamps[summary.lowIdx])}`}
                    tone="ok"
                  />
                  <KpiCard
                    label="Forecast Uncertainty"
                    value={`${fmt(h.lower_kwh[summary.peakIdx], 1)}–${fmt(h.upper_kwh[summary.peakIdx], 1)} kW`}
                    sub="At peak hour (summed 80% pointwise bounds)"
                    hint="Summed pointwise bounds are NOT a statistically calibrated joint hourly prediction interval."
                  />
                </div>
              )}
            </DataState>
          )}

          {/* 2. Interactive Forecast Visualization */}
          <div style={{ marginTop: 14 }}>
            <ChartContainer
              title={granularity === "hourly" ? `Interactive Hourly Demand Forecast (${horizonHours} h)` : `Interactive 15-Minute Energy Forecast (${horizonHours} h)`}
              tag="Predicted"
              subtitle={granularity === "hourly"
                ? "Hourly demand (kW ≡ kWh/h) summed from four 15-min intervals. Shaded band sums four pointwise 80% residual bounds (not a calibrated aggregate interval)."
                : "15-minute energy predictions (kWh / 15 min) with 80% empirical validation-residual interval."}
            >
              {(granularity === "hourly" ? fcHr : fc15).loading && !chartModel ? (
                <SkeletonGrid count={2} />
              ) : (granularity === "hourly" ? fcHr : fc15).error ? (
                <DataState state={granularity === "hourly" ? fcHr : fc15}>{() => null}</DataState>
              ) : chartModel ? (
                <LineChart {...chartModel} height={280} />
              ) : (
                <EmptyState title="Forecast unavailable" />
              )}
            </ChartContainer>
          </div>

          {/* 3. Peak-Demand Analysis & 4. Energy Planning Recommendations */}
          <div className="grid g2" style={{ marginTop: 14 }}>
            <Card
              title="Peak-Demand Analysis"
              subtitle="Reference background demand from Steel 2018 forecast. Kept distinct from additional scheduled production demand."
            >
              {!summary ? (
                <EmptyState title="Forecast analysis loading" />
              ) : (
                <>
                  <div className="grid g3" style={{ marginBottom: 12 }}>
                    <KpiCard label="Max Hourly Demand" value={`${fmt(summary.maxVal, 1)} kW`} />
                    <KpiCard label="Peak–Min Spread" value={`${fmt(summary.spread, 1)} kW`} sub="Load flexibility margin" />
                    <KpiCard
                      label="Hours > Threshold"
                      value={thresholdVal ? summary.exceeding.length : "Not set"}
                      unavailable={!thresholdVal}
                      sub={thresholdVal ? `Above ${fmt(thresholdVal, 1)} kW` : "Enter threshold above"}
                      tone={summary.exceeding.length > 0 ? "danger" : undefined}
                    />
                  </div>
                  <div className="grid g2">
                    <div>
                      <h2 style={{ fontSize: 13 }}>Highest-Demand Hours</h2>
                      <Table
                        columns={[{ key: "hour", label: "Hour" }, { key: "kw", label: "Demand kW", num: true, render: (r) => fmt(r.kw, 1) }]}
                        rows={summary.highest}
                      />
                    </div>
                    <div>
                      <h2 style={{ fontSize: 13 }}>Lowest-Demand Windows</h2>
                      <Table
                        columns={[{ key: "hour", label: "Hour" }, { key: "kw", label: "Demand kW", num: true, render: (r) => fmt(r.kw, 1) }]}
                        rows={summary.lowest}
                      />
                    </div>
                  </div>
                  <div className="notice" style={{ marginTop: 12, marginBottom: 0 }}>
                    {shared.scenario ? (
                      <>
                        <b>Active Scheduling Scenario:</b> {shared.scenario.jobs?.length ?? 0} jobs on {shared.scenario.n_machines} machines
                        {shared.scenario.demand_limit_kw ? ` · demand limit ${fmt(shared.scenario.demand_limit_kw, 0)} kW` : ""}
                        {shared.scenario.background_load_kw ? " (forecast-aware background included)." : " (no forecast background attached yet)."}
                        {" "}<a href="#/scheduling">Inspect combined peak in Scheduling →</a>
                      </>
                    ) : (
                      <>
                        No evaluated scheduling scenario loaded yet. Reference forecast alone is NOT total factory demand.{" "}
                        <a href="#/scheduling">Open Production Scheduling →</a>
                      </>
                    )}
                  </div>
                </>
              )}
            </Card>

            <Card
              title="Energy Planning Recommendations"
              subtitle="Deterministic advisories from forecast demand and active scenario state. Shifting fixed-energy jobs alters peak demand, not necessarily total kWh, and does not imply prices or carbon intensity."
            >
              {recommendations.length === 0 ? (
                <EmptyState title="No planning advisories" detail="Forecast demand spread is flat across the selected horizon." />
              ) : (
                <div className="rec-list">
                  {recommendations.map((rec, i) => <RecommendationCard key={i} {...rec} />)}
                </div>
              )}
            </Card>
          </div>

          {/* 5. Historical Consumption Patterns */}
          <SectionHeader
            title="Historical Consumption Patterns (2018 Observed)"
            sub="Observed Steel Industry meter data — visually distinct from future forecast predictions."
          />
          <DataState state={val}>
            {(v) => (
              <div className="notice info">
                <b>Observed Dataset:</b> {fmt(v.rows, 0)} records · {shortDate(v.start)} → {shortDate(v.end)} · {v.interval} interval · {v.missing_values} missing · {v.negative_values} negative.
              </div>
            )}
          </DataState>

          <div className="grid g2">
            <ChartContainer title="Daily Historical Energy Consumption (2018)" tag="Observed">
              <DataState state={hist}>
                {(h) => <LineChart x={h.timestamps} series={[{ name: "Observed kWh / day", values: h.values, color: "#1d4ed8" }]} yLabel="kWh / day" xFormat={shortDate} height={250} />}
              </DataState>
            </ChartContainer>

            <ChartContainer
              title="24-Hour Historical Load Clock (Polar)"
              tag="Observed"
              subtitle={histAgg ? `Weekday mean ${fmt(histAgg.weekdayMean, 2)} vs Weekend mean ${fmt(histAgg.weekendMean, 2)} kWh / 15 min · Peak ${String(histAgg.peakH).padStart(2, "0")}:00 · Low ${String(histAgg.lowH).padStart(2, "0")}:00.` : undefined}
            >
              <DataState state={heat}>
                {(h) => histAgg ? <PolarClockChart values={histAgg.hourMeans} unit={h.unit} /> : <EmptyState title="Hourly aggregates unavailable" />}
              </DataState>
            </ChartContainer>
          </div>

          <div style={{ marginTop: 14 }}>
            <ChartContainer title="Average Load by Weekday & Hour (2018 Heatmap)" tag="Observed">
              <DataState state={heat}>
                {(h) => (
                  <>
                    <Heatmap rows={h.rows} cols={h.cols} values={h.values} unit={h.unit} />
                    <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>{h.note}</p>
                  </>
                )}
              </DataState>
            </ChartContainer>
          </div>
        </>
      )}

      {tab === "Research Analytics" && (
        <>
          <DataState state={met}>
            {(m) => {
              const names = Object.keys(m.models);
              const best = m.models[m.selected_model].test;
              const bestVal = m.models[m.selected_model].validation;
              const baselines = names.filter((n) => n.startsWith("naive_"));
              const strongestBase = baselines.reduce((a, b) => (m.models[a].test.mae_kwh < m.models[b].test.mae_kwh ? a : b), baselines[0]);
              const baseMae = m.models[strongestBase].test.mae_kwh;
              const pctImprove = baseMae > 0 ? ((baseMae - best.mae_kwh) / baseMae) * 100 : 0;

              return (
                <>
                  <div className="grid g4">
                    <KpiCard label="Selected Model" value={m.selected_model.replace(/_/g, " ")} sub={m.selection_rule} />
                    <KpiCard label="Test MAE" value={`${fmt(best.mae_kwh)} kWh`} sub={`${fmt(pctImprove, 1)}% lower MAE than ${strongestBase.replace(/_/g, " ")}`} tone="ok" />
                    <KpiCard label="Test RMSE / R²" value={`${fmt(best.rmse_kwh)} / ${fmt(best.r2, 3)}`} sub={`WAPE ${fmt(best.wape * 100, 1)}% (sum |err| / sum actual)`} />
                    <KpiCard label="80% Interval Coverage" value={`${fmt(m.interval.test_coverage * 100, 1)}%`} sub={`Nominal 80% · val MAE ${fmt(bestVal.mae_kwh)} kWh`} />
                  </div>

                  <Card title="Model Comparison (Chronological 70 / 15 / 15 Hold-Out)" tag="Predicted" subtitle="MAE: mean absolute error (lower is better). RMSE: penalizes large errors. R²: variance explained. WAPE: total absolute error share.">
                    <Table
                      columns={[
                        { key: "n", label: "Model", render: (r) => <b>{r.n}{r.n === m.selected_model ? " ✓" : ""}</b> },
                        { key: "vm", label: "Val MAE", num: true }, { key: "tm", label: "Test MAE", num: true },
                        { key: "tr", label: "Test RMSE", num: true }, { key: "t2", label: "Test R²", num: true },
                        { key: "tw", label: "Test WAPE", num: true },
                      ]}
                      rows={names.map((n) => ({
                        n,
                        vm: fmt(m.models[n].validation.mae_kwh),
                        tm: fmt(m.models[n].test.mae_kwh),
                        tr: fmt(m.models[n].test.rmse_kwh),
                        t2: fmt(m.models[n].test.r2, 3),
                        tw: `${fmt(m.models[n].test.wape * 100, 1)}%`,
                      }))}
                    />
                    <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>
                      Splits: train {shortDate(m.splits.train.start)}–{shortDate(m.splits.train.end)} ({fmt(m.splits.train.rows, 0)} rows), validation to {shortDate(m.splits.validation.end)} ({fmt(m.splits.validation.rows, 0)}), test {shortDate(m.splits.test.start)}–{shortDate(m.splits.test.end)} ({fmt(m.splits.test.rows, 0)}). Horizon: {m.horizon}. Excluded: {m.excluded_features.join(", ")}.
                    </p>
                  </Card>

                  <div style={{ marginTop: 14 }}>
                    <ChartContainer title="Held-Out Evaluation: Actual vs. Predicted (First 4 Test Days)" tag="Predicted">
                      <DataState state={ev}>
                        {(e) => (
                          <>
                            <p className="muted" style={{ margin: "0 0 6px" }}>{e.label}: both lines come from historical test data.</p>
                            <LineChart
                              x={e.timestamps}
                              series={[{ name: "Observed actual", values: e.actual, color: "#0f172a" }, { name: `Predicted (${e.model})`, values: e.predicted, color: "#0d9488" }]}
                              band={{ name: "80% empirical interval", lower: e.lower, upper: e.upper }}
                              yLabel={e.unit}
                            />
                          </>
                        )}
                      </DataState>
                    </ChartContainer>
                  </div>
                </>
              );
            }}
          </DataState>
        </>
      )}
    </Page>
  );
}
