import { useEffect } from 'react';
import { Play, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Chat, LIVE_URL } from '@/components/Chat';
import { RECORDED } from '@/api/client';
import { startAutoDemo } from '@/demo/autoDemo';
import { useDemoStore } from '@/demo/useDemoStore';
import { SEARCH_EXAMPLES } from '@/lib/searchExamples';
import { useAppStore } from '@/store/useAppStore';

/** The one notice of the public demo (replaces three stacked ones). */
function RecordedNotice() {
  return (
    <div role="note" className="shrink-0 rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm leading-snug text-slate-700">
      <span className="font-semibold text-slate-900">Public demo.</span> Synthetic data; the AI answers were recorded earlier, so nothing runs live here. The full app on GitHub runs live with your own API key or a local model.
      {LIVE_URL && (
        <>
          {' '}
          <a href={LIVE_URL} target="_blank" rel="noreferrer" className="font-semibold text-blue-700 underline">Try the live version →</a>
        </>
      )}
    </div>
  );
}

function Intro() {
  const busy = useAppStore((s) => s.chatBusy);
  const sendSearch = useAppStore((s) => s.sendSearch);
  const running = useDemoStore((s) => s.status === 'running');
  return (
    <section aria-label="Introduction" className="flex shrink-0 flex-col gap-3 rounded-xl border border-slate-300 bg-slate-50 px-4 py-3">
      <p className="max-w-3xl text-lg leading-snug text-slate-900">
        See the whole patient in seconds — imaging, reports, pathology, clinic notes, labs and medications on one timeline, with AI summaries that link back to the source.
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button className="min-h-11" disabled={running} onClick={() => void startAutoDemo()}>
          <Play size={18} aria-hidden /> Watch the 70-second demo
        </Button>
        <div className="text-sm text-slate-600">or search all patients:</div>
      </div>
      <div className="flex flex-wrap gap-2">
        {SEARCH_EXAMPLES.map((q, i) => (
          <button
            key={q}
            type="button"
            data-demo={`search-example-${i}`}
            disabled={busy}
            onClick={() => void sendSearch(q)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-slate-400 bg-white px-3 text-sm hover:bg-blue-50 disabled:opacity-50"
          >
            <Search size={14} aria-hidden /> {q}
          </button>
        ))}
      </div>
    </section>
  );
}

export function PatientList() {
  const patients = useAppStore((s) => s.patients);
  const filter = useAppStore((s) => s.filter);
  const apply = useAppStore((s) => s.applyUiAction);
  const loadPatients = useAppStore((s) => s.loadPatients);
  const loadError = useAppStore((s) => s.loadError);

  useEffect(() => { void loadPatients(); }, [loadPatients]);

  const sorted = [...patients].sort((a, b) => Number(b.hasImages) - Number(a.hasImages));
  const rows = filter ? sorted.filter((p) => filter.patientIds.includes(p.id)) : sorted;
  // Matches that are not in this list (the recorded demo lists only a few patients): counted, not shown as rows,
  // because their names are not known here.
  const unlisted = filter ? filter.patientIds.filter((id) => !patients.some((p) => p.id === id)).length : 0;
  const noMatch = filter !== null && filter.patientIds.length === 0;
  const withImages = patients.filter((p) => p.hasImages).length;
  const countText = filter
    ? noMatch ? '0 match' : `${filter.patientIds.length} match`
    : `${patients.length} patients · ${withImages} with images`;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px] gap-3 px-3 py-2">
      <main className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-slate-300 bg-white p-4">
        {RECORDED && <RecordedNotice />}
        {!filter && <Intro />}
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-bold">Patients</h1>
          <div className="text-[15px] text-slate-600">{patients.length === 0 ? (loadError ? 'No data' : 'Loading…') : countText}</div>
        </div>

        {filter && (
          <div className="flex shrink-0 flex-col gap-2 rounded-xl border border-slate-400 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="text-sm font-semibold text-slate-600">FHIR search</div>
              <Button variant="outline" className="ml-auto min-h-9" data-demo="show-all" onClick={() => apply({ type: 'clear_filter' })}>Show all patients</Button>
            </div>
            {filter.queries.length > 0 && (
              <div className="max-h-28 overflow-auto whitespace-nowrap rounded-lg bg-slate-100 px-3 py-2 font-mono text-[13px] leading-6">
                {filter.queries.map((q) => <div key={q} className="break-all">{decodeURIComponent(q)}</div>)}
              </div>
            )}
          </div>
        )}

        {noMatch ? (
          <div role="status" className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-6 text-center">
            <div className="text-lg font-semibold">No patients match</div>
            <div className="mt-1 text-sm text-slate-600">Try different words, or show everyone again.</div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[560px] border-collapse text-left">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-300 text-sm font-semibold text-slate-600">
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Main diagnosis</th>
                  <th className="px-3 py-2">Images</th>
                  <th className="px-3 py-2">Reports</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => apply({ type: 'open_patient', patientId: p.id })}
                    className="cursor-pointer border-b border-slate-200 text-base hover:bg-blue-50"
                  >
                    <td className="px-3 py-2 font-semibold">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); apply({ type: 'open_patient', patientId: p.id }); }}
                        data-demo={`patient-${p.id}`}
                        className="text-left underline-offset-2 hover:underline"
                      >
                        {p.name}
                      </button>
                      {p.hasImages && (
                        <span className="ml-2 rounded-full border border-blue-700 px-2 py-0.5 align-middle text-xs font-semibold text-blue-700">SIIM images</span>
                      )}
                      {p.hasClinical && (
                        <span className="ml-2 rounded-full border border-violet-700 px-2 py-0.5 align-middle text-xs font-semibold text-violet-700">Clinical record</span>
                      )}
                      {filter?.reasons[p.id] && <div className="text-[13px] font-normal text-blue-700">{filter.reasons[p.id]}</div>}
                    </td>
                    <td className="px-3 py-2">
                      <div className={p.mainDiagnosis ? '' : 'text-slate-500'}>{p.mainDiagnosis ?? 'Not recorded'}</div>
                    </td>
                    <td className="px-3 py-2 text-sm text-slate-600">{p.imageKinds.length ? p.imageKinds.join(', ') : '—'}</td>
                    <td className="px-3 py-2 text-sm text-slate-600">{p.reportCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {unlisted > 0 && (
              <div role="status" className="px-3 py-2 text-sm text-slate-600">
                {rows.length === 0 ? '' : '+ '}{unlisted} more matching {unlisted === 1 ? 'patient is' : 'patients are'} not included in this demo.
              </div>
            )}
          </div>
        )}
      </main>
      <Chat scope="list" />
    </div>
  );
}
