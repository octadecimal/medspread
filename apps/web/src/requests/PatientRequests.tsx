import type { CareRequest, RequestRecipient } from '@medspread/contracts';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from '../catalog/resource';
import { RequestList } from './RequestList';
import { useRequests } from './request-resource';

export function PatientRequests() {
  const history = useRequests('/me/requests');
  const [composing, setComposing] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const makeRequest = useRef<HTMLButtonElement>(null);
  const requests = history.data.get({ noproxy: true });

  function closeComposer() {
    setComposing(false);
    makeRequest.current?.focus();
  }

  function sent(request: CareRequest) {
    setConfirmation('Request sent to ' + request.recipient.name + '.');
    closeComposer();
  }

  return <div className="patient-requests">
    <div className="page-heading">
      <h1>Requests</h1>
      <button ref={makeRequest} className="primary" type="button" aria-expanded={composing}
        onClick={() => {
          if (composing) return;
          setConfirmation('');
          setComposing(true);
        }}>Make a request</button>
    </div>
    {confirmation && <p className="card" role="status">{confirmation}</p>}
    {composing && <RequestComposer onClose={closeComposer} onSent={sent}
      submit={(input) => history.write(() => apiRequest<CareRequest>('/me/requests', jsonRequest('POST', input)))} />}
    <section className="card" aria-labelledby="request-history-heading">
      <div className="page-heading">
        <h2 id="request-history-heading">Request history</h2>
        {!history.failure.get() && <button type="button" disabled={history.loading.get() || composing} onClick={history.retry}>Refresh</button>}
      </div>
      {history.loading.get() && <p role="status">{requests ? 'Refreshing requests…' : 'Loading requests…'}</p>}
      {history.failure.get() && <LoadError message={history.failure.get()} retry={history.retry} />}
      {requests && (requests.length ? <RequestList requests={requests} /> : <p className="muted">No requests yet.</p>)}
    </section>
  </div>;
}

type RequestInput = { recipientId: string; message: string; idempotencyKey: string };

function RequestComposer({ onClose, onSent, submit }: {
  onClose: () => void; onSent: (request: CareRequest) => void; submit: (input: RequestInput) => Promise<CareRequest>;
}) {
  const recipients = useResource<RequestRecipient[]>('/me/request-recipients', []);
  const [selected, setSelected] = useState<RequestRecipient>();
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<RequestInput>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, [selected]);
  const people = recipients.data.get({ noproxy: true });

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (inFlight.current || !selected || !text) return;
    if (attempt.current?.recipientId !== selected.id || attempt.current.message !== text) {
      attempt.current = { recipientId: selected.id, message: text, idempotencyKey: crypto.randomUUID() };
    }
    inFlight.current = true;
    setSending(true);
    setFailure('');
    try {
      onSent(await submit(attempt.current));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return <section className="card request-composer" aria-labelledby="request-composer-heading">
    <div className="page-heading">
      <h2 id="request-composer-heading" tabIndex={-1} ref={heading}>{selected ? 'Write your message' : 'Choose a staff member'}</h2>
      <button type="button" disabled={sending} onClick={onClose}>Cancel</button>
    </div>
    {selected ? <form className="grid gap-3" onSubmit={(event) => void send(event)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong>{selected.name}</strong>
          <p className="muted">{selected.jobTitle}</p>
        </div>
        <button type="button" disabled={sending} onClick={() => { setFailure(''); setSelected(undefined); }}>Change recipient</button>
      </div>
      <label>Message
        <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={4} maxLength={2000}
          required readOnly={sending} />
      </label>
      {failure && <p className="error" role="alert">{failure}</p>}
      <button className="primary justify-self-start" type="submit" disabled={sending || !message.trim()}>
        {sending ? 'Sending…' : 'Send request'}
      </button>
    </form> : recipients.loading.get() ? <p role="status">Loading staff members…</p>
      : recipients.failure.get() ? <LoadError message={recipients.failure.get()} retry={recipients.retry} />
        : people.length ? <ul className="grid gap-2" aria-label="Staff members">
          {people.map((person) => <li key={person.id}>
            <button className="grid w-full text-left" type="button" onClick={() => setSelected(person)}>
              <span>{person.name}</span><span className="muted font-normal">{person.jobTitle}</span>
            </button>
          </li>)}
        </ul> : <p className="muted">No staff members are available.</p>}
  </section>;
}
