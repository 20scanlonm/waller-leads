"""The CivicClerk reader, and what the link reader learned for the towns added in December 2026."""

import json
from datetime import date

import pytest

import wl.run as run
from wl.docs import download, first_link
from wl.platforms import PLATFORMS
from wl.platforms.civic_clerk import page_url
from wl.platforms.linked_docs import file_title, guess_date

FEED = {"value": [
    {"id": 872, "eventName": "Planning Commission Meeting", "categoryName": "Planning Commission",
     "startDateTime": "2026-11-09T17:30:00Z",
     "publishedFiles": [
         {"fileId": 4219, "type": "Agenda", "name": "November 9, 2026 Planning Commission Agenda"},
         {"fileId": 4220, "type": "Agenda Packet", "name": "November 2026 Planning Commission Agenda Packet"}]},
    {"id": 854, "eventName": "Township Supervisors Non-legislative Meeting", "categoryName": "Board of Supervisors",
     "startDateTime": "2026-10-20T19:00:00Z",
     "publishedFiles": [
         {"fileId": 4204, "type": "Agenda", "name": "October 2026 NL Agenda "},
         {"fileId": 4215, "type": "Minutes", "name": "October 2026 NL Minutes "}]},
    {"id": 920, "eventName": "Environmental Advisory Committee Meeting", "categoryName": "Environmental Advisory Committee",
     "startDateTime": "2026-12-09T18:00:00Z", "publishedFiles": [{"fileId": 8747, "type": "Agenda", "name": "EAC"}]},
    {"id": 896, "eventName": "Township Supervisors Meeting", "categoryName": "Board of Supervisors",
     "startDateTime": "2027-12-28T19:00:00Z", "publishedFiles": []},
]}
CLERK = {"id": "north-strabane-twp", "tenant": "NORTHSTRABANETOWNSHIPPA", "platform": "civic_clerk",
         "url": "https://www.northstrabanetwp.com/158/Agendas-Minutes", "boards": ["planning", "supervisors", "zoning"]}


def test_civic_clerk_lists_agendas_and_minutes_for_the_chosen_boards():
    items = PLATFORMS["civic_clerk"](CLERK, json.dumps(FEED))
    assert [(i.title, i.board, i.meeting_date, i.doc_type) for i in items] == [
        ("November 9, 2026 Planning Commission Agenda", "Planning Commission", "2026-11-09", "agenda"),
        ("October 2026 NL Agenda", "Board of Supervisors", "2026-10-20", "agenda"),
        ("October 2026 NL Minutes", "Board of Supervisors", "2026-10-20", "minutes"),
    ]
    assert items[0].url == ("https://northstrabanetownshippa.api.civicclerk.com/v1/Meetings/"
                            "GetMeetingFileStream(fileId=4219,plainText=false)")
    # Packets repeat the agenda, so they're left out unless the source asks for them.
    with_packets = PLATFORMS["civic_clerk"](CLERK | {"packets": True}, json.dumps(FEED))
    assert [i.doc_type for i in with_packets] == ["agenda", "packet", "agenda", "minutes"]
    # No board filter keeps every board that published something.
    assert len(PLATFORMS["civic_clerk"](CLERK | {"boards": []}, json.dumps(FEED))) == 4


def test_civic_clerk_asks_the_portal_for_the_past_year_and_the_coming_month():
    url = page_url(CLERK, today=date(2026, 12, 11))
    assert url.startswith("https://northstrabanetownshippa.api.civicclerk.com/v1/Events?$filter=")
    assert "startDateTime ge 2025-11-06T00:00:00Z and startDateTime le 2027-01-10T00:00:00Z" in url
    assert url.endswith("&$orderby=startDateTime desc")


class Resp:
    def __init__(self, url, body, ctype="text/html"):
        self.url, self.text, self.content, self.headers = url, body, body.encode(), {"Content-Type": ctype}


