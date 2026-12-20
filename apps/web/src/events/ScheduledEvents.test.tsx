import type { ScheduledEvent } from '@medspread/contracts';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';

const date = '2026-12-07';
const patients = [
  { id: 'first', name: 'First Patient', archivedAt: null, username: 'first.patient', version: 1, medicationWindow: null },
  { id: 'second', name: 'Second Patient', archivedAt: null, username: 'second.patient', version: 1, medicationWindow: null },
];
const details = { name: 'Example visit', startTime: '09:00', durationMinutes: 30 };
const event: ScheduledEvent = {
  id: 'event', version: 1, exceptions: [],
  revisions: [{ version: 1, effectiveDate: date,
    definition: { ...details, audience: { kind: 'clinic' }, schedule: { kind: 'weekly', startDate: date, weekdays: [1, 3] } } }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(entry: string, requests: typeof fetch, includeTemplates = false) {
  stubSignedInFetch(async (input, init) => {
    const path = String(input);
    if (path === '/api/clinic-settings') return Response.json({ timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } });
    if (path === '/api/patients') return Response.json(patients);
    if (path.startsWith('/api/patient-day-summaries')) return Response.json([]);
    if (!includeTemplates && path === '/api/meetings') return Response.json([]);
    if (path === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    return requests(input, init);
  });
  render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>);
}

function fillDetails() {
  fireEvent.change(screen.getByLabelText('Name', { exact: true }), { target: { value: details.name } });
  fireEvent.change(screen.getByLabelText('Start time hour'), { target: { value: '9' } });
  fireEvent.change(screen.getByLabelText('Start time minute'), { target: { value: '00' } });
  fireEvent.change(screen.getByLabelText('Start time AM/PM'), { target: { value: 'AM' } });
  fireEvent.change(screen.getByLabelText('Duration (minutes)'), { target: { value: '30' } });
}

it('opens the shared form from a missing patient day, preselects a patient and saves a one-off', async () => {
  const user = userEvent.setup();
  const requests = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).includes('/days/')) return Response.json({ message: 'Patient day not found.' }, { status: 404 });
    if (String(input).includes('/regimen/')) return Response.json({ version: 1, medications: [], medicationWindow: null });
    if (String(input).includes('/meetings/')) return Response.json({ version: 1, meetings: [] });
    return init?.method === 'POST' ? Response.json(event, { status: 201 }) : Response.json([]);
  });
  const entry = '/patients/first/meetings?date=' + date;
  setup(entry, requests);
  await user.click(await screen.findByRole('link', { name: 'Add event' }));
  expect((await screen.findByLabelText<HTMLInputElement>('Event date')).value).toBe(date);
  expect(screen.getByLabelText<HTMLInputElement>('One patient').checked).toBe(true);
  expect((await screen.findByLabelText<HTMLSelectElement>('Patient', { exact: true })).value).toBe('first');
  fillDetails();
  await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  await screen.findByText('Event saved. Existing patient days keep their current events until staff review and refresh them.');
  const submitted = requests.mock.calls.find(([, init]) => init?.method === 'POST')?.[1];
  expect(JSON.parse(String(submitted?.body))).toMatchObject({
    definition: { ...details, audience: { kind: 'patients', patientIds: ['first'] }, schedule: { kind: 'once', date } },
  });
  expect(screen.getByRole('link', { name: 'Back to patient events' }).getAttribute('href')).toBe(entry);
});

it('offers all three audiences and saves selected patients with a weekly weekday rule', async () => {
  const user = userEvent.setup();
  const calls = vi.fn<typeof fetch>(async (_input, init) => init?.method === 'POST'
    ? Response.json(event, { status: 201 }) : Response.json([]));
  setup('/meetings?date=' + date, calls);
  await user.click(await screen.findByRole('button', { name: 'Add event' }));
  await user.click(screen.getByLabelText('All active patients'));
  expect(screen.getByText('Includes patients added later.')).toBeTruthy();
  await user.click(screen.getByLabelText('Selected patients'));
  await user.click(await screen.findByLabelText('First Patient'));
  await user.click(screen.getByLabelText('Second Patient'));
  await user.click(screen.getByLabelText('Weekly'));
  await user.click(within(screen.getByRole('group', { name: 'Repeats on' })).getByRole('button', { name: 'Weekdays' }));
  fillDetails();
  await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  await screen.findByText(/Event saved/);
  const submitted = calls.mock.calls.find(([, init]) => init?.method === 'POST')?.[1];
  expect(JSON.parse(String(submitted?.body))).toMatchObject({
    definition: { audience: { kind: 'patients', patientIds: ['first', 'second'] },
      schedule: { kind: 'weekly', startDate: date, weekdays: [1, 2, 3, 4, 5] } },
  });
});

