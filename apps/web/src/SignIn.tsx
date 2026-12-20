import type { AuthAccount, AuthAccountChoice } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AndroidServer } from './AndroidServer';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { DaySpread } from './days/day-spread';
import { clearDeliveredNotifications, notificationDeviceToken } from './native-notifications';
import { clearWebNotifications, webDeviceToken } from './web-notifications';

// The brand panel illustrates a fictional day independently of account data.
const exampleDate = '2026-01-01';
const exampleTime = (time: string) => Date.parse(`${exampleDate}T${time}:00Z`);
const exampleDoses = ['06:30', '07:30', '09:30', '11:30', '15:00', '17:30', '21:00'].map((time, index) => ({
  key: time, when: exampleTime(time), node: index < 4 ? 'given' as const : 'pending' as const,
}));
const exampleEvents = ['07:00', '10:00', '12:00', '14:00', '17:00'].map((time) => ({
  key: time, when: exampleTime(time), duration: 30,
}));

export function SignIn({ onSignedIn }: { onSignedIn: (account: AuthAccount) => void }) {
  const hosted = location.protocol === 'https:';
  const accounts = useResource<AuthAccountChoice[]>('/auth/accounts', [], !hosted);
  const choices = [...accounts.data.get({ noproxy: true })].sort((a, b) =>
    Number(b.role === 'staff') - Number(a.role === 'staff') || a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
  const [selected, setSelected] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choice = choices.find((account) => account.username === selected) ?? choices[0];
  const username = hosted ? selected : choice?.username ?? '';
  const needsPassword = hosted || choice?.requiresPassword;
  const canSubmit = !busy && !!username && (!needsPassword || !!password);

  async function submitCredentials(loginUsername: string, loginPassword: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const token = notificationDeviceToken() ?? webDeviceToken();
      const account = await apiRequest<AuthAccount>('/auth/login', jsonRequest('POST', {
        username: loginUsername, password: loginPassword, ...(token ? { notificationDeviceToken: token } : {}),
      }));
      await Promise.allSettled([clearDeliveredNotifications(), clearWebNotifications()]);
      onSignedIn(account);
    } catch (failure) {
      setError(errorMessage(failure));
      if (!hosted && failure instanceof ApiError && failure.status === 401) accounts.retry();
    } finally {
      setBusy(false);
    }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    void submitCredentials(username, needsPassword ? password : 'test');
  }

  return <div className="sign-in-page">
    <header className="sign-in-brand">
      <Link className="brand" to="/">medspread</Link>
      <div className="sign-in-message">
        <p className="sign-in-tagline">Every dose, <em>in its place.</em></p>
        <p>Plan each patient’s medication day around meals, groups and spacing rules, then record what actually happened.</p>
      </div>
      <div className="sign-in-spread" aria-hidden="true">
        <DaySpread date={exampleDate} timezone="UTC" window={{ start: '06:00', end: '22:00' }}
          doses={exampleDoses} events={exampleEvents} now={exampleTime('13:12')} />
      </div>
    </header>
    <main className="sign-in-content">
      <div className="sign-in-inner">
        <h1>Sign in</h1>
        <p className="sign-in-lede">Use the account your clinic gave you.</p>
        <AndroidServer />
        {!hosted && accounts.loading.get() ? <p role="status">Loading accounts…</p>
          : !hosted && accounts.status.get() === 404 ? <p className="muted">Sign-in is unavailable.</p>
            : !hosted && accounts.failure.get() ? <LoadError message={accounts.failure.get()} retry={accounts.retry} />
              : <>
                <form className="grid" onSubmit={signIn}>
                  {error && <p className="error" role="alert">{error}</p>}
                  {hosted ? <label>Username
                      <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
                        value={username} onChange={(event) => setSelected(event.target.value)} disabled={busy} required />
                    </label> : <label>Account
                    <select value={username} onChange={(event) => { setSelected(event.target.value); setPassword(''); }} disabled={busy}>
                      {choices.map((choice) => <option key={choice.username} value={choice.username}>
                        {`[${choice.role === 'staff' ? choice.jobTitle : 'Patient'}] ${choice.name}`}
                        {choice.requiresPassword && ` (${choice.username})`}
                      </option>)}
                    </select>
                  </label>}
                  {needsPassword && <label>Password
                    <input type="password" name="password" autoComplete="current-password" maxLength={1024}
                      value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} required />
                  </label>}
                  <button className="primary" type="submit" disabled={!canSubmit}>Sign in</button>
                </form>
                <div className="demo-signin">
                  <p className="demo-signin-label">Try the demo</p>
                  <div className="demo-signin-actions">
                    {/* Explicit references name and describe each button without a second reading of the tile text. */}
                    <div className="demo-tile">
                      <button className="demo-button" type="button" disabled={busy}
                        aria-labelledby="demo-staff-label" aria-describedby="demo-staff-description"
                        onClick={() => void submitCredentials('demo', 'demo')} />
                      <span className="demo-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="M9 3h6v4H9zM7 5H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2M9 14l2 2 4-4" /></svg>
                      </span>
                      <span aria-hidden="true" id="demo-staff-label">Login as Demo Staff</span>
                      <span aria-hidden="true" className="demo-description" id="demo-staff-description">Run the clinic’s day</span>
                    </div>
                    <div className="demo-tile">
                      <button className="demo-button" type="button" disabled={busy}
                        aria-labelledby="demo-patient-label" aria-describedby="demo-patient-description"
                        onClick={() => void submitCredentials('demo.patient', 'demo')} />
                      <span className="demo-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
                      </span>
                      <span aria-hidden="true" id="demo-patient-label">Login as Demo Patient</span>
                      <span aria-hidden="true" className="demo-description" id="demo-patient-description">See your own day</span>
                    </div>
                  </div>
                </div>
              </>}
      </div>
    </main>
  </div>;
}
