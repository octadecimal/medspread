import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clinicTimestamp, onClinicDay, plannedTime } from './clinic-time';

const zone = 'America/Los_Angeles';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

it('drops seconds and the offset from a clinic-local timestamp', () => {
  expect(clinicTimestamp('2026-12-24T03:25:11.417Z', zone)).toBe('Dec 23, 7:25 PM');
});

it('names the year only when it is not the clinic’s current year', () => {
  expect(clinicTimestamp('2025-12-24T03:25:00Z', zone)).toBe('Dec 23, 2025, 7:25 PM');
  // Still 2026 in the clinic while UTC has reached 2027.
  vi.setSystemTime(new Date('2027-01-01T02:00:00Z'));
  expect(clinicTimestamp('2026-12-24T03:25:00Z', zone)).toBe('Dec 23, 7:25 PM');
});

it('shows the offset for both occurrences of a repeated local time only', () => {
  expect(clinicTimestamp('2026-11-01T08:30:00Z', zone)).toBe('Nov 1, 1:30 AM -07:00');
  expect(clinicTimestamp('2026-11-01T09:30:00Z', zone)).toBe('Nov 1, 1:30 AM -08:00');
  expect(clinicTimestamp('2026-11-01T10:30:00Z', zone)).toBe('Nov 1, 2:30 AM');
});

it('keeps plain times around the spring clock change', () => {
  expect(clinicTimestamp('2026-03-08T09:59:00Z', zone)).toBe('Mar 8, 1:59 AM');
  expect(clinicTimestamp('2026-03-08T10:00:00Z', zone)).toBe('Mar 8, 3:00 AM');
});

it('adds the date to a planned time on another day', () => {
  expect(plannedTime('2026-11-25T17:00:00Z', '2026-11-25', zone)).toBe('9:00 AM');
  expect(plannedTime('2026-11-25T08:00:00Z', '2026-11-24', zone)).toBe('Nov 25, 12:00 AM');
  expect(plannedTime('2026-11-01T09:30:00Z', '2026-11-01', zone)).toBe('1:30 AM -08:00');
});

it('keeps seconds and the offset for the administration history', () => {
  expect(clinicTimestamp('2026-12-24T03:25:11.417Z', zone, true)).toBe('2026-12-23 7:25:11.417 PM -08:00');
});

it.each([
  ['a 23-hour day', zone, '2026-03-08', '2026-03-08T08:00:00Z', '2026-03-09T07:00:00Z'],
  ['a 25-hour day', zone, '2026-11-01', '2026-11-01T07:00:00Z', '2026-11-02T08:00:00Z'],
  ['a skipped midnight', 'America/Havana', '2026-03-08', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
  ['a repeated midnight', 'America/Havana', '2026-11-01', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
])('bounds %s by instants', (_, timezone, date, start, end) => {
  const from = Date.parse(start);
  const until = Date.parse(end);
  expect([from - 1, from, until - 1, until].map((instant) => onClinicDay(instant, date, timezone)))
    .toEqual([false, true, true, false]);
});
