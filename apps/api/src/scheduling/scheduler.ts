import type {
  LocalWindow, RegimenMedication, ScheduleAssignment, ScheduleInput, ScheduleIssue, ScheduleResult,
} from '@medspread/contracts';
import {
  type Anchor, byTime, compareDose, compareId, maximumViolation, minimumViolation, type OwnedDose, selectedDoses,
} from './schedule-context';
import { explainConflict, explainRecorded } from './schedule-explanations';
import { actualWithin, buildCalendar, dayBounds, iso, localTimeAt, minute, type Slot, within } from './schedule-time';

const explanations = {
  'required-count': 'The number of doses does not match the daily count.',
  'daily-maximum': 'The daily maximum is too low for these doses.',
  'clinic-window': 'No half-hour times are available in this day’s time window.',
  'past-slot': 'Slots before the resume time or latest recorded dose cannot be used.',
  'medication-window': 'These doses cannot meet the medication’s allowed window rules.',
  meeting: 'An event blocks the slot or its local start cannot be resolved.',
  'fixed-time': 'The required fixed times cannot fit this schedule.',
  'pinned-time': 'A pinned time conflicts with the other rules.',
  'minimum-interval': 'The doses cannot fit with the minimum spacing entered.',
  'maximum-interval': 'The doses cannot fit with the maximum spacing entered.',
  'pair-separation': 'These medications cannot fit with the separation entered.',
  'search-budget': 'The search budget expired before the solver could prove the result.',
};

type Rule = keyof typeof explanations;

function report(target: Map<string, ScheduleIssue>, ruleId: Rule, doses: OwnedDose[] = [], medicationId?: string) {
  const medicationIds = [...new Set(doses.map(({ dose }) => dose.medication.medicationId)
    .concat(medicationId ? [medicationId] : []))].sort(compareId);
  const obligationIds = [...new Set(doses.map(({ dose }) => dose.id))].sort(compareId);
  const key = [ruleId, ...medicationIds].join(':');
  if (!target.has(key)) target.set(key, { ruleId, medicationIds, obligationIds, message: explanations[ruleId] });
}

function fitsMedication(time: string, medication: RegimenMedication) {
  return medication.rules.allowedWindows.length === 0 || medication.rules.allowedWindows.some((window) => within(time, window));
}

function windowDelay(time: string, { rules }: RegimenMedication) {
  if (rules.windowTimingPreference !== 'prefer-start') return 0;
  const start = rules.allowedWindows.reduce((latest, window) =>
    within(time, window) && window.start > latest ? window.start : latest, '');
  const minutes = (label: string) => Number(label.slice(0, 2)) * 60 + Number(label.slice(3));
  return start ? minutes(time) - minutes(start) : 0;
}

// The first issue is shown as the cause, so a rule that names what blocks the remaining times goes first.
const reasonRank: Partial<Record<ScheduleIssue['ruleId'], number>> = { 'past-slot': 1, 'medication-window': 2 };
const rank = ([, { ruleId }]: [string, ScheduleIssue]) => reasonRank[ruleId] ?? 0;

type Candidate = Slot & { delay: number };

interface Variable extends OwnedDose {
  domain: Candidate[];
  previous: number | null;
  equivalent?: string;
}

export function limitedSchedule(input: ScheduleInput, selected = selectedDoses(input)): ScheduleResult {
  const conflicts = new Map<string, ScheduleIssue>();
  report(conflicts, 'search-budget');
  return {
    status: 'search-limit', inputVersion: input.day.version, optimalityProven: false,
    assignments: [], unresolved: selected.map(({ dose }) => dose.id), conflicts: [...conflicts.values()],
    discrepancies: [], carryForward: [], objective: null,
  };
}

export function generateSchedule(input: ScheduleInput): ScheduleResult {
  return searchSchedule(input);
}

/** Worker integration supplies wall-clock cancellation and receives improving complete schedules. */
export function searchSchedule(
  input: ScheduleInput, shouldStop = () => false, onIncumbent?: (result: ScheduleResult) => void,
): ScheduleResult {
  const limit = input.searchLimit ?? 14_000;
  let examined = 0;
  const takeCandidate = () => {
    if (examined >= limit || (examined % 64 === 0 && shouldStop())) return false;
    examined += 1;
    return true;
  };
  return solve(input, shouldStop, takeCandidate, onIncumbent);
}

