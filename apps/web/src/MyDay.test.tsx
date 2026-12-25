import type { MyDay as PatientDay, MyDayItem } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MyDay } from './MyDay';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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
  const medication = (id: string, name: string, time: string, status: 'pending' | 'delayed' | 'given'): Extract<MyDayItem, { kind: 'medication' }> => ({
    id, name, kind: 'medication', status, scheduledAt: `2026-11-24T${time}:00Z`,
    occurredAt: status === 'given' ? '2026-11-24T14:50:00Z' : null, windowEndAt: null,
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
      { ...medication('unscheduled-dose', 'Unscheduled medication', '15:30', 'given'), scheduledAt: null, occurredAt: null },
    ],
  };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(day)));
  await act(async () => { render(<MyDay />); });
  expect(screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent)).toEqual([
    'Next Medication', 'Next Event', 'Today’s schedule',
  ]);
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  const nextMeeting = within(screen.getByRole('region', { name: 'Next Event' }));
  expect(nextMedication.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent)).toEqual(['Upcoming dose']);
  expect(nextMeeting.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent)).toEqual(['Care team meeting']);
  const meetingTime = meetingAt === '15:05' ? '3:05 PM' : '3:10 PM';
  const meetingMetadata = nextMeeting.getByText(meetingTime).closest('p');
  expect(meetingMetadata?.textContent).toBe(meetingTime + ' · 15 min');
  expect(nextMeeting.getByText('15 min')).toBeTruthy();
  expect(nextMeeting.getByRole('heading', { name: 'Care team meeting' }).compareDocumentPosition(meetingMetadata!))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(nextMeeting.queryByText('Scheduled')).toBeNull();
  expect(nextMedication.getByText('Delayed')).toBeTruthy();
  expect(nextMedication.getByText('10 mg tablet · Take with food')).toBeTruthy();
  const schedule = within(screen.getByRole('region', { name: 'Today’s schedule' }));
  expect(schedule.getByText('2 of 4 given')).toBeTruthy();
  expect(schedule.getByRole('img', { name: /3 timed doses.*1 without a planned slot.*3 events/ })).toBeTruthy();
  expect(schedule.getByText('Now · 3:00 PM')).toBeTruthy();
  expect(schedule.queryByRole('button')).toBeNull();
  expect(within(schedule.getByRole('listitem', { name: 'Care team meeting' })).getByText(meetingTime)).toBeTruthy();
  const recorded = within(schedule.getByRole('listitem', { name: 'Recorded medication' }));
  const scheduledTime = recorded.getByText('3:01 PM');
  expect(scheduledTime.compareDocumentPosition(recorded.getByRole('heading'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(recorded.getByText('2:50 PM').closest('.status-tag')?.textContent).toBe('Given at 2:50 PM');
  const unscheduled = within(schedule.getByRole('listitem', { name: 'Unscheduled medication' }));
  expect(unscheduled.getByText('Unscheduled')).toBeTruthy();
  expect(unscheduled.getByText('Given')).toBeTruthy();
});

it('orders an unscheduled Given by its actual time without creating a planned slot', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T13:12:00Z'));
  const medication = {
    kind: 'medication', strengthForm: '', doseInstructions: '', windowEndAt: null,
  } as const;
  const day: PatientDay = { date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [
    { ...medication, id: 'early', name: 'Recorded early', status: 'given', scheduledAt: '2026-11-24T14:00:00Z',
      occurredAt: '2026-11-24T09:00:00Z' },
    { ...medication, id: 'next', name: 'Evening dose', status: 'pending', scheduledAt: '2026-11-24T21:00:00Z', occurredAt: null },
    { ...medication, id: 'given', name: 'Morning dose', status: 'given', scheduledAt: null, occurredAt: '2026-11-24T10:00:00Z' },
  ] };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(day)));
  await act(async () => { render(<MyDay />); });
  const schedule = within(screen.getByRole('region', { name: 'Today’s schedule' }));
  const given = schedule.getByRole('listitem', { name: 'Morning dose' });
  expect(within(given).getByText('Unscheduled')).toBeTruthy();
  expect(within(given).getByText('10:00 AM').closest('.status-tag')?.textContent).toBe('Given at 10:00 AM');
  expect(schedule.getByRole('img', { name: /2 timed doses.*1 without a planned slot/ })).toBeTruthy();
  const now = schedule.getByText('Now · 1:12 PM');
  expect(given.compareDocumentPosition(now)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(now.compareDocumentPosition(schedule.getByRole('listitem', { name: 'Recorded early' })))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('counts only eligible medications at the same instant and updates the countdown', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T13:12:00Z'));
  const dose = {
    kind: 'medication', scheduledAt: '2026-11-24T15:00:00Z', status: 'pending', strengthForm: '', doseInstructions: '',
    occurredAt: null, windowEndAt: null,
  } as const;
  const day: PatientDay = { date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [
    { ...dose, id: 'first', name: 'First dose' },
    { ...dose, id: 'same', name: 'Concurrent dose', scheduledAt: '2026-11-24T10:00:00-05:00', status: 'delayed' },
    { ...dose, id: 'closed', name: 'Closed dose', windowEndAt: '2026-11-24T13:00:00Z' },
    { ...dose, id: 'done', name: 'Resolved dose', status: 'refused' },
    { ...dose, id: 'other', name: 'Different instant', scheduledAt: '2026-11-24T15:00:30Z' },
    { kind: 'meeting', id: 'event', name: 'Event', scheduledAt: dose.scheduledAt, durationMinutes: 30 },
  ] };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(day)));
  await act(async () => { render(<MyDay />); });
  const hero = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(hero.getByRole('heading', { name: 'First dose' })).toBeTruthy();
  expect(hero.getByText('in 1 h 48 min')).toBeTruthy();
  expect(hero.getByText('+1 more at this time')).toBeTruthy();
  expect(screen.getByRole('listitem', { name: 'Concurrent dose' })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(hero.getByText('in 1 h 47 min')).toBeTruthy();
});

