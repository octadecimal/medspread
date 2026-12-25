import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const date = '2026-11-24';
const timezone = 'America/Los_Angeles';
const session = {
  id: 'session', meetingId: 'meeting', date, timezone, name: 'Skills group', startTime: '09:00', durationMinutes: 45,
  participants: [{ assignmentId: 'ada', patientId: 'patient-ada', patientName: 'Ada Example', dayVersion: 4, attendance: null }],
};

it('opens the clinic group roster from Today and saves a participant outcome before changing dates', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, options) => {
    if (input === '/api/clinic-settings') return Response.json({ timezone });
    if (input === '/api/staff/groups?date=' + date) return Response.json([session]);
    if (input === '/api/staff/groups/assignments/ada/attendance') {
      const body = JSON.parse(String(options?.body));
      return Response.json({ status: body.status, version: body.expectedVersion + 1 });
    }
    return Response.json([]);
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Groups' }));
  await screen.findByRole('heading', { name: 'Groups' });
  const time = await screen.findByText('9:00 AM');
  expect(time.getAttribute('datetime')).toBe('09:00');
  expect(within(time.closest('summary')!).getByText('45 min')).toBeTruthy();
  await user.click(time);
  const outcome = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Attendance for Ada Example' });
  await user.selectOptions(outcome, 'attended');
  await user.click(screen.getByRole('button', { name: 'Save attendance for Ada Example' }));
  expect(await screen.findByText('Attendance saved for Ada Example.')).toBeTruthy();
  const [, first] = fetch.mock.calls.find(([url]) => url === '/api/staff/groups/assignments/ada/attendance')!;
  expect(first?.method).toBe('PUT');
  expect(JSON.parse(String(first?.body))).toMatchObject({ sessionId: 'session', expectedDayVersion: 4, expectedVersion: 0, status: 'attended' });

  await user.selectOptions(screen.getByRole('combobox', { name: 'Attendance for Ada Example' }), 'declined');
  await user.click(screen.getByRole('button', { name: 'Save attendance for Ada Example' }));
  expect(await screen.findByText('Attendance saved for Ada Example.')).toBeTruthy();
  const writes = fetch.mock.calls.filter(([, options]) => options?.method === 'PUT');
  expect(JSON.parse(String(writes[1]![1]?.body))).toMatchObject({ expectedVersion: 1, status: 'declined' });
  fireEvent.change(screen.getByLabelText('Clinic date'), { target: { value: '2026-11-25' } });
  expect(await screen.findByText('No scheduled groups on this date.')).toBeTruthy();
  expect(screen.queryByText('Ada Example')).toBeNull();
});

it('reloads a stale roster so the participant can be reviewed in the moved group', async () => {
  const user = userEvent.setup();
  let moved = false;
  stubSignedInFetch(async (input, options) => {
    if (input === '/api/clinic-settings') return Response.json({ timezone });
    if (options?.method === 'PUT') {
      moved = true;
      return Response.json({ message: 'Group assignment changed.' }, { status: 409 });
    }
    if (input === '/api/staff/groups?date=' + date) return Response.json(moved
      ? [{ ...session, id: 'moved', startTime: '10:00', participants: [{ ...session.participants[0], dayVersion: 5 }] }]
      : [session]);
    return Response.json([]);
  });
  render(<MemoryRouter initialEntries={['/staff/groups?date=' + date]}><App /></MemoryRouter>);
  await user.click(await screen.findByText('9:00 AM'));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Attendance for Ada Example' }), 'missed');
  await user.click(screen.getByRole('button', { name: 'Save attendance for Ada Example' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Group assignment changed.');
  await user.click(await screen.findByText('10:00 AM'));
  const roster = screen.getByRole('list', { name: 'Expected participants' });
  expect(within(roster).getByRole<HTMLSelectElement>('combobox', { name: 'Attendance for Ada Example' }).value).toBe('');
});

it('keeps the attendance selection and retries the same write after a server error', async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  stubSignedInFetch(async (input, options) => {
    if (input === '/api/staff/groups?date=' + date) return Response.json([session]);
    if (input === '/api/staff/groups/assignments/ada/attendance') {
      writes.push(JSON.parse(String(options?.body)));
      return writes.length === 1
        ? Response.json({ message: 'Attendance unavailable.' }, { status: 503 })
        : Response.json({ status: 'attended', version: 1 });
    }
    return Response.json([]);
  });
  render(<MemoryRouter initialEntries={['/staff/groups?date=' + date]}><App /></MemoryRouter>);
  await user.click(await screen.findByText('9:00 AM'));
  const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Attendance for Ada Example' });
  const save = screen.getByRole('button', { name: 'Save attendance for Ada Example' });
  await user.selectOptions(choice, 'attended');
  await user.click(save);
  expect((await screen.findByRole('alert')).textContent).toContain('Attendance unavailable.');
  expect(choice.value).toBe('attended');
  await user.click(save);
  expect(await screen.findByText('Attendance saved for Ada Example.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

it.each([
  ['matches the clinic', () => Response.json({ timezone }), false],
  ['is an alias of the clinic’s', () => Response.json({ timezone: 'US/Pacific' }), false],
  ['differs from the clinic’s', () => Response.json({ timezone: 'America/New_York' }), true],
  ['cannot be compared because settings failed', () => Response.json({ message: 'Unavailable.' }, { status: 503 }), true],
] as const)('handles a group timezone that %s on a chosen date', async (_, settings, shown) => {
  let settle = () => {};
  const held = new Promise<void>((resolve) => { settle = resolve; });
  stubSignedInFetch(async (input) => {
    if (input === '/api/clinic-settings') {
      await held;
      return settings();
    }
    if (input === '/api/staff/groups?date=' + date) return Response.json([session]);
    return Response.json([]);
  });
  render(<MemoryRouter initialEntries={['/staff/groups?date=' + date]}><App /></MemoryRouter>);
  const summary = (await screen.findByText('9:00 AM')).closest('summary')!;
  // Still loading, so the group keeps its timezone line.
  expect(summary.textContent).toContain(timezone);
  // Let the released response and the state it causes reach the page before reading it.
  await act(async () => {
    settle();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(summary.textContent.includes(timezone)).toBe(shown);
  expect(summary.textContent).toContain('45 min');
});
