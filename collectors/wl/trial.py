"""Try sources out before adding them to the daily run.

    python -m wl.trial ID [ID ...]           # sources written into sources.yaml on this branch
    python -m wl.trial --list ID [ID ...]    # only show what each page lists; download and read nothing

It runs the same steps as the daily job for just these sources (find the documents, download them, read them with
AI, merge and rank), then says what they would add: how many documents, how many projects, how many good leads, and
which ones. The "Probe a new source" job runs it on a branch, where nothing is saved back to the repo. The results
land in trial_out/ and are attached to the run.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from collections import Counter
from pathlib import Path

import yaml

from . import match, reader, run

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
STATE = ROOT / "state"
OUT = ROOT / "trial_out"
GOOD = ("Strong", "Maybe")


def split(projects: list[dict], trial_names: set[str]) -> tuple[list[dict], list[dict]]:
    """The projects the trial sources touch: (ones nobody had before, ones an existing source already had)."""
    new, known = [], []
    for p in projects:
        names = set(p.get("sources") or [])
        if names & trial_names:
            (new if names <= trial_names else known).append(p)
    return new, known


def tally(projects: list[dict], names: set[str], trial_names: set[str] | None = None) -> dict:
    """Counts for the sources in `names` (one source, or all of them). A project counts as new when no source outside
    the trial had it, so a job two trial sources both list is new for each of them."""
    new, known = split([p for p in projects if set(p.get("sources") or []) & names], trial_names or names)
    fits = Counter(p.get("fit") for p in new)
    return {"new": len(new), "good": sum(fits[f] for f in GOOD), "strong": fits["Strong"], "maybe": fits["Maybe"],
            "already_known": len(known), "already_known_good": sum(1 for p in known if p.get("fit") in GOOD)}


def lead_line(p: dict) -> str:
    what = ", ".join(x.replace("_", " ") for x in (p.get("work_type"), p.get("building_use")) if x and x not in ("other", "unknown"))
    where = ", ".join(x for x in (p.get("municipality"), f"{p.get('county')} County" if p.get("county") else None) if x)
    return f"- **{p.get('name')}** ({where}). {what or 'kind not stated'}. Last seen {p.get('last_seen')}. " \
           f"{p.get('fit')}, {p.get('score')} points."


def jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []


def spent() -> float:
    return sum(float(r.get("usd") or 0) for r in jsonl(DATA / "spend.jsonl"))


def source_facts(src: dict) -> dict:
    """What happened to one source's documents on this run."""
    items = jsonl(DATA / "items" / f"{src['id']}.jsonl")
    health = (json.loads((STATE / "health.json").read_text()) if (STATE / "health.json").exists() else {}).get(src["id"], {})
    read = json.loads((STATE / "read.json").read_text()) if (STATE / "read.json").exists() else {}
    dates = sorted(d for d in (it.get("meeting_date") for it in items) if d)
    return {
        "id": src["id"], "name": src["name"], "county": src.get("county"), "town": src.get("town"),
        "error": health.get("error"), "listed": health.get("found", 0), "saved": len(items),
        "with_text": sum(1 for it in items if it.get("text_file")),
        "scans_unread": sum(1 for it in items if (it.get("doc") or {}).get("needs_ocr")),
        "failed": sum(1 for it in items if (it.get("doc") or {}).get("error")),
        "read_by_ai": sum(1 for it in items if it.get("id") in read),
        "mentions": len(jsonl(DATA / "mentions" / f"{src['id']}.jsonl")),
        "boards": dict(Counter(it.get("board") or "" for it in items).most_common(8)),
        "first_date": dates[0] if dates else None, "last_date": dates[-1] if dates else None,
        "newest": [{"date": it.get("meeting_date"), "title": it.get("title"), "url": it.get("url")}
                   for it in sorted(items, key=lambda it: it.get("meeting_date") or "", reverse=True)[:5]],
    }


