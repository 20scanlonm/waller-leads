"""Names from posted plan drawings: the cover sheet of a land development plan lists the owner or developer, the
civil engineer and often the architect, with addresses and phone numbers. Peters Township posts every plan under
review; other towns that post plans can be added the same way (any saved page with links to plans or narratives).

    python -m wl.plansets              # read plan sets not read yet
    python -m wl.plansets --dry-run    # list them, spend nothing

Only the first two pages of each plan set are read (the cover and the first sheet), plus project narratives in
full, since those are short. Claude pulls out the parties and the project name; the project name ties the plan to a
lead in the same town. Writes data/plansets.json, keyed by the plan's URL. Costs well under a cent a plan.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import requests
from pypdf import PdfReader

from .fetch import Blocked, Fetcher
from .match import name_tokens, norm_muni

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
OUT = DATA / "plansets.json"
MODEL = os.environ.get("WL_READER_MODEL", "claude-haiku-5-5")
API_URL = "https://api.anthropic.com/v1/messages"
PRICE_IN, PRICE_OUT = 0.10, 0.50
MAX_BYTES = 80_000_000           # plan sets run 5 to 60 MB; skip anything bigger
PLAN_LINK = re.compile(r"\b(plan|plans|drawings?|narrative|civil set|site plan)\b", re.I)
SKIP_LINK = re.compile(r"\b(agenda|minutes|map of|zoning map|comprehensive plan|ordinance|fee schedule)\b", re.I)

LINK_WORDS = {"pdf", "dated", "sealed", "optimized", "set", "sheet", "sheets", "drawings", "architectural", "civil",
              "narrative", "scope", "work", "final", "red", "rev"}
ROLES = ["owner", "applicant", "developer", "civil_engineer", "architect", "surveyor", "landscape_architect",
         "traffic_engineer", "builder", "other"]
TOOL = {
    "name": "record_parties",
    "description": "Record the project and every company or person named on this plan sheet or narrative.",
    "input_schema": {
        "type": "object",
        "properties": {
            "project_name": {"type": "string"},
            "municipality": {"type": ["string", "null"]},
            "address": {"type": ["string", "null"]},
            "parcel_ids": {"type": "array", "items": {"type": "string"}},
            "building": {"type": ["string", "null"], "description": "What is being built, size, use, in a few words."},
            "parties": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "role": {"type": "string", "enum": ROLES},
                        "company": {"type": ["string", "null"]},
                        "person": {"type": ["string", "null"]},
                        "address": {"type": ["string", "null"]},
                        "phone": {"type": ["string", "null"]},
                        "email": {"type": ["string", "null"]},
                    },
                    "required": ["role"],
                },
            },
        },
        "required": ["project_name", "parties"],
    },
}
SYSTEM = ("You read the cover sheet or narrative of a land development plan posted by a township. Record the project "
          "name and every owner, applicant, developer, engineer, architect, surveyor and builder named, with the "
          "address, phone and email exactly as printed. Record only what the text says. Skip the township's own staff, "
          "reviewers and boilerplate (PA One Call, utility companies).")


def first_pages_text(content: bytes, pages: int = 2) -> str:
    try:
        reader = PdfReader(io.BytesIO(content))
        text = "\n".join((reader.pages[i].extract_text() or "") for i in range(min(pages, len(reader.pages))))
    except Exception:
        text = ""
    if sum(c.isalpha() for c in text) >= 200:
        return text
    # A scanned or outlined cover sheet: OCR the first page only.
    with tempfile.TemporaryDirectory() as d:
        pdf = Path(d) / "in.pdf"
        pdf.write_bytes(content)
        try:
            subprocess.run(["pdftoppm", "-r", "200", "-f", "1", "-l", "1", "-png", str(pdf), str(Path(d) / "p")],
                           check=True, capture_output=True, timeout=120)
            img = next(Path(d).glob("p*.png"))
            out = subprocess.run(["tesseract", str(img), "-", "--psm", "11"], check=True, capture_output=True,
                                 timeout=180, text=True)
            return out.stdout
        except Exception:
            return text


def plan_links() -> list[dict]:
    """Links to plan sets and narratives on every saved page, with the town the page belongs to."""
    out, seen = [], set()
    for path in sorted((DATA / "items").glob("*.jsonl")):
        for line in path.read_text().splitlines():
            if not line.strip():
                continue
            it = json.loads(line)
            for link in (it.get("extra") or {}).get("links") or []:
                text, url = link.get("text") or "", link.get("url") or ""
                if url in seen or not PLAN_LINK.search(text) or SKIP_LINK.search(text):
                    continue
                if "DocumentCenter/View" not in url and not url.lower().endswith(".pdf"):
                    continue
                seen.add(url)
                out.append({"url": url, "text": text, "source_id": it["source_id"], "county": it.get("county"),
                            "page_url": it.get("url")})
    return out


def read_parties(api_key: str, text: str, link_text: str, post=requests.post) -> tuple[dict, float]:
    body = {"model": MODEL, "max_tokens": 2000, "system": SYSTEM, "tools": [TOOL],
            "tool_choice": {"type": "tool", "name": "record_parties"},
            "messages": [{"role": "user", "content": f"Link text: {link_text}\n\n<document>\n{text[:60000]}\n</document>"}]}
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    for attempt in range(4):
        resp = post(API_URL, headers=headers, json=body, timeout=180)
        if resp.status_code in (429, 500, 502, 503, 529):
            time.sleep(10 * (attempt + 1))
            continue
        resp.raise_for_status()
        data = resp.json()
        u = data.get("usage") or {}
        cost = (u.get("input_tokens", 0) * PRICE_IN + u.get("output_tokens", 0) * PRICE_OUT) / 1e6
        for b in data.get("content") or []:
            if b.get("type") == "tool_use":
                return b.get("input") or {}, cost
        return {}, cost
    raise RuntimeError("Claude API kept failing")


def tie_to_project(found: dict, link: dict, projects: list[dict]) -> str | None:
    """The lead in the same town whose name shares the most words with the plan's project name (two at least)."""
    want = name_tokens(f"{found.get('project_name') or ''} {link['text']}") - LINK_WORDS
    # The town whose website posted the plan wins; the sheet's own town is often a mailing town ("Canonsburg, PA").
    muni = norm_muni({"municipality": None, "source_id": link["source_id"]}) or \
        norm_muni({"municipality": (found.get("municipality") or "").split(",")[0], "source_id": ""})
    best, best_score = None, 0.0
    for p in projects:
        if p.get("county") != link.get("county"):
            continue
        if muni and norm_muni({"municipality": p.get("municipality"), "source_id": ""}) not in ("", muni):
            continue
        have = name_tokens(" ".join([p["name"], *(p.get("other_names") or [])])) - LINK_WORDS
        shared = want & have
        if not shared:
            continue
        # Two shared words, or one distinctive word ("porsche") that makes up most of one side's name.
        ratio = len(shared) / max(1, min(len(want), len(have)))
        if len(shared) >= 2 or (ratio >= 0.5 and max(len(w) for w in shared) >= 5):
            score = len(shared) + ratio
            if score > best_score:
                best, best_score = p["id"], score
    return best


