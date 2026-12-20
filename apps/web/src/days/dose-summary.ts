import type { Immutable } from '@hookstate/core';
import type { DaySummary, DoseStatus } from '@medspread/contracts';

export function summarizeDoses<Obligation extends { id: string; status: DoseStatus }>(
  day: Immutable<Pick<DaySummary, 'receivedAdministrations' | 'scheduleStatus' | 'needsRefresh'>> & {
    obligations: readonly Obligation[];
    scheduledCarryovers: readonly { obligation: Obligation }[];
  },
) {
  const doses = new Map<string, { status: DoseStatus; obligation?: Obligation }>();
  for (const { obligation } of day.scheduledCarryovers) {
    doses.set(obligation.id, { status: obligation.status, obligation });
  }
  for (const obligation of day.obligations) {
    doses.set(obligation.id, { status: obligation.status, obligation });
  }
  for (const { obligationId } of day.receivedAdministrations) {
    if (doses.get(obligationId)?.status !== 'cancelled') doses.set(obligationId, { ...doses.get(obligationId), status: 'given' });
  }
  const relevant = [...doses.values()].filter(({ status }) => status !== 'cancelled');
  const count = (status: DoseStatus) => relevant.filter((dose) => dose.status === status).length;
  const attention = (['delayed', 'missed', 'refused'] as const).flatMap((status) => {
    const number = count(status);
    return number ? [number + ' ' + status] : [];
  });
  if (day.scheduleStatus === 'needs-review') attention.push('Schedule needs updating');
  else if (day.needsRefresh) attention.push('Review inherited settings');
  else if (day.scheduleStatus === 'draft' && (count('pending') || count('delayed'))) attention.push('Schedule not generated');
  return { doses: relevant, given: count('given'), attention };
}
