import { useCallback, useEffect, useRef, useState } from "react";
import { get, post } from "../api.js";
import { shared, useAction, useApi } from "../hooks.js";

function recordHistory(s) {
  if (!s) return [];
  const h = shared.twinHistory;
  if (h.sessionId !== s.session_id || (h.points.length && s.step < h.points[h.points.length - 1].step) || s.step === 0) {
    h.sessionId = s.session_id;
    h.points = [];
  }
  if (s.step > 0 && (!h.points.length || h.points[h.points.length - 1].step !== s.step)) {
    h.points.push({
      step: s.step,
      label: `S${s.step}`,
      factoryEnergy: s.metrics?.factory_energy_kwh ?? 0,
      factoryEmissions: s.metrics?.factory_emissions_kg ?? 0,
      cloudEnergy: s.metrics?.cloud_energy_kwh ?? 0,
      jobsDone: s.metrics?.jobs_completed ?? 0,
    });
    if (h.points.length > 120) h.points.shift();
  }
  return h.points.slice();
}

// Shared by Digital Twin, Cloud, and Maintenance pages. One backend simulation; no polling:
// state/events refresh only after the user presses a control (or during explicit Start auto-stepping).
export function useTwin(eventQuery = "limit=100") {
  const [rev, setRev] = useState(0);
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState(() => shared.twinHistory.points.slice());
  const st = useApi((s) => get("/twin/state", s), []);
  const ev = useApi((s) => get(`/twin/events?${eventQuery}`, s), [rev, eventQuery]);

  const activeState = live || st.data;
  useEffect(() => {
    if (activeState) {
      setHistory(recordHistory(activeState));
    }
  }, [activeState]);

  const act = useAction(async (kind, body) => {
    const next = kind === "reset" ? await post("/twin/reset")
      : kind === "init" ? await post("/twin/initialize", body)
      : kind === "cloudPolicy" ? await post("/twin/cloud-policy", body)
      : await post("/twin/step", body);
    setLive(next);
    setHistory(recordHistory(next));
    setRev((r) => r + 1);
    return next;
  });

  // Safe sequential step helper for Start/Pause auto-execution
  const stepOnce = useCallback(() => act.run("step", { steps: 1 }), [act.run]);

  return {
    state: activeState,
    loading: st.loading && !live,
    error: st.error,
    act,
    stepOnce,
    events: ev,
    history,
    reload: () => { setLive(null); st.reload(); ev.reload(); },
  };
}
