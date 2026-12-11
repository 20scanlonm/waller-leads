import json

import wl.reader as reader
from wl.trial import lead_line, report, split, tally

PROJECTS = [
    {"name": "A", "sources": ["New Town"], "fit": "Strong", "score": 70},
    {"name": "B", "sources": ["New Town", "Old County"], "fit": "Maybe", "score": 45},
    {"name": "C", "sources": ["Old County"], "fit": "Strong", "score": 80},
    {"name": "D", "sources": ["New Town", "Other New"], "fit": "Long shot", "score": 10},
    {"name": "E", "sources": ["Other New"], "fit": "Maybe", "score": 41},
]
TRIAL = {"New Town", "Other New"}


def test_new_means_no_existing_source_had_it():
    new, known = split(PROJECTS, TRIAL)
    assert [p["name"] for p in new] == ["A", "D", "E"]
    assert [p["name"] for p in known] == ["B"]          # C isn't touched by the trial at all


def test_totals_and_per_source_counts():
    assert tally(PROJECTS, TRIAL) == {"new": 3, "good": 2, "strong": 1, "maybe": 1, "already_known": 1, "already_known_good": 1}
    # D is listed by both trial sources: it is new for each of them, not "already had".
    assert tally(PROJECTS, {"New Town"}, TRIAL) == {"new": 2, "good": 1, "strong": 1, "maybe": 0, "already_known": 1,
                                                  "already_known_good": 1}
    assert tally(PROJECTS, {"Other New"}, TRIAL)["new"] == 2


def test_a_lead_reads_as_a_sentence():
    line = lead_line({"name": "Grace Church addition", "municipality": "North Strabane Township", "county": "Washington",
                      "work_type": "addition", "building_use": "church", "last_seen": "2026-11-04", "fit": "Strong", "score": 72})
    assert line == ("- **Grace Church addition** (North Strabane Township, Washington County). addition, church. "
                    "Last seen 2026-11-04. Strong, 72 points.")
    assert "kind not stated" in lead_line({"name": "X", "work_type": "other", "building_use": "unknown"})


def test_report_lists_the_good_new_leads_best_first(tmp_path, monkeypatch):
    import wl.trial as trial
    monkeypatch.setattr(trial, "DATA", tmp_path / "data")
    monkeypatch.setattr(trial, "STATE", tmp_path / "state")
    sources = [{"id": "new-town", "name": "New Town", "county": "Washington"}, {"id": "other", "name": "Other New"}]
    text, data = report(sources, PROJECTS, 0.1234, listed_only=False)
    assert "**3 new projects, 2 of them good leads**" in text and "AI reading cost $0.12" in text
    assert text.index("**A**") < text.index("**E**") and "**D**" not in text      # long shots aren't listed
    assert data["total"]["new"] == 3 and [p["name"] for p in data["already_known"]] == ["B"]


def test_reader_can_read_one_source_only(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(reader, "ROOT", tmp_path)
    monkeypatch.setattr(reader, "DATA", tmp_path / "data")
    monkeypatch.setattr(reader, "STATE", tmp_path / "state")
    (tmp_path / "data/items").mkdir(parents=True)
    (tmp_path / "data/text").mkdir(parents=True)
    for sid, n in (("aa", 3), ("bb", 2)):
        recs = []
        for i in range(n):
            (tmp_path / f"data/text/{sid}{i}.txt").write_text("Site plan for a new office building. " * 20)
            recs.append({"id": f"{sid}{i}", "source_id": sid, "url": f"https://x/{sid}{i}", "text_file": f"data/text/{sid}{i}.txt"})
        (tmp_path / f"data/items/{sid}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in recs))
    reader.main(["--dry-run"])
    assert capsys.readouterr().out.startswith("5 documents to read")
    reader.main(["--dry-run", "--only", "bb"])
    assert capsys.readouterr().out.startswith("2 documents to read")
