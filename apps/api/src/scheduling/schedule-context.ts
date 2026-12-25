import type { DoseObligation, RegimenMedication, ScheduleDay, ScheduleInput } from '@medspread/contracts';
import { minute } from './schedule-time';

export interface OwnedDose {
  day: ScheduleDay;
  dose: DoseObligation;
}

export interface Anchor extends OwnedDose {
  time: number;
  actual: boolean;
}

export function outstanding(dose: DoseObligation) {
  return dose.status === 'pending' || dose.status === 'delayed';
}

export function compareId(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareDose(a: OwnedDose, b: OwnedDose) {
  return compareId(a.dose.medication.medicationId, b.dose.medication.medicationId)
    || a.dose.ordinal - b.dose.ordinal || compareId(a.dose.id, b.dose.id);
}

export function selectedDoses({ day, medicationIds }: ScheduleInput) {
  const selected = medicationIds && new Set(medicationIds);
  return day.obligations.filter((dose) => outstanding(dose) && (!selected || selected.has(dose.medication.medicationId)))
    .map((dose) => ({ day, dose })).sort(compareDose);
}

export function effectiveCarryover(owner: RegimenMedication, receiving: RegimenMedication): RegimenMedication {
  const minimum = Math.max(owner.rules.minIntervalMinutes ?? -1, receiving.rules.minIntervalMinutes ?? -1);
  const maximum = Math.min(owner.rules.maxIntervalMinutes ?? Infinity, receiving.rules.maxIntervalMinutes ?? Infinity);
  return {
    ...owner,
    rules: {
      ...owner.rules, minIntervalMinutes: minimum < 0 ? null : minimum, maxIntervalMinutes: Number.isFinite(maximum) ? maximum : null,
      separations: [owner, receiving].flatMap(({ rules }) => rules.separations)
        .sort((a, b) => b.minimumMinutes - a.minimumMinutes),
    },
  };
}

type Separated = Pick<RegimenMedication, 'medicationId' | 'rules'>;

export function pairMinimum(a: Separated, b: Separated) {
  const fromA = a.rules.separations.find((rule) => rule.medicationId === b.medicationId)?.minimumMinutes ?? 0;
  const fromB = b.rules.separations.find((rule) => rule.medicationId === a.medicationId)?.minimumMinutes ?? 0;
  return Math.max(fromA, fromB);
}

export function minimumViolation(first: Anchor, second: Anchor) {
  const a = first.dose.medication;
  const b = second.dose.medication;
  const distance = Math.abs(first.time - second.time);
  if (a.medicationId !== b.medicationId) {
    return distance < pairMinimum(a, b) * minute ? 'pair-separation' : undefined;
  }
  return distance < Math.max(a.rules.minIntervalMinutes ?? 0, b.rules.minIntervalMinutes ?? 0) * minute
    ? 'minimum-interval' : undefined;
}

export function maximumViolation(first: Anchor, second: Anchor) {
  const a = first.dose.medication;
  const b = second.dose.medication;
  return second.time - first.time > Math.min(
    a.rules.maxIntervalMinutes ?? Infinity, b.rules.maxIntervalMinutes ?? Infinity,
  ) * minute;
}

export function byTime(a: Anchor, b: Anchor) {
  return a.time - b.time || compareDose(a, b);
}
