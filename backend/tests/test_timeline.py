from app.timeline import build_timeline, link_reports, dedupe_studies, report_text

PAT = {"id": "siimx", "name": [{"given": ["X"], "family": "SIIM"}], "gender": "male", "birthDate": "1950-01-01"}


def study(id_, date, uid, mod="CT", desc=None):
    return {"id": id_, "started": date, "description": desc, "identifier": [{"system": "urn:dicom:uid", "value": f"urn:oid:{uid}"}],
            "series": [{"modality": {"coding": [{"code": mod}]}}]}


def report(id_, date, text, code_text="Chest CT", cat="RAD"):
    return {"id": id_, "effectiveDateTime": date, "conclusion": text, "code": {"text": code_text},
            "category": [{"coding": [{"code": cat}]}]}


def test_link_by_id_then_unique_date():
    studies = [study("a1", "2000-01-01", "1.1"), study("a2", "2000-02-01", "1.2"), study("a3", "2000-03-01", "1.3"),
               study("a4", "2000-03-01", "1.4")]
    reports = [report("a1", "2000-01-01", "x"), report("zz", "2000-02-01", "y"), report("yy", "2000-03-01", "z")]
    link = link_reports(studies, reports)
    assert link == {"a1": "a1", "zz": "a2"}  # a3/a4 share a date -> not linked


def test_timeline_links_numbers_and_empty():
    res = {"ImagingStudy": [study("a1", "2000-01-05", "1.1"), study("a2", "2000-02-01", "1.2", "NM")],
           "DiagnosticReport": [report("a2", "2000-02-03", "To be filled out by hand afterwards", "Unknown"),
                                report("a1", "2000-01-09", "Impression: mass")]}
    tl = build_timeline(PAT, res, {"1.1": {"CT"}, "1.2": {"NM"}})
    reps = [i for i in tl.items if i.n is not None]
    assert [(i.id, i.n) for i in reps] == [("DiagnosticReport/a1", 1), ("DiagnosticReport/a2", 2)]
    a1 = next(i for i in tl.items if i.id == "DiagnosticReport/a1")
    assert a1.date == "2000-01-05" and a1.linked_ids == ["ImagingStudy/a1"] and a1.has_report_text
    a2 = next(i for i in tl.items if i.id == "DiagnosticReport/a2")
    assert not a2.has_report_text and a2.title == "Nuclear medicine report"
    img = next(i for i in tl.items if i.id == "ImagingStudy/a1")
    assert img.linked_ids == ["DiagnosticReport/a1"] and img.viewable and img.study_uid == "1.1"
    assert tl.patient.report_count == 2 and tl.patient.study_count == 2 and tl.patient.name == "X"


def test_empty_marks_and_pathology_lane():
    assert report_text(report("r", "2000-01-01", " No report available ")) == ""
    path = report("p", "2000-01-02", "Date of Collection: 1/1\nSpecimens Submitted:\nLeft chest, Biopsy- Shave\nDIAGNOSIS: melanoma", "Unknown")
    tl = build_timeline(PAT, {"DiagnosticReport": [path]}, {})
    it = tl.items[0]
    assert it.lane == "pathology" and it.label == "Biopsy" and it.title == "Left chest, Biopsy- Shave" and it.n == 1


def test_duplicate_study_uid_collapsed():
    a, b = study("a1", "2000-01-01", "1.1"), study("a11", "2000-01-01", "1.1")
    assert [s["id"] for s in dedupe_studies([b, a], {"a1"})] == ["a1"]
