from pathlib import Path

import yaml

from wl import match, territory, websweep

SOURCES = Path(__file__).resolve().parents[1] / "sources.yaml"


def test_the_territory_file_has_no_problems():
    assert territory.problems() == []


def test_the_matcher_and_the_news_sweep_read_the_territory_file():
    assert match.TERRITORY == territory.lead_counties()
    assert websweep.COUNTIES == territory.news_counties()
    # Every county the sweep searches is one whose projects are kept.
    assert set(websweep.COUNTIES) <= match.TERRITORY


def test_every_source_sits_in_a_county_that_becomes_leads():
    lead = territory.lead_counties()
    for src in yaml.safe_load(SOURCES.read_text())["sources"]:
        assert src["county"] == "Statewide" or src["county"] in lead, src["id"]


def test_problems_are_caught(tmp_path):
    bad = tmp_path / "territory.yaml"
    bad.write_text("""counties:
  - {name: Washington, state: PA, leads: true}
  - {name: Washington, state: OH, leads: true}
  - {name: Erie, state: PA, news: "Erie"}
""")
    found = territory.problems(bad)
    assert any("Two counties named Washington" in p for p in found)
    assert any("Erie County, PA has a news: line" in p for p in found)
