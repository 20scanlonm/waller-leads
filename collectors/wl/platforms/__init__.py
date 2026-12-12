"""One module per kind of website. Each has list_items(source, html) -> list[Item] and needs no network.

A reader whose documents sit behind a feed, not on the page a person opens, can also give page_url(source): the
address the collector should load in place of the source's "url", and next_page(text, source): where the feed's
next page is, if it has one (see civic_clerk, dep_permits)."""

from .agenda_center import list_items as agenda_center
from .civic_clerk import list_items as civic_clerk
from .dep_permits import list_items as dep_permits
from .linked_docs import list_items as linked_docs
from .page_watch import list_items as page_watch
from .table_links import list_items as table_links

PLATFORMS = {
    "agenda_center": agenda_center,
    "civic_clerk": civic_clerk,
    "dep_permits": dep_permits,
    "linked_docs": linked_docs,
    "page_watch": page_watch,
    "table_links": table_links,
}
