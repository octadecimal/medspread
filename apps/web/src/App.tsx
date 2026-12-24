import type { AuthAccount, RuntimeConfig } from '@medspread/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, matchPath, Navigate, NavLink, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router';
import { AndroidServer } from './AndroidServer';
import { apiRequest, holdSessionRequests, sessionExpired } from './api';
import { Groups } from './attendance/Groups';
import { ClinicSession, useStaffClinic } from './clinic-resource';
import { useDisplayClock } from './days/display-clock';
import { useRequests } from './requests/request-resource';
import { ClinicSettings } from './ClinicSettings';
import { Medications } from './catalog/Medications';
import { Meetings } from './catalog/Meetings';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { MyDay } from './MyDay';
import { clearDeliveredNotifications, dayNotificationTap, isAndroidApp, useNativeNotifications, type DayNotificationTap, type NotificationTapData } from './native-notifications';
import { clearWebNotifications, useWebNotifications, useWebNotificationTaps } from './web-notifications';
import { DeviceNotificationSettings, NotificationPreferences, useNotificationPreferences } from './NotificationPreferences';
import { PasswordSettings } from './PasswordSettings';
import { Patients } from './patients/Patients';
import { PatientRequests } from './requests/PatientRequests';
import { StaffDirectory } from './requests/StaffDirectory';
import { StaffRequests } from './requests/StaffRequests';
import { MedicationRounds } from './rounds/MedicationRounds';
import { RouteError } from './RouteError';
import { ShiftHandoff } from './ShiftHandoff';
import { SignIn } from './SignIn';
import { TextSize, TextSizePreferences, useTextSize } from './TextSizePreferences';
import { Today } from './Today';

const pages = ['Patients', 'Medications', 'Meetings', 'Settings'] as const;
const staffMoreLinks = [
  { label: 'Medications', to: '/medications', icon: 'm9 5-4 4a6 6 0 0 0 8 8l4-4a6 6 0 0 0-8-8ZM7 7l10 10' },
  { label: 'Events', to: '/meetings', icon: 'M7 3v4m10-4v4M3 11h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z' },
  { label: 'Settings', to: '/settings', icon: 'M4 7h3m4 0h9M4 17h9m4 0h3M9 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM15 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z' },
];
const staffMobileLinks = [
  { label: 'Today', to: '/', paths: ['/', '/staff/rounds', '/staff/groups', '/staff/handoff'], icon: 'M7 3v4m10-4v4M3 11h18M7 15h3m-3 3h3M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z' },
  { label: 'Requests', to: '/staff/requests', paths: ['/staff/requests'], icon: 'M4 5h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-5 3v-3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z' },
  { label: 'Patients', to: '/patients', paths: ['/patients/*'], icon: 'M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v3M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z' },
  { label: 'More', to: '/staff/more', paths: ['/staff/more', ...staffMoreLinks.map(({ to }) => to + '/*')], icon: 'M5 12h.01M12 12h.01M19 12h.01' },
];
const sessionChanged = 'medspread:session-changed';
// Another tab returns to the start page only for a deliberate sign-out, never an expired session.
const signedOut = 'signed-out';

