"""CivicClerk meeting portals (CivicPlus's newer system; North Strabane and Moon townships use it).

On these towns' websites the "Agendas & Minutes" page is empty until a script fills it in from the portal, so the
collector asks the portal's own public feed instead: https://<tenant>.api.civicclerk.com/v1/Events. Each meeting in
the feed carries the files published for it: Agenda, Agenda Packet, Minutes.

The feed comes 15 meetings at a time, each page naming the next, so the collector follows along (run.py).

The source names the portal with "tenant" (it's in the town page's code: clerkEmbedProps = {"tenant": "..."}), and
keeps "url" as the page a person would open. "boards" keeps meetings whose board name matches. Packets are skipped
unless the source says "packets: true": they repeat the agenda and can run to hundreds of scanned pages.
"""

from __future__ import annotations

import json
from datetime import date, timedelta

from ..item import Item

API = "https://{tenant}.api.civicclerk.com/v1"
LOOK_BACK_DAYS = 400   # a little over a year of meetings, newest first
LOOK_AHEAD_DAYS = 30   # agendas go up a few days before a meeting; later meetings have no files yet
KINDS = {"agenda": "agenda", "agenda packet": "packet", "minutes": "minutes"}


def page_url(source: dict, today: date | None = None) -> str:
    """The feed address the collector loads in place of the town's own page."""
    today = today or date.today()
    start = (today - timedelta(days=LOOK_BACK_DAYS)).isoformat()
    end = (today + timedelta(days=LOOK_AHEAD_DAYS)).isoformat()
    return (API.format(tenant=source["tenant"].lower())
            + f"/Events?$filter=startDateTime ge {start}T00:00:00Z and startDateTime le {end}T00:00:00Z"
            + "&$orderby=startDateTime desc")


def list_items(source: dict, text: str) -> list[Item]:
    data = json.loads(text)
    words = [w.lower() for w in source.get("boards") or []]
    base = API.format(tenant=source["tenant"].lower())
    items: list[Item] = []
    seen: set[int] = set()
    for event in data.get("value") or []:
        board = event.get("categoryName") or event.get("eventCategoryName") or ""
        name = event.get("eventName") or ""
        if words and not any(w in f"{board} {name}".lower() for w in words):
            continue
        day = (event.get("startDateTime") or event.get("eventDate") or "")[:10] or None
        for f in event.get("publishedFiles") or []:
            doc_type = KINDS.get((f.get("type") or "").strip().lower())
            file_id = f.get("fileId")
            if not doc_type or not file_id or file_id in seen:
                continue
            if doc_type == "packet" and not source.get("packets"):
                continue
            seen.add(file_id)
            title = " ".join((f.get("name") or f"{name} {f.get('type')}").split())
            items.append(Item(source["id"], f"{base}/Meetings/GetMeetingFileStream(fileId={file_id},plainText=false)",
                              title, board or name, day, doc_type))
    return items


def next_page(text: str, source: dict | None = None) -> str | None:
    """The portal hands out 15 meetings at a time and says where the next 15 are."""
    try:
        return json.loads(text).get("@odata.nextLink") or None
    except ValueError:
        return None


list_items.page_url = page_url
list_items.next_page = next_page
