from wl import plansets as ps


def test_ties_a_generic_plans_link_to_the_lead_by_the_name_on_the_sheet():
    projects = [
        {"id": "aaa111", "name": "Porsche Dealership Land Development Plan", "county": "Washington",
         "municipality": "Peters Township", "other_names": []},
        {"id": "bbb222", "name": "Smith Packett - East McMurray Assisted Living & Memory Care", "county": "Washington",
         "municipality": "Peters Township", "other_names": []},
        {"id": "ccc333", "name": "Smith Packett Senior Living", "county": "Butler", "municipality": "Cranberry Township",
         "other_names": []},
    ]
    link = {"text": "Project Plans", "source_id": "peters-twp-plans-under-review", "county": "Washington"}
    found = {"project_name": "Smith Packett East McMurray Assisted Living", "municipality": "Peters Township"}
    assert ps.tie_to_project(found, link, projects) == "bbb222"
    assert ps.tie_to_project({"project_name": "Unrelated Farm"}, link, projects) is None


def test_one_distinctive_word_is_enough_and_mailing_town_is_ignored():
    projects = [{"id": "p1", "name": "Porsche Dealership Land Development Plan", "county": "Washington",
                 "municipality": "Peters Township", "other_names": []}]
    link = {"text": "Porsche Land Development Plan (PDF)", "source_id": "peters-twp-plans-under-review", "county": "Washington"}
    assert ps.tie_to_project({"project_name": "Porsche Pittsburgh South", "municipality": "Canonsburg, PA"}, link, projects) == "p1"


def test_drops_neighbors_and_caps_the_list():
    many = [{"role": "other", "person": f"Neighbor {i}"} for i in range(600)] + [{"role": "civil_engineer", "company": "X"}]
    assert ps.keep_parties(many) == [{"role": "civil_engineer", "company": "X"}]
