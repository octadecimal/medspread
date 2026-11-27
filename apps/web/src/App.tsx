import type { AuthAccount, RuntimeConfig } from '@medspread/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { apiRequest, sessionExpired } from './api';
import { ClinicSettings } from './ClinicSettings';
import { Medications } from './catalog/Medications';
import { Meetings } from './catalog/Meetings';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { MyDay } from './MyDay';
import { isAndroidApp, clearDeliveredNotifications } from './native-notifications';
import { NotificationPreferences } from './NotificationPreferences';
import { Patients } from './patients/Patients';
import { PatientRequests } from './requests/PatientRequests';
import { StaffDirectory } from './requests/StaffDirectory';
import { StaffRequests } from './requests/StaffRequests';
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
  const navigate = useNavigate();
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
    if (signedIn.role !== 'admin') navigate('/', { replace: true });
    session.data.set(signedIn);
    notifySessionChange();
  }} />;
  const signOut = async () => {
    setSigningOut(true);
    setSignOutError('');
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
      await clearDeliveredNotifications().catch(() => {});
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
  if (account.role === 'admin') return <AdminApp accountControls={accountControls} error={error} />;
  if (account.role === 'staff') return <StaffApp key={account.username} accountControls={accountControls} error={error} />;
  return <PatientApp key={account.username} username={account.username} accountControls={accountControls} error={error} />;
}

type AppShellProps = { accountControls: ReactNode; error: ReactNode };

function PatientApp({ accountControls, error, username }: AppShellProps & { username: string }) {
  const main = useRef<HTMLElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [dayRevision, setDayRevision] = useState(0);
  const showDay = useRef<() => void>();
  // Keep the native listener subscribed across route changes.
  const openDay = useCallback(() => showDay.current?.(), []);
  useLayoutEffect(() => {
    showDay.current = () => {
      if (pathname === '/') setDayRevision((revision) => revision + 1);
      else navigate('/');
    };
  }, [navigate, pathname]);
  useEffect(() => { main.current?.focus(); }, [pathname]);
  useLayoutEffect(() => {
    const bar = navigation.current!;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--patient-nav-height', bar.offsetHeight + 'px');
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(bar, { box: 'border-box' });
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--patient-nav-height');
    };
  }, []);
  return <>
    <header className="masthead"><div className="shell">
      <Link className="brand" to="/">medspread</Link>{accountControls}
    </div></header>
    <nav ref={navigation} className="patient-navigation" aria-label="Patient navigation">
      <NavLink end className="nav-link" to="/">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <rect x="3.5" y="5.5" width="17" height="15" rx="2" />
          <path d="M8 3.5v4m8-4v4M4 10h16" />
        </svg>
        <span>My Day</span>
      </NavLink>
      <NavLink className="nav-link" to="/requests">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
          <path d="M4 5.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 3v-3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" />
        </svg>
        <span>Requests</span>
      </NavLink>
    </nav>
    <main className="shell content patient-content max-w-2xl" ref={main} tabIndex={-1}>
      {error}
      <Routes>
        <Route path="/" element={<MyDay key={dayRevision} />} />
        <Route path="/requests" element={<PatientRequests />} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
      {isAndroidApp() && <div hidden={pathname !== '/'}>
        <NotificationPreferences username={username} openDay={openDay} />
      </div>}
    </main>
  </>;
}

function StaffApp({ accountControls, error }: AppShellProps) {
  return <>
    <header className="masthead"><div className="shell">
      <Link className="brand" to="/">medspread</Link>
      <nav className="tabs order-3 w-full sm:order-none sm:w-auto" aria-label="Main navigation">
        <NavLink end className="nav-link" to="/">Dashboard</NavLink>
        <NavLink className="nav-link" to="/staff/requests">My requests</NavLink>
      </nav>
      {accountControls}
    </div></header>
    <main className="shell content">
      {error}
      <Routes>
        <Route path="/" element={<><h1>Dashboard</h1><StaffRequests dashboard /></>} />
        <Route path="/staff/requests" element={<><h1>My requests</h1><StaffRequests /></>} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
    </main>
  </>;
}

function AdminApp({ accountControls, error }: AppShellProps) {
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
          <Route path="/settings/staff" element={<StaffDirectory />} />
          <Route path="*" element={<RouteError message="Page not found." />} />
        </Routes>
      </main>
    </>
  );
}