function notifySessionChange(change = 'changed') {
  try {
    localStorage.setItem(sessionChanged, change);
    localStorage.removeItem(sessionChanged);
  } catch {
    // Cross-tab notification is unavailable when storage is blocked.
  }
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
  const [notificationTap, setNotificationTap] = useState<{ data: NotificationTapData; owner: AuthAccount | null }>();
  const [dayTap, setDayTap] = useState<DayNotificationTap>();
  const clearDayTap = useCallback(() => setDayTap(undefined), []);
  const onNotificationTap = useCallback((data: NotificationTapData) => {
    setNotificationTap({ data, owner: active.current });
  }, []);
  useWebNotificationTaps(onNotificationTap);
  const pending = useRef<ReturnType<typeof holdSessionRequests>>();
  const logoutRequest = useRef<AbortController>();
  const verifyLogout = useRef(false);
  const returnToStart = useRef(false);
  const checking = loading || !!failure;
  const textSize = useTextSize(!checking && account?.role === 'patient');

  useLayoutEffect(() => {
    if (checking || signingOut) return;
    const previous = active.current;
    const sameAccount = previous?.username === account?.username && previous?.role === account?.role;
    active.current = account;
    pending.current?.(sameAccount);
    pending.current = undefined;
    if (previous && !sameAccount) {
      setDayTap(undefined);
      void clearDeliveredNotifications().catch(() => {});
      void clearWebNotifications().catch(() => {});
      if (verifyLogout.current) notifySessionChange(signedOut);
      // After a deliberate sign-out the next person starts at the start page, not on this one.
      if (returnToStart.current) void navigate('/', { replace: true });
    }
    verifyLogout.current = false;
    returnToStart.current = false;
  }, [account, checking, navigate, signingOut]);

  useLayoutEffect(() => {
    if (!notificationTap || checking || signingOut) return;
    const { data, owner } = notificationTap;
    if (!account && !owner) return;
    setNotificationTap(undefined);
    if (!account || (owner && (owner.username !== account.username || owner.role !== account.role))) return;
    if (account.role === 'staff' && data.route === 'staff-requests') void navigate('/staff/requests');
    if (account.role !== 'patient') return;
    if (data.route === 'patient-requests') void navigate('/requests');
    if (data.route === 'my-day') {
      setDayTap(dayNotificationTap(data));
      void navigate('/');
    }
  }, [account, checking, navigate, notificationTap, signingOut]);

  useEffect(() => {
    const recheck = (preserve: boolean) => {
      pending.current ??= holdSessionRequests();
      setKeepShell(preserve);
      setSignOutError('');
      retrySession();
    };
    const expired = () => recheck(false);
    const syncTabs = (event: StorageEvent) => {
      if (event.key !== sessionChanged || !event.newValue) return;
      if (event.newValue === signedOut) returnToStart.current = true;
      recheck(true);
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

  const sessionStatus = checking && <>
    <header className="masthead"><div className="shell"><Link className="brand" to="/">medspread</Link></div></header>
    <main className="shell content">
      <AndroidServer />
      {loading ? <p role="status">Checking sign-in…</p>
        : <LoadError message={failure} retry={retrySession} />}
    </main>
  </>;

  if (!account) return checking ? sessionStatus : <SignIn onSignedIn={(signedIn) => {
    if (signedIn.role === 'patient') void navigate('/', { replace: true });
    session.replace(signedIn);
    notifySessionChange();
  }} />;
  const clearSession = (change?: string) => {
    pending.current ??= holdSessionRequests();
    session.replace(null);
    notifySessionChange(change);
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
      returnToStart.current = true;
      clearSession(signedOut);
    } catch (error) {
      if (controller.signal.aborted) return;
      verifyLogout.current = true;
      returnToStart.current = true;
      setKeepShell(true);
      setSignOutError(errorMessage(error));
      retrySession();
    } finally {
      logoutRequest.current = undefined;
      if (!controller.signal.aborted) setSigningOut(false);
    }
  };
  const accountControls = <div className={account.role === 'staff' ? 'staff-header-account' : 'ml-auto flex items-center gap-2'}>
    <span className="muted min-w-0 [overflow-wrap:anywhere]">{account.name}</span>
    <button className="shrink-0" type="button" disabled={signingOut} onClick={() => void signOut()}>Sign out</button>
  </div>;
  const error = signOutError && <p className="error" role="alert">{signOutError}</p>;
  return <TextSize.Provider value={textSize}>
    {sessionStatus}
    {(!checking || keepShell) && <div hidden={checking} style={{ display: checking ? 'none' : 'contents' }}>
      {account.role === 'patient'
        ? <PatientApp key={account.username} username={account.username}
            accountControls={accountControls} error={error} onNotificationTap={onNotificationTap}
            dayTap={dayTap} clearDayTap={clearDayTap} />
        : <StaffApp active={!checking && !signingOut} key={account.username} username={account.username} admin={account.username === 'admin'}
            accountControls={accountControls} error={error} onNotificationTap={onNotificationTap} onDatabaseReset={() => clearSession()} />}
    </div>}
  </TextSize.Provider>;
}

type AppShellProps = {
  accountControls: ReactNode;
  error: ReactNode;
  username: string;
  onNotificationTap: (data: NotificationTapData) => void;
};

function useBarHeight(property: string) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const root = document.documentElement;
    const measure = () => root.style.setProperty(property, bar.getBoundingClientRect().height + 'px');
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(bar, { box: 'border-box' });
    return () => {
      observer?.disconnect();
      root.style.removeProperty(property);
    };
  }, [property]);
  return ref;
}

