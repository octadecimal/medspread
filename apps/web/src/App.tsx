import { useHookstate } from '@hookstate/core';
import type { RuntimeConfig } from '@medspread/contracts';
import { ClinicSettings } from './ClinicSettings';
import { Drugs } from './catalog/Drugs';
import { Meetings } from './catalog/Meetings';
import { useResource } from './catalog/resource';
import { Patients } from './patients/Patients';

const pages = ['Patients', 'Drugs', 'Meetings', 'Settings'] as const;

export function App() {
  const page = useHookstate<(typeof pages)[number]>('Patients');
  const current = page.get();
  const config = useResource<RuntimeConfig | null>('/runtime-config', null);
  return (
    <>
      <header className="masthead">
        <div className="shell">
          <span className="brand">medspread</span>
          <nav className="tabs order-3 w-full sm:order-none sm:w-auto" aria-label="Main navigation">
            {pages.map((label) => (
              <button type="button" key={label} aria-current={current === label ? 'page' : undefined}
                onClick={() => page.set(label)}>{label}</button>
            ))}
          </nav>
          {config.data.get()?.allowFutureAdministrations === true && (
            <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-slate-600"
              role="status" title="Future administrations allowed for testing">Development mode</span>
          )}
        </div>
      </header>
      <main className="shell content">
        {current === 'Patients' && <Patients />}
        {current === 'Drugs' && <Drugs />}
        {current === 'Meetings' && <Meetings />}
        {current === 'Settings' && <ClinicSettings />}
      </main>
    </>
  );
}
