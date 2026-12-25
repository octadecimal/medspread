import type { DoseObligation, MedicationInput, ScheduleInput, ScheduleIssue } from '@medspread/contracts';
import { describe, expect, it } from 'vitest';

import { generateSchedule as solve, searchSchedule } from '../src/scheduling/scheduler';
import { runScheduler } from '../src/scheduling/run-scheduler';
import { explainConflict } from '../src/scheduling/schedule-explanations';
import { buildCalendar, effectiveMedicationWindow } from '../src/scheduling/schedule-time';

const rules: MedicationInput = {
  name: 'Example A', strengthForm: 'Example form', doseInstructions: 'Example instructions',
  requiredCount: 1, dailyMaximum: 4, allowedWindows: [], fixedTimes: [],
  minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
};

const date = '2035-01-02';
const at = (time: string, day = date) => day + 'T' + time + ':00.000Z';

function medication(medicationId: string, overrides: Partial<MedicationInput> = {}, regimenStartAt: string | null = null) {
  return { id: 'assignment-' + medicationId, source: 'patient' as const, medicationId, rules: { ...rules, ...overrides }, regimenStartAt };
}

function dose(med: ReturnType<typeof medication>, ordinal = 1, edit: Partial<DoseObligation> = {}): DoseObligation {
  return { id: med.medicationId + ordinal, dayMedicationId: med.id, medication: med, ordinal, status: 'pending',
    pinnedAt: null, originalScheduledAt: null, currentPlannedAt: null, cancellationReason: null, ...edit };
}

function input(medications = [medication('a')], obligations = medications.map((med) => dose(med))): ScheduleInput {
  return { now: null, actualAdministrations: [], neighbors: [], day: {
    id: 'day', version: 4, date, timezone: 'UTC', medicationWindow: { start: '08:00', end: '10:00' }, medications,
    meetings: [], obligations,
  } };
}

