from datetime import date

from wl import research as r


class Resp:
    def __init__(self, data, status=200):
        self._d, self.status_code = data, status

    def json(self):
        return self._d

    def raise_for_status(self):
        pass


PROJECT = {"id": "abc123def456", "keys": ["abc123def456"], "name": "Holy Sepulcher", "fit": "Strong", "score": 80,
           "municipality": "Middlesex Township", "county": "Butler", "state": "PA", "last_seen": "2026-03-18",
           "timeline": [{"date": "2026-03-18", "source": "Butler", "doc_type": "agenda", "action": "approved",
                         "url": "https://butlercountypa.gov/AgendaCenter/ViewFile/Agenda/_03182026-677"}]}


def test_keeps_sourced_items_and_drops_made_up_ones():
    calls = []

    def post(url, headers, json, timeout):
        calls.append(json)
        return Resp({
            "stop_reason": "tool_use",
            "usage": {"input_tokens": 20000, "output_tokens": 800, "server_tool_use": {"web_search_requests": 3}},
            "content": [
                {"type": "web_search_tool_result", "content": [{"url": "https://www.holysepulcher.org/staff/"}]},
                {"type": "tool_use", "name": "save_findings", "id": "t1", "input": {
                    "owner": {"name": "Holy Sepulcher Parish", "kind": "church", "phone": "(724) 586-5022",
                              "source_url": "https://holysepulcher.org/staff"},
                    "people": [
                        {"name": "Fr. Example", "role": "owner", "email": "pastor@holysepulcher.org",
                         "source_url": "https://www.holysepulcher.org/staff/"},
                        {"name": "Made Up", "role": "architect", "source_url": "https://nowhere.example.com/x"},
                    ],
                    "firms": [{"name": "Some Engineers", "role": "civil_engineer", "phone": "call us!",
                               "source_url": "https://butlercountypa.gov/AgendaCenter/ViewFile/Agenda/_03182026-677"}],
                    "news": [], "summary": "Parish owns it."}},
            ]})

    found, cost, dropped = r.research_one("k", PROJECT, post=post)
    assert found["owner"]["name"] == "Holy Sepulcher Parish"
    assert [p["name"] for p in found["people"]] == ["Fr. Example"]
    assert found["people"][0]["email"] == "pastor@holysepulcher.org"
    assert found["firms"][0]["name"] == "Some Engineers" and "phone" not in found["firms"][0]
    assert dropped == 1
    assert abs(cost - (20000 * 0.10 + 800 * 0.50) / 1e6 - 0.03) < 1e-9
    assert calls[0]["tools"][0]["max_uses"] == r.MAX_SEARCHES


def test_summary_is_never_cut_mid_word():
    assert r.whole_words("The owner is St. Anne Parish. Call the office.") == "The owner is St. Anne Parish. Call the office."
    assert r.whole_words(None) == ""
    long = "The owner is St. Anne Parish, and " + "the architect is named on the plan sheet, " * 30
    cut = r.whole_words(long)
    assert len(cut) <= 901 and cut.endswith("…")
    assert long.startswith(cut[:-1])
    assert not cut[:-1].endswith((",", ";", ":", " "))
    # the cut falls between words, not inside one
    assert long[len(cut) - 1] in " ,"


def test_asks_again_when_it_stops_without_saving():
    replies = [
        {"stop_reason": "end_turn", "usage": {}, "content": [{"type": "text", "text": "I found nothing."}]},
        {"stop_reason": "tool_use", "usage": {}, "content": [
            {"type": "tool_use", "name": "save_findings", "id": "t", "input": {"people": [], "firms": [], "news": [],
                                                                              "summary": "Nothing found."}}]},
    ]
    bodies = []

    def post(url, headers, json, timeout):
        bodies.append(json)
        return Resp(replies[len(bodies) - 1])

    found, _, _ = r.research_one("k", PROJECT, post=post)
    assert found["summary"] == "Nothing found."
    assert bodies[1]["tool_choice"] == {"type": "tool", "name": "save_findings"}


def test_due_rules():
    today = date(2026, 12, 10)
    assert r.due(PROJECT, None, today)
    assert not r.due({**PROJECT, "fit": "Long shot"}, None, today)
    done = {"researched_at": "2026-12-01T00:00:00+00:00", "last_seen_at_research": "2026-03-18", "version": r.VERSION}
    assert not r.due(PROJECT, done, today)
    assert r.due(PROJECT, {**done, "version": 1}, today)  # research from before it asked for size
    assert r.due({**PROJECT, "last_seen": "2026-12-05"}, done, today)
    assert r.due(PROJECT, {**done, "researched_at": "2026-10-01T00:00:00+00:00"}, today)


def test_drops_placeholder_address_and_repeat_of_own_documents():
    url = PROJECT["timeline"][0]["url"]
    found, dropped = r.clean({"address": {"street": "Not stated in the documents", "source_url": url},
                              "news": [{"headline": "Agenda", "what_it_says": "x", "url": url}],
                              "people": [], "firms": [], "summary": "s"}, {r.norm_url(url)}, {r.norm_url(url)})
    assert found["address"] is None and found["news"] == [] and dropped == 0


def test_research_again_keeps_names_found_before():
    old = {"people": [{"name": "Pat Doe", "email": "pat@x.org"}], "firms": [{"name": "Gateway Engineers"}],
           "owner": {"name": "St. Anne"}, "size": None}
    new = {"people": [{"name": "Jim Hart"}], "firms": [{"name": "gateway engineers", "phone": "412"}], "owner": None}
    out = r.keep_earlier(new, old)
    assert [x["name"] for x in out["people"]] == ["Jim Hart", "Pat Doe"]
    assert len(out["firms"]) == 1 and out["owner"]["name"] == "St. Anne"
