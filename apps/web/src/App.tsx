import type { RuntimeConfig } from '@medspread/contracts';
import { Link, NavLink, Route, Routes } from 'react-router';
import { ClinicSettings } from './ClinicSettings';
import { Medications } from './catalog/Medications';
import { Meetings } from './catalog/Meetings';
import { useResource } from './catalog/resource';
import { Patients } from './patients/Patients';
import { RouteError } from './RouteError';
import { Today } from './Today';

const pages = ['Patients', 'Medications', 'Meetings', 'Settings'] as const;

export function App() {
  const config = useResource<RuntimeConfig | null>('/runtime-config', null);
  const developmentMode = config.data.get()?.allowFutureAdministrations === true;
  return (
    <>
      <header className="masthead">
        <div className="shell">
          <Link className="brand" to="/">medspread</Link>
          <nav className="tabs order-3 w-full sm:order-none sm:w-auto" aria-label="Main navigation">
            {pages.map((label) => (
              <NavLink key={label} className="nav-link" to={'/' + label.toLowerCase()}>{label}</NavLink>
            ))}
          </nav>
          {developmentMode && (
            <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-slate-600"
              role="status" title="Future administrations allowed for testing">Development mode</span>
          )}
        </div>
      </header>
      <main className="shell content">
        <Routes>
          <Route path="/" element={<Today />} />
          <Route path="/patients/:patientId?/:tab?" element={<Patients />} />
          <Route path="/medications" element={<Medications />} />
          <Route path="/meetings" element={<Meetings />} />
          <Route path="/settings" element={<ClinicSettings showDebug={import.meta.env.DEV && config.data.get()?.debugTools === true} />} />
          <Route path="*" element={<RouteError message="Page not found." />} />
        </Routes>
      </main>
    </>
  );
}
