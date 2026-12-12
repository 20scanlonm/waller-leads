import json
from datetime import date

from wl.docs import extract
from wl.platforms import PLATFORMS
from wl.platforms import dep_permits

SRC = {"id": "dep-butler", "name": "DEP permits, Butler", "dep_county": "Butler"}


def page(items, token=None):
    d = {"items": items, "count": len(items)}
    if token:
        d["nextToken"] = token
    return json.dumps(d)


def permit(uuid, ptype, program="WPC Act 537 Municipal Sewage Planning", app="NEW", who="FORWARD TWP"):
    return {"uuid": uuid, "permitType": ptype, "programArea": program, "applicationType": app,
            "applicantName": who, "county": "Butler", "applicationReceivedDate": "2026-12-08T00:00:00"}


def test_keeps_site_development_and_drops_the_rest():
    items = PLATFORMS["dep_permits"](SRC, page([
        permit("a", "New Land Development Plan App Component 3-Residential"),
        permit("b", "Chapter 102 General NPDES Permit (PAG-02)", "WPC Erosion & Sediment Control"),
        permit("c", "Erosion and Sediment Control General Permit 3", "Oil & Gas"),
        permit("d", "Storage Tank Registration/Permitting", "Storage Tanks"),
        permit("e", "Chapter 102 Individual NPDES Permit", "WPC Erosion & Sediment Control", app="NOT"),
        permit("f", "Landfill Pmt Form U w/ App Waste Acceptance Plan", "Municipal Waste"),
    ]))
    assert [i.url.rsplit("/", 1)[1] for i in items] == ["a", "b"]
    first = items[0]
    assert first.url == "https://permit-license-status.pa.gov/api/v1/permits/a"
    assert first.meeting_date == "2026-12-08" and first.doc_type == "permit"
    assert "Component 3" in first.title and "FORWARD TWP" in first.title


def test_feed_address_and_next_page_keep_the_same_query():
    today = date(2026, 12, 12)
    first = dep_permits.page_url(SRC, today)
    assert "county=Butler" in first and "date_from=2026-08-14" in first and "pageSize=100" in first
    nxt = dep_permits.next_page(page([], token='{"sk": "COUNTY#BUTLER"}'), SRC, today)
    assert nxt.startswith(first) and "nextToken=%7B%22sk%22" in nxt
    assert dep_permits.next_page(page([]), SRC, today) is None


def test_a_feed_entry_reads_as_text():
    entry = {"siteName": "HIDDEN ACRES WALNUT SQUARE", "permitType": "New Land Development Plan App Component 3",
             "statusDetails": [{"applicationStep": "Completeness Review"}], "determinationDate": None}
    text, facts = extract(json.dumps(entry).encode(), "application/json")
    assert facts["kind"] == "json"
    assert "siteName: HIDDEN ACRES WALNUT SQUARE" in text and "Completeness Review" in text
    assert "determinationDate" not in text


def test_year_first_file_names_get_a_date():
    from wl.platforms.linked_docs import guess_date
    assert guess_date("2026-Council-Minutes-Jan-5.pdf") == "2026-01-05"
    assert guess_date("2026-Council-Minutes-March-23") == "2026-03-23"


def test_county_lines_keeps_watched_rows_and_their_neighbours():
    from wl.docs import county_lines
    text = "\n".join(["Approved Projects", "Applicant County Amount", "x",
                      "Erie Borough", "Erie", "$1", "", "Some Township", "Butler", "$2", "a", "b", "c", "Lancaster City"])
    out, total, kept = county_lines(text, {"Butler", "Washington"})
    assert "Butler" in out and "Some Township" in out and "$2" in out and "Approved Projects" in out
    assert "Lancaster" not in out and "Erie Borough" not in out
    assert total == 14 and kept < total
