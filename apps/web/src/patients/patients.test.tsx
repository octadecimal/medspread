import type { DayPlan, DoseObligation } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function CurrentUrl() {
  const { pathname, search } = useLocation();
  return <output aria-label="Current URL">{pathname + search}</output>;
}

const breadcrumb = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' }));

function renderPatientRoute(path: string, settingsAvailable = true) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    switch (String(input)) {
      case '/api/patients': return Response.json([
        { id: 'first', name: 'First Example', version: 1, archivedAt: null, medicationWindow: null },
        { id: 'second', name: 'Second Example', version: 1, archivedAt: '2026-01-01T00:00:00Z', medicationWindow: null },
      ]);
      case '/api/clinic-settings': return settingsAvailable ? Response.json(clinic) : new Response(null, { status: 503 });
      default: return new Response(null, { status: 404 });
    }
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={[path]}><App /><CurrentUrl /></MemoryRouter>);
  return fetch;
}

it('opens the exact dated tab for an archived patient when clinic settings are unavailable', async () => {
  const user = userEvent.setup();
  const fetch = renderPatientRoute('/patients/second/settings?date=2024-02-29', false);
  await screen.findByRole('heading', { name: 'Second Example' });
  expect(screen.getByText('Archived')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Settings', selected: true })).toBeTruthy();
  const date = screen.getByLabelText<HTMLInputElement>('Patient day');
  expect(date.value).toBe('2024-02-29');
  fireEvent.change(date, { target: { value: '' } });
  expect(date.value).toBe('2024-02-29');
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients/second/settings?date=2024-02-29');
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/patients/second/days/2024-02-29', expect.anything()));
  await user.click(breadcrumb().getByRole('link', { name: 'Second Example' }));
  expect(screen.getByRole('tab', { name: 'Schedule', selected: true })).toBeTruthy();
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients/second/schedule?date=2024-02-29');
});

it.each([
  ['2024-03-01', 'previous', '2024-02-29'],
  ['2024-01-01', 'previous', '2023-12-31'],
  ['2025-01-01', 'previous', '2024-12-31'],
  ['2024-02-29', 'next', '2024-03-01'],
  ['2024-12-31', 'next', '2025-01-01'],
  ['2023-12-31', 'next', '2024-01-01'],
])('moves %s one calendar day %s and keeps the active tab', async (date, direction, expected) => {
  const user = userEvent.setup();
  renderPatientRoute(`/patients/first/meetings?date=${date}`);
  await screen.findByRole('heading', { name: 'First Example' });
  await user.click(screen.getByRole('button', { name: direction === 'previous' ? 'Previous day' : 'Next day' }));
  expect(screen.getByLabelText('Current URL').textContent).toBe(`/patients/first/meetings?date=${expected}`);
});

it('sets Today from the clinic timezone when clicked', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  renderPatientRoute('/patients/first/settings?date=2026-11-20');
  await screen.findByRole('heading', { name: 'First Example' });
  await user.click(screen.getByRole('button', { name: 'Today' }));
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients/first/settings?date=2026-11-24');
});

it.each([
  ['/patients/first/schedule?date=0001-01-01', 'Previous day', '0001-01-01'],
  ['/patients/first/schedule?date=9999-12-31', 'Next day', '9999-12-31'],
  ['/patients/first/week?date=0001-01-01', 'Previous week', '0001-01-01'],
  ['/patients/first/week?date=9999-12-31', 'Next week', '9999-12-31'],
])('disables %s at the supported date edge without navigating beyond it', async (path, button, date) => {
  const user = userEvent.setup();
  renderPatientRoute(path);
  await screen.findByRole('heading', { name: 'First Example' });
  const edge = screen.getByLabelText<HTMLInputElement>('Patient day');
  expect(edge.value).toBe(date);
  const step = screen.getByRole<HTMLButtonElement>('button', { name: button });
  expect(step.disabled).toBe(true);
  await user.click(step);
  expect(screen.getByLabelText('Current URL').textContent).toBe(path);
});

it('disables day stepping without a date and Today without clinic settings', async () => {
  renderPatientRoute('/patients/first/schedule', false);
  await screen.findByRole('heading', { name: 'First Example' });
  expect((screen.getByRole('button', { name: 'Previous day' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Next day' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Today' }) as HTMLButtonElement).disabled).toBe(true);
});

it.each([
  ['/patients/first', 'schedule'],
  ['/patients/first?date=2026-11-24', 'schedule'],
  ['/patients/first/meetings', 'meetings'],
])('canonicalizes %s to the clinic-local date and explicit tab', async (path, tab) => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  renderPatientRoute(path);
  await waitFor(() => expect(screen.getByLabelText('Current URL').textContent)
    .toBe(`/patients/first/${tab}?date=2026-11-24`));
});

