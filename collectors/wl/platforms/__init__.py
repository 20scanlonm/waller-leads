"""One module per kind of website. Each has list_items(source, html) -> list[Item] and needs no network."""

from .agenda_center import list_items as agenda_center
from .linked_docs import list_items as linked_docs

PLATFORMS = {
    "agenda_center": agenda_center,
    "linked_docs": linked_docs,
}
