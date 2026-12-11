"""The town roll call: for every town in the watched counties, does it post its meeting agendas online, and where?

    python -m wl.rollcall                       # every town not done yet, up to the spending cap
    python -m wl.rollcall --county Beaver       # one county (name as in territory.yaml)
    python -m wl.rollcall --limit 10            # a few towns, to try it out
    python -m wl.rollcall --redo                # ask again about towns already done
    python -m wl.rollcall --report              # just print the results so far

For each town, Claude searches the web for its official website and the page where it posts agendas or minutes for
its planning commission, zoning hearing board or governing body. Claude only suggests addresses: an address counts
only if it came back in that search. The collector's own polite fetcher then opens the agenda page and records what
is really there: which agenda system it runs on, how many agenda or minutes files it links, and the newest year on
them. Each town ends up with one status:

    read directly     the daily run already reads it (a source in sources.yaml names the town)
    posts agendas     an agenda page that links 2026 (or 2025) agendas or minutes
    agendas, old      an agenda page, but nothing from 2025 or 2026 on it
    website only      an official website, but no agenda page found
    no website        no official website found

Towns come from the map's outline file (app/public/geo/territory.json), counties from territory.yaml. Results go to
state/towns.json, so the work isn't repeated and the map can show them. Spending is capped per run
(WL_MAX_USD_ROLLCALL, default $15). Needs ANTHROPIC_API_KEY.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import requests
import yaml
from bs4 import BeautifulSoup

from .fetch import Blocked, Fetcher
from .research import API_URL, collect_seen, norm_url, usage_usd
from .territory import load as load_territory

ROOT = Path(__file__).resolve().parents[2]
GEO = ROOT / "app" / "public" / "geo" / "territory.json"
SOURCES = ROOT / "collectors" / "sources.yaml"
OUT = ROOT / "state" / "towns.json"
MODEL = os.environ.get("WL_RESEARCH_MODEL", "claude-haiku-5-5")
STATE_NAMES = {"PA": "Pennsylvania", "WV": "West Virginia", "OH": "Ohio"}
KIND_WORD = {"township": "Township", "borough": "Borough", "city": "City", "town": "Town", "village": "Village",
             "municipality": "Municipality"}

TOOL = {
    "name": "record_town",
    "description": "Record what you found for this town.",
    "input_schema": {
        "type": "object",
        "properties": {
            "website": {"type": ["string", "null"], "description": "The town's own official website, or null"},
            "agenda_page": {"type": ["string", "null"],
                            "description": "The page that lists agendas or minutes (planning commission, zoning "
                                           "hearing board, council or supervisors), or null"},
            "boards": {"type": "array", "items": {"type": "string"},
                       "description": "Boards whose agendas or minutes that page lists"},
            "note": {"type": ["string", "null"], "description": "Anything worth knowing, in a few words"},
        },
        "required": ["website", "agenda_page", "boards"],
    },
}

SYSTEM = """You help a builder find where small towns post their public meeting agendas.

Find the town's own official website (not a county page, a directory, Wikipedia or a news site) and the page on it \
where it posts agendas or minutes for its planning commission, zoning hearing board, or governing body (borough \
council, township supervisors or commissioners, city council). Prefer a page that lists many meetings, such as an \
"Agenda Center", "Agendas & Minutes", "Meetings" or "Planning Commission" page, over a single document.

Rules: use web search at most 3 times. Record only addresses that appeared in your search results. If the town has \
no website of its own, record null. Call record_town once."""

PLATFORMS = [  # (name, pattern in the address or the page)
    ("agenda_center", r"/AgendaCenter"),
    ("civicclerk", r"civicclerk\.com"),
    ("municode_meetings", r"meetings\.municode\.com"),
    ("boarddocs", r"boarddocs\.com"),
    ("granicus", r"granicus\.com"),
    ("legistar", r"legistar\.com"),
    ("ecode360_meetings", r"ecode360\.com"),
    ("civicweb", r"civicweb\.net"),
    ("wordpress_files", r"wp-content/uploads"),
    ("document_center", r"/DocumentCenter/"),
]
DOC_LINK = re.compile(r"agenda|minute|meeting|\.pdf|ViewFile|DocumentCenter/View", re.I)
YEAR = re.compile(r"(?<!\d)(20[12]\d)(?!\d)")
YEAR_2DIGIT = re.compile(r"(?<!\d)\d{1,2}[-_./]\d{1,2}[-_./](2[0-9])(?!\d)")


def towns() -> list[dict]:
    """Every town in a watched county: [{county, state, name, kind, key}]."""
    geo = json.loads(GEO.read_text())
    watched = {(c["name"], c["state"]) for c in load_territory()["counties"] if c.get("leads")}
    county_of = {g["id"]: (g["properties"]["name"], g["properties"]["st"]) for g in geo["objects"]["counties"]["geometries"]}
    out, seen = [], set()
    for layer in ("towns", "places"):
        for g in geo["objects"][layer]["geometries"]:
            p = g["properties"]
            county = county_of.get(p["c"])
            if county not in watched:
                continue
            key = f"{county[0]}|{county[1]}|{p['name']}|{p['kind']}"
            if key in seen:
                continue
            seen.add(key)
            out.append({"county": county[0], "state": county[1], "name": p["name"], "kind": p["kind"], "key": key})
    return sorted(out, key=lambda t: (t["state"], t["county"], t["name"]))


def name_key(s: str) -> str:
    s = (s or "").lower().replace("st.", "saint ").replace("mt.", "mount ")
    s = re.sub(r"\b(township|twp|borough|boro|city|town|village|municipality|of)\b", " ", s)
    return re.sub(r"[^a-z0-9]", "", s)


def read_directly() -> dict[tuple[str, str], list[str]]:
    """(county, town name key) -> ids of active sources that read that town's own pages."""
    out: dict[tuple[str, str], list[str]] = {}
    for s in yaml.safe_load(SOURCES.read_text())["sources"]:
        if s.get("town") and s.get("active", True):
            out.setdefault((s["county"], name_key(s["town"])), []).append(s["id"])
    return out


