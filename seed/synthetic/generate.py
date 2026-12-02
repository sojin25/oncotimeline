# /// script
# requires-python = ">=3.11"
# ///
"""Generate synthetic clinical add-ons (Encounter, DocumentReference, Observation,
MedicationRequest) for three SIIM mock patients as FHIR R5 transaction Bundles.
Deterministic (fixed seed). Run: uv run seed/synthetic/generate.py
All content is invented for a demo; anchored only to the dates/impressions of the SIIM reports."""
import base64, json, random
from pathlib import Path

OUT = Path(__file__).parent
TAG = [{"system": "urn:tsukurad:synthetic", "code": "synthetic-addon",
        "display": "Synthetic add-on (not from SIIM)"}]

# code, display, unit, (low, high), base, jitter
LABS = {
    "wbc": ("6690-2", "Leukocytes [#/volume] in Blood by Automated count", "10*3/uL", (4.0, 11.0), 7.0, 0.6),
    "hgb": ("718-7", "Hemoglobin [Mass/volume] in Blood", "g/dL", (12.0, 16.0), 13.2, 0.3),
    "plt": ("777-3", "Platelets [#/volume] in Blood by Automated count", "10*3/uL", (150, 400), 260, 15),
    "cr": ("2160-0", "Creatinine [Mass/volume] in Serum or Plasma", "mg/dL", (0.6, 1.2), 0.9, 0.05),
    "ast": ("1920-8", "Aspartate aminotransferase [Enzymatic activity/volume] in Serum or Plasma", "U/L", (10, 40), 24, 3),
    "alt": ("1742-6", "Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma", "U/L", (7, 56), 25, 3),
    "ldh": ("2532-0", "Lactate dehydrogenase [Enzymatic activity/volume] in Serum or Plasma", "U/L", (140, 280), 210, 12),
    "cea": ("2039-6", "Carcinoembryonic Ag [Mass/volume] in Serum or Plasma", "ng/mL", (0, 3.0), None, 0),
    "cyfra": (None, "CYFRA 21-1 (cytokeratin 19 fragment), serum", "ng/mL", (0, 3.3), None, 0),
    "ca153": ("6875-9", "Cancer Ag 15-3 [Units/volume] in Serum or Plasma", "U/mL", (0, 30), None, 0),
}
# glucose: code, display, unit, (low, high). Non-fasting reference high, used for clinic and point-of-care values.
GLUCOSE = ("2339-0", "Glucose [Mass/volume] in Blood", "mg/dL", (70, 140))
CBC_ETC =["wbc", "hgb", "plt", "cr", "ast", "alt", "ldh"]

# RxNorm
RX = {
    "carboplatin": ("40048", "carboplatin"), "paclitaxel": ("56946", "paclitaxel"),
    "pemetrexed": ("68446", "pemetrexed"), "pembrolizumab": ("1547545", "pembrolizumab"),
    "ondansetron": ("26225", "ondansetron"), "dexamethasone": ("3264", "dexamethasone"),
    "folic": ("4511", "folic acid"), "oxycodone_apap": ("214183", "oxycodone / acetaminophen"),
    "tamoxifen": ("10324", "tamoxifen"), "cefazolin": ("2180", "cefazolin"),
    "ibuprofen": ("5640", "ibuprofen"), "acetaminophen": ("161", "acetaminophen"),
    "pegfilgrastim": ("358810", "pegfilgrastim"),
}


def vis(date, cls, kind, text, note, labs=None, markers=None, end=None, **ov):
    return dict(date=date, cls=cls, kind=kind, text=text, note=note, labs=labs,
                markers=markers or {}, end=end, ov=ov)


PATIENTS = {}

