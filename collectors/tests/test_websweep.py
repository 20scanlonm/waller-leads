from wl import websweep as ws


class Resp:
    status_code = 200

    def __init__(self, d):
        self.d = d

    def json(self):
        return self.d

    def raise_for_status(self):
        pass


def test_keeps_only_projects_from_pages_it_saw():
    def post(url, headers, json, timeout):
        return Resp({"stop_reason": "tool_use", "usage": {"input_tokens": 10000, "output_tokens": 500,
                                                           "server_tool_use": {"web_search_requests": 2}},
                     "content": [
                         {"type": "web_search_tool_result", "content": [{"url": "https://news.example.com/church-addition"}]},
                         {"type": "tool_use", "name": "record_projects", "input": {"projects": [
                             {"name": "Grace Church addition", "work_type": "addition", "building_use": "church",
                              "stage": "concept", "action": "capital campaign launched", "gc_relevant": True,
                              "evidence_quote": "q", "page_url": "https://news.example.com/church-addition"},
                             {"name": "Made up", "work_type": "new_building", "building_use": "office", "stage": "concept",
                              "action": "x", "gc_relevant": True, "evidence_quote": "q", "page_url": "https://nowhere.example/x"},
                         ]}}]})

    found, cost = ws.sweep_county("k", "Butler", "PA", "Butler", post=post)
    assert [p["name"] for p in found] == ["Grace Church addition"]
    assert cost > 0.02
