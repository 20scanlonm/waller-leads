"""How big a job probably is, and whether it's private work Waller can go after or public work that goes to bid.

Size, best source first:
  1. a dollar figure stated in the public record (agenda, minutes, notice)
  2. a construction cost a news or official page gives (found by research)
  3. building square feet (from the record or research) x a typical cost per square foot for that kind of building
Anything else is "unknown": the app says so rather than guessing.

COST_PER_SQFT is a rough rule of thumb for western Pennsylvania in 2026, building cost only (no land, fees or
furniture). It's a starting point: Waller's estimator should check it and change any line that looks wrong.

Lane:
  public   school districts, towns, counties, authorities, state-funded school work. In Pennsylvania these are bid
           publicly as separate trade contracts (the Separations Act) and go to the lowest bidder, so early emails
           don't win them. The app says "watch for the bid" instead of "go after it".
  private  everything else: churches, nonprofits, private schools, businesses, developers.
"""

from __future__ import annotations

import re

# Low and high dollars per square foot, new building or addition.
COST_PER_SQFT = {
    "school": (300, 450), "college": (350, 500), "medical": (350, 550), "senior_living": (250, 350),
    "office": (200, 325), "retail": (150, 250), "restaurant": (300, 450), "auto_dealer": (200, 300),
    "warehouse": (90, 150), "industrial": (120, 220), "data_center": (600, 1200), "church": (225, 375),
    "nonprofit": (200, 325), "government": (275, 425), "public_safety": (350, 500), "recreation": (225, 375),
    "hotel": (225, 325), "multifamily": (175, 275), "mixed_use": (200, 325), "bank": (300, 450),
}
DEFAULT_PER_SQFT = (175, 325)
# Renovating an existing building usually costs a fraction of building new.
RENOVATION_SHARE = (0.35, 0.7)
MIN_DOLLARS = 100_000  # smaller "values" in the records are usually fees or bonds, not the job


def money(n: float) -> str:
    return f"${n / 1e6:.1f}M" if n >= 1e6 else f"${round(n / 1000):,}K"


def estimate(p: dict, research: dict | None = None) -> dict | None:
    """{"low", "high", "how", "basis"} in dollars, or None when nothing says how big it is."""
    research = research or {}
    stated = p.get("est_value_usd") or 0
    if stated >= MIN_DOLLARS:
        return {"low": stated, "high": stated, "how": "stated", "basis": "stated in the public record"}
    rs = research.get("size") or {}
    cost = rs.get("est_cost_usd") or 0
    if cost >= MIN_DOLLARS:
        return {"low": cost, "high": cost, "how": "research", "basis": "from a news or official page",
                "url": rs.get("source_url")}
    sqft = p.get("building_sqft") or rs.get("building_sqft") or 0
    if sqft >= 500:
        lo, hi = COST_PER_SQFT.get(p.get("building_use") or "", DEFAULT_PER_SQFT)
        if p.get("work_type") == "renovation":
            lo, hi = lo * RENOVATION_SHARE[0], hi * RENOVATION_SHARE[1]
        use = (p.get("building_use") or "building").replace("_", " ")
        if use in ("unknown", "other"):
            use = "building"
        what = "renovating" if p.get("work_type") == "renovation" else "building"
        return {"low": round(sqft * lo, -4), "high": round(sqft * hi, -4), "how": "sqft",
                "basis": f"{int(sqft):,} sq ft at a typical cost for {what} a {use}"}
    return None


def size_points(size: dict | None) -> tuple[int, str]:
    """Points for the ranking: Waller's usual jobs are $2-10M, sometimes up to $40M."""
    if not size:
        return 0, ""
    mid = (size["low"] + size["high"]) / 2
    label = money(mid) if size["low"] == size["high"] else f"{money(size['low'])}-{money(size['high'])}"
    if mid > 40_000_000:
        return -10, f"about {label}: bigger than Waller usually bonds"
    if mid > 20_000_000:
        return 5, f"about {label}: big job, check bonding"
    if mid >= 2_000_000:
        return 10, f"about {label}: Waller's usual size"
    if mid >= 750_000:
        return 0, ""
    return -10, f"small: about {label}"


