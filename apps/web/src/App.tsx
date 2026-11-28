import type { AuthAccount, RuntimeConfig } from '@medspread/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router';
import { apiRequest, holdSessionRequests, sessionExpired } from './api';
import { Groups } from './attendance/Groups';
import { ClinicSettings } from './ClinicSettings';
import { Medications } from './catalog/Medications';
import { Meetings } from './catalog/Meetings';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { MyDay } from './MyDay';
import { clearDeliveredNotifications, useNativeNotifications, type DayNotificationTap } from './native-notifications';
import { NotificationPreferences, useNotificationPreferences } from './NotificationPreferences';
import { Patients } from './patients/Patients';
import { PatientRequests } from './requests/PatientRequests';
import { StaffDirectory } from './requests/StaffDirectory';
import { StaffRequests } from './requests/StaffRequests';
import { MedicationRounds } from './rounds/MedicationRounds';
import { RouteError } from './RouteError';
import { ShiftHandoff } from './ShiftHandoff';
import { SignIn } from './SignIn';
import { TextSizePreferences } from './TextSizePreferences';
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
  const { retry: retrySession } = session;
  const account = session.data.get({ noproxy: true });
  const loading = session.loading.get();
  const failure = session.failure.get();
  const [keepShell, setKeepShell] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const active = useRef<AuthAccount | null>(null);
  const pending = useRef<ReturnType<typeof holdSessionRequests>>();
  const logoutRequest = useRef<AbortController>();
  const verifyLogout = useRef(false);

  useLayoutEffect(() => {
    if (loading || failure || signingOut) return;
    const previous = active.current;
    const sameAccount = previous?.username === account?.username && previous?.role === account?.role;
    active.current = account;
    pending.current?.(sameAccount);
    pending.current = undefined;
    if (verifyLogout.current && !sameAccount) {
      notifySessionChange();
      void clearDeliveredNotifications().catch(() => {});
    }
    verifyLogout.current = false;
  }, [account, failure, loading, signingOut]);

  useEffect(() => {
    const recheck = (preserve: boolean) => {
      pending.current ??= holdSessionRequests();
      setKeepShell(preserve);
      setSignOutError('');
      retrySession();
    };
    const expired = () => recheck(false);
    const syncTabs = (event: StorageEvent) => {
      if (event.key === sessionChanged && event.newValue) recheck(true);
    };
    window.addEventListener(sessionExpired, expired);
    window.addEventListener('storage', syncTabs);
    return () => {
      window.removeEventListener(sessionExpired, expired);
      window.removeEventListener('storage', syncTabs);
      logoutRequest.current?.abort();
      pending.current?.(false);
      pending.current = undefined;
    };
  }, [retrySession]);

  const checking = loading || !!failure;
  const sessionStatus = checking && <>
    <header className="masthead"><div className="shell"><Link className="brand" to="/">medspread</Link></div></header>
    <main className="shell content">
      {loading ? <p role="status">Checking sign-in…</p>
        : <LoadError message={failure} retry={retrySession} />}
    </main>
  </>;

  if (!account) return checking ? sessionStatus : <SignIn onSignedIn={(signedIn) => {
    if (signedIn.role === 'patient') navigate('/', { replace: true });
    session.replace(signedIn);
    notifySessionChange();
  }} />;
  const clearSession = () => {
    pending.current ??= holdSessionRequests();
    session.replace(null);
    notifySessionChange();
  };
  const signOut = async () => {
    const controller = new AbortController();
    logoutRequest.current = controller;
    setSigningOut(true);
    setSignOutError('');
    pending.current ??= holdSessionRequests();
    try {
      await apiRequest('/auth/logout', { method: 'POST', signal: controller.signal }, 10_000);
      if (controller.signal.aborted) return;
      clearSession();
      void clearDeliveredNotifications().catch(() => {});
    } catch (error) {
      if (controller.signal.aborted) return;
      verifyLogout.current = true;
      setKeepShell(true);
      setSignOutError(errorMessage(error));
      retrySession();
    } finally {
      logoutRequest.current = undefined;
      if (!controller.signal.aborted) setSigningOut(false);
    }
  };
  const accountControls = <div className={`ml-auto flex items-center gap-2${account.role === 'staff' ? ' staff-header-account' : ''}`}>
    <span className="muted min-w-0 [overflow-wrap:anywhere]">{account.name}</span>
    <button className="shrink-0" type="button" disabled={signingOut} onClick={() => void signOut()}>Sign out</button>
  </div>;
  const error = signOutError && <p className="error" role="alert">{signOutError}</p>;
  return <>
    {sessionStatus}
    {(!checking || keepShell) && <div hidden={checking} style={{ display: checking ? 'none' : 'contents' }}>
      {account.role === 'patient'
        ? <PatientApp key={account.username} username={account.username}
            accountControls={accountControls} error={error} checkingSession={checking} />
        : <StaffApp key={account.username} accountControls={accountControls} error={error} onDatabaseReset={clearSession} />}
    </div>}
  </>;
}

