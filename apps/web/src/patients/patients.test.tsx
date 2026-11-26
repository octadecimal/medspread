import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function CurrentUrl() {
  const { pathname, search } = useLocation();
  return <output aria-label="Current URL">{pathname + search}</output>;
}

function renderPatientRoute(path: string, configured = true) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    switch (String(input)) {
      case '/api/patients': return Response.json([
        { id: 'first', name: 'First Example', version: 1, archivedAt: null, medicationWindow: null },
        { id: 'second', name: 'Second Example', version: 1, archivedAt: '2026-01-01T00:00:00Z', medicationWindow: null },
      ]);
      case '/api/clinic-settings': return Response.json(configured
        ? { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } } : null);
      default: return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[path]}><App /><CurrentUrl /></MemoryRouter>);
  return fetch;
}

it('opens the exact dated tab for an archived patient before clinic setup', async () => {
  const fetch = renderPatientRoute('/patients/second/settings?date=2024-02-29', false);
  await screen.findByRole('heading', { name: 'Second Example' });
  expect(screen.getByText('Archived')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Settings', selected: true })).toBeTruthy();
  const date = screen.getByLabelText<HTMLInputElement>('Patient day');
  expect(date.value).toBe('2024-02-29');
  fireEvent.change(date, { target: { value: '' } });
  expect(date.value).toBe('2024-02-29');
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients/second/settings?date=2024-02-29');
  expect(fetch).toHaveBeenCalledWith('/api/patients/second/days/2024-02-29', expect.anything());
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
  ['/patients/missing/schedule?date=2024-02-29', 'Patient not found'],
  ['/patients/first/unknown?date=2024-02-29', 'Patient tab not found'],
  ['/unknown', 'Page not found'],
])('shows a recoverable error for %s without requesting any patient day', async (path, message) => {
  const fetch = renderPatientRoute(path);
  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect(screen.getByLabelText('Current URL').textContent).toBe(path);
  expect(fetch.mock.calls.every(([input, options]) => !String(input).includes('/days/') && !options?.method)).toBe(true);
  await userEvent.click(screen.getByRole('link', { name: 'Back to patients' }));
  await screen.findByRole('link', { name: 'First Example' });
  expect(screen.getByLabelText('Current URL').textContent).toBe('/patients');
});

it('keeps the current page when a patient creation finishes after leaving the form', async () => {
  const user = userEvent.setup();
  let finishCreation!: (response: Response) => void;
  const created = new Promise<Response>((resolve) => { finishCreation = resolve; });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, options) => options?.method === 'POST'
    ? created : Response.json([]));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/patients']}><App /><CurrentUrl /></MemoryRouter>);
  await screen.findByText('No patients yet.');
  await user.click(screen.getByRole('button', { name: 'Add patient' }));
  await user.type(screen.getByRole('textbox', { name: 'Patient name' }), 'Late Save Example');
  await user.click(screen.getByRole('button', { name: 'Save patient' }));
  expect(fetch).toHaveBeenCalledWith('/api/patients', expect.objectContaining({ method: 'POST' }));
  await user.click(screen.getByRole('link', { name: 'Drugs' }));
  expect(screen.queryByRole('textbox', { name: 'Patient name' })).toBeNull();
  await act(async () => {
    finishCreation(Response.json({ id: 'late-save', name: 'Late Save Example', version: 1, archivedAt: null, medicationWindow: null }));
  });
  expect(screen.getByLabelText('Current URL').textContent).toBe('/drugs');
});

it('updates patient defaults when a save finishes after changing the date', async () => {
  const user = userEvent.setup();
  const patient = { id: 'first', name: 'First Example', version: 1, archivedAt: null, medicationWindow: null };
  let finishSave!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finishSave = resolve; });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, options) => {
    if (options?.method === 'PUT') return pending;
    if (String(input) === '/api/patients') return Response.json([patient]);
    if (String(input) === '/api/clinic-settings') return Response.json(null);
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

it('preserves an ongoing meeting draft when the conflict reload fails', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  let version = 1;
  let failReload = false;
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, options) => {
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
  await user.click(await screen.findByRole('link', { name: 'Example patient' }));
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
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Settings', selected: true }));
  await user.keyboard('{ArrowLeft}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Meetings', selected: true }));
  await user.click(await screen.findByRole('button', { name: 'Edit Therapy' }));
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Draft therapy');
  await user.click(screen.getByRole('button', { name: 'Save meeting' }));
  await screen.findByText('Reload unavailable.');
  await user.click(screen.getByRole('tab', { name: 'Schedule' }));
  expect(screen.queryByRole('button', { name: 'Save meeting' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Meetings' }));
  expect(screen.getByText('Reload unavailable.')).toBeTruthy();
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft therapy');
  expect((screen.getByRole('button', { name: 'Save meeting' }) as HTMLButtonElement).disabled).toBe(true);
  failReload = false;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByText('Reload unavailable.')).toBeNull());
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft therapy');
  expect((screen.getByRole('button', { name: 'Save meeting' }) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps patient settings available before clinic setup and resets tabs for another patient', async () => {
  const user = userEvent.setup();
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => String(input) === '/api/patients'
    ? Response.json([patient, { ...patient, id: 'other', name: 'Other patient' }]) : Response.json(null)));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Example patient' }));
  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  const panel = screen.getByRole('tabpanel', { name: 'Settings' });
  expect(panel.textContent).toContain('Patient defaults');
  expect(screen.queryByRole('button', { name: 'Edit daily window' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Edit patient defaults' }));
  expect(screen.getByRole('textbox', { name: 'Patient name' })).toBeTruthy();
  await user.click(screen.getByRole('link', { name: 'Other patient' }));
  expect(screen.getByRole('tab', { name: 'Schedule', selected: true })).toBeTruthy();
});

it.each(['today', 'future'])('preserves a %s draft after conflict and requires reopening current values', async (scope) => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  let patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  let day = {
    id: 'day', patientId: 'patient', patientVersion: 1, date: '2026-11-24', version: 1,
    timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' },
    windowSource: 'clinic', needsRefresh: false, medications: [], meetings: [], obligations: [],
  };
  const writes: object[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, options) => {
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
  await user.click(await screen.findByRole('link', { name: 'Example patient' }));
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

it('defaults to Today only and sends future scope only when selected', async () => {
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  const user = userEvent.setup();
  const patient = { id: 'patient', name: 'Example patient', version: 1, archivedAt: null, medicationWindow: null };
  let day = {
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
  vi.stubGlobal('fetch', requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Example patient' }));
  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  await user.click(await screen.findByRole('button', { name: 'Edit daily window' }));
  expect((screen.getByLabelText('Patient day') as HTMLInputElement).value).toBe('2026-11-24');
  expect((screen.getByRole('radio', { name: 'Today only' }) as HTMLInputElement).checked).toBe(true);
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
