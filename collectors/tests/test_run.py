import json
from pathlib import Path

import wl.run as run

FIX = Path(__file__).parent / "fixtures"


class FakeResp:
    def __init__(self, text, ctype="text/html", url="https://x"):
        self.text = text
        self.content = text.encode()
        self.headers = {"Content-Type": ctype}
        self.url = url


class FakeFetcher:
    def __init__(self):
        self.calls = []

    def get(self, url):
        self.calls.append(url)
        if url.endswith("/AgendaCenter"):
            return FakeResp((FIX / "agenda_center.html").read_text())
        return FakeResp("<html><body><p>Holy Sepulcher School building addition land development</p></body></html>", url=url)


def test_first_run_saves_2026_items_and_second_run_finds_nothing_new(tmp_path, monkeypatch):
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")
    monkeypatch.setattr(run, "STATE", tmp_path / "state")
    src = {"id": "butler", "name": "Butler", "url": "https://butlercountypa.gov/AgendaCenter",
           "platform": "agenda_center", "boards": ["planning"], "county": "Butler", "state": "PA"}
    seen = set()
    f = FakeFetcher()
    r1 = run.run_source(src, f, seen, list_only=False)
    assert r1["found"] == 4          # 3 agendas + 1 minutes
    assert r1["downloaded"] == 3     # the Dec 2025 agenda is before EARLIEST
    lines = (tmp_path / "data/items/butler.jsonl").read_text().splitlines()
    rec = json.loads(lines[0])
    assert rec["county"] == "Butler" and rec["text_file"].startswith("data/text/butler/")
    assert "Holy Sepulcher" in (tmp_path / rec["text_file"]).read_text()
    r2 = run.run_source(src, FakeFetcher(), seen, list_only=False)
    assert r2["new"] == 0 and r2["downloaded"] == 0


def test_page_watch_text_is_saved_without_downloading(tmp_path, monkeypatch):
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")

    class PageFetcher:
        calls = []

        def get(self, url):
            self.calls.append(url)
            return FakeResp('<div id="moduleContent"><h2>Porsche Dealership Land Development Plan</h2>'
                            '<p>Plan will be reviewed by Planning Commission on Thursday, December 10, 2026</p></div>')

    src = {"id": "peters", "name": "Peters", "url": "https://peterstownship.com/525", "platform": "page_watch",
           "selector": "#moduleContent"}
    f = PageFetcher()
    r = run.run_source(src, f, set(), list_only=False)
    assert r["new"] == 1 and f.calls == ["https://peterstownship.com/525"]
    rec = json.loads((tmp_path / "data/items/peters.jsonl").read_text())
    assert "text" not in rec["extra"] and "Porsche" in (tmp_path / rec["text_file"]).read_text()


# Dated meeting pages: boards that give each meeting its own page, named by date (Pittsburgh's zoning board).
from datetime import date

import requests


def test_dated_urls_walks_one_weekday_through_the_window():
    dp = {"url": "https://x/ZBA-{Month}-{day}-{year}", "weekday": "thursday", "weeks_back": 2, "weeks_ahead": 1,
          "first_weeks_back": 4}
    today = date(2026, 12, 11)  # a Friday
    later = run.dated_urls(dp, first_run=False, today=today)
    assert [u for _, u in later] == ["https://x/ZBA-December-3-2026", "https://x/ZBA-December-10-2026",
                                     "https://x/ZBA-December-17-2026"]
    first = run.dated_urls(dp, first_run=True, today=today)
    assert first[0][1] == "https://x/ZBA-November-19-2026" and len(first) == 5


class DatedFetcher:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url):
        if url not in self.pages:
            resp = requests.Response()
            resp.status_code = 404
            raise requests.HTTPError("404", response=resp)
        return FakeResp(self.pages[url], url=url)


def test_dated_pages_skip_missing_days_and_date_each_document(monkeypatch):
    monkeypatch.setattr(run, "dated_urls", lambda dp, first_run, today=None: [
        (date(2026, 12, 3), "https://x/pc/ZBA-December-3-2026"), (date(2026, 12, 10), "https://x/pc/ZBA-December-10-2026")])
    src = {"id": "zba", "url": "https://x/ZBA-Agendas", "platform": "linked_docs", "link_href": r"agenda\.pdf",
           "dated_pages": {"url": "https://x/pc/ZBA-{Month}-{day}-{year}", "weekday": "thursday"}}
    page = '<a href="/files/hearing-agenda.pdf">Download PDF</a><a href="/files/big-request.pdf">Download PDF</a>'
    items = run.list_source(src, DatedFetcher({"https://x/pc/ZBA-December-3-2026": page}), first_run=False)
    assert [(it.url, it.meeting_date) for it in items] == [("https://x/files/hearing-agenda.pdf", "2026-12-03")]