it('includes the clinic date for an unscheduled Given carried in from a different owner day', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T17:00:00Z'));
  const day: PatientDay = { date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'unavailable', items: [
    { id: 'carry', name: 'Carried medication', kind: 'medication', status: 'given', scheduledAt: null,
      occurredAt: '2026-11-24T08:00:00Z', ownerDate: '2026-11-23', windowEndAt: null, strengthForm: '', doseInstructions: '' },
  ] };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(day)));
  await act(async () => { render(<MyDay />); });
  const carried = within(screen.getByRole('listitem', { name: 'Carried medication' }));
  expect(carried.getByText('Unscheduled')).toBeTruthy();
  expect(carried.getByText('2026-11-24 12:00 AM -08:00').closest('.status-tag')?.textContent)
    .toBe('Given at 2026-11-24 12:00 AM -08:00');
});

it.each(['pending', 'delayed'] as const)('keeps an overdue %s dose on the rail only until resolved', async (status) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  const dose = (id: string, name: string, scheduledAt: string, doseStatus: 'pending' | 'delayed' | 'given'): MyDayItem => ({
    kind: 'medication', id, name, scheduledAt, status: doseStatus,
    strengthForm: '', doseInstructions: '', occurredAt: null, windowEndAt: null,
  });
  const overdue = dose('overdue', 'Overdue dose', '2026-11-24T14:00:00Z', status);
  const later = dose('later', 'Later dose', '2026-11-24T15:30:00Z', 'pending');
  const day: PatientDay = { date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [
    overdue,
    { kind: 'meeting', id: 'past', name: 'Past meeting', scheduledAt: '2026-11-24T14:30:00Z', durationMinutes: 10 },
    { kind: 'meeting', id: 'upcoming', name: 'Upcoming meeting', scheduledAt: '2026-11-24T15:15:00Z', durationMinutes: 10 },
    later,
  ] };
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(day))
    .mockResolvedValueOnce(Response.json({ ...day, items: [{ ...overdue, status: 'given' }, ...day.items.slice(1)] }));
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(nextMedication.getByRole('heading', { name: 'Later dose' })).toBeTruthy();
  const row = within(screen.getByRole('listitem', { name: 'Overdue dose' }));
  expect(row.getByText('2:00 PM')).toBeTruthy();
  expect(row.getByText('Not recorded yet — check in with staff')).toBeTruthy();
  if (status === 'delayed') expect(row.getByText('Delayed')).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Next Event' })).getByRole('heading', { name: 'Upcoming meeting' })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(nextMedication.getByRole('heading', { name: 'Later dose' })).toBeTruthy();
  expect(row.queryByText(/Not recorded yet/)).toBeNull();
  expect(row.getByText('Given')).toBeTruthy();
});