it('keeps the draft and its captured version after an event conflict', async () => {
  const user = userEvent.setup();
  const calls = vi.fn<typeof fetch>(async (_input, init) => init?.method === 'PUT'
    ? Response.json({ message: 'This record has changed.' }, { status: 409 }) : Response.json([event]));
  setup('/meetings?date=' + date, calls);
  await user.click(await screen.findByRole('button', { name: 'Edit Example visit' }));
  expect(screen.getByRole('radio', { name: 'This occurrence' })).toBeTruthy();
  await user.click(screen.getByRole('radio', { name: 'This and future occurrences' }));
  const name = screen.getByLabelText<HTMLInputElement>('Name', { exact: true });
  await user.type(name, ' draft');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/This record has changed/);
  expect(name.value).toBe('Example visit draft');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' }).disabled).toBe(true);
  const submitted = calls.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1];
  expect(JSON.parse(String(submitted?.body))).toMatchObject({
    expectedVersion: 1, scope: 'future', date, definition: { name: 'Example visit draft' },
  });
});

it('uses the highest applicable write version and disables occurrence-only actions on an off-day', async () => {
  const user = userEvent.setup();
  const first = event.revisions[0]!.definition!;
  const history: ScheduledEvent = {
    ...event, version: 3,
    revisions: [
      { version: 1, effectiveDate: '2026-10-01', definition: first },
      { version: 3, effectiveDate: '2026-11-01', definition: { ...first, name: 'Superseding group', startTime: '13:00' } },
      { version: 2, effectiveDate: '2026-12-01', definition: { ...first, name: 'Superseded group', startTime: '11:00' } },
    ],
  };
  setup('/meetings?date=2026-12-06', async () => Response.json([history]));
  await user.click(await screen.findByRole('button', { name: 'Edit Superseding group' }));
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'This occurrence' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'This and future occurrences' }).checked).toBe(true);
  expect(screen.getByText('There is no occurrence to change on 2026-12-06.')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Name', { exact: true }).value).toBe('Superseding group');
  expect(screen.queryByText('Superseded group')).toBeNull();
});

it('confirms a one-off cancellation against the event date even when viewing an earlier day', async () => {
  const user = userEvent.setup();
  const eventDate = '2026-12-10';
  const original: ScheduledEvent = {
    ...event,
    revisions: [{ version: 1, effectiveDate: eventDate, definition: {
      ...details, audience: { kind: 'clinic' }, schedule: { kind: 'once', date: eventDate },
    } }],
  };
  const cancelled: ScheduledEvent = {
    ...original, version: 2,
    revisions: [...original.revisions, { version: 2, effectiveDate: eventDate, definition: null }],
  };
  const requests = vi.fn<typeof fetch>(async (_input, init) => init?.method === 'PUT'
    ? Response.json(cancelled) : Response.json([original]));
  setup('/meetings?date=' + date, requests);
  await user.click(await screen.findByRole('button', { name: 'Cancel Example visit' }));
  expect(screen.getByText('Cancel Example visit? ' + eventDate + ' · All active patients.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
  await screen.findByText('All active patients · Cancelled');
  const submitted = requests.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1];
  expect(JSON.parse(String(submitted?.body))).toMatchObject({
    date: eventDate, scope: 'future', definition: null, expectedVersion: 1,
  });
});

it('restores one cancelled weekly occurrence without rewriting its series', async () => {
  const user = userEvent.setup();
  const cancelled: ScheduledEvent = { ...event, version: 2, exceptions: [{ version: 2, date, occurrence: null }] };
  const restored: ScheduledEvent = { ...event, version: 3, exceptions: [{
    version: 3, date, occurrence: { ...details, audience: { kind: 'clinic' } },
  }] };
  const calls = vi.fn<typeof fetch>(async (_input, init) => init?.method === 'PUT'
    ? Response.json(restored) : Response.json([cancelled]));
  setup('/meetings?date=' + date, calls);
  await screen.findByText('All active patients · Occurrence cancelled');
  await user.click(screen.getByRole('button', { name: 'Cancel Example visit' }));
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'This occurrence' }).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Keep event' }));
  await user.click(screen.getByRole('button', { name: 'Edit Example visit' }));
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'This occurrence' }).checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>('Name', { exact: true }).value).toBe(details.name);
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Event saved/);
  const submitted = calls.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1];
  expect(JSON.parse(String(submitted?.body))).toMatchObject({
    expectedVersion: 2, scope: 'occurrence', date, occurrence: { ...details, audience: { kind: 'clinic' } },
  });
  fireEvent.change(screen.getByLabelText('Clinic date'), { target: { value: '2026-12-14' } });
  const row = screen.getByRole('button', { name: 'Edit Example visit' }).closest('li')!;
  expect(within(row).getByRole('heading', { name: 'Example visit' })).toBeTruthy();
  expect(within(row).getByText('9:00 AM').getAttribute('datetime')).toBe('09:00');
  expect(within(row).getByText('30 min · Weekly · Mon, Wed')).toBeTruthy();
});

