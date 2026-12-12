"""Look at a few web pages the way the collectors would, to work out how to read a new source.

    python -m wl.probe URL [URL ...]          # GET each: status, type, size, the links on it, the start of its text
    python -m wl.probe --post 'a=1&b=2' URL   # POST a form instead
    python -m wl.probe --find 'agenda|minutes' URL   # only show links whose words or address match
    python -m wl.probe --chars 6000 URL       # print more of the page's words (or of a data feed)
    python -m wl.probe --raw 'civicclerk|boarddocs' URL   # show the page's own code around a pattern (for pages a script fills in)

Respects robots.txt like every collector, and pauses between requests.
"""

from __future__ import annotations

import argparse
import json
import re
import sys

from bs4 import BeautifulSoup

from .fetch import Blocked, Fetcher

MAIN = ["#moduleContent", ".fr-view", "main", "[role=main]", "article", "#content", "body"]


def describe(html: str, find: str | None = None, chars: int = 1500, max_links: int = 400) -> str:
    """What a page holds, in the order that helps pick a reader for it: frames, links, then its own words."""
    soup = BeautifulSoup(html, "html.parser")
    out = []
    frames = [f.get("src") or f.get("data-src") for f in soup.find_all(["iframe", "embed", "frame"])]
    for src in [f for f in frames if f]:
        out.append(f"  frame: {src}")
    links = [(" ".join(a.get_text(" ").split())[:90], a["href"]) for a in soup.find_all("a", href=True)]
    if find:
        want = re.compile(find, re.I)
        shown = [(t, h) for t, h in links if want.search(t) or want.search(h)]
        out.append(f"{len(links)} links, {len(shown)} matching /{find}/; first {max_links}:")
    else:
        shown = links
        out.append(f"{len(links)} links; first {max_links}:")
    out += [f"  [{t}] {h}" for t, h in shown[:max_links]]
    for t in soup(["script", "style", "nav", "header", "footer", "noscript"]):
        t.decompose()
    area = next((a for a in (soup.select_one(sel) for sel in MAIN) if a is not None), soup)
    text = "\n".join(l.strip() for l in area.get_text("\n").splitlines() if l.strip())
    out += ["--- text ---", text[:chars]]
    return "\n".join(out)


def raw_hits(html: str, pattern: str, limit: int = 25) -> list[str]:
    """Pieces of the page's own code around each place the pattern shows up, without repeats."""
    out, seen = [], set()
    for m in re.finditer(pattern, html, re.I):
        piece = " ".join(html[max(0, m.start() - 160): m.end() + 260].split())
        key = piece[120:260]
        if key not in seen:
            seen.add(key)
            out.append(piece)
        if len(out) >= limit:
            break
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("urls", nargs="+")
    ap.add_argument("--raw", default=None)
    ap.add_argument("--post", default=None)
    ap.add_argument("--find", default=None)
    ap.add_argument("--chars", type=int, default=1500)
    args = ap.parse_args(argv)
    f = Fetcher()
    for url in args.urls:
        print("=" * 100)
        print(url)
        try:
            if args.post is not None:
                if not f._allowed(url):
                    raise Blocked("robots.txt")
                resp = f.session.post(url, data=args.post, headers={"content-type": "application/x-www-form-urlencoded"}, timeout=60)
            elif url.split("?")[0].endswith("/robots.txt"):
                resp = f.session.get(url, timeout=60)   # a site's rules for robots are always meant to be read
            else:
                resp = f.get(url)
        except Blocked as e:
            print("BLOCKED:", e)
            continue
        except Exception as e:
            print("ERROR:", type(e).__name__, e)
            continue
        ctype = resp.headers.get("content-type", "")
        print(f"status {resp.status_code} · {ctype} · {len(resp.content)} bytes · final {resp.url}")
        if "html" in ctype:
            print(describe(resp.text, args.find, args.chars))
            if args.raw:
                hits = raw_hits(resp.text, args.raw)
                print(f"--- code around /{args.raw}/: {len(hits)} places ---")
                for h in hits:
                    print("  ..." + h + "...")
        elif "json" in ctype or resp.text.lstrip()[:1] in ("{", "["):
            try:
                print(json.dumps(resp.json(), indent=1)[: args.chars])
            except ValueError:
                print(resp.text[: args.chars])
        elif resp.content[:5] == b"%PDF-" or "pdf" in ctype or ctype.endswith(("spreadsheetml.sheet", "excel")) \
                or resp.url.lower().endswith(".xlsx"):
            from .docs import extract
            text, facts = extract(resp.content, ctype.lower())
            print(facts)
            if args.find:
                want = re.compile(args.find, re.I)
                hits = [m.start() for m in want.finditer(text)]
                print(f"{len(text)} letters of text, {len(hits)} places matching /{args.find}/")
                for at in hits[:40]:
                    print("  ..." + " ".join(text[max(0, at - 200): at + 500].split()) + "...")
            else:
                print(text[: args.chars])
        elif args.raw or args.find:
            # Scripts and other text: show what's around each match (how to find a page's data feed).
            hits = raw_hits(resp.text, args.raw or args.find)
            print(f"--- text around /{args.raw or args.find}/: {len(hits)} places ---")
            for h in hits:
                print("  ..." + h + "...")
        else:
            print(resp.text[: args.chars])
    return 0


if __name__ == "__main__":
    sys.exit(main())
