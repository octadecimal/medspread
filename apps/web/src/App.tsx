import type { AuthAccount, RuntimeConfig } from '@medspread/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { apiRequest, sessionExpired } from './api';
import { ClinicSettings } from './ClinicSettings';
import { Medications } from './catalog/Medications';
import { Meetings } from './catalog/Meetings';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { MyDay } from './MyDay';
import { Patients } from './patients/Patients';
import { RouteError } from './RouteError';
import { SignIn } from './SignIn';
import { Today } from './Today';

const pages = ['Patients', 'Medications', 'Meetings', 'Settings'] as const;
const sessionChanged = 'medspread:session-changed';

function notifySessionChange() {
  localStorage.setItem(sessionChanged, 'changed');
  localStorage.removeItem(sessionChanged);
}

export function App() {
  const session = useResource<AuthAccount | null>('/auth/session', null);
  const { retry: retrySession, loading } = session;
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  useEffect(() => {
    const recheck = () => {
      setSignOutError('');
      loading.set(true);
      retrySession();
    };
    const syncTabs = (event: StorageEvent) => {
      if (event.key === sessionChanged && event.newValue) recheck();
    };
    window.addEventListener(sessionExpired, recheck);
    window.addEventListener('storage', syncTabs);
    return () => {
      window.removeEventListener(sessionExpired, recheck);
      window.removeEventListener('storage', syncTabs);
    };
  }, [loading, retrySession]);

  const account = session.data.get({ noproxy: true });
  if (session.loading.get() || session.failure.get()) return <>
    <header className="masthead"><div className="shell"><Link className="brand" to="/">medspread</Link></div></header>
    <main className="shell content">
      {session.loading.get() ? <p role="status">Checking sign-in…</p>
        : <LoadError message={session.failure.get()} retry={retrySession} />}
    </main>
  </>;

  if (!account) return <SignIn onSignedIn={(signedIn) => {
    session.data.set(signedIn);
    notifySessionChange();
  }} />;
  const signOut = async () => {
    setSigningOut(true);
    setSignOutError('');
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
      session.data.set(null);
      notifySessionChange();
    } catch (error) {
      setSignOutError(errorMessage(error));
    } finally {
      setSigningOut(false);
    }
  };
  const accountControls = <div className="ml-auto flex items-center gap-2">
    <span className="muted min-w-0 [overflow-wrap:anywhere]">{account.name}</span>
    <button className="shrink-0" type="button" disabled={signingOut} onClick={() => void signOut()}>Sign out</button>
  </div>;
  const error = signOutError && <p className="error" role="alert">{signOutError}</p>;
  if (account.role === 'admin') return <StaffApp accountControls={accountControls} error={error} />;

  return <>
    <header className="masthead"><div className="shell">
      <Link className="brand" to="/">medspread</Link>{accountControls}
    </div></header>
    <main className="shell content max-w-2xl">
      {error}
      <Routes>
        <Route path="/" element={<MyDay key={account.username} />} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
    </main>
  </>;
}

function StaffApp({ accountControls, error }: { accountControls: ReactNode; error: ReactNode }) {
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
            <span className="shrink-0 whitespace-nowrap text-xs text-slate-600"
              role="status" title="Future administrations allowed for testing">Development mode</span>
          )}
          {accountControls}
        </div>
      </header>
      <main className="shell content">
        {error}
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
