import {
  replacementMeals, type CareRequestInput, type CareRequestResponse, type ReplacementMeal, type RequestRecipient, type VisitorRequestInput,
} from '@medspread/contracts';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage, LoadError, useResource } from '../catalog/resource';
import { RequestList, VisitorDetails } from './RequestList';
import { useRequests } from './request-resource';

const requestTypes = ['message', 'meal', 'visitor'] as const;
type RequestType = typeof requestTypes[number];
const requestTitles: Record<RequestType, string> = {
  meal: 'Meal replacement', message: 'Message staff', visitor: 'Visitation request',
};
const requestIcons: Record<RequestType, string> = {
  message: 'M4 5.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 3v-3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z',
  meal: 'M5 3v8a3 3 0 0 0 6 0V3M8 3v18M17 3c-2 2-3 4-3 7h3m0-7v18',
  visitor: 'M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v3M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
};

export function PatientRequests() {
  const history = useRequests('/me/requests');
  const [composing, setComposing] = useState<RequestType>();
  const [confirmation, setConfirmation] = useState('');
  const returnFocus = useRef<RequestType>(undefined);
  const buttons = useRef<Partial<Record<RequestType, HTMLButtonElement | null>>>({});
  const requests = history.data.get({ noproxy: true });

  useLayoutEffect(() => {
    if (composing || !returnFocus.current) return;
    buttons.current[returnFocus.current]?.focus();
  }, [composing]);

  function openComposer(type: RequestType) {
    returnFocus.current = type;
    setConfirmation('');
    setComposing(type);
  }

  function closeComposer() {
    setComposing(undefined);
  }

  function sent(request: CareRequestResponse) {
    setConfirmation('visitors' in request || 'visitorName' in request ? 'Visitation request sent.'
      : 'meal' in request ? 'Meal replacement request sent.' : 'Request sent to ' + request.recipient.name + '.');
    closeComposer();
  }

  return <div className="patient-requests">
    <h1>Requests</h1>
    {confirmation && <p className="card" role="status">{confirmation}</p>}
    <div className="request-types" role="group" aria-label="Request type">
      {requestTypes.map((type) => <button key={type} type="button" ref={(node) => { buttons.current[type] = node; }}
        disabled={!!composing} aria-pressed={composing === type} onClick={() => openComposer(type)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round"><path d={requestIcons[type]} /></svg>
        {requestTitles[type]}
      </button>)}
    </div>
    {composing && <RequestComposer type={composing} onClose={closeComposer} onSent={sent}
      save={(input) => history.write(() => apiRequest<CareRequestResponse>('/me/requests', jsonRequest('POST', input)))} />}
    <section className="request-history" aria-labelledby="request-history-heading">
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
  type: RequestType; onClose: () => void; onSent: (request: CareRequestResponse) => void;
  save: (input: CareRequestInput & { idempotencyKey: string }) => Promise<CareRequestResponse>;
}) {
  const recipients = useResource<RequestRecipient[]>('/me/request-recipients', [], type === 'message');
  const defaults = useResource<{ mealDate: string } | null>('/me/requests/meal-defaults', null, type === 'meal');
  const [recipientId, setRecipientId] = useState('');
  const [mealDate, setMealDate] = useState<string>();
  const [meal, setMeal] = useState<ReplacementMeal | ''>('');
  const [notes, setNotes] = useState('');
  const [message, setMessage] = useState('');
  const [visitorName, setVisitorName] = useState('');
  const [relation, setRelation] = useState('');
  const [over18, setOver18] = useState(false);
  const [visitors, setVisitors] = useState<{ id: string; details: VisitorRequestInput }[]>([]);
  const nameInput = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<{ payload: string; idempotencyKey: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const people = recipients.data.get({ noproxy: true });
  const date = mealDate ?? defaults.data.get()?.mealDate ?? '';

  const visitor = { visitorName: visitorName.trim(), relation: relation.trim(), over18 };
  const editingVisitor = Boolean(visitor.visitorName || visitor.relation || over18);
  let input: CareRequestInput | undefined;
  if (type === 'visitor' && visitors.length && !editingVisitor) {
    input = { visitors: visitors.map(({ details }) => details) };
  } else if (type === 'meal' && meal && date) {
    input = { meal, mealDate: date, notes: notes.trim() };
  } else if (type === 'message' && recipientId && message.trim()) {
    input = { recipientId, message: message.trim() };
  }

  function clearVisitor() {
    setVisitorName('');
    setRelation('');
    setOver18(false);
    nameInput.current?.focus();
  }

  function addVisitor() {
    setVisitors([...visitors, { id: crypto.randomUUID(), details: visitor }]);
    clearVisitor();
  }

  async function send(event: FormEvent<HTMLFormElement>) {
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
    <button className="primary request-send" type="submit"
      disabled={sending || !input}>
      {sending ? 'Sending…' : 'Send request'}
    </button>
  </>;

  return <section className="card request-composer" aria-labelledby="request-composer-heading">
    <div className="page-heading">
      <h2 id="request-composer-heading" tabIndex={-1} ref={heading}>
        {requestTitles[type]}
      </h2>
      <button type="button" disabled={sending} onClick={onClose}>Cancel</button>
    </div>
    {type === 'visitor' ? <form className="grid gap-3" onSubmit={(event) => void send(event)}>
      <p className="muted">Add each visitor, then send the list as one request. Staff will review each visitor separately.</p>
      <label>Name
        <input ref={nameInput} maxLength={120} value={visitorName} readOnly={sending} onChange={(event) => setVisitorName(event.target.value)} />
      </label>
      <label>Relation
        <input maxLength={120} value={relation} readOnly={sending} onChange={(event) => setRelation(event.target.value)} />
      </label>
      <label className="inline-check min-h-11 justify-self-start">
        <input type="checkbox" checked={over18} disabled={sending} onChange={(event) => setOver18(event.target.checked)} /> Over 18
      </label>
      <div className="actions">
        <button type="button" disabled={sending || !visitor.visitorName || !visitor.relation} onClick={addVisitor}>Add visitor</button>
        {editingVisitor && <button type="button" disabled={sending} onClick={clearVisitor}>Clear visitor fields</button>}
      </div>
      {visitors.length > 0 && <>
        <h3 id="visitors-to-send">Visitors to send</h3>
        <ul className="visitors-list" aria-labelledby="visitors-to-send">
          {visitors.map(({ id, details }) => <li key={id} className="visitor-row">
            <strong className="wrap-anywhere">{details.visitorName}</strong>
            <VisitorDetails visitor={details} />
            <button className="justify-self-start" type="button" aria-label={'Remove ' + details.visitorName} disabled={sending}
              onClick={() => {
                setVisitors(visitors.filter((visitor) => visitor.id !== id));
                nameInput.current?.focus();
              }}>Remove</button>
          </li>)}
        </ul>
        {editingVisitor && <p className="muted">Add this visitor or clear the fields before sending.</p>}
      </>}
      {submit}
    </form> : type === 'meal' ? defaults.loading.get() ? <p role="status">Loading meal request…</p>
      : defaults.failure.get() ? <LoadError message={defaults.failure.get()} retry={defaults.retry} />
        : <form className="grid gap-3" onSubmit={(event) => void send(event)}>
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
          : people.length ? <form className="grid gap-3" onSubmit={(event) => void send(event)}>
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
