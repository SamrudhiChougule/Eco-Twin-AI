import React, { useMemo, useState, useRef, useEffect } from "react";
import { fmt, shortTime } from "../format.js";

export const COLORS = ["#0e9384", "#6b4fbb", "#d98e04", "#2b6cb0", "#cf3b3b", "#51606f"];
const W = 760;
const M = { l: 58, r: 14, t: 10, b: 34 };

function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) return [lo];
  const step = (hi - lo) / n;
  return Array.from({ length: n + 1 }, (_, i) => lo + step * i);
}

function Axes({ xs, ys, H, xTicks, yLabel, xFmt }) {
  return (
    <g>
      {ys.ticks.map((t) => (
        <g key={t}>
          <line x1={M.l} x2={W - M.r} y1={ys.f(t)} y2={ys.f(t)} stroke="#e3e8ee" />
          <text x={M.l - 6} y={ys.f(t) + 4} textAnchor="end">{fmt(t, Math.abs(t) < 10 ? 2 : 0)}</text>
        </g>
      ))}
      {xTicks.map((i) => <text key={i} x={xs(i)} y={H - M.b + 16} textAnchor="middle">{xFmt(i)}</text>)}
      {yLabel && <text x={12} y={M.t + 8} transform={`rotate(-90 12 ${M.t + 8})`} textAnchor="end">{yLabel}</text>}
    </g>
  );
}

export function Legend({ items }) {
  return <div className="legend">{items.map((s, i) => <span key={s.name}><i style={{ background: s.color || COLORS[i % COLORS.length] }} />{s.name}</span>)}</div>;
}

// Tooltip component for hover, clamped inside SVG viewBox
function Tooltip({ visible, x, y, content, H, seriesCount }) {
  if (!visible) return null;
  const rows = (seriesCount || 0) + (content.band ? 1 : 0);
  const w = 192;
  const h = Math.max(40, 26 + rows * 16);
  const tx = Math.min(Math.max(x + 12, M.l), W - w - M.r);
  const ty = Math.min(Math.max(y - h / 2, M.t), H - h - M.b);
  return (
    <g pointerEvents="none">
      <rect x={tx} y={ty} width={w} height={h} rx="5" fill="#0f172a" opacity="0.96" stroke="#334155" />
      <text x={tx + 8} y={ty + 16} fill="#f8fafc" fontSize="11" fontFamily="monospace">{content.x}</text>
      {content.series.map((s, i) => (
        <text key={s.name} x={tx + 8} y={ty + 33 + i * 16} fill={s.color || "#38bdf8"} fontSize="11" fontFamily="monospace">
          {s.name}: {s.value}
        </text>
      ))}
      {content.band && <text x={tx + 8} y={ty + 33 + content.series.length * 16} fill="#cbd5e1" fontSize="11" fontFamily="monospace">
        {content.band.name}: {content.band.lower}–{content.band.upper}
      </text>}
    </g>
  );
}

