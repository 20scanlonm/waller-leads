import json

import wl.reader as reader


class FakeResp:
    status_code = 200

    def __init__(self, payload):
        self._p = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._p


def test_call_claude_reads_tool_output_and_cost():
    payload = {"usage": {"input_tokens": 10_000, "output_tokens": 1_000},
               "content": [{"type": "tool_use", "name": "record_projects",
                            "input": {"projects": [{"name": "Holy Sepulcher School building addition",
                                                    "work_type": "addition", "building_use": "school",
                                                    "stage": "concept", "action": "conceptual review",
                                                    "gc_relevant": True, "evidence_quote": "Holy Sepulcher"}]}}]}
    sent = {}

    def post(url, headers, json, timeout):
        sent.update(json)
        return FakeResp(payload)

    projects, cost = reader.call_claude("key", "Source: Middlesex", "text", post=post)
    assert projects[0]["building_use"] == "school"
    assert abs(cost - (10_000 * 0.10 + 1_000 * 0.50) / 1e6) < 1e-12
    assert sent["tool_choice"]["name"] == "record_projects" and sent["model"] == reader.MODEL


def test_chunks_stay_under_the_price_step():
    text = ("para " * 100 + "\n\n") * 1000
    parts = reader.chunks(text, size=50_000)
    assert all(len(p) <= 50_000 for p in parts) and "".join(parts) == text


def test_main_reads_pending_docs_and_respects_the_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(reader, "ROOT", tmp_path)
    monkeypatch.setattr(reader, "DATA", tmp_path / "data")
    monkeypatch.setattr(reader, "STATE", tmp_path / "state")
    (tmp_path / "data/items").mkdir(parents=True)
    (tmp_path / "data/text").mkdir(parents=True)
    recs = []
    for i in range(3):
        (tmp_path / f"data/text/d{i}.txt").write_text("Holy Sepulcher School building addition " * 50)
        recs.append({"id": f"d{i}", "source_id": "mx", "url": f"https://x/{i}", "text_file": f"data/text/d{i}.txt",
                     "meeting_date": f"2026-01-2{i}", "county": "Butler", "state": "PA"})
    (tmp_path / "data/items/mx.jsonl").write_text("".join(json.dumps(r) + "\n" for r in recs))
    calls = []

    def fake_call(key, header, text):
        calls.append(header)
        return [{"name": "Holy Sepulcher", "gc_relevant": True}], 0.01

    monkeypatch.setattr(reader, "call_claude", fake_call)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    monkeypatch.setenv("WL_MAX_USD_PER_RUN", "1")
    assert reader.main([]) == 0
    lines = (tmp_path / "data/mentions/mx.jsonl").read_text().splitlines()
    assert len(lines) == 3 and json.loads(lines[0])["county"] == "Butler"
    # A second run has nothing left to read.
    calls.clear()
    reader.main([])
    assert calls == []


def test_normalize_handles_text_shaped_output():
    good = {"name": "A", "gc_relevant": True}
    assert reader.normalize([good, json.dumps(good), "not json", {"no_name": 1}]) == [good, good]
    assert reader.normalize(json.dumps([good])) == [good]
    assert reader.normalize(json.dumps({"projects": [good]})) == [good]
    assert reader.normalize("garbage") == []


def test_a_spreadsheet_is_cut_between_rows():
    import wl.reader as rd
    rows = "\n".join(f"Project {i} | Applicant {i} | Butler | Somewhere | 1000000 | a long description of the work" for i in range(400))
    parts = rd.chunks(rows, rd.SHEET_CHARS_PER_REQUEST)
    assert len(parts) > 1 and all(len(p) <= rd.SHEET_CHARS_PER_REQUEST for p in parts)
    assert all(line.startswith("Project ") for p in parts for line in p.strip().splitlines())