it('unifies creation and keeps the shared details when changing purpose', async () => {
  const user = userEvent.setup();
  const template = { id: 'template', ...details, archivedAt: null };
  let savedTemplate = false;
  const calls = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input) === '/api/meetings') {
      if (init?.method !== 'POST') return Response.json(savedTemplate ? [template] : []);
      savedTemplate = true;
      return Response.json(template, { status: 201 });
    }
    return init?.method === 'POST' ? Response.json(event, { status: 201 }) : Response.json([]);
  });
  setup('/meetings?date=' + date, calls, true);
  expect(await screen.findByRole('button', { name: 'Add event' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add custom event' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Add event' }));
  expect(screen.getByLabelText<HTMLInputElement>('Schedule an event').checked).toBe(true);
  fillDetails();
  await user.click(screen.getByLabelText('Weekly'));
  await user.click(within(screen.getByRole('group', { name: 'Repeats on' })).getByRole('button', { name: 'Weekdays' }));
  await user.click(screen.getByLabelText('Save as a template'));
  expect(screen.getByLabelText<HTMLInputElement>('Name', { exact: true }).value).toBe(details.name);
  expect(screen.getByLabelText<HTMLInputElement>('Start time hour').value).toBe('9');
  expect(screen.getByLabelText<HTMLInputElement>('Duration (minutes)').value).toBe('30');
  expect(screen.getByText('Available to assign later.')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Monday' }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Saturday' }).checked).toBe(false);
  await user.click(screen.getByLabelText('Schedule an event'));
  expect(screen.getByLabelText<HTMLInputElement>('Weekly').checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Saturday' }).checked).toBe(false);
  await user.click(screen.getByLabelText('Save as a template'));
  await user.click(screen.getByRole('button', { name: 'Save template' }));
  await within(screen.getByRole('region', { name: 'Event templates' })).findByText(details.name);
  await user.click(screen.getByRole('button', { name: 'Add event' }));
  fillDetails();
  await user.click(screen.getByLabelText('All active patients'));
  await user.click(screen.getByLabelText('Monthly'));
  await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  await screen.findByText(/Event saved/);
  const writes = calls.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes.map(([input]) => String(input))).toEqual(['/api/meetings', '/api/events']);
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({ ...details, weekdays: [1, 2, 3, 4, 5] });
  expect(JSON.parse(String(writes[1]?.[1]?.body))).toMatchObject({
    definition: { ...details, schedule: { kind: 'monthly', startDate: date } },
  });
});

it('still creates a template when the scheduled event list fails to load', async () => {
  const user = userEvent.setup();
  const template = { id: 'template', ...details, archivedAt: null };
  let saved = false;
  const calls = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input) === '/api/events') return Response.json({ message: 'Scheduled events unavailable.' }, { status: 503 });
    if (init?.method !== 'POST') return Response.json(saved ? [template] : []);
    saved = true;
    return Response.json(template, { status: 201 });
  });
  setup('/meetings?date=' + date, calls, true);
  await screen.findByText('Scheduled events unavailable.');
  await user.click(screen.getByRole('button', { name: 'Add event' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Schedule event' }).disabled).toBe(true);
  await user.click(screen.getByLabelText('Save as a template'));
  fillDetails();
  await user.click(screen.getByRole('button', { name: 'Save template' }));
  await within(screen.getByRole('region', { name: 'Event templates' })).findByText(details.name);
  expect(calls.mock.calls.filter(([, init]) => init?.method === 'POST').map(([input]) => String(input))).toEqual(['/api/meetings']);
});

it('associates a rejected event name with its field and preserves the draft', async () => {
  const user = userEvent.setup();
  setup('/meetings?date=' + date, async (_input, init) => init?.method === 'POST'
    ? Response.json({ errors: [{ field: 'definition.name', message: 'Enter an event name.' }] }, { status: 400 })
    : Response.json([]));
  await user.click(await screen.findByRole('button', { name: 'Add event' }));
  await user.click(screen.getByLabelText('All active patients'));
  fillDetails();
  await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  await screen.findByRole('alert');
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  expect(input.value).toBe(details.name);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Enter an event name.');
});


it('associates a rejected patient selection and start time with their groups', async () => {
  const user = userEvent.setup();
  setup('/meetings?date=' + date, async (_input, init) => init?.method === 'POST'
    ? Response.json({ errors: [
      { field: 'definition.audience.patientIds', message: 'Choose at least one patient.' },
      { field: 'definition.startTime', message: 'Check the start time.' },
    ] }, { status: 400 }) : Response.json([]));
  await user.click(await screen.findByRole('button', { name: 'Add event' }));
  await user.click(screen.getByLabelText('Selected patients'));
  fillDetails();
  await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  await screen.findByRole('alert');
  for (const [label, message] of [['Patients', 'Choose at least one patient.'], ['Start time validation', 'Check the start time.']] as const) {
    const groups = screen.getAllByRole('group', { name: label });
    expect(groups.some((group) => document.getElementById(group.getAttribute('aria-describedby') ?? '')?.textContent === message)).toBe(true);
  }
});
