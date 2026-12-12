import pytest
import requests

from wl import fetch


class Boom:
    def __init__(self):
        self.calls = 0
        self.headers = {}

    def get(self, url, timeout=None, **kw):
        self.calls += 1
        raise requests.ConnectTimeout("Connection to x timed out")


def test_a_site_that_never_answers_is_tried_once_per_run(monkeypatch):
    monkeypatch.setattr(fetch.time, "sleep", lambda s: None)
    f = fetch.Fetcher(pause=0)
    f.session = Boom()
    with pytest.raises(requests.ConnectionError):
        f.get("https://slow.example.org/agendas/")
    tried = f.session.calls          # robots.txt, at most once more
    assert tried <= 2
    with pytest.raises(fetch.HostDown):
        f.get("https://slow.example.org/other/")
    assert f.session.calls == tried  # not asked again this run
