"""Look at a few web pages the way the collectors would, to work out how to read a new source.

    python -m wl.probe URL [URL ...]          # GET each: status, type, size, the links on it, the start of its text
    python -m wl.probe --post 'a=1&b=2' URL   # POST a form instead

Respects robots.txt like every collector, and pauses between requests.
"""

from __future__ import annotations

import argparse
import sys

from bs4 import BeautifulSoup

from .fetch import Blocked, Fetcher


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("urls", nargs="+")
    ap.add_argument("--post", default=None)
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
            soup = BeautifulSoup(resp.text, "html.parser")
            links = [(" ".join(a.get_text(" ").split())[:70], a["href"]) for a in soup.find_all("a", href=True)]
            print(f"{len(links)} links; first 400:")
            for t, h in links[:400]:
                print(f"  [{t}] {h}")
            for t in soup(["script", "style"]):
                t.decompose()
            text = "\n".join(l.strip() for l in soup.get_text("\n").splitlines() if l.strip())
            print("--- text ---")
            print(text[: args.chars])
        else:
            print(resp.text[: args.chars])
    return 0


if __name__ == "__main__":
    sys.exit(main())
