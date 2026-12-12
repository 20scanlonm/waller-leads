"""Run the collectors.

    python -m wl.run                 # every active source
    python -m wl.run --only cecil-twp
    python -m wl.run --list-only     # find documents but don't download them

For each source: load its page, list the documents on it, download the ones we haven't seen,
save their text, and record how the source did (the health check). Writes:

    data/items/<source>.jsonl    one line per document found, with its text file if downloaded
    data/text/<source>/<id>.txt  the document's text
    state/seen.json              which documents each source has already given us
    state/health.json            how each source did on its last runs
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import traceback
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin

import requests
import yaml
from bs4 import BeautifulSoup

from .docs import county_lines, download
from .fetch import Blocked, Fetcher
from .item import Item
from .platforms import PLATFORMS

ROOT = Path(__file__).resolve().parents[2]
SOURCES = ROOT / "collectors" / "sources.yaml"
DATA = ROOT / "data"
STATE = ROOT / "state"
EARLIEST = "2026-01-01"       # on a source's first run, download documents from this date on
MAX_DOWNLOADS_PER_RUN = 60    # stay polite on a site's first run
# A town's first run downloads and reads up to 60 documents, which can take several minutes.
# When many towns are added at once, start only this many a night so the run stays inside its time limit.
NEW_SOURCES_PER_RUN = int(os.environ.get("WL_NEW_SOURCES_PER_RUN", "12"))
ALERT_AFTER_FAILURES = 2
MAX_PAGES = 8                 # for feeds that hand out their list a page at a time (CivicClerk: 15 meetings a page)


def load_json(path: Path, default):
    return json.loads(path.read_text()) if path.exists() else default


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def dated_urls(dp: dict, first_run: bool, today: date | None = None) -> list[tuple[date, str]]:
    """The meeting pages a board names by date, one per meeting day in the window.

    dated_pages: {url: ".../ZBA-{Month}-{day}-{year}", weekday: thursday, weeks_back: 6, weeks_ahead: 5,
                  first_weeks_back: 26}
    {Month} is the month's name, {month} its number, {day} and {year} as written. The window looks back
    first_weeks_back on a source's first run and weeks_back after that, and ahead weeks_ahead, since boards
    post agendas before the meeting.
    """
    today = today or date.today()
    weekday = WEEKDAYS.index(str(dp["weekday"]).lower())
    back = dp.get("first_weeks_back", dp.get("weeks_back", 6)) if first_run else dp.get("weeks_back", 6)
    start = today - timedelta(weeks=back)
    end = today + timedelta(weeks=dp.get("weeks_ahead", 4))
    day = start + timedelta(days=(weekday - start.weekday()) % 7)
    out = []
    while day <= end:
        out.append((day, dp["url"].format(Month=day.strftime("%B"), month=day.month, day=day.day, year=day.year)))
        day += timedelta(weeks=1)
    return out


def list_source(src: dict, fetcher: Fetcher, first_run: bool, seen: set[str] | frozenset = frozenset()) -> list:
    """The documents a source lists today.

    Most readers load the source's own page; a few (CivicClerk portals) load a feed that sits behind it, a page at a
    time. A source with dated_pages reads one page per meeting day instead. documents: files the page no longer
    links to (a county that shows only this month's agenda), read once.
    """
    lister = PLATFORMS[src["platform"]]
    extra = [Item(src["id"], d["url"], d.get("title", ""), src.get("name", ""), d.get("date"), d.get("type", "agenda"))
             for d in src.get("documents") or []]
    if src.get("dated_pages"):
        items, pages = [], 0
        for day, url in dated_urls(src["dated_pages"], first_run):
            try:
                html = fetcher.get(url).text
            except requests.HTTPError as err:
                if err.response is not None and err.response.status_code == 404:
                    continue  # no meeting that day, or not posted yet
                raise
            pages += 1
            for it in lister(src | {"url": url}, html):
                it.meeting_date = it.meeting_date or day.isoformat()
                items.append(it)
        if not pages:
            # Not one meeting page in the window: the address pattern has probably changed.
            raise RuntimeError(f"no meeting pages found from {src['dated_pages']['url']}")
    elif src.get("pages_from"):
        # The source's page only links to other pages that hold the files: one per board and year ("2026 Agendas").
        # pages_from picks those links by their words; "{year}" in it follows along each January.
        want = re.compile(src["pages_from"].replace("{year}", str(date.today().year)), re.I)
        parent = fetcher.get(src["url"])
        pages = []
        for a in BeautifulSoup(parent.text, "html.parser").find_all("a", href=True):
            if want.search(" ".join(a.get_text(" ").split())):
                url = urljoin(parent.url, a["href"].strip())
                if url not in pages:
                    pages.append(url)
        if not pages:
            raise RuntimeError(f"no links matching /{want.pattern}/ on {src['url']}")
        items = []
        for url in pages:
            items += lister(src | {"url": url}, fetcher.get(url).text)
    else:
        # A few towns start a new page every year; "{year}" in the address follows along.
        src = src | {"url": src["url"].replace("{year}", str(date.today().year))}
        page = fetcher.get(getattr(lister, "page_url", lambda s: s["url"])(src))
        items = lister(src, page.text)
        # A feed that comes a page at a time says where its next page is. Keep going until a page holds nothing new
        # (every later page is older still), or MAX_PAGES.
        next_page = getattr(lister, "next_page", None)
        for _ in range(MAX_PAGES - 1 if next_page else 0):
            more = next_page(page.text, src)
            if not more:
                break
            page = fetcher.get(more)
            batch = lister(src, page.text)
            items += batch
            if seen and all(it.id in seen for it in batch):
                break
    return list({it.id: it for it in items + extra}.values())


def run_source(src: dict, fetcher: Fetcher, seen: set[str], list_only: bool) -> dict:
    first_run = not seen
    items = list_source(src, fetcher, first_run, seen)
    new = [it for it in items if it.id not in seen]
    if first_run:
        new = [it for it in new if not it.meeting_date or it.meeting_date >= EARLIEST[: len(it.meeting_date)]]
    new.sort(key=lambda it: it.meeting_date or "", reverse=True)

    out_file = DATA / "items" / f"{src['id']}.jsonl"
    out_file.parent.mkdir(parents=True, exist_ok=True)
    downloaded, scanned, failed = 0, 0, 0
    with out_file.open("a") as out:
        for it in new[:MAX_DOWNLOADS_PER_RUN]:
            record = it.to_dict() | {"found_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                     "county": src.get("county"), "state": src.get("state"),
                                     "source_name": src.get("name"), "source_kind": src.get("kind")}
            if it.extra.get("text"):
                # Pages that describe projects in their own words: save the words, no download.
                text = record["extra"].pop("text")
                path = DATA / "text" / src["id"] / f"{it.id}.txt"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
                record["text_file"] = str(path.relative_to(ROOT))
                record["doc"] = {"kind": "page", "pages": None, "needs_ocr": False}
            elif not list_only:
                try:
                    text, facts = download(fetcher, it.url, src.get("follow"))
                    if text and src.get("county_lines"):
                        # A statewide list: keep only the rows for watched counties, so the reader isn't paid to read
                        # the rest of the state.
                        text, facts["lines"], facts["lines_kept"] = county_lines(text)
                    record["doc"] = facts
                    if text:
                        path = DATA / "text" / src["id"] / f"{it.id}.txt"
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_text(text)
                        record["text_file"] = str(path.relative_to(ROOT))
                    scanned += bool(facts.get("needs_ocr"))
                    downloaded += 1
                except Exception as err:  # one bad file shouldn't stop the source
                    record["doc"] = {"error": f"{type(err).__name__}: {err}"}
                    failed += 1
            out.write(json.dumps(record) + "\n")
            seen.add(it.id)
    # Everything older than what we downloaded counts as seen, so it isn't fetched again.
    for it in items:
        if first_run and it.meeting_date and it.meeting_date < EARLIEST[: len(it.meeting_date)]:
            seen.add(it.id)
    return {"found": len(items), "new": len(new), "downloaded": downloaded,
            "needs_ocr": scanned, "failed_downloads": failed}


RETRY_PER_RUN = 40


def retry_unread(fetcher: Fetcher, source_ids: list[str], follow: dict[str, str] | None = None) -> int:
    """Try again on documents saved without text: scans waiting for OCR, Word files, failed downloads."""
    fixed = 0
    budget = RETRY_PER_RUN
    follow = follow or {}
    for sid in source_ids:
        path = DATA / "items" / f"{sid}.jsonl"
        if not path.exists() or budget <= 0:
            continue
        records = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        changed = False
        for rec in records:
            doc = rec.get("doc") or {}
            kind = str(doc.get("kind") or "")
            pending = not rec.get("text_file") and (doc.get("needs_ocr") or doc.get("needs_conversion")
                                                   or kind.startswith("image/") or "word" in kind
                                                   or str(doc.get("error", "")).startswith(("HTTPError", "ConnectionError", "ReadTimeout")))
            if not pending or budget <= 0 or rec.get("retries", 0) >= 3:
                continue
            budget -= 1
            rec["retries"] = rec.get("retries", 0) + 1
            changed = True
            try:
                text, facts = download(fetcher, rec["url"], follow.get(sid))
            except Exception as err:
                rec["doc"] = doc | {"error": f"{type(err).__name__}: {err}"}
                continue
            rec["doc"] = facts
            if text:
                out = DATA / "text" / sid / f"{rec['id']}.txt"
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_text(text)
                rec["text_file"] = str(out.relative_to(ROOT))
                fixed += 1
        if changed:
            path.write_text("".join(json.dumps(r) + "\n" for r in records))
    return fixed


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="run one source by id")
    ap.add_argument("--list-only", action="store_true")
    args = ap.parse_args(argv)

    sources = yaml.safe_load(SOURCES.read_text())["sources"]
    sources = [s for s in sources if s.get("active", True) and (not args.only or s["id"] == args.only)]
    seen_all: dict = load_json(STATE / "seen.json", {})
    health: dict = load_json(STATE / "health.json", {})
    fetcher = Fetcher()
    lines = ["| Source | Found | New | Saved | Scanned (needs OCR) | Status |", "|---|---|---|---|---|---|"]
    alerts = []

    started_new, waiting = 0, []
    for src in sources:
        sid = src["id"]
        if sid not in seen_all and not args.only and not args.list_only:
            if started_new >= NEW_SOURCES_PER_RUN:
                waiting.append(src["name"])
                continue
            started_new += 1
        seen = set(seen_all.get(sid, []))
        h = health.get(sid, {})
        h["last_run"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        try:
            result = run_source(src, fetcher, seen, args.list_only)
            # Some pages only list files around meeting time; for those, an empty page is normal.
            ok = result["found"] > 0 or src.get("may_be_empty", False)
            h.update(result, error=None)
            status = "ok" if ok else "found nothing"
        except Blocked:
            ok, status = False, "robots.txt asks bots not to fetch this page"
            h["error"] = status
        except Exception as err:
            ok, status = False, f"{type(err).__name__}: {err}"
            h["error"] = status
            traceback.print_exc()
        h["failures_in_row"] = 0 if ok else h.get("failures_in_row", 0) + 1
        if ok:
            h["last_ok"] = h["last_run"]
        if h["failures_in_row"] >= ALERT_AFTER_FAILURES:
            alerts.append(f"- **{src['name']}** has failed {h['failures_in_row']} runs in a row: {status}")
        health[sid] = h
        seen_all[sid] = sorted(seen)
        lines.append(f"| {src['name']} | {h.get('found', 0)} | {h.get('new', 0)} | {h.get('downloaded', 0)} "
                     f"| {h.get('needs_ocr', 0)} | {status} |")

    fixed = 0 if args.list_only else retry_unread(fetcher, [s["id"] for s in sources],
                                                  {s["id"]: s["follow"] for s in sources if s.get("follow")})
    save_json(STATE / "seen.json", seen_all)
    save_json(STATE / "health.json", health)
    report = [f"## Collector run, {date.today().isoformat()}", "", *lines, "",
              f"Scanned or Word files read on retry this run: {fixed}"]
    if waiting:
        report += ["", f"New sources waiting their turn ({len(waiting)}; {NEW_SOURCES_PER_RUN} start each run): "
                   + ", ".join(waiting)]
    if alerts:
        report += ["", "### Needs a look", *alerts]
    text = "\n".join(report) + "\n"
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(text)
    (STATE / "alerts.md").write_text("\n".join(alerts) + "\n" if alerts else "No alerts.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
