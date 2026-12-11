from wl import alert


def test_problems_combine_failing_sources_and_failed_steps(tmp_path, monkeypatch):
    monkeypatch.setattr(alert, "STATE", tmp_path)
    (tmp_path / "alerts.md").write_text("- **Cecil Township** has failed 3 runs in a row: found nothing\n")
    found = alert.problems({"STEP_RESEARCH": "failure", "STEP_READER": "success"})
    assert found == ["Cecil Township has failed 3 runs in a row: found nothing",
                     "Researching who's behind the leads failed in today's run."]
    (tmp_path / "alerts.md").write_text("No alerts.\n")
    assert alert.problems({}) == []


def test_failed_checks_are_reported_even_though_every_later_step_is_skipped(tmp_path, monkeypatch):
    monkeypatch.setattr(alert, "STATE", tmp_path)
    (tmp_path / "alerts.md").write_text("No alerts.\n")
    found = alert.problems({"STEP_TESTS": "failure", "STEP_COLLECT": "skipped", "STEP_READER": "skipped"})
    assert len(found) == 1 and "nothing was collected today" in found[0]
