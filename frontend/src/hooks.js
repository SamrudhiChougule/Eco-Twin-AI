import { useCallback, useEffect, useRef, useState } from "react";

// Fetch on mount / when deps change. Aborts in-flight request on cleanup,
// so fast navigation never produces stale updates or duplicate listeners.
export function useApi(loader, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    loader(ac.signal)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((error) => {
        if (error.name !== "AbortError") setState({ data: null, error: error.message, loading: false });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

// For button-triggered calls (POST etc). Always reads the latest callback and ignores results after unmount.
export function useAction(fn) {
  const [state, setState] = useState({ data: null, error: null, loading: false });
  const alive = useRef(true);
  const inFlight = useRef(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const run = useCallback(async (...args) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current(...args);
      if (alive.current) setState({ data, error: null, loading: false });
      return data;
    } catch (e) {
      if (alive.current) setState((s) => ({ data: s.data, error: e.message, loading: false }));
      return null;
    } finally {
      inFlight.current = false;
    }
  }, []);
  const reset = useCallback(() => {
    setState({ data: null, error: null, loading: false });
  }, []);
  return { ...state, run, reset };
}

// Scenario, selected machine, scheduling/optimization results, and session-only Twin trend snapshots (in memory only).
export const shared = {
  scenario: null,
  scenarioForm: null,
  schedulingCompare: null,
  selectedPolicy: "FIFO",
  optimizationResult: null,
  optimizationSettings: null,
  selectedMachineId: null,
  forecastHorizon: 96,
  twinHistory: { sessionId: null, points: [] },
};