def full_name(t: dict) -> str:
    word = KIND_WORD.get(t["kind"], "")
    return f"{t['name']} {word}".strip() if t["state"] == "PA" or t["kind"] != "city" else f"City of {t['name']}"


def ask_claude(api_key: str, t: dict, post=requests.post) -> tuple[dict, float]:
    """Claude's suggestion for one town, keeping only addresses that came back in its own search."""
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    tools = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 3,
              "user_location": {"type": "approximate", "region": STATE_NAMES.get(t["state"], "Pennsylvania"),
                                "country": "US"}}, TOOL]
    messages = [{"role": "user", "content": f"Town: {full_name(t)}, {t['county']} County, "
                                            f"{STATE_NAMES.get(t['state'], t['state'])}."}]
    seen: set[str] = set()
    cost, forced = 0.0, False
    for _ in range(5):
        body = {"model": MODEL, "max_tokens": 2000, "system": SYSTEM, "tools": tools, "messages": messages}
        if forced:
            body["tool_choice"] = {"type": "tool", "name": "record_town"}
        for attempt in range(4):
            resp = post(API_URL, headers=headers, json=body, timeout=180)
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
            if b.get("type") == "tool_use" and b.get("name") == "record_town":
                return keep_seen(b.get("input") or {}, seen), cost
        messages.append({"role": "assistant", "content": content})
        if data.get("stop_reason") == "pause_turn":
            continue
        messages.append({"role": "user", "content": "Call record_town now (nulls are fine)."})
        forced = True
    raise RuntimeError("no answer")


def _host(u: str | None) -> str:
    n = norm_url(u)
    return n.split("/", 1)[0] if n else ""


def keep_seen(found: dict, seen: set[str]) -> dict:
    """An address counts if the search returned it, or (for the agenda page) it's on a site the search returned."""
    hosts = {s.split("/", 1)[0] for s in seen}
    web = found.get("website")
    web = web if web and (norm_url(web) in seen or _host(web) in hosts) else None
    page = found.get("agenda_page")
    page = page if page and (norm_url(page) in seen or _host(page) in hosts | {_host(web)} - {""}) else None
    boards = [b for b in (found.get("boards") or []) if isinstance(b, str)][:8]
    return {"website": web, "agenda_page": page, "boards": boards, "note": found.get("note")}


def inspect(fetcher: Fetcher, url: str) -> dict:
    """Open an agenda page the way the collectors would: its system, how many agenda files it links, the newest year."""
    try:
        resp = fetcher.get(url)
    except Blocked:
        return {"checked": "robots.txt asks bots not to read it"}
    except Exception as err:
        return {"checked": f"could not open: {type(err).__name__}"}
    html = resp.text or ""
    final = resp.url or url
    platform = next((name for name, pat in PLATFORMS if re.search(pat, final, re.I) or re.search(pat, html, re.I)),
                    None)
    soup = BeautifulSoup(html, "html.parser")
    docs, years = 0, Counter()
    for a in soup.find_all("a", href=True):
        words = " ".join(a.get_text(" ").split()) + " " + a["href"]
        if not DOC_LINK.search(words):
            continue
        docs += 1
        ys = [int(y) for y in YEAR.findall(words)] + [2000 + int(y) for y in YEAR_2DIGIT.findall(words)]
        for y in ys:
            if 2015 <= y <= datetime.now().year + 1:
                years[y] += 1
    scripted = bool(re.search(r"civicclerk|municode|boarddocs|granicus|legistar", html, re.I)) and docs < 3
    tenant = re.search(r'"tenant"\s*:\s*"([A-Za-z0-9-]+)"', html) or re.search(r"([a-z0-9-]+)\.(?:api\.)?civicclerk\.com", html)
    return {"checked": "ok", "final_url": final, "platform": platform, "doc_links": docs,
            "newest_year": max(years) if years else None, "links_2026": years.get(2026, 0),
            "scripted": scripted, "tenant": tenant.group(1) if tenant and platform == "civicclerk" else None}


