import datetime

import pytest

from app import rules as R
from app.flags import compute_flags
from app.models import TimelineItem

SCAN = "2000-04-19"


def _w(rule_id: str) -> int:
    return next(r.window_days for r in R._defaults() if r.id == rule_id)


class F:  # the thresholds of the built-in rules (rules_default.json)
    CHEMO_DAYS, STEROID_DAYS, GCSF_DAYS, BIOPSY_DAYS = _w("chemo"), _w("steroid"), _w("gcsf"), _w("biopsy")
    RADIATION_DAYS, IMMUNO_WINDOW_DAYS, GLUCOSE_MG_DL = _w("radiation"), _w("immunotherapy"), 200.0


@pytest.fixture(autouse=True)
def _no_user_rules(tmp_path, monkeypatch):
    monkeypatch.setattr(R, "USER_FILE", tmp_path / "rules.json")


def sd(n: int) -> str:
    return (datetime.date.fromisoformat(SCAN) + datetime.timedelta(days=n)).isoformat()


def pet(label="PET/CT", date=SCAN, id_="ImagingStudy/pet", lane="imaging"):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title="PET", modality="PT")


def med(id_, name, start, end=None):
    return TimelineItem(id=f"MedicationRequest/{id_}", lane="medication", date=start, end_date=end, label=name, title=name)


def kinds(items):
    return {f.kind: f for f in compute_flags(items)}


def test_chemo_edge():
    assert kinds([pet(), med("a", "Carboplatin", sd(-30), sd(-F.CHEMO_DAYS))])["chemo"].days == F.CHEMO_DAYS
    assert "chemo" not in kinds([pet(), med("a", "Carboplatin", sd(-30), sd(-F.CHEMO_DAYS - 1))])


def test_chemo_start_used_when_no_end_and_after_scan_ignored():
    assert kinds([pet(), med("a", "Paclitaxel", sd(-7))])["chemo"].days == 7
    assert "chemo" not in kinds([pet(), med("a", "Paclitaxel", sd(1), sd(10))])


def test_steroid_edge_and_covering_course():
    assert kinds([pet(), med("a", "Dexamethasone", sd(-20), sd(-F.STEROID_DAYS))])["steroid"].days == F.STEROID_DAYS
    assert "steroid" not in kinds([pet(), med("a", "Dexamethasone", sd(-20), sd(-F.STEROID_DAYS - 1))])
    assert kinds([pet(), med("a", "Prednisone", sd(-3), sd(5))])["steroid"].days == 0
    assert "steroid" not in kinds([pet(), med("a", "Prednisone", sd(1), sd(5))])


def lab(id_, date, value, unit="mg/dL", label="Glucose"):
    return TimelineItem(id=f"Observation/{id_}", lane="lab", date=date, label=label, title=label, value=value, unit=unit)


def test_glucose_edge():
    assert kinds([pet(), lab("g", sd(-1), F.GLUCOSE_MG_DL)])["glucose"].days == 1
    assert kinds([pet(), lab("g", sd(1), 250)])["glucose"].days == 1
    assert "glucose" not in kinds([pet(), lab("g", sd(-1), F.GLUCOSE_MG_DL - 0.1)])
    assert "glucose" not in kinds([pet(), lab("g", sd(-2), 300)])
    assert "glucose" not in kinds([pet(), lab("g", sd(0), 300, unit="mmol/L")])
    assert "glucose" not in kinds([pet(), lab("g", sd(0), 300, label="HbA1c")])


def test_gcsf_edge():
    assert kinds([pet(), med("a", "Pegfilgrastim", sd(-F.GCSF_DAYS))])["gcsf"].days == F.GCSF_DAYS
    assert "gcsf" not in kinds([pet(), med("a", "Filgrastim", sd(-F.GCSF_DAYS - 1))])


def bx(id_, date, label="Biopsy", title="Skin shave biopsy"):
    return TimelineItem(id=f"DiagnosticReport/{id_}", lane="pathology", date=date, label=label, title=title)


