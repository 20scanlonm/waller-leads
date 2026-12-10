"""CivicPlus "Agenda Center" pages (any site whose agenda page ends in /AgendaCenter).

Butler County, Middlesex, Cecil and Morgantown all use it. The page has one panel per board
(div#category-panel-N, with the board's name in #catN h2) and one table row per meeting
(tr.catAgendaRow). A row's heading id is _MMDDYYYY-NNN, its agenda link is
/AgendaCenter/ViewFile/Agenda/_MMDDYYYY-NNN, and minutes, when posted, are /ViewFile/Minutes/...
"""

from __future__ import annotations

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..item import Item

ROW_ID = re.compile(r"_(\d{2})(\d{2})(\d{4})-(\d+)")


def _board_names(soup: BeautifulSoup) -> dict[str, str]:
    names: dict[str, str] = {}
    for el in soup.select("[id^=cat]"):
        m = re.fullmatch(r"cat(\d+)", el.get("id", ""))
        if not m:
            continue
        h = el if el.name == "h2" else el.find("h2")
        if h:
            names[m.group(1)] = " ".join(h.get_text(" ").split())
    return names


def _wanted(board: str, words: list[str]) -> bool:
    if not words:
        return True
    low = board.lower()
    return any(w.lower() in low for w in words)


def _date(row_key: str) -> str | None:
    m = ROW_ID.search(row_key)
    if not m:
        return None
    mm, dd, yyyy = m.group(1), m.group(2), m.group(3)
    return f"{yyyy}-{mm}-{dd}"


def _rows(container, board: str, source: dict, base: str) -> list[Item]:
    items: list[Item] = []
    for row in container.select("tr.catAgendaRow"):
        agenda = row.select_one("a[href*='/ViewFile/Agenda/']")
        if not agenda:
            continue
        href = agenda.get("href", "")
        title = " ".join(agenda.get_text(" ").split())
        if title.lower() in ("", "agenda", "download"):
            title = f"{board} agenda"
        date = _date(href)
        agenda_url = urljoin(base, href.split("?")[0])
        # Some towns post signed minutes as their own row; call those minutes.
        kind = "minutes" if re.search(r"\bminutes\b", title, re.I) else "agenda"
        items.append(Item(source["id"], agenda_url, title, board, date, kind))
        minutes = row.select_one("a[href*='/ViewFile/Minutes/']")
        if minutes:
            items.append(Item(source["id"], urljoin(base, minutes["href"].split("?")[0]),
                              f"{title} minutes", board, date, "minutes"))
    return items


def list_items(source: dict, html: str) -> list[Item]:
    soup = BeautifulSoup(html, "html.parser")
    base = source["url"]
    words = source.get("boards") or []
    names = _board_names(soup)
    items: list[Item] = []
    panels = soup.select("[id^=category-panel-]")
    if panels:
        for panel in panels:
            num = panel["id"].rsplit("-", 1)[-1]
            board = names.get(num, f"Board {num}")
            if _wanted(board, words):
                items.extend(_rows(panel, board, source, base))
    else:
        # A search-results page has rows but no panels; keep every row.
        items.extend(_rows(soup, "", source, base))
    # The same agenda can be linked twice in a row; keep one of each.
    seen: set[str] = set()
    unique = []
    for it in items:
        if it.id not in seen:
            seen.add(it.id)
            unique.append(it)
    return unique
