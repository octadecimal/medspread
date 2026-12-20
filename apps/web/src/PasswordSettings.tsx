import { newPasswordMaxLength, newPasswordMinLength, type AuthAccount } from '@medspread/contracts';
import { useId, useState, type FormEvent } from 'react';
import { apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';

export function PasswordSettings({ admin = false }: { admin?: boolean }) {
  return <>
    <PasswordForm />
    {admin && <ResetPassword />}
  </>;
}

function ResetPassword() {
  const accounts = useResource<AuthAccount[]>('/auth/password/accounts', []);
  const failure = accounts.failure.get();
  return failure ? <LoadError message={failure} retry={accounts.retry} />
    : accounts.loading.get() ? <p role="status">Loading accounts…</p>
      : <PasswordForm accounts={accounts.data.get({ noproxy: true })} />;
}

function PasswordForm({ accounts }: { accounts?: ReadonlyArray<AuthAccount> }) {
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [success, setSuccess] = useState(false);
  const reset = accounts !== undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const newPassword = String(fields.get('newPassword'));
    if (newPassword !== fields.get('confirmPassword')) {
      setFailure('Passwords do not match.');
      return;
    }
    setBusy(true);
    setFailure('');
    try {
      if (reset) {
        await apiRequest<void>('/auth/password/reset', jsonRequest('PUT', { username: fields.get('username'), newPassword }));
      } else {
        await apiRequest<void>('/auth/password', jsonRequest('PUT', { currentPassword: fields.get('currentPassword'), newPassword }));
      }
      form.reset();
      setSuccess(true);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <section className="card account-card" aria-labelledby={heading}>
    <h2 id={heading}>{reset ? 'Reset an account password' : 'Change password'}</h2>
    <form className="editor" onSubmit={(event) => void submit(event)} onChange={() => { setSuccess(false); setFailure(''); }}>
      <fieldset className="grid gap-3" disabled={busy}>
        <div className="fields account-fields">
          {accounts ? <label className="wide max-w-[28rem]">Account
            <select name="username" defaultValue="" required>
              <option value="" disabled>Choose an account</option>
              {accounts.map(({ username, name, role }) => <option key={username} value={username}>
                {name} ({username}) · {role === 'patient' ? 'Patient' : 'Staff'}
              </option>)}
            </select>
          </label> : <label className="wide max-w-[28rem]">Current password
            <input name="currentPassword" type="password" autoComplete="current-password" maxLength={newPasswordMaxLength} required />
          </label>}
          <label>New password
            <input name="newPassword" type="password" autoComplete="new-password"
              minLength={newPasswordMinLength} maxLength={newPasswordMaxLength} required />
          </label>
          <label>Confirm new password
            <input name="confirmPassword" type="password" autoComplete="new-password"
              minLength={newPasswordMinLength} maxLength={newPasswordMaxLength} required />
          </label>
        </div>
        <p className="muted">Use at least {newPasswordMinLength} characters.</p>
        {reset && <p className="muted">Resetting the password signs this account out on all devices.</p>}
        {failure && <p className="error" role="alert">{failure}</p>}
        <div className="account-actions">
          <button className="primary" type="submit">{reset ? 'Reset password' : 'Change password'}</button>
          {success && <span role="status">{reset ? 'Password reset.' : 'Password changed.'}</span>}
        </div>
      </fieldset>
    </form>
  </section>;
}
