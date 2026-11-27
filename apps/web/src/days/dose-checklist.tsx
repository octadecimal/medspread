import type { Immutable } from '@hookstate/core';
import type { AdministrationStatus, DayPlan, DoseStatus } from '@medspread/contracts';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { clinicTimestamp, plannedTime } from './clinic-time';
import type { DialogTrigger } from './day-dialog';

export const statusLabels: Record<DoseStatus, string> = {
  pending: 'Pending', delayed: 'Delayed', given: 'Given', missed: 'Missed', refused: 'Refused', cancelled: 'Cancelled',
};

export const recordStatuses = ['given', 'delayed', 'missed', 'refused'] as const satisfies readonly AdministrationStatus[];

export type DoseDialogSelection = DialogTrigger & {
  id: string; ownerDayId: string; mode: 'history' | 'correct' | 'record' | 'pin'; status?: typeof recordStatuses[number];
};

export const doseHeadingId = (id: string) => 'dose-' + id;

export function DoseChecklist({ day, archived, busy, open }: {
  day: Immutable<DayPlan>; archived: boolean; busy: boolean; open: (selection: DoseDialogSelection) => void;
}) {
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

  const doses = day.obligations.map((dose) => ({
    dose, time: dose.currentPlannedAt ? Date.parse(dose.currentPlannedAt) : Number.MAX_SAFE_INTEGER,
  })).sort((a, b) => a.time - b.time || a.dose.ordinal - b.dose.ordinal || a.dose.id.localeCompare(b.dose.id));
  return <section className="card dose-checklist" aria-labelledby="dose-checklist-heading">
    <h2 id="dose-checklist-heading" tabIndex={-1}>Dose checklist</h2>
    {!day.obligations.length && <p className="muted">No doses planned for this day.</p>}
    <ul className="daily-list">
      {doses.map(({ dose }) => {
        const outstanding = dose.status === 'pending' || dose.status === 'delayed';
        const { rules } = dose.medication;
        const details = [rules.strengthForm, rules.doseInstructions].filter(Boolean).join(' · ');
        const openDose = (trigger: HTMLElement, mode: DoseDialogSelection['mode'], status?: DoseDialogSelection['status']) =>
          open({ trigger, mode, id: dose.id, ownerDayId: day.id, status });
        const headingId = doseHeadingId(dose.id);
        return <li key={dose.id} aria-labelledby={headingId}>
          <div className="dose-heading">
            <h3 id={headingId} tabIndex={-1}>{rules.name} <span className="muted">· Dose {dose.ordinal}</span></h3>
            <span className="status-tag" data-status={dose.status}>{statusLabels[dose.status]}</span>
          </div>
          {details && <p>{details}</p>}
          <p className="muted">{dose.currentPlannedAt ? 'Planned ' + plannedTime(dose.currentPlannedAt, day.date, day.timezone) : 'Unscheduled'}</p>
          {dose.pinnedAt && <p className="muted">Pinned {clinicTimestamp(dose.pinnedAt, day.timezone)}</p>}
          {dose.cancellationReason && <p className="muted">{dose.cancellationReason}</p>}
          <div className="actions dose-actions">
            {!archived && outstanding && recordStatuses.filter((status) => status !== dose.status).map((status) =>
              <button type="button" key={status} className={status === 'given' ? 'primary' : undefined} disabled={busy} onClick={(event) =>
                openDose(event.currentTarget, 'record', status)}>{statusLabels[status]}</button>)}
            <button type="button" className="dose-utility dose-record" onClick={(event) => openDose(event.currentTarget, 'history')}>View record</button>
            {!archived && dose.status !== 'pending' && dose.status !== 'cancelled' &&
              <button type="button" className="dose-utility" disabled={busy} onClick={(event) => openDose(event.currentTarget, 'correct')}>Correct</button>}
            {!archived && outstanding &&
              <button type="button" className="dose-utility dose-pin" disabled={busy}
                aria-label={dose.pinnedAt ? 'Edit pin' : 'Pin slot'} title={dose.pinnedAt ? 'Edit pin' : 'Pin slot'}
                onClick={(event) => openDose(event.currentTarget, 'pin')}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m16 3 5 5-4 1-3 5 1 3-2 2-8-8 2-2 3 1 5-3 1-4Z" />
                  <path d="m9 15-6 6" />
                </svg>
              </button>}
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
