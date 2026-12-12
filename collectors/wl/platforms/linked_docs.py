"""Any page that simply links to agenda files (Beaver County, Greene County and many small towns).

The source picks which links count with regular expressions on the link's words
(link_text) and its address (link_href), and drops some with skip_text. When a link only says "View" or "Copy
document link", the file's own name becomes the title.
"""

from __future__ import annotations

import re
from datetime import datetime
from urllib.parse import unquote, urljoin

from bs4 import BeautifulSoup

from ..item import Item

MONTHS = "january february march april may june july august september october november december".split()
# Month names, long or short: "December", "Dec", "Sept".
MONTH = (r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|"
         r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
MONTH_YEAR = re.compile(r"\b" + MONTH + r"[\s,_-]*((?:19|20)\d{2})\b", re.I)
FULL_DATE = re.compile(r"\b" + MONTH + r"\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b", re.I)
# The same mark must sit between all three numbers, so a folder and a file name ("09/7-28-26") can't blend into a date.
NUMERIC = re.compile(r"(?<!\d)(\d{1,2})([-./])(\d{1,2})\2((?:19|20)\d{2})(?!\d)")
COMPACT = re.compile(r"(?<!\d)(\d{2})()(\d{2})(20\d{2})(?!\d)")            # 12152026
SHORT_YEAR = re.compile(r"(?<!\d)(\d{1,2})([-./])(\d{1,2})\2(\d{2})(?!\d)")   # 10-7-26
# The year first, then words, then the month and day: "2026-Council-Minutes-Jan-5" (City of Butler).
YEAR_FIRST = re.compile(r"(?<!\d)(20\d{2})[-_ ](?:[a-z]+[-_ ]){0,4}?" + MONTH + r"[-_ .]+(\d{1,2})(?!\d)", re.I)
ISO = re.compile(r"(?<!\d)(20\d{2})([-_.])(\d{1,2})\2(\d{1,2})(?!\d)")            # 2026-12-10 (Pittsburgh's files)
# Words on a link that say nothing about the document, so its file name is the better title.
EMPTY_LABEL = re.compile(r"^(copy document link|view|view (the )?(agenda|minutes|file|document|pdf)|download|click here|"
                         r"here|pdf|read more|open)$", re.I)


def _month(word: str) -> int:
    return [m[:3] for m in MONTHS].index(word.lower()[:3]) + 1


def _day(year: int, month: int, day: int) -> str | None:
    try:
        return datetime(year, month, day).date().isoformat()
    except ValueError:
        return None


def guess_date(text: str, loose: bool = True) -> str | None:
    """Pull a meeting date out of a link's words or file name, if there is one.

    Tries the clearest spellings first: "December 8, 2026", then 12-08-2026, then the same two inside a file name
    (December-8-2026, 12082026), then 12-8-26, and last a bare month and year ("January2026" gives 2026-01).
    With loose=False only four-digit years count; that's for whole addresses, where folder names look like dates."""
    spaced = re.sub(r"[-_+]|%20", " ", text)
    for candidate in (text, spaced):
        m = FULL_DATE.search(candidate)
        if m and (found := _day(int(m.group(3)), _month(m.group(1)), int(m.group(2)))):
            return found
        if candidate is text:
            m = NUMERIC.search(text)
            if m and (found := _day(int(m.group(4)), int(m.group(1)), int(m.group(3)))):
                return found
    m = ISO.search(text)
    if m and (found := _day(int(m.group(1)), int(m.group(3)), int(m.group(4)))):
        return found
    for pattern, century in ((COMPACT, 0), (SHORT_YEAR, 2000)) if loose else ():
        for m in pattern.finditer(text):
            if found := _day(int(m.group(4)) + century, int(m.group(1)), int(m.group(3))):
                return found
    m = YEAR_FIRST.search(text)
    if m and (found := _day(int(m.group(1)), _month(m.group(2)), int(m.group(3)))):
        return found
    m = MONTH_YEAR.search(spaced)
    if m:
        return f"{m.group(2)}-{_month(m.group(1)):02d}"
    return None


def link_date(label: str, href: str) -> str | None:
    """A link's date: from its words and the file's own name first, then (four-digit years only) the whole address."""
    path = unquote(href.split("?")[0])
    return guess_date(f"{label} {path.rstrip('/').rsplit('/', 1)[-1]}") or guess_date(path, loose=False)


def file_title(href: str) -> str:
    """A readable title from a file's name: "Planning-Commission-Agenda-12-02-2026.pdf" -> "Planning Commission Agenda 12-02-2026"."""
    name = unquote(href.split("?")[0].rstrip("/").rsplit("/", 1)[-1])
    name = re.sub(r"\.(pdf|docx?|jpe?g|png|html?)$", "", name, flags=re.I)
    name = re.sub(r"(?<=[A-Za-z])[-_+]+|[-_+]+(?=[A-Za-z])", " ", name)   # keep the dashes inside 12-02-2026
    return " ".join(name.split())


def list_items(source: dict, html: str) -> list[Item]:
    soup = BeautifulSoup(html, "html.parser")
    want_text = re.compile(source.get("link_text", "."), re.I)
    want_href = re.compile(source.get("link_href", "."), re.I)
    skip = re.compile(source["skip_text"], re.I) if source.get("skip_text") else None
    items: list[Item] = []
    seen: set[str] = set()
    # A page can say what its relative links are relative to (<base href>); when it does, that wins.
    base_tag = soup.find("base", href=True)
    root = urljoin(source["url"], base_tag["href"]) if base_tag else source["url"]
    for a in soup.find_all("a", href=True):
        text = " ".join(a.get_text(" ").split())
        href = a["href"].strip()   # some sites put a line break before the address
        if href.startswith("#") or not want_href.search(href):
            continue
        label = text or href.rsplit("/", 1)[-1]
        if not want_text.search(label + " " + href.rsplit("/", 1)[-1]):
            continue
        if skip and skip.search(label):
            continue
        # Some sites add ?t=<time> to a file's address each time it's re-saved; "strip_query: true" keeps one address
        # per file so it isn't read again.
        url = urljoin(root, href.split("?")[0] if source.get("strip_query") else href)
        if url in seen:
            continue
        seen.add(url)
        name = file_title(href)
        title = name if EMPTY_LABEL.match(label) and name else label
        doc_type = "minutes" if re.search(r"minute", f"{label} {name}", re.I) else "agenda"
        items.append(Item(source["id"], url, title, source.get("name", ""),
                          link_date(label, href), doc_type))
    return items
