"""One line per paid step per run in data/spend.jsonl, so the app's scorecard can show what the daily run costs."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "data"


def log(step: str, usd: float, what: str = "") -> None:
    if usd <= 0 or os.environ.get("PYTEST_CURRENT_TEST"):
        return
    with open(DATA / "spend.jsonl", "a") as f:
        f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "step": step,
                            "usd": round(usd, 4), "what": what}) + "\n")
