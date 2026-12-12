"""Download a document and pull out its text.

PDFs with a text layer are read directly. Scanned PDFs and images are run through OCR
(ocrmypdf and tesseract, installed in the GitHub run). Word files are read too: .docx by
unzipping it, old .doc with antiword. When a tool isn't installed, the file is flagged
instead, and a later run tries again.
"""

from __future__ import annotations

import io
import json
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urljoin

from bs4 import BeautifulSoup
from pypdf import PdfReader

from .fetch import Fetcher

MIN_TEXT_PER_PAGE = 80  # fewer letters than this per page means the PDF is probably a scan
OCR_TIMEOUT = 600


def _letters(text: str) -> int:
    return len(re.sub(r"\s", "", text))


def _pdf_text(content: bytes) -> tuple[str, int]:
    reader = PdfReader(io.BytesIO(content))
    pages = [(p.extract_text() or "") for p in reader.pages]
    return "\n\n".join(pages).strip(), len(pages)


def ocr_pdf(content: bytes) -> str | None:
    if not shutil.which("ocrmypdf"):
        return None
    with tempfile.TemporaryDirectory() as tmp:
        src, dst, txt = Path(tmp, "in.pdf"), Path(tmp, "out.pdf"), Path(tmp, "out.txt")
        src.write_bytes(content)
        result = subprocess.run(
            ["ocrmypdf", "--force-ocr", "--quiet", "--sidecar", str(txt), "--output-type", "pdf", str(src), str(dst)],
            capture_output=True, timeout=OCR_TIMEOUT)
        if result.returncode != 0 or not txt.exists():
            return None
        return txt.read_text(errors="replace").strip()


def ocr_image(content: bytes) -> str | None:
    if not shutil.which("tesseract"):
        return None
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp, "in.img")
        src.write_bytes(content)
        result = subprocess.run(["tesseract", str(src), "stdout"], capture_output=True, timeout=OCR_TIMEOUT)
        return result.stdout.decode(errors="replace").strip() if result.returncode == 0 else None


def word_text(content: bytes) -> str | None:
    if content[:2] == b"PK":  # .docx is a zip with the words in word/document.xml
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as z:
                xml = z.read("word/document.xml").decode("utf-8", errors="replace")
        except (zipfile.BadZipFile, KeyError):
            return None
        xml = re.sub(r"</w:p>", "\n", xml)
        return re.sub(r"<[^>]+>", "", xml).strip()
    if shutil.which("antiword"):
        with tempfile.NamedTemporaryFile(suffix=".doc") as f:
            f.write(content)
            f.flush()
            result = subprocess.run(["antiword", f.name], capture_output=True, timeout=120)
            return result.stdout.decode(errors="replace").strip() if result.returncode == 0 else None
    return None


BIG_SHEET_ROWS = 300   # past this, a spreadsheet keeps only its header and the rows that name a watched county


def _is_spreadsheet(content: bytes, content_type: str) -> bool:
    if "spreadsheet" in content_type or "excel" in content_type:
        return True
    if content[:2] != b"PK":
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as z:
            return "xl/workbook.xml" in z.namelist()
    except zipfile.BadZipFile:
        return False


def sheet_text(content: bytes, counties: set[str] | None = None) -> tuple[str, int, int]:
    """A spreadsheet as text, one line per row, cells split by " | ". Returns (text, rows in all, rows kept).

    Statewide lists (a grant round with every county in it) run to hundreds of rows. Past BIG_SHEET_ROWS, only the
    header row and the rows that name one of the watched counties are kept, so the reader isn't paid to read the
    rest of the state.
    """
    import openpyxl

    if counties is None:
        from .territory import lead_counties
        counties = lead_counties()
    names = re.compile(r"\b(" + "|".join(re.escape(c) for c in sorted(counties)) + r")\b", re.I) if counties else None
    wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    out, total, kept = [], 0, 0
    for ws in wb.worksheets:
        rows = [[("" if v is None else str(v)).strip() for v in row] for row in ws.iter_rows(values_only=True)]
        rows = [r for r in rows if any(r)]
        if not rows:
            continue
        total += len(rows)
        big = len(rows) > BIG_SHEET_ROWS and names is not None
        out.append(f"## Sheet: {ws.title}")
        for i, r in enumerate(rows):
            line = " | ".join(c for c in r if c)
            if i == 0 or not big or names.search(line):
                out.append(line)
                kept += 1
    return "\n".join(out), total, kept


def _json_lines(value, key: str = "", depth: int = 0) -> list[str]:
    pad = "  " * depth
    if isinstance(value, dict):
        out = [f"{pad}{key}:"] if key else []
        for k, v in value.items():
            out += _json_lines(v, k, depth + (1 if key else 0))
        return out
    if isinstance(value, list):
        out = [f"{pad}{key}:"] if key else []
        for v in value:
            out += _json_lines(v, "-", depth + (1 if key else 0))
        return out
    if value is None or value == "":
        return []
    return [f"{pad}{key}: {value}" if key else f"{pad}{value}"]


