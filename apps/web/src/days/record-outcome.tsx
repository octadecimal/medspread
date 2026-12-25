import type { Patient } from '@medspread/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { patientUrl } from '../patients/patient-tabs';
import { LoadError } from '../catalog/resource';
import { AdministrationDialog } from './administration-dialog';
import { DayDialog } from './day-dialog';
import { useDay } from './day-store';
import { ScheduleProblems } from './schedule-problems';
import { useScheduleUpdates } from './schedule-updates';

export type OutcomeSelection = { patient: Patient; doseId: string; trigger: HTMLElement; attempt: number };

// Records one dose from a worklist and keeps its schedule update on the page after the dialog closes.
// Give it a new key for each selection.
export function RecordOutcome({ selected, date, refresh, setLocked, lockWhileOpen = true, returnFocusId, keepScroll = false, afterSave, refreshHint }: {
  selected: OutcomeSelection; date: string; refresh: () => void; setLocked: (locked: boolean) => void;
  lockWhileOpen?: boolean; returnFocusId?: string; keepScroll?: boolean; afterSave?: () => void; refreshHint: string;
}) {
  const { patient, doseId, trigger } = selected;
  const path = '/patients/' + encodeURIComponent(patient.id) + '/days/' + date;
  const owner = useDay(path, true);
  const day = owner.data.get({ noproxy: true });
  const schedule = useScheduleUpdates(day, path, owner.replace, owner.retry);
  const [open, setOpen] = useState(true);
  const previousBusy = useRef(false);
  // The ref is read as the dialog closes, before the state has rendered.
  const saved = useRef(false);
  const [recorded, setRecorded] = useState(false);
  const close = () => {
    setOpen(false);
    if (saved.current) afterSave?.();
  };
  const refreshDay = () => { owner.retry(); refresh(); };

  useEffect(() => {
    if (previousBusy.current && !schedule.busy) refresh();
    previousBusy.current = schedule.busy;
    setLocked((lockWhileOpen && open) || schedule.busy);
  }, [open, schedule.busy, lockWhileOpen, refresh, setLocked]);
  useEffect(() => () => setLocked(false), [setLocked]);

  const current = day && [...day.obligations, ...day.scheduledCarryovers.map((item) => item.obligation)]
    .find(({ id }) => id === doseId);
  const failure = owner.failure.get();
  // The same choice as the patient schedule: retry only what a second try could change.
  const retry = schedule.failure && !schedule.failure.fullDayRetry
    && (!schedule.failure.result || schedule.failure.result.status === 'search-limit');
  const recalculateAll = !retry && (!schedule.failure?.administrationScoped || schedule.failure.fullDayRetry);
  const updating = 'Updating the remaining schedule…';
  return <>
    <div role="status" aria-label="Schedule updates" className="schedule-toast">
      {keepScroll && schedule.busy ? <div>{updating}</div> : schedule.notice && <div>{schedule.notice.message}</div>}
    </div>
    {!keepScroll && schedule.busy && <p role="status">{updating}</p>}
    {!open && day && !schedule.busy && (day.scheduleStatus === 'needs-review' || schedule.failure) &&
      <section className="day-notice" aria-label="Schedule update">
        <p role="alert"><strong>{patient.name} · Schedule needs review.</strong></p>
        {recorded && <p>Dose record saved.</p>}
        {schedule.failure?.message && <p>{schedule.failure.message}</p>}
        {schedule.failure?.result && <ScheduleProblems day={day} result={schedule.failure.result} />}
        <div className="actions">
          {(retry || recalculateAll) && <button type="button" onClick={retry ? schedule.retry : schedule.recalculateRemaining}>
            {retry ? 'Retry schedule update' : 'Recalculate all remaining doses'}
          </button>}
          <Link className="nav-link" to={patientUrl(patient.id, 'Schedule', date)}>Open patient schedule</Link>
        </div>
      </section>}
    {open && (day && current
      ? <AdministrationDialog patientName={patient.name} selection={{ id: doseId, ownerDayId: day.id, mode: 'record', trigger }}
          archived={false} close={close} refreshDay={refreshDay} updatingSchedule={schedule.busy} returnFocusId={returnFocusId} keepScroll={keepScroll}
          onSaved={(outcome, replan) => {
            saved.current = true;
            setRecorded(true);
            return schedule.administrationSaved(outcome, replan);
          }} />
      : <DayDialog title="Record outcome" trigger={trigger} close={close} returnFocusId={returnFocusId} keepScroll={keepScroll}>
          {owner.loading.get() ? <p role="status">Loading patient schedule…</p>
            : failure ? <LoadError message={failure} retry={owner.retry} />
              : <p role="alert">This dose is no longer on the patient schedule. {refreshHint}</p>}
        </DayDialog>)}
  </>;
}
