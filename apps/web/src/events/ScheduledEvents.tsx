import { useClinicSettings } from '../clinic-resource';
import { Temporal } from '@js-temporal/polyfill';
import {
  eventOccurrenceOn, eventRevisionOn, type EventAudience, type EventDefinition,
  type EventOccurrence, type FieldError, type Meeting, type Patient, type ScheduledEvent,
} from '@medspread/contracts';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { EventDetailFields, MeetingWeekdayFields, meetingWeekdayLabel, readMeeting, readMeetingDetails, readWeekdays } from '../catalog/meeting-fields';
import { fieldMessages, useFieldFeedback } from '../catalog/EditorInput';
import { LoadError, useResource } from '../catalog/resource';
import { useRecordWrite, clinicDate } from '../days/day-store';
import { patientUrl } from '../patients/patient-tabs';
import { formatTime } from '../time';

type AudienceChoice = 'one' | 'selected' | 'clinic';
type Scope = 'future' | 'occurrence';
type Draft = {
  date: string;
  patientId?: string;
  cancel?: boolean;
  event?: ScheduledEvent;
  definition?: EventDefinition;
  occurrence?: EventOccurrence;
  canEditOccurrence?: boolean;
};

const savedMessage = 'Event saved. Existing patient days keep their current events until staff review and refresh them.';
const dateLimits = { min: '0001-01-01', max: '9999-12-31' };
const scopeLabel = { occurrence: 'This occurrence', future: 'This and future occurrences' };

function plainDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return undefined;
  try {
    return Temporal.PlainDate.from(value);
  } catch {
    return undefined;
  }
}

function audienceLabel(audience: EventAudience, patients: readonly Patient[]) {
  if (audience.kind === 'clinic') return 'All active patients';
  const names = new Map(patients.map(({ id, name, archivedAt }) => [id, name + (archivedAt ? ' (archived)' : '')]));
  return audience.patientIds.map((id) => names.get(id) ?? 'Patient').join(', ');
}

function AudienceFields({ audience, patients, errors }: {
  audience: EventAudience | undefined; patients: readonly Patient[]; errors: readonly FieldError[] | undefined;
}) {
  const { description, content } = useFieldFeedback(fieldMessages(errors, 'audience.patientIds', true));
  const patientIds = audience?.kind === 'patients' ? audience.patientIds : [];
  const [choice, setChoice] = useState<AudienceChoice>(() => audience?.kind === 'clinic' ? 'clinic'
    : patientIds.length > 1 ? 'selected' : 'one');
  const options = patients.filter(({ id, archivedAt }) => !archivedAt || patientIds.includes(id));
  return <fieldset className="rule-group scope">
    <legend>Who</legend>
    {([['one', 'One patient'], ['selected', 'Selected patients'], ['clinic', 'All active patients']] as const).map(([value, label]) =>
      <label key={value}><input type="radio" name="audience" value={value} checked={choice === value}
        onChange={() => setChoice(value)} /> {label}</label>)}
    {choice === 'one' && <div className="fields"><label>Patient
      <select name="patientIds" defaultValue={patientIds.length === 1 ? patientIds[0] : ''} required
        aria-invalid={description ? true : undefined} aria-describedby={description}>
        <option value="">Choose a patient</option>
        {options.map(({ id, name, archivedAt }) => <option key={id} value={id}>{name}{archivedAt ? ' (archived)' : ''}</option>)}
      </select>
    </label>{content}</div>}
    {choice === 'selected' && <fieldset className="rule-group scope" aria-describedby={description}>
      <legend>Patients</legend>
      {options.length === 0 && <p className="muted">No active patients to select.</p>}
      {options.map(({ id, name, archivedAt }) =>
        <label key={id}><input name="patientIds" type="checkbox" value={id} defaultChecked={patientIds.includes(id)} />
          {name}{archivedAt ? ' (archived)' : ''}</label>)}
      {content}
    </fieldset>}
    {choice === 'clinic' && <p className="muted">Includes patients added later.</p>}
  </fieldset>;
}

