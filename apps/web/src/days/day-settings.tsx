import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type {
  AssignedMeeting, DayEdit, DayEditResult, DayPlan, DayRefreshChange, DaySource, EditScope, FieldError, LocalWindow, Medication, Meeting, Patient,
  PatientMeetings, PatientRegimen, RegimenMedication,
} from '@medspread/contracts';
import { MedicationRuleFields, patientWindowTimingLabel, readMedication } from '../catalog/Medications';
import { EventDetailFields, MeetingWeekdayFields, meetingWeekdayLabel, readMeeting, readMeetingDetails } from '../catalog/meeting-fields';
import { EditorTimeField, fieldMessages } from '../catalog/EditorInput';
import { LoadError, useResource } from '../catalog/resource';
import { PatientPanel, patientTabLabel, patientUrl, type PatientTab } from '../patients/patient-tabs';
import { formatTime, formatWindow } from '../time';
import { useDay, useRecordWrite } from './day-store';
import { doseHeadingId } from './dose-checklist';
import { PatientDay } from './patient-day';
import { timingConflictsHeadingId, useScheduleReview, type ReviewTarget } from './schedule-review';
import { useScheduleUpdates } from './schedule-updates';

export function WindowFields({ window, required, errors, path = 'value' }: {
  window: Readonly<LocalWindow> | null; required: boolean; errors?: readonly FieldError[] | undefined; path?: string;
}) {
  return (
    <>
      <EditorTimeField label="Medication window start" name="windowStart" defaultValue={window?.start} required={required}
        messages={fieldMessages(errors, path + '.start')} />
      <EditorTimeField label="Medication window end" name="windowEnd" defaultValue={window?.end} required={required}
        messages={fieldMessages(errors, path + '.end')} />
    </>
  );
}

export function readWindow(data: FormData) {
  return { start: String(data.get('windowStart')), end: String(data.get('windowEnd')) };
}

function ScopeFields({ date }: { date: string }) {
  const label = Temporal.PlainDate.from(date).toLocaleString('en-US', { dateStyle: 'long' });
  return (
    <fieldset className="rule-group scope">
      <legend>Apply this change</legend>
      <label><input type="radio" name="scope" value="today" defaultChecked /> {label} only</label>
      <label><input type="radio" name="scope" value="future" /> Also use for future days</label>
    </fieldset>
  );
}

const sourceLabels = { day: 'Daily override', patient: 'Patient setting', clinic: 'Clinic setting' };

type Editor =
  | { kind: 'medication'; entry?: Immutable<RegimenMedication>; remove?: boolean; reviewTiming?: boolean }
  | { kind: 'meeting'; entry?: Immutable<AssignedMeeting>; remove?: boolean }
  | { kind: 'window'; review?: boolean }
  | { kind: 'refresh' };

