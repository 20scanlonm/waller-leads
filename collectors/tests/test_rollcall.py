from wl import rollcall as rc


def test_every_town_in_the_watched_counties_is_listed_once():
    ts = rc.towns()
    assert len(ts) == len({t["key"] for t in ts})
    by_county = {}
    for t in ts:
        by_county[(t["county"], t["state"])] = by_county.get((t["county"], t["state"]), 0) + 1
    assert by_county[("Allegheny", "PA")] == 130 and by_county[("Washington", "PA")] == 66
    assert by_county[("Hancock", "WV")] == 3


def test_towns_already_read_are_recognized_by_name():
    direct = rc.read_directly()
    assert ("Washington", rc.name_key("Cecil")) in direct
    assert ("Allegheny", rc.name_key("Pittsburgh")) in direct
    assert rc.name_key("Upper St. Clair Township") == rc.name_key("Upper Saint Clair")


def test_only_addresses_from_the_search_count():
    seen = {"ambridgeboro.org", "ambridgeboro.org/meetings", "beavercountian.com/story"}
    kept = rc.keep_seen({"website": "https://www.ambridgeboro.org/", "agenda_page": "https://ambridgeboro.org/agendas",
                         "boards": ["Council"]}, seen)
    assert kept["website"] and kept["agenda_page"]  # the agenda page is on a site the search returned
    made_up = rc.keep_seen({"website": "https://ambridge-pa.gov", "agenda_page": "https://ambridge-pa.gov/x",
                            "boards": []}, seen)
    assert made_up["website"] is None and made_up["agenda_page"] is None


def test_status_follows_what_the_page_really_holds():
    site = {"website": "https://x.org"}
    assert rc.status_of(site, {"checked": "ok", "newest_year": 2026, "doc_links": 12}) == "posts agendas"
    assert rc.status_of(site, {"checked": "ok", "newest_year": 2019, "doc_links": 4}) == "agendas, old"
    assert rc.status_of(site, {"checked": "could not open: HTTPError"}) == "website only"
    assert rc.status_of({"website": None}, None) == "no website"


class FakeResp:
    status_code = 200

    def __init__(self, data):
        self._d = data

    def json(self):
        return self._d

    def raise_for_status(self):
        pass


def test_ask_claude_keeps_only_seen_addresses():
    data = {"usage": {"input_tokens": 1000, "output_tokens": 100, "server_tool_use": {"web_search_requests": 1}},
            "content": [{"type": "web_search_tool_result", "content": [{"url": "https://www.moundsvillewv.gov/"}]},
                        {"type": "tool_use", "name": "record_town",
                         "input": {"website": "https://moundsvillewv.gov", "agenda_page": "https://moundsvillewv.gov/agendas",
                                   "boards": ["Planning Commission"]}}]}
    found, cost = rc.ask_claude("key", {"name": "Moundsville", "kind": "city", "county": "Marshall", "state": "WV"},
                                post=lambda *a, **k: FakeResp(data))
    assert found["agenda_page"] == "https://moundsvillewv.gov/agendas" and cost > 0
    assert rc.full_name({"name": "Moundsville", "kind": "city", "state": "WV"}) == "City of Moundsville"