// series: [{name, values, color, dashed}], band: {lower, upper, name}, threshold: {value, label, color}, markers: [{index, label, color}]
export function LineChart({ x, series, band, threshold, markers, yLabel, height = 260, xFormat = shortTime }) {
  const H = height;
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);

  const geo = useMemo(() => {
    const all = series.flatMap((s) => s.values)
      .concat(band ? band.lower.concat(band.upper) : [])
      .concat(threshold && Number.isFinite(threshold.value) ? [threshold.value] : [])
      .filter((v) => v !== null && Number.isFinite(v));
    if (!all.length || !x.length) return null;
    let lo = Math.min(0, ...all), hi = Math.max(...all);
    if (hi === lo) hi = lo + 1;
    hi += (hi - lo) * 0.08;
    const n = Math.max(x.length - 1, 1);
    const xs = (i) => M.l + (i / n) * (W - M.l - M.r);
    const f = (v) => H - M.b - ((v - lo) / (hi - lo)) * (H - M.t - M.b);
    const path = (vals) => vals.map((v, i) => (v === null ? "" : `${i && vals[i - 1] !== null ? "L" : "M"}${xs(i).toFixed(1)},${f(v).toFixed(1)}`)).join("");
    const bandPath = band
      ? band.upper.map((v, i) => `${i ? "L" : "M"}${xs(i).toFixed(1)},${f(v).toFixed(1)}`).join("") +
        band.lower.map((v, i, a) => `L${xs(a.length - 1 - i).toFixed(1)},${f(a[a.length - 1 - i]).toFixed(1)}`).join("") + "Z"
      : null;
    const xt = [...new Set([0, 0.25, 0.5, 0.75, 1].map((p) => Math.round(p * n)))];
    return { xs, ys: { f, ticks: niceTicks(lo, hi) }, path, bandPath, xt, n, lo, hi, f };
  }, [x, series, band, threshold, H]);

  if (!geo) return <div className="state">No points to plot.</div>;

  const handleMouseMove = (e) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const mouseX = ((e.clientX - rect.left) / rect.width) * W;
    const mouseY = ((e.clientY - rect.top) / rect.height) * H;
    if (mouseX < M.l || mouseX > W - M.r || mouseY < M.t || mouseY > H - M.b) {
      setHover(null);
      return;
    }
    // Find nearest x index
    const n = geo.n;
    const xs = geo.xs;
    let idx = Math.round((mouseX - M.l) / (W - M.l - M.r) * n);
    idx = Math.max(0, Math.min(n, idx));
    // Build tooltip content
    const xVal = x[idx];
    const tooltipSeries = series.map((s) => ({
      name: s.name,
      value: s.values[idx] !== null && Number.isFinite(s.values[idx]) ? fmt(s.values[idx], 3) : "—",
      color: s.color,
    })).filter((s) => s.value !== "—");
    let bandInfo = null;
    if (band && band.lower[idx] !== null && band.upper[idx] !== null) {
      bandInfo = {
        name: band.name,
        lower: fmt(band.lower[idx], 3),
        upper: fmt(band.upper[idx], 3),
      };
    }
    setHover({ x: xFormat(xVal), series: tooltipSeries, band: bandInfo, clientX: mouseX, clientY: mouseY });
  };

  const handleMouseLeave = () => setHover(null);

  const seriesCount = hover?.series?.length || 0;

  return (
    <div style={{ position: "relative" }}>
      <Legend items={[
        ...series,
        ...(band ? [{ name: band.name, color: "#b7c4d1" }] : []),
        ...(threshold && Number.isFinite(threshold.value) ? [{ name: threshold.label || `Threshold (${fmt(threshold.value, 1)})`, color: threshold.color || "#b91c1c" }] : []),
      ]} />
      <svg
        ref={svgRef}
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        <Axes xs={geo.xs} ys={geo.ys} H={H} xTicks={geo.xt} yLabel={yLabel} xFmt={(i) => xFormat(x[i])} />
        {geo.bandPath && <path d={geo.bandPath} fill="#b7c4d1" opacity="0.45" />}
        {threshold && Number.isFinite(threshold.value) && (
          <line x1={M.l} x2={W - M.r} y1={geo.f(threshold.value)} y2={geo.f(threshold.value)}
            stroke={threshold.color || "#b91c1c"} strokeWidth="1.4" strokeDasharray="6 4" />
        )}
        {series.map((s, i) => (
          <path key={s.name} d={geo.path(s.values)} fill="none" stroke={s.color || COLORS[i % COLORS.length]} strokeWidth="1.6" strokeDasharray={s.dashed ? "5 4" : undefined} />
        ))}
        {markers?.map((mk) => {
          const val = series[0]?.values?.[mk.index];
          if (val === null || val === undefined || !Number.isFinite(val)) return null;
          const cx = geo.xs(mk.index), cy = geo.f(val);
          return (
            <g key={`${mk.label}-${mk.index}`}>
              <circle cx={cx} cy={cy} r="4.5" fill={mk.color || "#0f172a"} stroke="#fff" strokeWidth="1.5" />
              <text x={Math.min(Math.max(cx, M.l + 24), W - M.r - 24)} y={Math.max(cy - 8, M.t + 10)} textAnchor="middle" fill={mk.color || "#0f172a"} fontWeight="700">
                {mk.label}
              </text>
            </g>
          );
        })}
        {hover && (
          <>
            <line x1={geo.xs(Math.round((hover.clientX - M.l) / (W - M.l - M.r) * geo.n))} x2={geo.xs(Math.round((hover.clientX - M.l) / (W - M.l - M.r) * geo.n))} y1={M.t} y2={H - M.b} stroke="#6b7b8c" strokeDasharray="4 3" pointerEvents="none" />
            <Tooltip visible={true} x={hover.clientX} y={hover.clientY} content={hover} H={H} seriesCount={seriesCount} />
          </>
        )}
      </svg>
    </div>
  );
}

