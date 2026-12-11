from datetime import date

from wl.match import build_project, match, score


def m(name, **kw):
    base = {"name": name, "county": "Butler", "state": "PA", "source_id": "butler-county-planning",
            "source_name": "Butler County Planning Commission", "doc_id": name, "work_type": "new_building",
            "building_use": "unknown", "gc_relevant": True, "stage": "preliminary", "action": "reviewed",
            "meeting_date": "2026-03-18", "parcel_ids": [], "municipality": "Middlesex Township"}
    base.update(kw)
    return base


def test_holy_sepulcher_mentions_merge_by_name_and_parcel():
    ms = [m("Holy Sepulcher #26060", building_use="school", work_type="addition"),
          m("Holy Sepulcher School building addition land development", source_id="middlesex-twp-butler",
            municipality=None, parcel_ids=["230-S7/1-0000"], meeting_date="2026-01-28", stage="concept"),
          m("Holy Sepulcher School building addition", source_id="middlesex-twp-butler", municipality=None,
            parcel_ids=["230-S7/1-0000"], meeting_date="2026-03-18", stage="final"),
          m("Costco #26260", municipality="Cranberry Township", building_use="retail")]
    clusters = sorted(match(ms), key=len, reverse=True)
    assert sorted(clusters[0]) == [0, 1, 2] and len(clusters) == 2
    p = build_project([ms[i] for i in clusters[0]])
    assert p["first_seen"] == "2026-01-28" and p["county_plan_numbers"] == ["26060"]
    assert p["parcel_ids"] == ["230-S7/1-0000"] and len(p["timeline"]) == 3


def test_house_lots_stay_apart_from_the_retail_job_with_a_similar_name():
    ms = [m("Quincy Heights Retail Development #26207", municipality="Adams Township", building_use="retail"),
          m("Quincy Heights 5 Gillespie #26181", municipality="Adams Township", building_use="single_family",
            work_type="residential_subdivision"),
          m("Quincy Heights Retail Development #26208", municipality="Adams Township", building_use="retail")]
    clusters = sorted(sorted(c) for c in match(ms))
    assert clusters == [[0, 2], [1]]


def test_corrections_can_join_or_split():
    ms = [m("North Pointe Lot 1", municipality="Cranberry"), m("NP Commons", municipality="Cranberry")]
    assert len(match(ms, {"same": [["North Pointe Lot 1", "NP Commons"]]})) == 1
    ms2 = [m("Main Street Plaza", municipality="Cranberry"), m("Main Street Plaza", municipality="Cranberry")]
    assert len(match(ms2)) == 1


def test_scoring_reasons_and_hard_cases():
    school = build_project([m("Holy Sepulcher School addition #26060", building_use="school", work_type="addition")])
    s = score(school, today=date(2026, 4, 1))
    assert s["fit"] == "Strong" and any("niche" in r for r in s["reasons"])
    chain = build_project([m("Sheetz, Tollgate School Road #26070", building_use="retail")])
    sc = score(chain, today=date(2026, 4, 1))
    assert not any("niche" in r for r in sc["reasons"]) and any("chain" in r for r in sc["reasons"])
    houses = build_project([m("Glen Eden Ph 2A", work_type="residential_subdivision", building_use="single_family")])
    assert score(houses)["fit"] == "Skip"


def test_town_application_number_joins_two_names():
    from wl.match import match
    base = {"county": "Washington", "municipality": "Cecil Township", "source_id": "cecil-twp", "work_type": "addition",
            "building_use": "recreation"}
    ms = [
        {**base, "name": "Southpointe Golf Club Building Expansion Site Plan (Application #2026-0032)", "doc_id": "a",
         "evidence_quote": "Consider Application #2026-0032, for the Southpointe Golf Club Building Expansion Site Plan"},
        {**base, "name": "Application #2026-0032 Southpointe Golf Club Building Addition Site Plan", "doc_id": "b",
         "evidence_quote": "Application #2026-0032 Southpointe Golf Club Building Addition Site Plan"},
        {**base, "name": "Fairfield Loft Garages Site Plan", "doc_id": "c",
         "evidence_quote": "Application #2026-0004 Fairfield Loft Garages Site Plan"},
    ]
    groups = sorted(sorted(g) for g in match(ms))
    assert groups == [[0, 1], [2]]


def test_size_estimate_and_lanes():
    from wl.size import estimate, lane, size_points
    church = build_project([m("Grace Church fellowship hall", building_use="church", work_type="new_building", building_sqft=12000)])
    est = estimate(church)
    assert est["how"] == "sqft" and 2_500_000 <= est["low"] < est["high"] <= 5_000_000
    assert size_points(est)[0] == 10
    stated = estimate({**church, "est_value_usd": 7_200_000})
    assert stated["low"] == stated["high"] == 7_200_000
    assert estimate({**church, "building_sqft": None}) is None
    assert estimate({**church, "building_sqft": None}, {"size": {"est_cost_usd": 3_000_000, "source_url": "u"}})["how"] == "research"
    reno = estimate({**church, "work_type": "renovation"})
    assert reno["high"] < est["high"]
    assert lane(church, {"owner": {"kind": "church"}})[0] == "private"
    assert lane(build_project([m("Mars Area school district new building")]))[0] == "public"
    assert lane(build_project([m("North Catholic High School addition")]), {"owner": {"kind": "school"}})[0] == "private"
    assert lane(build_project([m("Hazel's House day center")]), {"owner": {"kind": "government", "name": "City"}})[0] == "public"
    assert lane(build_project([m("St. Anne School addition")]))[0] == "private"
    s = score({**church, "size": est, "lane": "public", "lane_why": "x"})
    assert any("low bidder" in x for x in s["reasons"])