it.each([
  ['/patients/first/schedule?date=2025-02-29', 'Invalid patient day'],
  ['/patients/first/settings?date=', 'Invalid patient day'],
  ['/patients/first/schedule?date=2024-02-29&date=2024-03-01', 'Invalid patient day'],
  ['/patients/missing/schedule?date=2024-02-29', 'Patient not found'],
  ['/patients/first/unknown?date=2024-02-29', 'Patient tab not found'],
  ['/unknown', 'Page not found'],
])('shows a recoverable error for %s without requesting any patient day', async (path, message) => {
  const fetch = renderPatientRoute(path);
  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect(screen.getByLabelText('Current URL').textContent).toBe(path);
  expect(screen.queryByRole('list', { name: 'Active patients' })).toBeNull();
  expect(fetch.mock.calls.every(([input, options]) => !String(input).includes('/days/') && !options?.method)).toBe(true);
  await userEvent.click(screen.getByRole('link', { name: 'Back to patients' }));
  await screen.findByRole('link', { name: /^First Example/ });
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients');
});

it('keeps the current page when a patient creation finishes after leaving the form', async () => {
  const user = userEvent.setup();
  let finishCreation!: (response: Response) => void;
  const created = new Promise<Response>((resolve) => { finishCreation = resolve; });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, options) => options?.method === 'POST'
    ? created : Response.json([]));
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/patients']}><App /><CurrentUrl /></MemoryRouter>);
  await screen.findByText('No patients yet.');
  await user.click(screen.getByRole('button', { name: 'Add patient' }));
  const name = screen.getByRole('textbox', { name: 'Patient name' });
  await user.type(name, 'Late Save Example');
  const username = screen.getByRole('textbox', { name: 'Username' });
  expect((username as HTMLInputElement).value).toBe('latee');
  await user.clear(username);
  await user.type(username, 'manual');
  await user.type(name, ' Revised');
  expect((username as HTMLInputElement).value).toBe('manual');
  await user.type(screen.getByLabelText('Password'), 'fictional-secret');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  expect(fetch).toHaveBeenCalledWith('/api/patients', expect.objectContaining({ method: 'POST' }));
  const write = fetch.mock.calls.find(([, options]) => options?.method === 'POST');
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ username: 'manual', password: 'fictional-secret' });
  await user.click(screen.getByRole('link', { name: 'Medications' }));
  expect(screen.queryByRole('textbox', { name: 'Patient name' })).toBeNull();
  await act(async () => {
    finishCreation(Response.json({ id: 'late-save', name: 'Late Save Example', version: 1, archivedAt: null, medicationWindow: null }));
  });
  expect(screen.getByLabelText('Current URL').textContent).toBe('/medications');
});

it('updates patient defaults when a save finishes after changing the date', async () => {
  const user = userEvent.setup();
  const patient = { id: 'first', name: 'First Example', version: 1, archivedAt: null, medicationWindow: null };
  let finishSave!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finishSave = resolve; });
  stubSignedInFetch(vi.fn<typeof fetch>(async (input, options) => {
    if (options?.method === 'PUT') return pending;
    if (String(input) === '/api/patients') return Response.json([patient]);
    if (String(input) === '/api/clinic-settings') return Response.json(clinic);
    return new Response(null, { status: 404 });
  }));
  render(<MemoryRouter initialEntries={['/patients/first/settings?date=2026-11-24']}><App /><CurrentUrl /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Edit patient defaults' }));
  const name = screen.getByRole('textbox', { name: 'Patient name' });
  await user.clear(name);
  await user.type(name, 'Updated Example');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  fireEvent.change(screen.getByLabelText('Patient day'), { target: { value: '2026-11-25' } });
  await act(async () => {
    finishSave(Response.json({ ...patient, name: 'Updated Example', version: 2 }));
  });
  expect(screen.getByRole('heading', { name: 'Updated Example' })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Patient name' })).toBeNull();
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients/first/settings?date=2026-11-25');
});

const clinic = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const examplePatient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
const medication = { medicationId: 'medication', regimenStartAt: null, rules: {
  name: 'Example medication', strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
  minIntervalMinutes: 0, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
} };

function obligation(id: string, status: DoseObligation['status']): DoseObligation {
  return { id, status, ordinal: 1, dayMedicationId: 'day-medication', medication,
    originalScheduledAt: null, currentPlannedAt: null, pinnedAt: null, cancellationReason: null };
}