// labels: [string], series: [{name, values, color}]
export function BarChart({ labels, series, yLabel, height = 240, digits = 1 }) {
  const H = height;
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);

  if (!labels?.length || !series?.length) return <div className="state">No data to plot.</div>;

  const hi = Math.max(1e-9, ...series.flatMap((s) => s.values));
  const lo = Math.min(0, ...series.flatMap((s) => s.values));
  const f = (v) => H - M.b - ((v - lo) / (hi - lo || 1)) * (H - M.t - M.b);
  const band = (W - M.l - M.r) / labels.length;
  const bw = (band * 0.8) / series.length;

  const handleMouseMove = (e) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const mouseX = ((e.clientX - rect.left) / rect.width) * W;
    const mouseY = ((e.clientY - rect.top) / rect.height) * H;
    if (mouseX < M.l || mouseX > W - M.r || mouseY < M.t || mouseY > H - M.b) {
      setHover(null);
      return;
    }
    // Find which bar group the mouse is over
    const i = Math.floor((mouseX - M.l) / band);
    if (i < 0 || i >= labels.length) {
      setHover(null);
      return;
    }
    const tooltipSeries = series.map((s, k) => ({
      name: s.name,
      value: fmt(s.values[i], digits),
      color: s.color || COLORS[k % COLORS.length],
    }));
    setHover({ label: labels[i], series: tooltipSeries, clientX: mouseX, clientY: mouseY });
  };

  const handleMouseLeave = () => setHover(null);

  return (
    <div style={{ position: "relative" }}>
      {series.length > 1 && <Legend items={series} />}
      <svg
        ref={svgRef}
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {niceTicks(lo, hi).map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={f(t)} y2={f(t)} stroke="#e3e8ee" />
            <text x={M.l - 6} y={f(t) + 4} textAnchor="end">{fmt(t, Math.abs(t) < 10 ? 2 : 0)}</text>
          </g>
        ))}
        {labels.map((lab, i) => (
          <g key={lab}>
            {series.map((s, k) => (
              <rect key={s.name} x={M.l + i * band + band * 0.1 + k * bw} y={Math.min(f(s.values[i]), f(0))} width={bw - 2}
                height={Math.abs(f(s.values[i]) - f(0))} fill={s.color || COLORS[k % COLORS.length]}>
                <title>{`${s.name} · ${lab}: ${fmt(s.values[i], digits)}`}</title>
              </rect>
            ))}
            <text x={M.l + i * band + band / 2} y={H - M.b + 16} textAnchor="middle">{lab}</text>
          </g>
        ))}
        {yLabel && <text x={12} y={M.t + 8} transform={`rotate(-90 12 ${M.t + 8})`} textAnchor="end">{yLabel}</text>}
        {hover && (
          <Tooltip
            visible={true}
            x={hover.clientX}
            y={hover.clientY}
            content={{ x: hover.label, series: hover.series, band: null }}
            H={H}
            seriesCount={hover.series.length}
          />
        )}
      </svg>
    </div>
  );
}

export function Heatmap({ rows, cols, values, unit }) {
  const flat = values.flat();
  const lo = Math.min(...flat), hi = Math.max(...flat);
  const cw = (W - 50) / cols.length, ch = 24;
  const color = (v) => {
    const t = (v - lo) / (hi - lo || 1);
    return `rgb(${Math.round(236 - 222 * t)},${Math.round(246 - 100 * t)},${Math.round(244 - 116 * t)})`;
  };
  const H = rows.length * ch + 40;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img">
      {rows.map((r, i) => (
        <g key={r}>
          <text x={40} y={i * ch + 17} textAnchor="end">{r}</text>
          {cols.map((c, j) => (
            <rect key={c} x={46 + j * cw} y={i * ch + 2} width={cw - 1} height={ch - 2} fill={color(values[i][j])}>
              <title>{`${r} ${String(c).padStart(2, "0")}:00 · ${fmt(values[i][j], 1)} ${unit}`}</title>
            </rect>
          ))}
        </g>
      ))}
      {cols.filter((c) => c % 3 === 0).map((c) => <text key={c} x={46 + c * cw + cw / 2} y={H - 22} textAnchor="middle">{String(c).padStart(2, "0")}</text>)}
      <text x={W / 2} y={H - 6} textAnchor="middle">hour of day · low {fmt(lo, 1)} → high {fmt(hi, 1)} {unit}</text>
    </svg>
  );
}

