"""Pages that describe projects in the page itself, such as Peters Township's "Plans Under Review"
or Pittsburgh's planning notices table.

Without "split", the whole page is one item, and a new item is saved each time its words change.
With "split" (a CSS selector, such as "tr"), each matching piece is its own item, so a new
notice shows up on its own. The words are saved directly; links on the page ride along in
extra["links"] so plan sets can be opened later without downloading them now.
"""

from __future__ import annotations

import hashlib
import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..item import Item
from .linked_docs import guess_date

MIN_WORDS = 6


def _clean(text: str) -> str:
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


def _links(node, base: str) -> list[dict]:
    out = []
    for a in node.find_all("a", href=True):
        href = a["href"]
        if href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        out.append({"text": " ".join(a.get_text(" ").split())[:120], "url": urljoin(base, href)})
    return out


def list_items(source: dict, html: str) -> list[Item]:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "nav", "header", "footer", "noscript"]):
        tag.decompose()
    area = None
    for sel in [source.get("selector"), "#moduleContent", ".fr-view", "main", "article", "body"]:
        if sel:
            area = soup.select_one(sel)
            if area:
                break
    if area is None:
        return []
    pieces = area.select(source["split"]) if source.get("split") else [area]
    skip = re.compile(source["skip_text"], re.I) if source.get("skip_text") else None
    items: list[Item] = []
    for node in pieces:
        text = _clean(node.get_text("\n"))
        if len(text.split()) < MIN_WORDS or (skip and skip.search(text)):
            continue
        digest = hashlib.sha1(text.encode()).hexdigest()[:12]
        first = text.splitlines()[0][:120]
        item = Item(source["id"], f"{source['url']}#v-{digest}", first, source.get("name", ""),
                    guess_date(text[:300]), source.get("doc_type", "notice"),
                    {"text": text, "links": _links(node, source["url"])})
        items.append(item)
    return items