class FakeFetcher:
    def __init__(self, pages):
        self.pages, self.asked = pages, []

    def get(self, url, **kwargs):
        self.asked.append(url)
        return Resp(url, *self.pages[url]) if isinstance(self.pages[url], tuple) else Resp(url, self.pages[url])


def test_the_collector_loads_the_feed_not_the_blank_town_page(tmp_path, monkeypatch):
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")
    feed = page_url(CLERK)
    fetcher = FakeFetcher({feed: json.dumps(FEED)})
    result = run.run_source(CLERK, fetcher, set(), list_only=True)
    assert fetcher.asked == [feed] and result["found"] == 3


def test_a_feed_that_comes_in_pages_is_followed_until_nothing_is_new(tmp_path, monkeypatch):
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")
    first, second, third = page_url(CLERK), "https://portal.example/page2", "https://portal.example/page3"

    def page(file_id, nxt=None):
        body = {"value": [{"eventName": "Planning Commission Meeting", "categoryName": "Planning Commission",
                           "startDateTime": "2026-09-14T17:30:00Z",
                           "publishedFiles": [{"fileId": file_id, "type": "Agenda", "name": f"Agenda {file_id}"}]}]}
        return json.dumps(body | ({"@odata.nextLink": nxt} if nxt else {}))

    pages = {first: page(1, second), second: page(2, third), third: page(3)}
    # First run: every page, since everything is new.
    fetcher = FakeFetcher(pages)
    seen: set[str] = set()
    result = run.run_source(CLERK, fetcher, seen, list_only=True)
    assert fetcher.asked == [first, second, third] and result["found"] == 3 and len(seen) == 3
    # Later runs stop at the first page that holds nothing new.
    fetcher = FakeFetcher(pages)
    result = run.run_source(CLERK, fetcher, seen, list_only=True)
    assert fetcher.asked == [first, second] and result["new"] == 0


def test_year_in_an_address_follows_the_calendar(tmp_path, monkeypatch):
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")
    src = {"id": "nf", "platform": "linked_docs", "url": "https://northfranklin.org/{year}-meeting-minutes/"}
    this_year = f"https://northfranklin.org/{date.today().year}-meeting-minutes/"
    fetcher = FakeFetcher({this_year: "<a href='/wp-content/uploads/x.pdf'>01/13/2026</a>"})
    run.run_source(src, fetcher, set(), list_only=True)
    assert fetcher.asked == [this_year]


@pytest.mark.parametrize("text, want", [
    ("Regular Meeting Minutes - July 22, 2026", "2026-07-22"),
    ("View https://mtlebanon.org/wp-content/uploads/2026/12/Planning-12152026A.pdf", "2026-12-15"),
    ("View Agenda https://scott-twp.com/wp-content/uploads/2026/12/Planning-Commission-Agenda-12-02-2026.pdf", "2026-12-02"),
    ("View Minutes https://scott-twp.com/wp-content/uploads/2026/10/pc-10-7-26-minutes.pdf", "2026-10-07"),
    ("January https://bridgevilleboro.com/wp-content/uploads/2026/01/Planning-Commission-Agenda-January2026.pdf", "2026-01"),
    ("Agenda http://northfranklin.org/wp-content/uploads/2026/12/Agenda-December-8-2026.pdf", "2026-12-08"),
    ("Copy document link Documents/Agenda and Minutes/2026/Minutes/8.20.26 PLC Regular Meeting Minutes.pdf", "2026-08-20"),
    ("Sept 24, 2025 reg PC mtg", "2025-09-24"),
    ("November 2026 Meeting /getmedia/abc/Agenda.pdf", "2026-11"),
    # The upload folder's year and month are not a meeting date, and neither is a budget year.
    ("2026 Budget https://bridgevilleboro.com/wp-content/uploads/2025/11/2026-Budget.pdf", None),
    ("Mayor's report 2026", None),
])
def test_dates_are_read_from_links_and_file_names(text, want):
    assert guess_date(text) == want


