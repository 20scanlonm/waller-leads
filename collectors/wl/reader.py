"""The AI reader: turns each saved document into project mentions.

    python -m wl.reader              # read every saved document not read yet
    python -m wl.reader --limit 20   # read at most 20 documents
    python -m wl.reader --dry-run    # show what would be read and what it would cost, spend nothing
    python -m wl.reader --only cecil-twp   # read one source's documents (used when trying a source out)

Each development item in an agenda, set of minutes, packet or notice becomes one "mention":
what the project is, where, who is behind it, its size, what happened at this meeting, the
next date, and a short quote from the document as proof. Mentions of the same job from
different documents are merged later by the matcher.

Writes data/mentions/<source>.jsonl and state/read.json. Spending is capped per run
(WL_MAX_USD_PER_RUN, default $2) and every run reports what it spent.
Needs ANTHROPIC_API_KEY in the environment (a GitHub secret in the daily run).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
STATE = ROOT / "state"

MODEL = os.environ.get("WL_READER_MODEL", "claude-haiku-5-5")
# Dollars per million tokens for prompts up to 100,000 tokens (Anthropic's price list, Dec 2026).
# Each request is kept under that size, so the higher long-prompt rate never applies.
PRICE_IN, PRICE_OUT = 0.10, 0.50
MAX_CHARS_PER_REQUEST = 200_000   # about 55,000 tokens, well under the 100,000-token price step
MAX_OUTPUT_TOKENS = 16_000
SHEET_CHARS_PER_REQUEST = 12_000   # a spreadsheet is a project on every row, so read it a few dozen rows at a time
API_URL = "https://api.anthropic.com/v1/messages"

BUILDING_USES = ["church", "school", "college", "nonprofit", "medical", "senior_living", "office", "retail",
                 "restaurant", "bank", "auto_dealer", "hotel", "industrial", "warehouse", "data_center",
                 "government", "public_safety", "recreation", "mixed_use", "multifamily", "single_family",
                 "utility", "other", "unknown"]
WORK_TYPES = ["new_building", "addition", "renovation", "change_of_use", "site_work",
              "commercial_subdivision", "residential_subdivision", "rezoning", "ordinance_or_policy", "other"]
STAGES = ["concept", "sketch", "preliminary", "final", "conditional_use", "special_exception", "variance",
          "rezoning", "permit", "under_construction", "stalled_or_bond_issue", "other"]

TOOL = {
    "name": "record_projects",
    "description": "Record every development or construction item found in the document.",
    "input_schema": {
        "type": "object",
        "properties": {
            "projects": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "description": "Project name as the document gives it"},
                        "address": {"type": ["string", "null"]},
                        "municipality": {"type": ["string", "null"], "description": "Township, borough or city"},
                        "county": {"type": ["string", "null"], "description": "County, if the document says which (statewide documents cover many counties)"},
                        "parcel_ids": {"type": "array", "items": {"type": "string"},
                                       "description": "Tax parcel numbers exactly as written"},
                        "applicant": {"type": ["string", "null"]},
                        "owner": {"type": ["string", "null"]},
                        "engineer": {"type": ["string", "null"], "description": "Civil engineer or surveyor firm"},
                        "architect": {"type": ["string", "null"]},
                        "contractor": {"type": ["string", "null"]},
                        "work_type": {"type": "string", "enum": WORK_TYPES},
                        "building_use": {"type": "string", "enum": BUILDING_USES},
                        "size_text": {"type": ["string", "null"],
                                      "description": "Size in the document's words: square feet, acres, units, stories"},
                        "building_sqft": {"type": ["number", "null"]},
                        "acres": {"type": ["number", "null"]},
                        "est_value_usd": {"type": ["number", "null"], "description": "Only if the document states it"},
                        "stage": {"type": "string", "enum": STAGES},
                        "action": {"type": "string",
                                   "description": "What happened at this meeting, e.g. 'submitted', 'tabled', 'approved with conditions', 'hearing scheduled'"},
                        "next_date": {"type": ["string", "null"], "description": "Next hearing or meeting date, YYYY-MM-DD"},
                        "gc_relevant": {"type": "boolean",
                                        "description": "True if a commercial general contractor could build something here: any new building, addition, renovation or site work other than single-family house lots"},
                        "evidence_quote": {"type": "string",
                                           "description": "Up to 300 characters copied exactly from the document about this item"},
                        "notes": {"type": ["string", "null"]},
                    },
                    "required": ["name", "work_type", "building_use", "stage", "action", "gc_relevant", "evidence_quote"],
                },
            }
        },
        "required": ["projects"],
    },
}

SYSTEM = """You read public meeting documents from towns and counties in western Pennsylvania, West Virginia and eastern Ohio for a commercial general contractor.

