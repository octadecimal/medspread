import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { plannedTime, readableTimestamp } from './clinic-time';

const zone = 'America/Los_Angeles';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

it('drops seconds and the offset from a clinic-local timestamp', () => {
  expect(readableTimestamp('2026-12-24T03:25:11.417Z', zone)).toBe('Dec 23, 7:25 PM');
});

it('names the year only when it is not the clinic’s current year', () => {
  expect(readableTimestamp('2025-12-24T03:25:00Z', zone)).toBe('Dec 23, 2025, 7:25 PM');
  // Still 2026 in the clinic while UTC has reached 2027.
  vi.setSystemTime(new Date('2027-01-01T02:00:00Z'));
  expect(readableTimestamp('2026-12-24T03:25:00Z', zone)).toBe('Dec 23, 7:25 PM');
});

it('shows the offset for both occurrences of a repeated local time only', () => {
  expect(readableTimestamp('2026-11-01T08:30:00Z', zone)).toBe('Nov 1, 1:30 AM -07:00');
  expect(readableTimestamp('2026-11-01T09:30:00Z', zone)).toBe('Nov 1, 1:30 AM -08:00');
  expect(readableTimestamp('2026-11-01T10:30:00Z', zone)).toBe('Nov 1, 2:30 AM');
});

it('keeps plain times around the spring clock change', () => {
  expect(readableTimestamp('2026-03-08T09:59:00Z', zone)).toBe('Mar 8, 1:59 AM');
  expect(readableTimestamp('2026-03-08T10:00:00Z', zone)).toBe('Mar 8, 3:00 AM');
});

it('adds the date to a planned time on another day', () => {
  expect(plannedTime('2026-11-25T17:00:00Z', '2026-11-25', zone)).toBe('9:00 AM');
  expect(plannedTime('2026-11-25T08:00:00Z', '2026-11-24', zone)).toBe('Nov 25, 12:00 AM');
  expect(plannedTime('2026-11-01T09:30:00Z', '2026-11-01', zone)).toBe('1:30 AM -08:00');
});