def report(sources: list[dict], projects: list[dict], cost: float, listed_only: bool) -> tuple[str, dict]:
    names = {s["name"] for s in sources}
    facts = [source_facts(s) for s in sources]
    lines = ["## What these sources would add", ""]
    if listed_only:
        lines += ["Listing only: nothing was downloaded or read.", "", "| Source | Listed | Dates | Boards |", "|---|---|---|---|"]
        for f in facts:
            boards = ", ".join(f"{b or 'no board'} ({n})" for b, n in f["boards"].items())
            lines.append(f"| {f['name']} | {f['error'] or f['listed']} | {f['first_date']} to {f['last_date']} | {boards} |")
        for f in facts:
            lines += ["", f"### {f['name']}: newest"] + [f"- {n['date']}: {n['title']} ({n['url']})" for n in f["newest"]]
        return "\n".join(lines) + "\n", {"sources": facts}
    lines += ["| Source | Documents | Read | Projects found | New projects | New good leads | Already had |", "|---|---|---|---|---|---|---|"]
    per_source = {}
    for f in facts:
        t = tally(projects, {f["name"]}, names)
        per_source[f["id"]] = t
        docs = f["error"] or f"{f['saved']} ({f['scans_unread']} unread scans, {f['failed']} failed)"
        lines.append(f"| {f['name']} | {docs} | {f['read_by_ai']} | {f['mentions']} | {t['new']} | "
                     f"{t['good']} ({t['strong']} strong) | {t['already_known']} |")
    total = tally(projects, names)
    lines += ["", f"All together: **{total['new']} new projects, {total['good']} of them good leads** "
              f"({total['strong']} strong, {total['maybe']} maybe). {total['already_known']} more were already in the "
              f"app from another source. AI reading cost ${cost:.2f}.", ""]
    new, known = split(projects, names)
    good = sorted((p for p in new if p.get("fit") in GOOD), key=lambda p: -(p.get("score") or 0))
    lines += ["### The new good leads", ""] + ([lead_line(p) for p in good] or ["None."])
    return "\n".join(lines) + "\n", {"sources": facts, "per_source": per_source, "total": total, "cost_usd": round(cost, 4),
                                    "new": new, "already_known": known}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("ids", nargs="+")
    ap.add_argument("--list", action="store_true", help="only list the documents; download and read nothing")
    args = ap.parse_args(argv)

    all_sources = yaml.safe_load(run.SOURCES.read_text())["sources"]
    sources = [s for s in all_sources if s["id"] in args.ids]
    missing = sorted(set(args.ids) - {s["id"] for s in sources})
    if missing:
        print(f"Not in sources.yaml: {', '.join(missing)}")
        return 1

    before = spent()
    for s in sources:
        run.main(["--only", s["id"]] + (["--list-only"] if args.list else []))
    if not args.list:
        reader.main([arg for s in sources for arg in ("--only", s["id"])])
        match.main()
    projects = json.loads((DATA / "projects.json").read_text()) if (DATA / "projects.json").exists() else []
    text, data = report(sources, projects, spent() - before, args.list)

    OUT.mkdir(exist_ok=True)
    (OUT / "summary.md").write_text(text)
    (OUT / "summary.json").write_text(json.dumps(data, indent=1) + "\n")
    for s in sources:
        for kind in ("items", "mentions"):
            src = DATA / kind / f"{s['id']}.jsonl"
            if src.exists():
                (OUT / kind).mkdir(exist_ok=True)
                shutil.copy(src, OUT / kind / src.name)
    print(text)
    # The same results as data, in the job's own log, in short lines that can be glued back together.
    data["items"] = {s["id"]: [{k: it.get(k) for k in ("meeting_date", "doc_type", "board", "title", "url")}
                               | {"doc": {k: v for k, v in (it.get("doc") or {}).items() if k in ("kind", "pages", "needs_ocr", "error", "ocr")},
                                  "has_text": bool(it.get("text_file"))}
                               for it in jsonl(DATA / "items" / f"{s['id']}.jsonl")] for s in sources}
    blob = json.dumps(data, separators=(",", ":"))
    for at in range(0, len(blob), 1500):
        print("TRIAL-DATA " + blob[at: at + 1500])
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
