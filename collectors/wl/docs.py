"""Download a document and pull out its text. Scanned PDFs (pictures of pages) are flagged for OCR."""

from __future__ import annotations

import io
import re

from bs4 import BeautifulSoup
from pypdf import PdfReader

from .fetch import Fetcher

MIN_TEXT_PER_PAGE = 80  # fewer letters than this per page means the PDF is probably a scan


def extract(content: bytes, content_type: str) -> tuple[str, dict]:
    """Return (text, facts) where facts says what kind of file it was and whether it needs OCR."""
    is_pdf = content[:5] == b"%PDF-" or "pdf" in content_type
    if is_pdf:
        try:
            reader = PdfReader(io.BytesIO(content))
        except Exception as err:  # a broken or locked PDF
            return "", {"kind": "pdf", "pages": 0, "needs_ocr": False, "error": f"unreadable PDF: {err}"}
        pages = [(p.extract_text() or "") for p in reader.pages]
        text = "\n\n".join(pages).strip()
        letters = len(re.sub(r"\s", "", text))
        needs_ocr = bool(pages) and letters < MIN_TEXT_PER_PAGE * len(pages)
        return text, {"kind": "pdf", "pages": len(pages), "needs_ocr": needs_ocr}
    if "html" in content_type or content[:200].lstrip().lower().startswith((b"<!doctype", b"<html")):
        soup = BeautifulSoup(content, "html.parser")
        for tag in soup(["script", "style", "nav", "header", "footer"]):
            tag.decompose()
        text = "\n".join(line.strip() for line in soup.get_text("\n").splitlines() if line.strip())
        return text, {"kind": "html", "pages": None, "needs_ocr": False}
    if content_type.startswith("image/"):
        return "", {"kind": content_type, "pages": 1, "needs_ocr": True}
    if "word" in content_type or content[:4] == b"\xd0\xcf\x11\xe0" or content[:2] == b"PK":
        return "", {"kind": "word", "pages": None, "needs_ocr": False, "needs_conversion": True}
    return "", {"kind": content_type or "unknown", "pages": None, "needs_ocr": False, "error": "not a PDF or web page"}


def download(fetcher: Fetcher, url: str) -> tuple[str, dict]:
    resp = fetcher.get(url)
    text, facts = extract(resp.content, resp.headers.get("Content-Type", "").lower())
    facts["bytes"] = len(resp.content)
    facts["final_url"] = resp.url
    return text, facts
