"""Who's behind each lead: a web research step for Strong and Maybe projects.

    python -m wl.research              # research leads that need it, within the spending cap
    python -m wl.research --limit 5    # at most 5 leads
    python -m wl.research --dry-run    # list what would be researched and the estimated cost, spend nothing

The meeting documents rarely name the owner, engineer or architect (Butler County's minutes give a plan number and
a one-line description). So for each Strong or Maybe lead, Claude searches the web for the owner and the person who
decides, the civil engineer, the architect, a builder if one is already picked, an official website and main phone,
and the address or parcel. Every name, phone, email and address must come with the page it was found on, and that
page must be one Claude actually saw in this run; anything else is dropped. Emails are never guessed.

A lead is researched once, then again only when it shows up at a new meeting or 45 days have passed.
Writes data/research.json. Spending is capped per run (WL_MAX_USD_RESEARCH, default $2) and every run reports it.
Needs ANTHROPIC_API_KEY in the environment (a GitHub secret in the daily run).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import requests

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
OUT = DATA / "research.json"

MODEL = os.environ.get("WL_RESEARCH_MODEL", "claude-haiku-5-5")
API_URL = "https://api.anthropic.com/v1/messages"
# Dollars per million tokens (Anthropic's price list, Dec 2026). Haiku 5.5 costs more once a prompt passes
# 100,000 tokens; web search is $10 per 1,000 searches; web fetch costs only the tokens it reads.
PRICE_SHORT = (0.10, 0.50)
PRICE_LONG = (0.50, 2.50)
LONG_PROMPT = 100_000
SEARCH_USD = 0.01
EST_PER_LEAD = 0.10          # first 5 leads averaged $0.09; the real cost is reported after each lead
MAX_SEARCHES = 5
MAX_FETCHES = 3
REFRESH_DAYS = 45
# Bumped when research starts asking for something new; older entries are researched again (best leads first,
# within the daily cap). 2: building size and construction cost.
VERSION = 2

ROLES = ["owner", "developer", "civil_engineer", "architect", "builder", "attorney", "other"]
OWNER_KINDS = ["church", "school", "college", "nonprofit", "government", "business", "person", "developer", "unknown"]

SAVE = {
    "name": "save_findings",
    "description": "Save what the research found. Every item needs the URL of a page you saw in this research.",
    "input_schema": {
        "type": "object",
        "properties": {
            "owner": {
                "type": ["object", "null"],
                "description": "Who will own the building or is paying for the project.",
                "properties": {
                    "name": {"type": "string"},
                    "kind": {"type": "string", "enum": OWNER_KINDS},
                    "website": {"type": ["string", "null"]},
                    "phone": {"type": ["string", "null"], "description": "Main phone, as printed on the page."},
                    "mailing_address": {"type": ["string", "null"]},
                    "source_url": {"type": "string"},
                },
                "required": ["name", "kind", "source_url"],
            },
            "people": {
                "type": "array",
                "description": "Named people who decide or run the project: pastor, superintendent, business manager, "
                               "owner of the business, developer, project manager at the engineer or architect.",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "title": {"type": ["string", "null"]},
                        "organization": {"type": ["string", "null"]},
                        "role": {"type": "string", "enum": ROLES},
                        "phone": {"type": ["string", "null"]},
                        "email": {"type": ["string", "null"], "description": "Only if printed on the page. Never guess."},
                        "source_url": {"type": "string"},
                    },
                    "required": ["name", "role", "source_url"],
                },
            },
            "firms": {
                "type": "array",
                "description": "Companies working on the project: civil engineer, architect, builder, developer.",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "role": {"type": "string", "enum": ROLES},
                        "website": {"type": ["string", "null"]},
                        "phone": {"type": ["string", "null"]},
                        "city": {"type": ["string", "null"]},
                        "source_url": {"type": "string"},
                    },
                    "required": ["name", "role", "source_url"],
                },
            },
            "address": {
                "type": ["object", "null"],
                "properties": {"street": {"type": "string"}, "parcel": {"type": ["string", "null"]},
                               "source_url": {"type": "string"}},
                "required": ["street", "source_url"],
            },
            "news": {
                "type": "array",
                "description": "Up to 3 news stories or official pages about this project (cost, timing, builder chosen).",
                "items": {"type": "object",
                          "properties": {"headline": {"type": "string"}, "what_it_says": {"type": "string"},
                                         "date": {"type": ["string", "null"]}, "url": {"type": "string"}},
                          "required": ["headline", "what_it_says", "url"]},
            },
            "size": {
                "type": ["object", "null"],
                "description": "How big the building is, only if a page states it.",
                "properties": {
                    "building_sqft": {"type": ["number", "null"], "description": "Square feet of the building or addition."},
                    "est_cost_usd": {"type": ["number", "null"],
                                     "description": "Construction cost or project budget in dollars, as the page states it."},
                    "source_url": {"type": "string"},
                },
                "required": ["source_url"],
            },
            "builder_already_chosen": {"type": ["boolean", "null"],
                                       "description": "True only if a page says a general contractor was picked."},
            "summary": {"type": "string",
                        "description": "Two plain sentences: who is behind this and what to do next to reach them."},
        },
        "required": ["people", "firms", "news", "summary"],
    },
}

SYSTEM = """You research construction projects for Waller Corporation, a general contractor in Washington, PA \
(design-build and construction management; churches, schools, nonprofits, offices, commercial buildings; western PA, \
northern WV, eastern OH). Waller wants to reach the people behind a project early, before it goes out to bid.