it('advances just after the due instant, then distinguishes none left from a closed window without fetching', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:05Z'));
  const dose = {
    kind: 'medication', name: 'Last dose', id: 'last', status: 'pending', strengthForm: '', doseInstructions: '',
    scheduledAt: '2026-11-24T15:00:10Z', windowEndAt: '2026-11-24T15:00:20Z', occurredAt: null,
  };
  const request = vi.fn(async () => Response.json({
    date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [
      { ...dose, id: 'missing', name: 'No time', scheduledAt: null, windowEndAt: null },
      dose,
    ],
  }));
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  const hero = within(screen.getByRole('region', { name: 'Next Medication' }));
  await act(() => vi.advanceTimersByTimeAsync(5000));
  const time = hero.getByRole('time');
  expect(time.textContent).toBe('3:00 PM');
  expect(time.compareDocumentPosition(hero.getByText('Last dose'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(hero.getByText('No upcoming medication today.')).toBeTruthy();
  const last = within(screen.getByRole('listitem', { name: 'Last dose' }));
  expect(last.getByText('Not recorded yet — check in with staff')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(9999));
  expect(hero.getByText('No upcoming medication today.')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(hero.getByText('Medication window closed.')).toBeTruthy();
  expect(last.getByText('Window closed at 3:00 PM')).toBeTruthy();
  expect(request).toHaveBeenCalledOnce();
});

it('shows the window closed after the last eligible instant and preserves the schedule', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-25T06:00:00Z'));
  const day = {
    date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'approved',
    items: [{ kind: 'medication', id: 'dose', name: 'Evening medication', scheduledAt: '2026-11-25T06:00:00Z',
      status: 'pending', strengthForm: '', doseInstructions: '', occurredAt: null, windowEndAt: '2026-11-25T06:00:00Z' },
    { kind: 'medication', id: 'later', name: 'Later medication', scheduledAt: '2026-11-25T06:30:00Z',
      status: 'pending', strengthForm: '', doseInstructions: '', occurredAt: null, windowEndAt: '2026-11-25T07:00:00Z' }],
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(day)));
  const opened = await act(async () => render(<MyDay />));
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(nextMedication.getByText('Evening medication')).toBeTruthy();
  expect(nextMedication.getByText('Due now')).toBeTruthy();
  expect(nextMedication.queryByText(/more at this time/)).toBeNull();
  expect(nextMedication.queryByText('Medication window closed.')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(nextMedication.getByText('Later medication')).toBeTruthy();
  expect(within(screen.getByRole('listitem', { name: 'Evening medication' })).getByText('Window closed at 10:00 PM')).toBeTruthy();
  opened.unmount();
  await act(async () => render(<MyDay />));
  expect(within(screen.getByRole('listitem', { name: 'Evening medication' })).getByText('Window closed at 10:00 PM')).toBeTruthy();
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
  const next = () => within(screen.getByRole('region', { name: 'Next Event' }));
  expect(next().getByText('Last meeting')).toBeTruthy();
  const nextMedication = within(screen.getByRole('region', { name: 'Next Medication' }));
  expect(nextMedication.getByText('No upcoming medication today.')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(next().getByText('No upcoming event today.')).toBeTruthy();
  expect(eventNames('Happening now')).toEqual(['Last meeting']);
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
  const row = within(within(schedule).getByRole('listitem', {
    name: 'Evening medication', description: 'Planned time · 11:35 PM Not recorded yet',
  }));
  expect(row.getByText('11:35 PM')).toBeTruthy();
  expect(row.getByText('Not recorded yet')).toBeTruthy();
  expect(row.queryByText('Scheduled')).toBeNull();
  await act(async () => finishRefresh(Response.json({ ...day, items: [{ ...dose, status: 'refused' }] })));
  expect(within(schedule).getByText('Refused')).toBeTruthy();
  expect(row.queryByText('Not recorded yet')).toBeNull();
});

it('keeps the existing time labels and subscriptions across an unchanged refresh', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  let day: PatientDay = {
    date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved',
    items: [{ kind: 'meeting', id: 'one', name: 'Care team meeting', scheduledAt: '2026-11-24T18:00:00Z', durationMinutes: 10 }],
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(day)));
  const from = vi.spyOn(Temporal.Instant, 'from');
  const subscribe = vi.spyOn(window, 'addEventListener');
  await act(async () => { render(<MyDay />); });
  const row = screen.getByRole('listitem', { name: 'Care team meeting' });
  expect(within(row).getByText('6:00 PM')).toBeTruthy();
  expect(from).toHaveBeenCalled();
  expect(subscribe.mock.calls.some(([type]) => type === 'focus')).toBe(true);
  from.mockClear();
  subscribe.mockClear();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(screen.getByRole('listitem', { name: 'Care team meeting' })).toBe(row);
  expect(from).not.toHaveBeenCalled();
  expect(subscribe.mock.calls.filter(([type]) => type === 'focus')).toHaveLength(0);
  expect(screen.queryByText(/Schedule updated at/)).toBeNull();

  day = { ...day, items: [{ ...day.items[0]!, name: 'Updated meeting' }] };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(screen.getByText(/Schedule updated at/)).toBeTruthy();
  from.mockClear();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(from).not.toHaveBeenCalled();
  expect(screen.getByText(/Schedule updated at/)).toBeTruthy();
});

it('allows retry when the day read stalls', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  const request = vi.fn<typeof fetch>()
    .mockImplementationOnce((_input, { signal } = {}) => new Promise<Response>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }))
    .mockResolvedValueOnce(Response.json({ date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'approved', items: [] }));
  vi.stubGlobal('fetch', request);
  await act(async () => { render(<MyDay />); });
  const refresh = screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' });
  expect(refresh.disabled).toBe(true);

  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(refresh.disabled).toBe(false);
  expect(screen.getByRole('alert').textContent).toContain('Use Refresh to retry.');

  await act(async () => { fireEvent.click(refresh); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('region', { name: 'Today’s schedule' })).toBeTruthy();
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

it('refreshes on changes and reconnect, keeping a clinic-local notice only for a visible same-day change', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  const connect = vi.fn(function () { return stream; });
  vi.stubGlobal('EventSource', connect);
  const day = {
    date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'approved',
    items: [{ kind: 'meeting', id: 'one', name: 'Example meeting', scheduledAt: '2026-11-24T18:00:00Z', durationMinutes: 10 }],
  };
  let response = day;
  const fetchDay = vi.fn(async () => Response.json(response));
  vi.stubGlobal('fetch', fetchDay);
  const { unmount } = await act(async () => render(<MyDay />));
  expect(connect).toHaveBeenCalledWith('/api/me/day/events');
  expect(screen.queryByText(/Schedule updated at/)).toBeNull();
  expect(fetchDay).not.toHaveBeenCalled();
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(fetchDay).toHaveBeenCalledTimes(1);

  response = { ...day, items: [{ ...day.items[0]!, id: 'replacement', scheduledAt: '2026-11-24T18:00:10Z' }] };
  await act(async () => { stream.dispatchEvent(new Event('changed')); });
  expect(screen.queryByText(/Schedule updated at/)).toBeNull();

  fetchDay.mockRejectedValueOnce(new Error('Connection interrupted'));
  await act(async () => { stream.dispatchEvent(new Event('changed')); });
  expect(screen.getByRole('alert').textContent).toContain('Use Refresh to retry');
  expect(screen.queryByRole('region', { name: 'Today’s schedule' })).toBeNull();

  vi.setSystemTime(new Date('2026-11-24T15:01:00Z'));
  response = { ...day, items: [{ ...day.items[0]!, name: 'Updated meeting' }] };
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(screen.getByRole('listitem', { name: 'Updated meeting' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('Schedule updated at 7:01 AM');

  vi.setSystemTime(new Date('2026-11-24T15:02:00Z'));
  await act(async () => { stream.dispatchEvent(new Event('changed')); });
  expect(screen.getByRole('status').textContent).toBe('Schedule updated at 7:01 AM');
  unmount();
  expect(stream.close).toHaveBeenCalledOnce();
});

it('ignores a late response after a newer live refresh and clears the notice on the next clinic day', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T23:59:00Z'));
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('EventSource', function () { return stream; });
  const day = (name: string, date = '2026-11-24'): PatientDay => ({
    date, timezone: 'UTC', scheduleStatus: 'approved',
    items: [{ kind: 'meeting', id: 'meeting', name, scheduledAt: date + 'T12:00:00Z', durationMinutes: 10 }],
  });
  let finishStale!: (response: Response) => void;
  const fetchDay = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(day('Initial')))
    .mockImplementationOnce(() => new Promise((resolve) => { finishStale = resolve; }))
    .mockResolvedValueOnce(Response.json(day('Latest')))
    .mockResolvedValueOnce(Response.json(day('Next day', '2026-11-25')));
  vi.stubGlobal('fetch', fetchDay);
  await act(async () => { render(<MyDay />); });
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  act(() => { stream.dispatchEvent(new Event('changed')); });
  const staleSignal = fetchDay.mock.calls[1]?.[1]?.signal;
  await act(async () => { stream.dispatchEvent(new Event('changed')); });
  expect(staleSignal?.aborted).toBe(true);
  expect(screen.getByRole('listitem', { name: 'Latest' })).toBeTruthy();
  await act(async () => { finishStale(Response.json(day('Stale'))); });
  expect(screen.queryByRole('listitem', { name: 'Stale' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Schedule updated at 11:59 PM');
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByRole('listitem', { name: 'Next day' })).toBeTruthy();
  expect(screen.queryByText(/Schedule updated at/)).toBeNull();
});

const event = (id: string, name: string, scheduledAt: string, durationMinutes: number): MyDayItem =>
  ({ kind: 'meeting', id, name, scheduledAt, durationMinutes });

const eventDay = (timezone: string, date: string, items: MyDayItem[]): PatientDay =>
  ({ date, timezone, scheduleStatus: 'approved', items });

const eventNames = (name: string) => within(screen.getByRole('region', { name }))
  .queryAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent);

it('shows an event from its start until its end as happening now, together with the next one', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T14:59:59Z'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(eventDay('UTC', '2026-11-24', [
    event('now', 'Morning group', '2026-11-24T15:00:00Z', 30),
    event('later', 'Lunch', '2026-11-24T17:00:00Z', 30),
  ]))));
  await act(async () => { render(<MyDay />); });
  expect(eventNames('Next Event')).toEqual(['Morning group']);
  expect(screen.queryByRole('region', { name: 'Happening now' })).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(1_001));
  expect(eventNames('Happening now')).toEqual(['Morning group']);
  expect(within(screen.getByRole('region', { name: 'Happening now' })).getByText('3:00 PM').closest('p')?.textContent)
    .toBe('3:00 PM · 30 min');
  expect(eventNames('Next Event')).toEqual(['Lunch']);

  await act(() => vi.advanceTimersByTimeAsync(30 * 60_000 - 2_000));
  expect(eventNames('Happening now')).toEqual(['Morning group']);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.queryByRole('region', { name: 'Happening now' })).toBeNull();
  expect(eventNames('Next Event')).toEqual(['Lunch']);
});