const todayPlan: DayPlan = {
  ...clinic, id: 'day', patientId: 'patient', patientVersion: 1, date: '2026-11-24', version: 1,
  windowSource: 'clinic', needsRefresh: false, refreshReview: null, medications: [], meetings: [],
  obligations: [], receivedAdministrations: [], scheduledCarryovers: [], scheduleCarryForward: [],
  scheduleStatus: 'draft', scheduleFrom: null,
};

it('focuses the name field when Add patient is activated from a populated list', async () => {
  const user = userEvent.setup();
  renderPatientRoute('/patients');
  await screen.findByRole('link', { name: /^First Example/ });
  screen.getByRole('button', { name: 'Add patient' }).focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Patient name' }));
  await user.keyboard('{Tab}');
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Username' }));
});

it.each([
  ['Clinic', null, '8:00 AM – 7:00 PM'],
  ['Patient', { start: '09:00', end: '17:00' }, '9:00 AM – 5:00 PM'],
])('shows the %s default after stepping away from a loaded daily override', async (source, medicationWindow, hours) => {
  const user = userEvent.setup();
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => {
    switch (String(input)) {
      case '/api/patients': return Response.json([{ ...examplePatient, medicationWindow }]);
      case '/api/clinic-settings': return Response.json(clinic);
      case '/api/patients/patient/days/2026-11-24': return Response.json({
        ...todayPlan, windowSource: 'day', medicationWindow: { start: '10:00', end: '16:00' },
      });
      default: return new Response(null, { status: 404 });
    }
  }));
  render(<MemoryRouter initialEntries={['/patients/patient/schedule?date=2026-11-24']}><App /></MemoryRouter>);
  await screen.findByText('Daily window 10:00 AM – 4:00 PM');
  await user.click(screen.getByRole('button', { name: 'Next day' }));
  expect(await screen.findByText(source + ' default window ' + hours)).toBeTruthy();
  expect(screen.queryByText('Daily window 10:00 AM – 4:00 PM')).toBeNull();
});

it('summarizes the clinic date, effective outcomes and overlapping carryovers', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const requests = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([{ ...examplePatient, medicationWindow: clinic.medicationWindow },
      { ...examplePatient, id: 'archived', name: 'Archived example', archivedAt: '2026-11-20T00:00:00Z' }]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patient-day-summaries?date=2026-11-24') return Response.json([{ patientId: 'patient', day: { ...todayPlan, scheduleStatus: 'needs-review',
      obligations: [{ ...obligation('given', 'given'), currentPlannedAt: '2026-11-24T16:00:00Z' },
        { ...obligation('pending', 'pending'), currentPlannedAt: '2026-11-24T20:00:00Z' },
        obligation('delayed', 'delayed'), obligation('missed', 'missed'),
        obligation('refused', 'refused'), obligation('cancelled', 'cancelled')],
      scheduledCarryovers: [{ ownerDayId: 'prior', obligation: {
        ...obligation('carried', 'delayed'), currentPlannedAt: '2026-11-24T15:00:00Z',
      } }],
      receivedAdministrations: [{ ownerDayId: 'prior', obligationId: 'carried', eventId: 'event', medication,
        occurredAt: '2026-11-24T15:00:00Z' }],
    } satisfies DayPlan }]);
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Today, November 24, 2026' });
  const row = within(screen.getByRole('link', { name: /^Example patient/ }));
  expect(await row.findByText('2 of 6 given')).toBeTruthy();
  expect(row.getByRole('img', { name: /Planned placements 7:00 AM to 12:00 PM.*3 timed doses.*2 given.*1 past planned time.*3 without a planned slot/ })).toBeTruthy();
  for (const exception of ['1 past planned time', '1 delayed', '1 missed', '1 refused', 'Schedule needs updating']) {
    expect(row.getByText(exception)).toBeTruthy();
  }
  expect(within(screen.getByRole('link', { name: /^Archived example/ })).getByText('Archived')).toBeTruthy();
  expect(requests.mock.calls.filter(([url]) => String(url).includes('/patient-day-summaries'))).toHaveLength(1);
  expect(requests.mock.calls.some(([url]) => String(url).includes('/days/'))).toBe(false);
});

