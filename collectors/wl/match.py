"""The matcher and the scorer: merge mentions of the same job into one project, then rank projects.

    python -m wl.match          # writes data/projects.json

How mentions are tied together (any one is enough):
  1. the county's plan number (Butler's "#26060")
  2. a tax parcel number
  3. the same street address in the same town
  4. the same project name in the same town (one name fully inside the other counts, so
     "Holy Sepulcher" matches "Holy Sepulcher School building addition"), unless one is
     house lots and the other is a commercial job
Corrections from people go in state/corrections.yaml: "same" lists mention names to join,
"different" lists names to keep apart. The app's "same project" button will write there.

Scoring is a plain points table, so every score comes with its reasons. There are no hard
filters except single-family houses: everything else is ranked, and Waller's feedback will
tune the points.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from datetime import date
from pathlib import Path

import yaml

from .size import estimate, lane, size_points
from .territory import lead_counties

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
STATE = ROOT / "state"

GENERIC = set("""a an and of the at on in for to by with plan plans land development developments subdivision
subdivisions lot lots line lines revision revised rev phase ph final preliminary sketch minor major
consolidation application project site no number township twp borough boro city llc inc co company
corp corporation lp proposed new parcel parcels plat replot re request amendment""".split())

STREET = {"road": "rd", "street": "st", "drive": "dr", "avenue": "ave", "lane": "ln", "boulevard": "blvd",
          "highway": "hwy", "route": "rt", "court": "ct", "place": "pl", "pike": "pk", "east": "e",
          "west": "w", "north": "n", "south": "s"}

CASE_NO = re.compile(r"#\s?(\d{5})\b")
# A town's own application number, like "Application #2026-0032" or "Land Development Application # 2026-01".
APP_NO = re.compile(r"\bapplication\s*(?:no\.?|number)?\s*#?\s*((?:19|20)\d{2}-\d{2,4})\b", re.I)
STAGE_FIX = {"land_development_application": "preliminary"}
HOUSE_WORK = {"residential_subdivision"}
HOUSE_USE = {"single_family"}


def norm_muni(m: dict) -> str:
    raw = (m.get("municipality") or "").lower()
    if not raw:
        raw = {"middlesex-twp-butler": "middlesex", "cecil-twp": "cecil", "south-fayette-twp": "south fayette",
               "peters-twp-plans-under-review": "peters", "morgantown-wv": "morgantown",
               "pittsburgh-planning-notices": "pittsburgh", "wheeling-planning": "wheeling",
               "cranberry-twp": "cranberry", "adams-twp-butler": "adams", "adams-twp-planning": "adams"}.get(m["source_id"], "")
    raw = raw.split("/")[0]
    raw = re.sub(r"\b(township|twp|borough|boro|city of|city|town of|village of)\b", " ", raw)
    return " ".join(re.sub(r"[^a-z ]", " ", raw).split())


def name_tokens(name: str) -> frozenset[str]:
    name = CASE_NO.sub(" ", name.lower())
    words = re.sub(r"[^a-z0-9 ]", " ", name.replace("'", "")).split()
    return frozenset(w for w in words if w not in GENERIC)


def norm_parcel(p: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", p.upper())


def norm_address(a: str) -> str:
    a = re.sub(r"[^a-z0-9 ]", " ", a.lower().split(",")[0])
    words = [STREET.get(w, w) for w in a.split()]
    return " ".join(words[:4]) if words and words[0][:1].isdigit() else ""


def is_house(m: dict) -> bool:
    if NICHE.search(m.get("name") or ""):
        return False   # a daycare, church or school filed as a "subdivision" is still that daycare, church or school
    return m.get("work_type") in HOUSE_WORK or m.get("building_use") in HOUSE_USE


def one_letter_apart(a: frozenset, b: frozenset) -> bool:
    """Two names that are the same but for a typo in one long word: "Sahrista Townhomes" and "Sahrista Townshomes"."""
    if len(a) != len(b) or len(a) < 2:
        return False
    only_a, only_b = a - b, b - a
    if len(only_a) != 1 or len(only_b) != 1:
        return False
    x, y = next(iter(only_a)), next(iter(only_b))
    return min(len(x), len(y)) >= 5 and not (x.isdigit() or y.isdigit()) \
        and SequenceMatcher(None, x, y).ratio() >= 0.85


class UnionFind:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


# Waller's territory. Statewide sources name projects everywhere; only the counties marked "leads: true" in
# collectors/territory.yaml become leads.
TERRITORY = lead_counties()


def load_mentions() -> list[dict]:
    out = []
    for path in sorted((DATA / "mentions").glob("*.jsonl")):
        for line in path.read_text().splitlines():
            if line.strip():
                m = json.loads(line)
                if (m.get("county") or "").replace(" County", "").strip() in TERRITORY:
                    out.append(m)
    return out


def match(mentions: list[dict], corrections: dict | None = None) -> list[list[int]]:
    corrections = corrections or {}
    uf = UnionFind(len(mentions))
    keys: dict[str, int] = {}
    toks = [name_tokens(m.get("name", "")) for m in mentions]
    munis = [norm_muni(m) for m in mentions]
    apart = {frozenset(name_tokens(n) for n in pair) for pair in corrections.get("different", [])}

    def keep_apart(i: int, j: int) -> bool:
        return frozenset((toks[i], toks[j])) in apart or is_house(mentions[i]) != is_house(mentions[j])

    def tie(key: str, i: int, strong: bool = True) -> None:
        if key in keys:
            j = keys[key]
            if strong or not keep_apart(i, j):
                uf.union(i, j)
        else:
            keys[key] = i

    for i, m in enumerate(mentions):
        county = (m.get("county") or "").lower()
        for num in CASE_NO.findall(m.get("name", "")):
            tie(f"case|{county}|{num}", i)
        for num in set(APP_NO.findall(f"{m.get('name', '')} {m.get('evidence_quote') or ''}")):
            if munis[i]:
                tie(f"app|{county}|{munis[i]}|{num}", i, strong=False)
        for p in m.get("parcel_ids") or []:
            if len(norm_parcel(p)) >= 6:
                tie(f"parcel|{county}|{norm_parcel(p)}", i, strong=False)
        if m.get("address") and norm_address(m["address"]):
            tie(f"addr|{county}|{munis[i]}|{norm_address(m['address'])}", i, strong=False)
        if len(toks[i]) >= 1:
            tie(f"name|{county}|{munis[i]}|{' '.join(sorted(toks[i]))}", i, strong=False)

    # Name containment within a county and town: "holy sepulcher" inside "holy sepulcher school addition".
    groups: dict[tuple, list[int]] = defaultdict(list)
    for i, m in enumerate(mentions):
        groups[((m.get("county") or "").lower(), munis[i])].append(i)
    for idx in groups.values():
        for a_pos, i in enumerate(idx):
            for j in idx[a_pos + 1:]:
                small, big = sorted((toks[i], toks[j]), key=len)
                if ((len(small) >= 2 and small <= big) or one_letter_apart(toks[i], toks[j])) and not keep_apart(i, j):
                    uf.union(i, j)
    # Same names across towns, when one mention didn't say its town.
    by_tokens: dict[frozenset, list[int]] = defaultdict(list)
    for i, t in enumerate(toks):
        if len(t) >= 2:
            by_tokens[t].append(i)
    for idx in by_tokens.values():
        for j in idx[1:]:
            if (not munis[idx[0]] or not munis[j]) and mentions[idx[0]].get("county") == mentions[j].get("county"):
                uf.union(idx[0], j)
    for names in corrections.get("same", []):
        wanted = [name_tokens(n) for n in names]
        hits = [i for i, t in enumerate(toks) if t in wanted]
        for j in hits[1:]:
            uf.union(hits[0], j)

    clusters: dict[int, list[int]] = defaultdict(list)
    for i in range(len(mentions)):
        clusters[uf.find(i)].append(i)
    return list(clusters.values())


def most_common(values, skip=("unknown", "other", None, "")):
    vals = [v for v in values if v not in skip]
    return Counter(vals).most_common(1)[0][0] if vals else next((v for v in values if v), None)


BUILDING_WORK = ("new_building", "addition")


def work_type(values: list) -> str | None:
    """The most common kind of work, except that a building plan outranks lot changes on the same site: a lot split filed
    next to a land development plan is paperwork for that building, not the job itself."""
    kind = most_common(values)
    if kind in PAPERWORK:
        building = [v for v in values if v in BUILDING_WORK]
        if building:
            return Counter(building).most_common(1)[0][0]
    return kind


def build_project(ms: list[dict]) -> dict:
    ms = sorted(ms, key=lambda m: (m.get("meeting_date") or "", m.get("source_id")))
    names = [m["name"] for m in ms]
    clean = [CASE_NO.sub("", n).strip(" #-") for n in names]
    # The id comes from the earliest mention, so it stays put as later meetings join the project. "keys" lists an id for
    # every mention, so the app can still find a project the team marked if merging ever picks a different earliest one.
    mkey = lambda m: hashlib.sha1(f"{m.get('doc_id')}|{m.get('name')}".encode()).hexdigest()[:12]
    first = min(ms, key=lambda m: (m.get("meeting_date") or "9999", str(m.get("doc_id")), str(m.get("name"))))
    timeline = []
    seen = set()
    for m in ms:
        row = (m.get("meeting_date"), m.get("source_id"), m.get("action"))
        if row in seen:
            continue
        seen.add(row)
        timeline.append({"date": m.get("meeting_date"), "source": m.get("source_name"), "doc_type": m.get("doc_type"),
                         "stage": STAGE_FIX.get(m.get("stage"), m.get("stage")), "action": m.get("action"),
                         "next_date": m.get("next_date"), "url": m.get("doc_url"),
                         "quote": (m.get("evidence_quote") or "")[:300]})
    nums = lambda f: [m.get(f) for m in ms if isinstance(m.get(f), (int, float))]
    dates = [m["meeting_date"] for m in ms if m.get("meeting_date")]
    # Only real dates: the reader sometimes puts words here ("Construction expected to begin in 2027").
    nexts = sorted(m["next_date"] for m in ms if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(m.get("next_date") or "")))
    return {
        "id": mkey(first),
        "keys": sorted({mkey(m) for m in ms}),
        "name": Counter(clean).most_common(1)[0][0] if clean else names[0],
        "other_names": sorted(set(names))[:8],
        "county": most_common([m.get("county") for m in ms]),
        "state": most_common([m.get("state") for m in ms]),
        "municipality": most_common([m.get("municipality") for m in ms]),
        "address": most_common([m.get("address") for m in ms]),
        "parcel_ids": sorted({p for m in ms for p in (m.get("parcel_ids") or [])}),
        "county_plan_numbers": sorted({n for m in ms for n in CASE_NO.findall(m.get("name", ""))}),
        "applicant": most_common([m.get("applicant") for m in ms]),
        "owner": most_common([m.get("owner") for m in ms]),
        "engineer": most_common([m.get("engineer") for m in ms]),
        "architect": most_common([m.get("architect") for m in ms]),
        "contractor": most_common([m.get("contractor") for m in ms]),
        "work_type": work_type([m.get("work_type") for m in ms]),
        "building_use": most_common([m.get("building_use") for m in ms]),
        "size_text": most_common([m.get("size_text") for m in ms]),
        "building_sqft": max(nums("building_sqft"), default=None),
        "acres": max(nums("acres"), default=None),
        "est_value_usd": max(nums("est_value_usd"), default=None),
        "gc_relevant": any(m.get("gc_relevant") for m in ms),
        "first_seen": min(dates) if dates else None,
        "last_seen": max(dates) if dates else None,
        "next_date": next((d for d in nexts if d >= date.today().isoformat()), None),
        "sources": sorted({m.get("source_name") for m in ms if m.get("source_name")}),
        "mention_count": len(ms),
        "timeline": timeline,
    }


# ---- scoring -----------------------------------------------------------------------------

USE_POINTS = {**dict.fromkeys(["church", "school", "college", "nonprofit", "medical", "senior_living", "office",
                               "warehouse", "industrial", "mixed_use", "hotel", "bank", "auto_dealer"], 30),
              **dict.fromkeys(["retail", "restaurant", "government", "public_safety", "recreation", "data_center"], 20),
              "multifamily": 10, "other": 8, "unknown": 8, "utility": 0, "single_family": 0}
WORK_POINTS = {"new_building": 30, "addition": 25, "rezoning": 15, "change_of_use": 12, "commercial_subdivision": 12,
               "renovation": 10, "other": 8, "site_work": 5, "lot_line_revision": 3, "ordinance_or_policy": 0,
               "residential_subdivision": 0}
STAGE_POINTS = {"concept": 8, "sketch": 8, "conditional_use": 8, "special_exception": 8, "variance": 6, "rezoning": 8,
                "preliminary": 5, "final": 2, "permit": -5, "under_construction": -40, "stalled_or_bond_issue": 5}
# Words in a project's history that mean the builder is already on site: the town is shrinking the site bond, its
# engineer is inspecting erosion controls, permits are issued or the contract is awarded. Too late for Waller.
BUILT = re.compile(r"\b((bond|security) (reduction|release)|release of (the )?(financial )?(security|bond)|maintenance bond|"
                   r"close ?out|filter sock|concrete washout|construction entrance|"
                   r"pre-?construction meeting|grading permit termination|construction (is )?(ongoing|underway)|"
                   r"(building|construction) permits? (were |was )?issued|permits issued|contract awarded|awarded (the )?contract|"
                   r"certificate of occupancy|punch ?list)", re.I)
NICHE = re.compile(r"\b(church|parish|ministr|chapel|cathedral|catholic|baptist|methodist|lutheran|presbyterian|"
                   r"school(?!\s+(road|rd|street|st)\b)|academy|ymca|ywca|foundation|haven|mission|daycare|day care|"
                   r"child care|childcare|preschool)\w*", re.I)
CHILDCARE = re.compile(r"\b(daycare|day care|child ?care|preschool|early learning)\b", re.I)
PAPERWORK = {"lot_line_revision", "commercial_subdivision"}
CHAINS = re.compile(r"\b(sheetz|wawa|getgo|costco|wegmans|meijer|walmart|target|aldi|giant eagle|kroger|starbucks|"
                    r"dunkin|seven brew|7 brew|scooter'?s|dutch bros|mcdonald'?s|chick-fil-a|taco bell|wendy'?s|"
                    r"burger king|chipotle|valvoline|caliber collision|dollar general|family dollar|tractor supply|"
                    r"cvs|walgreens|take 5|tidal wave|autozone|o'reilly|harbor freight|home depot|lowe'?s|dairy queen|tgdq)\b", re.I)
# One trade's work (a roof, a chiller, paving) usually goes straight to a specialty contractor, not a GC.
SINGLE_TRADE = re.compile(r"\b(roof(ing)? (replacement|repairs?|sealing|coating)|re-?roof|hvac|chillers?|boilers?|paving|"
                          r"parking lot|sprinklers?|elevators?|window replacement|window film|lighting upgrades?|fire alarm|"
                          r"generator|painting|siding|seal ?coat(ing)?|resurfac\w*|rtu|rooftop units?|fan install|fans|"
                          r"doors|carpet(ing)?|flooring|brine tank|bleachers?|scoreboards?|playground (replacement|equipment)|"
                          r"signs?|signage|message (sign|board))\b", re.I)
GENERAL_WORK = re.compile(r"\b(addition|new (building|school|wing|facility)|entrance|classrooms?|wing|expansion|"
                          r"renovations? (and|to the)|building renovation|reconfigur|land development|site plan|\bLDP\b)", re.I)
PUBLIC_UTILITY = re.compile(r"\b(sewage|sewer|water authority|pump station|treatment plant|american water)\b", re.I)


def score(p: dict, today: date | None = None) -> dict:
    today = today or date.today()
    reasons: list[str] = []
    text = " ".join([p["name"], *p["other_names"], p.get("owner") or "", p.get("applicant") or ""])
    if (p["building_use"] in HOUSE_USE and p["work_type"] in HOUSE_WORK | {None}) \
            or (p["work_type"] in HOUSE_WORK and p["building_use"] in ("unknown", "single_family", "multifamily", None)
                and not NICHE.search(text)):
        return {"score": 0, "fit": "Skip", "reasons": ["House lots, not a job for a commercial builder"]}
    pts = 0

    def add(n: int, why: str) -> None:
        nonlocal pts
        pts += n
        if n:
            reasons.append(f"{'+' if n > 0 else ''}{n} {why}")

    use = "school" if CHILDCARE.search(text) else (p["building_use"] or "unknown")
    add(USE_POINTS.get(use, 8), f"{'childcare' if CHILDCARE.search(text) else use.replace('_', ' ')} building")
    if not p["gc_relevant"] or p["work_type"] in PAPERWORK:
        if NICHE.search(text):
            # A lot change at a church or school often comes a year or two before it builds: worth a call.
            add(-5, "paperwork so far, but at a church, school or nonprofit (often comes before a building)")
        else:
            add(-15, "paperwork so far (lots or land changes, no building named yet)")
    add(WORK_POINTS.get(p["work_type"] or "other", 8), (p["work_type"] or "other").replace("_", " "))
    if NICHE.search(text):
        add(10, "church, school or nonprofit owner (Waller's niche)")
    # Size: a stated dollar figure, or square feet times a typical cost (wl/size.py). Unknown size scores nothing.
    size = p.get("size") if "size" in p else estimate(p)
    n, why = size_points(size)
    add(n, why)
    if (p.get("acres") or 0) >= 2:
        add(5, f"{p['acres']} acres")
    last_stage = next((t["stage"] for t in reversed(p["timeline"]) if t.get("stage") and t["stage"] != "other"), None)
    built = BUILT.search(" ".join(t.get("action") or "" for t in p["timeline"]))
    if built and last_stage != "under_construction":
        add(STAGE_POINTS["under_construction"], f"already being built ({built.group(0).lower()})")
    elif last_stage in STAGE_POINTS:
        add(STAGE_POINTS[last_stage], f"stage: {last_stage.replace('_', ' ')}")
    if SINGLE_TRADE.search(p["name"]) and not GENERAL_WORK.search(p["name"]):
        add(-20, "one trade's work or upkeep (roof, HVAC, paint, a sign): not a job for a general contractor")
    if CHAINS.search(text):
        add(-20, "national chain (often brings its own builder)")
    if PUBLIC_UTILITY.search(text) or p["building_use"] == "utility":
        add(-20, "utility work")
    public, why = (p["lane"], p.get("lane_why") or "") if "lane" in p else lane(p)
    if public == "public":
        add(-10, f"public job, goes to the low bidder ({why})")
    if p.get("contractor"):
        add(-15, f"builder already named: {p['contractor']}")
    if p["last_seen"]:
        age = (today - date.fromisoformat(p["last_seen"][:10] if len(p["last_seen"]) >= 10 else p["last_seen"] + "-01")).days
        if age <= 120:
            add(10, "active in the last 4 months")
        elif age > 300:
            add(-5, "no news in 10 months")
    if len(p["sources"]) >= 2:
        add(5, f"seen in {len(p['sources'])} sources")
    fit = "Strong" if pts >= 60 else "Maybe" if pts >= 40 else "Long shot"
    return {"score": pts, "fit": fit, "reasons": reasons}


def main() -> int:
    corrections = yaml.safe_load((STATE / "corrections.yaml").read_text()) if (STATE / "corrections.yaml").exists() else {}
    mentions = load_mentions()
    clusters = match(mentions, corrections)
    # Yesterday's research (owner kind, size from a news page) feeds today's size, lane and score.
    research = json.loads((DATA / "research.json").read_text()) if (DATA / "research.json").exists() else {}
    by_key = {}
    for k, r in research.items():
        for kk in [k, *(r or {}).get("keys", [])]:
            if r:
                by_key.setdefault(kk, r)
    projects = []
    for c in clusters:
        p = build_project([mentions[i] for i in c])
        r = next((by_key[k] for k in [p["id"], *p["keys"]] if k in by_key), None)
        p["size"] = estimate(p, r)
        p["lane"], p["lane_why"] = lane(p, r)
        p.update(score(p))
        projects.append(p)
    projects.sort(key=lambda p: -p["score"])
    (DATA / "projects.json").write_text(json.dumps(projects, indent=1) + "\n")
    fits = Counter(p["fit"] for p in projects)
    print(f"{len(mentions)} mentions became {len(projects)} projects: "
          + ", ".join(f"{fits[k]} {k}" for k in ("Strong", "Maybe", "Long shot", "Skip")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