function EventEditor({ draft, patients, scheduleReady, reload, close, onSaved, onTemplateSaved }: {
  draft: Draft; patients: readonly Patient[]; scheduleReady: boolean; reload: () => void; close: () => void;
  onSaved: (event: ScheduledEvent, date: string) => void;
  onTemplateSaved: () => void;
}) {
  const { date, event, definition, cancel, occurrence, canEditOccurrence } = draft;
  const originalSchedule = definition?.schedule;
  const recurring = !!originalSchedule && originalSchedule.kind !== 'once';
  const [purpose, setPurpose] = useState<'schedule' | 'template'>('schedule');
  const template = purpose === 'template';
  const canSchedule = !!event || scheduleReady;
  const [scope, setScope] = useState<Scope>(() => canEditOccurrence ? 'occurrence' : 'future');
  const [repeat, setRepeat] = useState<EventDefinition['schedule']['kind']>(() => originalSchedule?.kind ?? 'once');
  const write = useRecordWrite(reload);
  const stale = write.error?.status === 409;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const current = scope === 'occurrence' ? occurrence ?? definition : definition;
  const audience = current?.audience ?? (draft.patientId ? { kind: 'patients' as const, patientIds: [draft.patientId] } : undefined);
  const oneOffDate = originalSchedule?.kind === 'once' ? originalSchedule.date : undefined;
  const monthlyAnchor = originalSchedule?.kind === 'monthly' ? originalSchedule.startDate : undefined;
  const showWeekdays = template || (scope === 'future' && repeat === 'weekly');

  async function submit(submission: FormEvent<HTMLFormElement>) {
    submission.preventDefault();
    if (write.busy || stale || (!template && !canSchedule)) return;
    const form = new FormData(submission.currentTarget);
    if (template) {
      const saved = await write.submit<Meeting>('/meetings', 'POST', readMeeting(form), { idempotent: false });
      if (saved) onTemplateSaved();
      return;
    }
    const eventDate = String(form.get('eventDate') ?? oneOffDate ?? date);
    const targetAudience: EventAudience = form.get('audience') === 'clinic' ? { kind: 'clinic' }
      : { kind: 'patients', patientIds: form.getAll('patientIds').map(String) };
    const details = { ...readMeetingDetails(form), audience: targetAudience };
    const schedule: EventDefinition['schedule'] = repeat === 'weekly'
      ? { kind: 'weekly', startDate: eventDate, weekdays: readWeekdays(form) }
      : repeat === 'monthly' ? { kind: 'monthly', startDate: monthlyAnchor ?? eventDate }
        : { kind: 'once', date: eventDate };
    const next = { ...details, schedule };
    const effectiveDate = oneOffDate && oneOffDate < eventDate ? oneOffDate : eventDate;
    const result = event
      ? await write.submit<ScheduledEvent>('/events/' + event.id, 'PUT', scope === 'occurrence'
        ? { scope, date, expectedVersion: event.version, occurrence: cancel ? null : details }
        : { scope, date: recurring ? date : effectiveDate, expectedVersion: event.version, definition: cancel ? null : next })
      : await write.submit<ScheduledEvent>('/events', 'POST', { definition: next });
    if (result) onSaved(result, scope === 'occurrence' || cancel ? date : eventDate);
  }

  const Heading = event ? 'h3' : 'h2';
  return <form className="card editor event-editor" onSubmit={(event) => void submit(event)}>
    <Heading ref={heading} tabIndex={-1}>{cancel ? 'Cancel scheduled event' : event ? 'Edit scheduled event' : 'Add event'}</Heading>
    <fieldset disabled={write.busy}>
      {!event && <fieldset className="rule-group scope">
        <legend>Purpose</legend>
        <label><input type="radio" name="purpose" checked={!template} onChange={() => setPurpose('schedule')} /> Schedule an event</label>
        <label><input type="radio" name="purpose" checked={template} onChange={() => setPurpose('template')} /> Save as a template</label>
        {template && <p className="muted">Available to assign later.</p>}
      </fieldset>}
      {recurring && event && <fieldset className="rule-group scope">
        <legend>Apply this change</legend>
        <label><input type="radio" name="scope" checked={scope === 'occurrence'} disabled={!canEditOccurrence}
          onChange={() => setScope('occurrence')} /> {scopeLabel.occurrence}</label>
        <label><input type="radio" name="scope" checked={scope === 'future'} onChange={() => setScope('future')} /> {scopeLabel.future}</label>
        {!canEditOccurrence && <p className="muted">There is no occurrence to change on {date}.</p>}
        {scope === 'future' && <p className="muted">{cancel
          ? 'Date exceptions from this date are included in the cancellation.'
          : 'Existing date exceptions still apply to recurring events.'}</p>}
      </fieldset>}
      {cancel ? <p>Cancel {current?.name}? {recurring ? scopeLabel[scope] + ' · ' + date : oneOffDate ?? date} · {audience && audienceLabel(audience, patients)}.</p>
        : <div key={scope}>
          <EventDetailFields details={current} errors={write.error?.fields} />
          {canSchedule && <fieldset hidden={template} disabled={template}>
            {scope === 'future' && <div className="fields"><label>{recurring && event ? 'Applies from' : 'Event date'}
              <input type="date" name="eventDate" {...dateLimits} defaultValue={oneOffDate ?? date} readOnly={recurring && !!event} required />
            </label></div>}
            <AudienceFields audience={audience} patients={patients} errors={write.error?.fields} />
            {scope === 'future' && <fieldset className="rule-group scope">
              <legend>Repeat</legend>
              {([['once', 'Once'], ['weekly', 'Weekly'], ['monthly', 'Monthly']] as const).map(([kind, label]) =>
                <label key={kind}><input type="radio" name="repeat" checked={repeat === kind}
                  onChange={() => setRepeat(kind)} /> {label}</label>)}
              {repeat === 'monthly' && <p className="muted">
                {monthlyAnchor ? 'Repeats on day ' + Number(monthlyAnchor.slice(-2)) + ' of each month.'
                  : 'Repeats on the same calendar day each month.'} Months without that day are skipped.
              </p>}
            </fieldset>}
          </fieldset>}
          {!template && !canSchedule && <p className="muted">Scheduling requires the clinic date, patients, and scheduled events.</p>}
          <fieldset hidden={!showWeekdays} disabled={!showWeekdays}>
            <MeetingWeekdayFields weekdays={originalSchedule?.kind === 'weekly' ? originalSchedule.weekdays : undefined}
              errors={write.error?.fields} />
          </fieldset>
        </div>}
      {write.failure && <p className="error" role="alert">{write.failure}</p>}
      {stale && <p>Your draft is preserved. Close it and reopen the event to review the current version.</p>}
      <div className="actions editor-footer">
        <button type="submit" className={cancel ? 'ghost editor-danger' : 'primary'} disabled={stale || (!template && !canSchedule)}>{cancel ? 'Confirm cancellation' : event ? 'Save changes' : template ? 'Save template' : 'Schedule event'}</button>
        <button className="ghost" type="button" onClick={close}>{stale ? 'Close draft' : cancel ? 'Keep event' : 'Cancel'}</button>
      </div>
    </fieldset>
  </form>;
}

