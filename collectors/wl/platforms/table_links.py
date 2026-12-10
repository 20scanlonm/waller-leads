"""Meeting lists laid out as a table, where each row's link just says "Details" and the row itself holds the board
and the date (Cranberry Township's PROVOX agenda site). Each meeting's details page is saved as the document: it lists
every agenda item by name (PR #LD-24-17 Summerwind, Preliminary Land Development) and the votes.

"link_href" picks the row links; "boards" keeps rows whose words match (by board name).
"""

from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..item import Item
from .linked_docs import guess_date


def list_items(source: dict, html: str) -> list[Item]:
    soup = BeautifulSoup(html, "html.parser")
    want_href = re.compile(source.get("link_href", "."), re.I)
    boards = [re.compile(b, re.I) for b in source.get("boards", [])]
    items: list[Item] = []
    seen: set[str] = set()
    for tr in soup.find_all("tr"):
        a = next((x for x in tr.find_all("a", href=True) if want_href.search(x["href"])), None)
        if not a:
            continue
        row = " ".join(tr.get_text(" ").split())
        if boards and not any(b.search(row) for b in boards):
            continue
        url = urljoin(source["url"], a["href"])
        if url in seen:
            continue
        seen.add(url)
        label = re.sub(r"\b(Details|ICal)\b", "", row).strip(" |")
        items.append(Item(source["id"], url, label, source.get("name", ""), guess_date(row), "agenda"))
    return items