type AppShellProps = { accountControls: ReactNode; error: ReactNode };

function PatientApp({ accountControls, error, username, checkingSession }: AppShellProps & { username: string; checkingSession: boolean }) {
  const main = useRef<HTMLElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const settingsRoute = useMatch('/settings');
  const preferences = useNotificationPreferences(settingsRoute !== null);
  const navigate = useNavigate();
  const [dayTap, setDayTap] = useState<DayNotificationTap>();
  const clearDayTap = useCallback(() => setDayTap(undefined), []);
  const showDay = useRef<(tap: DayNotificationTap) => void>();
  const pendingDayTap = useRef<DayNotificationTap>();
  // Keep the native listener subscribed across route changes.
  const openDay = useCallback((tap: DayNotificationTap) => showDay.current?.(tap), []);
  const notificationDevice = useNativeNotifications(username, openDay);
  useLayoutEffect(() => {
    showDay.current = (tap) => {
      if (checkingSession) pendingDayTap.current = tap;
      else {
        setDayTap(tap);
        if (pathname !== '/') navigate('/');
      }
    };
    if (!checkingSession && pendingDayTap.current) {
      const tap = pendingDayTap.current;
      pendingDayTap.current = undefined;
      showDay.current(tap);
    }
  }, [checkingSession, navigate, pathname]);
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
      <NavLink className="nav-link patient-settings-link" to="/settings" aria-label="Settings">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
          <path d="M10 3h4l.6 2.5 1.6.9 2.5-.7 2 3.4-1.9 1.8v2.2l1.9 1.8-2 3.4-2.5-.7-1.6.9L14 21h-4l-.6-2.5-1.6-.9-2.5.7-2-3.4 1.9-1.8v-2.2L3.3 9.1l2-3.4 2.5.7 1.6-.9z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        <span>Settings</span>
      </NavLink>
    </nav>
    <main className="shell content patient-content max-w-2xl" ref={main} tabIndex={-1}>
      {error}
      <Routes>
        <Route path="/" element={<MyDay dayTap={dayTap} onDayTapHandled={clearDayTap} />} />
        <Route path="/requests" element={<PatientRequests />} />
        <Route path="/settings" element={<>
          <h1>Settings</h1>
          <TextSizePreferences />
          <NotificationPreferences device={notificationDevice} preferences={preferences} />
        </>} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
    </main>
  </>;
}

function StaffApp({ accountControls, error, onDatabaseReset }: AppShellProps & { onDatabaseReset: () => void }) {
  const config = useResource<RuntimeConfig | null>('/runtime-config', null);
  return (
    <>
      <header className="masthead">
        <div className="shell staff-header">
          <Link className="brand" to="/">medspread</Link>
          <nav className="tabs staff-header-tabs" aria-label="Main navigation">
            <NavLink className="nav-link" to="/staff/requests">Requests</NavLink>
            {pages.map((label) => (
              <NavLink key={label} className="nav-link" to={'/' + label.toLowerCase()}>{label === 'Meetings' ? 'Events' : label}</NavLink>
            ))}
          </nav>
          {accountControls}
        </div>
      </header>
      <main className="shell content">
        {error}
        <Routes>
          <Route path="/" element={<><Today /><StaffRequests dashboard /></>} />
          <Route path="/staff/requests" element={<><h1>Requests</h1><StaffRequests /></>} />
          <Route path="/staff/handoff" element={<ShiftHandoff />} />
          <Route path="/staff/rounds" element={<MedicationRounds />} />
          <Route path="/staff/groups" element={<Groups />} />
          <Route path="/requests" element={<Navigate replace to="/" />} />
          <Route path="/patients/:patientId?/:tab?" element={<Patients />} />
          <Route path="/medications" element={<Medications />} />
          <Route path="/meetings" element={<Meetings />} />
          <Route path="/settings" element={<ClinicSettings
            showDebug={import.meta.env.DEV && config.data.get()?.debugTools === true} onDatabaseReset={onDatabaseReset} />} />
          <Route path="/settings/staff" element={<StaffDirectory />} />
          <Route path="*" element={<RouteError message="Page not found." />} />
        </Routes>
      </main>
    </>
  );
}