function MedicationFields({ editor, rows, choices, errors }: {
  editor: Extract<Editor, { kind: 'medication' }>;
  rows: Immutable<Medication[]>;
  choices: Immutable<Medication[]>;
  errors: readonly FieldError[] | undefined;
}) {
  const [id, setId] = useState(editor.entry?.medicationId ?? '');
  const initial = editor.entry;
  const selected = initial ? { ...initial.rules, id, archivedAt: null } : choices.find((row) => row.id === id);
  return (
    <>
      {initial ? <input type="hidden" name="sourceId" value={id} /> : (
        <label>Catalog medication
          <select name="sourceId" required value={id} onChange={(event) => setId(event.target.value)}>
            <option value="">Choose a medication</option>
            {choices.map((row) => <option key={row.id} value={row.id}>{[row.name, row.strengthForm].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>
      )}
      {editor.remove && <p>Remove {initial?.rules.name}?</p>}
      {selected && !editor.remove && <MedicationRuleFields key={id} row={selected} rows={rows} errors={errors}
        windowTimingOverride={initial?.rules.windowTimingOverride} timingReview={editor.reviewTiming ? editor : undefined} />}
    </>
  );
}

function MeetingFields({ editor, choices, errors }: {
  editor: Extract<Editor, { kind: 'meeting' }>;
  choices: Immutable<Meeting[]>;
  errors: readonly FieldError[] | undefined;
}) {
  const [id, setId] = useState(editor.entry?.meetingId ?? '');
  const initial = editor.entry;
  const selected = initial?.rules ?? choices.find((row) => row.id === id);
  return (
    <>
      {initial ? <input type="hidden" name="sourceId" value={id} /> : (
        <label>Catalog event
          <select name="sourceId" required value={id} onChange={(event) => setId(event.target.value)}>
            <option value="">Choose an event</option>
            {choices.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      )}
      {editor.remove && <p>Remove {initial?.rules.name}?</p>}
      {selected && !editor.remove && (
        <div key={id}>
          <EventDetailFields details={selected} errors={errors} />
          {!initial?.customEventId && <MeetingWeekdayFields weekdays={selected.weekdays} errors={errors} />}
        </div>
      )}
    </>
  );
}

function readEdit(editor: Editor, form: FormData, day: Immutable<DayPlan> | null): DayEdit {
  const scope: EditScope = form.get('scope') === 'future' ? 'future' : 'today';
  const sourceId = String(form.get('sourceId'));
  const confirmPinnedCancellation = form.has('confirmPinnedCancellation');
  const timing = form.get('windowTimingOverride');
  switch (editor.kind) {
    case 'medication':
      return editor.remove
        ? { kind: 'medication', scope, medicationId: sourceId, value: null, confirmPinnedCancellation }
        : { kind: 'medication', scope, medicationId: sourceId, value: readMedication(form),
          windowTimingOverride: timing === 'any' || timing === 'prefer-start' ? timing : null, confirmPinnedCancellation };
    case 'meeting':
      return {
        kind: 'meeting', scope, meetingId: sourceId,
        value: editor.remove ? null : editor.entry?.customEventId ? readMeetingDetails(form) : readMeeting(form),
      };
    case 'window':
      return { kind: 'window', scope, value: readWindow(form) };
    case 'refresh':
      return { kind: 'refresh', baselineToken: day!.refreshReview!.token, confirmPinnedCancellation };
  }
}

function summarizeRegimen(
  entry: Immutable<RegimenMedication>, medications: Immutable<RegimenMedication[]>, catalog: Immutable<Medication[]>,
) {
  const { rules } = entry;
  const clinicMedication = catalog.find((row) => row.id === entry.medicationId);
  const names = new Map(medications.map((medication) => [medication.medicationId, medication.rules.name]));
  const pairs = rules.separations.map((rule) => (names.get(rule.medicationId) ?? rule.medicationId)
    + ' (' + rule.minimumMinutes + ' min)');
  return [
    [rules.name, rules.strengthForm].filter(Boolean).join(' · '),
    rules.doseInstructions && 'Dose instructions ' + rules.doseInstructions,
    rules.requiredCount + ' required daily · ' + rules.dailyMaximum + ' maximum',
    'Allowed windows ' + (rules.allowedWindows.map(formatWindow).join(', ') || 'daily window'),
    'Window timing preference · ' + patientWindowTimingLabel(rules.windowTimingOverride, clinicMedication),
    'Fixed times ' + (rules.fixedTimes.map(formatTime).join(', ') || 'none'),
    'Interval minimum ' + (rules.minIntervalMinutes === null ? 'none' : rules.minIntervalMinutes + ' min')
      + ' · maximum ' + (rules.maxIntervalMinutes === null ? 'none' : rules.maxIntervalMinutes + ' min'),
    'Pairwise separation ' + (pairs.join(', ') || 'none'),
  ].filter(Boolean);
}

function RefreshDetails({ change, medications, catalog }: {
  change: Immutable<DayRefreshChange>; medications: Immutable<RegimenMedication[]>; catalog: Immutable<Medication[]>;
}) {
  if (change.kind === 'window') {
    return <li><strong>Medication window</strong>
      <p>{formatWindow(change.before)} → {formatWindow(change.after)} · {sourceLabels[change.source]}</p>
    </li>;
  }
  const title = (change.before ? change.after ? 'Update ' : 'Remove ' : 'Add ')
    + (change.before?.rules.name ?? change.after?.rules.name);
  const versions = [['Current', change.before], ['Inherited', change.after]] as const;
  return <li><strong>{title}</strong>
    <div className="fields">
      {versions.map(([label, entry]) => <div key={label}>
        <strong>{label}</strong>
        {!entry && <p>Unassigned</p>}
        {entry && ('meetingId' in entry
          ? <p>{entry.rules.name} · {formatTime(entry.rules.startTime)} · {entry.rules.durationMinutes} min
            {!entry.customEventId && ' · ' + meetingWeekdayLabel(entry.rules.weekdays)}</p>
          : summarizeRegimen(entry, medications, catalog).map((line) => <p key={line}>{line}</p>))}
      </div>)}
    </div>
  </li>;
}

function EditForm({ editor, day, revision, medications, meetings, reload, save, close, embedded }: {
  editor: Editor;
  day: Immutable<DayPlan> | null;
  revision: string;
  medications: Immutable<RegimenMedication[]>;
  meetings: Immutable<AssignedMeeting[]>;
  reload: () => void;
  save: (edit: DayEdit, submit: ReturnType<typeof useRecordWrite>['submit']) => Promise<boolean>;
  close: () => void;
  embedded: boolean;
}) {
  const [original] = useState(() => ({ revision, save, day, medications, meetings }));
  const medicationRefresh = editor.kind === 'refresh'
    && original.day?.refreshReview?.changes.some((change) => change.kind === 'medication');
  const catalogPath = editor.kind === 'medication' || medicationRefresh ? '/medications' : '/meetings';
  const assigning = (editor.kind === 'medication' || editor.kind === 'meeting') && !editor.entry;
  const needsCatalog = assigning || (editor.kind === 'medication' && !editor.remove);
  const catalog = useResource<(Medication | Meeting)[]>(catalogPath, [], needsCatalog || medicationRefresh === true);
  const write = useRecordWrite(reload);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (editor.kind === 'window' && editor.review) heading.current?.focus();
  }, [editor]);
  const stale = original.revision !== revision || (write.error?.status === 409 && write.error.code !== 'pinned-cancellation');
  const catalogRows = catalog.data.get({ noproxy: true });
  const medicationRows = catalogRows.filter((row): row is Immutable<Medication> => 'requiredCount' in row);
  const assignedIds = editor.kind === 'medication'
    ? original.medications.map((entry) => entry.medicationId)
    : original.meetings.map((entry) => entry.meetingId);
  const activeRows = catalogRows.filter((row) => !row.archivedAt);
  const choices = activeRows.filter((row) => !assignedIds.includes(row.id));
  const noun = editor.kind === 'meeting' ? 'event' : editor.kind;
  const localEvent = editor.kind === 'meeting' && editor.entry?.customEventId;
  const action = editor.kind === 'refresh' ? 'Refresh inherited settings'
    : 'remove' in editor && editor.remove ? 'Remove ' + noun : 'Save ' + noun;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || write.busy) return;
    const form = new FormData(event.currentTarget);
    if (assigning && !choices.some((row) => row.id === form.get('sourceId'))) return;
    if (await original.save(readEdit(editor, form, original.day), write.submit)) close();
  }

  if (needsCatalog && (catalog.loading.get() || catalog.failure.get())) {
    return <div className={embedded ? undefined : 'card'}>
      {catalog.failure.get() ? <LoadError message={catalog.failure.get()} retry={catalog.retry} />
        : <p role="status">Loading catalog…</p>}
      <button className="ghost" type="button" onClick={close}>Cancel</button>
    </div>;
  }
  if (assigning && choices.length === 0) {
    const plural = editor.kind === 'medication' ? 'medications' : 'events';
    return <div className={embedded ? undefined : 'card'}>
      {!embedded && <h3>Assign from template</h3>}
      {activeRows.length ? <p>All active {plural} are already assigned.</p> : <>
        <p>There are no active {plural} in the catalog.</p>
        <Link className="editor-link" to={catalogPath}>Open {noun} catalog</Link>
      </>}
      <div className="actions">
        <button className="ghost" type="button" onClick={close}>Cancel</button>
      </div>
    </div>;
  }
  return (
    <form className={embedded ? 'editor' : 'card editor'} onSubmit={(event) => void submit(event)}>
      {!embedded && <h3 ref={heading} tabIndex={editor.kind === 'window' && editor.review ? -1 : undefined}>{action}</h3>}
      {editor.kind === 'medication' && <MedicationFields editor={editor}
        rows={medicationRows}
        choices={choices.filter((row): row is Immutable<Medication> => 'requiredCount' in row)} errors={write.error?.status === 400 ? write.error.fields : undefined} />}
      {editor.kind === 'meeting' && <MeetingFields editor={editor}
        choices={choices.filter((row): row is Immutable<Meeting> => 'startTime' in row)}
        errors={write.error?.status === 400 ? write.error.fields : undefined} />}
      {editor.kind === 'window' && <div className="fields"><WindowFields window={original.day?.medicationWindow ?? null} required errors={write.error?.fields} /></div>}
      {editor.kind === 'refresh' && (
        <>
          <ul className="refresh-changes">{original.day?.refreshReview?.changes.map((change, index) => (
            <RefreshDetails key={index} change={change} medications={original.medications} catalog={medicationRows} />
          ))}</ul>
          <p className="muted">Daily overrides and dose history will be preserved.</p>
        </>
      )}
      {original.day && editor.kind !== 'refresh' && (localEvent
        ? <p>This patient and date only. <Link className="editor-link"
            to={'/meetings?date=' + original.day.date + '&event=' + localEvent}>Manage scheduled event</Link></p>
        : <ScopeFields date={original.day.date} />)}
      {write.failure && <p className="error" role="alert">{write.failure}</p>}
      {stale && <p className="error" role="alert">Current settings have changed. Your draft is preserved here. Cancel and reopen the editor to review the latest values before reapplying your changes.</p>}
      {write.pinned && <label className="inline-check"><input type="checkbox" name="confirmPinnedCancellation" required /> Confirm cancellation of pinned doses</label>}
      <div className="actions editor-footer">
        <button className={'remove' in editor && editor.remove ? 'ghost editor-danger' : 'primary'} disabled={write.busy || stale}>{action}</button>
        <button className="ghost" type="button" disabled={write.busy} onClick={close}>Cancel</button>
      </div>
    </form>
  );
}