describe('scheduler', () => {
  it('uses the worker deadline to find and prove a more evenly spaced plan', async () => {
    const a = medication('med-0');
    const b = medication('med-1', { requiredCount: 2, minIntervalMinutes: 60, allowedWindows: [{ start: '13:00', end: '18:00' }] });
    const c = medication('med-2', { allowedWindows: [{ start: '11:00', end: '19:30' }] });
    const d = medication('med-3', { allowedWindows: [{ start: '08:00', end: '14:00' }] });
    const e = medication('med-4');
    const f = medication('med-5', { allowedWindows: [{ start: '12:00', end: '18:00' }] });
    const fixture = input([a, b, c, d, e, f], [dose(a), dose(b), dose(b, 2), dose(c), dose(d), dose(e), dose(f)]);
    fixture.day.medicationWindow.end = '19:30';
    fixture.day.meetings = [{ id: 'm', meetingId: 'm', source: 'day',
      rules: { name: 'Synthetic meeting', startTime: '13:30', durationMinutes: 60 } }];

    const capped = await runScheduler({ ...fixture, searchLimit: 14_000 });
    expect(capped.result).toMatchObject({ status: 'feasible', optimalityProven: false });
    expect(capped.result).toEqual(solve(fixture));

    const { result } = await runScheduler(fixture);
    expect(result).toMatchObject({ status: 'optimal', optimalityProven: true, unresolved: [],
      objective: { spreadSquaredMinutes: 2250, movementMinutes: 0 } });
    expect(result.objective!.spreadSquaredMinutes).toBeLessThan(capped.result.objective!.spreadSquaredMinutes);
    expect(result.assignments.map(({ localTime }) => localTime)).toEqual([
      '08:00', '09:30', '11:00', '13:00', '15:00', '17:00', '19:00',
    ]);
  });

  it.each([false, true])('proves the meeting-heavy day optimum with saved times=%s', async (saved) => {
    const a = medication('a', { requiredCount: 4, minIntervalMinutes: 240 });
    const b = medication('b', { requiredCount: 4, minIntervalMinutes: 240 });
    const c = medication('c', { fixedTimes: ['21:00'] });
    const d = medication('d', { requiredCount: 2, minIntervalMinutes: 150, allowedWindows: [
      { start: '06:00', end: '08:00' }, { start: '20:00', end: '22:00' },
    ] });
    const scheduled = (med: ReturnType<typeof medication>, times: string[]) => times.map((time, index) =>
      dose(med, index + 1, { currentPlannedAt: saved ? at(time) : null }));
    const fixture = input([a, b, c, d], [
      ...scheduled(a, ['07:30', '14:00', '18:00', '22:00']),
      ...scheduled(b, ['08:30', '12:30', '16:30', '20:30']),
      ...scheduled(c, ['21:00']), ...scheduled(d, ['06:00', '20:00']),
    ]);
    fixture.day.medicationWindow = { start: '06:00', end: '22:00' };
    fixture.day.meetings = ['09:00', '10:30', '13:00', '14:30'].map((startTime) => ({
      id: startTime, meetingId: startTime, source: 'day', rules: { name: 'Synthetic meeting', startTime, durationMinutes: 60 },
    }));

    const { result } = await runScheduler(fixture);
    expect(result).toMatchObject({ status: 'optimal', optimalityProven: true, unresolved: [],
      objective: { spreadSquaredMinutes: 8640, movementMinutes: saved ? 930 : 0 } });
    expect(result.assignments).toHaveLength(11);
    expect(result).toEqual(solve(fixture));
    expect(solve({ ...fixture, searchLimit: 10 })).toMatchObject({ status: 'search-limit', optimalityProven: false });
  });

  it('matches exhaustive scoring with a real anchor and distinct dose domains in chronological search', () => {
    const a = medication('a', { requiredCount: 3, minIntervalMinutes: 30, maxIntervalMinutes: 70,
      allowedWindows: [{ start: '08:30', end: '09:00' }, { start: '09:30', end: '10:00' }], windowTimingPreference: 'prefer-start',
      separations: [{ medicationId: 'b', minimumMinutes: 30 }],
    });
    const b = medication('b', { allowedWindows: [{ start: '08:30', end: '10:00' }] });
    const fillers = Array.from({ length: 5 }, (_, index) => medication('f' + index, { fixedTimes: ['10:30'] }));
    const fixture = input([a, b, ...fillers], [dose(a, 1, { currentPlannedAt: at('10:00') }),
      dose(a, 2, { currentPlannedAt: at('08:30'), pinnedAt: at('09:00') }), dose(a, 3, { status: 'given' }),
      dose(b, 1, { currentPlannedAt: at('09:30') }), ...fillers.map((med) => dose(med)),
    ]);
    fixture.day.medicationWindow.end = '10:30';
    fixture.actualAdministrations = [{ obligationId: 'a3', eventId: 'given', occurredAt: date + 'T08:07:30Z' }];
    const scores: { coverage: number; delay: number; spread: number; movement: number; first: number; other: number }[] = [];
    for (const first of [30, 60, 90, 120]) for (const other of [30, 60, 90, 120]) {
      const earlier = Math.min(first, 60);
      if (earlier - 7.5 > 70 || Math.abs(first - 60) < 30 || Math.abs(first - 60) > 70
        || Math.abs(other - first) < 30 || Math.abs(other - 60) < 30) continue;
      const times = [7.5, ...[first, 60, other].sort((x, y) => x - y), 150, 150, 150, 150, 150];
      scores.push({ coverage: first >= 90 ? 2 : 1, delay: 30 + first - (first >= 90 ? 90 : 30),
        spread: times.slice(1).reduce((sum, time, index) => sum + (time - times[index]! - (150 - 7.5) / 8) ** 2, 0),
        movement: 120 - first + 30 + Math.abs(90 - other), first, other,
      });
    }
    scores.sort((x, y) => y.coverage - x.coverage || x.delay - y.delay || x.spread - y.spread || x.movement - y.movement);
    const expected = scores[0]!;
    const result = solve(fixture);
    expect(result).toMatchObject({ status: 'optimal', optimalityProven: true,
      objective: { spreadSquaredMinutes: expected.spread, movementMinutes: expected.movement } });
    expect(result.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ obligationId: 'a1', scheduledAt: new Date(Date.parse(at('08:00')) + expected.first * 60_000).toISOString() }),
      expect.objectContaining({ obligationId: 'b1', scheduledAt: new Date(Date.parse(at('08:00')) + expected.other * 60_000).toISOString() }),
    ]));
    expect(result).toEqual(solve({ ...fixture, day: { ...fixture.day, obligations: fixture.day.obligations.toReversed() } }));
  });

  it('minimizes total window delay across medications before spread or movement', () => {
    const a = medication('a', { windowTimingPreference: 'prefer-start',
      allowedWindows: [{ start: '08:30', end: '09:00' }], separations: [{ medicationId: 'b', minimumMinutes: 60 }] });
    const b = medication('b', { windowTimingPreference: 'prefer-start', allowedWindows: [{ start: '08:00', end: '10:00' }] });
    const fixture = input([a, b], [dose(a, 1, { currentPlannedAt: at('08:30') }),
      dose(b, 1, { currentPlannedAt: at('09:30') })]);
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [
      { medicationId: 'b', localTime: '08:00' }, { medicationId: 'a', localTime: '09:00' },
    ] });
  });

  it('tries overlapping coverage before a cheaper slot even with a one-candidate budget', () => {
    const a = medication('a', { windowTimingPreference: 'prefer-start', allowedWindows: [
      { start: '08:10', end: '09:05' }, { start: '08:20', end: '09:05' }, { start: '10:00', end: '10:00' },
    ] });
    expect(solve({ ...input([a]), searchLimit: 1 })).toMatchObject({
      status: 'feasible', assignments: [{ localTime: '08:30' }],
    });
  });

  it('uses the closest applicable start when overlapping windows already have coverage', () => {
    const a = medication('a', { requiredCount: 2, windowTimingPreference: 'prefer-start', allowedWindows: [
      { start: '08:00', end: '10:00' }, { start: '09:00', end: '10:00' },
    ] });
    const fixture = input([a], [dose(a), dose(a, 2, { pinnedAt: at('09:30') })]);
    fixture.blockedIntervals = [{ id: 'opening', startAt: at('08:00'), endAt: at('08:30') }];
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [
      { obligationId: 'a1', localTime: '09:00' }, { obligationId: 'a2', localTime: '09:30' },
    ] });
  });

  it('places a dose in each allowed window before optimizing spread', () => {
    const a = medication('a', { requiredCount: 2, allowedWindows: [
      { start: '08:00', end: '12:00' }, { start: '14:00', end: '16:00' },
    ] });
    const b = medication('b');
    const fixture = input([a, b], [dose(a), dose(a, 2), dose(b, 1, { pinnedAt: at('16:00') })]);
    fixture.day.medicationWindow.end = '16:00';
    const result = solve(fixture);
    expect(result.status).toBe('optimal');
    expect(result.assignments.filter(({ medicationId }) => medicationId === 'a').map(({ localTime }) => localTime))
      .toEqual(['09:00', '14:00']);
  });

  it('counts an off-grid administration toward distinct allowed windows and reports missing coverage', () => {
    const morning = { start: '08:00', end: '09:00' };
    const a = medication('a', { requiredCount: 2, allowedWindows: [morning, { ...morning }, { start: '09:30', end: '10:00' }] });
    const fixture = input([a], [dose(a, 1, { status: 'given' }), dose(a, 2)]);
    fixture.actualAdministrations = [{ obligationId: 'a1', eventId: 'given', occurredAt: date + 'T08:17:01Z' }];
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ localTime: '10:00' }] });
    fixture.day.obligations[1]!.pinnedAt = at('08:30');
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ localTime: '08:30' }],
      warnings: [expect.objectContaining({ ruleId: 'medication-window' })] });
  });

  it('covers as many distinct windows as possible when doses are fewer than windows', () => {
    const a = medication('a', { allowedWindows: [
      { start: '08:00', end: '08:30' }, { start: '08:30', end: '09:00' }, { start: '10:00', end: '10:00' },
    ] });
    expect(solve(input([a])).warnings).toEqual([expect.objectContaining({ ruleId: 'medication-window' })]);
    expect(solve(input([a]))).toMatchObject({ status: 'optimal', assignments: [{ localTime: '08:30' }] });
  });

  it('clips remaining slots and spread to the resume time without shortening the usual end', () => {
    const a = medication('a', { requiredCount: 2 });
    const fixture = input([a], [dose(a), dose(a, 2, { status: 'delayed' })]);
    Object.assign(fixture.day, { scheduleFrom: at('09:01'), medicationWindow: { start: '08:00', end: '18:00' } });
    fixture.day.meetings = [{ id: 'm', meetingId: 'm', source: 'day',
      rules: { name: 'Meeting', startTime: '09:30', durationMinutes: 30 } }];
    const result = solve(fixture);
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([at('10:00'), at('18:00')]);
    expect(result.objective?.spreadSquaredMinutes).toBe(0);
  });

  it('reports fixed or pinned slots before the resume time instead of moving them', () => {
    const fixed = input([medication('a', { fixedTimes: ['08:30'] })]);
    const a = medication('a');
    const pinned = input([a], [dose(a, 1, { pinnedAt: at('08:30') })]);
    for (const [fixture, ruleId] of [[fixed, 'fixed-time'], [pinned, 'pinned-time']] as const) {
      Object.assign(fixture.day, { scheduleFrom: at('09:00') });
      expect(solve(fixture)).toMatchObject({ status: 'infeasible', assignments: [], conflicts: expect.arrayContaining([
        expect.objectContaining({ ruleId }),
      ]) });
    }
  });

  it('places adjusted outstanding doses after the latest same-day actual across medications', () => {
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 120 });
    const b = medication('b');
    const fixture = input([a, b], [dose(a, 1, { status: 'given' }), dose(a, 2), dose(b)]);
    fixture.day.medicationWindow.end = '16:00';
    fixture.day.scheduleFrom = at('08:00');
    fixture.actualAdministrations = [{ obligationId: 'a1', eventId: 'given', occurredAt: at('13:17') }];
    expect(solve(fixture).assignments).toMatchObject([
      { obligationId: 'b1', scheduledAt: at('14:30') },
      { obligationId: 'a2', scheduledAt: at('16:00') },
    ]);
  });

  it('uses actual noon and minimum spacing in ordinary generation without a saved cutoff', () => {
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 120 });
    const fixture = input([a], [dose(a, 1, { status: 'given', currentPlannedAt: at('11:00') }), dose(a, 2)]);
    fixture.day.medicationWindow.end = '14:00';
    fixture.actualAdministrations = [{ obligationId: 'a1', eventId: 'given', occurredAt: at('12:00') }];
    expect(solve(fixture).assignments).toMatchObject([{ obligationId: 'a2', scheduledAt: at('14:00') }]);
  });

  it('fits four doses with four-hour spacing around an unrelated actual in an ordinary day', () => {
    const a = medication('a', { requiredCount: 4, minIntervalMinutes: 240 });
    const b = medication('b');
    const fixture = input([a, b], [dose(a), dose(a, 2), dose(a, 3), dose(a, 4), dose(b, 1, { status: 'given' })]);
    fixture.day.medicationWindow = { start: '06:00', end: '22:00' };
    fixture.actualAdministrations = [{ obligationId: 'b1', eventId: 'given', occurredAt: at('11:30') }];

    const result = solve(fixture);
    expect(result.status).toBe('optimal');
    expect(result.assignments.map(({ obligationId }) => obligationId)).toEqual(['a1', 'a2', 'a3', 'a4']);
    const times = result.assignments.map(({ scheduledAt }) => Date.parse(scheduledAt));
    expect(times[0]).toBeLessThan(Date.parse(at('11:30')));
    expect(times.slice(1).every((time, index) => time - times[index]! >= 4 * 60 * 60_000)).toBe(true);
    expect(result.objective?.spreadSquaredMinutes).toBe(600);
  });

  it('scopes automatic replanning without using unrelated actuals as a cutoff', () => {
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 60 });
    const b = medication('b', { separations: [{ medicationId: 'a', minimumMinutes: 60 }] });
    const unrelated = medication('unrelated');
    const fixture = input([a, b, unrelated], [
      dose(a, 1, { status: 'given' }), dose(a, 2), dose(b),
      dose(unrelated, 1, { status: 'given' }), dose(unrelated, 2, { currentPlannedAt: null }),
    ]);
    fixture.day.medicationWindow.end = '15:00';
    fixture.actualAdministrations = [
      { obligationId: 'a1', eventId: 'administered', occurredAt: at('09:17') },
      { obligationId: 'unrelated1', eventId: 'unrelated', occurredAt: at('15:17') },
    ];
    Object.assign(fixture, { medicationIds: ['a', 'b'], remainingOnly: true });

    const result = solve(fixture);
    expect(result.status).toBe('optimal');
    expect(result.assignments.map(({ obligationId }) => obligationId).sort()).toEqual(['a2', 'b1']);
    expect(result.assignments.every(({ scheduledAt }) => Date.parse(scheduledAt) < Date.parse(at('15:17')))).toBe(true);
  });

  it('finds a full-day plan within the default budget when an unrestricted dose also needs a slot', () => {
    const a = medication('a');
    const b = medication('b', { requiredCount: 4, minIntervalMinutes: 240 });
    const c = medication('c');
    const fixture = input([a, b, c], [dose(a), dose(b), dose(b, 2), dose(b, 3), dose(b, 4), dose(c, 1, { status: 'given' })]);
    fixture.day.medicationWindow = { start: '06:00', end: '22:00' };
    fixture.actualAdministrations = [{ obligationId: 'c1', eventId: 'given', occurredAt: at('11:30') }];

    const result = solve(fixture);
    expect(['optimal', 'feasible']).toContain(result.status);
    expect(result.unresolved).toEqual([]);
    expect(result.assignments.map(({ obligationId }) => obligationId).sort()).toEqual(['a1', 'b1', 'b2', 'b3', 'b4']);
  });

  it.each([['a', 'b'], ['b', 'a']])('matches exhaustive gap scoring after actual doses with medication IDs %s/%s', (firstId, secondId) => {
    const a = medication(firstId, { requiredCount: 4, minIntervalMinutes: 240 });
    const b = medication(secondId, { requiredCount: 4, minIntervalMinutes: 240 });
    const from = (minutes: number) => at(String(Math.floor(minutes / 60)).padStart(2, '0') + ':'
      + String(minutes % 60).padStart(2, '0'));
    const previous = [[690, 930, 1170], [750, 990, 1320]];
    const fixture = input([a, b], [a, b].flatMap((med, index) => [
      dose(med, 1, { status: 'given' }),
      ...previous[index]!.map((minutes, ordinal) => dose(med, ordinal + 2, { currentPlannedAt: from(minutes) })),
    ]));
    fixture.day.medicationWindow = { start: '07:00', end: '22:00' };
    fixture.day.meetings = ['13:00', '14:30'].map((startTime, index) => ({
      id: 'meeting-' + index, meetingId: 'meeting-' + index, source: 'day',
      rules: { name: 'Example meeting ' + index, startTime, durationMinutes: 60 },
    }));
    fixture.actualAdministrations = [
      { obligationId: firstId + '1', occurredAt: at('07:15'), eventId: 'actual-a' },
      { obligationId: secondId + '1', occurredAt: at('08:30'), eventId: 'actual-b' },
    ];

    const candidates = Array.from({ length: 28 }, (_, index) => 510 + index * 30)
      .filter((time) => ![780, 810, 870, 900].includes(time));
    const triples = [435, 510].map((actual) => {
      const plans: number[][] = [];
      for (const first of candidates) for (const second of candidates) for (const third of candidates) {
        if (first - actual >= 240 && second - first >= 240 && third - second >= 240) plans.push([first, second, third]);
      }
      return plans;
    });
    const scores = triples[0]!.flatMap((muscle) => triples[1]!.map((hydro) => {
      const times = [510, ...[...muscle, ...hydro].sort((x, y) => x - y)];
      const spread = times.slice(1).reduce((sum, time, index) => sum + (time - times[index]! - 135) ** 2, 0)
        + (1320 - times.at(-1)!) ** 2;
      const movement = [muscle, hydro].reduce((sum, plan, group) =>
        sum + plan.reduce((cost, time, index) => cost + Math.abs(time - previous[group]![index]!), 0), 0);
      return { spread, movement };
    })).sort((x, y) => x.spread - y.spread || x.movement - y.movement);
    expect(scores).toHaveLength(517);
    const result = solve(fixture);
    expect(['optimal', 'feasible']).toContain(result.status);
    expect(result.objective).toEqual({ spreadSquaredMinutes: scores[0]!.spread, movementMinutes: scores[0]!.movement });
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([
      '11:30', '14:00', '16:00', '18:00', '20:00', '22:00',
    ].map((time) => at(time)));
  });

  it('keeps the midpoint for one dose with no actual and targets the end after an actual', () => {
    const a = medication('a', { requiredCount: 2 });
    const fixture = input([a], [dose(a, 1, { status: 'given' }), dose(a, 2)]);
    expect(solve(fixture)).toMatchObject({ assignments: [{ scheduledAt: at('09:00') }] });
    fixture.actualAdministrations = [{ obligationId: 'a1', occurredAt: at('08:30'), eventId: 'given' }];
    expect(solve(fixture)).toMatchObject({ assignments: [{ scheduledAt: at('10:00') }] });
  });

  it('scores an exact off-grid actual even when the saved resume time is later', () => {
    const a = medication('a', { requiredCount: 3 });
    const fixture = input([a], [dose(a, 1, { status: 'given' }), dose(a, 2), dose(a, 3)]);
    fixture.day.medicationWindow.end = '12:00';
    fixture.day.scheduleFrom = at('09:03');
    const actual = date + 'T08:17:01.123Z';
    fixture.actualAdministrations = [{ obligationId: 'a1', occurredAt: actual, eventId: 'given' }];
    const result = solve(fixture);
    const gap = (Date.parse(at('12:00')) - Date.parse(actual)) / 120_000;
    const firstGap = (Date.parse(at('10:00')) - Date.parse(actual)) / 60_000;
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([at('10:00'), at('12:00')]);
    expect(result.objective?.spreadSquaredMinutes).toBeCloseTo((firstGap - gap) ** 2 + (120 - gap) ** 2);
  });

  it('ignores previous and future dose and meeting context, including a prior DST gap', () => {
    const a = medication('a', { dailyMaximum: 1, maxIntervalMinutes: 30 });
    const fixture = input([a]);
    Object.assign(fixture.day, { date: '2026-03-09', timezone: 'America/Los_Angeles' });
    const expected = solve(fixture);
    expect(expected).toMatchObject({ status: 'optimal', assignments: [{ obligationId: 'a1' }], carryForward: [] });
    fixture.neighbors = [
      { ...fixture.day, id: 'prior', date: '2026-03-08', obligations: [dose(a, 1, { id: 'delayed', status: 'delayed' })], meetings: [
        { id: 'gap', meetingId: 'gap', source: 'day', rules: { name: 'Gap meeting', startTime: '02:30', durationMinutes: 1800 } },
      ] },
      { ...fixture.day, id: 'future', date: '2026-03-10', obligations: [dose(a, 1, { id: 'future-dose', currentPlannedAt: at('09:00', '2026-03-10') })] },
    ];
    expect(solve(fixture)).toEqual(expected);
    fixture.day.date = '2026-03-08';
    fixture.day.meetings = fixture.neighbors[0]!.meetings;
    expect(solve(fixture)).toMatchObject({ status: 'context-required', conflicts: [expect.objectContaining({ ruleId: 'meeting' })] });
  });

  it('spreads four doses by elapsed time even with meetings and previously compressed slots', () => {
    const a = medication('a', { requiredCount: 4 });
    const previous = ['07:00', '11:30', '17:30', '22:00'];
    const fixture = input([a], previous.map((time, index) => dose(a, index + 1, { currentPlannedAt: at(time) })));
    fixture.day.medicationWindow = { start: '07:00', end: '22:00' };
    fixture.day.meetings = ['13:00', '14:30'].map((startTime, index) => ({
      id: 'meeting-' + index, meetingId: 'meeting-' + index, source: 'day',
      rules: { name: 'Example meeting ' + index, startTime, durationMinutes: 60 },
    }));
    const result = solve(fixture);
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual(['07:00', '12:00', '17:00', '22:00'].map((time) => at(time)));
    expect(result).toMatchObject({ status: 'optimal', objective: { spreadSquaredMinutes: 0, movementMinutes: 60 } });
  });

  it('uses half-open non-grid meetings and inclusive window endpoints in elapsed time', async () => {
    const a = medication('a', { requiredCount: 3, allowedWindows: [{ start: '08:00', end: '10:00' }] });
    const fixture = input([a], [dose(a), dose(a, 2), dose(a, 3)]);
    fixture.day.meetings = [{ id: 'm', meetingId: 'm', source: 'day',
      rules: { name: 'Meeting', startTime: '08:17', durationMinutes: 43 } }];
    const result = await solve(fixture);
    expect(result).toMatchObject({ status: 'optimal', inputVersion: 4, optimalityProven: true });
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([at('08:00'), at('09:00'), at('10:00')]);
    expect(result.objective?.spreadSquaredMinutes).toBe(0);
    fixture.day.obligations[0]!.pinnedAt = at('09:00');
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: expect.arrayContaining([
      expect.objectContaining({ obligationId: 'a1', scheduledAt: at('09:00') }),
    ]) });
    fixture.day.meetings[0]!.rules.durationMinutes = 53;
    expect(solve(fixture)).toMatchObject({ status: 'infeasible' });
    fixture.day.obligations[0]!.pinnedAt = null;
    const blocked = solve(fixture);
    expect(blocked.objective?.spreadSquaredMinutes).toBe(1800);
    expect(blocked.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([at('08:00'), at('09:30'), at('10:00')]);
  });

  it('balances the other gaps when fixed endpoints and a meeting force one long gap', () => {
    const a = medication('a', { requiredCount: 4, fixedTimes: ['07:00', '14:30'] });
    const fixture = input([a], [dose(a), dose(a, 2), dose(a, 3), dose(a, 4)]);
    fixture.day.medicationWindow = { start: '07:00', end: '14:30' };
    fixture.day.meetings = [{ id: 'meeting', meetingId: 'meeting', source: 'day',
      rules: { name: 'Example meeting', startTime: '07:30', durationMinutes: 180 } }];
    const result = solve(fixture);
    expect(result.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual(['07:00', '10:30', '12:30', '14:30'].map((time) => at(time)));
    expect(result.objective?.spreadSquaredMinutes).toBe(5400);
  });

  it('matches an independent exhaustive objective oracle, including coadministration and movement', async () => {
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 30 }, at('08:00'));
    const b = medication('b', { allowedWindows: [{ start: '08:30', end: '09:00' }] });
    const c = medication('c', { fixedTimes: ['09:00'] });
    const fixture = input([a, b, c], [
      dose(a, 1, { currentPlannedAt: at('10:00') }), dose(a, 2, { currentPlannedAt: at('08:00') }),
      dose(b, 1, { currentPlannedAt: at('09:00') }), dose(c),
    ]);
    const candidates = [0, 30, 60, 90, 120];
    const scores: { spread: number; movement: number }[] = [];
    for (const first of candidates) for (const second of candidates) for (const third of [30, 60]) {
      if (Math.abs(first - second) < 30) continue;
      const sorted = [first, second, third, 60].sort((x, y) => x - y);
      const spread = sorted.slice(1).reduce((sum, slot, index) => sum + (slot - sorted[index]! - 40) ** 2, 0)
        + sorted[0]! ** 2 + (120 - sorted[3]!) ** 2;
      scores.push({ spread,
        movement: 120 - first + second + 60 - third });
    }
    scores.sort((x, y) => x.spread - y.spread || x.movement - y.movement);
    const result = await solve(fixture);
    expect(result).toMatchObject({ status: 'optimal', objective: {
      spreadSquaredMinutes: scores[0]!.spread, movementMinutes: scores[0]!.movement,
    } });
    expect(result.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ obligationId: 'a1', scheduledAt: at('10:00') }),
      expect.objectContaining({ obligationId: 'a2', scheduledAt: at('08:00') }),
    ]));
    const colocated = input([medication('a', { fixedTimes: ['08:00'] }), medication('b', { fixedTimes: ['08:00'] })]);
    expect(await solve(colocated)).toMatchObject({ status: 'optimal', objective: { spreadSquaredMinutes: 28800 } });
    expect(result).toEqual(await solve({ ...fixture, day: { ...fixture.day, obligations: fixture.day.obligations.toReversed() } }));
  });

  it.each([false, true].flatMap((actual) => ['open', 'meeting', 'window-and-pin'].map((variant) => ({ actual, variant }))))(
    'matches a small exhaustive gap oracle with actual=$actual and $variant', ({ actual, variant }) => {
      const anchor = actual ? date + 'T08:07:01.234Z' : null;
      const start = Date.parse(at('08:00'));
      const from = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
      const anchorMinutes = anchor ? (Date.parse(anchor) - start) / 60_000 : -Infinity;
      const limited = variant === 'window-and-pin';
      const a = medication('a', { requiredCount: actual ? 3 : 2, minIntervalMinutes: 30,
        allowedWindows: limited ? [{ start: '08:00', end: '10:00' }] : [] });
      const b = medication('b');
      const fixture = input([a, b], [
        dose(a, 1, { currentPlannedAt: from(150) }), dose(a, 2, { currentPlannedAt: from(0) }),
        dose(b, 1, { currentPlannedAt: from(90), pinnedAt: limited ? from(90) : null }),
      ]);
      fixture.day.medicationWindow.end = '10:30';
      if (anchor) {
        fixture.day.obligations.push(dose(a, 3, { status: 'given' }));
        fixture.actualAdministrations = [{ obligationId: 'a3', occurredAt: anchor, eventId: 'given' }];
      }
      if (variant === 'meeting') fixture.day.meetings = [{ id: 'm', meetingId: 'm', source: 'day',
        rules: { name: 'Example meeting', startTime: '09:30', durationMinutes: 30 } }];

      const candidates = [0, 30, 60, 90, 120, 150].filter((slot) => slot >= anchorMinutes && (variant !== 'meeting' || slot !== 90));
      const gap = actual ? (150 - anchorMinutes) / 3 : 75;
      const scores: { spread: number; movement: number }[] = [];
      for (const first of candidates) for (const second of candidates) for (const third of candidates) {
        if (Math.abs(first - second) < 30 || Math.min(first, second) - anchorMinutes < 30
          || (limited && (first > 120 || second > 120 || third !== 90))) continue;
        const sorted = [first, second, third].sort((x, y) => x - y);
        const sequence = actual ? [anchorMinutes, ...sorted] : sorted;
        const spread = sequence.slice(1).reduce((sum, slot, index) => sum + (slot - sequence[index]! - gap) ** 2, 0)
          + (actual ? 0 : sorted[0]! ** 2) + (150 - sorted[2]!) ** 2;
        scores.push({ spread, movement: 150 - first + second + Math.abs(90 - third) });
      }
      scores.sort((x, y) => x.spread - y.spread || x.movement - y.movement);
      const result = solve(fixture);
      expect(result.status).toBe('optimal');
      expect(result.objective?.spreadSquaredMinutes).toBeCloseTo(scores[0]!.spread);
      expect(result.objective?.movementMinutes).toBe(scores[0]!.movement);
    },
  );

  it('enforces exact pins, fixed slot count, rules in both directions and empty intersections', async () => {
    const a = medication('a', { fixedTimes: ['08:30'], separations: [{ medicationId: 'b', minimumMinutes: 15 }] });
    const b = medication('b', { fixedTimes: ['09:00'], separations: [{ medicationId: 'a', minimumMinutes: 31 }] });
    expect(await solve(input([a, b]))).toMatchObject({ status: 'infeasible', conflicts: expect.arrayContaining([
      expect.objectContaining({ ruleId: 'pair-separation' }),
    ]) });
    const out = medication('a', { allowedWindows: [{ start: '11:00', end: '12:00' }] });
    expect(await solve(input([out]))).toMatchObject({ status: 'infeasible', conflicts: expect.arrayContaining([
      expect.objectContaining({ ruleId: 'medication-window' }),
    ]) });
    const impossible = input([a], [dose(a, 1, { pinnedAt: at('10:00') })]);
    expect(await solve(impossible)).toMatchObject({ status: 'infeasible', conflicts: expect.arrayContaining([
      expect.objectContaining({ ruleId: 'fixed-time' }),
    ]) });
    expect(await solve(input([a], [dose(a, 1, { pinnedAt: at('08:30') })]))).toMatchObject({ status: 'optimal' });
    expect(await solve(input([a], []))).toMatchObject({ status: 'infeasible', conflicts: expect.arrayContaining([
      expect.objectContaining({ ruleId: 'required-count' }),
    ]) });
  });

  it('omits spring gaps, distinguishes repeated offsets and uses elapsed spacing', async () => {
    const spring = input([medication('a', { fixedTimes: ['02:30'] })]);
    Object.assign(spring.day, { date: '2026-03-08', timezone: 'America/Los_Angeles', medicationWindow: { start: '01:00', end: '04:00' } });
    expect(await solve(spring)).toMatchObject({ status: 'infeasible' });
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 60, maxIntervalMinutes: 60 }, '2026-11-01T07:00:00Z');
    const fall = input([a], [dose(a, 1, { pinnedAt: '2026-11-01T08:30:00Z' }), dose(a, 2, { pinnedAt: '2026-11-01T09:30:00Z' })]);
    Object.assign(fall.day, { date: '2026-11-01', timezone: 'America/Los_Angeles', medicationWindow: { start: '01:00', end: '02:00' } });
    expect((await solve(fall)).assignments).toMatchObject([
      { localTime: '01:30', offset: '-07:00' }, { localTime: '01:30', offset: '-08:00' },
    ]);
  });

  it.each([
    ['2026-03-08', '01:30', '02:30', '09:30:00Z', '09:30:00Z', '09:59:59.999Z'],
    ['2026-11-01', '01:10', '01:30', '08:30:00Z', '08:10:00Z', '08:30:00Z'],
    ['2026-11-01', '01:10', '01:30', '09:30:00Z', '09:10:00Z', '09:30:00Z'],
    ['2026-11-01', '00:30', '02:30', '08:30:00Z', '07:30:00Z', '10:30:00Z'],
  ])('uses the continuous allowed interval across clock changes (%s, %s–%s, %s)',
    (date, start, end, scheduled, open, close) => {
      const day = { date, timezone: 'America/Los_Angeles', medicationWindow: { start, end } };
      const instant = (time: string) => Date.parse(`${date}T${time}`);
      expect(effectiveMedicationWindow(day, [{ start: '00:00', end: '22:00' }], instant(scheduled)))
        .toEqual({ start: instant(open), end: instant(close) });
    });

  it('uses exact given times on the selected date and ignores legacy regimen starts', () => {
    const a = medication('a', { requiredCount: 2, minIntervalMinutes: 60, maxIntervalMinutes: 90 }, at('12:00'));
    const fixture = input([a], [dose(a), dose(a, 2, { status: 'given' })]);
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: at('09:00') }] });
    fixture.actualAdministrations = [{ obligationId: 'a2', occurredAt: '2035-01-02T08:17:01Z', eventId: 'same-day' }];
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: at('09:30') }] });

    fixture.day.obligations[0]!.pinnedAt = at('10:00');
    expect(solve(fixture)).toMatchObject({ status: 'infeasible', conflicts: expect.arrayContaining([
      expect.objectContaining({ ruleId: 'maximum-interval' }),
    ]) });
    fixture.day.obligations[0]!.pinnedAt = null;
    fixture.actualAdministrations = [{ obligationId: 'a2', occurredAt: at('23:45', '2035-01-01'), eventId: 'other-date' }];
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: at('09:00') }] });
  });

  it('preserves resolved doses and reports exact deviations only for the selected day', async () => {
    const a = medication('a', { requiredCount: 2, dailyMaximum: 2, fixedTimes: ['08:00'] });
    const fixture = input([a], [dose(a, 1, { status: 'given', currentPlannedAt: at('08:00') }),
      dose(a, 2, { status: 'refused' }), dose(a, 3, { status: 'cancelled' })]);
    fixture.neighbors = ['2034-12-31', '2035-01-01'].map((day, i) => ({ ...fixture.day, id: day, date: day,
      obligations: [dose(a, 1, { id: 'other-' + i, status: 'given' })] }));
    fixture.actualAdministrations = ['a1', 'other-0', 'other-1'].map((obligationId) => ({
      eventId: obligationId, obligationId, occurredAt: at('08:17'),
    }));
    expect(await solve(fixture)).toMatchObject({ status: 'optimal', assignments: [], discrepancies: [expect.objectContaining({ ruleId: 'fixed-time' })] });
    expect(await solve(input([], []))).toMatchObject({ status: 'optimal', assignments: [], unresolved: [] });
  });

  it('ignores the clock for full-day generation and checks actual window endpoints at exact precision', () => {
    const a = medication('a', { requiredCount: 2, allowedWindows: [{ start: '08:00', end: '09:00' }] });
    const fixture = input([a], [dose(a), dose(a, 2, { status: 'given' })]);
    fixture.now = date + 'T08:30:01Z';
    expect(solve(fixture)).toMatchObject({ status: 'optimal', assignments: [{ scheduledAt: at('09:00') }] });
    fixture.actualAdministrations = [{ eventId: 'e', obligationId: 'a2', occurredAt: date + 'T09:00:01Z' }];
    expect(solve(fixture)).toMatchObject({ status: 'infeasible', assignments: [],
      discrepancies: expect.arrayContaining([expect.objectContaining({ ruleId: 'medication-window' })]) });
  });

  it('returns search-limit or a truthful incumbent when a deterministic work budget runs out', async () => {
    const fixture = input([medication('a'), medication('b'), medication('c')]);
    expect(await solve({ ...fixture, searchLimit: 0 })).toMatchObject({ status: 'search-limit', optimalityProven: false, assignments: [] });
    expect(await solve({ ...fixture, searchLimit: 6 })).toMatchObject({ status: 'feasible', optimalityProven: false });
  });

  it('reports improved incumbents so a timed-out worker can keep the best plan found', () => {
    const a = medication('a');
    const b = medication('b');
    const c = medication('c');
    const fixture = input([a, b, c], [dose(a), dose(b), dose(c, 1, { pinnedAt: at('08:00') })]);
    const reported: { spreadSquaredMinutes: number; movementMinutes: number }[] = [];
    const result = searchSchedule(fixture, () => false, (incumbent) => reported.push(incumbent.objective!));
    expect(reported.length).toBeGreaterThan(1);
    expect(reported.at(-1)).toEqual(result.objective);
    expect(reported.slice(1).every((current, index) => {
      const previous = reported[index]!;
      return current.spreadSquaredMinutes < previous.spreadSquaredMinutes
        || (current.spreadSquaredMinutes === previous.spreadSquaredMinutes && current.movementMinutes < previous.movementMinutes);
    })).toBe(true);
  });
});