For the project given, find:
1. The owner: the organization or person who will own the building or is paying for it, plus its official website \
and main phone.
2. The person who decides: for a church, the pastor or business manager; for a school district, the superintendent \
or business manager; for a business, its owner; for a development, the developer's principal.
3. The civil engineer or surveyor who prepared the plans, and the architect, with each firm's website and phone. A \
project manager's name if a page gives it.
4. Whether a general contractor has already been chosen.
5. The street address and parcel if the documents didn't give them.
6. The building's size in square feet and its construction cost or budget, if a page states them.

Rules:
- Use web search (at most 5 searches) and open at most 3 pages. Good places: the owner's own website, the township \
or county meeting packets and staff reports, local news, the engineer's or architect's project pages.
- Report only what a page you saw in this research says, and give that page's exact URL as source_url. If you are \
not sure a page is about this same project, leave it out. An empty answer is better than a wrong one.
- Never guess or build an email address. Include an email only if it is printed on the page.
- Phone numbers exactly as printed.
- When you are done, call save_findings once."""


def load_json(path: Path, default):
    return json.loads(path.read_text()) if path.exists() else default


def norm_url(u: str | None) -> str | None:
    if not u or not isinstance(u, str):
        return None
    try:
        s = urlsplit(u.strip())
    except ValueError:
        return None
    if s.scheme not in ("http", "https") or not s.netloc:
        return None
    host = s.netloc.lower().removeprefix("www.")
    path = s.path.rstrip("/")
    return f"{host}{path}" + (f"?{s.query}" if s.query else "")


def usage_usd(u: dict) -> float:
    prompt = u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0)
    pin, pout = PRICE_LONG if prompt > LONG_PROMPT else PRICE_SHORT
    tokens = (u.get("input_tokens", 0) * pin + u.get("output_tokens", 0) * pout
              + u.get("cache_creation_input_tokens", 0) * pin * 1.25 + u.get("cache_read_input_tokens", 0) * pin * 0.1)
    searches = (u.get("server_tool_use") or {}).get("web_search_requests", 0)
    return tokens / 1_000_000 + searches * SEARCH_USD


def collect_seen(content: list[dict], seen: set[str]) -> None:
    for b in content:
        if b.get("type") == "web_search_tool_result" and isinstance(b.get("content"), list):
            for r in b["content"]:
                n = norm_url(r.get("url"))
                if n:
                    seen.add(n)
        if b.get("type") == "web_fetch_tool_result" and isinstance(b.get("content"), dict):
            c = b["content"]
            n = norm_url(c.get("url"))
            if n and c.get("type") == "web_fetch_result":
                seen.add(n)


PHONE = re.compile(r"^[\d\s().+\-x,ext]{7,30}$", re.I)
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$", re.I)


NOT_STATED = re.compile(r"^\s*(not (stated|found|given|listed)|unknown|n/?a)\b", re.I)


def clean(found: dict, seen: set[str], own_docs: set[str] | None = None) -> tuple[dict, int]:
    """Keep only items whose source page was seen in this research; tidy phones and emails. Returns (kept, dropped)."""
    dropped = 0

    def ok(url) -> bool:
        return norm_url(url) in seen

    def tidy(item: dict) -> dict:
        out = {k: v for k, v in item.items() if v not in (None, "", [])}
        if "phone" in out and not PHONE.match(str(out["phone"])):
            out.pop("phone")
        if "email" in out and not EMAIL.match(str(out["email"])):
            out.pop("email")
        return out

    owner = found.get("owner")
    if isinstance(owner, dict) and owner.get("name"):
        if ok(owner.get("source_url")):
            owner = tidy(owner)
        else:
            owner, dropped = None, dropped + 1
    else:
        owner = None
    people, firms, news = [], [], []
    for p in found.get("people") or []:
        if isinstance(p, dict) and p.get("name") and ok(p.get("source_url")):
            people.append(tidy(p))
        else:
            dropped += 1
    for f in found.get("firms") or []:
        if isinstance(f, dict) and f.get("name") and ok(f.get("source_url")):
            firms.append(tidy(f))
        else:
            dropped += 1
    own_docs = own_docs or set()
    for n in (found.get("news") or [])[:3]:
        if isinstance(n, dict) and norm_url(n.get("url")) in own_docs:
            continue  # the meeting document itself is already on the lead's timeline
        if isinstance(n, dict) and n.get("headline") and ok(n.get("url")):
            news.append(tidy(n))
        else:
            dropped += 1
    addr = found.get("address")
    if isinstance(addr, dict) and addr.get("street") and not NOT_STATED.match(addr["street"]) and ok(addr.get("source_url")):
        addr = tidy(addr)
    else:
        addr = None
    builder = found.get("builder_already_chosen") if isinstance(found.get("builder_already_chosen"), bool) else None
    size = found.get("size")
    if isinstance(size, dict) and ok(size.get("source_url")):
        num = lambda v, lo, hi: v if isinstance(v, (int, float)) and lo <= v <= hi else None
        size = {"building_sqft": num(size.get("building_sqft"), 500, 2_000_000),
                "est_cost_usd": num(size.get("est_cost_usd"), 100_000, 2_000_000_000), "source_url": size["source_url"]}
        if not size["building_sqft"] and not size["est_cost_usd"]:
            size = None
    else:
        size = None
    return {"owner": owner, "people": people, "firms": firms, "address": addr, "news": news, "size": size,
            "builder_already_chosen": builder, "summary": whole_words(found.get("summary"))}, dropped


def whole_words(text, cap: int = 900) -> str:
    """The summary as written when it fits. A longer one stops at a word, with "…" to show it was cut.

    The lead's page shows this text near the top, so it must never end in the middle of a word."""
    s = " ".join(str(text or "").split())
    if len(s) <= cap:
        return s
    return s[:cap].rsplit(" ", 1)[0].rstrip(",;:") + "…"