it('lists every overlapping event that is happening and every event that starts next', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:10:00Z'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(eventDay('UTC', '2026-11-24', [
    event('long', 'Open studio', '2026-11-24T14:00:00Z', 120),
    event('short', 'Care team meeting', '2026-11-24T15:00:00Z', 30),
    event('walk', 'Walking group', '2026-11-24T16:00:00Z', 30),
    event('art', 'Art group', '2026-11-24T16:00:00Z', 45),
    event('dinner', 'Dinner', '2026-11-24T18:00:00Z', 30),
  ]))));
  await act(async () => { render(<MyDay />); });
  expect(eventNames('Happening now')).toEqual(['Open studio', 'Care team meeting']);
  expect(eventNames('Next Event')).toEqual(['Walking group', 'Art group']);
});

it('says no more events are coming while the last one is still happening', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:10:00Z'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(eventDay('UTC', '2026-11-24', [
    event('now', 'Care team meeting', '2026-11-24T15:00:00Z', 30),
  ]))));
  await act(async () => { render(<MyDay />); });
  expect(eventNames('Happening now')).toEqual(['Care team meeting']);
  expect(within(screen.getByRole('region', { name: 'Next Event' })).getByText('No upcoming event today.')).toBeTruthy();
});

it('measures an event by elapsed time through the hour that repeats when clocks go back', async () => {
  vi.useFakeTimers();
  // 1:00 AM PDT is 08:00Z and 1:00 AM PST is 09:00Z.
  vi.setSystemTime(new Date('2026-11-01T08:45:00Z'));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(eventDay('America/Los_Angeles', '2026-11-01', [
    event('first', 'First round', '2026-11-01T08:30:00Z', 45),
    event('second', 'Second round', '2026-11-01T09:30:00Z', 45),
  ]))));
  await act(async () => { render(<MyDay />); });
  expect(eventNames('Happening now')).toEqual(['First round']);
  expect(within(screen.getByRole('region', { name: 'Happening now' })).getByText('1:30 AM -07:00')).toBeTruthy();
  expect(eventNames('Next Event')).toEqual(['Second round']);
  expect(within(screen.getByRole('region', { name: 'Next Event' })).getByText('1:30 AM -08:00')).toBeTruthy();

  // 09:15Z reads 1:15 AM again; the first event has ended and the second has not started.
  await act(() => vi.advanceTimersByTimeAsync(30 * 60_000 + 1));
  expect(screen.queryByRole('region', { name: 'Happening now' })).toBeNull();
  expect(eventNames('Next Event')).toEqual(['Second round']);
  await act(() => vi.advanceTimersByTimeAsync(15 * 60_000));
  expect(eventNames('Happening now')).toEqual(['Second round']);
});