def test_a_folder_name_never_blends_into_a_date():
    from wl.platforms.linked_docs import link_date
    # uploads/2026/09/ is when the file was posted. The meeting was July 28.
    assert link_date("View Minutes", "https://scott-twp.com/wp-content/uploads/2026/09/7-28-26-Stamped-Minutes.pdf") == "2026-07-28"
    assert link_date("View Agenda", "https://scott-twp.com/wp-content/uploads/2026/09/Agenda-9-8-2026-1.pdf") == "2026-09-08"
    # Nothing in the words or the file name: a four-digit date elsewhere in the address still counts, a short one doesn't.
    assert link_date("View", "https://example.org/meetings/11-12-2026/agenda.pdf") == "2026-11-12"
    assert link_date("View", "https://example.org/wp-content/uploads/2026/09/7/agenda.pdf") is None
    assert guess_date("09/7-28-26") == "2026-07-28"


def test_a_link_that_only_says_view_takes_its_title_from_the_file():
    html = """<base href="https://www.twpusc.org/">
      <a href="Documents/Agenda and Minutes/2026/Agenda/Agenda 12.17.2026 - Regular Meeting.pdf?t=202612091538230">Copy document link</a>
      <a href="Documents/Agenda and Minutes/2026/Minutes/8.20.26 PLC Regular Meeting Minutes.pdf?t=1">Copy document link</a>
      <a href="Documents/Agenda and Minutes/2026/Agenda/Agenda 12.17.2026 - Regular Meeting.pdf?t=999">Copy document link</a>
      <a href="Documents/Community/Ad_Kit_Nov2026.pdf">Ad Kit 2027</a>"""
    src = {"id": "usc", "name": "USC", "url": "https://www.twpusc.org/government/boards_commissions/planning_commission/index.php",
           "link_href": "Agenda and Minutes/.*\\.pdf", "strip_query": True}
    items = PLATFORMS["linked_docs"](src, html)
    assert [(i.title, i.doc_type, i.meeting_date) for i in items] == [
        ("Agenda 12.17.2026 - Regular Meeting", "agenda", "2026-12-17"),
        ("8.20.26 PLC Regular Meeting Minutes", "minutes", "2026-08-20"),
    ]
    # <base href> decides where relative links point, and a re-saved file (?t=...) is still one document.
    assert items[0].url == "https://www.twpusc.org/Documents/Agenda and Minutes/2026/Agenda/Agenda 12.17.2026 - Regular Meeting.pdf"
    assert file_title("https://scott-twp.com/wp-content/uploads/2026/12/Planning-Commission-Agenda-12-02-2026.pdf") == "Planning Commission Agenda 12-02-2026"


def test_a_meeting_page_is_followed_through_to_its_agenda_file():
    page = "https://washingtonpa.us/december-10-2026-regular-meeting-agenda-6-pm/"
    pdf = "https://washingtonpa.us/wp-content/uploads/2026/12/DECEMBER-10-2026-REGULAR-AGENDA-.pdf"
    html = f"""<html><body><a href="/wp-content/uploads/2024/09/Right-to-Know-Form.pdf">Right to Know</a>
               <a href="{pdf}">DECEMBER 10, 2026 REGULAR AGENDA</a></body></html>"""
    assert first_link(html, page, "wp-content/uploads/.*agenda.*\\.pdf") == pdf
    fetcher = FakeFetcher({page: html, pdf: ("<html><body><p>Approve the land development plan for 90 West Chestnut Street.</p></body></html>", "text/html")})
    text, facts = download(fetcher, page, follow="wp-content/uploads/.*agenda.*\\.pdf")
    assert "90 West Chestnut" in text and facts["final_url"] == pdf and facts["via"] == page
    # No matching link: the page itself is read, as before.
    text, facts = download(FakeFetcher({page: "<html><body><p>Meeting moved to Tuesday.</p></body></html>"}), page, follow="agenda.*\\.pdf")
    assert "moved to Tuesday" in text and "via" not in facts