def keep_earlier(found: dict, old: dict | None) -> dict:
    """Research again shouldn't lose a name, phone or email found last time: add back anyone it didn't find now."""
    if not old:
        return found
    for field in ("people", "firms"):
        have = {str(x.get("name", "")).strip().lower() for x in found.get(field) or []}
        found[field] = [*(found.get(field) or []), *[x for x in old.get(field) or [] if str(x.get("name", "")).strip().lower() not in have]]
    for field in ("owner", "address", "size"):
        if not found.get(field) and old.get(field):
            found[field] = old[field]
    return found


def plan_parties(p: dict) -> list[str]:
    """Owners, engineers and architects printed on the lead's posted plan drawings (wl.plansets)."""
    path = DATA / "plansets.json"
    if not path.exists():
        return []
    ids = {p["id"], *(p.get("keys") or [])}
    out = []
    for url, v in json.loads(path.read_text()).items():
        if v.get("project_id") in ids:
            for x in v.get("parties") or []:
                who = ", ".join(str(x[k]) for k in ("company", "person", "address", "phone", "email") if x.get(k))
                if who:
                    out.append(f"- {x.get('role')}: {who} (plan sheet {url})")
    return out[:20]


def brief(p: dict) -> str:
    """What we already know about the project, for the prompt."""
    lines = [f"Project: {p['name']}"]
    if p.get("other_names"):
        lines.append("Also called: " + "; ".join(p["other_names"][:5]))
    lines.append("Where: " + ", ".join(x for x in [p.get("municipality"), p.get("county") and f"{p['county']} County",
                                                   p.get("state")] if x))
    for label, key in [("Address", "address"), ("Size", "size_text"), ("Building use", "building_use"),
                       ("Work", "work_type"), ("Owner per documents", "owner"), ("Applicant per documents", "applicant"),
                       ("Engineer per documents", "engineer"), ("Architect per documents", "architect")]:
        if p.get(key):
            lines.append(f"{label}: {p[key]}")
    if p.get("county_plan_numbers"):
        lines.append("County plan number: " + ", ".join(p["county_plan_numbers"]))
    if p.get("parcel_ids"):
        lines.append("Parcel: " + ", ".join(p["parcel_ids"]))
    parties = plan_parties(p)
    if parties:
        lines.append("Named on the posted plan drawings (start from these; find the person who decides and a phone):")
        lines.extend(parties)
    lines.append("Meetings where it came up (newest first):")
    for t in sorted(p.get("timeline") or [], key=lambda t: t.get("date") or "", reverse=True)[:6]:
        lines.append(f"- {t.get('date')}: {t.get('source')} {t.get('doc_type')}: {t.get('action') or ''} "
                     f"| quote: {(t.get('quote') or '')[:200]} | {t.get('url')}")
    return "\n".join(lines)