function solve(
  input: ScheduleInput, shouldStop: () => boolean, takeCandidate: () => boolean,
  onIncumbent?: (result: ScheduleResult) => void, fullDay = false,
): ScheduleResult {
  const { day, actualAdministrations } = input;
  const selected = selectedDoses(input);
  // shortcut: cap recursive depth, replace recursion if deployments need hundreds of doses on one day.
  if (selected.length > 500 || shouldStop()) return limitedSchedule(input, selected);
  const selectedIds = new Set(selected.map(({ dose }) => dose.id));
  const medicationIds = input.medicationIds && new Set(input.medicationIds);
  const allDoses = day.obligations.filter((dose) => !medicationIds || medicationIds.has(dose.medication.medicationId))
    .map((dose) => ({ day, dose })).sort(compareDose);
  const [start, end] = dayBounds(day);
  const actual = new Map(actualAdministrations.filter(({ occurredAt }) => {
    const time = Date.parse(occurredAt);
    return time >= start && time < end;
  }).map((event) => [event.obligationId, event]));
  const meds = new Map(day.medications.filter((med) => !medicationIds || medicationIds.has(med.medicationId))
    .toSorted((a, b) => compareId(a.medicationId, b.medicationId))
    .map((med) => [med.medicationId, med]));
  const context = new Map<string, ScheduleIssue>();
  const conflicts = new Map<string, ScheduleIssue>();
  const discrepancies = new Map<string, ScheduleIssue>();
  const anchors: Anchor[] = allDoses.flatMap((entry) => {
    const event = actual.get(entry.dose.id);
    return entry.dose.status === 'given' && event ? [{ ...entry, time: Date.parse(event.occurredAt), actual: true }] : [];
  }).sort(byTime);
  const latest = anchors.at(-1)?.time;
  const startingActual = fullDay ? undefined : latest;
  const earliest = Math.max(day.scheduleFrom ? Date.parse(day.scheduleFrom) : -Infinity, startingActual ?? -Infinity);
  const calendar = buildCalendar(input, earliest);
  if (selected.length && calendar.meetingGaps.length) {
    context.set('meeting', { ruleId: 'meeting', medicationIds: [], obligationIds: [],
      message: 'These events have a nonexistent local start time: ' + calendar.meetingGaps.sort(compareId).join(', ') + '.' });
  }
  const anchorsByMed = Map.groupBy(anchors, ({ dose }) => dose.medication.medicationId);
  const ownGroups = Map.groupBy(allDoses.filter(({ dose }) => dose.status !== 'cancelled'),
    ({ dose }) => dose.medication.medicationId);
  const selectedGroups = Map.groupBy(selected, ({ dose }) => dose.medication.medicationId);
  const fixed = new Map<string, Set<string>>();
  // A full-day retry lets a medication use times before another medication's later recorded dose.
  const earliestFor = (id: string) => fullDay ? anchorsByMed.get(id)?.at(-1)?.time ?? earliest : earliest;

  for (const anchor of anchors) {
    const { dose, time } = anchor;
    const med = meds.get(dose.medication.medicationId);
    if (!actualWithin(time, day.timezone, day.medicationWindow)) report(discrepancies, 'clinic-window', [anchor]);
    const outside = (medication: RegimenMedication) => medication.rules.allowedWindows.length > 0
      && !medication.rules.allowedWindows.some((window) => actualWithin(time, day.timezone, window));
    if (outside(dose.medication) || (med && outside(med))) report(discrepancies, 'medication-window', [anchor]);
    if (calendar.isBlocked(time)) report(discrepancies, 'meeting', [anchor]);
    if (dose.pinnedAt !== null && Date.parse(dose.pinnedAt) !== time) report(discrepancies, 'pinned-time', [anchor]);
    for (const other of anchors) {
      if (other === anchor) continue;
      const violation = minimumViolation(anchor, other);
      if (violation) report(discrepancies, violation, [anchor, other]);
    }
    const related = anchorsByMed.get(dose.medication.medicationId)!;
    const index = related.indexOf(anchor);
    const previous = related[index - 1];
    const next = related[index + 1];
    if (previous && maximumViolation(previous, anchor)) report(discrepancies, 'maximum-interval', [previous, anchor]);
    if (next && maximumViolation(anchor, next)) report(discrepancies, 'maximum-interval', [anchor, next]);
  }
  for (const [id, recorded] of anchorsByMed) {
    const maximum = meds.get(id)?.rules.dailyMaximum ?? Math.min(...recorded.map(({ dose }) => dose.medication.rules.dailyMaximum));
    if (recorded.length > maximum) report(discrepancies, 'daily-maximum', recorded);
  }

  for (const [id, med] of meds) {
    const own = ownGroups.get(id) ?? [];
    const requiredTimes = new Set(med.rules.fixedTimes);
    const ownSelected = own.filter(({ dose }) => selectedIds.has(dose.id));
    if (own.length !== med.rules.requiredCount || med.rules.requiredCount > med.rules.dailyMaximum
      || requiredTimes.size !== med.rules.fixedTimes.length || requiredTimes.size > med.rules.requiredCount) {
      report(conflicts, 'required-count', own, id);
    }
    // Resolved obligations consume their reviewed fixed slot once.
    for (const entry of own) {
      if (selectedIds.has(entry.dose.id)) continue;
      const { dose } = entry;
      const planned = dose.currentPlannedAt === null ? NaN : Date.parse(dose.currentPlannedAt);
      const original = dose.originalScheduledAt === null ? NaN : Date.parse(dose.originalScheduledAt);
      const event = actual.get(dose.id);
      const occurred = event === undefined ? undefined : Date.parse(event.occurredAt);
      const intended = [planned, original].find((time) => calendar.start <= time && time < calendar.end);
      if (intended !== undefined) {
        const label = localTimeAt(intended, day.timezone);
        if (requiredTimes.delete(label)) {
          if (occurred !== undefined && occurred !== intended) report(discrepancies, 'fixed-time', [entry]);
          continue;
        }
      }
      if (dose.status === 'given' && occurred !== undefined && calendar.start <= occurred && occurred < calendar.end
        && calendar.grid.some((slot) => slot.time === occurred)) requiredTimes.delete(localTimeAt(occurred, day.timezone));
    }
    fixed.set(id, requiredTimes);
    if (requiredTimes.size > ownSelected.length) report(conflicts, 'fixed-time', own, id);
  }

  const variables: Variable[] = [];
  for (const [id, group] of selectedGroups) {
    const receiving = meds.get(id);
    if (!receiving) {
      report(conflicts, 'required-count', group);
      continue;
    }
    const immovable = anchorsByMed.get(id) ?? [];
    const earliestForMedication = earliestFor(id);
    if (group.length + immovable.length > receiving.rules.dailyMaximum) report(conflicts, 'daily-maximum', [...group, ...immovable]);
    const requiredTimes = fixed.get(id)!;
    let firstCandidate = Infinity;
    let lastCandidate = -Infinity;
    for (const entry of group) {
      const { dose } = entry;
      const owned = { ...entry, dose: { ...dose, medication: receiving } };
      const rejected = new Map<string, ScheduleIssue>();
      const domain = calendar.grid.filter((slot) => {
        if (!within(slot.localTime, day.medicationWindow)) return false;
        if (dose.pinnedAt !== null && slot.time !== Date.parse(dose.pinnedAt)) return false;
        const reject = (rule: Rule, other?: Anchor) => {
          report(rejected, rule, other ? [entry, other] : [entry]);
          return false;
        };
        if (slot.time < earliestForMedication) return reject(requiredTimes.has(slot.localTime) ? 'fixed-time' : 'past-slot');
        if (!fitsMedication(slot.localTime, receiving)) return reject('medication-window');
        if (calendar.isBlocked(slot.time)) return reject('meeting');
        if (group.length === requiredTimes.size && !requiredTimes.has(slot.localTime)) return reject('fixed-time');
        for (const anchor of anchors) {
          const rule = minimumViolation({ ...owned, time: slot.time, actual: false }, anchor);
          if (rule) return reject(rule, anchor);
        }
        return true;
      });
      if (domain.length === 0) {
        if (dose.pinnedAt !== null) report(rejected, 'pinned-time', [entry]);
        // A passed time is not the cause while a later one is open to the medication; the other rule is.
        const later = calendar.grid.some((slot) => slot.time >= earliestForMedication
          && within(slot.localTime, day.medicationWindow) && fitsMedication(slot.localTime, receiving));
        for (const [key, issue] of [...rejected].sort((a, b) => rank(a) - rank(b))) {
          if (!(later && issue.ruleId === 'past-slot' && rejected.size > 1)) conflicts.set(key, issue);
        }
        if (rejected.size === 0) report(conflicts, 'clinic-window', [entry]);
      } else {
        firstCandidate = Math.min(firstCandidate, domain[0]!.time);
        lastCandidate = Math.max(lastCandidate, domain.at(-1)!.time);
      }
      variables.push({ ...owned, domain: domain.map((slot) => ({ ...slot, delay: windowDelay(slot.localTime, receiving) })),
        previous: dose.currentPlannedAt === null ? null : Date.parse(dose.currentPlannedAt) });
    }
    const minimum = receiving.rules.minIntervalMinutes ?? 0;
    if (firstCandidate < Infinity && lastCandidate - firstCandidate < (group.length - 1) * minimum * minute) {
      report(conflicts, 'minimum-interval', group);
    }
  }
  const explanation = { day, calendar, earliestFor, anchors, selectedIds };
  const result = (status: ScheduleResult['status'], issues: Map<string, ScheduleIssue>): ScheduleResult => ({
    status, inputVersion: day.version, optimalityProven: status === 'optimal', assignments: [],
    unresolved: selected.map(({ dose }) => dose.id),
    conflicts: [...issues.values()].map((issue) => ({ ...issue, message: explainConflict(explanation, issue) })),
    discrepancies: [...discrepancies.values()].map((issue) => ({ ...issue, message: explainRecorded(explanation, issue) })),
    carryForward: [], objective: null,
  });
  if (context.size) return result('context-required', context);
  if (!conflicts.size && shouldStop()) {
    report(conflicts, 'search-budget');
    return result('search-limit', conflicts);
  }

  const proposal = conflicts.size ? result('infeasible', conflicts)
    : optimize(variables, anchorsByMed, fixed, calendar, startingActual, result, takeCandidate, shouldStop, onIncumbent);
  // A manual full-day plan can use earlier slots for medications with no actual at the global cutoff.
  if (proposal.status === 'infeasible' && !fullDay && !input.remainingOnly && !day.scheduleFrom && latest !== undefined
    && [...selectedGroups.keys()].some((id) => anchorsByMed.get(id)?.at(-1)?.time !== latest)) {
    return solve(input, shouldStop, takeCandidate, onIncumbent, true);
  }
  return proposal;
}

