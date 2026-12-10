"""Check the ranking against the answer key: the 57 Butler County plans from 2026 that we sorted by hand.

    python -m wl.evaluate

For each plan, finds its project by the county plan number and compares our fit with the hand
fit. The question that matters: do the hand-picked strong jobs land near the top, and do the
long shots stay out of the strong pile?
"""

from __future__ import annotations

import csv
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KEY = ROOT / "collectors" / "eval" / "butler_plan_list_2026.csv"


def main() -> int:
    projects = json.loads((ROOT / "data" / "projects.json").read_text())
    butler = [p for p in projects if (p.get("county") or "").lower() == "butler" and p["fit"] != "Skip"]
    rank = {p["id"]: i + 1 for i, p in enumerate(butler)}
    by_plan = {n: p for p in projects for n in p["county_plan_numbers"]}
    rows = list(csv.DictReader(KEY.open()))
    table = Counter()
    lines = []
    missing = []
    for r in rows:
        p = by_plan.get(r["plan"])
        if not p:
            missing.append(f"{r['name']} (#{r['plan']})")
            continue
        table[(r["fit"], p["fit"])] += 1
        if r["fit"] == "Strong" or (r["fit"] == "Long shot" and p["fit"] == "Strong"):
            lines.append(f"{r['fit']:9} -> {p['fit']:9} score {p['score']:3}  rank {rank.get(p['id'], '-'):>3} of {len(butler)}  "
                         f"{r['name']}  [{'; '.join(p['reasons'][:4])}]")
    print("Hand fit -> our fit")
    for hand in ("Strong", "Maybe", "Long shot"):
        print(f"  {hand:9}: " + ", ".join(f"{table[(hand, ours)]} {ours}" for ours in ("Strong", "Maybe", "Long shot", "Skip")))
    print("\nStrong jobs, and any long shot we called strong:")
    print("\n".join(lines))
    if missing:
        print("\nNot found:", ", ".join(missing))
    strong = [r for r in rows if r["fit"] == "Strong" and r["plan"] in by_plan]
    top = sum(1 for r in strong if rank.get(by_plan[r["plan"]]["id"], 999) <= 25)
    print(f"\n{top} of {len(strong)} hand-picked strong jobs are in our top 25 Butler projects.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