describe('scheduling rule wording', () => {
  const named = (id: string, edit: Partial<MedicationInput> = {}) => medication(id, { name: 'Gabapentin', ...edit });
  const day = (medications = [named('g')], obligations = medications.map((med) => dose(med)), edit: Partial<ScheduleInput['day']> = {}) => {
    const fixture = input(medications, obligations);
    Object.assign(fixture.day, { medicationWindow: { start: '08:00', end: '22:00' }, ...edit });
    return fixture;
  };
  const times = (count: number, edit: Partial<MedicationInput>, extra: Partial<ScheduleInput['day']> = {}) => {
    const med = named('g', { requiredCount: count, ...edit });
    return day([med], Array.from({ length: count }, (_, index) => dose(med, index + 1)), extra);
  };
  const morning = named('g', { allowedWindows: [{ start: '08:00', end: '09:30' }] });
  const aspirin = medication('a', { name: 'Aspirin', allowedWindows: [{ start: '09:00', end: '09:30' }],
    separations: [{ medicationId: 'g', minimumMinutes: 120 }] });
  const extra = named('g', { requiredCount: 2, dailyMaximum: 1 });
  const spread = { requiredCount: 2, maxIntervalMinutes: 60, fixedTimes: ['08:00', '20:00'] };

  it.each<[string, ScheduleInput, string]>([
    ['minimum-interval', times(3, { minIntervalMinutes: 240 }, { scheduleFrom: at('16:00') }),
      'Gabapentin needs 4 h between doses. 1 dose can’t fit before 10:00 PM.'],
    ['past-slot', day([morning], undefined, { scheduleFrom: at('19:30') }),
      'Gabapentin has no time left. Planning starts at 7:30 PM, and it can only be taken 8:00 AM–9:30 AM.'],
    ['past-slot', day(undefined, undefined, { scheduleFrom: at('23:00') }),
      'Gabapentin has no time left. Planning starts at 11:00 PM, and this day ends at 10:00 PM.'],
    ['medication-window', day([named('g', { allowedWindows: [{ start: '05:00', end: '06:00' }] })]),
      'Gabapentin can only be taken 5:00 AM–6:00 AM. 1 dose can’t fit then.'],
    ['meeting', day([morning], undefined, { meetings: [{ id: 'm', meetingId: 'm', source: 'day',
      rules: { name: 'Group therapy', startTime: '08:00', durationMinutes: 180 } }] }),
    'Gabapentin can’t be taken during Group therapy, and no other time is open before 9:30 AM.'],
    ['fixed-time', day([named('g', { fixedTimes: ['09:00'] })], undefined, { scheduleFrom: at('12:00') }),
      'Gabapentin must be taken at 9:00 AM, and not every time can be used. Planning starts at 12:00 PM.'],
    ['pinned-time', day([morning], [dose(morning, 1, { pinnedAt: at('12:00') })]),
      'Gabapentin dose 1 is pinned at 12:00 PM, which its other rules don’t allow.'],
    ['required-count', day([named('g', { requiredCount: 2 })]), 'Gabapentin needs 2 doses a day, but this day has 1.'],
    ['daily-maximum', day([extra], [dose(extra), dose(extra, 2)]),
      'Gabapentin allows at most 1 dose a day, and 2 are due or recorded.'],
    ['maximum-interval', times(2, spread), 'Gabapentin allows at most 1 h between doses, and they can’t be planned that close together.'],
    ['pair-separation', day([aspirin, named('g', { allowedWindows: [{ start: '09:00', end: '10:00' }] })]),
      'Aspirin and Gabapentin must be 2 h apart, and they can’t both fit before 9:30 AM.'],
    ['clinic-window', day(undefined, undefined, { medicationWindow: { start: '08:10', end: '08:20' } }),
      'No half-hour time for Gabapentin falls between 8:10 AM and 8:20 AM.'],
  ])('names the medication and limit for %s', (ruleId, fixture, message) => {
    expect(solve(fixture).conflicts).toContainEqual(expect.objectContaining({ ruleId, message }));
  });

  it.each<[string, Partial<MedicationInput>, [string, string], Partial<ScheduleInput['day']>, string]>([
    ['past-slot', { requiredCount: 2 }, ['22:15', '22:20'], {},
      'Gabapentin has no time left. Planning starts at 10:15 PM, and this day ends at 10:00 PM.'],
    ['minimum-interval', { requiredCount: 3, minIntervalMinutes: 240 }, ['12:00', '13:00'],
      { medicationWindow: { start: '08:00', end: '18:00' } }, 'Gabapentin needs 4 h between doses. 1 dose can’t fit before 6:00 PM.'],
  ])('uses the medication’s own recorded dose as the start in a full-day retry: %s', (ruleId, edit, [own, later], extra, message) => {
    const med = named('g', edit);
    const other = medication('h');
    const doses = Array.from({ length: med.rules.requiredCount }, (_, index) =>
      dose(med, index + 1, index ? {} : { status: 'given' }));
    const fixture = day([med, other], [...doses, dose(other, 1, { status: 'given' })], extra);
    fixture.actualAdministrations = [['g1', own], ['h1', later]]
      .map(([obligationId, time]) => ({ obligationId: obligationId!, eventId: obligationId!, occurredAt: at(time!) }));
    expect(solve(fixture).conflicts).toContainEqual(expect.objectContaining({ ruleId, message }));
  });

  // The first dose was recorded under stricter rules than the medication has now.
  const stricter = (snapshot: Partial<MedicationInput>, current: Partial<MedicationInput> = {}, other = medication('h')) => {
    const med = named('g', { requiredCount: 2, ...current });
    const recorded = named('g', { requiredCount: 2, ...current, ...snapshot });
    const fixture = day([med, other], [dose(recorded, 1, { status: 'given' }), dose(med, 2), dose(other)]);
    fixture.actualAdministrations = [{ obligationId: 'g1', eventId: 'e', occurredAt: at('11:00') }];
    return fixture;
  };

  it.each<[string, ScheduleInput, string]>([
    ['minimum-interval', stricter({ minIntervalMinutes: 720 }),
      'Gabapentin needs 12 h between doses. 1 dose can’t fit before 10:00 PM.'],
    ['maximum-interval', stricter({ maxIntervalMinutes: 60 }, { fixedTimes: ['20:00'] }),
      'Gabapentin allows at most 1 h between doses, and they can’t be planned that close together.'],
    ['pair-separation', stricter({ separations: [{ medicationId: 'h', minimumMinutes: 720 }] }, { requiredCount: 2 },
      medication('h', { name: 'Aspirin' })), 'Gabapentin and Aspirin must be 12 h apart, and they can’t both fit before 10:00 PM.'],
  ])('cites the limit kept on the recorded dose for %s', (ruleId, fixture, message) => {
    expect(solve(fixture).conflicts).toContainEqual(expect.objectContaining({ ruleId, message }));
  });

  it.each<[string, Partial<MedicationInput>, string]>([
    ['minimum-interval', { minIntervalMinutes: 240 }, 'Recorded Gabapentin doses are less than 4 h apart.'],
    ['maximum-interval', { maxIntervalMinutes: 30 }, 'Gabapentin doses are more than 30 min apart.'],
    ['pair-separation', { separations: [{ medicationId: 'h', minimumMinutes: 120 }] },
      'Recorded Gabapentin and Aspirin doses are less than 2 h apart.'],
  ])('describes recorded doses by their own limit for %s', (ruleId, snapshot, message) => {
    const med = named('g', { requiredCount: 2 });
    const recorded = named('g', { requiredCount: 2, ...snapshot });
    const other = medication('h', { name: 'Aspirin' });
    const fixture = day([med, other], [dose(recorded, 1, { status: 'given' }), dose(recorded, 2, { status: 'given' }),
      dose(other, 1, { status: 'given' })]);
    fixture.actualAdministrations = [['g1', '09:00'], ['g2', '10:00'], ['h1', '10:30']]
      .map(([obligationId, time]) => ({ obligationId: obligationId!, eventId: obligationId!, occurredAt: at(time!) }));
    expect(solve(fixture).discrepancies).toContainEqual(expect.objectContaining({ ruleId, message }));
  });

  const explain = (fixture: ScheduleInput, ruleId: ScheduleIssue['ruleId'], from: string) => explainConflict({
    day: fixture.day, calendar: buildCalendar(fixture), earliestFor: () => Date.parse(at(from)), anchors: [],
    selectedIds: new Set(fixture.day.obligations.map(({ id }) => id)),
  }, { ruleId, medicationIds: ['g'], obligationIds: ['g1'], message: 'generic' });

  it('blames the end of the day, not the medication window, once the day is over', () => {
    expect(explain(day([morning]), 'past-slot', '23:00'))
      .toBe('Gabapentin has no time left. Planning starts at 11:00 PM, and this day ends at 10:00 PM.');
  });

  it('words a single dose without an allowed window', () => {
    expect(explain(day(), 'medication-window', '08:00')).toBe('1 dose of Gabapentin can’t fit before 10:00 PM.');
    expect(explain(day([named('g', { minIntervalMinutes: 240 })]), 'minimum-interval', '08:00'))
      .toBe('Gabapentin needs 4 h between doses. 1 dose can’t fit before 10:00 PM.');
  });

  it('does not call a passed time the cause while a later one is open', () => {
    const med = named('g', { requiredCount: 2, minIntervalMinutes: 420 });
    const fixture = day([med], [dose(med, 1, { status: 'given' }), dose(med, 2)]);
    fixture.actualAdministrations = [{ obligationId: 'g1', eventId: 'e', occurredAt: at('17:00') }];
    expect(solve(fixture).conflicts.map(({ ruleId }) => ruleId)).toEqual(['minimum-interval']);
  });

  it('keeps wording that names no medication', () => {
    expect(solve({ ...day(), searchLimit: 0 }).conflicts).toMatchObject([
      { ruleId: 'search-budget', message: 'The search budget expired before the solver could prove the result.' },
    ]);
  });

  it('describes recorded doses that differ from the rules', () => {
    const med = named('g', { requiredCount: 2, minIntervalMinutes: 240 });
    const fixture = day([med], [dose(med, 1, { status: 'given' }), dose(med, 2, { status: 'given' })]);
    fixture.actualAdministrations = [['g1', '09:00'], ['g2', '10:00']]
      .map(([obligationId, time]) => ({ obligationId: obligationId!, eventId: obligationId!, occurredAt: at(time!) }));
    expect(solve(fixture).discrepancies).toContainEqual(expect.objectContaining({
      ruleId: 'minimum-interval', message: 'Recorded Gabapentin doses are less than 4 h apart.',
    }));
  });
});