def research_one(api_key: str, p: dict, post=requests.post) -> tuple[dict, float, int]:
    """Returns (findings, cost, dropped)."""
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    tools = [{"type": "web_search_20250305", "name": "web_search", "max_uses": MAX_SEARCHES,
              "user_location": {"type": "approximate", "region": "Pennsylvania", "country": "US"}},
             {"type": "web_fetch_20250910", "name": "web_fetch", "max_uses": MAX_FETCHES, "max_content_tokens": 4000},
             SAVE]
    messages = [{"role": "user", "content": brief(p)}]
    own_docs: set[str] = {n for n in (norm_url(t.get("url")) for t in p.get("timeline") or []) if n}
    seen: set[str] = set(own_docs)
    cost = 0.0
    forced = False
    for _step in range(6):
        body = {"model": MODEL, "max_tokens": 4000, "system": SYSTEM, "tools": tools, "messages": messages}
        if forced:
            body["tool_choice"] = {"type": "tool", "name": "save_findings"}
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
            if b.get("type") == "tool_use" and b.get("name") == "save_findings":
                kept, dropped = clean(b.get("input") or {}, seen, own_docs)
                return kept, cost, dropped
        messages.append({"role": "assistant", "content": content})
        if data.get("stop_reason") == "pause_turn":
            continue
        # It stopped without saving: ask once more, this time requiring the save.
        messages.append({"role": "user", "content": "Call save_findings now with what you found (empty lists are fine)."})
        forced = True
    raise RuntimeError("research didn't finish")


