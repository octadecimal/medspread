import { useHookstate } from '@hookstate/core';
import { ClinicSettings } from './ClinicSettings';
import { Drugs } from './catalog/Drugs';
import { Meetings } from './catalog/Meetings';
import { Patients } from './patients/Patients';

const pages = ['Patients', 'Drugs', 'Meetings', 'Settings'] as const;

export function App() {
  const page = useHookstate<(typeof pages)[number]>('Patients');
  const current = page.get();
  return (
    <>
      <header className="masthead">
        <div className="shell">
          <span className="brand">medspread</span>
          <nav className="tabs" aria-label="Main navigation">
            {pages.map((label) => (
              <button type="button" key={label} aria-current={current === label ? 'page' : undefined}
                onClick={() => page.set(label)}>{label}</button>
            ))}
          </nav>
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
