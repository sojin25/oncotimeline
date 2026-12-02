# OncoTimeline

**See the whole patient in seconds, and know what can fool you before you read.** OncoTimeline puts imaging, radiology reports, pathology, diagnoses, clinic notes, labs and medications on one timeline, so a radiologist can grasp a patient's story before reading a follow-up scan. AI summaries always link back to their source records, and **Check before reading** flags what in the record can confound the scan in front of you (chemotherapy a week ago, steroids, a glucose of 208, G-CSF), each flag linked to its source.

Team **tsukurad** · RSNA 2026 Vibe Coding Hackathon

This repository is the source code as submitted (a clean copy of our working repository, without internal notes). Live demo: https://sojin25.github.io/oncotimeline-demo/ · 86-second walkthrough: https://sojin25.github.io/oncotimeline-demo/media/oncotimeline-demo.mp4

> Not for clinical use. Synthetic and de-identified data only. No real patient data.

## Background and design (the presentation)

The finalist talk is the 86-second video, then the points below. Video: https://sojin25.github.io/oncotimeline-demo/media/oncotimeline-demo.mp4

### Why

A radiologist's job is reading images. But before every image there is another kind of reading: the chart, the prior reports, the pathology, the labs, the treatment. That text and those numbers sit in different systems, and the time before a study is short. OncoTimeline reads the record for you, shows it on one timeline with sources, and checks it for what can fool the reader (*Check before reading*).

### Our own small EHR and PACS