def keep_parties(parties: list) -> list:
    """The people and companies worth contacting: no neighbors or lot owners (role 'other'), at most 12."""
    out = [x for x in parties or [] if isinstance(x, dict) and x.get("role") != "other" and (x.get("company") or x.get("person"))]
    return out[:12]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=40)
    ap.add_argument("--retie", action="store_true", help="re-match every plan already read to today's leads")
    args = ap.parse_args(argv)
    done: dict = json.loads(OUT.read_text()) if OUT.exists() else {}
    projects = json.loads((DATA / "projects.json").read_text())
    # Leads get new ids or new names as meetings merge, so plans already read are matched again every run.
    by_url = {l["url"]: l for l in plan_links()}
    for url, v in done.items():
        if "parties" in v:
            link = by_url.get(url) or {"text": v.get("link_text", ""), "source_id": v.get("source_id", ""), "county": v.get("county")}
            v["parties"] = keep_parties(v.get("parties"))
            v["project_id"] = tie_to_project(v, link, projects)
    if args.retie:
        OUT.write_text(json.dumps(done, indent=1, sort_keys=True))
        tied = sum(1 for v in done.values() if v.get("project_id"))
        print(f"{tied} of {sum(1 for v in done.values() if 'parties' in v)} plans tied to a lead.")
        return 0
    links = [l for l in plan_links() if l["url"] not in done][: args.limit]
    print(f"{len(links)} plan sets and narratives to read.")
    if args.dry_run:
        for l in links:
            print(" ", l["text"], l["url"])
        return 0
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        print("ANTHROPIC_API_KEY isn't set; skipping.")
        return 0
    fetcher, spent, n = Fetcher(), 0.0, 0
    for link in links:
        try:
            resp = fetcher.get(link["url"], stream=True)
            size = int(resp.headers.get("content-length") or 0)
            if size > MAX_BYTES:
                print(f"  skip (too big, {size // 1_000_000} MB): {link['text']}")
                done[link["url"]] = {"skipped": "too big", "at": datetime.now(timezone.utc).isoformat()}
                continue
            content = resp.content
        except Blocked as e:
            print(f"  blocked: {link['url']} ({e})")
            continue
        except Exception as e:
            print(f"  ! {link['text']}: {e}")
            continue
        text = first_pages_text(content, pages=6 if re.search(r"narrative", link["text"], re.I) else 2)
        if sum(c.isalpha() for c in text) < 80:
            done[link["url"]] = {"skipped": "no readable text", "at": datetime.now(timezone.utc).isoformat()}
            continue
        try:
            found, cost = read_parties(api_key, text, link["text"])
        except Exception as e:
            print(f"  ! {link['text']}: {e}")
            continue
        spent += cost
        n += 1
        pid = tie_to_project(found, link, projects)
        found["parties"] = keep_parties(found.get("parties"))
        done[link["url"]] = {**found, "link_text": link["text"], "source_id": link["source_id"], "county": link["county"], "page_url": link["page_url"], "project_id": pid,
                             "at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "cost_usd": round(cost, 4)}
        print(f"  {link['text']}: {len(found.get('parties') or [])} parties, lead {pid or 'not matched'}")
        OUT.write_text(json.dumps(done, indent=1, sort_keys=True))
    OUT.write_text(json.dumps(done, indent=1, sort_keys=True))
    print(f"Read {n} plan sets and narratives for ${spent:.2f}.")
    from .spend import log
    log("plan drawings", spent, f"{n} plan sets read")
    return 0


if __name__ == "__main__":
    sys.exit(main())