const inReview = (items: MyDayItem[]): PatientDay => ({
  date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'unavailable', unavailableReason: 'staff-updating', items,
});
const delayedInReview: MyDayItem = {
  id: 'delayed', kind: 'medication', name: 'Delayed medication', status: 'delayed', scheduledAt: null,
  occurredAt: null, windowEndAt: null, strengthForm: '', doseInstructions: '',
};

it('keeps events and recorded doses beside a note while staff review the day', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'));
  const event = (id: string, name: string, time: string): MyDayItem => ({
    id, name, kind: 'meeting', durationMinutes: 30, scheduledAt: `2026-11-24T${time}:00Z`,
  });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(inReview([
    event('now', 'Current event', '14:45'), event('next', 'Later event', '16:00'), delayedInReview,
  ]))));
  await act(async () => { render(<MyDay />); });

  expect(screen.getByText('Staff are updating your medication times.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Next Medication' })).toBeNull();
  expect(screen.queryByText(/No upcoming medication|not available yet|window closed|Unscheduled|of \d+ given/i)).toBeNull();
  expect(within(screen.getByRole('region', { name: 'Happening now' })).getByRole('heading', { name: 'Current event' })).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Next Event' })).getByRole('heading', { name: 'Later event' })).toBeTruthy();
  const row = screen.getByRole('listitem', { name: 'Delayed medication' });
  expect(within(row).getByText('Delayed')).toBeTruthy();
  expect(row.textContent).not.toMatch(/\d:\d\d|Unscheduled|Planned time/);
  expect(row.getAttribute('aria-describedby')).toBe('unrecorded-delayed');
  expect(screen.queryByRole('img')).toBeNull();
});