# ------------------------------------------------------------------ ANDY (2000)
PATIENTS["andy"] = dict(
    pid="siimandy", seed=101, markers=("cea", "cyfra"),
    # (date, mg/dL, time, note). The 2000-04-19 value is the point-of-care check before FDG injection (on dexamethasone).
    glucose=[("2000-01-31", 94, "08:30", None), ("2000-02-25", 101, "08:30", None), ("2000-03-22", 118, "08:30", None),
             ("2000-04-19", 208, "09:40", "Point-of-care glucometer, before FDG injection.")],
    visits=[
        vis("2000-01-31", "AMB", "Pulmonology clinic",
            "Pulmonology clinic visit",
            "S: Cough for several weeks, mild weight loss. Former heavy smoker.\n"
            "O: Chest CT 2000-01-28: left upper lobe mass suspicious for malignancy; mediastinal adenopathy up to 2.7 cm; no contralateral nodules.\n"
            "A: Left upper lobe mass with adenopathy, lung cancer until proven otherwise.\n"
            "P: PET/CT for staging, baseline labs and tumor markers, oncology referral.",
            markers={"cea": 8.4, "cyfra": 4.6}, ov={"hgb": 13.0, "ldh": 255}),
        vis("2000-02-14", "AMB", "Medical oncology clinic",
            "Medical oncology new patient visit",
            "S: Referred for suspected lung cancer. ECOG 1.\n"
            "O: PET/CT 2000-02-11: left upper lobe mass with mediastinal adenopathy compatible with lung cancer; biopsy recommended.\n"
            "A: Probable lung cancer, stage not yet settled.\n"
            "P: CT-guided biopsy this week, bone scan, return with results.",
            markers={"cea": 9.1, "cyfra": 5.2}, ov={"ldh": 262}),
        vis("2000-02-25", "AMB", "Medical oncology clinic",
            "Medical oncology follow-up, treatment planning",
            "S: Biopsy done without complication. No bone pain.\n"
            "O: Bone scan 2000-02-23 negative for bony metastatic disease. Biopsy confirms lung cancer.\n"
            "A: Lung cancer, left upper lobe with mediastinal nodal disease; no bone metastasis on scan.\n"
            "P: Start carboplatin + paclitaxel every 21 days from 2000-03-01. Antiemetics prescribed.",
            markers={"cea": 9.8, "cyfra": 5.9}, ov={"ldh": 270}),
        vis("2000-03-22", "AMB", "Medical oncology clinic",
            "Chemotherapy visit, cycle 2",
            "S: Cycle 1 tolerated, mild nausea, fatigue for 3 days. Cough improved.\n"
            "O: Counts adequate for treatment. Markers lower than baseline.\n"
            "A: Early clinical response, tolerating chemotherapy.\n"
            "P: Proceed with cycle 2 carboplatin + paclitaxel. Repeat imaging after cycle 3.",
            markers={"cea": 7.0, "cyfra": 4.1}, ov={"wbc": 5.2, "hgb": 12.1}),
        vis("2000-03-28", "EMER", "Emergency department",
            "Emergency department visit, fever after chemotherapy",
            "S: Fever 38.4 C and chills, 6 days after cycle 2.\n"
            "O: WBC low at nadir. Chest exam without new focal findings.\n"
            "A: Fever with chemotherapy-related neutropenia.\n"
            "P: Observed, IV antibiotics, discharged after counts recovering. Oncology to be informed.",
            markers={}, ov={"wbc": 1.8, "hgb": 11.4, "plt": 128}),
        vis("2000-04-12", "AMB", "Medical oncology clinic",
            "Chemotherapy visit, cycle 3",
            "S: Recovered from neutropenic fever. Breathing easier, appetite better.\n"
            "O: Counts recovered. CEA and CYFRA 21-1 continue to fall.\n"
            "A: Ongoing response, resolved neutropenic fever.\n"
            "P: Cycle 3 with dose reduction of carboplatin. Pegfilgrastim planned for day 2. PET/CT scheduled 2000-04-19.",
            markers={"cea": 5.1, "cyfra": 3.0}, ov={"wbc": 4.6, "hgb": 11.8}),
        vis("2000-04-24", "AMB", "Medical oncology clinic",
            "Medical oncology follow-up, response assessment",
            "S: Feels well, back to light activity.\n"
            "O: PET/CT 2000-04-19: interval decrease in size and FDG activity of left upper lobe lesion and AP window adenopathy; no findings to suggest progression.\n"
            "A: Partial response to chemotherapy.\n"
            "P: One further cycle, then surveillance. Repeat chest CT in 3 months as suggested by radiology.",
            markers={"cea": 4.2, "cyfra": 2.6}, ov={"wbc": 6.1, "hgb": 12.4}),
    ],
    meds=[
        ("carboplatin", "2000-02-25", "2000-03-01", "2000-04-12", "AUC 5 IV on day 1 every 21 days (cycles 1-3)", "active"),
        ("paclitaxel", "2000-02-25", "2000-03-01", "2000-04-12", "175 mg/m2 IV on day 1 every 21 days (cycles 1-3)", "active"),
        ("ondansetron", "2000-02-25", "2000-03-01", "2000-05-01", "8 mg orally every 8 hours as needed for nausea", "completed"),
        ("dexamethasone", "2000-02-25", "2000-03-01", "2000-04-14", "Premedication with each chemotherapy cycle", "completed"),
        ("pegfilgrastim", "2000-04-12", "2000-04-13", "2000-04-13", "6 mg subcutaneously once, day after cycle 3 (secondary prophylaxis after febrile neutropenia in cycle 2)", "completed"),
    ],
)

