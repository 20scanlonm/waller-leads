"""One document a collector found: an agenda, a packet, minutes or a notice."""

from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass, field


@dataclass
class Item:
    source_id: str
    url: str                      # where the document itself lives
    title: str                    # what the site calls it
    board: str = ""               # which board or committee
    meeting_date: str | None = None   # YYYY-MM-DD when the site gives one
    doc_type: str = "agenda"      # agenda, minutes, packet, notice
    extra: dict = field(default_factory=dict)

    @property
    def id(self) -> str:
        """Stable id: the same document always gets the same id, so we can tell what's new."""
        return hashlib.sha1(f"{self.source_id}|{self.url}".encode()).hexdigest()[:16]

    def to_dict(self) -> dict:
        data = asdict(self)
        data["id"] = self.id
        return data