it('adds no empty schedule or medication claim when a day in review has nothing to list', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(inReview([]))));
  render(<MyDay />);
  expect(await screen.findByText('Staff are updating your medication times.')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Next Event' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Today’s schedule' })).toBeNull();
  expect(screen.queryByText(/No items to display|medication today/)).toBeNull();
});

it('leaves a delayed dose’s withheld time out of the day overview', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(inReview([
    { ...delayedInReview, id: 'given', name: 'Given medication', status: 'given', scheduledAt: '2026-11-24T08:00:00Z',
      occurredAt: '2026-11-24T09:00:00Z' },
    delayedInReview,
  ]))));
  render(<MyDay />);
  const overview = await screen.findByRole('img');
  expect(overview.getAttribute('aria-label')).toMatch(/1 timed dose, .*0 without a planned slot/);
});

it('counts only genuinely unscheduled doses as unplanned on a day in another timezone', async () => {
  const given = { ...delayedInReview, status: 'given', occurredAt: '2026-11-24T09:00:00Z' } as const;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'unavailable', items: [
      { ...given, id: 'timed', name: 'Timed medication', scheduledAt: '2026-11-24T08:00:00Z' },
      { ...given, id: 'unscheduled', name: 'Unscheduled medication' },
      delayedInReview,
    ],
  } satisfies PatientDay)));
  render(<MyDay />);
  const overview = await screen.findByRole('img');
  expect(overview.getAttribute('aria-label')).toMatch(/1 timed dose, .*1 without a planned slot/);
});
