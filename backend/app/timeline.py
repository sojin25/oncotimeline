"""Pure functions: FHIR resources (+ Orthanc study info) -> PatientTimeline. No I/O here (testable)."""
import base64
import datetime
import re
from collections import Counter

from .flags import compute_flags
from .models import PatientSummary, PatientTimeline, TimelineItem

SYN_SYSTEM = "urn:tsukurad:synthetic"
EMPTY_MARKS = {"", "To be filled out by hand afterwards", "No report available"}
NOT_VIEWABLE = {"KO", "PR", "SR", "DOC", "ANN", "OAM", "SEG", "REG", "RTSTRUCT", "RTPLAN", "RTDOSE", "RTIMAGE"}
LANE_ORDER = {"diagnosis": 0, "imaging": 1, "report": 2, "pathology": 3, "encounter": 4, "lab": 5, "medication": 6}
MAX_LAB_KINDS = 6
PATH_KEYWORDS = ("Specimens Submitted", "DIAGNOSIS:", "Pathologic")


TUMOR_MARKERS = re.compile(r"\b(CEA|carcinoembryonic|CYFRA|cytokeratin|CA ?15-3|CA ?27|CA ?125|CA ?19-9|PSA|prostate specific|AFP|alpha.?fetoprotein)", re.I)


SHORT_LAB = [
    (r"carcinoembryonic|\bCEA\b", "CEA"), (r"CYFRA|cytokeratin 19", "CYFRA 21-1"), (r"CA ?15-3|cancer antigen 15", "CA 15-3"),
    (r"CA ?125", "CA 125"), (r"CA ?19-9", "CA 19-9"), (r"prostate specific", "PSA"),
    (r"alanine aminotransferase", "ALT"), (r"aspartate aminotransferase", "AST"), (r"lactate dehydrogenase", "LDH"),
    (r"^hemoglobin\b(?!.*a1c)", "Hemoglobin"), (r"hemoglobin a1c", "HbA1c"), (r"leukocytes", "WBC"), (r"platelets", "Platelets"),
    (r"creatinine", "Creatinine"), (r"glucose", "Glucose"), (r"cholesterol", "Cholesterol"),
]


def short_lab(name: str) -> str:
    for pat, short in SHORT_LAB:
        if re.search(pat, name or "", re.I):
            return short
    return re.sub(r"\s*[\[(,].*$", "", name or "").strip() or name


def is_tumor_marker(name: str) -> bool:
    return bool(TUMOR_MARKERS.search(name or ""))


def is_synthetic(res: dict) -> bool:
    return any(t.get("system") == SYN_SYSTEM for t in (res.get("meta") or {}).get("tag", []))