# ------------------------------------------------------------------ JOE (1986)
PATIENTS["joe"] = dict(
    pid="siimjoe", seed=202, markers=("cea", "cyfra"),
    visits=[
        vis("1986-04-02", "AMB", "Pulmonology clinic",
            "Pulmonology clinic visit",
            "S: Persistent cough and hemoptysis for a month.\n"
            "O: Chest CT 1986-03-30: left hilar mass concerning for malignancy.\n"
            "A: Left hilar mass, suspected lung cancer.\n"
            "P: PET/CT, bronchoscopy with biopsy, thoracic surgery review.",
            markers={"cea": 6.2, "cyfra": 4.8}, ov={"ldh": 248}),
        vis("1986-04-23", "AMB", "Thoracic surgery clinic",
            "Thoracic surgery consultation",
            "S: No new symptoms. Walks two blocks without stopping.\n"
            "O: PET/CT 1986-04-22 reviewed (formal report text not available in this record). Transbronchial biopsy scheduled 1986-04-25.\n"
            "A: Left hilar mass, tissue diagnosis pending.\n"
            "P: Biopsy this week. If malignant and resectable, left lower lobectomy.",
            markers={"cea": 6.5, "cyfra": 5.0}),
        vis("1986-04-28", "IMP", "Thoracic surgery admission",
            "Admission for left lower lobectomy",
            "S: Admitted for planned surgery.\n"
            "O: Lingular transbronchial biopsies 1986-04-25: adenocarcinoma.\n"
            "A: Adenocarcinoma of lung, resectable.\n"
            "P: Left lower lobectomy with lymph node sampling. Chest tube post-op, pain control, inpatient stay about 5 days.",
            markers={"cea": 6.8, "cyfra": 5.1}, end="1986-05-03"),
        vis("1986-05-05", "EMER", "Emergency department",
            "Emergency department visit, dyspnea after discharge",
            "S: Sudden shortness of breath and chest pain 2 days after discharge.\n"
            "O: CT angiogram 1986-05-05: no pulmonary embolism; left lower lobectomy with large left hydropneumothorax; severe pulmonary edema; slight enlargement of a right hilar node.\n"
            "A: Post-lobectomy hydropneumothorax with pulmonary edema, no embolism.\n"
            "P: Readmit, chest tube management, diuresis. Follow-up chest CT recommended by radiology.",
            markers={}, ov={"wbc": 12.4, "hgb": 11.2, "cr": 1.1}),
        vis("1986-05-14", "AMB", "Thoracic surgery clinic",
            "Post-operative visit",
            "S: Breathing improving, chest tube removed, mild incisional pain.\n"
            "O: Afebrile, lungs clear on the right, decreased breath sounds left base.\n"
            "A: Recovering after lobectomy complicated by hydropneumothorax and pulmonary edema.\n"
            "P: Repeat chest CT in about 2 weeks, then refer to oncology for adjuvant treatment decision.",
            markers={"cea": 3.9, "cyfra": 3.2}, ov={"hgb": 11.8}),
        vis("1986-06-03", "AMB", "Medical oncology clinic",
            "Medical oncology new patient visit",
            "S: Improving exercise tolerance, mild fatigue.\n"
            "O: Chest CT 1986-05-31: stable findings of left lower lobectomy with persistent subpulmonic hydropneumothorax; interval decrease in pulmonary edema.\n"
            "A: Adenocarcinoma of lung after left lower lobectomy.\n"
            "P: Adjuvant carboplatin + pemetrexed every 21 days, first cycle 1986-06-10. Folic acid and B12 supplementation.",
            markers={"cea": 3.1, "cyfra": 2.7}),
        vis("1986-06-10", "AMB", "Medical oncology clinic",
            "Chemotherapy visit, cycle 1",
            "S: Ready to start chemotherapy.\n"
            "O: Counts and kidney function adequate.\n"
            "A: Adjuvant therapy, cycle 1.\n"
            "P: Carboplatin + pemetrexed given, antiemetics.",
            markers={"cea": 3.0, "cyfra": 2.6}),
        vis("1986-07-22", "AMB", "Medical oncology clinic",
            "Chemotherapy visit, cycle 3",
            "S: Mild fatigue and nausea, no fever.\n"
            "O: Counts adequate. Markers within or near reference range.\n"
            "A: Tolerating adjuvant therapy, no clinical signs of recurrence.\n"
            "P: Continue to cycle 4, then imaging.",
            markers={"cea": 2.7, "cyfra": 2.4}, ov={"hgb": 11.5, "wbc": 4.9}),
        vis("1986-08-12", "AMB", "Medical oncology clinic",
            "Chemotherapy visit, cycle 4",
            "S: Completed planned therapy tolerably. Slight new cough.\n"
            "O: Counts adequate.\n"
            "A: Adjuvant course nearly complete.\n"
            "P: Final cycle today. Restaging CT chest/abdomen/pelvis in about 6 weeks.",
            markers={"cea": 3.3, "cyfra": 2.9}, ov={"hgb": 11.3}),
        vis("1986-09-30", "AMB", "Medical oncology clinic",
            "Medical oncology follow-up, restaging result",
            "S: Increasing cough and fatigue over the past weeks.\n"
            "O: CT chest/abdomen/pelvis 1986-09-28: post-surgical changes of left lower lobectomy; new posterior mediastinal and precardial lymphadenopathy concerning for disease progression; gastrosplenic node nonspecific and grossly stable.\n"
            "A: Probable progression of lung adenocarcinoma. CEA and CYFRA 21-1 rising.\n"
            "P: Start pembrolizumab every 21 days. Consider biopsy of mediastinal node if clinically needed.",
            markers={"cea": 7.8, "cyfra": 6.1}, ov={"ldh": 295, "hgb": 11.0}),
    ],
    meds=[
        ("carboplatin", "1986-06-03", "1986-06-10", "1986-08-12", "AUC 5 IV on day 1 every 21 days, 4 cycles", "completed"),
        ("pemetrexed", "1986-06-03", "1986-06-10", "1986-08-12", "500 mg/m2 IV on day 1 every 21 days, 4 cycles", "completed"),
        ("folic", "1986-06-03", "1986-06-03", "1986-09-02", "400 mcg orally daily during pemetrexed therapy", "completed"),
        ("oxycodone_apap", "1986-04-28", "1986-04-29", "1986-05-14", "1 tablet orally every 6 hours as needed for post-operative pain", "completed"),
        ("pembrolizumab", "1986-09-30", "1986-10-07", None, "200 mg IV every 21 days", "active"),
    ],
)