it('aligns directory clocks across a 25-hour clinic day and extends every row for a retried outlier', async () => {
  vi.setSystemTime(new Date('2026-11-01T09:30:00Z'));
  const user = userEvent.setup();
  const summary = (patientId: string, currentPlannedAt: string) => ({
    patientId, day: { ...todayPlan, date: '2026-11-01', obligations: [{ ...obligation(patientId, 'pending'), currentPlannedAt }] },
  });
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => {
    switch (String(input)) {
      case '/api/clinic-settings': return Response.json(clinic);
      case '/api/patients': return Response.json([examplePatient,
        { ...examplePatient, id: 'second', name: 'Second' }, { ...examplePatient, id: 'third', name: 'Third' }]);
      case '/api/patient-day-summaries?date=2026-11-01': return Response.json([
        summary('patient', '2026-11-01T08:30:00Z'), summary('second', '2026-11-02T07:00:00Z'),
        { patientId: 'third', issue: 'Schedule unavailable' },
      ]);
      case '/api/patient-day-summaries?date=2026-11-01&patientId=third':
        return Response.json([summary('third', '2026-11-01T06:00:00Z')]);
      default: return new Response(null, { status: 404 });
    }
  }));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await screen.findByRole('img', { name: /Planned placement at 1:30 AM -07:00.*Now 1:30 AM -08:00/ });
  const positions = () => screen.getAllByRole('img', { name: /timed dose/ })
    .map(image => parseFloat(image.querySelector<HTMLElement>('.spread-now')?.style.left ?? ''));
  expect(positions()).toEqual([10, 10]);
  await user.click(screen.getByRole('button', { name: 'Retry dose summary for Third' }));
  await screen.findByRole('img', { name: /Planned placement at 2026-10-31 11:00 PM/ });
  expect(positions()).toHaveLength(3);
  for (const position of positions()) expect(position).toBeCloseTo(100 * 3.5 / 26);
});

it('distinguishes missing schedules, no doses and failed reads, and retries the failed summary', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  let unavailable = true;
  const requests = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([examplePatient,
      { ...examplePatient, id: 'empty', name: 'Empty patient' }, { ...examplePatient, id: 'failed', name: 'Failed patient' }]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patient-day-summaries?date=2026-11-24') return Response.json([
      { patientId: 'patient', issue: 'No schedule yet' },
      { patientId: 'empty', day: todayPlan },
      { patientId: 'failed', issue: 'Schedule unavailable' },
    ]);
    if (path === '/api/patient-day-summaries?date=2026-11-24&patientId=failed') return unavailable ? new Response(null, { status: 503 })
      : Response.json([{ patientId: 'failed', day: { ...todayPlan, obligations: [obligation('given', 'given')] } }]);
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await screen.findByText('No schedule yet');
  await screen.findByText('No doses');
  const failed = within(screen.getByRole('link', { name: /^Failed patient/ }));
  await failed.findByText('Dose summary unavailable');
  unavailable = false;
  await user.click(screen.getByRole('button', { name: 'Retry dose summary for Failed patient' }));
  await failed.findByText('1 of 1 given');
  expect(requests.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/patient-day-summaries'))).toEqual([
    '/api/patient-day-summaries?date=2026-11-24',
    '/api/patient-day-summaries?date=2026-11-24&patientId=failed',
  ]);
});

it('refreshes after creating a day across Back navigation and clears the summary at clinic midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-25T07:59:59Z'));
  const user = userEvent.setup();
  let finishCreation!: () => void;
  const creation = new Promise<void>((resolve) => { finishCreation = resolve; });
  let created = false;
  const requests = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([examplePatient]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path.startsWith('/api/patient-day-summaries?')) return Response.json([
      created && path.includes('date=2026-11-24')
        ? { patientId: 'patient', day: { ...todayPlan, obligations: [obligation('pending', 'pending')] } }
        : { patientId: 'patient', issue: 'No schedule yet' },
    ]);
    if (path === '/api/patients/patient/days/2026-11-24') {
      if (options?.method === 'POST') {
        await creation;
        created = true;
      }
      if (created) return Response.json({ ...todayPlan, obligations: [obligation('pending', 'pending')] });
    }
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await screen.findByText('No schedule yet');
  expect(requests.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  await user.click(screen.getByRole('link', { name: /^Example patient/ }));
  await user.click(await screen.findByRole('button', { name: 'Create patient day' }));
  expect(requests.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true);
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  await screen.findByText('No schedule yet');
  finishCreation();
  await screen.findByText('0 of 1 given');
  await user.click(screen.getByRole('link', { name: /^Example patient/ }));
  const date = screen.getByLabelText<HTMLInputElement>('Patient day');
  expect(date.value).toBe('2026-11-24');
  vi.setSystemTime(new Date('2026-11-25T08:00:00Z'));
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(date.value).toBe('2026-11-24');
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  await screen.findByRole('heading', { name: 'Today, November 25, 2026' });
  const row = within(screen.getByRole('link', { name: /^Example patient/ }));
  await row.findByText('No schedule yet');
  expect(row.queryByText('0 of 1 given')).toBeNull();
});