def status_of(found: dict, page: dict | None) -> str:
    if page and page.get("checked") == "ok":
        newest = page.get("newest_year") or 0
        if newest >= 2025 or (page.get("scripted") and page.get("platform")):
            return "posts agendas"
        if page.get("doc_links"):
            return "agendas, old"
    if found.get("website"):
        return "website only"
    return "no website"


def load_results() -> dict:
    return json.loads(OUT.read_text()) if OUT.exists() else {}


def save_results(results: dict) -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(results, indent=1, sort_keys=True) + "\n")


def report(results: dict, all_towns: list[dict]) -> str:
    by_county: dict[tuple[str, str], Counter] = {}
    for t in all_towns:
        r = results.get(t["key"])
        by_county.setdefault((t["county"], t["state"]), Counter())[r["status"] if r else "not checked yet"] += 1
    order = ["read directly", "posts agendas", "agendas, old", "website only", "no website", "not checked yet"]
    lines = ["## Town roll call", "", "| County | Towns | " + " | ".join(o.capitalize() for o in order) + " |",
             "|---|---|" + "---|" * len(order)]
    total = Counter()
    for (county, st), c in sorted(by_county.items(), key=lambda x: (x[0][1], x[0][0])):
        total.update(c)
        lines.append(f"| {county}, {st} | {sum(c.values())} | " + " | ".join(str(c.get(o, 0)) for o in order) + " |")
    lines.append(f"| **All** | **{sum(total.values())}** | " + " | ".join(f"**{total.get(o, 0)}**" for o in order) + " |")
    posting = [(k, r) for k, r in results.items() if r["status"] == "posts agendas"]
    if posting:
        lines += ["", "### Towns that post agendas (not read yet)", "",
                  "| Town | County | System | Agenda files | Newest year | Page |", "|---|---|---|---|---|---|"]
        for k, r in sorted(posting, key=lambda x: (x[0].split("|")[1], x[0].split("|")[0], x[0].split("|")[2])):
            county, st, name, kind = k.split("|")
            p = r.get("page") or {}
            lines.append(f"| {name} {KIND_WORD.get(kind, '')} | {county}, {st} | {p.get('platform') or 'plain links'} | "
                         f"{p.get('doc_links', 0)} | {p.get('newest_year') or '-'} | {r.get('agenda_page')} |")
    return "\n".join(lines) + "\n"


def mark_read_directly(results: dict, all_towns: list[dict]) -> int:
    """Mark every town the app now reads itself, keeping what the roll call found. Returns how many changed."""
    direct = read_directly()
    changed = 0
    for t in all_towns:
        ids = direct.get((t["county"], name_key(t["name"])))
        if ids and (results.get(t["key"], {}).get("status") != "read directly"
                    or results[t["key"]].get("sources") != ids):
            results[t["key"]] = {**results.get(t["key"], {}), "status": "read directly", "sources": ids}
            changed += 1
        elif not ids and results.get(t["key"], {}).get("status") == "read directly":
            r = results[t["key"]]
            r.pop("sources", None)
            r["status"] = status_of(r, r.get("page"))
            changed += 1
    return changed


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--county", action="append", help="only this county (repeat for more)")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--redo", action="store_true")
    ap.add_argument("--report", action="store_true")
    args = ap.parse_args(argv)

    all_towns = towns()
    results = load_results()
    if mark_read_directly(results, all_towns):
        save_results(results)
    if args.report:
        print(report(results, all_towns))
        return 0
    budget = float(os.environ.get("WL_MAX_USD_ROLLCALL", "15"))
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    fetcher = Fetcher()
    todo = [t for t in all_towns if not args.county or t["county"] in args.county]
    spent, asked = 0.0, 0
    for t in todo:
        if results.get(t["key"], {}).get("status") == "read directly":
            continue
        if t["key"] in results and not args.redo:
            continue
        if args.limit and asked >= args.limit:
            break
        if spent + 0.06 > budget:
            print(f"Stopping: the next town could pass the ${budget:.2f} cap.")
            break
        if not api_key:
            print("ANTHROPIC_API_KEY is not set, so no towns were looked up.")
            break
        try:
            found, cost = ask_claude(api_key, t)
        except Exception as err:
            print(f"  {t['key']}: {type(err).__name__}: {err}")
            continue
        spent += cost
        asked += 1
        page = inspect(fetcher, found["agenda_page"]) if found.get("agenda_page") else None
        status = status_of(found, page)
        results[t["key"]] = found | {"page": page, "status": status,
                                     "checked_at": datetime.now(timezone.utc).date().isoformat()}
        print(f"  {full_name(t)}, {t['county']} {t['state']}: {status} (${cost:.3f})")
        if asked % 20 == 0:
            save_results(results)  # keep what's done if the run stops
    save_results(results)
    text = report(results, all_towns) + f"\nAsked about {asked} towns this run; spent ${spent:.2f}.\n"
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
