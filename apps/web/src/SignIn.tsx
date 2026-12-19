import type { AuthAccount, AuthAccountChoice } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AndroidServer } from './AndroidServer';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { clearDeliveredNotifications, notificationDeviceToken } from './native-notifications';
import { clearWebNotifications, webDeviceToken } from './web-notifications';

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

  return <>
    <header className="masthead"><div className="shell"><Link className="brand" to="/">medspread</Link></div></header>
    <main className="shell content max-w-md">
      <div className="card">
        <h1>Sign in</h1>
        <AndroidServer />
        {!hosted && accounts.loading.get() ? <p role="status">Loading accounts…</p>
          : !hosted && accounts.status.get() === 404 ? <p className="muted">Sign-in is unavailable.</p>
            : !hosted && accounts.failure.get() ? <LoadError message={accounts.failure.get()} retry={accounts.retry} />
              : <>
                <form className="grid gap-3" onSubmit={signIn}>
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
                  <button className="primary justify-self-start" type="submit" disabled={!canSubmit}>Sign in</button>
                </form>
                <div className="demo-signin">
                  <p className="demo-signin-label">Try the demo</p>
                  <div className="demo-signin-actions">
                    <button className="demo-button" type="button" disabled={busy}
                      onClick={() => void submitCredentials('demo', 'demo')}>Login as Demo Staff</button>
                    <button className="demo-button" type="button" disabled={busy}
                      onClick={() => void submitCredentials('demo.patient', 'demo')}>Login as Demo Patient</button>
                  </div>
                </div>
              </>}
      </div>
    </main>
  </>;
}
