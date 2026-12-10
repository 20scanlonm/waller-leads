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
