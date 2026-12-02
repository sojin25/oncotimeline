import { DemoCursor } from '@/components/DemoCursor';
import { Header } from '@/components/Header';
import { PatientList } from '@/components/PatientList';
import { PatientScreen } from '@/components/PatientScreen';
import { useEffect } from 'react';
import { getSettings, SERVER_DOWN, SETTINGS_AVAILABLE } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { usePublicConfig } from '@/store/usePublicConfig';

export function App() {
  const screen = useAppStore((s) => s.screen);
  const setLlmInfo = useAppStore((s) => s.setLlmInfo);
  useEffect(() => {
    // Which provider is active (for the "Experimental" note and the on-prem badge). Best effort.
    if (SETTINGS_AVAILABLE) getSettings().then((s) => setLlmInfo(s.provider, s.onPrem)).catch(() => undefined);
  }, [setLlmInfo]);
  const loadError = useAppStore((s) => s.loadError);
  const loadPublic = usePublicConfig((s) => s.load);
  useEffect(() => { void loadPublic(); }, [loadPublic]);
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <Header />
      {loadError && (
        <div role="alert" className="mx-3 mt-2 shrink-0 rounded-lg border-2 border-red-700 bg-red-50 px-3 py-1.5 text-base font-semibold text-red-900">
          {loadError}{loadError === SERVER_DOWN ? '. Check that the server is running, then reload the page.' : ''}
        </div>
      )}
      {screen === 'list' ? <PatientList /> : <PatientScreen />}
      <DemoCursor />
    </div>
  );
}
