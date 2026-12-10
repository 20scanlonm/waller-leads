"""The weekly news sweep: local news and church, school and nonprofit websites, county by county.

    python -m wl.websweep              # sweep every county (Mondays in the daily run)
    python -m wl.websweep --county Butler
    python -m wl.websweep --dry-run    # show the searches and the cost cap, spend nothing

Planning boards only see a project once drawings exist. Before that, a parish announces a capital campaign, a
nonprofit buys a building, a school board hires an architect, and the local paper writes it up. For each county,
Claude searches the web for building projects announced or planned recently and records each one the same way the
reader records a meeting item, with the article as its document. A project is kept only if its page is one Claude
actually saw in this run. Pages already used in an earlier sweep are skipped.

Writes data/mentions/web-sweep.jsonl and state/websweep.json. Spending is capped per run (WL_MAX_USD_SWEEP,
default $1.50). Needs ANTHROPIC_API_KEY.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path

import requests

from .reader import BUILDING_USES, STAGES, WORK_TYPES
from .research import API_URL, collect_seen, norm_url, usage_usd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
STATE = ROOT / "state"
MODEL = os.environ.get("WL_RESEARCH_MODEL", "claude-haiku-5-5")
EST_PER_COUNTY = 0.12

COUNTIES = {
    "Washington": ("PA", "Washington, Canonsburg, Peters Township, Cecil, North Strabane, McMurray"),
    "Allegheny": ("PA", "Pittsburgh and its suburbs"),
    "Butler": ("PA", "Butler, Cranberry Township, Zelienople, Mars, Slippery Rock"),
    "Beaver": ("PA", "Beaver, Aliquippa, Monaca, Center Township, Chippewa"),
    "Lawrence": ("PA", "New Castle, Neshannock, Ellwood City, New Wilmington"),
    "Greene": ("PA", "Waynesburg, Carmichaels"),
    "Ohio": ("WV", "Wheeling, Triadelphia"),
    "Monongalia": ("WV", "Morgantown, Star City, Cheat Lake"),
}

TOOL = {
    "name": "record_projects",
    "description": "Record each building project found, one entry per project.",
    "input_schema": {
        "type": "object",
        "properties": {
            "projects": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "municipality": {"type": ["string", "null"]},
                        "address": {"type": ["string", "null"]},
                        "owner": {"type": ["string", "null"], "description": "Who will own it or is paying for it"},
                        "architect": {"type": ["string", "null"]},
                        "engineer": {"type": ["string", "null"]},
                        "contractor": {"type": ["string", "null"], "description": "Only if a builder is already chosen"},
                        "work_type": {"type": "string", "enum": WORK_TYPES},
                        "building_use": {"type": "string", "enum": BUILDING_USES},
                        "stage": {"type": "string", "enum": STAGES},
                        "size_text": {"type": ["string", "null"]},
                        "building_sqft": {"type": ["number", "null"]},
                        "est_value_usd": {"type": ["number", "null"], "description": "Only if the page states it"},
                        "action": {"type": "string", "description": "What the page says is happening now, in a few words"},
                        "gc_relevant": {"type": "boolean", "description": "A building a general contractor would build"},
                        "evidence_quote": {"type": "string", "description": "A short quote from the page"},
                        "page_url": {"type": "string", "description": "The exact URL of the page this came from"},
                        "page_date": {"type": ["string", "null"], "description": "The page's date, YYYY-MM-DD, if shown"},
                        "next_date": {"type": ["string", "null"]},
                    },
                    "required": ["name", "work_type", "building_use", "stage", "action", "gc_relevant",
                                 "evidence_quote", "page_url"],
                },
            }
        },
        "required": ["projects"],
    },
}

SYSTEM = """You look for construction projects for Waller Corporation, a general contractor in Washington, PA. \
Waller wants to hear about a building project before it goes out to bid: churches, schools, colleges, nonprofits, \
medical offices, senior living, offices, retail, restaurants, dealerships, community and recreation buildings, \
warehouses. Not single-family houses, roads, bridges, water or sewer lines.

Search local news and the websites of churches, schools and nonprofits for projects in the county given that were \
announced, approved, funded or planned in the last few months and are not yet under construction: capital \
campaigns for a new building or an addition, land bought for a new building, an architect hired, a feasibility \
study, a grant or bond for a building, a plan presented to a board.

Rules: use web search (at most 5 searches) and open at most 3 pages. Record only projects in that county, only \
from pages you saw in this search, with each page's exact URL. Skip projects already under construction or \
finished. If you find nothing worth recording, record an empty list. Call record_projects once."""


