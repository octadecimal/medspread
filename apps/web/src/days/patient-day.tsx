import type { Immutable } from '@hookstate/core';
import type { DayPlan } from '@medspread/contracts';
import { useState } from 'react';
import { AdministrationDialog } from './administration-dialog';
import { DoseChecklist, type DoseDialogSelection } from './dose-checklist';
import { PinDialog, ScheduleReview } from './schedule-review';
import { Timeline } from './timeline';

export function PatientDay({ day, archived, loading, refresh, update }: {
  day: Immutable<DayPlan>; archived: boolean; loading: boolean;
  refresh: () => void; update: (day: DayPlan) => void;
}) {
  const [selection, setSelection] = useState<DoseDialogSelection | null>(null);
  const close = () => setSelection(null);
  return <>
    <ScheduleReview day={day} archived={archived} busy={loading} refresh={refresh} update={update} />
    <div className="daily-columns">
      <Timeline day={day} />
      <DoseChecklist day={day} archived={archived} busy={loading} open={setSelection} />
    </div>
    {selection && (selection.mode === 'pin'
      ? <PinDialog day={day} selection={selection} refresh={refresh} update={update} close={close} />
      : <AdministrationDialog day={day} selection={selection} archived={archived} close={close} refreshDay={refresh} />)}
  </>;
}
