import { useState } from 'react';
import { ApiError, apiRequest, jsonRequest } from './api';
import { errorMessage, LoadError, useResource } from './catalog/resource';

type Recipient = { id: string; name: string; username: string; deviceCount: number };
type Kind = 'medication' | 'ready' | 'group' | 'closing';
type Preview = { title: string; body: string };
const path = '/debug/notifications';

export function DebugNotifications({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const recipients = useResource<Recipient[]>(path + '/recipients', [], open);
  const [patientId, setPatientId] = useState('');
  const [kind, setKind] = useState<Kind>('medication');
  const [preview, setPreview] = useState<Preview>();
  const [sendAttempted, setSendAttempted] = useState(false);
  const [result, setResult] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const list = recipients.data.get({ noproxy: true });
  const recipient = list.find((entry) => entry.id === patientId);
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
    const request = jsonRequest('POST', { patientId, kind });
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

  return <details className="mt-3 border-t border-slate-200 pt-3" onToggle={(event) => {
    const expanded = event.currentTarget.open;
    setOpen(expanded);
    if (expanded) recipients.retry();
  }}>
    <summary className="cursor-pointer font-semibold">Test push notifications</summary>
    {open && <div className="mt-2 grid gap-2">
      <p className="muted">Send a sample notification to one selected patient’s registered devices.</p>
      {loadError ? <LoadError message={loadError} retry={recipients.retry} />
        : recipients.loading.get() ? <p role="status">Loading recipients…</p> : <>
          <fieldset className="fields" disabled={busy || disabled}>
            <label>
              Recipient
              <select value={patientId} onChange={(event) => { setPatientId(event.currentTarget.value); resetPreview(); }}>
                <option value="">Choose a patient</option>
                {list.map(({ id, name, username, deviceCount }) => <option key={id} value={id}>
                  {name} ({username}) · {deviceCount === 0 ? 'No registered device' : `${deviceCount} ${deviceCount === 1 ? 'device' : 'devices'}`}
                </option>)}
              </select>
            </label>
            <label>
              Notification type
              <select value={kind} onChange={(event) => { setKind(event.currentTarget.value as Kind); resetPreview(); }}>
                <option value="medication">Upcoming medication</option>
                <option value="ready">Medication is ready now</option>
                <option value="group">Upcoming group</option>
                <option value="closing">Medication window closing</option>
              </select>
            </label>
          </fieldset>
          {!list.some((entry) => entry.deviceCount) && <p className="muted">No patients have registered devices.</p>}
          {preview && <div className="rounded border border-slate-200 p-2" aria-label="Sample notification preview">
            <p className="font-semibold">{preview.title}</p>
            <p>{preview.body}</p>
          </div>}
          <div className="actions">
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