def norm_date(s: str | None) -> str | None:
    """'2020' -> '2020-01-01', '2020-05' -> '2020-05-01', full dates/datetimes -> YYYY-MM-DD. Anything else -> None. Never raises."""
    if not s or not isinstance(s, str):
        return None
    m = re.match(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?", s.strip())
    if not m:
        return None
    iso = f"{m.group(1)}-{m.group(2) or '01'}-{m.group(3) or '01'}"
    try:
        datetime.date.fromisoformat(iso)
    except ValueError:
        return None
    return iso


def day(s: str | None) -> str | None:
    return norm_date(s)


def strip_digits(s: str) -> str:
    return re.sub(r"\d+", "", s).strip()


def strip_suffix(s: str) -> str:
    return re.sub(r"\s*\((disorder|finding|situation|procedure|regime/therapy|person|environment)\)\s*$", "", s)


def report_text(dr: dict) -> str:
    text = (dr.get("conclusion") or "").strip()
    return "" if text in EMPTY_MARKS else text


def study_uid(st: dict) -> str | None:
    for i in st.get("identifier", []):
        if i.get("system") == "urn:dicom:uid" and i.get("value"):
            return i["value"].removeprefix("urn:oid:")
    return None


def modality_set(st: dict, orthanc_mods: set[str]) -> list[str]:
    mods = [s["modality"]["coding"][0]["code"] for s in st.get("series", [])
            if (s.get("modality") or {}).get("coding")]
    return mods or sorted(orthanc_mods)


def study_label(mods: list[str], st: dict) -> str:
    s = {m for m in mods if m not in NOT_VIEWABLE}
    if "PT" in s and "CT" in s:
        return "PET/CT"
    if "PT" in s:
        return "PET"
    if len(s) == 1:
        m = next(iter(s))
        if m == "NM":
            descs = " ".join([st.get("description") or ""] + [x.get("description") or "" for x in st.get("series", [])]).upper()
            return "Bone scan" if ("BONE" in descs or re.search(r"\bTB\b", descs)) else "Nuclear medicine"
        return {"CT": "CT", "MR": "MRI", "MG": "Mammogram", "SM": "Pathology slide", "XC": "Photo",
                "CR": "X-ray", "DX": "X-ray", "OPT": "OCT", "OP": "Fundus"}.get(m, m)
    if "CT" in s:
        return "CT"
    if s:
        return sorted(s)[0]
    # no modality anywhere: SIIM descriptions here are unreliable, so use a neutral word
    words = (st.get("description") or "").lower()
    return "Photo" if "dermoscop" in words else "Imaging"


def is_pathology(dr: dict, text: str) -> bool:
    cat = ((dr.get("category") or [{}])[0].get("coding") or [{}])[0].get("code")
    if cat == "SP":
        return True
    ctext = (dr.get("code") or {}).get("text")
    if text and (ctext in (None, "Unknown")) and (
            text.startswith("Date of Collection") or any(k in text for k in PATH_KEYWORDS)):
        return True
    return False


def link_reports(studies: list[dict], reports: list[dict]) -> dict[str, str]:
    """report id -> study id. Same id first; else the only study on the same date."""
    by_id = {s["id"]: s for s in studies}
    by_date: dict[str, list[str]] = {}
    for s in studies:
        by_date.setdefault(day(s.get("started")) or "", []).append(s["id"])
    out: dict[str, str] = {}
    for r in reports:
        if r["id"] in by_id:
            out[r["id"]] = r["id"]
            continue
        cands = by_date.get(day(r.get("effectiveDateTime")) or "", [])
        if len(cands) == 1:
            out[r["id"]] = cands[0]
    return out


def dedupe_studies(studies: list[dict], report_ids: set[str]) -> list[dict]:
    """Same StudyInstanceUID twice (Joe) -> keep one (prefer the one a report points at)."""
    groups: dict[str, list[dict]] = {}
    keep: list[dict] = []
    for s in studies:
        u = study_uid(s)
        if u is None:
            keep.append(s)
        else:
            groups.setdefault(u, []).append(s)
    for g in groups.values():
        g.sort(key=lambda s: (s["id"] not in report_ids, s["id"]))
        keep.append(g[0])
    return keep


def _med_name(m: dict) -> str:
    med = m.get("medication") or {}
    c = med.get("concept") or m.get("medicationCodeableConcept") or {}
    return c.get("text") or ((c.get("coding") or [{}])[0].get("display")) or "Medication"


def _cc_text(c: dict | None) -> str:
    c = c or {}
    return c.get("text") or ((c.get("coding") or [{}])[0].get("display")) or ""


MED_GAP_DAYS = 400


def _norm_drug(name: str) -> str:
    return re.sub(r"\s+", " ", name.lower()).strip()


def merge_medications(meds: list[dict]) -> list[TimelineItem]:
    """meds: dicts with id, name, start, end (or None), active, synthetic. Orders of the same normalized drug name merge
    when the next order starts within MED_GAP_DAYS of the latest date seen so far (covers overlapping, contiguous and
    repeated orders). id = first order's id, date = earliest start, endDate = latest end (else latest start;
    None only if the most recent order is active and has no end), title = name + ' (N orders)'."""
    by_name: dict[str, list[dict]] = {}
    for m in meds:
        m = {**m, "start": norm_date(m.get("start")), "end": norm_date(m.get("end"))}
        if m["start"]:
            by_name.setdefault(_norm_drug(m["name"]), []).append(m)
    groups: list[list[dict]] = []
    for ms in by_name.values():
        ms.sort(key=lambda m: (m["start"], m["id"]))
        cur: list[dict] = []
        last = ""
        for m in ms:
            if cur and (datetime.date.fromisoformat(m["start"]) - datetime.date.fromisoformat(last)).days <= MED_GAP_DAYS:
                cur.append(m)
            else:
                if cur:
                    groups.append(cur)
                cur = [m]
            last = max(x["end"] or x["start"] for x in cur)
        if cur:
            groups.append(cur)
    out = []
    for g in groups:
        newest = g[-1]
        end = None if newest["active"] and not newest["end"] else max(x["end"] or x["start"] for x in g)
        title = g[0]["name"] + (f" ({len(g)} orders)" if len(g) > 1 else "")
        out.append(TimelineItem(id=g[0]["id"], lane="medication", date=g[0]["start"], end_date=end, label=g[0]["name"],
                                title=title, synthetic=any(x["synthetic"] for x in g)))
    return out


def build_items(patient_id: str, res: dict[str, list[dict]], orthanc: dict[str, set[str]], siim: bool) -> list[TimelineItem]:
    items: list[TimelineItem] = []
    reports_all = res.get("DiagnosticReport", []) if siim else []
    studies = dedupe_studies(res.get("ImagingStudy", []) if siim else [], {r["id"] for r in reports_all})
    link = link_reports(studies, reports_all)
    study_by_id = {s["id"]: s for s in studies}
    study_info: dict[str, dict] = {}
    for st in studies:
        uid = study_uid(st)
        mods = modality_set(st, orthanc.get(uid or "", set()))
        study_info[st["id"]] = {"uid": uid, "mods": mods, "label": study_label(mods, st)}

    # --- reports (built first: imaging needs their title/text state)
    rep_items: list[TimelineItem] = []
    rep_of_study: dict[str, dict] = {}
    for dr in reports_all:
        text = report_text(dr)
        sid = link.get(dr["id"])
        info = study_info.get(sid) if sid else None
        lane = "pathology" if is_pathology(dr, text) else "report"
        ctext = (dr.get("code") or {}).get("text")
        ctext = None if ctext in (None, "", "Unknown") else ctext
        if lane == "pathology":
            label = "Biopsy" if "biops" in text.lower() else "Pathology"
            m = re.search(r"Specimens Submitted:\s*\n?\s*([^\n]+)", text)
            title = ctext or (m.group(1).strip() if m else "Pathology report")
        else:
            label = info["label"] if info else "Report"
            title = ctext or (f"{info['label']} report" if info else "Report")
        date = day(study_by_id[sid].get("started")) if sid else None
        date = date or day(dr.get("effectiveDateTime")) or day(dr.get("issued")) or ""
        it = TimelineItem(id=f"DiagnosticReport/{dr['id']}", lane=lane, date=date, label=label, title=title,
                          has_report_text=bool(text), linked_ids=[f"ImagingStudy/{sid}"] if sid else [],
                          synthetic=is_synthetic(dr))
        rep_items.append(it)
        if sid:
            rep_of_study[sid] = {"id": it.id, "title": ctext, "has_text": bool(text)}
    # n: report + pathology lanes, by date
    for k, it in enumerate(sorted(rep_items, key=lambda i: (i.date, i.id)), start=1):
        it.n = k
    items += rep_items

    # --- imaging
    for st in studies:
        info = study_info[st["id"]]
        uid = info["uid"]
        in_orthanc = uid is not None and uid in orthanc
        viewable = in_orthanc and any(m not in NOT_VIEWABLE for m in (info["mods"] or orthanc[uid]))
        mods = [m for m in info["mods"] if m not in NOT_VIEWABLE] or info["mods"]
        rep = rep_of_study.get(st["id"])
        title = (rep or {}).get("title") or st.get("description") or f"{info['label']} study"
        lane = "pathology" if info["mods"] and set(info["mods"]) == {"SM"} else "imaging"
        items.append(TimelineItem(
            id=f"ImagingStudy/{st['id']}", lane=lane, date=day(st.get("started")) or "", label=info["label"],
            title=title, study_uid=uid, modality=mods[0] if mods else None, viewable=viewable,
            has_report_text=bool(rep and rep["has_text"]), linked_ids=[rep["id"]] if rep else []))

    # --- diagnosis
    for c in res.get("Condition", []):
        code = c.get("code") or {}
        disp = ((code.get("coding") or [{}])[0].get("display")) or ""
        if not siim and re.search(r"\((finding|situation)\)\s*$", code.get("text") or disp):
            continue
        label = strip_suffix(code.get("text") or disp) or "Condition"
        title = strip_suffix(disp or label)
        site = ((c.get("bodySite") or [{}])[0]).get("text")
        if site:
            title += f", {site}"
        items.append(TimelineItem(id=f"Condition/{c['id']}", lane="diagnosis", label=label, title=title,
                                  date=day(c.get("onsetDateTime")) or day(c.get("recordedDate")) or "",
                                  synthetic=is_synthetic(c)))

    # --- encounters (+ their notes)
    docs_by_enc: dict[str, dict] = {}
    for d in res.get("DocumentReference", []):
        for ctx in d.get("context", []) or []:
            ref = ctx.get("reference") if isinstance(ctx, dict) else None
            if ref and ref.startswith("Encounter/"):
                docs_by_enc.setdefault(ref.split("/", 1)[1], d)
    for e in res.get("Encounter", []):
        period = e.get("actualPeriod") or e.get("period") or {}
        etype = _cc_text((e.get("type") or [{}])[0]) or "Visit"
        label = strip_suffix(etype)
        reason = ""
        try:
            reason = e["reason"][0]["value"][0]["concept"]["text"]
        except (KeyError, IndexError, TypeError):
            pass
        doc = docs_by_enc.get(e["id"])
        items.append(TimelineItem(
            id=f"DocumentReference/{doc['id']}" if doc else f"Encounter/{e['id']}", lane="encounter",
            date=day(period.get("start")) or "", label=label, title=reason or (doc or {}).get("description") or label,
            has_report_text=bool(doc), synthetic=is_synthetic(e)))

    # --- labs: up to 6 names; synthetic first, then most points
    labs = [o for o in res.get("Observation", [])
            if (o.get("valueQuantity") or {}).get("value") is not None
            and any(c.get("code") == "laboratory" for cat in o.get("category", []) for c in cat.get("coding", []))]
    cnt: Counter = Counter()
    syn_names: set[str] = set()
    for o in labs:
        n = _cc_text(o.get("code"))
        cnt[n] += 1
        if is_synthetic(o):
            syn_names.add(n)
    # oncology first: tumor markers, then synthetic add-ons, then the most frequent
    # a synthetic glucose series is kept too: it is what the "glucose" reading flag reads
    names = sorted(cnt, key=lambda n: (not is_tumor_marker(n), not (n in syn_names and "glucose" in n.lower()),
                                       n not in syn_names, -cnt[n], n))[:MAX_LAB_KINDS]
    for o in labs:
        n = _cc_text(o.get("code"))
        if n not in names:
            continue
        q = o["valueQuantity"]
        hi = ((o.get("referenceRange") or [{}])[0].get("high") or {}).get("value")
        items.append(TimelineItem(
            id=f"Observation/{o['id']}", lane="lab", date=day(o.get("effectiveDateTime")) or day(o.get("issued")) or "",
            label=short_lab(n), title=n, value=q["value"], unit=q.get("unit") or q.get("code"), ref_high=hi,
            synthetic=is_synthetic(o)))

    # --- medications (repeated orders of the same drug become one course)
    meds = []
    for m in res.get("MedicationRequest", []):
        vp = (m.get("dispenseRequest") or {}).get("validityPeriod") or {}
        bp = {}
        for di in m.get("dosageInstruction", []) or []:
            bp = ((di.get("timing") or {}).get("repeat") or {}).get("boundsPeriod") or bp
        eff = m.get("effectiveDosePeriod") or {}
        start = vp.get("start") or bp.get("start") or eff.get("start") or m.get("authoredOn")
        end = vp.get("end") or bp.get("end") or eff.get("end")
        meds.append({"id": f"MedicationRequest/{m['id']}", "name": _med_name(m), "start": day(start) or "",
                     "end": day(end), "active": m.get("status") == "active", "synthetic": is_synthetic(m)})
    items += merge_medications(meds)

    items = [i for i in items if i.date]
    items.sort(key=lambda i: (i.date, LANE_ORDER[i.lane], i.id))
    return items


def patient_name(p: dict) -> str:
    n = (p.get("name") or [{}])[0]
    given = [strip_digits(g) for g in n.get("given", [])]
    if any(i.get("system") == "https://github.com/synthetichealth/synthea" for i in p.get("identifier", [])):
        given = given[:1] + [strip_digits(n.get("family", ""))]
    return " ".join(x for x in given if x) or p["id"]


def main_diagnosis(res: dict, siim: bool) -> str | None:
    conds = res.get("Condition", [])
    if siim:
        for c in conds:
            code = c.get("code") or {}
            t = code.get("text") or ((code.get("coding") or [{}])[0].get("display"))
            if t:
                return t
        return None
    best = None
    for c in conds:
        code = c.get("code") or {}
        t = code.get("text") or ""
        status = ((c.get("clinicalStatus") or {}).get("coding") or [{}])[0].get("code")
        if t.endswith("(disorder)") and status == "active":
            if best is None or (c.get("onsetDateTime") or "") > best[0]:
                best = (c.get("onsetDateTime") or "", strip_suffix(t))
    return best[1] if best else None


def build_timeline(patient: dict, res: dict[str, list[dict]], orthanc: dict[str, set[str]]) -> PatientTimeline:
    siim = not any(i.get("system") == "https://github.com/synthetichealth/synthea" for i in patient.get("identifier", []))
    items = build_items(patient["id"], res, orthanc, siim)
    img = [i for i in items if i.study_uid]
    kinds: list[str] = []
    for i in img:
        if i.label not in kinds:
            kinds.append(i.label)
    summary = PatientSummary(
        id=patient["id"], name=patient_name(patient), source="siim" if siim else "synthea",
        has_images=any(i.viewable for i in img), main_diagnosis=main_diagnosis(res, siim), image_kinds=kinds,
        report_count=sum(1 for i in items if i.n is not None), study_count=len(img),
        gender=patient.get("gender"), birth_date=patient.get("birthDate"),
        has_clinical=any(i.lane in ("encounter", "lab", "medication") for i in items))
    return PatientTimeline(patient=summary, items=items, flags=compute_flags(items))


def doc_text(doc: dict) -> str:
    for c in doc.get("content", []):
        att = c.get("attachment") or {}
        if att.get("data") and str(att.get("contentType", "")).startswith("text/"):
            try:
                return base64.b64decode(att["data"]).decode("utf-8", "replace").strip()
            except ValueError:
                return ""
    return ""
