"""Ranking fixes from the Dec 11, 2026 town trial: jobs already being built, small upkeep and signs, the town's own
jobs, and names that are the same job."""

from datetime import date

from wl.match import build_project, match, score, work_type
from wl.size import lane

TODAY = date(2026, 12, 11)


def project(name, actions, **kw):
    p = {"name": name, "other_names": [name], "owner": None, "applicant": None, "work_type": "new_building",
         "building_use": "retail", "gc_relevant": True, "acres": None, "contractor": None, "sources": ["Moon Township"],
         "last_seen": "2026-11-01", "size": None, "timeline": [{"stage": "other", "action": a} for a in actions]}
    p.update(kw)
    p["lane"], p["lane_why"] = lane(p)
    return p


def test_a_bond_reduction_means_it_is_already_being_built():
    p = project("Beaver Grade Road Pharmacy", ["Bond Reduction Request No.1 from $470,707.71 to $117,798.11 approved"])
    s = score(p, TODAY)
    assert s["fit"] == "Long shot" and any("already being built (bond reduction)" in r for r in s["reasons"])
    # Money posted at approval is not the same thing: the church below hasn't started.
    church = project("Unitarian Universalist Church land development plan", [
        "final approval granted, conditioned on development agreement and financial securities within 90 days"],
        work_type="addition", building_use="church", applicant="Unitarian Universalist Church of the South Hills")
    assert score(church, TODAY)["fit"] == "Strong"


def test_upkeep_and_signs_are_not_general_contractor_jobs():
    for name in ("Carnot Station Metal Surface Painting", "Downes Station UV Window Film Application",
                 "Flynn's Tire & Auto Service signage variance", "Replace Office RTU @ Stevenson Mill Garage"):
        s = score(project(name, ["budget request listed"], work_type="renovation", building_use="public_safety"), TODAY)
        assert any("upkeep" in r for r in s["reasons"]), name
    # A building with a sign in its plan is still a building.
    s = score(project("New office building and site plan with monument sign", ["submitted"]), TODAY)
    assert not any("upkeep" in r for r in s["reasons"])


def test_the_towns_own_jobs_go_to_the_public_list():
    assert lane(project("Pavilion at Olson Park", ["proposed for 2027 at $40,000"], building_use="recreation"))[0] == "public"
    assert lane(project("Salt Storage Facility", ["included in 2027-2031 capital budget requests"]))[0] == "public"
    assert lane(project("Waterside Park restroom", ["grant signed"], owner="North Franklin Township"))[0] == "public"
    assert lane(project("Moon Pickle Ball Courts", ["quote listed"], building_use="recreation"))[0] == "public"
    # Private recreation stays private, and so does a private applicant using a town's grant.
    assert lane(project("Lindenwood Golf Course", ["pre-application meeting"], building_use="recreation"))[0] == "private"
    assert lane(project("Scott Farm Barn", ["hearing"], building_use="recreation", applicant="Amanda White"))[0] == "private"
    assert lane(project("Arts Center addition", ["LSA grant application supported"], applicant="Selah Arts Inc."))[0] == "private"


def test_a_typo_or_a_daycare_filed_as_a_subdivision_is_still_the_same_job():
    m = lambda name, **kw: {"name": name, "county": "Allegheny", "municipality": "Scott Township", "source_id": "scott",
                            "work_type": "new_building", "building_use": "multifamily", **kw}
    ms = [m("Sahrista Townhomes Land Development Plan"), m("Sahrista Townshomes Land Development Plan"),
          m("Genius Kids Daycare Major Land Development"),
          m("Genius Kids Daycare Major Land Development Plan", work_type="residential_subdivision", building_use="other"),
          m("Greenwood Village Phase 3"), m("Greenwood Village Phase 4")]
    groups = sorted(sorted(g) for g in match(ms))
    assert [0, 1] in groups and [2, 3] in groups
    assert [4] in groups and [5] in groups      # different phases stay apart


def test_a_lot_split_next_to_a_building_plan_counts_as_the_building():
    assert work_type(["commercial_subdivision", "commercial_subdivision", "new_building"]) == "new_building"
    assert work_type(["site_work", "site_work", "new_building"]) == "site_work"   # only lot paperwork gives way
    assert work_type(["renovation", "addition"]) in ("renovation", "addition")
