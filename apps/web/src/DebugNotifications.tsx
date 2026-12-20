import { useState } from 'react';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';

type Recipient = { id: string; name: string; username: string; deviceCount: number };
type Kind = 'medication' | 'ready' | 'group' | 'closing' | 'request-assigned' | 'request-updated';
type Preview = { title: string; body: string };
const path = '/debug/notifications';

export function DebugNotifications({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [recipientId, setRecipientId] = useState('');
  const [kind, setKind] = useState<Kind>('medication');
  const staff = kind === 'request-assigned';
  const recipients = useResource<Recipient[]>(path + '/recipients' + (staff ? '?role=staff' : ''), [], open);
  const [preview, setPreview] = useState<Preview>();
  const [sendAttempted, setSendAttempted] = useState(false);
  const [result, setResult] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const list = recipients.data.get({ noproxy: true });
  const recipient = list.find((entry) => entry.id === recipientId);
  const loadError = recipients.failure.get();

  function resetPreview() {
    setPreview(undefined);
    setSendAttempted(false);
    setResult('');
    setFailure('');
  }

  async function run(action: 'preview' | 'send') {
    if (busy || disabled || !recipient || (action === 'send' && (!recipient.deviceCount || !preview || sendAttempted))) return;
    setBusy(true);
    const request = jsonRequest('POST', { ...(staff ? { staffId: recipientId } : { patientId: recipientId }), kind });
    try {
      if (action === 'preview') {
        resetPreview();
        setPreview(await apiRequest<Preview>(path + '/preview', request, 10_000));
      } else {
        setFailure('');
        setSendAttempted(true);
        setResult((await apiRequest<{ message: string }>(path + '/send', request)).message);
      }
    } catch (error) {
      setFailure(action === 'send' && !(error instanceof ApiError)
        ? 'Could not confirm delivery. Check the selected device before sending another test.'
        : errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <details className="card account-card" onToggle={(event) => {
    const expanded = event.currentTarget.open;
    setOpen(expanded);
    if (expanded) recipients.retry();
  }}>
    <summary className="cursor-pointer font-semibold">Test push notifications</summary>
    {open && <div className="mt-4 grid gap-4">
      <p className="muted">Send a sample notification to one account’s registered devices.</p>
      <fieldset className="fields account-fields" disabled={busy || disabled}>
        <label>
          Notification type
          <select value={kind} onChange={(event) => {
            const next = event.currentTarget.value as Kind;
            if (staff !== (next === 'request-assigned')) setRecipientId('');
            setKind(next);
            resetPreview();
          }}>
            <option value="medication">Upcoming medication</option>
            <option value="ready">Medication is ready now</option>
            <option value="group">Upcoming group</option>
            <option value="closing">Medication window closing</option>
            <option value="request-assigned">New request for staff</option>
            <option value="request-updated">Request update for patient</option>
          </select>
        </label>
        <label>
          Recipient
          <select disabled={recipients.loading.get() || !!loadError} value={recipientId} onChange={(event) => { setRecipientId(event.currentTarget.value); resetPreview(); }}>
            <option value="">{staff ? 'Choose a staff member' : 'Choose a patient'}</option>
            {!recipients.loading.get() && !loadError && list.map(({ id, name, username, deviceCount }) => <option key={id} value={id}>
              {name} ({username}) · {deviceCount === 0 ? 'No registered device' : `${deviceCount} ${deviceCount === 1 ? 'device' : 'devices'}`}
            </option>)}
          </select>
        </label>
      </fieldset>
      {loadError ? <LoadError message={loadError} retry={recipients.retry} />
        : recipients.loading.get() ? <p role="status">Loading recipients…</p> : <>
          {!list.some((entry) => entry.deviceCount) && <p className="muted">No recipients have registered devices.</p>}
          {preview && <div className="account-preview" aria-label="Sample notification preview">
            <p className="font-semibold">{preview.title}</p>
            <p>{preview.body}</p>
          </div>}
          <div className="account-actions">
            <button type="button" disabled={busy || disabled || !recipient} onClick={() => void run('preview')}>Preview test</button>
            <button type="button" disabled={busy || disabled || !recipient?.deviceCount || !preview || sendAttempted}
              onClick={() => void run('send')}>Send test notification</button>
          </div>
          {busy && <p role="status">Working…</p>}
          {result && <p role="status">{result}</p>}
          {failure && <p role="alert" className="error">{failure}</p>}
        </>}
    </div>}
  </details>;
}
