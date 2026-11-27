import type {
  AdministrationDiscrepancy, AdministrationDiscrepancyRule, DoseObligation, ScheduleDay,
} from '@medspread/contracts';
import {
  type Anchor, byTime, effectiveCarryover, maximumViolation, minimumViolation, type OwnedDose, outstanding,
} from '../scheduling/schedule-context';
import { actualWithin, buildCalendar, dayBounds, localTimeAt } from '../scheduling/schedule-time';

const messages: Record<AdministrationDiscrepancyRule, string> = {
  'planned-time': 'The occurrence differs from the reviewed planned time.',
  'clinic-window': 'The occurrence is outside the receiving day medication window.',
  'medication-window': 'The occurrence is outside the assigned medication windows.',
  'fixed-time': 'The occurrence does not cover the required fixed time for this dose.',
  'pinned-time': 'The occurrence differs from the exact pinned time.',
  meeting: 'The occurrence falls during a scheduled meeting.',
  'minimum-interval': 'The elapsed time between same-medication doses is below the minimum.',
  'maximum-interval': 'The elapsed time between successive same-medication doses exceeds the maximum.',
  'pair-separation': 'The occurrence is closer to another medication than the stricter pair separation allows.',
  'daily-maximum': 'Effective given events exceed the maximum on the receiving date.',
  'regimen-start': 'The occurrence is before the explicit regimen start.',
  'carryover-medication': 'The medication is not assigned on the receiving date.',
};

export function discrepancy(ruleId: AdministrationDiscrepancyRule): AdministrationDiscrepancy {
  return { ruleId, message: messages[ruleId] };
}

export function ledgerAnchors(
  day: ScheduleDay, given: { dose: DoseObligation; occurredAt: string; ownerDayId: string }[], exceptId: string,
): Anchor[] {
  const [start, end] = dayBounds(day);
  const planned = day.obligations.flatMap((dose) => {
    if (dose.id === exceptId || !outstanding(dose) || dose.currentPlannedAt === null) return [];
    const time = Date.parse(dose.currentPlannedAt);
    return time >= start && time < end ? [{ day, dose, time, actual: false }] : [];
  });
  const actual = given.flatMap(({ dose, occurredAt, ownerDayId }) => {
    if (dose.id === exceptId) return [];
    const assigned = ownerDayId === day.id ? undefined
      : day.medications.find(({ medicationId }) => medicationId === dose.medication.medicationId);
    return [{ day, dose: assigned ? { ...dose, medication: effectiveCarryover(dose.medication, assigned) } : dose,
      time: Date.parse(occurredAt), actual: true }];
  });
  return [...planned, ...actual].sort(byTime);
}

function fixedDeviation({ day, dose }: OwnedDose, time: number, anchors: Anchor[]) {
  const medId = dose.medication.medicationId;
  const fixedTimes = day.medications.find(({ medicationId }) => medicationId === medId)?.rules.fixedTimes
    ?? dose.medication.rules.fixedTimes;
  if (fixedTimes.length === 0) return false;
  const fixed = new Set(fixedTimes);
  const [start, end] = dayBounds(day);
  const inDay = (at: number) => at >= start && at < end;
  const reservedSlot = ({ currentPlannedAt, pinnedAt, originalScheduledAt }: OwnedDose['dose']) => {
    for (const value of [currentPlannedAt, pinnedAt, originalScheduledAt]) {
      if (value === null) continue;
      const at = Date.parse(value);
      const label = localTimeAt(at, day.timezone);
      if (inDay(at) && fixed.has(label) && actualWithin(at, day.timezone, { start: label, end: label })) return at;
    }
    return undefined;
  };
  const reserved = reservedSlot(dose);
  if (reserved !== undefined) return time !== reserved;
  const otherDoses = day.obligations.filter((other) =>
    other.id !== dose.id && other.medication.medicationId === medId && other.status !== 'cancelled');
  const uncovered = new Set(fixed);
  const actuals = new Map(anchors.filter(({ actual }) => actual).map((anchor) => [anchor.dose.id, anchor.time]));
  const cover = (at: number | undefined) => {
    if (at === undefined || !inDay(at)) return false;
    const label = localTimeAt(at, day.timezone);
    return actualWithin(at, day.timezone, { start: label, end: label }) && uncovered.delete(label);
  };
  let available = 0;
  for (const other of otherDoses) {
    if (outstanding(other)) {
      if (other.pinnedAt === null) available += 1;
      else cover(Date.parse(other.pinnedAt));
    } else if (!cover(reservedSlot(other))) {
      cover(actuals.get(other.id));
    }
  }
  cover(time);
  return uncovered.size > available;
}

function sameMedicationNeighbors(anchor: Anchor, anchors: Anchor[]) {
  const same = anchors.filter(({ dose }) => dose.medication.medicationId === anchor.dose.medication.medicationId);
  const next = same.findIndex((other) => byTime(other, anchor) > 0);
  return next < 0 ? { previous: same.at(-1), next: undefined } : { previous: same[next - 1], next: same[next] };
}

export function givenDiscrepancies(
  entry: OwnedDose, time: number, receiving: ScheduleDay, anchors: Anchor[],
) {
  const { day, dose } = entry;
  const { medicationId, rules } = dose.medication;
  const assigned = receiving.medications.find((med) => med.medicationId === medicationId);
  const timeDiffers = (at: string | null) => at !== null && Date.parse(at) !== time;
  const outside = (medicationRules: typeof rules, timezone: string) => medicationRules.allowedWindows.length > 0
    && !medicationRules.allowedWindows.some((window) => actualWithin(time, timezone, window));
  const rulesBroken = new Set<AdministrationDiscrepancyRule>();
  if (timeDiffers(dose.currentPlannedAt)) rulesBroken.add('planned-time');
  if (timeDiffers(dose.pinnedAt)) rulesBroken.add('pinned-time');
  if (fixedDeviation(entry, time, anchors)) rulesBroken.add('fixed-time');
  if (!actualWithin(time, receiving.timezone, receiving.medicationWindow)) rulesBroken.add('clinic-window');
  if (outside(rules, receiving.timezone) || (assigned && outside(assigned.rules, receiving.timezone))) {
    rulesBroken.add('medication-window');
  }
  if (receiving.date !== day.date && !assigned) rulesBroken.add('carryover-medication');
  const calendar = buildCalendar({ day: receiving });
  if (calendar.isBlocked(time)) rulesBroken.add('meeting');

  const medication = assigned ? effectiveCarryover(dose.medication, assigned) : dose.medication;
  const anchor: Anchor = { ...entry, time, actual: true, dose: { ...dose, medication } };
  for (const other of anchors) {
    const violation = minimumViolation(anchor, other);
    if (violation === 'minimum-interval' || violation === 'pair-separation') rulesBroken.add(violation);
  }
  const { previous, next } = sameMedicationNeighbors(anchor, anchors);
  if ((previous && maximumViolation(previous, anchor)) || (next && maximumViolation(anchor, next))) {
    rulesBroken.add('maximum-interval');
  }
  const alreadyGiven = anchors.filter((other) => other.actual && other.dose.medication.medicationId === medicationId);
  const dailyMaximum = assigned?.rules.dailyMaximum
    ?? Math.min(rules.dailyMaximum, ...alreadyGiven.map((other) => other.dose.medication.rules.dailyMaximum));
  if (alreadyGiven.length + 1 > dailyMaximum) rulesBroken.add('daily-maximum');
  return [...rulesBroken].sort().map(discrepancy);
}
