from pathlib import Path

from wl.docs import extract
from wl.platforms import PLATFORMS

FIX = Path(__file__).parent / "fixtures"


def test_agenda_center_keeps_only_chosen_boards_and_reads_dates():
    src = {"id": "butler", "url": "https://butlercountypa.gov/AgendaCenter", "boards": ["planning"]}
    items = PLATFORMS["agenda_center"](src, (FIX / "agenda_center.html").read_text())
    agendas = [i for i in items if i.doc_type == "agenda"]
    assert [i.meeting_date for i in agendas] == ["2026-11-18", "2026-01-21", "2025-12-17"]
    assert all(i.board == "Planning" for i in items)
    assert agendas[0].url == "https://butlercountypa.gov/AgendaCenter/ViewFile/Agenda/_11182026-748"
    minutes = [i for i in items if i.doc_type == "minutes"]
    assert len(minutes) == 1 and minutes[0].meeting_date == "2026-11-18"


def test_agenda_center_no_board_filter_keeps_all_and_dedupes():
    src = {"id": "butler", "url": "https://butlercountypa.gov/AgendaCenter"}
    items = PLATFORMS["agenda_center"](src, (FIX / "agenda_center.html").read_text())
    assert len([i for i in items if i.doc_type == "agenda"]) == 4
    assert len({i.id for i in items}) == len(items)


def test_linked_docs_beaver_picks_the_agenda_only():
    src = {"id": "beaver", "name": "Beaver County Planning Commission",
           "url": "https://beavercountypa.gov/departments/planning-commission/x",
           "link_text": "(meeting|agenda)", "link_href": "\\.pdf",
           "skip_text": "(dates|notice|template|application|map|plan$|presentation)"}
    items = PLATFORMS["linked_docs"](src, (FIX / "linked_docs_beaver.html").read_text())
    assert [i.title for i in items] == ["November 2026 Meeting"]
    assert items[0].meeting_date == "2026-11"
    assert items[0].url.startswith("https://beavercountypa.gov/getmedia/")


def test_linked_docs_greene_agendas_and_minutes():
    src = {"id": "greene", "url": "https://greenecountypa.gov/Board-Planning-Commission-Board",
           "link_text": "(agenda|minutes)", "link_href": "/resources/"}
    items = PLATFORMS["linked_docs"](src, (FIX / "linked_docs_greene.html").read_text())
    assert [(i.title, i.doc_type, i.meeting_date) for i in items] == [
        ("February 2026 Agenda", "agenda", "2026-02"),
        ("September 2026 Agenda", "agenda", "2026-09"),
        ("GCPC September 2026 Minutes", "minutes", "2026-09"),
    ]


def test_extract_html_and_unknown():
    text, facts = extract(b"<html><body><nav>menu</nav><p>Holy Sepulcher School addition</p></body></html>", "text/html")
    assert "Holy Sepulcher" in text and "menu" not in text and facts["kind"] == "html"
    text, facts = extract(b"\x00\x01", "application/octet-stream")
    assert text == "" and "error" in facts


def test_signed_minutes_row_is_minutes_and_images_need_ocr():
    html = ('<div id="cat3"><h2>Board of Supervisors</h2></div><div id="category-panel-3"><table>'
            '<tr class="catAgendaRow"><td><h3 id="_11202026-1"></h3>'
            '<a href="/AgendaCenter/ViewFile/Agenda/_11202026-1">11.4.2026 BOS WS Signed Meeting Minutes</a></td></tr>'
            '</table></div>')
    items = PLATFORMS["agenda_center"]({"id": "m", "url": "https://x/AgendaCenter"}, html)
    assert items[0].doc_type == "minutes"
    assert extract(b"\xff\xd8\xff", "image/jpeg")[1]["needs_ocr"] is True
    assert extract(b"PK\x03\x04", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")[1]["needs_conversion"]


def test_page_watch_splits_rows_and_reads_full_dates():
    html = """<main><table>
      <tr><th>Meeting</th><th>Description</th></tr>
      <tr><td>City Council Public Hearing November 30, 2026 2.30 PM</td>
          <td>Zoning Map Amendment, Council Bill 2026-1011 to rezone 1070 Banksville Ave.
              <a href="/files/notice.pdf">Notice</a></td></tr>
    </table></main>"""
    src = {"id": "pgh", "name": "Pittsburgh", "url": "https://www.pittsburghpa.gov/x", "split": "tr"}
    items = PLATFORMS["page_watch"](src, html)
    assert len(items) == 1
    it = items[0]
    assert it.meeting_date == "2026-11-30"
    assert "Banksville" in it.extra["text"]
    assert it.extra["links"][0]["url"] == "https://www.pittsburghpa.gov/files/notice.pdf"


def test_page_watch_whole_page_changes_make_a_new_item():
    src = {"id": "peters", "url": "https://peterstownship.com/525", "selector": "#moduleContent"}
    a = PLATFORMS["page_watch"](src, '<div id="moduleContent"><h2>Porsche Dealership Land Development Plan</h2><p>Plan will be reviewed by Planning Commission on Thursday, December 10, 2026</p></div>')
    b = PLATFORMS["page_watch"](src, '<div id="moduleContent"><h2>Porsche Dealership Land Development Plan</h2><p>Plan will be reviewed by Planning Commission on Thursday, January 14, 2027</p></div>')
    assert a[0].id != b[0].id and a[0].meeting_date == "2026-12-10"


def test_table_links_reads_board_and_date_from_the_row():
    from wl.platforms.table_links import list_items
    html = """<table>
      <tr><td>Board of Supervisors - Regular Meeting</td><td>12/10/2026</td><td><a href="/agenda/c/c/meeting/details/879">Details</a> <a href="/ical/879">ICal</a></td></tr>
      <tr><td>General Authority Board of Directors</td><td>10/27/2026</td><td><a href="/agenda/c/c/meeting/details/884">Details</a></td></tr>
      <tr><td>Planning Advisory Commission Meeting</td><td>12/07/2026</td><td><a href="/agenda/c/c/meeting/details/909">Details</a></td></tr>
    </table>"""
    src = {"id": "cranberry-twp", "name": "Cranberry", "url": "https://agenda.example.org/agenda/c/c/meeting/list",
           "link_href": "meeting/details/", "boards": ["planning advisory", "supervisors - regular"]}
    items = list_items(src, html)
    assert [(i.url.rsplit("/", 1)[-1], i.meeting_date) for i in items] == [("879", "2026-12-10"), ("909", "2026-12-07")]
    assert "Planning Advisory" in items[1].title and "Details" not in items[1].title
