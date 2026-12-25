import type { Immutable } from '@hookstate/core';
import type {
  AdministrationHistory, AdministrationResult, AdministrationStatus, DayPlan,
} from '@medspread/contracts';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import { errorMessage, LoadError, useResource } from '../catalog/resource';
import { ClinicTimeField, clinicTimestamp, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { clinicDate, useRecordWrite } from './day-store';
import { recordStatuses, statusLabels, type DoseDialogSelection } from './dose-checklist';

type History = Immutable<AdministrationHistory>;
type Mode = Exclude<DoseDialogSelection['mode'], 'pin'>;

function HistoryEntries({ history }: { history: History }) {
  const { ownerDay, obligation, events, latestEventId, effectiveEventId } = history;
  const at = (instant: string, exact = false) => clinicTimestamp(instant, ownerDay.timezone, exact);
  return <>
    {obligation.originalScheduledAt && <p>Original slot {at(obligation.originalScheduledAt)}</p>}
    {obligation.currentPlannedAt && <p>Current slot {at(obligation.currentPlannedAt)}</p>}
    {obligation.cancellationReason && <p>{obligation.cancellationReason}</p>}
    <h3>Administration history</h3>
    {events.length === 0 && <p className="muted">No outcomes recorded.</p>}
    <ol className="daily-list history-list">
      {events.map((event) => <li key={event.id}>
        <strong>{statusLabels[event.status]}</strong> · {event.kind === 'correction' ? 'Correction' : 'Recorded outcome'}
        {' · '}{event.id === effectiveEventId ? 'Effective' : event.id === latestEventId ? 'Latest entry' : 'Superseded'}
        {event.occurredAt && <p>Actual {at(event.occurredAt, true)}</p>}
        {event.plannedAt && <p>Planned when recorded {at(event.plannedAt)}</p>}
        <p>Recorded {at(event.recordedAt, true)}{event.staffDisplayName && ' · ' + event.staffDisplayName}</p>
        {event.reason && <p className="record-note">{event.reason}</p>}
        {event.discrepancies.map(({ ruleId, message }) => <p className="record-note" key={ruleId}>{message}</p>)}
      </li>)}
    </ol>
  </>;
}

function canRecord(history: History) {
  const status = history.obligation.status;
  return status === 'pending' || status === 'delayed' || (status === 'cancelled' && !history.latestEventId);
}

function OutcomeForm({ history, mode, initialStatus, path, refresh, refreshing, setWorking, markSaved, finish }: {
  history: History; mode: 'record' | 'correct'; initialStatus: AdministrationStatus | undefined; path: string;
  refresh: () => void; refreshing: boolean; setWorking: (value: boolean) => void;
  markSaved: (outcome: AdministrationResult, replan: boolean) => void; finish: () => void;
}) {
  const correcting = mode === 'correct';
  const { ownerDay } = history;
  const latest = history.events.find((event) => event.id === history.latestEventId);
  const [initial] = useState(() => {
    const actual = correcting ? latest?.occurredAt : null;
    const legacyCrossDate = actual && latest?.receivingDate && latest.receivingDate !== ownerDay.date;
    return {
      status: initialStatus ?? (correcting ? latest?.status : undefined) ?? 'given',
      actual,
      date: legacyCrossDate ? undefined : ownerDay.date,
    };
  });
  const [status, setStatus] = useState(initial.status);
  // On an earlier clinic day the current time of day would be a wrong time, so staff enter it.
  const startGivenAt = () => ({
    at: initial.actual ?? (ownerDay.date < clinicDate(ownerDay.timezone, new Date()) ? null : new Date().toISOString()),
  });
  const [givenAt, setGivenAt] = useState(() => initial.actual || initial.status === 'given' ? startGivenAt() : null);
  const [preparing, setPreparing] = useState(false);
  const [failure, setFailure] = useState('');
  const [stale, setStale] = useState(false);
  const [crossDateSaved, setCrossDateSaved] = useState(false);
  const write = useRecordWrite(() => {
    setStale(true);
    refresh();
  });
  const cancelled = history.obligation.status === 'cancelled';
  const choices = (correcting && !cancelled ? [...recordStatuses, 'pending'] as const : recordStatuses)
    .filter((choice) => correcting || choice !== history.obligation.status)
    .filter((choice) => !cancelled || choice !== 'delayed');
  const invalidTransition = !choices.includes(status) || (correcting ? !latest : !canRecord(history));
  const busy = preparing || write.busy || refreshing;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || invalidTransition || crossDateSaved) return;
    const data = new FormData(event.currentTarget);
    const occurredAt = status === 'given' ? String(data.get('clinicTimestamp') ?? '') : null;
    if (occurredAt === '') {
      setFailure('Enter a valid clinic time and select an offset if needed.');
      return;
    }
    setFailure('');
    const actualDate = !initial.date && occurredAt ? occurredAt.slice(0, 10) : null;
    const receivingDate = actualDate !== ownerDay.date ? actualDate : null;
    setPreparing(true);
    setWorking(true);
    try {
      const expectedReceivingDays = [...history.receivingDays];
      if (receivingDate && !expectedReceivingDays.some(({ date }) => date === receivingDate)) {
        const receiver = await apiRequest<DayPlan>('/patients/' + ownerDay.patientId + '/days/' + receivingDate)
          .catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 404) return null;
            throw error;
          });
        expectedReceivingDays.push({ date: receivingDate, version: receiver?.version ?? null });
      }
      const saved = await write.submit<AdministrationResult>(correcting ? '/events/' + latest!.id + '/corrections' : path, 'POST', {
        status, occurredAt, expectedVersion: ownerDay.version, expectedReceivingDays,
        reason: String(data.get('reason')).trim() || null,
        acknowledgeCancellation: data.has('acknowledgeCancellation'),
        ...(data.has('confirmPinnedCancellation') && { confirmPinnedCancellation: true }),
      });
      if (!saved) return;
      const crossDate = status === 'given' && saved.event.receivingDate !== ownerDay.date;
      const timingChanged = latest?.status !== 'given' || !latest.occurredAt
        || Date.parse(latest.occurredAt) !== Date.parse(occurredAt ?? '');
      const generated = saved.scheduleStatusBeforeRecord === 'approved' || saved.scheduleStatusBeforeRecord === 'needs-review';
      markSaved(saved, status === 'given' && !crossDate && generated && timingChanged);
      if (crossDate) setCrossDateSaved(true);
      else finish();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPreparing(false);
      setWorking(false);
    }
  }

  if (crossDateSaved) {
    return <p role="status">Dose saved. Automatic replanning applies only to doses given on their scheduled clinic day.</p>;
  }

  return <form onSubmit={(event) => void save(event)} className="dialog-form">
    <fieldset disabled={busy}>
      {correcting && latest && <p>Correct latest entry · {statusLabels[latest.status]} · {clinicTimestamp(latest.recordedAt, ownerDay.timezone, true)}</p>}
      <label>Outcome<select value={status} onChange={(event) => {
        const next = event.target.value as AdministrationStatus;
        if (next === 'given' && !givenAt) setGivenAt(startGivenAt());
        setStatus(next);
      }}>
        {!choices.includes(status) && <option value={status} disabled>{statusLabels[status]}</option>}
        {choices.map((option) => <option key={option} value={option}>{statusLabels[option]}</option>)}
      </select></label>
      {givenAt && <fieldset hidden={status !== 'given'} disabled={status !== 'given'}>
        <ClinicTimeField label="Given at" timezone={ownerDay.timezone} date={initial.date} initial={givenAt.at} step={0.001} />
      </fieldset>}
      <label>Notes (optional)
        <textarea name="reason" maxLength={2000} rows={2} />
      </label>
      {cancelled && <label className="inline-check">
        <input type="checkbox" name="acknowledgeCancellation" required /> Acknowledge that this dose was cancelled
      </label>}
      {write.pinned && <label className="inline-check">
        <input type="checkbox" name="confirmPinnedCancellation" required /> Confirm cancellation of another pinned dose
      </label>}
      {stale && <p className="error" role="alert">This dose record changed. Your draft is still here. Check the latest entry before saving again.</p>}
      {invalidTransition && <p className="error" role="alert">This outcome is unavailable for the current record. Review the history and choose an available action.</p>}
      {failure && <p className="error" role="alert">{failure}</p>}
      {write.failure && (write.error?.status !== 409 || write.pinned) && <p className="error" role="alert">{write.failure}</p>}
      {!!write.error?.discrepancies.length && <ul className="issue-list" aria-label="Administration discrepancies">
        {write.error.discrepancies.map(({ message, ruleId }) => <li key={ruleId}>{message}</li>)}
      </ul>}
      <footer>
        <button type="submit" className="primary" disabled={invalidTransition}>
          {correcting ? 'Save correction' : 'Save outcome'}
        </button>
      </footer>
    </fieldset>
  </form>;
}

