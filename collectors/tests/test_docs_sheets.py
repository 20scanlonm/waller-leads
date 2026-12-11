import io

import openpyxl

from wl import docs


def _xlsx(rows):
    wb = openpyxl.Workbook()
    for r in rows:
        wb.active.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_a_small_spreadsheet_is_read_whole():
    content = _xlsx([["County", "Applicant", "Project", "Award"], ["Erie", "Somebody", "Library", 1000000]])
    text, facts = docs.extract(content, "application/octet-stream")
    assert facts["kind"] == "spreadsheet" and facts["rows"] == 2
    assert "Erie | Somebody | Library | 1000000" in text


def test_a_big_statewide_sheet_keeps_only_the_watched_counties(monkeypatch):
    monkeypatch.setattr(docs, "BIG_SHEET_ROWS", 3)
    rows = [["County", "Applicant", "Project"], ["Erie", "A", "x"], ["Butler", "Holy Sepulcher", "School addition"],
            ["Philadelphia", "B", "y"], ["Washington", "C", "Community center"]]
    text, total, kept = docs.sheet_text(_xlsx(rows), counties={"Butler", "Washington"})
    assert total == 5 and kept == 3
    assert "Holy Sepulcher" in text and "Community center" in text and "Philadelphia" not in text


def test_a_word_file_is_not_taken_for_a_spreadsheet():
    # A .docx is a zip too, but without xl/workbook.xml.
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", "<w:document/>")
    assert not docs._is_spreadsheet(buf.getvalue(), "")
