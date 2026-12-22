import React, { Component, useEffect, useState } from "react";
import { get } from "./api.js";
import { useApi } from "./hooks.js";
import Overview from "./pages/Overview.jsx";
import DigitalTwin from "./pages/DigitalTwin.jsx";
import Maintenance from "./pages/Maintenance.jsx";
import Energy from "./pages/Energy.jsx";
import Carbon from "./pages/Carbon.jsx";
import Scheduling from "./pages/Scheduling.jsx";
import Optimization from "./pages/Optimization.jsx";
import Cloud from "./pages/Cloud.jsx";
import WhatIf from "./pages/WhatIf.jsx";

function Icon({ name }) {
  const p = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", className: "nav-ico" };
  switch (name) {
    case "grid": return <svg {...p}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>;
    case "cpu": return <svg {...p}><rect x="5" y="5" width="14" height="14" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" /></svg>;
    case "wrench": return <svg {...p}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg>;
    case "bolt": return <svg {...p}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg>;
    case "leaf": return <svg {...p}><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" /><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" /></svg>;
    case "calendar": return <svg {...p}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>;
    case "sliders": return <svg {...p}><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" /></svg>;
    case "cloud": return <svg {...p}><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" /></svg>;
    default: return <svg {...p}><path d="M9 3h6M10 3v5l-5.2 9.4A2 2 0 0 0 6.5 20h11a2 2 0 0 0 1.7-2.6L14 8V3" /></svg>;
  }
}

const NAV_GROUPS = [
  {
    group: "Command Center",
    items: [{ id: "overview", label: "Overview", icon: "grid", C: Overview }],
  },
  {
    group: "Factory Operations",
    items: [
      { id: "twin", label: "Digital Twin", icon: "cpu", C: DigitalTwin },
      { id: "maintenance", label: "Predictive Maintenance", icon: "wrench", C: Maintenance },
    ],
  },
  {
    group: "Energy & Sustainability",
    items: [
      { id: "energy", label: "Energy Forecasting", icon: "bolt", C: Energy },
      { id: "carbon", label: "Carbon Emissions", icon: "leaf", C: Carbon },
    ],
  },
  {
    group: "Intelligent Planning",
    items: [
      { id: "scheduling", label: "Production Scheduling", icon: "calendar", C: Scheduling },
      { id: "optimization", label: "Joint Optimization", icon: "sliders", C: Optimization },
    ],
  },
  {
    group: "Cloud Infrastructure",
    items: [{ id: "cloud", label: "Cloud Resources", icon: "cloud", C: Cloud }],
  },
  {
    group: "Research & Experiments",
    items: [{ id: "whatif", label: "What-If Lab", icon: "flask", C: WhatIf }],
  },
];

const ROUTES = NAV_GROUPS.flatMap((g) => g.items.map((it) => ({ ...it, group: g.group })));

class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || "Unexpected display error." };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="card">
          <div className="notice err" style={{ marginBottom: 10 }}>
            <b>This view could not be rendered.</b> {this.state.message}
          </div>
          <button type="button" className="secondary sm" onClick={() => this.setState({ hasError: false, message: "" })}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const current = () => window.location.hash.replace("#/", "") || "overview";

export default function App() {
  const [route, setRoute] = useState(current());
  const [menuOpen, setMenuOpen] = useState(false);
  const health = useApi((s) => get("/health", s), [route]);

  useEffect(() => {
    const on = () => { setRoute(current()); setMenuOpen(false); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const active = ROUTES.find((r) => r.id === route) || ROUTES[0];
  const Page = active.C;

  const connStatus = health.loading && !health.data
    ? { cls: "checking", text: "Checking API…" }
    : health.error
      ? { cls: "err", text: "Backend Offline" }
      : { cls: "ok", text: `API Connected (${health.data?.modules?.length ?? 6} modules)` };

  return (
    <div className="app">
      <aside className="side">
        <div className="side-top">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="bolt" />
            </span>
            <div>
              Eco-Twin AI
              <small>Industrial Intelligence</small>
            </div>
          </div>
          <button type="button" className="menu-toggle" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>
            {menuOpen ? "Close" : "Menu"}
          </button>
        </div>
        <nav className={`nav${menuOpen ? " open" : ""}`} aria-label="Main navigation">
          {NAV_GROUPS.map((g) => (
            <div className="nav-group" key={g.group}>
              <div className="nav-group-label">{g.group}</div>
              {g.items.map((r) => (
                <a key={r.id} href={`#/${r.id}`} className={r.id === active.id ? "on" : ""}>
                  <Icon name={r.icon} />
                  <span>{r.label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          Simulated &amp; benchmark analytics platform. Real-world telemetry and cloud provisioning are not connected.
        </div>
      </aside>
      <div className="shell-right">
        <header className="topbar">
          <div className="topbar-ctx">
            <span className="topbar-group">{active.group}</span>
            <span className="topbar-sep">/</span>
            <span className="topbar-title">{active.label}</span>
          </div>
          <div className="topbar-right">
            <span className={`conn-pill ${connStatus.cls}`} title={health.error || "Verified against /api/health"}>
              <span className="conn-dot" />
              {connStatus.text}
            </span>
            {health.error && (
              <button type="button" className="ghost sm" onClick={health.reload}>Retry</button>
            )}
          </div>
        </header>
        <main className="main">
          <PageErrorBoundary key={active.id}>
            <Page key={active.id} />
          </PageErrorBoundary>
        </main>
      </div>
    </div>
  );
}
