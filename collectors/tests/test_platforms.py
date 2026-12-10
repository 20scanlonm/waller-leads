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
