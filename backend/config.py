"""Central paths and constants."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = Path(os.environ.get("ECO_DATA_DIR", ROOT / "data"))
ARTIFACTS = Path(os.environ.get("ECO_ARTIFACTS", ROOT / "backend" / "artifacts"))
AI4I_CSV = DATA_DIR / "ai4i2020.csv"
STEEL_CSV = DATA_DIR / "Steel_industry_data.csv"
SEED = 42
