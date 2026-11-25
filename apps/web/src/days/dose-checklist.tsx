import type { Immutable } from '@hookstate/core';
import type { AdministrationStatus, DayPlan, DoseStatus } from '@medspread/contracts';
import { clinicTimestamp, plannedTime } from './clinic-time';
import type { DialogTrigger } from './day-dialog';

export const statusLabels: Record<DoseStatus, string> = {
  pending: 'Pending', delayed: 'Delayed', given: 'Given', missed: 'Missed', refused: 'Refused', cancelled: 'Cancelled',
};

export const recordStatuses = ['given', 'delayed', 'missed', 'refused'] as const satisfies readonly AdministrationStatus[];

export type DoseDialogSelection = DialogTrigger & {
  id: string; ownerDayId: string; mode: 'history' | 'correct' | 'record' | 'pin'; status?: typeof recordStatuses[number];
};

export function DoseChecklist({ day, archived, busy, open }: {
  day: Immutable<DayPlan>; archived: boolean; busy: boolean; open: (selection: DoseDialogSelection) => void;
}) {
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
        return <li key={dose.id} aria-labelledby={'dose-' + dose.id}>
          <div className="dose-heading">
            <h3 id={'dose-' + dose.id}>{rules.name} <span className="muted">· Dose {dose.ordinal}</span></h3>
            <span className="status-tag" data-status={dose.status}>{statusLabels[dose.status]}</span>
          </div>
          {details && <p>{details}</p>}
          <p className="muted">{dose.currentPlannedAt ? 'Planned ' + plannedTime(dose.currentPlannedAt, day.date, day.timezone) : 'Unscheduled'}</p>
          {dose.pinnedAt && <p className="muted">Pinned {clinicTimestamp(dose.pinnedAt, day.timezone)}</p>}
          {dose.cancellationReason && <p className="muted">{dose.cancellationReason}</p>}
          <div className="actions dose-actions">
            {!archived && outstanding && recordStatuses.filter((status) => status !== dose.status).map((status) =>
              <button type="button" key={status} disabled={busy} onClick={(event) =>
                openDose(event.currentTarget, 'record', status)}>{statusLabels[status]}</button>)}
            <button type="button" onClick={(event) => openDose(event.currentTarget, 'history')}>View record</button>
            {!archived && dose.status !== 'pending' && dose.status !== 'cancelled' &&
              <button type="button" disabled={busy} onClick={(event) => openDose(event.currentTarget, 'correct')}>Correct</button>}
            {!archived && outstanding &&
              <button type="button" disabled={busy} onClick={(event) => openDose(event.currentTarget, 'pin')}>{dose.pinnedAt ? 'Edit pin' : 'Pin slot'}</button>}
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