def test_biopsy_edge():
    assert kinds([pet(), bx("b", sd(-F.BIOPSY_DAYS))])["biopsy"].days == F.BIOPSY_DAYS
    assert "biopsy" not in kinds([pet(), bx("b", sd(-F.BIOPSY_DAYS - 1))])
    assert kinds([pet(), bx("b", sd(-5), label="Pathology", title="Lung biopsy")])["biopsy"].days == 5
    assert "biopsy" not in kinds([pet(), bx("b", sd(-5), label="Pathology", title="Surgical specimen")])
    assert "biopsy" not in kinds([pet(), bx("b", sd(2))])


def test_radiation_edge():
    assert kinds([pet(), med("r", "Radiation therapy", sd(-100), sd(-F.RADIATION_DAYS))])["radiation"].days == F.RADIATION_DAYS
    assert "radiation" not in kinds([pet(), med("r", "Radiotherapy", sd(-100), sd(-F.RADIATION_DAYS - 1))])


def test_immunotherapy_edge():
    assert kinds([pet(), med("i", "Pembrolizumab", sd(-F.IMMUNO_WINDOW_DAYS), sd(-5))])["immunotherapy"].days == F.IMMUNO_WINDOW_DAYS
    assert "immunotherapy" not in kinds([pet(), med("i", "Nivolumab", sd(-F.IMMUNO_WINDOW_DAYS - 1))])
    assert "immunotherapy" not in kinds([pet(), med("i", "Nivolumab", sd(3))])


def test_multiple_sources_merged_nearest_days():
    items = [pet(), med("a", "Carboplatin", sd(-20), sd(-12)), med("b", "Paclitaxel", sd(-20), sd(-7))]
    fl = compute_flags(items)
    assert [f.kind for f in fl] == ["chemo"]
    assert fl[0].days == 7
    assert fl[0].source_ids == ["MedicationRequest/a", "MedicationRequest/b"]
    assert fl[0].id == "ImagingStudy/pet:chemo" and fl[0].item_id == "ImagingStudy/pet"


def test_missing_dates_ignored():
    items = [pet(), med("a", "Carboplatin", ""), lab("g", "", 300), bx("b", "")]
    assert compute_flags(items) == []
    assert compute_flags([pet(date=""), med("a", "Carboplatin", sd(-5))]) == []


def test_non_pet_studies_get_no_flags():
    ct = TimelineItem(id="ImagingStudy/ct", lane="imaging", date=SCAN, label="CT", title="CT", modality="CT")
    report = pet(label="PET/CT", id_="DiagnosticReport/r", lane="report")
    assert compute_flags([ct, report, med("a", "Carboplatin", sd(-3))]) == []


def test_source_ids_exist_in_items_and_each_pet_gets_own_flags():
    items = [pet(), pet(date=sd(100), id_="ImagingStudy/pet2", label="PET"), med("a", "Carboplatin", sd(-9), sd(-7)),
             lab("g", SCAN, 300), bx("b", sd(-44))]
    fl = compute_flags(items)
    ids = {i.id for i in items}
    assert fl and all(s in ids for f in fl for s in f.source_ids) and all(f.item_id in ids for f in fl)
    assert {f.item_id for f in fl} == {"ImagingStudy/pet"}  # pet2 is 100+ days after: chemo/glucose out of range
    assert {f.kind for f in fl} == {"chemo", "glucose"}  # biopsy at 44 days is outside 42


def test_flags_serialize_camel_and_default_empty():
    from app.models import PatientSummary, PatientTimeline
    s = PatientSummary(id="x", name="x", source="siim", has_images=False, main_diagnosis=None, image_kinds=[],
                       report_count=0, study_count=0, gender=None, birth_date=None, has_clinical=False)
    assert PatientTimeline(patient=s, items=[]).model_dump(by_alias=True)["flags"] == []
    d = compute_flags([pet(), med("a", "Carboplatin", sd(-9), sd(-7))])[0].model_dump(by_alias=True)
    assert set(d) == {"id", "itemId", "kind", "title", "detail", "days", "sourceIds"}