// points: [{x, y, label, kind: "pareto"|"other"|"selected"|"baseline"|"infeasible", detail?}]
export function Scatter({ points, xLabel, yLabel, height = 300, onSelectPoint, selectedLabel }) {
  const H = height;
  const [hover, setHover] = useState(null);
  if (!points?.length) return <div className="state">No points to plot.</div>;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const pad = (a, b) => [a - (b - a || 1) * 0.08, b + (b - a || 1) * 0.08];
  const [x0, x1] = pad(Math.min(...xs), Math.max(...xs));
  const [y0, y1] = pad(Math.min(...ys), Math.max(...ys));
  const fx = (v) => M.l + ((v - x0) / (x1 - x0)) * (W - M.l - M.r);
  const fy = (v) => H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b);
  const style = {
    pareto: ["#0e9384", 5.2],
    other: ["#94a3b8", 3.8],
    selected: ["#b91c1c", 8],
    baseline: ["#d97706", 7],
    infeasible: ["#cbd5e1", 4],
  };
  const kindLabel = {
    pareto: "Pareto-optimal",
    other: "Dominated",
    selected: "Selected",
    baseline: "FIFO baseline",
    infeasible: "Infeasible",
  };
  const hasInfeasible = points.some((p) => p.kind === "infeasible");
  const order = ["infeasible", "other", "pareto", "baseline", "selected"];
  const legendItems = [
    { name: "Dominated", color: "#94a3b8" },
    { name: "Pareto-optimal", color: "#0e9384" },
    { name: "FIFO baseline", color: "#d97706" },
    { name: "Selected", color: "#b91c1c" },
    ...(hasInfeasible ? [{ name: "Infeasible", color: "#cbd5e1" }] : []),
  ];

  const tipW = 216, tipH = 66;
  const tipX = hover ? Math.min(Math.max(hover.cx + 12, M.l), W - tipW - M.r) : 0;
  const tipY = hover ? Math.min(Math.max(hover.cy - tipH / 2, M.t), H - tipH - M.b) : 0;

  return (
    <div>
      <Legend items={legendItems} />
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" onMouseLeave={() => setHover(null)}>
        {niceTicks(y0, y1).map((t) => (
          <g key={`y${t}`}>
            <line x1={M.l} x2={W - M.r} y1={fy(t)} y2={fy(t)} stroke="#e3e8ee" />
            <text x={M.l - 6} y={fy(t) + 4} textAnchor="end">{fmt(t, Math.abs(t) < 10 ? 2 : 1)}</text>
          </g>
        ))}
        {niceTicks(x0, x1).map((t) => <text key={`x${t}`} x={fx(t)} y={H - M.b + 16} textAnchor="middle">{fmt(t, Math.abs(t) < 10 ? 2 : 1)}</text>)}
        <text x={W / 2} y={H - 4} textAnchor="middle">{xLabel}</text>
        <text x={12} y={M.t + 8} transform={`rotate(-90 12 ${M.t + 8})`} textAnchor="end">{yLabel}</text>
        {order.map((k) => points.filter((p) => p.kind === k).map((p) => {
          const cx = fx(p.x), cy = fy(p.y);
          const isSel = selectedLabel && p.label === selectedLabel;
          return (
            <g key={p.label} style={{ cursor: onSelectPoint ? "pointer" : "default" }}
              onMouseEnter={() => setHover({ p, cx, cy })}
              onClick={() => onSelectPoint && onSelectPoint(p)}>
              {isSel && <circle cx={cx} cy={cy} r={style[k][1] + 4} fill="none" stroke="#0f172a" strokeWidth="1.8" />}
              <circle cx={cx} cy={cy} r={style[k][1]} fill={style[k][0]}
                stroke={p.kind === "infeasible" ? "#64748b" : "#ffffff"} strokeWidth={p.kind === "infeasible" ? 1 : 1.2}
                strokeDasharray={p.kind === "infeasible" ? "2 2" : undefined}
                opacity={k === "other" ? 0.8 : k === "infeasible" ? 0.65 : 1}>
                <title>{`${p.label} (${kindLabel[k]}): ${fmt(p.x, 2)}, ${fmt(p.y, 2)}`}</title>
              </circle>
            </g>
          );
        }))}
        {hover && (
          <g pointerEvents="none">
            <rect x={tipX} y={tipY} width={tipW} height={tipH} rx="5" fill="#0f172a" opacity="0.96" stroke="#334155" />
            <text x={tipX + 8} y={tipY + 16} fill="#f8fafc" fontSize="11" fontFamily="monospace">
              {hover.p.label.length > 26 ? `${hover.p.label.slice(0, 25)}…` : hover.p.label}
            </text>
            <text x={tipX + 8} y={tipY + 32} fill="#38bdf8" fontSize="10.5" fontFamily="monospace">
              {`X: ${fmt(hover.p.x, 2)} · Y: ${fmt(hover.p.y, 2)}`}
            </text>
            <text x={tipX + 8} y={tipY + 48} fill="#cbd5e1" fontSize="10.5" fontFamily="monospace">
              {kindLabel[hover.p.kind] || hover.p.kind}{onSelectPoint ? " · Click to inspect" : ""}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

// assignments: [{job_id, machine, machine_id?, start, end, duration_h?, deadline_h, on_time, risk?, energy_kwh?, cost?, emissions_kg?}]
export function Gantt({ assignments, machines, machineList, makespan, startHour = 0, onSelectJob, selectedJobId }) {
  const [hover, setHover] = useState(null);
  if (!assignments?.length || !machines) return <div className="state">No schedule assignments.</div>;
  const maxEnd = Math.max(makespan || 0, ...assignments.map((a) => a.end), 1);
  const rowH = 34, left = 78, topPad = 14, botPad = 34;
  const chartW = Math.max(W, left + maxEnd * 22 + 28);
  const H = machines * rowH + topPad + botPad;
  const fx = (t) => left + (t / maxEnd) * (chartW - left - 20);
  const tickCount = Math.min(maxEnd, Math.max(6, Math.round(maxEnd / 4)));
  const ticks = niceTicks(0, maxEnd, Math.min(tickCount, 12));

  const tipW = 210, tipH = 82;
  const tipX = hover ? Math.min(Math.max(hover.x + 10, left), chartW - tipW - 10) : 0;
  const tipY = hover ? Math.min(Math.max(hover.y - tipH / 2, topPad), H - tipH - botPad) : 0;

  return (
    <div>
      <Legend items={[
        { name: "On-time job", color: "#0e9384" },
        { name: "Higher-risk job (>=0.4)", color: "#d97706" },
        { name: "Late job", color: "#cf3b3b" },
        { name: "Unavailable / blocked", color: "#cbd5e1" },
      ]} />
      <div className="gantt-scroll">
        <svg className="chart" style={{ width: chartW > W ? `${chartW}px` : "100%", height: "auto", minWidth: "100%" }}
          viewBox={`0 0 ${chartW} ${H}`} role="img" aria-label="Production schedule Gantt chart"
          onMouseLeave={() => setHover(null)}>
          <defs>
            <pattern id="gantt-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="#e2e8f0" />
              <line x1="0" y1="0" x2="0" y2="6" stroke="#94a3b8" strokeWidth="1.5" />
            </pattern>
          </defs>
          {Array.from({ length: machines }, (_, m) => {
            const mInfo = machineList?.[m];
            const label = mInfo?.id || `Machine ${m + 1}`;
            const avail = Math.min(maxEnd, mInfo?.available_from_h || 0);
            const blocks = mInfo?.blocked_intervals || [];
            return (
              <g key={m}>
                <rect x={left} y={topPad + m * rowH} width={chartW - left - 20} height={rowH} fill={m % 2 ? "#f8fafc" : "#ffffff"} />
                <text x={left - 8} y={topPad + m * rowH + 21} textAnchor="end" fontWeight="600" fill="#334155">{label}</text>
                {avail > 0 && (
                  <rect x={fx(0)} y={topPad + m * rowH + 3} width={Math.max(fx(avail) - fx(0), 2)} height={rowH - 6} rx="2" fill="url(#gantt-hatch)" opacity="0.85">
                    <title>{`${label}: unavailable until ${avail}h (${mInfo?.status || "BUSY"})`}</title>
                  </rect>
                )}
                {blocks.map(([b0, b1], bi) => {
                  const s0 = Math.max(0, Math.min(maxEnd, b0));
                  const s1 = Math.max(s0, Math.min(maxEnd, b1));
                  if (s1 <= s0) return null;
                  return (
                    <rect key={bi} x={fx(s0)} y={topPad + m * rowH + 3} width={Math.max(fx(s1) - fx(s0), 2)} height={rowH - 6} rx="2" fill="url(#gantt-hatch)" stroke="#94a3b8" strokeWidth="0.8">
                      <title>{`${label}: blocked / maintenance ${b0}h–${b1}h`}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
          {ticks.map((t) => {
            const tr = Math.round(t);
            const tod = (startHour + tr) % 24;
            return (
              <g key={t}>
                <line x1={fx(t)} x2={fx(t)} y1={topPad} y2={topPad + machines * rowH} stroke="#e3e8ee" />
                <text x={fx(t)} y={topPad + machines * rowH + 15} textAnchor="middle" fill="#526071">{tr}h</text>
                <text x={fx(t)} y={topPad + machines * rowH + 27} textAnchor="middle" fontSize="9.5" fill="#94a3b8">{String(tod).padStart(2, "0")}:00</text>
              </g>
            );
          })}
          <line x1={fx(maxEnd)} x2={fx(maxEnd)} y1={topPad - 4} y2={topPad + machines * rowH} stroke="#0f172a" strokeWidth="1.4" strokeDasharray="4 3" />
          <text x={fx(maxEnd) - 4} y={topPad - 4} textAnchor="end" fontSize="10" fontWeight="700" fill="#0f172a">{`Makespan ${maxEnd}h`}</text>
          {assignments.map((a) => {
            const xPos = fx(a.start);
            const wBar = Math.max(fx(a.end) - xPos - 1.5, 4);
            const yPos = topPad + a.machine * rowH + 4;
            const highRisk = Number.isFinite(a.risk) && a.risk >= 0.4;
            const fill = !a.on_time ? "#cf3b3b" : highRisk ? "#0d9488" : "#0e9384";
            const isSel = selectedJobId === a.job_id;
            const stroke = isSel ? "#0f172a" : (highRisk && a.on_time ? "#d97706" : "none");
            const strokeW = isSel ? 2.2 : (highRisk && a.on_time ? 1.8 : 0);
            return (
              <g key={a.job_id} style={{ cursor: onSelectJob ? "pointer" : "default" }}
                onMouseEnter={() => setHover({ a, x: xPos + wBar / 2, y: yPos })}
                onClick={() => onSelectJob && onSelectJob(a)}>
                <rect x={xPos} y={yPos} width={wBar} height={rowH - 8} rx="3" fill={fill} stroke={stroke} strokeWidth={strokeW}>
                  <title>{`${a.job_id} (${a.machine_id || `M${a.machine}`}): ${a.start}h→${a.end}h, deadline ${a.deadline_h}h`}</title>
                </rect>
                {highRisk && wBar >= 14 && (
                  <circle cx={xPos + wBar - 5} cy={yPos + 6} r="2.6" fill="#fbbf24" />
                )}
                {wBar >= 24 && (
                  <text x={xPos + 5} y={yPos + 17} style={{ fill: "#fff", fontSize: 11, fontWeight: 600 }}>{a.job_id}</text>
                )}
              </g>
            );
          })}
          {hover && (
            <g pointerEvents="none">
              <rect x={tipX} y={tipY} width={tipW} height={tipH} rx="5" fill="#0f172a" opacity="0.96" stroke="#334155" />
              <text x={tipX + 8} y={tipY + 16} fill="#f8fafc" fontSize="11" fontFamily="monospace">
                {`${hover.a.job_id} · ${hover.a.machine_id || `M${hover.a.machine}`} (${hover.a.start}h→${hover.a.end}h)`}
              </text>
              <text x={tipX + 8} y={tipY + 32} fill="#cbd5e1" fontSize="10.5" fontFamily="monospace">
                {`Dur ${hover.a.duration_h ?? (hover.a.end - hover.a.start)}h · DL ${hover.a.deadline_h}h · ${hover.a.on_time ? "On time" : "Late"}`}
              </text>
              <text x={tipX + 8} y={tipY + 48} fill="#38bdf8" fontSize="10.5" fontFamily="monospace">
                {`E: ${fmt(hover.a.energy_kwh, 1)} kWh · Cost: ${fmt(hover.a.cost, 2)}`}
              </text>
              <text x={tipX + 8} y={tipY + 64} fill="#34d399" fontSize="10.5" fontFamily="monospace">
                {`CO2: ${fmt(hover.a.emissions_kg, 2)} kg · Risk: ${fmt(hover.a.risk, 3)}`}
              </text>
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}

// 24-hour polar clock chart: values[0..23]
export function PolarClockChart({ values, unit = "kWh / 15 min", height = 290 }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  if (!Array.isArray(values) || values.length !== 24) return <div className="state">24-hour profile unavailable.</div>;

  const S = 340, cx = S / 2, cy = S / 2, rMin = 28, rMax = 120;
  const lo = 0, hi = Math.max(1e-9, ...values);
  const peakIdx = values.indexOf(Math.max(...values));
  const lowIdx = values.indexOf(Math.min(...values));

  const polar = (hour, radius) => {
    const ang = ((hour / 24) * 2 * Math.PI) - Math.PI / 2;
    return [cx + radius * Math.cos(ang), cy + radius * Math.sin(ang)];
  };

  const wedgePath = (h, val) => {
    const r = rMin + (val / hi) * (rMax - rMin);
    const a0 = ((h - 0.42) / 24) * 2 * Math.PI - Math.PI / 2;
    const a1 = ((h + 0.42) / 24) * 2 * Math.PI - Math.PI / 2;
    const x0i = cx + rMin * Math.cos(a0), y0i = cy + rMin * Math.sin(a0);
    const x1i = cx + rMin * Math.cos(a1), y1i = cy + rMin * Math.sin(a1);
    const x0o = cx + r * Math.cos(a0), y0o = cy + r * Math.sin(a0);
    const x1o = cx + r * Math.cos(a1), y1o = cy + r * Math.sin(a1);
    return `M${x0i.toFixed(1)},${y0i.toFixed(1)} L${x0o.toFixed(1)},${y0o.toFixed(1)} A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${x1o.toFixed(1)},${y1o.toFixed(1)} L${x1i.toFixed(1)},${y1i.toFixed(1)} A${rMin},${rMin} 0 0 0 ${x0i.toFixed(1)},${y0i.toFixed(1)} Z`;
  };

  const activeVal = hoverIdx !== null ? values[hoverIdx] : null;
  return (
    <div>
      <Legend items={[
        { name: `Peak hour (${String(peakIdx).padStart(2, "0")}:00)`, color: "#b91c1c" },
        { name: `Lowest hour (${String(lowIdx).padStart(2, "0")}:00)`, color: "#0d9488" },
        { name: "Other hours", color: "#3b82f6" },
      ]} />
      <svg className="chart" viewBox={`0 0 ${S} ${height}`} role="img" aria-label="24-hour historical energy polar chart" onMouseLeave={() => setHoverIdx(null)}>
        {[0.33, 0.66, 1].map((p) => {
          const r = rMin + p * (rMax - rMin);
          return <circle key={p} cx={cx} cy={cy} r={r} fill="none" stroke="#dbe2ea" strokeDasharray="3 3" />;
        })}
        {values.map((v, h) => {
          const fill = h === peakIdx ? "#b91c1c" : h === lowIdx ? "#0d9488" : "#3b82f6";
          const op = hoverIdx === null ? 0.82 : hoverIdx === h ? 1 : 0.45;
          return (
            <path key={h} d={wedgePath(h, v)} fill={fill} opacity={op} stroke="#ffffff" strokeWidth="1"
              style={{ cursor: "pointer" }} onMouseEnter={() => setHoverIdx(h)}>
              <title>{`${String(h).padStart(2, "0")}:00 · ${fmt(v, 2)} ${unit}`}</title>
            </path>
          );
        })}
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => {
          const [lx, ly] = polar(h, rMax + 15);
          return <text key={h} x={lx} y={ly + 4} textAnchor="middle" fontSize="10" fill="#526071">{String(h).padStart(2, "0")}h</text>;
        })}
        <text x={cx} y={cy - 2} textAnchor="middle" fontSize="11" fontWeight="700" fill="#0f172a">
          {hoverIdx !== null ? `${String(hoverIdx).padStart(2, "0")}:00` : "24h"}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" fontSize="10" fill="#526071">
          {hoverIdx !== null ? `${fmt(activeVal, 2)}` : unit.split(" ")[0]}
        </text>
      </svg>
    </div>
  );
}