We copied the SIIM hackathon data (FHIR R5 and DICOMweb, mock and synthetic patients, with the SIIM server lead's permission) to a laptop and started our own electronic health record and PACS there, both in Docker: **HAPI FHIR** as the EHR and **Orthanc** as the PACS. The app talks to them only through the standards, so it can be pointed at a hospital system in the same way.

```mermaid
flowchart LR
  SIIM["SIIM hackathon server<br/>FHIR R5 + DICOMweb<br/>(read once, GET only)"] -- copy --> HAPI
  SIIM -- copy --> ORTHANC
  subgraph Docker["Docker on one laptop"]
    HAPI["HAPI FHIR = EHR<br/>notes, labs, medications, reports"]
    ORTHANC["Orthanc = PACS<br/>CT, PET/CT, MRI (DICOMweb)"]
  end
  APP["OncoTimeline<br/>timeline, viewer, rule engine,<br/>citation checks, spending limits"]
  APP -- FHIR --> HAPI
  APP -- DICOMweb --> ORTHANC
  APP -- text only --> LLM["Claude API<br/>or a local open-weight model<br/>(chosen in Settings)"]
```

### The AI and its cost

The app uses the Claude API, paid from the USD 100 API credit that the hackathon provided. The server enforces a limit of **USD 3 per patient**. In practice a patient costs **less than USD 1**: one Summarize is under USD 0.10 and repeated questions are answered from a cache at USD 0, so the limit is normally never reached. All development and demos so far used about USD 2 of AI cost in the app.

### Patient data and the cloud

Sending EHR and PACS data to a cloud AI needs great care. Two ways are realistic today:

1. **Cloud, done carefully.** On AWS or Google Cloud, (a) build a closed private network between the hospital and the cloud, and (b) use the model through Amazon Bedrock or Vertex AI, under terms that inputs are not used for training.
2. **On-premises.** Run an open-weight model inside the hospital, so nothing leaves the building. On a laptop, a 9-billion-parameter open-weight model wrote a fully cited summary in 8.5 seconds at no API cost.

OncoTimeline supports both: in **Settings** you switch between a cloud API (Claude, OpenAI) and a local open-weight model. The timeline, the reading rules and the citation checks are the same either way.

This demo has no private network. It uses only mock and synthetic patients, so its data is public by design; with real patients, one of the two ways above comes first.

### Acknowledgement

*Check before reading* was suggested during the hackathon by Ibraheem Shaikh, a radiology resident at BIDMC, in a Slack message: flag FDG confounders on each PET, such as dexamethasone or hyperglycemia, a scan too soon after a chemotherapy cycle, G-CSF marrow uptake, a recent biopsy site, post-radiation inflammation. It was in the product an hour later, and it led us to rebuild the program so that radiologists can build in the specific knowledge and guidelines they need before reading. Thank you.

## Three ways to see it

| | What it is | AI | Data |
|---|---|---|---|
| **① Public demo** — https://sojin25.github.io/oncotimeline-demo/ | A static page that replays answers recorded earlier, with a 90-second **Auto demo**. No server, no keys. | Recorded answers from Claude Sonnet 5.5; questions that were not recorded get a short notice | Three demo patients (SIIM hackathon mock patients plus clearly labelled synthetic clinic records) |
| **② This repository** | The real app. Every AI answer is computed when you ask. | Claude (default), OpenAI, or a local open-weight model (on-prem) — chosen in Settings | Your own local FHIR and DICOMweb servers, seeded from the SIIM hackathon server with your own key |
| **③ Live presentation** | The real app on the presenter's laptop. The demo-script answers were generated once beforehand, so they appear instantly at no cost; anything else is computed live. | Claude Sonnet 5.5 | Local servers only — works without the SIIM server or venue Wi-Fi |

## What it does

- **Check before reading.** When you open a PET, the app checks the record for what can confound FDG uptake: chemotherapy within 14 days, steroids, glucose of 200 mg/dL or more, G-CSF, a recent biopsy, radiation, time since starting a checkpoint inhibitor. Each caution states the fact ("Chemotherapy ended 7 days before this scan"), why it matters, and links to the source record. The cautions stay visible beside the chat, and Summarize reads the scan with them in mind. They are produced by rules, not by the AI: same result every time, no cost, never an invented source. *(Idea: Ibraheem Shaikh, radiology resident, BIDMC.)*
- **Rules you can read and extend.** *Rules* (top right) lists every rule in plain words. Describe a new one in plain language ("Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days"): the AI drafts the rule, the server tests it against every patient and shows what it would flag, and it is saved only when a person accepts it. The AI helps write rules; it never decides a caution at reading time. The same rules are available to other AI tools through an MCP server.
- **Search across patients.** Ask on the list screen ("Patients with lung cancer who had a PET/CT"): the AI turns the question into FHIR searches, the server validates and runs them, the table is filtered with a one-line reason per patient, and the executed FHIR queries are shown.
- **One timeline per patient.** Lanes for imaging, reports, pathology, diagnoses, visits, lab trends (e.g. CEA as a sparkline) and medication courses. A toolbar and an overview strip let you zoom out to the whole record or drag to focus on a period. Hover any mark for a readable summary.
- **Image and text side by side.** Click an item: the image opens bottom-left (scroll through slices; two scans side by side when comparing), the report or clinic note bottom-right. Everything fits on one screen.
- **Summaries you can check.** When a patient opens, a short course summary is waiting in the chat. Every sentence carries a citation that opens its source.
- **Summarize.** Pick lanes (click a lane name, Shift-click to add more) or items, or just open a study, and press Summarize: **1. Course so far** and **2. What to look at now** for the study being read, a details table, and *Copy as clinical history* for the report.
- **AI Focus.** Highlights the items related to what you selected and says what to look for; when comparing two scans, what stayed the same, what changed, and where things stand now.
- **Suggestions are kept apart.** Any AI suggestion appears in a separate amber box, always captioned "AI-generated suggestion. Not medical advice. Verify with the source record."
- **Citations are checked by the server.** An id the model invents never reaches the screen, whichever model is used.

## Keeping AI cost under control

A long record can make one click expensive (one early Summarize on a Synthea patient cost $0.25 and took over a minute). The app is designed around that:

1. **Narrow first.** If a Summarize would cover more than 40 items (lab values count once per test), the app asks you to pick a period or lanes, or to summarize the last 12 months.
2. **A small model pre-digests the notes.** Clinic notes are turned into short structured facts once by Claude Haiku 5.5 (measured: about $0.0002 per note, one sixth of the text) and cached; the main model reads those facts, not the full notes.
3. **Tables are built without AI.** The details table comes straight from the records; the model only writes the course, the points to look at and the clinical history.
4. **Repeated prescriptions are merged** into one medication course (129 orders → 9 courses for one patient).
5. **Hard limits.** $3 per patient and $60 in total (configurable), identical requests are answered from a cache at $0, and the chat always shows the model name and the amount spent for the current patient.

## Choose your model (cloud or on-prem)

Open **Settings** (top right) to pick a provider and models, and to register API keys. Keys are stored only on your computer (`data/settings.json`, owner-only permissions) and are never shown in full; the Settings API only accepts requests from the same machine. You can also use `.env` (see `.env.example`).

| Provider | Models | Cost |
|---|---|---|
| Claude (Anthropic) | Claude Sonnet 5.5 (default), Claude Opus 5.5, Claude Haiku 5.5 (default for note structuring) | Counted against the limits |
| OpenAI | e.g. gpt-6 | Counted when the price is known |
| Local server (OpenAI-compatible: Ollama, vLLM, LM Studio) | Any installed model, e.g. Qwen | On-prem, no API cost |

Measured on a MacBook with Ollama (patient "Andy", thinking turned off): Qwen 9B wrote the opening summary in 8.5 s with every citation valid; Qwen 27B in 40 s. Answers from non-Claude models are marked *Experimental*. The demo and presentation use Claude.

## How it is built

```
Browser (React + Vite + TypeScript)
   │  /api/...
   ▼
FastAPI backend (Python, uv) — chat tools, citation checks, cost limits, LLM providers
   ├─ Reading rules (JSON) → rule engine → "Check before reading" (no AI)
   ├─ HAPI FHIR R5 server (Docker, :8090)
   ├─ Orthanc with DICOMweb (Docker, :8042)
   └─ LLM: Claude API / OpenAI API / local OpenAI-compatible server

Seeding (once): SIIM hackathon server (read-only GET, rate-limited) → local cache → HAPI / Orthanc
                synthetic clinic records (seed/synthetic/) → HAPI
```

| Folder | Contents |
| --- | --- |
| `frontend/` | React app: timeline, panes, chat, Settings; real / mock / recorded data modes |
| `backend/` | FastAPI app, SIIM client, seeding, timeline builder, reading rules and rule engine, cross-patient search, LLM providers, cost limits, MCP server, demo prewarm and export |
| `deploy/`, `.devcontainer/` | GitHub Codespaces setup (one port, public mode) and demo-data export/import |
| `seed/synthetic/` | Synthetic clinic records (visits, notes, labs, medications) for three SIIM mock patients, tagged `synthetic-addon` |

## Running it locally

Requires Docker, Node.js and [uv](https://docs.astral.sh/uv/).

```bash
cp .env.example .env            # add your SIIM key and an LLM key (or use Settings later)
docker compose up -d            # HAPI FHIR (:8090) + Orthanc (:8042)

cd backend
uv run python -m app.seed                                       # FHIR: 10 SIIM + 40 Synthea patients + synthetic add-ons
uv run python -m app.seed --dicom siimandy siimjoe siimsally    # images (takes a while; resumable)
uv run uvicorn app.main:app --port 8001

cd ../frontend
npm install
npx vite --port 5180            # open http://localhost:5180
```

Optional:

```bash
cd backend
uv run python -m app.prewarm --dry-run          # estimate the cost of pre-computing the demo-script answers
uv run python -m app.prewarm                     # run it (answers are cached; replays cost $0)
uv run python -m app.prestructure <patientId> --dry-run   # estimate note structuring for a patient with many notes
uv run python -m app.export_demo <outdir>        # write the static files for the public demo (scans for secrets)

cd ../frontend
VITE_DATA_MODE=mock npm run build                # UI only, made-up data
VITE_DATA_MODE=recorded npm run build            # replay mode for the public demo
```

## Run it in GitHub Codespaces (live AI, no SIIM key)

This repository can run the whole app, including the demo data, in a GitHub Codespace.

1. Add a repository Codespaces secret `ANTHROPIC_API_KEY` (Settings > Secrets and variables > Codespaces), or paste your own key into Settings (top right) after it starts.
2. Code > Codespaces > New with options > Machine type: 4-core. Wait until the terminal shows `[up] ready: https://<codespace>-8080.app.github.dev` (the first start builds the images and loads the demo data; it takes a while).
3. Open port 8080 ("OncoTimeline") in the Ports tab. The port is Private: only you can open it.

Demo data (SIIM sample patients and synthetic records) is fetched from a `seed-v1` release of the repository the codespace was created from. This public copy does not redistribute the SIIM dataset, so it has no such release: seed your own servers with your SIIM hackathon key (see *Running it locally*), or export them with `deploy/seed/export.sh` and attach the files to a release named `seed-v1` in your fork. The data servers (HAPI, Orthanc) are not exposed; only port 8080 is.

Public mode (for sharing a live-AI URL): `bash deploy/codespaces/up.sh public`, then set port 8080 to Public. Public mode turns the Settings API off, caps total AI spend at $30, and stops live AI at 2026-12-04 18:00 CT (recorded answers keep working). `bash deploy/codespaces/up.sh normal` switches back.

Cost: the free plan includes 120 core-hours per month (30 hours on a 4-core machine). Stop or delete the codespace when done. Details: `deploy/codespaces/README.md` (Japanese).

## MCP server (reading rules)

The reading rules can be used from Claude Desktop, Claude Code or any MCP client:

```bash
cd backend && uv run python -m app.mcp_server      # stdio
# Claude Code:
claude mcp add oncotimeline-rules -- uv run --directory /ABS/PATH/backend python -m app.mcp_server
```

Tools: `list_rules`, `test_rule` (runs a rule against every patient, no AI), `propose_rule` (asks the AI to draft a rule; costs money), `save_rule` (only with `confirmed_by_user=true`, after a person has seen the rule and its test result), `set_rule_enabled`, `get_reading_flags`, `list_patients`. Built-in rules live in `backend/app/rules_default.json`; rules you add are stored in `data/rules.json`.

## Data

- **SIIM Hackathon Dataset** (FHIR R5 + DICOMweb): 10 mock patients with imaging, radiology reports and pathology.
- **Synthea** synthetic patients on the same server: clinic records, labs and medications.
- **Synthetic add-ons we wrote** for three SIIM mock patients (Andy, Joe, Sally) so that images and clinic records exist for the same patient. Every resource is tagged and the UI labels them "Synthetic".

## Limitations

Demo only, not for clinical use. Summaries are limited to the records provided and can still be wrong; every statement links to its source so it can be checked. The reading rules are reminders, not diagnoses: their thresholds are first-pass values that a department would review, they depend on drug and lab names being recorded, and they cannot see the images (for example, whether a biopsy sampled the most FDG-avid lesion). Before anyone relied on it: validation by radiologists on real (de-identified) cases, testing against hospital FHIR/DICOMweb servers, and a review of how suggestions are worded.

## How we built it

The team lead (a radiologist) wrote the requirements and made the product decisions; almost all code was written by Claude Code, which ran a small team of agents in parallel (UI, backend, data research, reviewers). We clicked through a mock-up first and changed the design from it, connected real data next, and had the citation and cost logic reviewed independently by two reviewers (Claude and Codex) before calling it done. On the second day a radiology resident we had invited on Slack suggested flagging FDG confounders; it was in the product about an hour later, and that led to making the rules data that clinicians can extend themselves.