function EventManager({ initialDate, patientId, eventId, openNew, onTemplateSaved }: {
  initialDate: string | undefined; patientId: string | undefined; eventId: string | undefined;
  openNew: boolean; onTemplateSaved: () => void;
}) {
  const events = useResource<ScheduledEvent[]>('/events', []);
  const roster = useResource<Patient[]>('/patients', []);
  const clinic = useClinicSettings(!initialDate);
  const [dateOverride, setDate] = useState(initialDate);
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    openNew && initialDate ? { date: initialDate, ...(patientId && { patientId }) } : undefined);
  const [notice, setNotice] = useState('');
  const timezone = clinic.data.get({ noproxy: true })?.timezone;
  const date = dateOverride ?? (timezone ? clinicDate(timezone, new Date()) : '');
  const day = plainDate(date);
  const allEvents = events.data.get({ noproxy: true });
  const patients = roster.data.get({ noproxy: true });
  const visible = eventId ? allEvents.filter(({ id }) => id === eventId) : allEvents;
  const failure = events.failure.get() || roster.failure.get() || (!initialDate ? clinic.failure.get() : '');
  const loading = events.loading.get() || roster.loading.get() || (!initialDate && clinic.loading.get());
  const reload = () => { events.retry(); roster.retry(); if (!initialDate) clinic.retry(); };

  const editor = draft && <EventEditor draft={draft.date ? draft : { ...draft, date }}
    patients={patients} scheduleReady={!loading && !failure} reload={events.retry} close={() => setDraft(undefined)}
      onTemplateSaved={() => {
        onTemplateSaved();
        setNotice('Template saved.');
        setDraft(undefined);
      }}
      onSaved={(event, savedDate) => {
        events.replace([...allEvents.filter(({ id }) => id !== event.id), event]);
        setDate(savedDate);
        setNotice(savedMessage);
        setDraft(undefined);
      }} />;

  return <div className="scheduled-events editor-surface">
    <div className="page-heading">
      <h1>Events</h1>
      <button type="button" className={draft ? undefined : 'primary add-scheduled-event'} disabled={!!draft}
        onClick={() => { setNotice(''); setDraft({ date }); }}>Add event</button>
    </div>
    {patientId && initialDate && <p><Link className="editor-link"
      to={patientUrl(patientId, 'Meetings', initialDate)}>Back to patient events</Link></p>}
    {draft && !draft.event && editor}
    {notice && <p role="status">{notice}</p>}
    <section className="card" aria-labelledby="scheduled-events-heading">
      <div className="page-heading scheduled-events-heading">
        <h2 id="scheduled-events-heading">Scheduled events</h2>
        <label>Clinic date<input type="date" {...dateLimits} value={date} disabled={!!draft}
          onChange={(event) => setDate(event.target.value)} /></label>
        {eventId && <Link className="editor-link" to={'/meetings?date=' + date}>Show all scheduled events</Link>}
      </div>
      {loading && !draft && <p role="status">Loading scheduled events…</p>}
      {failure && <LoadError message={failure} retry={reload} />}
      {draft?.event && editor}
      {!loading && !failure && day && <>
        {!visible.length && <p className="muted">{eventId ? 'Scheduled event unavailable.' : 'No scheduled events yet.'}</p>}
        <ul className="catalog-list">
          {visible.map((event) => {
            const currentRevision = eventRevisionOn(event.revisions, date);
            const firstDate = event.revisions[0]?.effectiveDate;
            const revision = currentRevision ?? (firstDate ? eventRevisionOn(event.revisions, firstDate) : undefined);
            const previous = revision && eventRevisionOn(event.revisions.filter((row) => row.definition && row.version < revision.version), date);
            const shown = revision?.definition || (previous && previous.definition)
              || event.revisions.find((row) => row.definition)?.definition;
            if (!shown) return null;
            const exception = event.exceptions.find((row) => row.date === date);
            const occurrence = eventOccurrenceOn(currentRevision?.definition, exception, date, day.dayOfWeek);
            const kindOnDate = currentRevision?.definition?.schedule.kind;
            const recurringOnDate = !!kindOnDate && kindOnDate !== 'once';
            const cancelledOccurrence = recurringOnDate && exception?.occurrence === null;
            const current = occurrence ?? shown;
            const recurrence = shown.schedule.kind === 'weekly' ? 'Weekly · ' + meetingWeekdayLabel(shown.schedule.weekdays)
              : shown.schedule.kind === 'monthly' ? 'Monthly · Day ' + Number(shown.schedule.startDate.slice(-2))
                : 'Once · ' + shown.schedule.date;
            const selected = {
              date, event, definition: shown, ...(occurrence && { occurrence }),
              canEditOccurrence: recurringOnDate && (!!occurrence || !!exception),
            };
            return <li key={event.id}>
              <time className="event-time" dateTime={current.startTime}>{formatTime(current.startTime)}</time>
              <div>
                <h3 className="scheduled-event-name">{current.name}</h3>
                <p>{current.durationMinutes} min · {recurrence}</p>
                <p className="muted">{audienceLabel(current.audience, patients)}
                  {revision?.definition === null ? ' · Cancelled'
                    : cancelledOccurrence ? ' · Occurrence cancelled' : !occurrence ? ' · No occurrence on this date' : ''}</p>
              </div>
              <div className="actions">
                <button className="ghost" type="button" aria-label={'Edit ' + current.name} disabled={!!draft}
                  onClick={() => { setNotice(''); setDraft(selected); }}>Edit</button>
                {revision?.definition !== null && <button className="ghost editor-danger" type="button" aria-label={'Cancel ' + current.name} disabled={!!draft}
                  onClick={() => { setNotice(''); setDraft({ ...selected, cancel: true, canEditOccurrence: recurringOnDate && !!occurrence }); }}>Cancel event</button>}
              </div>
            </li>;
          })}
        </ul>
      </>}
    </section>
  </div>;
}

export function ScheduledEvents({ onTemplateSaved }: { onTemplateSaved: () => void }) {
  const [query] = useSearchParams();
  const initialDate = plainDate(query.get('date'))?.toString();
  const patientId = query.get('patient') || undefined;
  const eventId = query.get('event') || undefined;
  const openNew = !!patientId && query.get('new') === '1';
  return <EventManager key={query.toString()} initialDate={initialDate} patientId={patientId}
    eventId={eventId} openNew={openNew} onTemplateSaved={onTemplateSaved} />;
}