def due(p: dict, done: dict | None, today: date) -> bool:
    if p.get("fit") not in ("Strong", "Maybe"):
        return False
    if not done:
        return True
    if done.get("version", 1) < VERSION:
        return True
    if (p.get("last_seen") or "") > (done.get("last_seen_at_research") or ""):
        return True
    if len(plan_parties(p)) > done.get("plan_parties_seen", 0):  # new names from the posted drawings
        return True
    return (today - date.fromisoformat(done["researched_at"][:10])).days >= REFRESH_DAYS


def find_done(p: dict, research: dict) -> dict | None:
    for k in [p["id"], *(p.get("keys") or [])]:
        if k in research:
            return research[k]
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--workers", type=int, default=4, help="leads researched at the same time")
    args = ap.parse_args(argv)

    projects = load_json(DATA / "projects.json", [])
    research: dict = load_json(OUT, {})
    today = date.today()
    todo = sorted((p for p in projects if due(p, find_done(p, research), today)), key=lambda p: -p["score"])
    if args.limit:
        todo = todo[: args.limit]
    budget = float(os.environ.get("WL_MAX_USD_RESEARCH", "2"))
    print(f"{len(todo)} leads need research; about ${len(todo) * EST_PER_LEAD:.2f} at ${EST_PER_LEAD:.2f} a lead; "
          f"this run stops at ${budget:.2f}.")
    if args.dry_run:
        for p in todo:
            print(f"  {p['score']:>3} {p['fit']:<6} {p['name']}")
        return 0
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        print("ANTHROPIC_API_KEY isn't set; skipping research.")
        return 0

    spent, n_done, n_names = 0.0, 0, 0
    from concurrent.futures import ThreadPoolExecutor

    def run(p):
        try:
            return p, *research_one(api_key, p), None
        except Exception as e:  # one bad lead shouldn't stop the rest
            return p, None, 0.0, 0, e

    workers = max(1, args.workers)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for start in range(0, len(todo), workers):
            batch = todo[start:start + workers]
            if spent + EST_PER_LEAD * len(batch) > budget:
                print(f"Stopping: the next {len(batch)} leads could pass the ${budget:.2f} cap.")
                break
            for p, found, cost, dropped, err in pool.map(run, batch):
                spent += cost
                if err:
                    print(f"  ! {p['name']}: {err}")
                    continue
                old = find_done(p, research)
                found = keep_earlier(found, old)
                if old:  # drop the entry filed under an older id
                    for k in [p["id"], *(p.get("keys") or [])]:
                        research.pop(k, None)
                research[p["id"]] = {
                    **found, "project_id": p["id"], "keys": p.get("keys") or [p["id"]], "project_name": p["name"],
                    "researched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "model": MODEL,
                    "cost_usd": round(cost, 4), "dropped_unsourced": dropped, "last_seen_at_research": p.get("last_seen"),
                    "plan_parties_seen": len(plan_parties(p)), "version": VERSION,
                }
                names = len(found["people"]) + len(found["firms"]) + (1 if found["owner"] else 0)
                n_names += names
                n_done += 1
                print(f"  {p['name']}: {names} names, {dropped} dropped without a source, ${cost:.3f}")
            OUT.write_text(json.dumps(research, indent=1, sort_keys=True))
    OUT.write_text(json.dumps(research, indent=1, sort_keys=True))
    print(f"Researched {n_done} leads, found {n_names} owners, people and firms, spent ${spent:.2f}.")
    from .spend import log
    log("research", spent, f"{n_done} leads researched")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            f.write(f"\n### Research\nResearched {n_done} leads, found {n_names} owners, people and firms, "
                    f"spent ${spent:.2f} (cap ${budget:.2f}).\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
