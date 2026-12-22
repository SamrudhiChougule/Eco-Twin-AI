# Eco-Twin AI — Research Evaluation Suite

Standalone, reproducible experimental framework for Phase 08 validation of **Eco-Twin AI: An Intelligent Digital Twin Platform for Sustainable Cloud-Connected Smart Factories**.

## Structure
- `experiment_config.json`: Fixed random seeds (`[7, 21, 42, 84, 123]`), sensitivity grids, optimization presets, and closed-loop scenario settings.
- `run_experiments.py`: Standalone runner reusing `backend.services` and saved artifacts in `backend/artifacts/` without modifying models, datasets, or core algorithms.
- `results/`: Saved raw CSVs, JSON summaries, `figures/*.png` (200 DPI), `RESEARCH_FINDINGS.md`, `RESEARCH_LIMITATIONS.md`, and `REPRODUCIBILITY.md`.

## Usage
```bash
cd eco-twin-ai
python research/run_experiments.py --only all
# Or run individual experiment groups:
python research/run_experiments.py --only models
python research/run_experiments.py --only energy
python research/run_experiments.py --only carbon
python research/run_experiments.py --only maintenance
python research/run_experiments.py --only scheduling
python research/run_experiments.py --only optimization
python research/run_experiments.py --only cloud
python research/run_experiments.py --only closed_loop
python research/run_experiments.py --only runtime
python research/run_experiments.py --only figures
python research/run_experiments.py --only summary
```