PUBLIC_TEXT = re.compile(r"\b(area high school|area school district|school district|jr-sr high|junior-senior high|"
                         r"county 911|housing authority|county authority|municipal authority|\bauthority\b|"
                         r"county (garage|courthouse|jail|prison)|township building|borough building|"
                         r"board of education|county commissioners?|public works|charter school|"
                         r"state university|community college|penn ?dot)", re.I)
PRIVATE_SCHOOL = re.compile(r"\b(catholic|christian|parish|diocese|lutheran|baptist|methodist|presbyterian|"
                            r"montessori|private|prep|yeshiva|holy|saint)\b|\bst\.\s", re.I)


# Words that mean the town itself is paying: its capital budget, a state grant only towns apply for, or a public bid.
TOWN_SPENDING = re.compile(r"\b(capital budget|cip\b|budget (requests?|review|meetings?)|budgeted|lsa\b|local share "
                           r"(account|assessment)|statewide lsa|c2p2|cdbg|community development block grant|cd year \d+|"
                           r"arle|multimodal|greenways,? trails|national fitness campaign|bid (documents|opening|schedule)|"
                           r"bids? (are |were )?(scheduled|opened|due)|for bidding|rebid|sealed bids|shacog)", re.I)
# A town as the owner or applicant: "Scott Township", "City of Washington", "Mt. Lebanon Municipality".
TOWN_OWNER = re.compile(r"^(the )?((township|borough|city|county|municipality) of\b|[\w .'-]+ (township|borough|municipality)$)",
                        re.I)
# A town park, named by the town: "Pavilion at Olson Park", "Mooncrest Playlot".
TOWN_PARK = re.compile(r"\b(park|playlot|playground|amphitheater|ball ?fields?|pool|trails?|courts?|pickle ?ball)\b", re.I)
PRIVATE_REC = re.compile(r"\b(golf|country club|club|ymca|ywca|association|league|church|parish|farm|barn|wedding|"
                         r"academy|fitness center|business park|industrial park|office park|mobile home park)\b", re.I)


def lane(p: dict, research: dict | None = None) -> tuple[str, str]:
    """("public" | "private", why)."""
    owner = (research or {}).get("owner") or {}
    kind = owner.get("kind")
    text = " ".join(filter(None, [p.get("name"), *(p.get("other_names") or []), p.get("owner"), p.get("applicant"),
                                  owner.get("name")]))
    if any("School Building Authority" in s for s in p.get("sources") or []):
        return "public", "state school-construction funding: a public school job"
    if kind == "government":
        return "public", f"public owner ({owner.get('name') or 'a government body'})"
    if kind == "school" and not PRIVATE_SCHOOL.search(text):
        return "public", f"public school ({owner.get('name') or 'a school district'})"
    if kind in ("church", "nonprofit", "business", "developer", "person"):
        return "private", ""
    for who in (p.get("owner"), p.get("applicant")):
        if who and TOWN_OWNER.search(who.strip()) and "authority" not in who.lower():
            return "public", f"the town is the owner ({who.strip()})"
    history = " ".join([text, *(t.get("action") or "" for t in p.get("timeline") or [])])
    spent = TOWN_SPENDING.search(history)
    if spent and not PRIVATE_SCHOOL.search(text) and not (p.get("applicant") and not TOWN_OWNER.search(p["applicant"])):
        return "public", f"the town is paying for it ({spent.group(0)})"
    if p.get("building_use") in ("recreation", "government") and not p.get("applicant") and TOWN_PARK.search(text) \
            and not PRIVATE_REC.search(text):
        return "public", "a town park or building"
    if PUBLIC_TEXT.search(text) and not PRIVATE_SCHOOL.search(text):
        return "public", "the name says a public body owns it"
    return "private", ""
