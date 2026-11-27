import type { MyDay as PatientDay, MyDayItem } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MyDay } from './MyDay';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['15:05', '15:10'],
  ['15:10', '15:05'],
] as const)('shows the earliest eligible medication and meeting in separate cards (%s, %s)', async (medicationAt, meetingAt) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  const meeting = (id: string, name: string, time: string): MyDayItem => ({
    id, name, kind: 'meeting', durationMinutes: 15, scheduledAt: `2026-11-24T${time}:00Z`,
  });
  const medication = (id: string, name: string, time: string, status: 'pending' | 'delayed' | 'given'): MyDayItem => ({
    id, name, kind: 'medication', status, scheduledAt: `2026-11-24T${time}:00Z`,
    occurredAt: status === 'given' ? '2026-11-24T14:50:00Z' : null,
    strengthForm: '10 mg tablet', doseInstructions: 'Take with food',
  });
  const upcoming = [medication('next-dose', 'Upcoming dose', medicationAt, 'delayed'), meeting('next-meeting', 'Care team meeting', meetingAt)];
  if (meetingAt < medicationAt) upcoming.reverse();
  const day: PatientDay = {
    date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [
      meeting('earlier-meeting', 'Earlier meeting', '14:40'),
      medication('recorded-dose', 'Recorded medication', '15:01', 'given'),
      ...upcoming,
      meeting('later-meeting', 'Later meeting', '15:20'),
      medication('later-dose', 'Later medication', '15:30', 'pending'),
    ],
  };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(day)));
  await act(async () => { render(<MyDay />); });
  expect(screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent)).toEqual([
    'Next Medication', 'Next Meeting', 'Today’s schedule',
  ]);
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  const nextMeeting = within(screen.getByRole('region', { name: 'Next Meeting' }));
  expect(nextMedication.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent)).toEqual(['Upcoming dose']);
  expect(nextMeeting.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent)).toEqual(['Care team meeting']);
  const meetingTime = meetingAt === '15:05' ? '3:05 PM' : '3:10 PM';
  const meetingMetadata = nextMeeting.getByText(meetingTime).parentElement;
  expect(meetingMetadata?.textContent).toBe(meetingTime + ' · 15 min');
  expect(nextMeeting.getByRole('heading', { name: 'Care team meeting' }).compareDocumentPosition(meetingMetadata!))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(nextMeeting.queryByText('Scheduled')).toBeNull();
  expect(nextMedication.getByText('Delayed')).toBeTruthy();
  expect(nextMedication.getByText('10 mg tablet · Take with food')).toBeTruthy();
  expect(nextMeeting.getByText('Care team meeting').closest('.bg-indigo-50')).toBeNull();
  const schedule = within(screen.getByRole('region', { name: 'Today’s schedule' }));
  const scheduleMeeting = schedule.getByText('Care team meeting');
  expect(scheduleMeeting.closest('.bg-indigo-50')).toBe(schedule.getByRole('listitem', { name: 'Care team meeting' }));
  expect(scheduleMeeting.closest('.meeting-block')).toBeNull();
});

it('updates elapsed slots and replaces the open clinic day at midnight', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-25T07:58:45Z'));
  const request = vi.fn<typeof fetch>(async () => {
    const today = Date.now() < Date.parse('2026-11-25T08:00:00Z');
    return Response.json({
      date: today ? '2026-11-24' : '2026-11-25', timezone: 'America/Los_Angeles',
      scheduleStatus: 'approved', items: [{
        kind: 'meeting', id: 'meeting', durationMinutes: 10,
        name: today ? 'Last meeting' : 'New day meeting',
        scheduledAt: today ? '2026-11-25T07:59:00Z' : '2026-11-25T15:00:00Z',
      }],
    });
  });
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  const next = () => within(screen.getByRole('region', { name: 'Next Meeting' }));
  expect(next().getByText('Last meeting')).toBeTruthy();
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(nextMedication.getByText('No upcoming medication today.')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(next().getByText('No upcoming meeting today.')).toBeTruthy();
  expect(screen.getByText('Last meeting')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(next().getByText('New day meeting')).toBeTruthy();
  expect(screen.queryByText('Last meeting')).toBeNull();
});

it('keeps the same-day schedule visible while refreshing on focus', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-25T07:30:00Z'));
  let finishRefresh!: (value: Response) => void;
  const day = { date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'approved' };
  const dose = {
    kind: 'medication', id: 'dose', name: 'Evening medication', scheduledAt: '2026-11-25T07:35:00Z',
    status: 'pending', strengthForm: '', doseInstructions: '', occurredAt: null,
  };
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...day, items: [dose] }))
    .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  const schedule = screen.getByRole('region', { name: 'Today’s schedule' });
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(nextMedication.queryByText('Scheduled')).toBeNull();
  fireEvent(window, new Event('focus'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(within(schedule).getByText('Scheduled')).toBeTruthy();
  await act(async () => finishRefresh(Response.json({ ...day, items: [{ ...dose, status: 'refused' }] })));
  expect(within(schedule).getByText('Refused')).toBeTruthy();
});

it('uses the server’s clinic date when the browser clock is ahead', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-25T08:00:05Z'));
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'unavailable', items: [],
    }))
    .mockRejectedValue(new Error('Unexpected repeated request'));
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  expect(screen.getByText('Tuesday, November 24, 2026')).toBeTruthy();
  expect(screen.getAllByText('Your schedule is not available yet.')).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(1);
});