# ------------------------------------------------------------------ SALLY (2008)
PATIENTS["sally"] = dict(
    pid="siimsally", seed=303, markers=("ca153", "cea"),
    visits=[
        vis("2008-04-14", "AMB", "Breast clinic",
            "Breast clinic visit",
            "S: History of left breast lumpectomy and radiation. Reports a palpable area in the left breast.\n"
            "O: Bilateral diagnostic mammogram 2008-04-12: left lumpectomy changes, benign (BI-RADS 2); right breast negative (BI-RADS 1).\n"
            "A: Palpable left breast finding with benign-appearing mammogram.\n"
            "P: Breast MRI for further evaluation, continue tamoxifen, tumor markers today.",
            markers={"ca153": 15.2, "cea": 1.7}),
        vis("2008-04-25", "AMB", "Breast surgery clinic",
            "Breast surgery consultation",
            "S: Palpable left breast area persists.\n"
            "O: Breast MRI 2008-04-19: expected post-treatment changes on the left, benign (BI-RADS 2); right breast negative. Left diagnostic mammogram also benign.\n"
            "A: Persistent palpable finding on exam despite benign imaging.\n"
            "P: Offer wire-localized excision of the palpable area, scheduled 2008-05-24 after pre-operative visit.",
            markers={"ca153": 15.8, "cea": 1.8}),
        vis("2008-04-29", "AMB", "Dermatology clinic",
            "Dermatology visit, skin biopsy results",
            "S: Skin biopsies taken in March for several new lesions.\n"
            "O: Reports reviewed: right jawline biopsy shows melanoma in situ; lateral right breast lesion is seborrheic keratosis, inflamed.\n"
            "A: Melanoma in situ of right jawline; benign keratosis.\n"
            "P: Wide local excision of jawline lesion to be scheduled. Sun protection counselling.",
            markers={}),
        vis("2008-05-20", "AMB", "Breast surgery clinic",
            "Pre-operative visit",
            "S: No new symptoms. Understands the plan.\n"
            "O: Labs reviewed and acceptable for surgery.\n"
            "A: Cleared for left breast wire-localized excision.\n"
            "P: Surgery on 2008-05-24. Hold ibuprofen for 5 days before surgery.",
            markers={"ca153": 16.1, "cea": 1.8}),
        vis("2008-05-24", "AMB", "Ambulatory surgery",
            "Left breast wire-localized excision (day surgery)",
            "S: Arrived for planned surgery, no fever.\n"
            "O: Wire placed pre-operatively. Specimen radiograph 2008-05-24 shows intact wire and surgical clip in the specimen.\n"
            "A: Uncomplicated excision of the localized left breast area.\n"
            "P: Specimen to pathology. Discharged home the same day with oral analgesia.",
            markers={}, ov={}),
        vis("2008-06-03", "AMB", "Breast surgery clinic",
            "Post-operative visit",
            "S: Mild soreness only, no drainage.\n"
            "O: Incision healing well, no hematoma. Final pathology report is not part of this record.\n"
            "A: Uncomplicated recovery after left breast excision.\n"
            "P: Discuss pathology when finalized, continue tamoxifen, routine screening in 1 year per radiology.",
            markers={"ca153": 15.5, "cea": 1.7}),
        vis("2008-06-24", "AMB", "Medical oncology clinic",
            "Medical oncology follow-up",
            "S: Doing well, tolerating tamoxifen with occasional hot flashes.\n"
            "O: Breast imaging in April benign (BI-RADS 2 on mammogram and MRI). Tumor markers stable.\n"
            "A: History of left breast cancer treated with lumpectomy and radiation, no evidence of recurrence on imaging.\n"
            "P: Continue tamoxifen, annual mammography, return in 6 months.",
            markers={"ca153": 14.9, "cea": 1.6}),
    ],
    meds=[
        ("tamoxifen", "2008-04-14", "2008-04-14", None, "20 mg orally once daily (adjuvant endocrine therapy, ongoing)", "active"),
        ("cefazolin", "2008-05-20", "2008-05-24", "2008-05-24", "2 g IV once before incision", "completed"),
        ("ibuprofen", "2008-05-24", "2008-05-24", "2008-05-31", "400 mg orally every 6 hours as needed for pain", "completed"),
        ("acetaminophen", "2008-05-24", "2008-05-24", "2008-05-31", "650 mg orally every 6 hours as needed for pain", "completed"),
    ],
)


