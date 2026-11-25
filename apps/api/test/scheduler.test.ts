import type { DoseObligation, MedicationInput, ScheduleInput } from '@medspread/contracts';
import { describe, expect, it } from 'vitest';

import { generateSchedule as solve } from '../src/scheduling/scheduler';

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
      { obligationId: 'b1', scheduledAt: at('13:30') },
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
    expect(blocked.objective?.spreadSquaredMinutes).toBe(900);
    expect(blocked.assignments.map(({ scheduledAt }) => scheduledAt)).toEqual([at('08:00'), at('09:30'), at('10:00')]);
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
      scores.push({ spread: sorted.reduce((sum, slot, index) => sum + (slot - 40 * index) ** 2, 0),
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
    expect(await solve(colocated)).toMatchObject({ status: 'optimal', objective: { spreadSquaredMinutes: 14400 } });
    expect(result).toEqual(await solve({ ...fixture, day: { ...fixture.day, obligations: fixture.day.obligations.toReversed() } }));
  });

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
});
