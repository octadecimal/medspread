import type { AuthAccount } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';
import { clearDeliveredNotifications, notificationDeviceToken } from './native-notifications';

export function SignIn({ onSignedIn }: { onSignedIn: (account: AuthAccount) => void }) {
  const accounts = useResource<AuthAccount[]>('/auth/accounts', []);
  const choices = [...accounts.data.get({ noproxy: true })].sort((a, b) =>
    Number(b.role === 'admin') - Number(a.role === 'admin') || a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const username = choices.find((account) => account.username === selected)?.username ?? choices[0]?.username ?? '';

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !username) return;
    setBusy(true);
    setError('');
    try {
      const token = notificationDeviceToken();
      const account = await apiRequest<AuthAccount>('/auth/login', jsonRequest('POST', {
        username, password: 'test', ...(token ? { notificationDeviceToken: token } : {}),
      }));
      await clearDeliveredNotifications().catch(() => {});
      onSignedIn(account);
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof ApiError && failure.status === 401) accounts.retry();
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="masthead"><div className="shell"><Link className="brand" to="/">medspread</Link></div></header>
    <main className="shell content max-w-md">
      <div className="card">
        <h1>Sign in</h1>
        {accounts.loading.get() ? <p role="status">Loading accounts…</p>
          : accounts.status.get() === 404 ? <p className="muted">Sign-in is unavailable.</p>
            : accounts.failure.get() ? <LoadError message={accounts.failure.get()} retry={accounts.retry} />
              : <form className="grid gap-3" onSubmit={(event) => void signIn(event)}>
                {error && <p className="error" role="alert">{error}</p>}
                <label>Account
                  <select value={username} onChange={(event) => setSelected(event.target.value)} disabled={busy}>
                    {choices.map((choice) => <option key={choice.username} value={choice.username}>
                      {choice.role === 'admin' ? choice.name
                        : `${choice.name} (${choice.role === 'staff' ? choice.jobTitle + ' · ' : ''}${choice.username})`}
                    </option>)}
                  </select>
                </label>
                <button className="primary justify-self-start" type="submit" disabled={busy || !username}>Sign in</button>
              </form>}
      </div>
    </main>
  </>;
}