def sweep_county(api_key: str, county: str, state: str, towns: str, post=requests.post) -> tuple[list[dict], float]:
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    tools = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 5,
              "user_location": {"type": "approximate", "region": "Pennsylvania" if state == "PA" else "West Virginia",
                                "country": "US"}},
             {"type": "web_fetch_20250910", "name": "web_fetch", "max_uses": 3, "max_content_tokens": 4000},
             TOOL]
    messages = [{"role": "user", "content": f"County: {county} County, {state} (towns include {towns}).\n"
                                            f"Today: {date.today().isoformat()}."}]
    seen: set[str] = set()
    cost = 0.0
    forced = False
    for _ in range(6):
        body = {"model": MODEL, "max_tokens": 6000, "system": SYSTEM, "tools": tools, "messages": messages}
        if forced:
            body["tool_choice"] = {"type": "tool", "name": "record_projects"}
        for attempt in range(4):
            resp = post(API_URL, headers=headers, json=body, timeout=300)
            if resp.status_code in (429, 500, 502, 503, 529):
                time.sleep(10 * (attempt + 1))
                continue
            break
        resp.raise_for_status()
        data = resp.json()
        cost += usage_usd(data.get("usage") or {})
        content = data.get("content") or []
        collect_seen(content, seen)
        for b in content:
            if b.get("type") == "tool_use" and b.get("name") == "record_projects":
                raw = (b.get("input") or {}).get("projects") or []
                if isinstance(raw, str):
                    try:
                        raw = json.loads(raw)
                    except ValueError:
                        raw = []
                kept = [p for p in raw if isinstance(p, dict) and norm_url(p.get("page_url")) in seen]
                return kept, cost
        messages.append({"role": "assistant", "content": content})
        if data.get("stop_reason") == "pause_turn":
            continue
        messages.append({"role": "user", "content": "Call record_projects now (an empty list is fine)."})
        forced = True
    raise RuntimeError("the sweep didn't finish")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--county", default=None)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)
    counties = {k: v for k, v in COUNTIES.items() if not args.county or k.lower() == args.county.lower()}
    budget = float(os.environ.get("WL_MAX_USD_SWEEP", "1.50"))
    print(f"Sweeping {len(counties)} counties; about ${len(counties) * EST_PER_COUNTY:.2f}; this run stops at ${budget:.2f}.")
    if args.dry_run:
        return 0
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        print("ANTHROPIC_API_KEY isn't set; skipping the sweep.")
        return 0
    state_path = STATE / "websweep.json"
    used: dict = json.loads(state_path.read_text()) if state_path.exists() else {}
    out = DATA / "mentions" / "web-sweep.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    spent, added = 0.0, 0
    today = date.today().isoformat()
    for county, (state, towns) in counties.items():
        if spent + EST_PER_COUNTY > budget:
            print(f"Stopping: the next county could pass the ${budget:.2f} cap.")
            break
        try:
            found, cost = sweep_county(api_key, county, state, towns)
        except Exception as e:
            print(f"  ! {county}: {e}")
            continue
        spent += cost
        n = 0
        with out.open("a") as fh:
            for p in found:
                url = norm_url(p.get("page_url"))
                key = f"{url}|{p.get('name', '').lower()}"
                if key in used:
                    continue
                used[key] = today
                when = p.get("page_date") if isinstance(p.get("page_date"), str) and len(p["page_date"]) >= 7 else today
                doc_id = "web-" + hashlib.sha1(str(url).encode()).hexdigest()[:12]
                fh.write(json.dumps({
                    "doc_id": doc_id, "source_id": "web-sweep", "source_name": "Local news and websites",
                    "county": county, "state": state, "doc_url": p.get("page_url"), "doc_title": p.get("name"),
                    "doc_type": "news", "meeting_date": when[:10], "model": MODEL,
                    **{k: p.get(k) for k in ("name", "municipality", "address", "owner", "architect", "engineer",
                                             "contractor", "work_type", "building_use", "stage", "size_text",
                                             "building_sqft", "est_value_usd", "action", "gc_relevant",
                                             "evidence_quote", "next_date")},
                    "applicant": None, "parcel_ids": [], "acres": None, "notes": None,
                }) + "\n")
                n += 1
        added += n
        print(f"  {county}: {n} new projects from the web, ${cost:.3f}")
    state_path.write_text(json.dumps(used, indent=1, sort_keys=True))
    from .spend import log
    log("news sweep", spent, f"{added} projects from {len(counties)} counties")
    print(f"News sweep: {added} new projects, spent ${spent:.2f}.")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            f.write(f"\n### News sweep\n{added} new projects from local news and websites, spent ${spent:.2f}.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
