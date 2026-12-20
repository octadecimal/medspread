import { useHookstate } from '@hookstate/core';
import type { StaffMember } from '@medspread/contracts';
import { useRef, type FormEvent } from 'react';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from '../catalog/resource';

export function StaffDirectory() {
  const directory = useResource<StaffMember[]>('/staff', []);
  const status = useHookstate({ saving: false, failure: '', confirmation: '' });
  const attempt = useRef<string>();
  const members = directory.data.get({ noproxy: true });

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.saving.get()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const name = String(fields.get('name')).trim();
    const jobTitle = String(fields.get('jobTitle')).trim();
    if (!name || !jobTitle) {
      status.failure.set('Enter a name and job title.');
      return;
    }
    status.set({ saving: true, failure: '', confirmation: '' });
    attempt.current ??= crypto.randomUUID();
    try {
      await apiRequest<StaffMember>('/staff', jsonRequest('POST', { name, jobTitle, idempotencyKey: attempt.current }));
      form.reset();
      attempt.current = undefined;
      directory.retry();
      status.confirmation.set('Staff member added.');
    } catch (error) {
      status.failure.set(errorMessage(error));
    } finally {
      status.saving.set(false);
    }
  }

  return <>
    <h1>Staff directory</h1>
    <form className="card account-card" onSubmit={(event) => void add(event)} onChange={() => { attempt.current = undefined; }}>
      <fieldset className="grid gap-3" disabled={status.saving.get()}>
        <div className="fields account-fields">
          <label>Name<input name="name" required maxLength={120} /></label>
          <label>Job title
            <select name="jobTitle" defaultValue="" required>
              <option value="" disabled>Select a job title</option>
              {['Doctor', 'Nurse', 'Tech', 'Therapist', 'Kitchen', 'Case Manager'].map((title) => <option key={title}>{title}</option>)}
            </select>
          </label>
        </div>
        {status.failure.get() && <p className="error" role="alert">{status.failure.get()}</p>}
        <div className="account-actions">
          <button className="primary" type="submit">Add staff member</button>
          {status.confirmation.get() && <p role="status">{status.confirmation.get()}</p>}
        </div>
      </fieldset>
    </form>
    <section className="card account-card" aria-labelledby="staff-members-heading">
      <h2 id="staff-members-heading">Staff members</h2>
      {directory.loading.get() ? <p role="status">Loading staff members…</p>
        : directory.failure.get() ? <LoadError message={directory.failure.get()} retry={directory.retry} />
          : members.length ? <ul className="account-members">
            {members.map((member) => <li key={member.id} className="py-2">
              <strong>{member.name}</strong>
              <p>{member.jobTitle}</p>
              <p className="muted">{member.username}</p>
            </li>)}
          </ul> : <p className="muted">No staff members yet.</p>}
    </section>
  </>;
}