type SettingsSection = Exclude<PatientTab, 'Schedule'>;

export function DaySettings({ section, day, revision, medications, meetings, archived, reload, save, review, customEventHref }: {
  section: SettingsSection;
  day: Immutable<DayPlan> | null;
  revision: string;
  medications: Immutable<(RegimenMedication & { source?: DaySource })[]>;
  meetings: Immutable<(AssignedMeeting & { source?: DaySource })[]>;
  archived: boolean;
  reload: () => void;
  save: Parameters<typeof EditForm>[0]['save'];
  review?: Editor | 'meetings' | undefined;
  customEventHref?: string | undefined;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const meetingHeading = useRef<HTMLHeadingElement>(null);
  const medicationHeading = useRef<HTMLHeadingElement>(null);
  const handledReview = useRef<Editor>();
  useLayoutEffect(() => {
    if (review === 'meetings') meetingHeading.current?.focus();
    else if (review && handledReview.current !== review) {
      handledReview.current = review;
      setEditor(review);
      if (review.kind === 'medication') medicationHeading.current?.focus();
    }
  }, [review]);
  const medicationScreen = !archived && editor?.kind === 'medication' && !editor.remove;
  const wasMedicationScreen = useRef(false);
  useLayoutEffect(() => {
    if (wasMedicationScreen.current !== medicationScreen) {
      wasMedicationScreen.current = medicationScreen;
      medicationHeading.current?.focus();
    }
  }, [medicationScreen]);
  const editForm = !archived && editor && (
    <EditForm key={JSON.stringify(editor)} editor={editor} day={day} revision={revision} medications={medications} meetings={meetings}
      reload={reload} save={save} close={() => setEditor(null)} embedded={medicationScreen} />
  );
  return (
    <div className="day-editors editor-surface">
      {section === 'Settings' && day && <section className="card">
        <div className="page-heading">
          <h3>Daily medication window</h3>
          {!archived && <button type="button" onClick={() => setEditor({ kind: 'window' })}>Edit daily window</button>}
        </div>
        <p>{formatWindow(day.medicationWindow)} · {day.timezone}</p>
        <p className="muted">{sourceLabels[day.windowSource]}</p>
      </section>}
      {day?.needsRefresh && !archived && (section === 'Settings'
        || (section === 'Meetings' && day.refreshReview?.changes.some((change) => change.kind === 'meeting'))) && (
        <div className="card day-editor-feedback">
          <p>Inherited settings have changed for this date.</p>
          <button type="button" onClick={() => setEditor({ kind: 'refresh' })}>Review refresh</button>
        </div>
      )}
      {section === 'Medications' && <section className="card">
        <div className="page-heading">
          <h3 ref={medicationHeading} tabIndex={-1}>{medicationScreen
            ? (editor.entry ? 'Edit medication' : 'Add medication')
            : (day ? 'Day regimen' : 'Ongoing regimen from this date')}</h3>
          {!archived && !medicationScreen && <button type="button" onClick={() => setEditor({ kind: 'medication' })}>Add medication</button>}
        </div>
        {medicationScreen ? editForm : <>
          {medications.length === 0 && <p className="muted">No medications assigned.</p>}
          <ul className="catalog-list">
            {medications.map((entry) => <li key={entry.medicationId}>
              <div>
                <strong>{entry.rules.name}</strong>
                <p>{[entry.rules.strengthForm, `${entry.rules.requiredCount} required daily`, entry.rules.doseInstructions].filter(Boolean).join(' · ')}</p>
                {entry.source && <span className="muted">{sourceLabels[entry.source]}</span>}
              </div>
              {!archived && <div className="actions">
                <button type="button" className="ghost" aria-label={'Edit ' + entry.rules.name}
                  onClick={() => setEditor({ kind: 'medication', entry })}>Edit</button>
                <button type="button" className="ghost editor-danger" aria-label={'Remove ' + entry.rules.name}
                  onClick={() => setEditor({ kind: 'medication', entry, remove: true })}>Remove</button>
              </div>}
            </li>)}
          </ul>
        </>}
      </section>}
      {section === 'Meetings' && <section className="card">
        <div className="page-heading">
          <h3 ref={meetingHeading} tabIndex={-1}>{day ? 'Day events' : 'Ongoing events from this date'}</h3>
          {!archived && <div className="actions">
            {customEventHref && <Link className="editor-link" to={customEventHref}>Add event</Link>}
            <button type="button" onClick={() => setEditor({ kind: 'meeting' })}>Assign from template</button>
          </div>}
        </div>
        {meetings.length === 0 && <p className="muted">No events assigned.</p>}
        <ul className="catalog-list">
          {meetings.map((entry) => <li key={entry.meetingId}>
            <div>
              <strong>{entry.rules.name}</strong>
              <p>{formatTime(entry.rules.startTime)} · {entry.rules.durationMinutes} min
                {!day && ' · ' + meetingWeekdayLabel(entry.rules.weekdays)}</p>
              {entry.source && <span className="muted">{entry.customEventId && entry.source === 'patient'
                ? 'Custom event' : sourceLabels[entry.source]}</span>}
            </div>
            {!archived && <div className="actions">
              <button type="button" className="ghost" aria-label={'Edit ' + entry.rules.name}
                onClick={() => setEditor({ kind: 'meeting', entry })}>Edit</button>
              <button type="button" className="ghost editor-danger" aria-label={'Remove ' + entry.rules.name}
                onClick={() => setEditor({ kind: 'meeting', entry, remove: true })}>Remove</button>
            </div>}
          </li>)}
        </ul>
      </section>}
      {!medicationScreen && editForm}
    </div>
  );
}

function useOngoingSettings(path: string, date: string, enabled: boolean, onPatientChanged: () => void) {
  const regimenPath = path + '/regimen/' + date;
  const meetingsPath = path + '/meetings/' + date;
  const regimen = useResource<PatientRegimen | null>(regimenPath, null, enabled);
  const meetings = useResource<PatientMeetings | null>(meetingsPath, null, enabled);
  const regimenValue = regimen.data.get({ noproxy: true });
  const meetingsValue = meetings.data.get({ noproxy: true });
  const failure = regimen.failure.get() || meetings.failure.get();
  function reload() {
    regimen.retry();
    meetings.retry();
    onPatientChanged();
  }

  async function save(edit: DayEdit, submit: ReturnType<typeof useRecordWrite>['submit']) {
    if (!regimenValue || !meetingsValue) return false;
    if (edit.kind === 'medication') {
      const result = await submit<PatientRegimen>(regimenPath, 'PUT', {
        medicationId: edit.medicationId, value: edit.value, regimenStartAt: edit.regimenStartAt,
        windowTimingOverride: edit.windowTimingOverride, expectedVersion: regimenValue.version,
      });
      if (!result) return false;
      regimen.data.set(result);
      meetings.data.set({ ...meetingsValue, version: result.version });
    } else if (edit.kind === 'meeting') {
      const result = await submit<PatientMeetings>(meetingsPath, 'PUT', {
        meetingId: edit.meetingId, value: edit.value, expectedVersion: meetingsValue.version,
      });
      if (!result) return false;
      meetings.data.set(result);
      regimen.data.set({ ...regimenValue, version: result.version });
    }
    reload();
    return true;
  }

  return {
    failure, reload,
    settings: regimenValue && meetingsValue && {
      day: null, revision: regimenValue.version + ':' + meetingsValue.version + ':' + failure,
      medications: regimenValue.medications, meetings: meetingsValue.meetings, reload, save,
    },
  };
}

export type DayWindow = Pick<Immutable<DayPlan>, 'date' | 'medicationWindow' | 'windowSource'>;

export function DayWorkspace({ patient, date, canCreate, active, patientSettings, onPatientChanged, onDayChanged, onWindowRead }: {
  patient: Patient; date: string; canCreate: boolean; active: PatientTab;
  patientSettings?: ReactNode; onPatientChanged: () => void;
  onDayChanged?: () => void;
  onWindowRead?: (window: DayWindow | null) => void;
}) {
  const navigate = useNavigate();
  const [visited, setVisited] = useState(() => new Set([active]));
  const [review, setReview] = useState<Editor | 'meetings'>();
  if (!visited.has(active)) setVisited(new Set([...visited, active]));

  const patientPath = '/patients/' + patient.id;
  const path = patientPath + '/days/' + date;
  const resource = useDay(path, Boolean(date));
  const write = useRecordWrite(refresh);
  const day = resource.data.get({ noproxy: true });
  const medicationWindow = day?.medicationWindow;
  const windowSource = day?.windowSource;
  useEffect(() => {
    onWindowRead?.(medicationWindow && windowSource ? { date, medicationWindow, windowSource } : null);
  }, [date, medicationWindow, onWindowRead, windowSource]);
  const failure = resource.failure.get();
  const missing = resource.status.get() === 404;
  const loading = resource.loading.get();
  const archived = Boolean(patient.archivedAt);
  const ongoing = useOngoingSettings(patientPath, date, missing && !day, () => {
    onPatientChanged();
    onDayChanged?.();
  });

  function refresh() {
    resource.retry();
    onDayChanged?.();
  }

  const schedule = useScheduleUpdates(day, path, (updated) => {
    resource.replace(updated);
    onDayChanged?.();
  }, refresh);

  async function save(edit: DayEdit, submit: ReturnType<typeof useRecordWrite>['submit']) {
    if (!day) return false;
    const ongoingChange = 'scope' in edit && edit.scope === 'future';
    const updated = await submit<DayEditResult>(path, 'PUT', {
      ...edit, expectedVersion: day.version, expectedPatientVersion: ongoingChange ? day.patientVersion : undefined,
    });
    if (!updated) return false;
    schedule.editSaved(updated);
    if (ongoingChange) onPatientChanged();
    return true;
  }

  const daySettings = day && {
    day, revision: day.version + ':' + day.patientVersion + ':' + (day.refreshReview?.token ?? ''),
    medications: day.medications, meetings: day.meetings, save,
    reload: () => { refresh(); onPatientChanged(); },
  };
  const settings = daySettings ?? ongoing.settings;
  const dayError = failure && !missing ? <LoadError message={failure} retry={resource.retry} /> : null;
  const selectDate = <p className="card muted">Select a date to view the patient day.</p>;
  const scheduleBusy = loading || Boolean(failure) || schedule.busy;

  async function createDay() {
    const created = await write.submit<DayPlan>(path, 'POST', {});
    if (created) {
      resource.failure.set('');
      resource.status.set(0);
      resource.data.set(created);
      onDayChanged?.();
    }
  }

  function reviewSettings(target: ReviewTarget) {
    if (target === 'checklist' || (typeof target === 'object' && 'doseId' in target)) {
      const heading = target === 'checklist' ? 'dose-checklist-heading' : doseHeadingId(target.doseId);
      void navigate(patientUrl(patient.id, 'Schedule', date) + '#' + encodeURIComponent(heading));
      return;
    }
    const entry = typeof target === 'string' ? undefined : day?.medications.find(({ medicationId }) => medicationId === target.medicationId);
    setReview(entry ? { kind: 'medication', entry, reviewTiming: true } : target === 'meetings' ? target : { kind: 'window', review: true });
    void navigate(patientUrl(patient.id, entry ? 'Medications' : target === 'meetings' ? 'Meetings' : 'Settings', date));
  }

  const scheduleReview = useScheduleReview({ day, archived, busy: scheduleBusy, onScheduleTab: active === 'Schedule',
    refresh, schedule, review: reviewSettings, timingHref: patientUrl(patient.id, 'Schedule', date) + '#' + timingConflictsHeadingId });

  function editSection(section: 'Medications' | 'Meetings') {
    return <PatientPanel tab={section} active={active}>
      {active === section && (dayError || (ongoing.failure && <LoadError message={ongoing.failure} retry={ongoing.reload} />))}
      {visited.has(section) && settings && <DaySettings section={section} archived={archived} {...settings}
        customEventHref={section === 'Meetings' && date
          ? '/meetings?' + new URLSearchParams({ patient: patient.id, date, new: '1' }).toString() : undefined}
        review={section === 'Meetings' && active === section && review === 'meetings' ? review
          : section === 'Medications' && active === section && review && review !== 'meetings' && review.kind === 'medication' ? review : undefined} />}
      {!date && selectDate}
      {date && !settings && !dayError && !ongoing.failure && <p role="status">Loading {patientTabLabel(section).toLowerCase()}...</p>}
    </PatientPanel>;
  }

  return <>
    <div role="status" aria-label="Schedule updates" className="schedule-toast">
      {schedule.notice && <div>{schedule.notice.message}</div>}
    </div>
    {schedule.busy && <p role="status">Updating the remaining schedule…</p>}
    {scheduleReview.notice}
    <PatientPanel tab="Schedule" active={active}>
      {dayError}
      {!date && canCreate && selectDate}
      {date && loading && !day && <p role="status">Loading patient day...</p>}
      {missing && !day && <div className="card day-editor-feedback">
        <p>No plan exists for this date.</p>
        {archived && <p className="muted">Archived patients cannot have new days created.</p>}
        {!archived && canCreate && <button type="button" className="primary" disabled={write.busy} onClick={() => void createDay()}>Create patient day</button>}
        {write.failure && <p className="error" role="alert">{write.failure}</p>}
      </div>}
      {visited.has('Schedule') && day && <PatientDay day={day} patientName={patient.name} archived={archived}
        loading={scheduleBusy} refresh={refresh} schedule={schedule} timing={scheduleReview.timing} review={reviewSettings} />}
    </PatientPanel>
    {editSection('Medications')}
    {editSection('Meetings')}
    <PatientPanel tab="Settings" active={active}>
      {active === 'Settings' && dayError}
      {visited.has('Settings') && <>
        {daySettings && <DaySettings section="Settings" archived={archived} {...daySettings}
          review={active === 'Settings' && review && review !== 'meetings' && review.kind === 'window' ? review : undefined} />}
        <div className="editor-surface">{patientSettings}</div>
      </>}
    </PatientPanel>
  </>;
}