it('preserves an ongoing meeting draft when the conflict reload fails', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  let version = 1;
  let failReload = false;
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  stubSignedInFetch(vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([patient]);
    if (path === '/api/clinic-settings') return Response.json({ timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } });
    if (path.includes('/days/')) return new Response(null, { status: 404 });
    if (path.includes('/regimen/')) return Response.json({ version, medications: [] });
    if (path.includes('/meetings/')) {
      if (options?.method === 'PUT') {
        version = 2;
        failReload = true;
        return Response.json({ message: 'Ongoing settings changed.' }, { status: 409 });
      }
      if (failReload) return Response.json({ message: 'Reload unavailable.' }, { status: 503 });
      return Response.json({ version, meetings: [{ meetingId: 'meeting', rules: { name: 'Therapy', startTime: '09:00', durationMinutes: version === 1 ? 30 : 60 } }] });
    }
    return Response.json([]);
  }));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: /^Example patient/ }));
  const schedule = await screen.findByRole('tab', { name: 'Schedule', selected: true });
  expect(screen.getByRole('tabpanel', { name: 'Schedule' })).toBeTruthy();
  await screen.findByRole('button', { name: 'Create patient day' });
  expect(screen.queryByRole('button', { name: 'Edit Therapy' })).toBeNull();
  schedule.focus();
  await user.keyboard('{ArrowRight}');
  const medications = screen.getByRole('tab', { name: 'Medications', selected: true });
  expect(document.activeElement).toBe(medications);
  await screen.findByRole('button', { name: 'Add medication' });
  expect(screen.queryByRole('button', { name: 'Create patient day' })).toBeNull();
  await user.keyboard('{End}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Activity', selected: true }));
  await user.keyboard('{ArrowLeft}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Week', selected: true }));
  await user.keyboard('{ArrowLeft}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Settings', selected: true }));
  await user.keyboard('{ArrowLeft}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Events', selected: true }));
  await user.click(await screen.findByRole('button', { name: 'Edit Therapy' }));
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Draft therapy');
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await screen.findByText('Reload unavailable.');
  for (const name of ['Schedule', 'Medications', 'Settings', 'Week', 'Activity']) {
    await user.click(screen.getByRole('tab', { name }));
    expect(screen.getByRole('tab', { name, selected: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save event' })).toBeNull();
  }
  await user.click(screen.getByRole('tab', { name: 'Events' }));
  expect(screen.getByText('Reload unavailable.')).toBeTruthy();
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft therapy');
  expect((screen.getByRole('button', { name: 'Save event' }) as HTMLButtonElement).disabled).toBe(true);
  failReload = false;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByText('Reload unavailable.')).toBeNull());
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft therapy');
  expect((screen.getByRole('button', { name: 'Save event' }) as HTMLButtonElement).disabled).toBe(true);
});

