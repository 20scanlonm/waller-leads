"""One module per kind of website. Each has list_items(source, html) -> list[Item] and needs no network."""

from .agenda_center import list_items as agenda_center
from .linked_docs import list_items as linked_docs
from .page_watch import list_items as page_watch
from .table_links import list_items as table_links

PLATFORMS = {
    "agenda_center": agenda_center,
    "linked_docs": linked_docs,
    "page_watch": page_watch,
    "table_links": table_links,
}
