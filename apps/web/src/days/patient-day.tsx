import type { Immutable } from '@hookstate/core';
import type { DayPlan } from '@medspread/contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { AdministrationDialog } from './administration-dialog';
import { DoseChecklist, type DoseDialogSelection } from './dose-checklist';
import { PinDialog, timingConflictsHeadingId, type ReviewTarget, type TimingConflictReview } from './schedule-review';
import type { useScheduleUpdates } from './schedule-updates';
import { Timeline } from './timeline';

export function PatientDay({ day, patientName, archived, loading, refresh, schedule, timing, review }: {
  day: Immutable<DayPlan>; patientName: string; archived: boolean; loading: boolean;
  refresh: () => void; schedule: ReturnType<typeof useScheduleUpdates>;
  timing: TimingConflictReview | null; review: (target: ReviewTarget) => void;
}) {
  const [selection, setSelection] = useState<DoseDialogSelection | null>(null);
  const [highlight, setHighlight] = useState<{ result: TimingConflictReview['result']; doseIds: Set<string> }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const { hash, key } = useLocation();
  const hasTiming = Boolean(timing);
  useLayoutEffect(() => {
    if (hasTiming && hash === '#' + timingConflictsHeadingId) heading.current?.focus();
  }, [hash, key, hasTiming]);
  const close = () => setSelection(null);
  return <>
    <div className="daily-columns">
      <div className="timeline-column">
        <Timeline day={day} highlighted={highlight && highlight.result === timing?.result ? highlight.doseIds : undefined} />
        {timing && <section className="card timing-conflicts" aria-labelledby={timingConflictsHeadingId}>
          <h2 id={timingConflictsHeadingId} ref={heading} tabIndex={-1}>Timing conflicts</h2>
          <ul className="daily-list">
            {timing.rows.map(({ medicationId, name, doses, plannedDoseIds, target }) => <li className="timing-conflict-row" key={medicationId}>
              <span className="timeline-medication">{name}<span className="timeline-dose-number"> · {doses}</span></span>
              <div className="actions">
                {!archived && <button type="button" className="dose-utility" disabled={loading} onClick={() => review(target)}>Review timing</button>}
                {plannedDoseIds.length > 0 && <button type="button" className="dose-utility"
                  onClick={() => setHighlight({ result: timing.result, doseIds: new Set(plannedDoseIds) })}>Show on timeline</button>}
              </div>
            </li>)}
          </ul>
        </section>}
      </div>
      <DoseChecklist day={day} archived={archived} busy={loading} open={setSelection} />
    </div>
    {selection && (selection.mode === 'pin'
      ? <PinDialog day={day} selection={selection} refresh={refresh} update={schedule.editSaved} close={close} />
      : <AdministrationDialog patientName={patientName} selection={selection} archived={archived}
        close={close} refreshDay={refresh} updatingSchedule={schedule.busy} onSaved={schedule.administrationSaved} />)}
  </>;
}