it('updates the patient breadcrumb across tabs and restores list focus when clinic settings are unavailable', async () => {
  const user = userEvent.setup();
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/patients') return Response.json([patient, { ...patient, id: 'other', name: 'Other patient' }]);
    if (input === '/api/clinic-settings') return Response.json({ message: 'Clinic settings could not be loaded.' }, { status: 503 });
    return Response.json(null);
  }));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  const row = within(await screen.findByRole('link', { name: /^Example patient/ }));
  await row.findByText('Clinic settings unavailable');
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Add patient' }));
  expect(screen.getByRole('textbox', { name: 'Patient name' })).toBeTruthy();
  await user.click(screen.getByRole('link', { name: /^Example patient/ }));
  expect(screen.queryByRole('list', { name: 'Active patients' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add patient' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Example patient' }));
  expect(screen.getByText('Clinic settings could not be loaded.')).toBeTruthy();
  expect(breadcrumb().getByRole('link', { name: 'Patients' }).getAttribute('href')).toBe('/patients');
  expect(breadcrumb().getByText('Example patient')).toBeTruthy();
  expect(breadcrumb().getByText('Schedule').getAttribute('aria-current')).toBe('page');
  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  expect(breadcrumb().getByText('Settings').getAttribute('aria-current')).toBe('page');
  const panel = screen.getByRole('tabpanel', { name: 'Settings' });
  expect(panel.textContent).toContain('Patient defaults');
  expect(screen.queryByRole('button', { name: 'Edit daily window' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Edit patient defaults' }));
  expect(screen.getByRole('textbox', { name: 'Patient name' })).toBeTruthy();
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  const openingRow = screen.getByRole('link', { name: /^Example patient/ });
  expect(document.activeElement).toBe(openingRow);
  expect(openingRow.hasAttribute('aria-pressed')).toBe(false);
  expect(screen.getByRole('heading', { level: 1, name: 'Patients' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add patient' })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Patient name' })).toBeNull();
  await user.click(screen.getByRole('link', { name: /^Other patient/ }));
  expect(screen.getByRole('tab', { name: 'Schedule', selected: true })).toBeTruthy();
  expect(breadcrumb().getByText('Other patient')).toBeTruthy();
  expect(breadcrumb().getByText('Schedule').getAttribute('aria-current')).toBe('page');
});

it('opens the dedicated screen for today after saving a new patient across clinic midnight', async () => {
  vi.setSystemTime(new Date('2026-11-25T07:59:00Z'));
  const user = userEvent.setup();
  stubSignedInFetch(vi.fn<typeof fetch>(async (input, options) => {
    if (String(input) === '/api/patients') {
      if (options?.method !== 'POST') return Response.json([{ ...examplePatient, id: 'existing', name: 'Existing patient' }]);
      vi.setSystemTime(new Date('2026-11-25T08:00:00Z'));
      return Response.json(examplePatient, { status: 201 });
    }
    if (String(input) === '/api/clinic-settings') return Response.json(clinic);
    return new Response(null, { status: 404 });
  }));
  render(<MemoryRouter initialEntries={['/patients']}><App /><CurrentUrl /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Today, November 24, 2026' });
  await user.click(screen.getByRole('button', { name: 'Add patient' }));
  await user.type(screen.getByRole('textbox', { name: 'Patient name' }), examplePatient.name);
  await user.type(screen.getByLabelText('Password'), 'test');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  await screen.findByRole('tab', { name: 'Schedule', selected: true });
  await waitFor(() => expect(screen.getByLabelText('Current URL').textContent)
    .toBe('/patients/patient/schedule?date=2026-11-25'));
  expect(screen.queryByRole('button', { name: 'Add patient' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: examplePatient.name }));
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  expect(screen.getByRole('link', { name: new RegExp('^' + examplePatient.name) })).toBeTruthy();
});

it.each(['today', 'future'])('preserves a %s draft after conflict and requires reopening current values', async (scope) => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  let patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  let day = { ...todayPlan,
    id: 'day', patientId: 'patient', patientVersion: 1, date: '2026-11-24', version: 1,
    timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' },
    windowSource: 'clinic', needsRefresh: false, medications: [], meetings: [], obligations: [],
  };
  const writes: object[] = [];
  stubSignedInFetch(vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([patient]);
    if (path === '/api/clinic-settings') return Response.json({ timezone: day.timezone, medicationWindow: day.medicationWindow });
    if (path === '/api/patients/patient/days/2026-11-24') {
      if (options?.method === 'PUT') {
        writes.push(JSON.parse(String(options.body)));
        patient = { ...patient, version: scope === 'future' ? 2 : 1 };
        day = { ...day, version: 2, patientVersion: patient.version, medicationWindow: { start: '09:00', end: '20:00' } };
        return Response.json({ message: 'Another staff member changed this record.' }, { status: 409 });
      }
      return Response.json(day);
    }
    return Response.json([]);
  }));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: /^Example patient/ }));
  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  await user.click(await screen.findByRole('button', { name: 'Edit daily window' }));
  const start = screen.getByLabelText<HTMLInputElement>('Medication window start minute');
  // Changing one field must not silently restore the other field after a conflict.
  fireEvent.change(start, { target: { value: '30' } });
  if (scope === 'future') await user.click(screen.getByRole('radio', { name: 'Also use for future days' }));
  await user.click(screen.getByRole('button', { name: 'Save window' }));
  await screen.findByText('Another staff member changed this record.');
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save window' }) as HTMLButtonElement).disabled).toBe(true));
  expect(start.value).toBe('30');
  expect(screen.getByLabelText<HTMLInputElement>('Medication window end hour').value).toBe('7');
  expect(screen.getByLabelText<HTMLSelectElement>('Medication window end AM/PM').value).toBe('PM');
  await user.click(screen.getByRole('button', { name: 'Save window' }));
  expect(writes).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Edit daily window' }));
  expect(screen.getByLabelText<HTMLInputElement>('Medication window start hour').value).toBe('9');
  expect(screen.getByLabelText<HTMLInputElement>('Medication window end hour').value).toBe('8');
  expect((screen.getByRole('button', { name: 'Save window' }) as HTMLButtonElement).disabled).toBe(false);
});