function PatientApp({ accountControls, error, username, dayTap, clearDayTap, onNotificationTap }: AppShellProps & {
  dayTap: DayNotificationTap | undefined; clearDayTap(): void;
}) {
  const main = useRef<HTMLElement>(null);
  const header = useBarHeight('--app-header-height');
  const navigation = useBarHeight('--patient-nav-height');
  const { pathname } = useLocation();
  const settingsRoute = useMatch('/settings');
  const preferences = useNotificationPreferences(settingsRoute !== null);
  const config = useResource<RuntimeConfig | null>('/runtime-config', null, !isAndroidApp());
  const nativeDevice = useNativeNotifications(username, onNotificationTap);
  const webDevice = useWebNotifications(username, config.data.get({ noproxy: true })?.webPush);
  useEffect(() => { main.current?.focus(); }, [pathname]);
  return <>
    <header className="app-header" ref={header}>
      <div className="masthead"><div className="shell">
        <Link className="brand" to="/">medspread</Link>{accountControls}
      </div></div>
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
    </header>
    <main className="shell content patient-content max-w-2xl" ref={main} tabIndex={-1}>
      {error}
      <Routes>
        <Route path="/" element={<MyDay dayTap={dayTap} onDayTapHandled={clearDayTap} />} />
        <Route path="/requests" element={<PatientRequests />} />
        <Route path="/settings" element={<>
          <h1>Settings</h1>
          <TextSizePreferences />
          <PasswordSettings />
          <NotificationPreferences preferences={preferences} />
          <DeviceNotificationSettings device={nativeDevice ?? webDevice} />
        </>} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
    </main>
  </>;
}

function ClinicClock({ timezone }: { timezone: string }) {
  const now = useDisplayClock(timezone);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(now);
  return <time className="clinic-clock" aria-label={'Clinic time · ' + time + ' · ' + timezone} dateTime={new Date(now).toISOString()}>
    {time}
  </time>;
}

function RequestCount({ count, id }: { count: number; id: string }) {
  return count > 0 ? <>
    <span aria-hidden="true" className="request-count">{count}</span>
    <span hidden id={id}>{count} {count === 1 ? 'request' : 'requests'} waiting for review</span>
  </> : null;
}