def test_dated_pages_with_no_page_at_all_is_an_error(monkeypatch):
    monkeypatch.setattr(run, "dated_urls", lambda dp, first_run, today=None: [(date(2026, 12, 3), "https://x/a")])
    src = {"id": "zba", "url": "https://x", "platform": "linked_docs",
           "dated_pages": {"url": "https://x/{Month}", "weekday": "thursday"}}
    try:
        run.list_source(src, DatedFetcher({}), first_run=False)
    except RuntimeError as err:
        assert "no meeting pages" in str(err)
    else:
        raise AssertionError("expected an error")


def test_documents_the_page_no_longer_links_are_listed_too():
    src = {"id": "beaver", "url": "https://x/page", "platform": "linked_docs", "name": "Beaver",
           "documents": [{"url": "https://x/old-agenda.pdf", "title": "March 2026 Agenda", "date": "2026-03"}]}
    items = run.list_source(src, DatedFetcher({"https://x/page": '<a href="/now.pdf">December Agenda</a>'}), first_run=True)
    assert [(it.url, it.meeting_date) for it in items] == [("https://x/now.pdf", None), ("https://x/old-agenda.pdf", "2026-03")]


def test_only_a_few_new_sources_start_each_run(tmp_path, monkeypatch):
    import yaml
    monkeypatch.setattr(run, "ROOT", tmp_path)
    monkeypatch.setattr(run, "DATA", tmp_path / "data")
    monkeypatch.setattr(run, "STATE", tmp_path / "state")
    (tmp_path / "state").mkdir()
    srcs = [{"id": f"t{i}", "name": f"Town {i}", "platform": "linked_docs", "url": "https://x"} for i in range(5)]
    (tmp_path / "sources.yaml").write_text(yaml.safe_dump({"sources": srcs}))
    monkeypatch.setattr(run, "SOURCES", tmp_path / "sources.yaml")
    (tmp_path / "state/seen.json").write_text(json.dumps({"t0": ["old"]}))
    ran = []
    monkeypatch.setattr(run, "run_source", lambda src, *a, **k: ran.append(src["id"]) or
                        {"found": 1, "new": 0, "downloaded": 0, "needs_ocr": 0})
    monkeypatch.setattr(run, "retry_unread", lambda *a, **k: 0)
    monkeypatch.setattr(run, "NEW_SOURCES_PER_RUN", 2)
    run.main([])
    assert ran == ["t0", "t1", "t2"]          # the known town, then two new ones
    seen = json.loads((tmp_path / "state/seen.json").read_text())
    assert "t3" not in seen and "t4" not in seen  # still new next run
    run.main(["--only", "t4"])
    assert ran[-1] == "t4"                     # a single-source run is never held back


def test_pages_from_lists_the_files_on_each_years_page():
    from datetime import date as _d
    yr = _d.today().year
    pages = {
        "https://t.example/agendas": f'<a href="?SEC=1">{yr} Agendas</a><a href="?SEC=2">{yr} Minutes</a>'
                                      f'<a href="?SEC=9">{yr - 1} Agendas</a>',
        "https://t.example/agendas?SEC=1": f'<a href="&#xA; /up/BOS_{yr}-03-02.pdf">March 2, {yr} BOS Order of Business</a>',
        "https://t.example/agendas?SEC=2": f'<a href="/up/min.pdf">April 6, {yr} Minutes</a>',
    }

    class F:
        def get(self, url):
            r = type("R", (), {})()
            r.text, r.url = pages[url], url
            return r

    src = {"id": "ohio", "name": "Ohio Twp", "platform": "linked_docs", "url": "https://t.example/agendas",
           "pages_from": "{year} (agendas|minutes)", "link_href": r"\.pdf"}
    items = run.list_source(src, F(), first_run=True)
    assert sorted(i.url for i in items) == ["https://t.example/up/BOS_%d-03-02.pdf" % yr, "https://t.example/up/min.pdf"]
