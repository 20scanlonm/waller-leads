"""Pennsylvania DEP permit applications, from the state's permit tracker (permit-license-status.pa.gov).

The tracker's page is filled in by a script from a public feed: /api/v1/permits, filtered by county and the date DEP
received the application, 100 at a time, newest first, each page naming the next with "nextToken". The site has no
robots rules.

Most applications aren't building work (storage tanks, landfills, gas wells, air permits). The reader keeps the kinds
that come with new site development:
  - construction stormwater: the Chapter 102 general permit (PAG-02) and individual NPDES permits
  - sewage planning for a new land development (Act 537 planning modules and "planning mailers")
  - sewer extensions, individual water obstruction permits, and public water system construction

Each kept application becomes one document whose address is the application's own feed entry. That entry has what
the list leaves out: the site's name ("HIDDEN ACRES WALNUT SQUARE"), its status steps and DEP's contact. The reader
reads it like any other document (docs.extract turns the feed entry into lines of text).

The source names the county with "dep_county" (as DEP spells it: "Washington").
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from urllib.parse import urlencode

from ..item import Item

API = "https://permit-license-status.pa.gov/api/v1"
LOOK_BACK_DAYS = 120   # applications received in about the last four months; later runs only add what's new
PAGE_SIZE = 100

KEEP = re.compile(r"chapter 102|pag-02|land development|component [34]|planning mailer|sewer extension|"
                  r"water obstruction & encroachment pmt|water supply permit .*construction", re.I)
SKIP_PROGRAM = re.compile(r"oil & gas|mining|coal|radiation|storage tanks|air quality", re.I)
# NOT is a notice that the work is finished; renewals and transfers aren't new projects.
SKIP_APPLICATION = {"NOT", "REN", "TRN"}


def _query(source: dict, today: date, token: str | None = None) -> str:
    params = {
        "county": source["dep_county"],
        "date_from": (today - timedelta(days=LOOK_BACK_DAYS)).isoformat(),
        "date_to": (today + timedelta(days=1)).isoformat(),
        "pageSize": str(PAGE_SIZE),
    }
    if token:
        params["nextToken"] = token
    return f"{API}/permits?{urlencode(params)}"


def page_url(source: dict, today: date | None = None) -> str:
    return _query(source, today or date.today())


def wanted(p: dict) -> bool:
    if (p.get("applicationType") or "").upper() in SKIP_APPLICATION:
        return False
    if SKIP_PROGRAM.search(p.get("programArea") or ""):
        return False
    return bool(KEEP.search(p.get("permitType") or ""))


def list_items(source: dict, text: str) -> list[Item]:
    items = []
    for p in json.loads(text).get("items") or []:
        if not p.get("uuid") or not wanted(p):
            continue
        title = " - ".join(x for x in (p.get("permitType"), p.get("applicantName")) if x)
        items.append(Item(source["id"], f"{API}/permits/{p['uuid']}", title, p.get("programArea") or "DEP",
                          (p.get("applicationReceivedDate") or "")[:10] or None, "permit"))
    return items


def next_page(text: str, source: dict | None = None, today: date | None = None) -> str | None:
    """The feed says where its next 100 are with a token that goes back on the same query."""
    try:
        token = json.loads(text).get("nextToken")
    except ValueError:
        return None
    if not token or source is None:
        return None
    return _query(source, today or date.today(), token)


list_items.page_url = page_url
list_items.next_page = next_page
