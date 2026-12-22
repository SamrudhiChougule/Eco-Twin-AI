# Data flow and what each connection means

1. AI4I rows -> Module 1 model -> failure probability.
2. Module 1 -> Module 4: job `risk` is the model score on randomly sampled AI4I rows (option `m1_benchmark`). It illustrates the interface; the rows are not the jobs' real machines.
3. Module 1 -> Module 6: risk of each simulated machine each step, computed from simulated sensors.
4. Steel data -> Module 2 -> forecast kWh -> Module 3 (`/carbon/forecast`) -> estimated kg CO2.
5. Module 3 `emissions_kg` is called by Modules 4, 5 (via 4) and 6. No other module implements the formula.
6. Module 4 -> Module 5: candidate schedules and their metrics.
7. Module 5 -> UI: selected candidate, Pareto set, FIFO baseline, sensitivity.
8. Module 6 is a standalone simulation; the What-If Lab only reruns it with changed settings.

AI4I (synthetic benchmark) and the steel data (one real plant's meter data) are unrelated and never synchronised.