Find every item about a specific development or construction project: land development plans, subdivisions, site plans, conditional uses, special exceptions, variances, rezonings tied to a site, building permits, grants or bonds for a building, and stalled projects or bond and letter-of-credit problems. Skip routine business (minutes approval, bills, staff reports with no project).

Rules:
- One entry per project per document. If the same project appears twice, merge into one entry.
- Copy names, addresses, parcel numbers and company names exactly as written. Never guess a value; use null.
- Mark gc_relevant false only for single-family house lots, pure policy items with no site, and road or utility work with no building.
- evidence_quote must be copied word for word from the document.
- If the document has no project items, return an empty list."""


def load_json(path: Path, default):
    return json.loads(path.read_text()) if path.exists() else default


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def chunks(text: str, size: int = MAX_CHARS_PER_REQUEST) -> list[str]:
    if len(text) <= size:
        return [text]
    parts, start = [], 0
    while start < len(text):
        end = min(len(text), start + size)
        cut = text.rfind("\n\n", start + size // 2, end) if end < len(text) else end
        if cut <= start and end < len(text):
            cut = text.rfind("\n", start + size // 2, end)  # one row per line (a spreadsheet): cut between rows
        end = cut if cut > start else end
        parts.append(text[start:end])
        start = end
    return parts


def estimate_cost(chars: int) -> float:
    tokens_in = chars / 3.6 + 1500  # rough letters-per-token, plus the instructions
    tokens_out = min(MAX_OUTPUT_TOKENS, 600 + chars / 12)  # tuned to the first full run: $0.17 estimated, $0.37 spent
    return (tokens_in * PRICE_IN + tokens_out * PRICE_OUT) / 1_000_000


def normalize(projects) -> list[dict]:
    """The model sometimes hands back the list, or one project, as JSON text. Turn it all into records."""
    if isinstance(projects, str):
        try:
            projects = json.loads(projects)
        except json.JSONDecodeError:
            return []
    if isinstance(projects, dict):
        projects = projects.get("projects", [projects])
    out = []
    for p in projects if isinstance(projects, list) else []:
        if isinstance(p, str):
            try:
                p = json.loads(p)
            except json.JSONDecodeError:
                continue
        if isinstance(p, dict) and p.get("name"):
            out.append(p)
    return out


def call_claude(api_key: str, header: str, text: str, post=requests.post) -> tuple[list[dict], float]:
    body = {
        "model": MODEL,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "system": SYSTEM,
        "tools": [TOOL],
        "tool_choice": {"type": "tool", "name": "record_projects"},
        "messages": [{"role": "user", "content": f"{header}\n\n<document>\n{text}\n</document>"}],
    }
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    for attempt in range(4):
        resp = post(API_URL, headers=headers, json=body, timeout=300)
        if resp.status_code in (429, 500, 502, 503, 529):
            time.sleep(10 * (attempt + 1))
            continue
        resp.raise_for_status()
        data = resp.json()
        usage = data.get("usage", {})
        cost = (usage.get("input_tokens", 0) * PRICE_IN + usage.get("output_tokens", 0) * PRICE_OUT) / 1_000_000
        if data.get("stop_reason") == "max_tokens":
            print("Warning: the answer ran out of room, so projects at the end of this part may be missing.")
        for block in data.get("content", []):
            if block.get("type") == "tool_use" and block.get("name") == "record_projects":
                return normalize(block.get("input", {}).get("projects", [])), cost
        return [], cost
    raise RuntimeError(f"Claude API kept failing ({resp.status_code})")


def pending_docs(read: dict) -> list[dict]:
    docs = []
    for path in sorted((DATA / "items").glob("*.jsonl")):
        for line in path.read_text().splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            if rec.get("text_file") and rec["id"] not in read:
                docs.append(rec)
    docs.sort(key=lambda r: r.get("meeting_date") or "", reverse=True)
    return docs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only", action="append", default=[], help="read only this source's documents (can be repeated)")
    args = ap.parse_args(argv)

    budget = float(os.environ.get("WL_MAX_USD_PER_RUN", "2.00"))
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    read: dict = load_json(STATE / "read.json", {})
    docs = pending_docs(read)
    if args.only:
        docs = [d for d in docs if d.get("source_id") in args.only]
    if args.limit:
        docs = docs[: args.limit]
    texts = {d["id"]: (ROOT / d["text_file"]).read_text() for d in docs}
    estimate = sum(estimate_cost(len(t)) for t in texts.values())
    print(f"{len(docs)} documents to read, estimated cost ${estimate:.2f} (cap ${budget:.2f} a run)")
    if args.dry_run:
        return 0
    if not api_key:
        print("ANTHROPIC_API_KEY is not set, so nothing was read.")
        return 0

    spent, n_docs, n_mentions, skipped = 0.0, 0, 0, 0
    for doc in docs:
        text = texts[doc["id"]]
        if spent + estimate_cost(len(text)) > budget:
            skipped += 1
            continue
        where = "statewide" if doc.get("county") == "Statewide" else f"{doc.get('county')} County"
        header = (f"Source: {doc.get('source_name')} ({where}, {doc.get('state')})\n"
                  f"Document: {doc.get('title')} | type: {doc.get('doc_type')} | meeting date: {doc.get('meeting_date')}")
        mentions: list[dict] = []
        try:
            size = SHEET_CHARS_PER_REQUEST if (doc.get("doc") or {}).get("kind") == "spreadsheet" else MAX_CHARS_PER_REQUEST
            for part in chunks(text, size):
                found, cost = call_claude(api_key, header, part)
                spent += cost
                mentions.extend(found)
        except Exception as err:
            print(f"Could not read {doc['url']}: {err}")
            continue
        out = DATA / "mentions" / f"{doc['source_id']}.jsonl"
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open("a") as fh:
            for m in mentions:
                # A statewide document (the WV School Building Authority) names each project's county itself.
                said = (m.pop("county", None) or "").replace(" County", "").strip() or None
                county = said if doc.get("county") == "Statewide" else doc.get("county")
                fh.write(json.dumps({
                    "doc_id": doc["id"], "source_id": doc["source_id"], "source_name": doc.get("source_name"),
                    "county": county, "state": doc.get("state"), "doc_url": doc["url"],
                    "doc_title": doc.get("title"), "doc_type": doc.get("doc_type"),
                    # Pages with no meeting date (like Peters' Plans Under Review) use the day we found them.
                    "meeting_date": doc.get("meeting_date") or (doc.get("found_at") or "")[:10] or None,
                    "model": MODEL, **m}) + "\n")
        read[doc["id"]] = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "mentions": len(mentions)}
        n_docs += 1
        n_mentions += len(mentions)
        if n_docs % 10 == 0:
            save_json(STATE / "read.json", read)  # keep progress if the run stops partway

    save_json(STATE / "read.json", read)
    from .spend import log
    log("reader", spent, f"{n_docs} documents read")
    report = (f"\n## AI reader\n\nRead {n_docs} documents and found {n_mentions} project mentions. "
              f"Spent ${spent:.2f} (cap ${budget:.2f} a run)."
              + (f" {skipped} documents wait for the next run because of the cap." if skipped else "") + "\n")
    print(report)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