def extract(content: bytes, content_type: str) -> tuple[str, dict]:
    """Return (text, facts). facts says what kind of file it was and whether OCR or conversion is still needed."""
    if content[:5] == b"%PDF-" or "pdf" in content_type:
        try:
            text, pages = _pdf_text(content)
        except Exception as err:  # a broken or locked PDF
            return "", {"kind": "pdf", "pages": 0, "needs_ocr": False, "error": f"unreadable PDF: {err}"}
        facts = {"kind": "pdf", "pages": pages, "needs_ocr": False}
        if pages and _letters(text) < MIN_TEXT_PER_PAGE * pages:
            ocr = ocr_pdf(content)
            if ocr is not None and _letters(ocr) > _letters(text):
                text, facts["ocr"] = ocr, True
            elif ocr is None:
                facts["needs_ocr"] = True
        return text, facts
    if "json" in content_type or content[:1] in (b"{", b"["):
        # A feed entry (a DEP permit application): one "field: value" line per fact, nested ones indented.
        try:
            return "\n".join(_json_lines(json.loads(content))), {"kind": "json", "pages": None, "needs_ocr": False}
        except ValueError:
            pass
    if "html" in content_type or content[:200].lstrip().lower().startswith((b"<!doctype", b"<html")):
        soup = BeautifulSoup(content, "html.parser")
        for tag in soup(["script", "style", "nav", "header", "footer"]):
            tag.decompose()
        text = "\n".join(line.strip() for line in soup.get_text("\n").splitlines() if line.strip())
        return text, {"kind": "html", "pages": None, "needs_ocr": False}
    if content_type.startswith("image/") or content[:3] == b"\xff\xd8\xff" or content[:4] == b"\x89PNG":
        text = ocr_image(content)
        if text is None:
            return "", {"kind": content_type or "image", "pages": 1, "needs_ocr": True}
        return text, {"kind": content_type or "image", "pages": 1, "needs_ocr": False, "ocr": True}
    if _is_spreadsheet(content, content_type):
        try:
            text, total, kept = sheet_text(content)
        except Exception as err:
            return "", {"kind": "spreadsheet", "pages": None, "needs_ocr": False, "error": f"unreadable spreadsheet: {err}"}
        return text, {"kind": "spreadsheet", "pages": None, "needs_ocr": False, "rows": total, "rows_kept": kept}
    if "word" in content_type or content[:4] == b"\xd0\xcf\x11\xe0" or content[:2] == b"PK":
        text = word_text(content)
        if text is None:
            return "", {"kind": "word", "pages": None, "needs_ocr": False, "needs_conversion": True}
        return text, {"kind": "word", "pages": None, "needs_ocr": False}
    return "", {"kind": content_type or "unknown", "pages": None, "needs_ocr": False, "error": "not a PDF or web page"}


def county_lines(text: str, counties: set[str] | None = None, around: int = 2) -> tuple[str, int, int]:
    """Only the lines of a statewide list that name a watched county, with `around` lines either side (a table row
    in a PDF often wraps onto the next line). Returns (text, lines in all, lines kept)."""
    if counties is None:
        from .territory import lead_counties
        counties = lead_counties()
    names = re.compile(r"\b(" + "|".join(re.escape(c) for c in sorted(counties)) + r")\b", re.I)
    lines = text.splitlines()
    keep = set(range(min(3, len(lines))))   # the title and column headings
    for i, line in enumerate(lines):
        if names.search(line):
            keep.update(range(max(0, i - around), min(len(lines), i + around + 1)))
    kept = [lines[i] for i in sorted(keep)]
    return "\n".join(kept), len(lines), len(kept)


def first_link(html: str, base: str, pattern: str) -> str | None:
    """The first link on a page whose address or words match the pattern."""
    want = re.compile(pattern, re.I)
    for a in BeautifulSoup(html, "html.parser").find_all("a", href=True):
        if want.search(a["href"]) or want.search(" ".join(a.get_text(" ").split())):
            return urljoin(base, a["href"])
    return None


def download(fetcher: Fetcher, url: str, follow: str | None = None) -> tuple[str, dict]:
    """Fetch a document and return (text, facts).

    Some towns post a web page per meeting that only links to the real file. With `follow` (a pattern for that file's
    link), the file is read in place of the page, and facts["via"] remembers the page."""
    resp = fetcher.get(url)
    ctype = resp.headers.get("Content-Type", "").lower()
    via = None
    if follow and ("html" in ctype or resp.content[:200].lstrip().lower().startswith((b"<!doctype", b"<html"))):
        target = first_link(resp.text, resp.url, follow)
        if target:
            via, resp = resp.url, fetcher.get(target)
            ctype = resp.headers.get("Content-Type", "").lower()
    text, facts = extract(resp.content, ctype)
    facts["bytes"] = len(resp.content)
    facts["final_url"] = resp.url
    if via:
        facts["via"] = via
    return text, facts