export function AdministrationDialog({ patientName, selection, archived, close, refreshDay, updatingSchedule, onSaved, returnFocusId, keepScroll }: {
  patientName: string;
  selection: DoseDialogSelection; archived: boolean;
  close: () => void; refreshDay: () => void;
  updatingSchedule: boolean;
  onSaved: (outcome: AdministrationResult, replan: boolean) => boolean;
  returnFocusId?: string | undefined;
  keepScroll?: boolean;
}) {
  const path = '/doses/' + selection.id + '/events';
  const resource = useResource<AdministrationHistory | null>(path, null);
  const history = resource.data.get({ noproxy: true });
  const [mode, setMode] = useState<Mode>(selection.mode === 'pin' ? 'history' : selection.mode);
  const [working, setWorking] = useState(false);
  const [savedOutcome, setSavedOutcome] = useState<AdministrationResult | null>(null);
  const saved = useRef(false);
  const replanning = useRef(false);
  const restoreTrigger = useCallback(() => !saved.current, []);
  function finish() {
    if (saved.current && !replanning.current) refreshDay();
    close();
  }
  const title = mode === 'history' ? 'Dose record' : mode === 'correct' ? 'Correct outcome' : 'Record outcome';
  const obligation = savedOutcome?.obligation ?? history?.obligation;
  const rules = obligation?.medication.rules;
  const failure = resource.failure.get();
  const loading = resource.loading.get();
  return <DayDialog title={title} trigger={selection.trigger} close={finish} busy={working} restoreTrigger={restoreTrigger}
    returnFocusId={returnFocusId} keepScroll={keepScroll}>
    {loading && <p role="status">Loading dose record…</p>}
    {failure && <LoadError message={failure} retry={resource.retry} />}
    {history && obligation && rules && <div className="administration">
      <div className="record-summary">
        <div>
          <strong>{patientName}</strong>
          <p>{[rules.name, rules.strengthForm, 'Dose ' + obligation.ordinal, statusLabels[obligation.status]].filter(Boolean).join(' · ')}</p>
          <p>{history.ownerDay.date} · {history.ownerDay.timezone}</p>
        </div>
        <p className="record-time">{obligation.currentPlannedAt
          ? 'Planned ' + plannedTime(obligation.currentPlannedAt, history.ownerDay.date, history.ownerDay.timezone)
          : 'Unscheduled'}</p>
        {savedOutcome?.event.occurredAt && <p>Actual {clinicTimestamp(savedOutcome.event.occurredAt, history.ownerDay.timezone, true)}</p>}
      </div>
      {!savedOutcome && (mode === 'history' ? <HistoryEntries history={history} /> : <details className="disclosure">
        <summary>Administration history</summary>
        <HistoryEntries history={history} />
      </details>)}
      {mode === 'history' && !archived && !failure && !loading && <footer className="actions">
        {history.latestEventId && <button type="button" className={canRecord(history) ? undefined : 'primary'} disabled={updatingSchedule} onClick={() => setMode('correct')}>Correct latest outcome</button>}
        {canRecord(history) && <button type="button" className="primary" disabled={updatingSchedule} onClick={() => setMode('record')}>Record outcome</button>}
      </footer>}
      {!archived && mode !== 'history' && <OutcomeForm history={history} mode={mode} initialStatus={selection.status} path={path}
        refresh={() => { resource.retry(); refreshDay(); }} refreshing={loading || Boolean(failure) || updatingSchedule} setWorking={setWorking}
        markSaved={(outcome, replan) => {
          saved.current = true;
          setSavedOutcome(outcome);
          replanning.current = onSaved(outcome, replan);
        }} finish={finish} />}
    </div>}
  </DayDialog>;
}