function StaffApp({ active, admin, username, accountControls, error, onNotificationTap, onDatabaseReset }: AppShellProps & { active: boolean; admin: boolean; onDatabaseReset: () => void }) {
  const config = useResource<RuntimeConfig | null>('/runtime-config', null);
  const assigned = useRequests('/staff/requests', active);
  const clinic = useStaffClinic(active, assigned.refresh, assigned.invalidate);
  const rows = assigned.data.get({ noproxy: true });
  const count = clinic.visible && !assigned.stale && !assigned.failure.get() && Array.isArray(rows)
    ? rows.filter(({ status }) => status === 'sent').length : 0;
  const runtime = config.data.get({ noproxy: true });
  const showDebug = runtime?.debugTools === true && (import.meta.env.DEV || runtime.hostedDebug === true);
  const nativeDevice = useNativeNotifications(username, onNotificationTap);
  const webDevice = useWebNotifications(username, runtime?.webPush);
  const main = useRef<HTMLElement>(null);
  const header = useBarHeight('--app-header-height');
  const navigation = useBarHeight('--staff-nav-height');
  const { pathname, hash } = useLocation();
  const previousPath = useRef(pathname);

  useEffect(() => {
    const from = previousPath.current;
    previousPath.current = pathname;
    // Patient details and the returning patient row manage their own focus.
    if (from === pathname || hash || matchPath('/patients/:patientId/*', pathname)
      || (matchPath('/patients', pathname) && matchPath('/patients/:patientId/*', from))) return;
    if (navigation.current?.offsetHeight) {
      main.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [hash, navigation, pathname]);

  return (
    <ClinicSession.Provider value={clinic.session}>
      <header className="app-header masthead" ref={header}>
        <div className="shell staff-header">
          <Link className="brand" to="/">medspread</Link>
          <nav className="tabs staff-header-tabs" aria-label="Main navigation">
            <NavLink end className="nav-link" to="/">Today</NavLink>
            <NavLink className="nav-link" to="/staff/requests" aria-describedby={count ? 'desktop-count' : undefined}>
              Requests<RequestCount id="desktop-count" count={count} />
            </NavLink>
            {pages.map((label) => (
              <NavLink key={label} className="nav-link" to={'/' + label.toLowerCase()}>{label === 'Meetings' ? 'Events' : label}</NavLink>
            ))}
          </nav>
          {clinic.visible && clinic.timezone && <ClinicClock timezone={clinic.timezone} />}
          <span className="staff-role">Staff</span>
          {accountControls}
        </div>
      </header>
      <main className="shell content staff-content" ref={main} tabIndex={-1}>
        {error}
        <Routes>
          <Route path="/" element={<Today><StaffRequests dashboard assigned={assigned} /></Today>} />
          <Route path="/staff/requests" element={<><h1>Requests</h1><StaffRequests enabled={active} /></>} />
          <Route path="/staff/handoff" element={<ShiftHandoff />} />
          <Route path="/staff/rounds" element={<MedicationRounds />} />
          <Route path="/staff/groups" element={<Groups />} />
          <Route path="/staff/more" element={<>
            <h1>More</h1>
            <ul className="card staff-more-links">
              {staffMoreLinks.map(({ label, to, icon }) => <li key={to}>
                <Link to={to}>
                  <StaffIcon path={icon} />{label}<StaffIcon className="staff-more-chevron" path="m9 6 6 6-6 6" />
                </Link>
              </li>)}
            </ul>
            <section className="staff-more-account" aria-labelledby="staff-more-account">
              <h2 id="staff-more-account">Staff account</h2>
              {accountControls}
            </section>
          </>} />
          <Route path="/requests" element={<Navigate replace to="/" />} />
          <Route path="/patients/:patientId?/:tab?" element={<Patients />} />
          <Route path="/medications" element={<Medications />} />
          <Route path="/meetings" element={<Meetings />} />
          <Route path="/settings" element={<ClinicSettings
            showDebug={showDebug}
            showDebugNotifications={admin || showDebug} onDatabaseReset={onDatabaseReset}>
            <PasswordSettings admin={admin} />
            <DeviceNotificationSettings device={nativeDevice ?? webDevice} />
          </ClinicSettings>} />
          <Route path="/settings/staff" element={<StaffDirectory />} />
          <Route path="*" element={<RouteError message="Page not found." />} />
        </Routes>
      </main>
      <nav ref={navigation} className="staff-navigation" aria-label="Staff navigation">
        {staffMobileLinks.map(({ label, to, paths, icon }) => <Link key={to} className="nav-link" to={to}
          aria-describedby={label === 'Requests' && count ? 'mobile-count' : undefined}
          aria-current={paths.some((path) => matchPath(path, pathname)) ? 'page' : undefined}>
          <StaffIcon path={icon} />
          <span>{label}</span>
          {label === 'Requests' && <RequestCount id="mobile-count" count={count} />}
        </Link>)}
      </nav>
    </ClinicSession.Provider>
  );
}

function StaffIcon({ path, className }: { path: string; className?: string }) {
  return <svg className={className} aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}
