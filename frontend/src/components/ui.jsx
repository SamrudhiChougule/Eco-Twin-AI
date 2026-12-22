import React from "react";

export function Page({ title, sub, actions, children }) {
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {sub && <p className="sub">{sub}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function SectionHeader({ title, sub, right }) {
  return (
    <div className="sec-head">
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {right}
    </div>
  );
}

// kind: Observed | Predicted | Calculated | Assumed | Simulated | Unknown
export const Tag = ({ kind }) => {
  const k = String(kind).split(/[ (/+]/)[0];
  return <span className={`tag ${k}`} title={String(kind)}>{k}</span>;
};
export const ProvenanceTag = Tag;

export const StatusBadge = ({ status, label }) => {
  const s = String(status || "unknown");
  return <span className={`badge ${s}`}>{label ?? s}</span>;
};

export function TooltipHint({ text, label = "?" }) {
  if (!text) return null;
  return (
    <span className="tip-wrap">
      <button type="button" className="tip-btn" aria-label={text}>{label}</button>
      <span className="tip-pop" role="tooltip">{text}</span>
    </span>
  );
}

export const Card = ({ title, subtitle, tag, children, right }) => (
  <section className="card">
    {(title || tag || right) && (
      <div className="card-head">
        <h2><span>{title} {tag && <Tag kind={tag} />}</span></h2>
        {right}
      </div>
    )}
    {subtitle && <p className="card-sub">{subtitle}</p>}
    {children}
  </section>
);

export const ChartContainer = ({ title, subtitle, tag, right, footer, children }) => (
  <Card title={title} subtitle={subtitle} tag={tag} right={right}>
    <div style={{ width: "100%", overflow: "hidden" }}>{children}</div>
    {footer && <p className="muted" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>{footer}</p>}
  </Card>
);

export const Stat = ({ label, value, sub, tag, tone, unavailable, hint }) => (
  <div className={`card stat${tone ? ` tone-${tone}` : ""}`}>
    <div className="l">
      <span>{label} {tag && <Tag kind={tag} />}</span>
      {hint && <TooltipHint text={hint} />}
    </div>
    <div className={`v${unavailable ? " unavail" : ""}`}>{value}</div>
    {sub && <div className="s">{sub}</div>}
  </div>
);
export const KpiCard = Stat;

export function AlertCard({ severity = "info", title, detail, meta, action }) {
  return (
    <div className={`alert-card ${severity}`}>
      <div style={{ minWidth: 0, flex: "1 1 240px" }}>
        <div className="alert-title">{title}</div>
        {detail && <div className="alert-detail">{detail}</div>}
      </div>
      <div className="row" style={{ alignItems: "center", gap: 8 }}>
        {meta}
        {action}
      </div>
    </div>
  );
}

export function RecommendationCard({ priority = "info", condition, action, reason, href, actionLabel = "Open" }) {
  return (
    <div className={`rec-card ${priority}`}>
      <div className="rec-body">
        <div className="rec-cond">{condition}</div>
        <div className="rec-action">{action}</div>
        {reason && <div className="rec-reason">{reason}</div>}
      </div>
      {href && <a className="btn secondary sm" href={href}>{actionLabel} →</a>}
    </div>
  );
}

export function Button({ variant = "primary", size = "md", loading = false, disabled = false, children, ...rest }) {
  const cls = [
    "btn",
    variant === "secondary" ? "secondary" : variant === "ghost" ? "ghost" : variant === "danger" ? "danger" : "",
    size === "sm" ? "sm" : "",
  ].filter(Boolean).join(" ");
  return (
    <button className={cls} disabled={disabled || loading} {...rest}>
      {loading && <span className="spinner" style={{ width: 13, height: 13, marginRight: 4 }} />}
      {children}
    </button>
  );
}

export function CollapsibleSection({ title, summary, badge, defaultOpen = false, children }) {
  return (
    <details className="collapse" open={defaultOpen}>
      <summary>
        <span>{title}</span>
        <span className="row" style={{ alignItems: "center", gap: 8 }}>
          {summary && <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}>{summary}</span>}
          {badge}
        </span>
      </summary>
      <div className="collapse-body">{children}</div>
    </details>
  );
}

export const Skeleton = ({ height = 18, width = "100%", style }) => (
  <div className="skeleton" style={{ height, width, ...style }} />
);

export function SkeletonGrid({ count = 4 }) {
  return (
    <div className="grid g4">
      {Array.from({ length: count }, (_, i) => (
        <div className="card stat" key={i}>
          <Skeleton height={12} width="55%" />
          <Skeleton height={26} width="45%" style={{ marginTop: 8 }} />
          <Skeleton height={12} width="75%" style={{ marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, detail, action }) {
  return (
    <div className="empty-box">
      {title && <b>{title}</b>}
      {detail && <div style={{ fontSize: 13 }}>{detail}</div>}
      {action && <div style={{ marginTop: 10 }}>{action}</div>}
    </div>
  );
}

export function ErrorState({ title = "Unavailable", message, onRetry }) {
  return (
    <div className="notice err" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
      <div><b>{title}.</b> {message || "Could not load data from backend."}</div>
      {onRetry && <button type="button" className="ghost sm" onClick={onRetry}>Retry</button>}
    </div>
  );
}

// Loading / error / empty handling for any useApi result. Never shows fake data.
export function DataState({ state, children, empty, skeleton }) {
  if (state.loading && !state.data) {
    return skeleton || <div className="card state"><span className="spinner" />Loading from backend…</div>;
  }
  if (state.error) {
    return <ErrorState message={state.error} onRetry={state.reload} />;
  }
  if (!state.data || (empty && empty(state.data))) return <EmptyState title="No data to show" />;
  return children(state.data);
}

export const ErrorNote = ({ error }) => (error ? <div className="notice err">{error}</div> : null);
export const Busy = ({ on, text = "Working…" }) => (on ? <span className="muted"><span className="spinner" />{text}</span> : null);

export const Field = ({ label, children }) => <label className="f">{label}{children}</label>;

export function NumInput({ label, value, onChange, min, max, step = "any" }) {
  return (
    <Field label={label}>
      <input type="number" value={value} min={min} max={max} step={step}
        onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
    </Field>
  );
}

export function Select({ label, value, onChange, options }) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (typeof o === "string"
          ? <option key={o} value={o}>{o}</option>
          : <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
    </Field>
  );
}

export function Table({ columns, rows, maxHeight }) {
  return (
    <div className="scroll" style={maxHeight ? { maxHeight } : undefined}>
      <table>
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.num ? "num" : ""}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.__key ?? i}>
              {columns.map((c) => <td key={c.key} className={c.num ? "num" : ""}>{c.render ? c.render(r) : r[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const Tabs = ({ tabs, value, onChange }) => (
  <div className="tabs">
    {tabs.map((t) => <button key={t} className={t === value ? "on" : ""} onClick={() => onChange(t)}>{t}</button>)}
  </div>
);

export const Bar = ({ value, max = 1, color }) => (
  <div className="bar"><div style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, background: color }} /></div>
);
