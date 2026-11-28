import {
  replacementMeals, type CareRequest, type CareRequestInput, type ReplacementMeal, type RequestRecipient,
} from '@medspread/contracts';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from '../catalog/resource';
import { RequestList } from './RequestList';
import { useRequests } from './request-resource';

type RequestType = 'meal' | 'message';

export function PatientRequests() {
  const history = useRequests('/me/requests');
  const [composing, setComposing] = useState<RequestType>();
  const [confirmation, setConfirmation] = useState('');
  const returnFocus = useRef<RequestType>(undefined);
  const mealButton = useRef<HTMLButtonElement>(null);
  const messageButton = useRef<HTMLButtonElement>(null);
  const requests = history.data.get({ noproxy: true });

  useLayoutEffect(() => {
    if (composing || !returnFocus.current) return;
    (returnFocus.current === 'meal' ? mealButton : messageButton).current?.focus();
  }, [composing]);

  function openComposer(type: RequestType) {
    returnFocus.current = type;
    setConfirmation('');
    setComposing(type);
  }

  function closeComposer() {
    setComposing(undefined);
  }

  function sent(request: CareRequest) {
    setConfirmation('meal' in request ? 'Meal replacement request sent.' : 'Request sent to ' + request.recipient.name + '.');
    closeComposer();
  }

  return <div className="patient-requests">
    <h1>Requests</h1>
    {confirmation && <p className="card" role="status">{confirmation}</p>}
    {composing ? <RequestComposer type={composing} onClose={closeComposer} onSent={sent}
      save={(input) => history.write(() => apiRequest<CareRequest>('/me/requests', jsonRequest('POST', input)))} />
      : <div className="card grid gap-2 sm:grid-cols-2">
        <button ref={mealButton} type="button" onClick={() => openComposer('meal')}>Meal replacement</button>
        <button ref={messageButton} type="button" onClick={() => openComposer('message')}>Message staff</button>
      </div>}
    <section className="card" aria-labelledby="request-history-heading">
      <div className="page-heading">
        <h2 id="request-history-heading">Request history</h2>
        {!history.failure.get() && <button type="button" disabled={history.loading.get() || !!composing} onClick={history.retry}>Refresh</button>}
      </div>
      {history.loading.get() && <p role="status">{requests ? 'Refreshing requests…' : 'Loading requests…'}</p>}
      {history.failure.get() && <LoadError message={history.failure.get()} retry={history.retry} />}
      {requests && (requests.length ? <RequestList requests={requests} /> : <p className="muted">No requests yet.</p>)}
    </section>
  </div>;
}

function RequestComposer({ type, onClose, onSent, save }: {
  type: RequestType; onClose: () => void; onSent: (request: CareRequest) => void;
  save: (input: CareRequestInput & { idempotencyKey: string }) => Promise<CareRequest>;
}) {
  const recipients = useResource<RequestRecipient[]>('/me/request-recipients', [], type === 'message');
  const defaults = useResource<{ mealDate: string } | null>('/me/requests/meal-defaults', null, type === 'meal');
  const [recipientId, setRecipientId] = useState('');
  const [mealDate, setMealDate] = useState<string>();
  const [meal, setMeal] = useState<ReplacementMeal | ''>('');
  const [notes, setNotes] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<{ payload: string; idempotencyKey: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const people = recipients.data.get({ noproxy: true });
  const date = mealDate ?? defaults.data.get()?.mealDate ?? '';

  async function send(event: FormEvent<HTMLFormElement>, input: CareRequestInput | undefined) {
    event.preventDefault();
    if (inFlight.current || !input) return;
    const payload = JSON.stringify(input);
    if (attempt.current?.payload !== payload) {
      attempt.current = { payload, idempotencyKey: crypto.randomUUID() };
    }
    inFlight.current = true;
    setSending(true);
    setFailure('');
    try {
      const { idempotencyKey } = attempt.current;
      onSent(await save({ ...input, idempotencyKey }));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const submit = <>
    {failure && <p className="error" role="alert">{failure}</p>}
    <button className="primary justify-self-start" type="submit"
      disabled={sending || (type === 'meal' ? !meal || !date : !recipientId || !message.trim())}>
      {sending ? 'Sending…' : 'Send request'}
    </button>
  </>;

  return <section className="card request-composer" aria-labelledby="request-composer-heading">
    <div className="page-heading">
      <h2 id="request-composer-heading" tabIndex={-1} ref={heading}>
        {type === 'meal' ? 'Meal replacement' : 'Message staff'}
      </h2>
      <button type="button" disabled={sending} onClick={onClose}>Cancel</button>
    </div>
    {type === 'meal' ? defaults.loading.get() ? <p role="status">Loading meal request…</p>
      : defaults.failure.get() ? <LoadError message={defaults.failure.get()} retry={defaults.retry} />
        : <form className="grid gap-3" onSubmit={(event) =>
          void send(event, meal && date ? { meal, mealDate: date, notes: notes.trim() } : undefined)}>
          <label>Meal date
            <input type="date" required value={date} readOnly={sending} onChange={(event) => setMealDate(event.target.value)} />
          </label>
          <label>Meal
            <select required value={meal} disabled={sending}
              onChange={(event) => setMeal(replacementMeals.find((option) => option === event.target.value) ?? '')}>
              <option value="" disabled>Choose a meal</option>
              {replacementMeals.map((option) => <option key={option}>{option}</option>)}
            </select>
          </label>
          <label>Notes (optional)
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={4} maxLength={2000} readOnly={sending} />
          </label>
          {submit}
        </form>
      : recipients.loading.get() ? <p role="status">Loading staff members…</p>
        : recipients.failure.get() ? <LoadError message={recipients.failure.get()} retry={recipients.retry} />
          : people.length ? <form className="grid gap-3" onSubmit={(event) =>
            void send(event, recipientId && message.trim() ? { recipientId, message: message.trim() } : undefined)}>
            <label>Staff member
              <select required value={recipientId} disabled={sending} onChange={(event) => setRecipientId(event.target.value)}>
                <option value="" disabled>Choose a staff member</option>
                {people.map(({ id, name, jobTitle }) => <option key={id} value={id}>{name} ({jobTitle})</option>)}
              </select>
            </label>
            <label>Message
              <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={4} maxLength={2000}
                required readOnly={sending} />
            </label>
            {submit}
          </form> : <p className="muted">No staff members are available.</p>}
  </section>;
}
