"""Any page that simply links to agenda files (Beaver County, Greene County and many small towns).

The source picks which links count with regular expressions on the link's words
(link_text) and its address (link_href), and drops some with skip_text.
"""

from __future__ import annotations

import re
from datetime import datetime
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..item import Item

MONTHS = "january february march april may june july august september october november december".split()
MONTH_YEAR = re.compile(r"\b(" + "|".join(MONTHS) + r")\b[\s,-]*(\d{4})", re.I)
FULL_DATE = re.compile(r"\b(" + "|".join(MONTHS) + r")\.?\s+(\d{1,2}),?\s+(\d{4})", re.I)
NUMERIC = re.compile(r"\b(\d{1,2})[-./](\d{1,2})[-./](\d{4})\b")
ISO = re.compile(r"(?<!\d)(20\d\d)[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)")


def guess_date(text: str) -> str | None:
    """Pull a meeting date out of a link's words or file name, if there is one."""
    m = FULL_DATE.search(text)
    if m:
        try:
            return datetime(int(m.group(3)), MONTHS.index(m.group(1).lower()) + 1, int(m.group(2))).date().isoformat()
        except ValueError:
            pass
    m = ISO.search(text)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date().isoformat()
        except ValueError:
            pass
    m = NUMERIC.search(text)
    if m:
        try:
            return datetime(int(m.group(3)), int(m.group(1)), int(m.group(2))).date().isoformat()
        except ValueError:
            pass
    m = MONTH_YEAR.search(text.replace("-", " ").replace("_", " "))
    if m:
        return f"{m.group(2)}-{MONTHS.index(m.group(1).lower()) + 1:02d}"
    return None


def list_items(source: dict, html: str) -> list[Item]:
    soup = BeautifulSoup(html, "html.parser")
    want_text = re.compile(source.get("link_text", "."), re.I)
    want_href = re.compile(source.get("link_href", "."), re.I)
    skip = re.compile(source["skip_text"], re.I) if source.get("skip_text") else None
    items: list[Item] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=True):
        text = " ".join(a.get_text(" ").split())
        href = a["href"]
        if href.startswith("#") or not want_href.search(href):
            continue
        label = text or href.rsplit("/", 1)[-1]
        if not want_text.search(label + " " + href.rsplit("/", 1)[-1]):
            continue
        if skip and skip.search(label):
            continue
        url = urljoin(source["url"], href)
        if url in seen:
            continue
        seen.add(url)
        doc_type = "minutes" if re.search(r"minute", label, re.I) else "agenda"
        items.append(Item(source["id"], url, label, source.get("name", ""),
                          guess_date(label + " " + href), doc_type))
    return items
