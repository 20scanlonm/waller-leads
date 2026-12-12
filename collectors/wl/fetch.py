"""Polite web fetching: one shared session, an honest user agent, robots.txt respected, a pause between requests."""

from __future__ import annotations

import time
import urllib.robotparser
from urllib.parse import urlsplit

import requests

USER_AGENT = "WallerLeadsBot/0.1 (public-records research for Waller Corporation; github.com/20scanlonm/waller-leads)"
PAUSE_SECONDS = 1.5
TIMEOUT = 45


class Blocked(Exception):
    """The site's robots.txt asks bots not to fetch this page, so we don't."""


class HostDown(requests.ConnectionError):
    """A site that didn't answer at all earlier in this run. It's skipped for the rest of the run, so one site that's
    down (or turning this run away) can't eat the whole night with time-outs; the next run tries it again."""


def no_answer(err: Exception) -> bool:
    """The site never answered: the connection timed out, was refused, or the name didn't resolve."""
    return isinstance(err, requests.ConnectTimeout) or (
        isinstance(err, requests.ConnectionError)
        and any(w in str(err) for w in ("NewConnectionError", "Failed to establish", "Name or service not known",
                                         "Connection refused", "timed out")))


class Fetcher:
    def __init__(self, pause: float = PAUSE_SECONDS):
        self._down: set[str] = set()
        self.session = requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self.pause = pause
        self._robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}
        self._last = 0.0

    def _allowed(self, url: str) -> bool:
        parts = urlsplit(url)
        root = f"{parts.scheme}://{parts.netloc}"
        if root not in self._robots:
            parser = urllib.robotparser.RobotFileParser()
            try:
                resp = self.session.get(root + "/robots.txt", timeout=TIMEOUT)
                if resp.status_code >= 400:
                    parser = None  # no robots.txt: nothing is off limits
                else:
                    parser.parse(resp.text.splitlines())
            except requests.RequestException as err:
                if no_answer(err):
                    self._down.add(parts.netloc)
                parser = None
            self._robots[root] = parser
        parser = self._robots[root]
        return True if parser is None else parser.can_fetch(USER_AGENT, url)

    def get(self, url: str, **kwargs) -> requests.Response:
        host = urlsplit(url).netloc
        if host in self._down:
            raise HostDown(f"{host} didn't answer earlier in this run")
        if not self._allowed(url):
            raise Blocked(url)
        if host in self._down:
            raise HostDown(f"{host} didn't answer (robots.txt timed out)")
        wait = self.pause - (time.monotonic() - self._last)
        if wait > 0:
            time.sleep(wait)
        last_error: Exception | None = None
        for attempt in range(3):
            try:
                resp = self.session.get(url, timeout=TIMEOUT, **kwargs)
                self._last = time.monotonic()
                if resp.status_code in (429, 502, 503, 504):
                    time.sleep(5 * (attempt + 1))
                    continue
                if resp.status_code == 404:
                    # Not there is a final answer: asking again only slows the run.
                    last_error = requests.HTTPError(f"404 Client Error: Not Found for url: {url}", response=resp)
                    break
                resp.raise_for_status()
                return resp
            except requests.RequestException as err:
                if no_answer(err):
                    # No answer at all (not a slow or broken reply): asking twice more costs minutes each.
                    self._down.add(host)
                    raise
                last_error = err
                time.sleep(3 * (attempt + 1))
        raise last_error or RuntimeError(f"failed to fetch {url}")