type Calendar = ReturnType<typeof buildCalendar>;
type ResultFactory = (status: ScheduleResult['status'], issues: Map<string, ScheduleIssue>) => ScheduleResult;

function optimize(
  variables: Variable[], anchors: Map<string, Anchor[]>, fixed: Map<string, Set<string>>,
  calendar: Calendar, latest: number | undefined, result: ResultFactory, takeCandidate: () => boolean,
  shouldStop: () => boolean,
  onIncumbent?: (result: ScheduleResult) => void,
) {
  const total = variables.length;
  const midpoint = latest === undefined && total === 1;
  const denominator = midpoint ? 2 : Math.max(1, latest === undefined ? total - 1 : total);
  const origin = latest ?? calendar.available[0]?.time ?? 0;
  const end = calendar.available.at(-1)?.time ?? origin;
  const span = end - origin;
  const targets = Array.from({ length: total }, (_, index) => midpoint ? span : (latest === undefined ? index : index + 1) * span);
  const coordinate = (time: number) => (time - origin) * denominator;
  const square = (value: number) => BigInt(value) ** 2n;

  // Target ranks guide search order. Only the gaps in the completed schedule determine its score.
  const groups = Map.groupBy(variables, ({ dose }) => dose.medication.medicationId);
  const ordered = [...groups.values()].flatMap((group) => group.map((variable, rank) => ({ variable, rank })))
    .sort((a, b) => a.rank - b.rank || a.variable.domain[0]!.time - b.variable.domain[0]!.time || compareDose(a.variable, b.variable));
  const desired = new Map(ordered.map(({ variable }, index) => [variable.dose.id, targets[index]!]));
  variables.sort((a, b) => a.domain.length - b.domain.length || compareDose(a, b));
  const preferStarts = variables.some(({ dose: { medication: { rules } } }) =>
    rules.windowTimingPreference === 'prefer-start' && rules.allowedWindows.length > 0);
  const minimumDelay = Array<number>(total + 1).fill(0);
  const equivalent = new Map<string, string>();
  for (const [index, variable] of variables.entries()) {
    const { dose, day: owner, previous, domain } = variable;
    const key = JSON.stringify([owner.id, dose.medication.medicationId, previous, domain.map(({ time }) => time)]);
    const prior = equivalent.get(key);
    if (prior !== undefined) variable.equivalent = prior;
    equivalent.set(key, dose.id);
    const target = desired.get(dose.id)!;
    variable.domain.sort((a, b) => a.delay - b.delay || Math.abs(coordinate(a.time) - target) - Math.abs(coordinate(b.time) - target)
      || (previous === null ? 0 : Math.abs(a.time - previous) - Math.abs(b.time - previous)) || a.time - b.time);
    minimumDelay[index] = domain[0]!.delay;
  }
  for (let index = total - 1; index >= 0; index -= 1) {
    minimumDelay[index] = minimumDelay[index]! + minimumDelay[index + 1]!;
  }

  const windowRules = new Map([...groups].flatMap(([id, group]) => {
    const configured = group[0]!.dose.medication.rules.allowedWindows;
    const windows = [...new Map(configured.map((window) => [window.start + '-' + window.end, window])).values()];
    if (windows.length < 2) return [];
    const recorded = anchors.get(id) ?? [];
    // Track uncovered windows and the last variable that could still cover each one.
    const missing = new Map(windows.filter((window) => !recorded.some(({ time }) => actualWithin(time, group[0]!.day.timezone, window)))
      .map((window) => [window, variables.findLastIndex(({ dose, domain }) =>
        dose.medication.medicationId === id && domain.some(({ localTime }) => within(localTime, window)))] as const));
    return [[id, { missing }]] as const;
  }));
  const partialWindows = [...windowRules.values()];
  const chosen = new Map<string, Slot>();
  const placed: Anchor[] = [];
  const remaining = new Map([...groups].map(([id, group]) => [id, group.length]));
  const conflicts = new Map<string, ScheduleIssue>();
  let exhausted = false;
  let best: { coverage: number; delay: number; spread: bigint; movement: number; plan: Anchor[]; slots: Map<string, Slot> } | undefined;

  function completed(status: 'optimal' | 'feasible', incumbent: NonNullable<typeof best>): ScheduleResult {
    const assignments: ScheduleAssignment[] = incumbent.plan.map(({ day: owner, dose, time }) => {
      const slot = incumbent.slots.get(dose.id)!;
      return { obligationId: dose.id, medicationId: dose.medication.medicationId, ownerDayId: owner.id,
        scheduledAt: iso(time), previousAt: dose.currentPlannedAt, localTime: slot.localTime, offset: slot.offset };
    });
    const issues = new Map<string, ScheduleIssue>();
    if (status === 'feasible') report(issues, 'search-budget');
    const warnings: ScheduleResult['warnings'] = [...windowRules.keys()].flatMap((id) => {
      const group = groups.get(id)!;
      const windows = [...new Map(group[0]!.dose.medication.rules.allowedWindows
        .map((window) => [window.start + '-' + window.end, window])).values()];
      const timezone = group[0]!.day.timezone;
      const recorded = anchors.get(id) ?? [];
      const uncovered = windows.some((window) => !recorded.some(({ time }) => actualWithin(time, timezone, window))
        && !incumbent.plan.some(({ dose }) => dose.medication.medicationId === id
          && within(incumbent.slots.get(dose.id)!.localTime, window)));
      return uncovered ? [{ ruleId: 'medication-window' as const,
        message: 'Could not place at least one dose in every allowed medication window.',
        medicationIds: [id], obligationIds: group.map(({ dose }) => dose.id) }] : [];
    });
    return {
      ...result(status, issues), assignments, unresolved: [],
      ...(warnings.length ? { warnings } : {}),
      objective: { spreadSquaredMinutes: Number(incumbent.spread) / (denominator * minute) ** 2,
        movementMinutes: incumbent.movement / minute },
    };
  }

  function score(plan: Anchor[]) {
    if (!plan.length) return 0n;
    if (midpoint) return square(coordinate(plan[0]!.time) - span);
    let previous = latest;
    let spread = 0n;
    for (const { time } of plan) {
      spread += square(previous === undefined ? coordinate(time) : (time - previous) * denominator - span);
      previous = time;
    }
    return spread + square((end - plan.at(-1)!.time) * denominator);
  }

  function splitGapBound(gap: number, maxParts: number) {
    if (gap <= span) return square(gap - span);
    const fewer = Math.min(maxParts, span === 0 ? maxParts : Math.floor(gap / span));
    const more = Math.min(maxParts, fewer + 1);
    const lower = square(gap - fewer * span) / BigInt(fewer);
    const upper = square(gap - more * span) / BigInt(more);
    return lower < upper ? lower : upper;
  }

  function gapBound(maxParts: number) {
    const plan = placed.toSorted(byTime);
    if (!plan.length) return 0n;
    let previous = latest;
    let spread = 0n;
    // Splitting a gap into equal parts minimizes squared error. Let every gap use all spare doses
    // for an optimistic bound. An open edge has one target of zero instead of the ideal gap.
    for (const { time } of plan) {
      spread += splitGapBound(previous === undefined ? coordinate(time) + span : (time - previous) * denominator, maxParts);
      previous = time;
    }
    return spread + splitGapBound((end - plan.at(-1)!.time) * denominator + span, maxParts);
  }

  function record(coverage: number, delay: number, movement: number) {
    let order = best ? best.coverage - coverage || delay - best.delay : -1;
    if (order > 0) return;
    const plan = placed.toSorted(byTime);
    const spread = score(plan);
    if (best && order === 0) {
      order = spread === best.spread ? movement - best.movement : spread < best.spread ? -1 : 1;
      if (order > 0) return;
      if (order === 0) {
        const previous = best.plan;
        const different = plan.findIndex((entry, index) => byTime(entry, previous[index]!) !== 0);
        if (different < 0 || byTime(plan[different]!, previous[different]!) > 0) return;
      }
    }
    best = { coverage, delay, spread, movement, plan, slots: new Map(chosen) };
    if (order < 0) onIncumbent?.(completed('feasible', best));
  }

  function finishMedication(id: string) {
    const current = placed.filter(({ dose }) => dose.medication.medicationId === id);
    const recorded = anchors.get(id) ?? [];
    const ordered = [...recorded, ...current].sort(byTime);
    const currentIds = new Set(current.map(({ dose }) => dose.id));
    for (let index = 1; index < ordered.length; index += 1) {
      const before = ordered[index - 1]!;
      const after = ordered[index]!;
      if ((currentIds.has(before.dose.id) || currentIds.has(after.dose.id)) && maximumViolation(before, after)) {
        report(conflicts, 'maximum-interval', [before, after]);
        return false;
      }
    }
    return true;
  }

  function canCoverFixed(id: string, index: number) {
    const requirements = fixed.get(id);
    if (!requirements?.size) return true;
    const missing = new Set(requirements);
    for (const entry of placed) {
      if (entry.dose.medication.medicationId === id) missing.delete(chosen.get(entry.dose.id)!.localTime);
    }
    if (!missing.size) return true;
    const future = variables.slice(index + 1).filter((entry) => entry.dose.medication.medicationId === id);
    if (missing.size <= future.length && [...missing].every((time) => future.some(({ domain }) => domain.some((slot) => slot.localTime === time)))) return true;
    report(conflicts, 'fixed-time', groups.get(id));
    return false;
  }

  function withPlacement(anchor: Anchor, slot: Slot, covered: [LocalWindow, number][], index: number | undefined, descend: () => void) {
    const { dose } = anchor;
    const id = dose.medication.medicationId;
    const missing = windowRules.get(id)?.missing;
    const left = remaining.get(id)! - 1;
    remaining.set(id, left);
    placed.push(anchor);
    chosen.set(dose.id, slot);
    for (const [window] of covered) missing!.delete(window);
    if ((index === undefined || canCoverFixed(id, index)) && (left > 0 || finishMedication(id))) descend();
    for (const [window, last] of covered) missing!.set(window, last);
    chosen.delete(dose.id);
    placed.pop();
    remaining.set(id, left + 1);
  }

  function visit(index: number, coverage: number, delay: number, movement: number) {
    if (index === total) return record(coverage, delay, movement);
    if (best) {
      const upperCoverage = partialWindows.reduce((total, { missing }) =>
        total + [...missing.values()].filter((last) => last >= index).length, coverage);
      if (upperCoverage < best.coverage) return;
      if (upperCoverage === best.coverage) {
        const lowerDelay = delay + minimumDelay[index]!;
        if (lowerDelay > best.delay || (lowerDelay === best.delay && gapBound(total - index + 1) > best.spread)) return;
      }
    }
    const variable = variables[index]!;
    const id = variable.dose.medication.medicationId;
    const windowRule = windowRules.get(id);
    const earliest = variable.equivalent === undefined ? -Infinity : chosen.get(variable.equivalent)!.time;
    const coveredWindows = (slot: Slot) => windowRule ? [...windowRule.missing].filter(([window]) => within(slot.localTime, window)) : [];
    const domain = preferStarts && windowRule?.missing.size
      ? variable.domain.map((slot) => ({ slot, count: coveredWindows(slot).length }))
        .sort((a, b) => b.count - a.count).map(({ slot }) => slot)
      : variable.domain;
    for (const slot of domain) {
      if (!takeCandidate()) {
        exhausted = true;
        return;
      }
      if (slot.time < earliest) continue;
      const anchor = { ...variable, time: slot.time, actual: false };
      const other = placed.find((entry) => minimumViolation(anchor, entry));
      if (other) {
        report(conflicts, minimumViolation(anchor, other)!, [anchor, other]);
        continue;
      }
      const covered = coveredWindows(slot);
      withPlacement(anchor, slot, covered, index, () => visit(index + 1, coverage + covered.length, delay + slot.delay,
        movement + (variable.previous === null ? 0 : Math.abs(slot.time - variable.previous))));
      if (exhausted) return;
    }
  }

  function visitChronologically() {
    const times = [...new Set(variables.flatMap(({ domain }) => domain.map(({ time }) => time)))].sort((a, b) => a - b);
    const timeIndex = new Map(times.map((time, index) => [time, index]));
    const gap = (before: number, after: number) => square((after - before) * denominator - span);
    // Ignore medication rules to find the cheapest possible continuation for each slot and dose count.
    const gaps = times.map((before, index) => times.slice(index).map((after) => gap(before, after)));
    const tail = [times.map((time) => square((end - time) * denominator))];
    for (let count = 1; count < total; count += 1) {
      if (!takeCandidate()) {
        exhausted = true;
        return;
      }
      const previous = tail[count - 1]!;
      tail.push(gaps.map((row, index) => row.reduce<bigint | undefined>((best, cost, offset) => {
        const next = cost + previous[index + offset]!;
        return best === undefined || next < best ? next : best;
      }, undefined)!));
    }

    const predecessors = new Map<string, string>();
    const lastWithDomain = new Map<string, Variable>();
    for (const variable of variables) {
      const { day, dose, domain, previous } = variable;
      const key = JSON.stringify([day.id, dose.medication.medicationId, domain.map(({ time }) => time).sort((a, b) => a - b)]);
      const before = lastWithDomain.get(key);
      // Uncrossing these assignments preserves hard rules and cannot increase movement or worsen a tie.
      if (before && (before.previous === previous || (before.previous !== null && previous !== null && before.previous <= previous))) {
        predecessors.set(dose.id, before.dose.id);
      }
      lastWithDomain.set(key, variable);
    }

    const capacities = [...groups].map(([id, group]) => {
      const minimum = (group[0]!.dose.medication.rules.minIntervalMinutes ?? 0) * minute;
      const times = [...new Set(group.flatMap(({ domain }) => domain.map(({ time }) => time)))].sort((a, b) => b - a);
      // The union of the domains is a relaxation. Packing backward gives the latest possible start.
      const latestStart = [Infinity];
      let next = Infinity;
      for (let count = 1; count <= group.length; count += 1) {
        next = times.find((time) => time <= next - minimum) ?? -Infinity;
        latestStart.push(next);
      }
      return { id, group, minimum, latestStart };
    });
    function walk(coverage: number, delay: number, spread: bigint, movement: number, delayLeft: number) {
      const left = total - placed.length;
      if (left === 0) return record(coverage, delay, movement);
      const previous = placed.at(-1);
      const lastByMedication = new Map(placed.map(({ dose, time }) => [dose.medication.medicationId, time]));
      const upperCoverage = coverage + partialWindows.reduce((sum, { missing }) =>
        sum + [...missing.values()].filter((last) => last >= 0).length, 0);
      const lowerDelay = delay + delayLeft;
      const dominated = (bound: bigint, moved: number, addedDelay: number) => {
        if (!best) return false;
        const priority = best.coverage - upperCoverage || lowerDelay + addedDelay - best.delay;
        return priority > 0 || (priority === 0 && (bound > best.spread || (bound === best.spread && moved > best.movement)));
      };
      const next: { anchor: Anchor; slot: Candidate; spread: bigint; bound: bigint; movement: number;
        extraDelay: number; covered: [LocalWindow, number][] }[] = [];
      for (const variable of variables) {
        if (shouldStop()) {
          exhausted = true;
          return;
        }
        const { dose } = variable;
        const predecessor = predecessors.get(dose.id);
        if (chosen.has(dose.id) || (predecessor !== undefined && !chosen.has(predecessor))) continue;
        const id = dose.medication.medicationId;
        const windows = windowRules.get(id)?.missing;
        for (const slot of variable.domain) {
          const { time } = slot;
          if (previous && (time < previous.time || (time === previous.time && compareDose(variable, previous) <= 0))) continue;
          const anchor = { ...variable, time, actual: false };
          const other = placed.find((entry) => minimumViolation(anchor, entry));
          if (other) {
            report(conflicts, minimumViolation(anchor, other)!, [anchor, other]);
            continue;
          }
          const short = capacities.find((capacity) => {
            const same = id === capacity.id;
            const last = same ? time : lastByMedication.get(capacity.id) ?? -Infinity;
            return Math.max(time, last + capacity.minimum) > capacity.latestStart[remaining.get(capacity.id)! - Number(same)]!;
          });
          if (short) {
            const rule = time <= short.latestStart[1]! ? 'minimum-interval' : fixed.get(short.id)?.size ? 'fixed-time'
              : short.group.every(({ dose }) => dose.pinnedAt !== null) ? 'pinned-time' : 'medication-window';
            report(conflicts, rule, short.group);
            continue;
          }
          if (!takeCandidate()) {
            exhausted = true;
            return;
          }
          const cost = spread + (previous ? gap(previous.time, time) : latest === undefined ? square(coordinate(time)) : gap(latest, time));
          const bound = cost + tail[left - 1]![timeIndex.get(time)!]!;
          const moved = movement + (variable.previous === null ? 0 : Math.abs(time - variable.previous));
          const extraDelay = slot.delay - variable.domain[0]!.delay;
          if (dominated(bound, moved, extraDelay)) continue;
          const covered = windows ? [...windows].filter(([window]) => within(slot.localTime, window)) : [];
          next.push({ anchor, slot, spread: cost, bound, movement: moved, extraDelay, covered });
        }
      }
      next.sort((a, b) => b.covered.length - a.covered.length || a.extraDelay - b.extraDelay
        || (a.bound < b.bound ? -1 : a.bound > b.bound ? 1 : a.movement - b.movement || byTime(a.anchor, b.anchor)));
      for (const candidate of next) {
        const { anchor, slot, bound, extraDelay, covered } = candidate;
        if (dominated(bound, candidate.movement, extraDelay)) continue;
        const id = anchor.dose.medication.medicationId;
        const index = remaining.get(id) === 1 ? total - 1 : undefined;
        withPlacement(anchor, slot, covered, index, () =>
          walk(coverage + covered.length, delay + slot.delay, candidate.spread, candidate.movement, delayLeft - slot.delay + extraDelay));
        if (exhausted) return;
      }
    }

    walk(0, 0, 0n, 0, minimumDelay[0]!);
  }

  // The dose-first search has lower setup cost for small schedules and lower branching for large ones.
  if (total >= 8 && total <= 24) visitChronologically();
  else visit(0, 0, 0, 0);
  if (best) return completed(exhausted ? 'feasible' : 'optimal', best);
  if (exhausted) report(conflicts, 'search-budget');
  return result(exhausted ? 'search-limit' : 'infeasible', conflicts);
}