it('defaults to the selected date only and sends future scope only when selected', async () => {
  vi.setSystemTime(new Date('2026-11-27T02:00:00Z'));
  const user = userEvent.setup();
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  let day = { ...todayPlan,
    id: 'day', patientId: patient.id, patientVersion: 1, date: '2026-11-24', version: 1, timezone: 'America/Los_Angeles',
    medicationWindow: { start: '08:00', end: '19:00' }, windowSource: 'clinic',
    needsRefresh: false, medications: [], meetings: [], obligations: [],
  };
  const requests = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([patient]);
    if (path === '/api/clinic-settings') return Response.json({ timezone: 'America/Los_Angeles', medicationWindow: day.medicationWindow });
    if (path === '/api/medications' || path === '/api/meetings') return Response.json([]);
    if (path === '/api/patients/patient/days/2026-11-24') {
      if (options?.method === 'PUT') {
        const edit = JSON.parse(String(options.body));
        day = { ...day, version: day.version + 1, medicationWindow: edit.value, windowSource: edit.scope === 'future' ? 'patient' : 'day' };
      }
      return Response.json(day);
    }
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);

  render(<MemoryRouter initialEntries={['/patients/patient/settings?date=2026-11-24']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Edit daily window' }));
  expect((screen.getByLabelText('Patient day') as HTMLInputElement).value).toBe('2026-11-24');
  expect((screen.getByRole('radio', { name: 'November 24, 2026 only' }) as HTMLInputElement).checked).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Save window' }));
  await screen.findByText('Daily override');
  await user.click(screen.getByRole('button', { name: 'Edit daily window' }));
  await user.click(screen.getByRole('radio', { name: 'Also use for future days' }));
  await user.click(screen.getByRole('button', { name: 'Save window' }));
  await screen.findByText('Patient setting');
  const edits = requests.mock.calls.flatMap(([, options]) => options?.method === 'PUT' ? [JSON.parse(String(options.body))] : []);
  expect(edits).toMatchObject([
    { kind: 'window', scope: 'today', expectedVersion: 1, idempotencyKey: expect.any(String) },
    { kind: 'window', scope: 'future', expectedVersion: 2, expectedPatientVersion: 1, idempotencyKey: expect.any(String) },
  ]);
});

it('searches names and usernames, announces the count and keeps archived matches apart', async () => {
  const user = userEvent.setup();
  const base = { version: 1, archivedAt: null, medicationWindow: null };
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => input === '/api/patients' ? Response.json([
    { ...base, id: 'maya', name: 'Maya Patel', username: 'maya.patel' },
    { ...base, id: 'demo', name: 'Demo Person', username: 'demo.patient' },
    { ...base, id: 'kim', name: 'Avery Kim', username: 'avery.kim', archivedAt: '2026-01-01T00:00:00Z' },
  ]) : new Response(null, { status: 404 })));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  const field = await screen.findByRole('searchbox', { name: 'Find a patient' });
  const archived = () => screen.getByText('Archived', { selector: 'summary b' }).closest('details')!;
  const results = () => document.querySelector('.patient-results')!.textContent;
  const names = (label: string) => within(screen.getByRole('list', { name: label }))
    .queryAllByRole('link').map((link) => link.querySelector('.patient-name')!.textContent);
  expect(archived().open).toBe(false);
  expect(archived().querySelector('summary')!.textContent).toBe('Archived · 1');
  expect(results()).toBe('');

  await user.type(field, 'MA');
  expect(names('Active patients')).toEqual(['Maya Patel']);
  expect(results()).toBe('1 of 2 active patients match “MA”');

  await user.clear(field);
  await user.type(field, '.pat');
  expect(names('Active patients')).toEqual(['Maya Patel maya.patel', 'Demo Person demo.patient']);

  await user.clear(field);
  await user.type(field, 'kim');
  expect(results()).toBe('No active patients match “kim” · 1 archived patient does');
  expect(screen.queryByRole('list', { name: 'Active patients' })).toBeNull();
  expect(archived().open).toBe(true);
  expect(names('Archived patients')).toEqual(['Avery Kim']);

  await user.click(screen.getByRole('link', { name: /^Avery Kim/ }));
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a patient' }).value).toBe('kim');
  expect(archived().open).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('link', { name: /^Avery Kim/ }));

  const again = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a patient' });
  await user.clear(again);
  await user.type(again, 'zz');
  expect(results()).toBe('No patients match “zz”');
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(again.value).toBe('');
  expect(document.activeElement).toBe(again);
  expect(archived().open).toBe(false);
  expect(names('Active patients')).toEqual(['Maya Patel', 'Demo Person']);
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
});

it('restores the list scroll position on return from a patient', async () => {
  const user = userEvent.setup();
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  renderPatientRoute('/patients');
  const row = await screen.findByRole('link', { name: /^First Example/ });
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(420);
  fireEvent.scroll(window);
  await user.click(row);
  scrollTo.mockClear();
  await user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
  await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 420));
  expect(document.activeElement).toBe(screen.getByRole('link', { name: /^First Example/ }));
});

