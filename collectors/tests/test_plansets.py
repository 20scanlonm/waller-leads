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