def meta():
    return {"tag": [dict(t) for t in TAG]}


def build(key, spec):
    pid = f"Patient/{spec['pid']}"
    rng = random.Random(spec["seed"])
    entries = []

    def add(rt, rid, res):
        res["resourceType"] = rt
        res["id"] = rid
        res["meta"] = meta()
        entries.append({"fullUrl": f"urn:uuid:{rid}", "resource": res,
                        "request": {"method": "PUT", "url": f"{rt}/{rid}"}})

    n_obs = 0
    for i, v in enumerate(spec["visits"], 1):
        eid = f"syn-{key}-enc-{i:03d}"
        d = v["date"]
        end = v["end"] or d
        cls = {"AMB": "ambulatory", "EMER": "emergency", "IMP": "inpatient encounter"}[v["cls"]]
        add("Encounter", eid, {
            "status": "completed",
            "class": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v3-ActCode",
                                   "code": v["cls"], "display": cls}]}],
            "type": [{"text": v["kind"]}],
            "subject": {"reference": pid},
            "actualPeriod": {"start": d, "end": end},
            "reason": [{"value": [{"concept": {"text": v["text"]}}]}],
        })
        add("DocumentReference", f"syn-{key}-doc-{i:03d}", {
            "status": "current",
            "type": {"coding": [{"system": "http://loinc.org", "code": "11506-3", "display": "Progress note"}],
                     "text": "Progress note"},
            "subject": {"reference": pid},
            "date": f"{d}T12:00:00Z",
            "description": v["text"],
            "context": [{"reference": f"Encounter/{eid}"}],
            "content": [{"attachment": {
                "contentType": "text/plain", "language": "en",
                "data": base64.b64encode(v["note"].encode()).decode(),
                "title": f"{v['text']} ({d})"}}],
        })
        # labs
        labs = {}
        if v["markers"] or v["ov"] or v["cls"] != "AMB" or key in ("andy", "joe", "sally"):
            do_labs = bool(v["markers"]) or bool(v["ov"]) or v["cls"] == "EMER"
            if v["kind"] in ("Dermatology clinic", "Ambulatory surgery"):
                do_labs = False
            if do_labs:
                for k in CBC_ETC:
                    _, _, _, _, base, jit = LABS[k]
                    labs[k] = v["ov"].get(k, round(base + rng.uniform(-jit, jit), 1))
                labs.update(v["markers"])
        for k, val in labs.items():
            code, disp, unit, (lo, hi), _, _ = LABS[k]
            n_obs += 1
            coding = {"system": "http://loinc.org", "code": code, "display": disp} if code else None
            cc = {"text": disp}
            if coding:
                cc["coding"] = [coding]
            else:
                cc["coding"] = [{"system": "urn:tsukurad:synthetic", "code": "cyfra-21-1", "display": disp}]
            interp = "H" if val > hi else ("L" if val < lo else "N")
            add("Observation", f"syn-{key}-obs-{n_obs:03d}", {
                "status": "final",
                "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category",
                                          "code": "laboratory", "display": "Laboratory"}]}],
                "code": cc,
                "subject": {"reference": pid},
                "encounter": {"reference": f"Encounter/{eid}"},
                "effectiveDateTime": f"{d}T08:30:00Z",
                "valueQuantity": {"value": val, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit},
                "interpretation": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                                                "code": interp}]}],
                "referenceRange": [{"low": {"value": lo, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit},
                                    "high": {"value": hi, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit}}],
            })
    # glucose series (own ids, so the numbering of the other observations never shifts)
    for g, (d, val, time, note) in enumerate(spec.get("glucose", []), 1):
        code, disp, unit, (lo, hi) = GLUCOSE
        enc = next((f"Encounter/syn-{key}-enc-{i:03d}" for i, v in enumerate(spec["visits"], 1) if v["date"] == d), None)
        res = {
            "status": "final",
            "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category",
                                      "code": "laboratory", "display": "Laboratory"}]}],
            "code": {"text": disp, "coding": [{"system": "http://loinc.org", "code": code, "display": disp}]},
            "subject": {"reference": pid},
            "effectiveDateTime": f"{d}T{time}:00Z",
            "valueQuantity": {"value": val, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit},
            "interpretation": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                                            "code": "H" if val > hi else ("L" if val < lo else "N")}]}],
            "referenceRange": [{"low": {"value": lo, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit},
                                "high": {"value": hi, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit}}],
        }
        if enc:
            res["encounter"] = {"reference": enc}
        if note:
            res["note"] = [{"text": note}]
        add("Observation", f"syn-{key}-obs-glu-{g:03d}", res)
    enc_by_date = {v["date"]: f"Encounter/syn-{key}-enc-{i:03d}" for i, v in enumerate(spec["visits"], 1)}
    for j, (drug, authored, start, stop, sig, status) in enumerate(spec["meds"], 1):
        rx, name = RX[drug]
        period = {"start": start}
        if stop:
            period["end"] = stop
        res = {
            "status": status, "intent": "order",
            "medication": {"concept": {"coding": [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm",
                                                   "code": rx, "display": name}], "text": name}},
            "subject": {"reference": pid},
            "authoredOn": authored,
            "dosageInstruction": [{"text": sig, "timing": {"repeat": {"boundsPeriod": period}}}],
            "dispenseRequest": {"validityPeriod": period},
        }
        if authored in enc_by_date:
            res["encounter"] = {"reference": enc_by_date[authored]}
        add("MedicationRequest", f"syn-{key}-med-{j:03d}", res)
    return {"resourceType": "Bundle", "type": "transaction", "entry": entries}


if __name__ == "__main__":
    for key, spec in PATIENTS.items():
        b = build(key, spec)
        (OUT / f"siim{key}.json").write_text(json.dumps(b, indent=2, ensure_ascii=False) + "\n")
        print(key, len(b["entry"]))
