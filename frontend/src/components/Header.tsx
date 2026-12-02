import { SETTINGS_AVAILABLE } from '@/api/client';
import { AutoDemoButton, DemoCaption } from '@/components/AutoDemoButton';
import { RulesButton } from '@/components/RulesDialog';
import { SettingsButton } from '@/components/SettingsDialog';
import { useDemoStore } from '@/demo/useDemoStore';
import { usePublicConfig } from '@/store/usePublicConfig';

export function Header() {
  // Settings stay hidden until the server has said whether this is a public demo (no flash), and always in public mode.
  const showSettings = usePublicConfig((s) => SETTINGS_AVAILABLE && s.loaded && !s.config?.publicMode);
  const captioned = useDemoStore((s) => s.caption !== '');
  return (
    <header className="flex h-10 shrink-0 items-center gap-4 border-b border-slate-300 bg-white px-4">
      <div className="text-lg font-bold tracking-tight">OncoTimeline</div>
      {!captioned && <div className="hidden text-sm text-slate-600 md:block">FHIR R5 + DICOMweb on one timeline · driven by chat</div>}
      <DemoCaption />
      <div className={captioned ? 'hidden shrink-0 text-sm font-semibold text-slate-700 xl:block' : 'ml-auto text-sm font-semibold text-slate-700'}>Synthetic demo data. Not for clinical use.</div>
      <div className={captioned ? 'ml-auto' : ''}><AutoDemoButton /></div>
      <RulesButton />
      {showSettings && <SettingsButton />}
    </header>
  );
}
