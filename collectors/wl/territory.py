"""Waller's range: collectors/territory.yaml.

One list says which counties are in range, which ones become leads, and which ones the weekly news sweep
searches. The matcher and the news sweep read it here; the app's map reads the same file when it's built.
"""

from __future__ import annotations

from pathlib import Path

import yaml

PATH = Path(__file__).resolve().parents[1] / "territory.yaml"


def load(path: Path = PATH) -> dict:
    return yaml.safe_load(path.read_text())


def lead_counties(path: Path = PATH) -> set[str]:
    """Names of the counties whose projects become leads."""
    return {c["name"] for c in load(path)["counties"] if c.get("leads")}


def news_counties(path: Path = PATH) -> dict[str, tuple[str, str]]:
    """County name -> (state, the towns to name in the search), in the order the sweep should run."""
    return {c["name"]: (c["state"], c["news"]) for c in load(path)["counties"] if c.get("news")}


def problems(path: Path = PATH) -> list[str]:
    """What's wrong with the file, in plain words. Empty when it's fine."""
    out = []
    counties = load(path).get("counties") or []
    seen = set()
    for c in counties:
        if not c.get("name") or not c.get("state"):
            out.append(f"A county is missing its name or state: {c}")
            continue
        key = (c["name"], c["state"])
        if key in seen:
            out.append(f"{c['name']} County, {c['state']} is listed twice.")
        seen.add(key)
        if c.get("news") and not c.get("leads"):
            out.append(f"{c['name']} County, {c['state']} has a news: line but not leads: true, "
                       "so what the news sweep finds there would be thrown away.")
    # Leads are matched to counties by name alone (wl/match.py), so two watched counties can't share a name yet.
    names = [c["name"] for c in counties if c.get("leads") and c.get("name")]
    for name in sorted({n for n in names if names.count(n) > 1}):
        out.append(f"Two counties named {name} have leads: true. The matcher tells counties apart by name alone, "
                   "so it would mix them up. Change wl/match.py to use the state before turning both on.")
    return out
