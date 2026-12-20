import type { Immutable } from '@hookstate/core';
import type { AdministrationStatus, DayPlan, DoseStatus } from '@medspread/contracts';
import { memo, useEffect } from 'react';
import { useLocation } from 'react-router';
import { clinicTimestamp, plannedTime } from './clinic-time';
import type { DialogTrigger } from './day-dialog';

export const statusLabels: Record<DoseStatus, string> = {
  pending: 'Pending', delayed: 'Delayed', given: 'Given', missed: 'Missed', refused: 'Refused', cancelled: 'Cancelled',
};

export function GivenAt({ instant, label }: { instant: string; label: string }) {
  return <>Given at <time dateTime={instant}>{label}</time></>;
}

export function DoseStatusTag({ day, dose }: {
  day: Immutable<DayPlan>; dose: Pick<DayPlan['obligations'][number], 'id' | 'status'>;
}) {
  const givenAt = dose.status === 'given' ? day.givenAtByObligation?.[dose.id] : undefined;
  return <span className="status-tag" data-status={dose.status}>
    {givenAt ? <GivenAt instant={givenAt} label={plannedTime(givenAt, day.date, day.timezone)} /> : statusLabels[dose.status]}
  </span>;
}

export const recordStatuses = ['given', 'delayed', 'missed', 'refused'] as const satisfies readonly AdministrationStatus[];

export type DoseDialogSelection = DialogTrigger & {
  id: string; ownerDayId: string; mode: 'history' | 'correct' | 'record' | 'pin'; status?: typeof recordStatuses[number];
};

export const doseHeadingId = (id: string) => 'dose-' + id;

function DoseLinkFocus() {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!hash.startsWith('#dose-')) return;
    let id: string;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch {
      return;
    }
    (document.getElementById(id) ?? document.getElementById('dose-checklist-heading'))?.focus();
  }, [hash, key]);
  return null;
}

export const DoseChecklist = memo(function DoseChecklist({ day, archived, busy, open }: {
  day: Immutable<DayPlan>; archived: boolean; busy: boolean; open: (selection: DoseDialogSelection) => void;
}) {
  const doses = day.obligations.map((dose) => ({
    dose, time: dose.currentPlannedAt ? Date.parse(dose.currentPlannedAt) : Number.MAX_SAFE_INTEGER,
  })).sort((a, b) => a.time - b.time || a.dose.ordinal - b.dose.ordinal || a.dose.id.localeCompare(b.dose.id));
  return <section className="card dose-checklist" aria-labelledby="dose-checklist-heading">
    <DoseLinkFocus />
    <h2 id="dose-checklist-heading" tabIndex={-1}>Dose checklist</h2>
    {!day.obligations.length && <p className="muted">No doses planned for this day.</p>}
    <ul className="daily-list">
      {doses.map(({ dose }) => {
        const outstanding = dose.status === 'pending' || dose.status === 'delayed';
        const { rules } = dose.medication;
        const details = [rules.strengthForm, rules.doseInstructions].filter(Boolean).join(' · ');
        const openDose = (trigger: HTMLElement, mode: DoseDialogSelection['mode'], status?: DoseDialogSelection['status']) =>
          open({ trigger, mode, id: dose.id, ownerDayId: day.id, ...(status && { status }) });
        const headingId = doseHeadingId(dose.id);
        const timeAction = dose.pinnedAt ? 'Edit dose time' : 'Set dose time';
        return <li key={dose.id} aria-labelledby={headingId}>
          <div className="dose-heading">
            <h3 id={headingId} tabIndex={-1}>{rules.name} <span className="muted">· Dose {dose.ordinal}</span></h3>
            <DoseStatusTag day={day} dose={dose} />
          </div>
          {details && <p>{details}</p>}
          <p className="muted">{dose.currentPlannedAt ? 'Planned ' + plannedTime(dose.currentPlannedAt, day.date, day.timezone) : 'Unscheduled'}</p>
          {dose.pinnedAt && <p className="muted">Time set for {clinicTimestamp(dose.pinnedAt, day.timezone)}</p>}
          {dose.cancellationReason && <p className="muted">{dose.cancellationReason}</p>}
          <div className="actions dose-actions">
            {!archived && outstanding && recordStatuses.filter((status) => status !== 'delayed').map((status) =>
              <button type="button" key={status} className={status === 'given' ? 'primary' : undefined} disabled={busy} onClick={(event) =>
                openDose(event.currentTarget, 'record', status)}>{statusLabels[status]}</button>)}
            <button type="button" className="dose-utility dose-icon dose-record" aria-label="View record" title="View record"
              onClick={(event) => openDose(event.currentTarget, 'history')}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5m0-8h.01" />
              </svg>
            </button>
            {!archived && dose.status !== 'pending' && dose.status !== 'cancelled' &&
              <button type="button" className="dose-utility dose-icon" disabled={busy}
                aria-label="Correct" title="Correct" onClick={(event) => openDose(event.currentTarget, 'correct')}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m16 4 4 4M4 20l1-5L16 4a2.8 2.8 0 0 1 4 4L9 19l-5 1Z" />
                </svg>
              </button>}
            {!archived && outstanding &&
              <button type="button" className="dose-utility dose-icon" disabled={busy}
                aria-label={timeAction} title={timeAction}
                onClick={(event) => openDose(event.currentTarget, 'pin')}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </button>}
          </div>
        </li>;
      })}
    </ul>
  </section>;
});