function stubReturnList(summaries?: Promise<Response>) {
  const base = { version: 1, archivedAt: null, medicationWindow: null };
  let patients = [{ ...base, id: 'first', name: 'First Example' }];
  stubSignedInFetch(vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients' && options?.method === 'POST') {
      const added = { ...base, id: 'new', name: 'New Person' };
      patients = [...patients, added];
      return Response.json(added);
    }
    if (path === '/api/patients') return Response.json(patients);
    if (path === '/api/patients/first' && options?.method === 'PUT') {
      patients = [{ ...base, id: 'first', name: 'Renamed Person', version: 2 }];
      return Response.json(patients[0]);
    }
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path.startsWith('/api/patient-day-summaries') && summaries) return (await summaries).clone();
    return new Response(null, { status: 404 });
  }));
  const scrollTo = vi.fn();
  const scrollIntoView = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  Element.prototype.scrollIntoView = scrollIntoView;
  return { scrollTo, scrollIntoView };
}

const backToList = (user: ReturnType<typeof userEvent.setup>) => user.click(breadcrumb().getByRole('link', { name: 'Patients' }));
const searchField = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a patient' });

it('lets focus scroll to the row when the patient was not opened from the list', async () => {
  const user = userEvent.setup();
  const { scrollTo } = stubReturnList();
  render(<MemoryRouter initialEntries={['/patients/first/schedule']}><App /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'First Example' });
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  scrollTo.mockClear();
  await backToList(user);
  const row = screen.getByRole('link', { name: /^First Example/ });
  expect(document.activeElement).toBe(row);
  const call = focus.mock.instances.indexOf(row);
  expect(focus.mock.calls[call]).toEqual([]);
  expect(scrollTo).not.toHaveBeenCalledWith(0, 0);
  focus.mockRestore();
});

it('scrolls to a row that is off screen at the remembered position', async () => {
  const user = userEvent.setup();
  const { scrollIntoView } = stubReturnList();
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: /^First Example/ }));
  const box = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    .mockReturnValue({ top: 2000, bottom: 2060 } as DOMRect);
  await backToList(user);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  box.mockRestore();
});

it('moves focus to the search field when the search hides the returning row', async () => {
  const user = userEvent.setup();
  stubReturnList();
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.type(await screen.findByRole('searchbox', { name: 'Find a patient' }), 'First');
  await user.click(screen.getByRole('link', { name: /^First Example/ }));
  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  await user.click(screen.getByRole('button', { name: 'Edit patient defaults' }));
  await user.clear(screen.getByRole('textbox', { name: 'Patient name' }));
  await user.type(screen.getByRole('textbox', { name: 'Patient name' }), 'Renamed Person');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  await screen.findByRole('heading', { name: 'Renamed Person' });
  await backToList(user);
  expect(document.activeElement).toBe(searchField());
});

it('clears the search when a new patient is saved, so their row can take focus', async () => {
  const user = userEvent.setup();
  stubReturnList();
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.type(await screen.findByRole('searchbox', { name: 'Find a patient' }), 'First');
  await user.click(screen.getByRole('button', { name: 'Add patient' }));
  await user.type(screen.getByRole('textbox', { name: 'Patient name' }), 'New Person');
  await user.type(screen.getByLabelText('Password'), 'test');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  await screen.findByRole('heading', { name: 'New Person' });
  await backToList(user);
  expect(searchField().value).toBe('');
  expect(document.activeElement).toBe(screen.getByRole('link', { name: /^New Person/ }));
});

it.each([
  ['restores again when the dose summaries arrive', 'nothing', 1],
  ['leaves the page alone once the user has scrolled', 'scroll', 0],
  ['leaves the page alone once the user has searched', 'search', 0],
])('%s', async (_name, action, restores) => {
  const user = userEvent.setup();
  let arrive = () => {};
  const summaries = new Promise<Response>((resolve) => { arrive = () => resolve(Response.json([])); });
  const { scrollTo } = stubReturnList(summaries);
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  const row = await screen.findByRole('link', { name: /^First Example/ });
  await within(row).findByText('Loading doses…');
  const scrollY = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(420);
  fireEvent.scroll(window);
  await user.click(row);
  await backToList(user);
  if (action === 'scroll') { scrollY.mockReturnValue(900); fireEvent.scroll(window); }
  if (action === 'search') await user.type(searchField(), 'F');
  scrollTo.mockClear();
  await act(async () => { arrive(); await summaries; });
  await screen.findByText('Dose summary unavailable');
  expect(scrollTo).toHaveBeenCalledTimes(restores);
  scrollY.mockRestore();
});
