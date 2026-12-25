import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';
import { PatientActivity } from './PatientActivity';

const date = '2026-11-24';
const patient = { id: 'example', name: 'Example patient', username: 'example.patient', version: 1, archivedAt: null, medicationWindow: null };
const clinic = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const meal = {
  id: 'meal', patientName: patient.name, mealDate: date, meal: 'Chicken & Rice', status: 'in-progress',
  notes: 'Example meal note', createdAt: date + 'T16:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows ordered records, separates actual time from recording time, and opens the exact linked request', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(date + 'T22:00:00Z'));
  const user = userEvent.setup();
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([patient]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patients/example/activity?page=1') return Response.json({
      entries: [
        { kind: 'administration', eventKind: 'correction', id: 'correction', dayDate: date, obligationId: 'dose',
          recordedAt: date + 'T21:15:00.000Z', occurredAt: date + 'T20:00:00.000Z', status: 'given',
          medicationName: 'Example tablet', ordinal: 1, staffDisplayName: 'Test Doctor', timezone: 'Asia/Tokyo' },
        { kind: 'schedule', action: 'schedule-applied', id: 'schedule', dayDate: date, recordedAt: date + 'T20:30:00.000Z', obligationId: null },
        { kind: 'meal-request', id: meal.id, status: meal.status, meal: meal.meal, mealDate: meal.mealDate,
          notes: meal.notes, recordedAt: '2026-11-24T07:30:00Z' },
        { kind: 'schedule', action: 'schedule-generated', id: 'generated', dayDate: date, recordedAt: '2026-11-24T07:00:00Z', obligationId: null },
      ],
      hasMore: true,
    });
    if (path === '/api/patients/example/activity?page=2') return Response.json({ entries: [], hasMore: false });
    if (path === '/api/staff/requests/all') return Response.json([{ ...meal, id: 'another-meal', notes: 'Another request' }, meal]);
    if (path.includes('/days/')) return new Response(null, { status: 404 });
    return Response.json([]);
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/patients/example/schedule?date=' + date]}><App /></MemoryRouter>);

  await user.click(await screen.findByRole('tab', { name: 'Activity' }));
  const activity = within(await screen.findByRole('tabpanel', { name: 'Activity' }));
  const rows = within(await activity.findByRole('list', { name: 'Activity entries' })).getAllByRole('listitem');
  expect(rows.map((row) => within(row).getByRole('heading').textContent)).toEqual([
    'Corrected outcome', 'Schedule applied', 'Meal replacement requested', 'Schedule generated automatically',
  ]);
  expect(activity.getByRole('heading', { name: 'Tuesday, November 24, 2026' })).toBeTruthy();
  expect(activity.getByRole('heading', { name: 'Monday, November 23, 2026' })).toBeTruthy();
  expect(activity.getByRole('heading', { name: 'Wednesday, November 25, 2026' })).toBeTruthy();
  const correction = within(rows[0]!);
  expect(correction.getByText('Given')).toBeTruthy();
  expect(correction.getByText(/Actual time/).textContent).toContain('Nov 25, 5:00 AM · Asia/Tokyo');
  expect(correction.getByText(/Recorded/).textContent).toContain('Nov 25, 6:15 AM · Asia/Tokyo');
  expect(correction.getByRole('link', { name: 'Open dose record' }).getAttribute('href'))
    .toBe('/patients/example/schedule?date=' + date + '#dose-dose');
  expect(within(rows[1]!).getByRole('link', { name: 'Open patient schedule' }).getAttribute('href'))
    .toBe('/patients/example/schedule?date=' + date);
  expect(activity.getByText(/Older schedule history/)).toBeTruthy();
  expect(within(rows[2]!).getByText('In progress')).toBeTruthy();
  await user.click(activity.getByRole('button', { name: 'Older entries' }));
  expect(await activity.findByText('No activity on this page.')).toBeTruthy();
  await user.click(activity.getByRole('button', { name: 'Newer entries' }));
  const requestLink = await activity.findByRole('link', { name: 'Open request' });
  expect(requestLink.getAttribute('href')).toBe('/staff/requests?tab=meals#request-meal');
  await user.click(requestLink);
  const inbox = within(await screen.findByRole('tabpanel', { name: 'Meal replacements' }));
  const target = within(await inbox.findByRole('list', { name: 'Meal replacement requests' })).getByText(meal.notes).closest('li');
  expect(document.activeElement).toBe(target);
});

it('names no timezone for a record kept under an alias of the clinic’s', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    entries: [{ kind: 'administration', eventKind: 'record', id: 'alias', dayDate: date, obligationId: 'dose',
      recordedAt: date + 'T21:15:00Z', occurredAt: date + 'T20:00:00Z', status: 'given',
      medicationName: 'Example tablet', ordinal: 1, staffDisplayName: null, timezone: 'US/Pacific' }],
    hasMore: false,
  })));
  render(<MemoryRouter><PatientActivity patientId="example" timezone="America/Los_Angeles" /></MemoryRouter>);
  expect((await screen.findByText(/Actual time/)).textContent).not.toContain('US/Pacific');
  expect(screen.getByText(/Recorded ·|^Recorded(?! outcome)/).textContent).not.toContain('US/Pacific');
});

it('shows a retryable load error for a malformed page', async () => {
  const user = userEvent.setup();
  let valid = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([patient]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patients/example/activity?page=1') {
      return Response.json(valid ? { entries: [], hasMore: false } : {});
    }
    return Response.json([]);
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/patients/example/activity?date=' + date]}><App /></MemoryRouter>);
  const activity = within(await screen.findByRole('tabpanel', { name: 'Activity' }));
  expect(await activity.findByRole('alert')).toBeTruthy();
  expect(activity.queryByText('No activity on this page.')).toBeNull();
  valid = true;
  await user.click(activity.getByRole('button', { name: 'Retry' }));
  expect(await activity.findByText('No activity on this page.')).toBeTruthy();
});
